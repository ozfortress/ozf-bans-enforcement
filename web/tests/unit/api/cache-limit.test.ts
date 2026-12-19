import { describe, expect, it } from 'vitest';
import {
	invalidateBanCache,
	invalidateCommsCache,
	parseCachedPublicCheck,
	publicCheckCacheKey,
	publicCheckCacheKeysForTarget,
	reEvaluateCachedPublicCheck,
	serializeCachedPublicCheck
} from '../../../src/lib/server/api/cache';
import type { PublicCheckQuery, PublicCheckSuccess } from '../../../src/lib/server/api/public-check';
import type { PublicApiLogger } from '../../../src/lib/server/api/logging';
import { resolveClientIp, trustedProxyHops } from '../../../src/lib/server/api/proxy';
import {
	consumePublicCheckRateLimit,
	fixedWindowStart,
	MemoryFixedWindowRateLimiter,
	publicCheckRateLimitKey
} from '../../../src/lib/server/api/rate-limit';
import { parseSteamId } from '../../../src/lib/server/domain/identity';
import { MemoryRedisClient, UnavailableRedisClient } from '../../helpers/redis';

const STEAM2 = 'STEAM_0:0:900000000';
const STEAM64 = parseSteamId(STEAM2).steam64;
const PLAYER_IP = '198.51.100.44';
const NOW_ISO = '2026-12-19T00:00:10.000Z';

const steamQuery: PublicCheckQuery = { type: 'steamid', value: STEAM64 };
const ipQuery: PublicCheckQuery = { type: 'ip', value: PLAYER_IP };

function sampleBody(overrides: Partial<PublicCheckSuccess> = {}): PublicCheckSuccess {
	return {
		schemaVersion: 1,
		checkedAt: NOW_ISO,
		query: steamQuery,
		banned: true,
		ban: {
			id: 42,
			playerName: 'Synthetic Player',
			reason: 'Synthetic reason',
			createdAt: '2026-12-01T00:00:00.000Z',
			expiresAt: '2026-12-19T00:00:30.000Z',
			permanent: false
		},
		commsBanned: true,
		comms: [
			{
				id: 7,
				type: 'mute',
				reason: 'Synthetic mute',
				createdAt: '2026-12-10T00:00:00.000Z',
				expiresAt: '2026-12-19T00:00:20.000Z',
				permanent: false
			},
			{
				id: 8,
				type: 'gag',
				reason: 'Synthetic permanent gag',
				createdAt: '2026-12-11T00:00:00.000Z',
				expiresAt: null,
				permanent: true
			}
		],
		...overrides
	};
}

function spyLogger(): { logger: PublicApiLogger; events: Array<Record<string, unknown>> } {
	const events: Array<Record<string, unknown>> = [];
	return {
		events,
		logger: {
			error(event) {
				events.push(event);
			}
		}
	};
}

describe('public check Redis cache keys and expiry semantics', () => {
	it('builds v1 identity keys for canonical Steam64 and IP addresses', () => {
		expect(publicCheckCacheKey(steamQuery)).toBe(`ozf:api:v1:check:steam64:${STEAM64}`);
		expect(publicCheckCacheKey(ipQuery)).toBe(`ozf:api:v1:check:ip:${PLAYER_IP}`);
		expect(publicCheckCacheKey({ type: 'ip', value: '2001:db8::25' })).toBe(
			'ozf:api:v1:check:ip:2001:db8::25'
		);
	});

	it('round-trips a cached payload, including negative results, and rejects mismatches', () => {
		const body = sampleBody();
		const serialized = serializeCachedPublicCheck(body);
		const parsed = parseCachedPublicCheck(serialized, steamQuery);
		expect(parsed).toEqual(body);

		const negative = sampleBody({
			banned: false,
			ban: null,
			commsBanned: false,
			comms: []
		});
		expect(parseCachedPublicCheck(serializeCachedPublicCheck(negative), steamQuery)).toEqual(negative);

		expect(parseCachedPublicCheck(serialized, ipQuery)).toBeNull();
		expect(parseCachedPublicCheck('not-json', steamQuery)).toBeNull();
		expect(
			parseCachedPublicCheck(JSON.stringify({ ...body, schemaVersion: 2 }), steamQuery)
		).toBeNull();
		expect(
			parseCachedPublicCheck(JSON.stringify({ ...body, comms: [{ id: 'bad' }] }), steamQuery)
		).toBeNull();
	});

	it('re-evaluates cached expiry at the request instant and drops entries at ends_at == now', () => {
		const body = sampleBody();

		const beforeBanExpiry = reEvaluateCachedPublicCheck(
			body,
			new Date('2026-12-19T00:00:19.999Z')
		);
		expect(beforeBanExpiry.checkedAt).toBe('2026-12-19T00:00:19.999Z');
		expect(beforeBanExpiry.banned).toBe(true);
		expect(beforeBanExpiry.ban?.id).toBe(42);
		expect(beforeBanExpiry.commsBanned).toBe(true);
		expect(beforeBanExpiry.comms.map((c) => c.id)).toEqual([7, 8]);

		// Timed comm expires exactly at 00:00:20; permanent gag remains.
		const atCommExpiry = reEvaluateCachedPublicCheck(body, new Date('2026-12-19T00:00:20.000Z'));
		expect(atCommExpiry.banned).toBe(true);
		expect(atCommExpiry.comms.map((c) => c.id)).toEqual([8]);
		expect(atCommExpiry.commsBanned).toBe(true);

		// Ban expires exactly at 00:00:30; permanent gag keeps commsBanned true.
		const atBanExpiry = reEvaluateCachedPublicCheck(body, new Date('2026-12-19T00:00:30.000Z'));
		expect(atBanExpiry.banned).toBe(false);
		expect(atBanExpiry.ban).toBeNull();
		expect(atBanExpiry.commsBanned).toBe(true);
		expect(atBanExpiry.comms.map((c) => c.id)).toEqual([8]);

		const permanentOnly = sampleBody({
			ban: { ...body.ban!, permanent: true, expiresAt: null },
			comms: []
		});
		const later = reEvaluateCachedPublicCheck(permanentOnly, new Date('2030-01-01T00:00:00.000Z'));
		expect(later.banned).toBe(true);
		expect(later.ban?.permanent).toBe(true);
		expect(later.commsBanned).toBe(false);
	});
});

describe('public check cache invalidation helpers', () => {
	it('invalidates SteamID keys from any accepted form plus associated IP metadata', async () => {
		const redis = new MemoryRedisClient();
		const steamKey = publicCheckCacheKey(steamQuery);
		const ipKey = publicCheckCacheKey(ipQuery);
		const unrelatedKey = publicCheckCacheKey({ type: 'steamid', value: '76561198860265729' });
		await redis.set(steamKey, 'steam');
		await redis.set(ipKey, 'ip');
		await redis.set(unrelatedKey, 'unrelated');

		const target = {
			steamId: STEAM2,
			steamIdLegacy: ` ${STEAM2} `,
			playerIp: PLAYER_IP,
			playerIpLegacy: PLAYER_IP
		};
		expect(publicCheckCacheKeysForTarget(target).sort()).toEqual([steamKey, ipKey].sort());

		const result = await invalidateBanCache(redis, target);
		expect(result.failed).toBe(false);
		expect(result.keys.sort()).toEqual([steamKey, ipKey].sort());
		expect(result.deleted).toBe(2);
		expect(await redis.get(steamKey)).toBeNull();
		expect(await redis.get(ipKey)).toBeNull();
		expect(await redis.get(unrelatedKey)).toBe('unrelated');
	});

	it('invalidates comms caches and canonicalizes IPv6/IP metadata targets', async () => {
		const redis = new MemoryRedisClient();
		const ipKey = publicCheckCacheKey({ type: 'ip', value: '2001:db8::25' });
		const steamKey = publicCheckCacheKey(steamQuery);
		await redis.set(ipKey, 'v6');
		await redis.set(steamKey, 'steam');

		const ipResult = await invalidateBanCache(redis, {
			steamId: null,
			playerIp: '2001:0DB8:0000:0000:0000:0000:0000:0025'
		});
		expect(ipResult.keys).toEqual([ipKey]);
		expect(ipResult.deleted).toBe(1);

		const commsResult = await invalidateCommsCache(redis, { steamId: STEAM2 });
		expect(commsResult.keys).toEqual([steamKey]);
		expect(commsResult.deleted).toBe(1);
		expect(await redis.get(steamKey)).toBeNull();
	});

	it('logs a structured error and stays best-effort when Redis is unavailable', async () => {
		const { logger, events } = spyLogger();
		const result = await invalidateBanCache(
			new UnavailableRedisClient(),
			{ steamId: STEAM64, playerIp: PLAYER_IP },
			{ logger }
		);
		expect(result.failed).toBe(true);
		expect(result.deleted).toBe(0);
		expect(result.keys).toHaveLength(2);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			level: 'error',
			event: 'public_api.redis_unavailable',
			component: 'cache_invalidation',
			errorName: 'RedisUnavailableError',
			errorCode: 'ECONNREFUSED'
		});
		expect(JSON.stringify(events[0])).not.toContain('redis://');
	});
});

describe('public check fixed-window rate limiter', () => {
	const WINDOW_10S = Date.parse(NOW_ISO); // 2026-12-19T00:00:10.000Z

	it('allows the 600th request, denies the 601st with Retry-After, and resets next window', async () => {
		const redis = new MemoryRedisClient();
		const limiter = new MemoryFixedWindowRateLimiter();
		const consume = () =>
			consumePublicCheckRateLimit({
				redis,
				clientIp: '203.0.113.10',
				limit: 600,
				nowMs: WINDOW_10S,
				memoryLimiter: limiter
			});

		let last: Awaited<ReturnType<typeof consume>> | null = null;
		for (let i = 1; i <= 600; i += 1) {
			last = await consume();
			expect(last.allowed, `request ${i}`).toBe(true);
		}
		expect(last).toMatchObject({
			allowed: true,
			limit: 600,
			remaining: 0,
			resetAtMs: Date.parse('2026-12-19T00:01:00.000Z'),
			retryAfterSeconds: 50,
			source: 'redis',
			redisFailed: false
		});

		const denied = await consume();
		expect(denied).toMatchObject({
			allowed: false,
			limit: 600,
			remaining: 0,
			resetAtMs: Date.parse('2026-12-19T00:01:00.000Z'),
			retryAfterSeconds: 50,
			source: 'redis'
		});

		const nextWindow = await consumePublicCheckRateLimit({
			redis,
			clientIp: '203.0.113.10',
			limit: 600,
			nowMs: Date.parse('2026-12-19T00:01:00.000Z'),
			memoryLimiter: limiter
		});
		expect(nextWindow.allowed).toBe(true);
		expect(nextWindow.remaining).toBe(599);
		expect(nextWindow.resetAtMs).toBe(Date.parse('2026-12-19T00:02:00.000Z'));
		expect(publicCheckRateLimitKey('203.0.113.10', WINDOW_10S)).toBe(
			`ozf:api:v1:rate:203.0.113.10:${fixedWindowStart(WINDOW_10S)}`
		);
	});

	it('isolates buckets per client IP', async () => {
		const redis = new MemoryRedisClient();
		const limiter = new MemoryFixedWindowRateLimiter();
		const request = (clientIp: string) =>
			consumePublicCheckRateLimit({
				redis,
				clientIp,
				limit: 2,
				nowMs: WINDOW_10S,
				memoryLimiter: limiter
			});

		expect((await request('203.0.113.10')).allowed).toBe(true);
		expect((await request('203.0.113.10')).allowed).toBe(true);
		expect((await request('203.0.113.10')).allowed).toBe(false);
		const other = await request('203.0.113.11');
		expect(other.allowed).toBe(true);
		expect(other.remaining).toBe(1);
	});

	it('falls back to the per-instance memory limiter and logs when Redis fails', async () => {
		const { logger, events } = spyLogger();
		const memoryLimiter = new MemoryFixedWindowRateLimiter();
		const request = () =>
			consumePublicCheckRateLimit({
				redis: new UnavailableRedisClient(),
				clientIp: '203.0.113.20',
				limit: 2,
				nowMs: WINDOW_10S,
				memoryLimiter,
				logger
			});

		const first = await request();
		const second = await request();
		const third = await request();
		expect(first).toMatchObject({
			allowed: true,
			remaining: 1,
			source: 'memory',
			redisFailed: true
		});
		expect(second).toMatchObject({ allowed: true, remaining: 0, source: 'memory' });
		expect(third).toMatchObject({ allowed: false, remaining: 0, source: 'memory' });
		expect(events).toHaveLength(3);
		for (const event of events) {
			expect(event).toMatchObject({
				level: 'error',
				event: 'public_api.redis_unavailable',
				component: 'rate_limit'
			});
		}

		// A separate limiter instance starts clean (per-instance fallback state).
		const fresh = await consumePublicCheckRateLimit({
			redis: null,
			clientIp: '203.0.113.20',
			limit: 2,
			nowMs: WINDOW_10S,
			memoryLimiter: new MemoryFixedWindowRateLimiter()
		});
		expect(fresh.allowed).toBe(true);
		expect(fresh.remaining).toBe(1);
		expect(fresh.source).toBe('memory');
		expect(fresh.redisFailed).toBe(false);
	});
});

describe('trusted proxy client IP resolution', () => {
	function event(headers: Record<string, string>, adapterAddress?: string) {
		return {
			request: {
				headers: {
					get(name: string) {
						return headers[name.toLowerCase()] ?? null;
					}
				}
			},
			...(adapterAddress !== undefined ? { getClientAddress: () => adapterAddress } : {})
		};
	}

	it('ignores X-Forwarded-For entirely when no trusted proxy hop is configured', () => {
		const resolvedA = resolveClientIp(
			event({ 'x-forwarded-for': '203.0.113.1, 198.51.100.1' }, '127.0.0.1'),
			{}
		);
		const resolvedB = resolveClientIp(
			event({ 'x-forwarded-for': '203.0.113.99, 198.51.100.99' }, '127.0.0.1'),
			{}
		);
		expect(resolvedA).toBe('127.0.0.1');
		expect(resolvedB).toBe('127.0.0.1');
		expect(trustedProxyHops({})).toBe(0);
	});

	it('trusts only the configured right-hand hop so forged left-hand XFF values cannot reset limits', () => {
		const env = { TRUST_PROXY_HOPS: '1' };
		expect(trustedProxyHops(env)).toBe(1);
		const realClient = resolveClientIp(
			event({ 'x-forwarded-for': '203.0.113.77, 198.51.100.10' }, '127.0.0.1'),
			env
		);
		const forged = resolveClientIp(
			event({ 'x-forwarded-for': '203.0.113.88, 198.51.100.10' }, '127.0.0.1'),
			env
		);
		expect(realClient).toBe('198.51.100.10');
		expect(forged).toBe(realClient);

		const otherClient = resolveClientIp(
			event({ 'x-forwarded-for': '203.0.113.88, 198.51.100.11' }, '127.0.0.1'),
			env
		);
		expect(otherClient).toBe('198.51.100.11');
	});

	it('supports adapter-node ADDRESS_HEADER/XFF_DEPTH and direct-handler fallbacks', () => {
		const env = { ADDRESS_HEADER: 'X-Forwarded-For', XFF_DEPTH: '1' };
		expect(trustedProxyHops(env)).toBe(1);
		// adapter-node already resolved the right-most hop.
		expect(
			resolveClientIp(
				event({ 'x-forwarded-for': '203.0.113.77, 198.51.100.10' }, '198.51.100.10'),
				env
			)
		).toBe('198.51.100.10');
		// Without an adapter function, mirror adapter-node's extraction.
		expect(
			resolveClientIp(event({ 'x-forwarded-for': '203.0.113.77, 198.51.100.10' }), env)
		).toBe('198.51.100.10');

		const twoHops = { TRUST_PROXY_HOPS: '2' };
		expect(
			resolveClientIp(
				event({ 'x-forwarded-for': '203.0.113.77, 198.51.100.10, 10.0.0.1' }, '127.0.0.1'),
				twoHops
			)
		).toBe('198.51.100.10');

		// Missing/invalid configuration never trusts the header.
		expect(resolveClientIp(event({ 'x-forwarded-for': '203.0.113.77' }), {})).toBe('unknown');
		expect(resolveClientIp(event({ 'x-forwarded-for': '203.0.113.77' }), { XFF_DEPTH: 'nope' })).toBe(
			'unknown'
		);
		expect(
			resolveClientIp(event({ 'x-forwarded-for': '203.0.113.77' }, '::ffff:127.0.0.1'), {})
		).toBe('::ffff:7f00:1');
	});
});
