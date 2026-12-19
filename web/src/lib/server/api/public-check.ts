import { and, eq } from 'drizzle-orm';
import type { AppDatabase } from '../database';
import { bans, comms } from '../db/schema';
import { systemClock, type Clock } from '../domain/clock';
import { ValidationCodes, ValidationError } from '../domain/errors';
import { parseIpAddress, parseSteamId } from '../domain/identity';
import {
	activeBanCondition,
	activeCommsCondition,
	banPrecedenceOrder,
	commsPrecedenceOrder
} from '../domain/queries';
import { parseUtcTimestamp } from '../domain/time';
import { ConfigError } from '../errors';

/**
 * Frozen public ban-check API v1.
 *
 * Endpoint: `GET /api/v1/bans/check` with exactly one of `steamid`
 * (Steam2/Steam3/Steam64) or `ip` (IPv4/IPv6).
 *
 * Privacy: only the allowlisted fields below are selected from MariaDB and
 * serialized. Admin identity, stored/admin IPs, email, notes, comments, source,
 * and every other private column are never selected or returned. The `query`
 * object echoes only the canonicalized identity supplied by the caller.
 */

export const PUBLIC_CHECK_SCHEMA_VERSION = 1 as const;

export const PublicCheckErrorCodes = {
	QueryRequired: 'query_required',
	AmbiguousQuery: 'ambiguous_query',
	InvalidSteamId: ValidationCodes.InvalidSteamId,
	SteamIdRequired: ValidationCodes.IdentityRequired,
	InvalidIp: ValidationCodes.InvalidIp,
	IpRequired: ValidationCodes.IpRequired,
	InternalError: 'internal_error'
} as const;

export interface PublicCheckQuery {
	readonly type: 'steamid' | 'ip';
	readonly value: string;
}

export interface PublicCheckBan {
	readonly id: number;
	readonly playerName: string;
	readonly reason: string;
	readonly createdAt: string;
	readonly expiresAt: string | null;
	readonly permanent: boolean;
}

export interface PublicCheckComms {
	readonly id: number;
	readonly type: string;
	readonly reason: string;
	readonly createdAt: string;
	readonly expiresAt: string | null;
	readonly permanent: boolean;
}

export interface PublicCheckSuccess {
	readonly schemaVersion: typeof PUBLIC_CHECK_SCHEMA_VERSION;
	readonly checkedAt: string;
	readonly query: PublicCheckQuery;
	readonly banned: boolean;
	readonly ban: PublicCheckBan | null;
	readonly commsBanned: boolean;
	readonly comms: readonly PublicCheckComms[];
}

export interface PublicCheckErrorBody {
	readonly error: {
		readonly code: string;
		readonly message: string;
	};
}

export type PublicCheckResult =
	| { readonly status: 200; readonly body: PublicCheckSuccess }
	| { readonly status: 400; readonly body: PublicCheckErrorBody };

export interface PublicCheckOptions {
	clock?: Clock;
}

export interface PublicCheckHttpResult {
	readonly status: number;
	readonly body: PublicCheckSuccess | PublicCheckErrorBody;
}

export const PUBLIC_CHECK_JSON_HEADERS = {
	'content-type': 'application/json; charset=utf-8',
	'cache-control': 'no-store'
} as const;

function validationMessage(code: string): string {
	switch (code) {
		case ValidationCodes.IdentityRequired:
			return 'Steam ID is required';
		case ValidationCodes.InvalidSteamId:
			return 'Invalid Steam ID';
		case ValidationCodes.IpRequired:
			return 'IP address is required';
		case ValidationCodes.InvalidIp:
			return 'Invalid IP address';
		default:
			return 'Invalid query';
	}
}

/**
 * Validate and canonicalize the query string.
 *
 * @throws {ConfigError} with status 400 and one of the stable
 *   `PublicCheckErrorCodes` codes.
 */
export function parsePublicCheckQuery(searchParams: URLSearchParams): PublicCheckQuery {
	const steamValues = searchParams.getAll('steamid');
	const ipValues = searchParams.getAll('ip');

	if (steamValues.length === 0 && ipValues.length === 0) {
		throw new ConfigError(
			PublicCheckErrorCodes.QueryRequired,
			'Exactly one of steamid or ip is required',
			{ status: 400 }
		);
	}
	if (
		(steamValues.length > 0 && ipValues.length > 0) ||
		steamValues.length > 1 ||
		ipValues.length > 1
	) {
		throw new ConfigError(
			PublicCheckErrorCodes.AmbiguousQuery,
			'Exactly one of steamid or ip is required',
			{ status: 400 }
		);
	}

	if (steamValues.length === 1) {
		try {
			const parsed = parseSteamId(steamValues[0]);
			return { type: 'steamid', value: parsed.steam64 };
		} catch (error) {
			if (error instanceof ValidationError) {
				throw new ConfigError(error.code, validationMessage(error.code), { status: 400 });
			}
			throw error;
		}
	}

	try {
		const parsed = parseIpAddress(ipValues[0]);
		return { type: 'ip', value: parsed.ip };
	} catch (error) {
		if (error instanceof ValidationError) {
			throw new ConfigError(error.code, validationMessage(error.code), { status: 400 });
		}
		throw error;
	}
}

function isoOrNull(value: Date | string | null, field: string): string | null {
	if (value === null) return null;
	return parseUtcTimestamp(value, field).toISOString();
}

function toPublicBan(row: {
	id: number;
	playerName: string;
	reason: string;
	createdAt: Date | string;
	endsAt: Date | string | null;
	isPermanent: boolean | number;
}): PublicCheckBan {
	const permanent = Boolean(row.isPermanent);
	return {
		id: Number(row.id),
		playerName: row.playerName,
		reason: row.reason,
		createdAt: parseUtcTimestamp(row.createdAt, 'created_at').toISOString(),
		expiresAt: permanent ? null : isoOrNull(row.endsAt, 'ends_at'),
		permanent
	};
}

function toPublicComm(row: {
	id: number;
	commType: string;
	reason: string;
	createdAt: Date | string;
	endsAt: Date | string | null;
	isPermanent: boolean | number;
}): PublicCheckComms {
	const permanent = Boolean(row.isPermanent);
	return {
		id: Number(row.id),
		type: row.commType,
		reason: row.reason,
		createdAt: parseUtcTimestamp(row.createdAt, 'created_at').toISOString(),
		expiresAt: permanent ? null : isoOrNull(row.endsAt, 'ends_at'),
		permanent
	};
}

/**
 * Query active bans/comms for a validated identity at the clock's current
 * instant. Active rows: `removed_at IS NULL AND (is_permanent = 1 OR
 * ends_at > now)`. The selected ban follows `is_permanent DESC, created_at
 * DESC, id DESC`; every active comm for the SteamID is returned in the same
 * order. IP queries match only IP-target bans and return no comms.
 */
export async function checkPublicBan(
	db: AppDatabase,
	searchParams: URLSearchParams,
	options: PublicCheckOptions = {}
): Promise<PublicCheckSuccess> {
	const query = parsePublicCheckQuery(searchParams);
	const clock = options.clock ?? systemClock;
	const now = clock.now();
	if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
		throw new TypeError('public check requires a valid clock');
	}
	const checkedAt = now.toISOString();

	let banRow:
		| {
				id: number;
				playerName: string;
				reason: string;
				createdAt: Date | string;
				endsAt: Date | string | null;
				isPermanent: boolean | number;
		  }
		| undefined;
	let commRows: Array<{
		id: number;
		commType: string;
		reason: string;
		createdAt: Date | string;
		endsAt: Date | string | null;
		isPermanent: boolean | number;
	}> = [];

	const banColumns = {
		id: bans.id,
		playerName: bans.playerName,
		reason: bans.reason,
		createdAt: bans.createdAt,
		endsAt: bans.endsAt,
		isPermanent: bans.isPermanent
	};

	if (query.type === 'steamid') {
		const rows = await db
			.select(banColumns)
			.from(bans)
			.where(
				and(
					eq(bans.targetType, 'steam'),
					eq(bans.steamId, query.value),
					activeBanCondition(now)
				)
			)
			.orderBy(...banPrecedenceOrder())
			.limit(1);
		banRow = rows[0];

		commRows = await db
			.select({
				id: comms.id,
				commType: comms.commType,
				reason: comms.reason,
				createdAt: comms.createdAt,
				endsAt: comms.endsAt,
				isPermanent: comms.isPermanent
			})
			.from(comms)
			.where(and(eq(comms.steamId, query.value), activeCommsCondition(now)))
			.orderBy(...commsPrecedenceOrder());
	} else {
		const rows = await db
			.select(banColumns)
			.from(bans)
			.where(
				and(
					eq(bans.targetType, 'ip'),
					eq(bans.playerIp, query.value),
					activeBanCondition(now)
				)
			)
			.orderBy(...banPrecedenceOrder())
			.limit(1);
		banRow = rows[0];
	}

	const ban = banRow ? toPublicBan(banRow) : null;
	const activeComms = commRows.map(toPublicComm);

	return {
		schemaVersion: PUBLIC_CHECK_SCHEMA_VERSION,
		checkedAt,
		query: { type: query.type, value: query.value },
		banned: ban !== null,
		ban,
		commsBanned: activeComms.length > 0,
		comms: activeComms
	};
}

/**
 * Service-level HTTP adapter: maps validation failures to the frozen 400 JSON
 * envelope and otherwise returns the 200 payload.
 */
export async function handlePublicCheckRequest(
	db: AppDatabase,
	searchParams: URLSearchParams,
	options: PublicCheckOptions = {}
): Promise<PublicCheckHttpResult> {
	try {
		const body = await checkPublicBan(db, searchParams, options);
		return { status: 200, body };
	} catch (error) {
		if (error instanceof ConfigError) {
			return {
				status: error.status,
				body: { error: { code: error.code, message: error.message } }
			};
		}
		throw error;
	}
}

export function publicCheckJsonResponse(result: PublicCheckHttpResult): Response {
	return new Response(JSON.stringify(result.body), {
		status: result.status,
		headers: PUBLIC_CHECK_JSON_HEADERS
	});
}

export function internalErrorBody(): PublicCheckErrorBody {
	return {
		error: { code: PublicCheckErrorCodes.InternalError, message: 'Internal server error' }
	};
}
