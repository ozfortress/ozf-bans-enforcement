import { fileURLToPath } from 'node:url';
import { between, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { createClient } from 'redis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	invalidateBanCache,
	invalidateCommsCache,
	publicCheckCacheKey
} from '../../src/lib/server/api/cache';
import {
	PublicCheckService,
	resolvePublicCheckApiConfig
} from '../../src/lib/server/api/check-service';
import type { PublicApiLogger } from '../../src/lib/server/api/logging';
import { resolveClientIp } from '../../src/lib/server/api/proxy';
import { createRedisClient, type ManagedRedisClient } from '../../src/lib/server/api/redis';
import { resetPublicCheckRuntimeForTests } from '../../src/lib/server/api/runtime';
import { closeAppDatabase } from '../../src/lib/server/db/client';
import { bans, comms } from '../../src/lib/server/db/schema';
import type { AppDatabase } from '../../src/lib/server/database';
import { parseSteamId } from '../../src/lib/server/domain/identity';
import { GET } from '../../src/routes/api/v1/bans/check/+server';
import { FakeClock } from '../helpers/clock';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';
import { MemoryRedisClient, UnavailableRedisClient } from '../helpers/redis';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const TEST_DATABASE_URL = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_SERVICE_PORTS.mariadb}/ozf_bans_test`;
const TEST_REDIS_URL = `redis://127.0.0.1:${TEST_SERVICE_PORTS.redis}/9`;

const NOW_ISO = '2026-12-19T00:00:10.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const LEGACY_MIN = 989_100;
const LEGACY_MAX = 989_199;

// Dedicated synthetic identities keep this file isolated from other integration
// suites/lane runs that share the synthetic 900000000 base.
const STEAM_ONE = parseSteamId('STEAM_0:0:987654321');
const STEAM_TWO = parseSteamId('STEAM_0:0:987654322');
const PLAYER_IP = '198.51.100.241';
const IP_TARGET = '192.0.2.231';

const ENV_DEFAULT = {
	API_CACHE_TTL_SECONDS: '30',
	API_RATE_LIMIT_PER_MINUTE: '600'
} as const;

function params(query: string): URLSearchParams {
	return new URL(`http://localhost/api/v1/bans/check?${query}`).searchParams;
}

function spyLogger(): { logger: PublicApiLogger; events: Array<Record<string, unknown>> } {
	const events: Array<Record<string, unknown>> = [];
	return { events, logger: { error: (event) => events.push(event) } };
}

function expectRateHeaders(
	headers: Record<string, string>,
	expected: { limit: number; remaining: number; resetMs: number }
): void {
	expect(headers['X-RateLimit-Limit']).toBe(String(expected.limit));
	expect(headers['X-RateLimit-Remaining']).toBe(String(expected.remaining));
	expect(headers['X-RateLimit-Reset']).toBe(String(Math.ceil(expected.resetMs / 1000)));
	expect(headers['content-type']).toBe('application/json; charset=utf-8');
	expect(headers['cache-control']).toBe('no-store');
}

describe.skipIf(!servicesEnabled)('public check API cache, invalidation, rate limit, outage', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	let rawRedis: ReturnType<typeof createClient>;
	let adapter: ManagedRedisClient;
	let nextLegacyId: number;
	const clock = new FakeClock(NOW_ISO);

	beforeAll(async () => {
		connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
			timezone: 'Z'
		});
		await connection.query("SET time_zone = '+00:00'");
		const drizzleDb = drizzle({ client: connection });
		await migrate(drizzleDb, {
			migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url))
		});
		db = drizzleDb;

		rawRedis = createClient({ url: TEST_REDIS_URL });
		rawRedis.on('error', () => {});
		await rawRedis.connect();
		adapter = createRedisClient(TEST_REDIS_URL);
	});

	afterAll(async () => {
		await rawRedis.flushDb();
		await adapter.close();
		await rawRedis.quit();
		await closeAppDatabase();
		await connection.end();
	});

	beforeEach(async () => {
		process.env.TEST_SERVICES = '1';
		clock.set(NOW_ISO);
		nextLegacyId = LEGACY_MIN;
		await rawRedis.flushDb();
		await db.delete(comms).where(between(comms.legacyId, LEGACY_MIN, LEGACY_MAX));
		await db.delete(bans).where(between(bans.legacyId, LEGACY_MIN, LEGACY_MAX));
	});

	afterEach(async () => {
		await db.delete(comms).where(between(comms.legacyId, LEGACY_MIN, LEGACY_MAX));
		await db.delete(bans).where(between(bans.legacyId, LEGACY_MIN, LEGACY_MAX));
		await resetPublicCheckRuntimeForTests();
	});

	async function insertBan(overrides: {
		targetType?: 'steam' | 'ip';
		steamId?: string | null;
		playerIp?: string | null;
		reason?: string;
		isPermanent?: boolean;
		endsAt?: Date | null;
		removedAt?: Date | null;
		removalKind?: 'unbanned' | 'deleted' | null;
	}): Promise<number> {
		const permanent = overrides.isPermanent ?? true;
		const isIp = overrides.targetType === 'ip';
		const [result] = await db.insert(bans).values({
			legacyId: nextLegacyId++,
			targetType: overrides.targetType ?? 'steam',
			steamId: isIp ? null : (overrides.steamId ?? STEAM_ONE.steam64),
			steamIdLegacy: isIp ? null : ` ${STEAM_ONE.steam2} `,
			playerIp: overrides.playerIp ?? (isIp ? IP_TARGET : PLAYER_IP),
			playerIpLegacy: overrides.playerIp ?? (isIp ? IP_TARGET : PLAYER_IP),
			playerName: 'Synthetic Cache Player',
			reason: overrides.reason ?? 'Synthetic cache reason',
			lengthSeconds: permanent ? null : 86_400,
			isPermanent: permanent,
			endsAt: overrides.endsAt ?? (permanent ? null : new Date(NOW_MS + 86_400_000)),
			removedAt: overrides.removedAt ?? null,
			removalKind: overrides.removalKind ?? null,
			createdAt: new Date('2026-12-18T00:00:00.000Z'),
			updatedAt: new Date('2026-12-18T00:00:00.000Z')
		});
		return Number(result.insertId);
	}

	async function insertComm(overrides: {
		steamId?: string;
		isPermanent?: boolean;
		endsAt?: Date | null;
		removedAt?: Date | null;
		removalKind?: 'unbanned' | 'deleted' | null;
	}): Promise<number> {
		const permanent = overrides.isPermanent ?? true;
		const [result] = await db.insert(comms).values({
			legacyId: nextLegacyId++,
			steamId: overrides.steamId ?? STEAM_TWO.steam64,
			steamIdLegacy: ` ${STEAM_TWO.steam2} `,
			playerName: 'Synthetic Comms Player',
			commType: 'mute',
			reason: 'Synthetic comms cache reason',
			lengthSeconds: permanent ? null : 3_600,
			isPermanent: permanent,
			endsAt: overrides.endsAt ?? (permanent ? null : new Date(NOW_MS + 3_600_000)),
			removedAt: overrides.removedAt ?? null,
			removalKind: overrides.removalKind ?? null,
			createdAt: new Date('2026-12-18T00:00:00.000Z'),
			updatedAt: new Date('2026-12-18T00:00:00.000Z')
		});
		return Number(result.insertId);
	}

	function service(overrides: {
		redis?: ReturnType<typeof createRedisClient> | MemoryRedisClient | UnavailableRedisClient | null;
		env?: Record<string, string>;
		logger?: PublicApiLogger;
	} = {}): PublicCheckService {
		return new PublicCheckService({
			db,
			clock,
			redis: 'redis' in overrides ? (overrides.redis ?? null) : adapter,
			env: overrides.env ?? { ...ENV_DEFAULT },
			...(overrides.logger ? { logger: overrides.logger } : {})
		});
	}

	it('serves MISS then HIT from Redis for positive and negative identities', async () => {
		await insertBan({ reason: 'Cached permanent ban' });
		const svc = service();

		const first = await svc.handle(params(`steamid=${STEAM_ONE.steam2}`), '198.51.100.1');
		expect(first.status).toBe(200);
		expect(first.headers['X-Cache']).toBe('MISS');
		expect(first.headers['cache-control']).toBe('no-store');
		expect(first.body).toMatchObject({
			schemaVersion: 1,
			checkedAt: NOW_ISO,
			query: { type: 'steamid', value: STEAM_ONE.steam64 },
			banned: true,
			commsBanned: false
		});
		expectRateHeaders(first.headers, { limit: 600, remaining: 599, resetMs: NOW_MS + 50_000 });

		const cacheKey = publicCheckCacheKey({ type: 'steamid', value: STEAM_ONE.steam64 });
		expect(await rawRedis.get(cacheKey)).toContain('Cached permanent ban');
		const ttl = await rawRedis.ttl(cacheKey);
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(30);

		// Steam3 input canonicalizes to the same identity key and hits.
		clock.advanceSeconds(1);
		const second = await svc.handle(params(`steamid=${encodeURIComponent(STEAM_ONE.steam3)}`), '198.51.100.1');
		expect(second.status).toBe(200);
		expect(second.headers['X-Cache']).toBe('HIT');
		expect(second.body).toEqual({ ...first.body, checkedAt: '2026-12-19T00:00:11.000Z' });

		// Negative results are cached too.
		const negativeKey = publicCheckCacheKey({ type: 'steamid', value: STEAM_TWO.steam64 });
		const miss = await svc.handle(params(`steamid=${STEAM_TWO.steam64}`), '198.51.100.1');
		expect(miss.status).toBe(200);
		expect(miss.headers['X-Cache']).toBe('MISS');
		expect(miss.body).toMatchObject({ banned: false, ban: null, commsBanned: false, comms: [] });
		expect(await rawRedis.get(negativeKey)).toContain('"banned":false');

		const hit = await svc.handle(params(`steamid=${STEAM_TWO.steam64}`), '198.51.100.1');
		expect(hit.status).toBe(200);
		expect(hit.headers['X-Cache']).toBe('HIT');
		expect(hit.body).toEqual(miss.body);
	});

	it('refreshes after invalidation helpers for ban/comms mutations and associated IP metadata', async () => {
		const banId = await insertBan({ reason: 'Ban to unban', playerIp: PLAYER_IP });
		const commId = await insertComm({ steamId: STEAM_TWO.steam64 });
		const ipBanId = await insertBan({
			targetType: 'ip',
			playerIp: IP_TARGET,
			reason: 'IP target ban'
		});
		const svc = service();
		const steamKey = publicCheckCacheKey({ type: 'steamid', value: STEAM_ONE.steam64 });
		const ipMetaKey = publicCheckCacheKey({ type: 'ip', value: PLAYER_IP });
		const commKey = publicCheckCacheKey({ type: 'steamid', value: STEAM_TWO.steam64 });
		const ipTargetKey = publicCheckCacheKey({ type: 'ip', value: IP_TARGET });

		expect((await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), '198.51.100.2')).headers['X-Cache']).toBe('MISS');
		expect((await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), '198.51.100.2')).headers['X-Cache']).toBe('HIT');
		expect((await svc.handle(params(`ip=${PLAYER_IP}`), '198.51.100.2')).body).toMatchObject({ banned: false });
		expect(await rawRedis.exists(steamKey)).toBe(1);
		expect(await rawRedis.exists(ipMetaKey)).toBe(1);

		// Mutation commits outside this task; the helper must drop identity + IP metadata.
		await db
			.update(bans)
			.set({ removedAt: new Date(NOW_MS), removalKind: 'unbanned' })
			.where(eq(bans.id, banId));
		const banInvalidation = await invalidateBanCache(adapter, {
			steamId: STEAM_ONE.steam2,
			playerIp: PLAYER_IP
		});
		expect(banInvalidation.failed).toBe(false);
		expect(banInvalidation.keys.sort()).toEqual([ipMetaKey, steamKey].sort());
		expect(banInvalidation.deleted).toBe(2);
		expect(await rawRedis.exists(steamKey)).toBe(0);
		expect(await rawRedis.exists(ipMetaKey)).toBe(0);

		const refreshed = await svc.handle(params(`steamid=${STEAM_ONE.steam2}`), '198.51.100.2');
		expect(refreshed.headers['X-Cache']).toBe('MISS');
		expect(refreshed.body).toMatchObject({ banned: false, ban: null });
		const cachedFalse = await svc.handle(params(`steamid=${STEAM_ONE.steam2}`), '198.51.100.2');
		expect(cachedFalse.headers['X-Cache']).toBe('HIT');
		expect(cachedFalse.body).toMatchObject({ banned: false, ban: null });

		// Comms cache is invalidated by comms mutations.
		const commHit = await svc.handle(params(`steamid=${STEAM_TWO.steam64}`), '198.51.100.2');
		expect(commHit.headers['X-Cache']).toBe('MISS');
		expect(commHit.body).toMatchObject({ commsBanned: true });
		expect((await svc.handle(params(`steamid=${STEAM_TWO.steam64}`), '198.51.100.2')).headers['X-Cache']).toBe('HIT');
		await db
			.update(comms)
			.set({ removedAt: new Date(NOW_MS), removalKind: 'unbanned' })
			.where(eq(comms.id, commId));
		const commInvalidation = await invalidateCommsCache(adapter, { steamId: STEAM_TWO.steam64 });
		expect(commInvalidation.keys).toEqual([commKey]);
		expect(commInvalidation.deleted).toBe(1);
		const commRefreshed = await svc.handle(params(`steamid=${STEAM_TWO.steam64}`), '198.51.100.2');
		expect(commRefreshed.headers['X-Cache']).toBe('MISS');
		expect(commRefreshed.body).toMatchObject({ commsBanned: false, comms: [] });

		// IP-target ban invalidates its IP key.
		const ipBanHit = await svc.handle(params(`ip=${IP_TARGET}`), '198.51.100.2');
		expect(ipBanHit.headers['X-Cache']).toBe('MISS');
		expect(ipBanHit.body).toMatchObject({ banned: true });
		await db
			.update(bans)
			.set({ removedAt: new Date(NOW_MS), removalKind: 'deleted' })
			.where(eq(bans.id, ipBanId));
		const ipInvalidation = await invalidateBanCache(adapter, { playerIp: IP_TARGET });
		expect(ipInvalidation.keys).toEqual([ipTargetKey]);
		expect(ipInvalidation.deleted).toBe(1);
		const ipRefreshed = await svc.handle(params(`ip=${IP_TARGET}`), '198.51.100.2');
		expect(ipRefreshed.headers['X-Cache']).toBe('MISS');
		expect(ipRefreshed.body).toMatchObject({ banned: false, ban: null });
	});

	it('re-evaluates cached expiry against the current fake-clock instant on HIT', async () => {
		const memory = new MemoryRedisClient({ clock });
		await insertBan({
			isPermanent: false,
			endsAt: new Date(NOW_MS + 10_000),
			reason: 'Timed ban expiring inside cache TTL'
		});
		await insertComm({
			steamId: STEAM_ONE.steam64,
			isPermanent: false,
			endsAt: new Date(NOW_MS + 20_000)
		});
		const svc = service({ redis: memory });

		const miss = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), '198.51.100.3');
		expect(miss.status).toBe(200);
		expect(miss.headers['X-Cache']).toBe('MISS');
		expect(miss.body).toMatchObject({ banned: true, commsBanned: true });
		expect((miss.body as { ban: { expiresAt: string } }).ban.expiresAt).toBe(
			'2026-12-19T00:00:20.000Z'
		);

		clock.advanceSeconds(5);
		const hit = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), '198.51.100.3');
		expect(hit.headers['X-Cache']).toBe('HIT');
		expect(hit.body).toMatchObject({
			checkedAt: '2026-12-19T00:00:15.000Z',
			banned: true,
			commsBanned: true
		});

		// At ends_at == now the ban is inactive even though the cached payload
		// still contains it; the live comm remains.
		clock.set(new Date(NOW_MS + 10_000));
		const atBanExpiry = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), '198.51.100.3');
		expect(atBanExpiry.headers['X-Cache']).toBe('HIT');
		expect(atBanExpiry.body).toMatchObject({
			checkedAt: '2026-12-19T00:00:20.000Z',
			banned: false,
			ban: null,
			commsBanned: true
		});
		expect((atBanExpiry.body as unknown as { comms: Array<{ id: number }> }).comms).toHaveLength(1);

		clock.set(new Date(NOW_MS + 20_000));
		const atCommExpiry = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), '198.51.100.3');
		expect(atCommExpiry.headers['X-Cache']).toBe('HIT');
		expect(atCommExpiry.body).toMatchObject({
			checkedAt: '2026-12-19T00:00:30.000Z',
			banned: false,
			ban: null,
			commsBanned: false,
			comms: []
		});

		// At exactly TTL=30s after the fill the fake Redis key expires -> MISS.
		clock.set(new Date(NOW_MS + 30_000));
		const afterTtl = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), '198.51.100.3');
		expect(afterTtl.headers['X-Cache']).toBe('MISS');
		expect(afterTtl.body).toMatchObject({
			checkedAt: '2026-12-19T00:00:40.000Z',
			banned: false,
			commsBanned: false
		});
	});

	it('enforces the 600/min boundary with exact headers, 429 JSON, Retry-After, and window reset', async () => {
		await insertBan({ isPermanent: true, reason: 'Rate limit test ban' });
		const svc = service();
		const clientIp = '203.0.113.150';
		const windowResetMs = Date.parse('2026-12-19T00:01:00.000Z');

		let last: Awaited<ReturnType<PublicCheckService['handle']>> | null = null;
		for (let i = 1; i <= 600; i += 1) {
			last = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
			expect(last.status, `request ${i}`).toBe(200);
		}
		expect(last).not.toBeNull();
		expect(last!.headers['X-Cache']).toBe('HIT');
		expectRateHeaders(last!.headers, { limit: 600, remaining: 0, resetMs: windowResetMs });
		expect(last!.headers['Retry-After']).toBeUndefined();

		const blocked = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
		expect(blocked.status).toBe(429);
		expect(blocked.body).toEqual({
			error: { code: 'rate_limited', message: 'Too many requests' }
		});
		expectRateHeaders(blocked.headers, { limit: 600, remaining: 0, resetMs: windowResetMs });
		expect(blocked.headers['Retry-After']).toBe('50');
		expect(blocked.headers['X-Cache']).toBe('BYPASS');

		clock.set(new Date(Date.parse('2026-12-19T00:00:59.999Z')));
		const stillBlocked = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
		expect(stillBlocked.status).toBe(429);
		expect(stillBlocked.headers['Retry-After']).toBe('1');

		clock.set(new Date('2026-12-19T00:01:00.000Z'));
		const reset = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
		expect(reset.status).toBe(200);
		expectRateHeaders(reset.headers, {
			limit: 600,
			remaining: 599,
			resetMs: Date.parse('2026-12-19T00:02:00.000Z')
		});
	});

	it('isolates rate limits per trusted client IP and ignores forged left-hand XFF hops', async () => {
		await insertBan({ isPermanent: true, reason: 'XFF test ban' });
		const env = { ...ENV_DEFAULT, TRUST_PROXY_HOPS: '1', API_RATE_LIMIT_PER_MINUTE: '2' } as const;
		const svc = service({ env: { ...env } });

		const call = async (forwardedFor: string) => {
			const clientIp = resolveClientIp(
				{
					request: { headers: new Headers({ 'x-forwarded-for': forwardedFor }) },
					getClientAddress: () => '127.0.0.1'
				},
				env
			);
			return { clientIp, response: await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp) };
		};

		const first = await call('203.0.113.77, 198.51.100.10');
		expect(first.clientIp).toBe('198.51.100.10');
		expect(first.response.status).toBe(200);
		expect(first.response.headers['X-RateLimit-Remaining']).toBe('1');

		const second = await call('203.0.113.77, 198.51.100.10');
		expect(second.clientIp).toBe('198.51.100.10');
		expect(second.response.status).toBe(200);
		expect(second.response.headers['X-RateLimit-Remaining']).toBe('0');

		// Forging a new left-hand XFF value keeps the same trusted client hop.
		const forged = await call('203.0.113.88, 198.51.100.10');
		expect(forged.clientIp).toBe('198.51.100.10');
		expect(forged.response.status).toBe(429);
		expect(forged.response.headers['Retry-After']).toBe('50');
		expect(forged.response.headers['X-RateLimit-Remaining']).toBe('0');

		// A genuinely different client (different trusted right-most hop) is isolated.
		const other = await call('203.0.113.77, 198.51.100.11');
		expect(other.clientIp).toBe('198.51.100.11');
		expect(other.response.status).toBe(200);
		expect(other.response.headers['X-RateLimit-Remaining']).toBe('1');
	});

	it('fallback on Redis outage: BYPASS, DB decision, in-memory limit, structured log, never 500', async () => {
		await insertBan({ isPermanent: true, reason: 'Redis outage ban' });
		const { logger, events } = spyLogger();
		const svc = service({
			redis: new UnavailableRedisClient(),
			env: { API_CACHE_TTL_SECONDS: '30', API_RATE_LIMIT_PER_MINUTE: '2' },
			logger
		});
		const clientIp = '203.0.113.200';

		const first = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
		expect(first.status).toBe(200);
		expect(first.headers['X-Cache']).toBe('BYPASS');
		expect(first.body).toMatchObject({ banned: true, ban: { reason: 'Redis outage ban' } });
		expectRateHeaders(first.headers, { limit: 2, remaining: 1, resetMs: NOW_MS + 50_000 });

		const second = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
		expect(second.status).toBe(200);
		expect(second.headers['X-Cache']).toBe('BYPASS');
		expect(second.headers['X-RateLimit-Remaining']).toBe('0');

		const third = await svc.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
		expect(third.status).toBe(429);
		expect(third.body).toEqual({
			error: { code: 'rate_limited', message: 'Too many requests' }
		});
		expect(third.headers['Retry-After']).toBe('50');
		expect(third.headers['X-RateLimit-Limit']).toBe('2');
		expect(third.headers['X-RateLimit-Remaining']).toBe('0');
		expect(third.headers['X-Cache']).toBe('BYPASS');

		expect(events.length).toBeGreaterThanOrEqual(5);
		expect(events.some((e) => e.component === 'rate_limit')).toBe(true);
		expect(events.some((e) => e.component === 'cache_get')).toBe(true);
		for (const event of events) {
			expect(event).toMatchObject({
				level: 'error',
				event: 'public_api.redis_unavailable'
			});
			expect(JSON.stringify(event)).not.toContain('redis://');
			expect(JSON.stringify(event)).not.toContain(clientIp);
		}

		// A separate service instance has its own in-memory fallback bucket.
		const otherInstance = service({
			redis: new UnavailableRedisClient(),
			env: { API_CACHE_TTL_SECONDS: '30', API_RATE_LIMIT_PER_MINUTE: '2' },
			logger
		});
		const fresh = await otherInstance.handle(params(`steamid=${STEAM_ONE.steam64}`), clientIp);
		expect(fresh.status).toBe(200);
		expect(fresh.headers['X-RateLimit-Remaining']).toBe('1');
	});

	it('wires the SvelteKit route with runtime Redis, X-Cache, rate headers, and forged XFF resistance', async () => {
		await insertBan({ isPermanent: true, reason: 'Route cache ban' });
		const saved = {
			DATABASE_URL: process.env.DATABASE_URL,
			REDIS_URL: process.env.REDIS_URL,
			TRUST_PROXY_HOPS: process.env.TRUST_PROXY_HOPS,
			API_CACHE_TTL_SECONDS: process.env.API_CACHE_TTL_SECONDS,
			API_RATE_LIMIT_PER_MINUTE: process.env.API_RATE_LIMIT_PER_MINUTE
		};
		process.env.DATABASE_URL = TEST_DATABASE_URL;
		process.env.REDIS_URL = TEST_REDIS_URL;
		process.env.TRUST_PROXY_HOPS = '1';
		process.env.API_CACHE_TTL_SECONDS = '30';
		process.env.API_RATE_LIMIT_PER_MINUTE = '2';
		await closeAppDatabase();
		await resetPublicCheckRuntimeForTests();
		const url = new URL(
			`http://localhost/api/v1/bans/check?steamid=${encodeURIComponent(STEAM_ONE.steam2)}`
		);
		const routeGet = (forwardedFor: string) =>
			GET({
				url,
				request: { headers: new Headers({ 'x-forwarded-for': forwardedFor }) },
				getClientAddress: () => '127.0.0.1'
			} as never);

		try {
			const miss = await routeGet('203.0.113.77, 198.51.100.20');
			expect(miss.status).toBe(200);
			expect(miss.headers.get('x-cache')).toBe('MISS');
			expect(miss.headers.get('x-ratelimit-limit')).toBe('2');
			expect(miss.headers.get('x-ratelimit-remaining')).toBe('1');
			expect(miss.headers.get('cache-control')).toBe('no-store');

			const hit = await routeGet('203.0.113.77, 198.51.100.20');
			expect(hit.status).toBe(200);
			expect(hit.headers.get('x-cache')).toBe('HIT');
			expect(hit.headers.get('x-ratelimit-remaining')).toBe('0');

			const forged = await routeGet('203.0.113.88, 198.51.100.20');
			expect(forged.status).toBe(429);
			const retryAfter = Number(forged.headers.get('retry-after'));
			expect(Number.isFinite(retryAfter)).toBe(true);
			expect(retryAfter).toBeGreaterThanOrEqual(1);
			expect(retryAfter).toBeLessThanOrEqual(60);
			expect(await forged.json()).toEqual({
				error: { code: 'rate_limited', message: 'Too many requests' }
			});

			const otherClient = await routeGet('203.0.113.88, 198.51.100.21');
			expect(otherClient.status).toBe(200);
			expect(otherClient.headers.get('x-cache')).toBe('HIT');
		} finally {
			await closeAppDatabase();
			await resetPublicCheckRuntimeForTests();
			for (const [key, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});

	it('resolves API config from env overrides and rejects invalid overrides', async () => {
		const config = await resolvePublicCheckApiConfig(db, {
			API_CACHE_TTL_SECONDS: '7',
			API_RATE_LIMIT_PER_MINUTE: '9'
		});
		expect(config).toEqual({ cacheTtlSeconds: 7, rateLimitPerMinute: 9 });

		await expect(
			resolvePublicCheckApiConfig(db, { API_CACHE_TTL_SECONDS: 'not-a-number' })
		).rejects.toMatchObject({ code: 'settings.invalid_env_override', status: 500 });
	});
});
