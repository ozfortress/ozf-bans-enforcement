import { tryParseIpAddress, tryParseSteamId } from '../domain/identity';
import type { PublicCheckBan, PublicCheckComms, PublicCheckQuery, PublicCheckSuccess } from './public-check';
import { logRedisFailure, type PublicApiLogger } from './logging';
import type { RedisLike } from './redis';

/**
 * Redis cache for the frozen public ban-check API v1.
 *
 * Key scheme (validated canonical identity only):
 *   ozf:api:v1:check:steam64:<Steam64>
 *   ozf:api:v1:check:ip:<canonical IPv4/IPv6>
 *
 * Cached values are the complete v1 response (negative results included).
 * On a HIT the response is re-evaluated at the current request instant:
 * `checkedAt` becomes this request's time and any ban/comms whose `expiresAt`
 * is at or before now is dropped (permanent entries never expire by time).
 * This preserves the contract that `checkedAt` is the single instant used for
 * active evaluation even when the decision itself came from cache.
 */
export const PUBLIC_CHECK_CACHE_KEY_PREFIX = 'ozf:api:v1:check';

export function publicCheckCacheKey(query: PublicCheckQuery): string {
	if (query.type === 'steamid') {
		return `${PUBLIC_CHECK_CACHE_KEY_PREFIX}:steam64:${query.value}`;
	}
	return `${PUBLIC_CHECK_CACHE_KEY_PREFIX}:ip:${query.value}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullableIsoString(value: unknown): value is string | null {
	return value === null || typeof value === 'string';
}

function isCachedBan(value: unknown): value is PublicCheckBan {
	return (
		isRecord(value) &&
		typeof value.id === 'number' &&
		typeof value.playerName === 'string' &&
		typeof value.reason === 'string' &&
		typeof value.createdAt === 'string' &&
		isNullableIsoString(value.expiresAt) &&
		typeof value.permanent === 'boolean'
	);
}

function isCachedComms(value: unknown): value is PublicCheckComms {
	return (
		isRecord(value) &&
		typeof value.id === 'number' &&
		typeof value.type === 'string' &&
		typeof value.reason === 'string' &&
		typeof value.createdAt === 'string' &&
		isNullableIsoString(value.expiresAt) &&
		typeof value.permanent === 'boolean'
	);
}

export function parseCachedPublicCheck(
	raw: string,
	expectedQuery: PublicCheckQuery
): PublicCheckSuccess | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(parsed)) return null;
	if (parsed.schemaVersion !== 1) return null;
	const query = parsed.query;
	if (!isRecord(query) || query.type !== expectedQuery.type || query.value !== expectedQuery.value) {
		return null;
	}
	if (typeof parsed.checkedAt !== 'string') return null;
	if (typeof parsed.banned !== 'boolean' || typeof parsed.commsBanned !== 'boolean') return null;
	if (!Array.isArray(parsed.comms) || !parsed.comms.every(isCachedComms)) return null;
	if (parsed.ban !== null && !isCachedBan(parsed.ban)) return null;
	return parsed as unknown as PublicCheckSuccess;
}

export function serializeCachedPublicCheck(body: PublicCheckSuccess): string {
	return JSON.stringify(body);
}

function isActiveAt(permanent: boolean, expiresAt: string | null, nowMs: number): boolean {
	if (permanent) return true;
	if (typeof expiresAt !== 'string') return false;
	const expiresMs = Date.parse(expiresAt);
	return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

/**
 * Re-evaluate a cached v1 payload at the current request instant. Expiry is
 * strict: `expiresAt === now` is inactive. Never mutates the input.
 */
export function reEvaluateCachedPublicCheck(body: PublicCheckSuccess, now: Date): PublicCheckSuccess {
	const nowMs = now.getTime();
	const ban = body.ban && isActiveAt(body.ban.permanent, body.ban.expiresAt, nowMs) ? body.ban : null;
	const comms = body.comms.filter((comm) => isActiveAt(comm.permanent, comm.expiresAt, nowMs));
	return {
		...body,
		checkedAt: now.toISOString(),
		banned: ban !== null,
		ban,
		commsBanned: comms.length > 0,
		comms
	};
}

/** Identity + associated IP metadata supplied by ban/comms mutations. */
export interface PublicCheckCacheTarget {
	readonly steamId?: string | null;
	readonly steamIdLegacy?: string | null;
	readonly playerIp?: string | null;
	readonly playerIpLegacy?: string | null;
	readonly ip?: string | null;
}

export interface PublicCheckInvalidationResult {
	readonly keys: string[];
	readonly deleted: number;
	readonly failed: boolean;
}

export interface PublicCheckInvalidationOptions {
	readonly logger?: PublicApiLogger;
	readonly throwOnError?: boolean;
}

function addSteamKey(keys: Set<string>, raw: string | null | undefined): void {
	if (typeof raw !== 'string') return;
	const parsed = tryParseSteamId(raw);
	if (parsed) keys.add(publicCheckCacheKey({ type: 'steamid', value: parsed.steam64 }));
}

function addIpKey(keys: Set<string>, raw: string | null | undefined): void {
	if (typeof raw !== 'string') return;
	const parsed = tryParseIpAddress(raw);
	if (parsed) keys.add(publicCheckCacheKey({ type: 'ip', value: parsed.ip }));
}

/**
 * Deterministic cache keys invalidated by a mutation target. Always includes
 * SteamID keys (canonical Steam64 from any accepted input form) and all
 * associated IP metadata keys, so a Steam-target ban that records the
 * player's last IP also invalidates any cached IP lookup for that metadata.
 */
export function publicCheckCacheKeysForTarget(target: PublicCheckCacheTarget): string[] {
	const keys = new Set<string>();
	addSteamKey(keys, target.steamId);
	addSteamKey(keys, target.steamIdLegacy);
	addIpKey(keys, target.playerIp);
	addIpKey(keys, target.playerIpLegacy);
	addIpKey(keys, target.ip);
	return [...keys];
}

function aggregateKeys(targets: readonly PublicCheckCacheTarget[]): string[] {
	const keys = new Set<string>();
	for (const target of targets) {
		for (const key of publicCheckCacheKeysForTarget(target)) keys.add(key);
	}
	return [...keys];
}

/**
 * Invalidate all public-check cache entries for one or more mutation targets.
 * Best-effort by default: a Redis outage is logged as a structured error and
 * reported via `failed`, but never fails the already-committed mutation.
 */
export async function invalidatePublicCheckCache(
	redis: RedisLike | null | undefined,
	targets: PublicCheckCacheTarget | readonly PublicCheckCacheTarget[],
	options: PublicCheckInvalidationOptions = {}
): Promise<PublicCheckInvalidationResult> {
	const list = Array.isArray(targets)
		? (targets as readonly PublicCheckCacheTarget[])
		: [targets as PublicCheckCacheTarget];
	const keys = aggregateKeys(list);
	if (!redis || keys.length === 0) return { keys, deleted: 0, failed: false };
	try {
		const deleted = await redis.del(...keys);
		return { keys, deleted, failed: false };
	} catch (error) {
		if (options.throwOnError) throw error;
		logRedisFailure(options.logger, 'cache_invalidation', error);
		return { keys, deleted: 0, failed: true };
	}
}

/** Invalidation hook for ban mutations: SteamID plus associated IP metadata. */
export async function invalidateBanCache(
	redis: RedisLike | null | undefined,
	target: PublicCheckCacheTarget | readonly PublicCheckCacheTarget[],
	options: PublicCheckInvalidationOptions = {}
): Promise<PublicCheckInvalidationResult> {
	return invalidatePublicCheckCache(redis, target, options);
}

/** Invalidation hook for comms mutations: SteamID-scoped cache keys. */
export async function invalidateCommsCache(
	redis: RedisLike | null | undefined,
	target: PublicCheckCacheTarget | readonly PublicCheckCacheTarget[],
	options: PublicCheckInvalidationOptions = {}
): Promise<PublicCheckInvalidationResult> {
	return invalidatePublicCheckCache(redis, target, options);
}
