import { fileURLToPath } from 'node:url';
import { between, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, afterEach, beforeEach, beforeAll, describe, expect, it } from 'vitest';
import {
	PUBLIC_CHECK_SCHEMA_VERSION,
	PublicCheckErrorCodes,
	handlePublicCheckRequest,
	type PublicCheckErrorBody,
	type PublicCheckSuccess
} from '../../src/lib/server/api/public-check';
import type { AppDatabase } from '../../src/lib/server/database';
import { admins, bans, comms } from '../../src/lib/server/db/schema';
import { closeAppDatabase } from '../../src/lib/server/db/client';
import { parseSteamId } from '../../src/lib/server/domain/identity';
import { GET } from '../../src/routes/api/v1/bans/check/+server';
import { FakeClock } from '../helpers/clock';
import {
	SYNTHETIC_ADMIN_HASH,
	syntheticEmail,
	syntheticIp,
	syntheticSteamId
} from '../helpers/factories';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const TEST_DATABASE_URL = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_SERVICE_PORTS.mariadb}/ozf_bans_test`;

const NOW_ISO = '2026-12-19T00:00:00.000Z';
const NOW = new Date(NOW_ISO);
const LEGACY_MIN = 991_000;
const LEGACY_MAX = 991_999;

const ADMIN_USERNAME = 'synthetic_api_admin';
const ADMIN_EMAIL = syntheticEmail('api-check-admin');
const ADMIN_IP = '203.0.113.55';
const PLAYER_IP = '198.51.100.44';
const PRIVATE_SOURCE = 'Synthetic Private Source Label';
const PRIVATE_REMOVAL_REASON = 'Synthetic private removal reason';
const PRIVATE_NOTE_BODY = 'Synthetic private note body';

const STEAM_ONE = parseSteamId(syntheticSteamId(1));
const STEAM_TWO = parseSteamId(syntheticSteamId(2));
const STEAM_THREE = parseSteamId(syntheticSteamId(3));

const TOP_KEYS = ['ban', 'banned', 'checkedAt', 'comms', 'commsBanned', 'query', 'schemaVersion'];
const BAN_KEYS = ['createdAt', 'expiresAt', 'id', 'permanent', 'playerName', 'reason'];
const COMM_KEYS = ['createdAt', 'expiresAt', 'id', 'permanent', 'reason', 'type'];

function expectSuccess(result: { status: number; body: unknown }): PublicCheckSuccess {
	expect(result.status).toBe(200);
	return result.body as PublicCheckSuccess;
}

function expectError(result: { status: number; body: unknown }, code: string): PublicCheckErrorBody {
	expect(result.status).toBe(400);
	const body = result.body as PublicCheckErrorBody;
	expect(Object.keys(body)).toEqual(['error']);
	expect(Object.keys(body.error).sort()).toEqual(['code', 'message']);
	expect(body.error.code).toBe(code);
	expect(typeof body.error.message).toBe('string');
	return body;
}

describe.skipIf(!servicesEnabled)('public ban-check API v1 (MariaDB 11)', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	let adminId: number;
	let nextLegacyId: number;
	const clock = new FakeClock(NOW_ISO);
	const previousDatabaseUrl = process.env.DATABASE_URL;

	beforeAll(async () => {
		process.env.DATABASE_URL = TEST_DATABASE_URL;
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
	});

	afterAll(async () => {
		await closeAppDatabase();
		await connection.end();
		if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
		else process.env.DATABASE_URL = previousDatabaseUrl;
	});

	async function cleanup(): Promise<void> {
		await db.delete(comms).where(between(comms.legacyId, LEGACY_MIN, LEGACY_MAX));
		await db.delete(bans).where(between(bans.legacyId, LEGACY_MIN, LEGACY_MAX));
		await db.delete(admins).where(eq(admins.username, ADMIN_USERNAME));
	}

	beforeEach(async () => {
		clock.set(NOW_ISO);
		nextLegacyId = LEGACY_MIN;
		await cleanup();
		const [result] = await db.insert(admins).values({
			username: ADMIN_USERNAME,
			email: ADMIN_EMAIL,
			passwordHash: SYNTHETIC_ADMIN_HASH,
			capabilities: [],
			isOwner: false,
			isActive: true
		});
		adminId = Number(result.insertId);
	});

	afterEach(async () => {
		await cleanup();
	});

	async function insertBan(overrides: {
		targetType?: 'steam' | 'ip';
		steamId?: string | null;
		playerIp?: string | null;
		playerName?: string;
		reason?: string;
		lengthSeconds?: number | null;
		isPermanent?: boolean;
		endsAt?: Date | null;
		createdAt?: Date;
		removedAt?: Date | null;
		removalKind?: 'unbanned' | 'deleted' | null;
	}): Promise<number> {
		const permanent = overrides.isPermanent ?? false;
		const isIp = overrides.targetType === 'ip';
		const values = {
			legacyId: nextLegacyId++,
			targetType: overrides.targetType ?? 'steam',
			steamId: overrides.steamId ?? (isIp ? null : STEAM_ONE.steam64),
			steamIdLegacy: isIp ? null : ` ${STEAM_ONE.steam2} `,
			playerIp: overrides.playerIp ?? (isIp ? '192.0.2.50' : PLAYER_IP),
			playerIpLegacy: overrides.playerIp ?? (isIp ? '192.0.2.50' : PLAYER_IP),
			playerName: overrides.playerName ?? 'Synthetic API Player',
			reason: overrides.reason ?? 'Synthetic API ban reason',
			lengthSeconds: overrides.lengthSeconds ?? (permanent ? null : 7_776_000),
			isPermanent: permanent,
			endsAt: overrides.endsAt ?? (permanent ? null : new Date(NOW.getTime() + 7_776_000_000)),
			adminId,
			adminIp: ADMIN_IP,
			source: PRIVATE_SOURCE,
			country: 'AU',
			removalReason: overrides.removedAt ? PRIVATE_REMOVAL_REASON : null,
			removedAt: overrides.removedAt ?? null,
			removalKind: overrides.removalKind ?? null,
			createdAt: overrides.createdAt ?? new Date('2026-12-18T00:00:00.000Z'),
			updatedAt: new Date('2026-12-18T00:00:00.000Z')
		};
		const [result] = await db.insert(bans).values(values);
		return Number(result.insertId);
	}

	async function insertComm(overrides: {
		steamId?: string;
		commType?: 'mute' | 'gag' | 'silence' | 'unknown';
		playerName?: string;
		reason?: string;
		lengthSeconds?: number | null;
		isPermanent?: boolean;
		endsAt?: Date | null;
		createdAt?: Date;
		removedAt?: Date | null;
		removalKind?: 'unbanned' | 'deleted' | null;
	}): Promise<number> {
		const permanent = overrides.isPermanent ?? false;
		const values = {
			legacyId: nextLegacyId++,
			steamId: overrides.steamId ?? STEAM_ONE.steam64,
			steamIdLegacy: ` ${STEAM_ONE.steam2} `,
			playerName: overrides.playerName ?? 'Synthetic API Player',
			commType: overrides.commType ?? 'mute',
			reason: overrides.reason ?? 'Synthetic API comms reason',
			lengthSeconds: overrides.lengthSeconds ?? (permanent ? null : 3_600),
			isPermanent: permanent,
			endsAt: overrides.endsAt ?? (permanent ? null : new Date(NOW.getTime() + 3_600_000)),
			adminId,
			adminIp: ADMIN_IP,
			source: PRIVATE_SOURCE,
			removalReason: overrides.removedAt ? PRIVATE_REMOVAL_REASON : null,
			removedAt: overrides.removedAt ?? null,
			removalKind: overrides.removalKind ?? null,
			createdAt: overrides.createdAt ?? new Date('2026-12-18T00:00:00.000Z'),
			updatedAt: new Date('2026-12-18T00:00:00.000Z')
		};
		const [result] = await db.insert(comms).values(values);
		return Number(result.insertId);
	}

	function urlParams(query: string): URLSearchParams {
		return new URL(`http://localhost/api/v1/bans/check${query ? `?${query}` : ''}`).searchParams;
	}

	async function check(query: string) {
		return handlePublicCheckRequest(db, urlParams(query), { clock });
	}

	it('returns a permanent ban by precedence with every active comm and no private fields', async () => {
		// Older permanent ban.
		await insertBan({
			isPermanent: true,
			reason: 'Older permanent',
			createdAt: new Date('2026-12-10T00:00:00.000Z'),
			playerName: 'Older Player'
		});
		// Same created_at as the winning permanent ban; the later row wins on id DESC.
		const loserSameTimestampId = await insertBan({
			isPermanent: true,
			reason: 'Same timestamp lower id',
			createdAt: new Date('2026-12-15T00:00:00.000Z')
		});
		const winnerId = await insertBan({
			isPermanent: true,
			reason: 'Eligible permanent reason & <markup>',
			createdAt: new Date('2026-12-15T00:00:00.000Z'),
			playerName: 'Synthetic Winner'
		});
		expect(winnerId).toBeGreaterThan(loserSameTimestampId);
		// Newer timed ban must still lose to a permanent ban.
		await insertBan({
			isPermanent: false,
			reason: 'Newer timed ban',
			createdAt: new Date('2026-12-18T00:00:00.000Z'),
			endsAt: new Date('2027-06-01T00:00:00.000Z')
		});

		const commPermanentId = await insertComm({
			isPermanent: true,
			commType: 'gag',
			reason: 'Permanent gag',
			createdAt: new Date('2026-12-10T00:00:00.000Z')
		});
		const commNewerId = await insertComm({
			commType: 'mute',
			reason: 'Newer mute',
			createdAt: new Date('2026-12-18T00:00:00.000Z'),
			endsAt: new Date('2026-12-20T00:00:00.000Z')
		});
		const commOlderId = await insertComm({
			commType: 'silence',
			reason: 'Older silence',
			createdAt: new Date('2026-12-17T00:00:00.000Z'),
			endsAt: new Date('2026-12-20T00:00:00.000Z')
		});
		// Inactive comms must not appear.
		await insertComm({
			commType: 'mute',
			reason: 'Expired comm',
			isPermanent: false,
			endsAt: NOW,
			createdAt: new Date('2026-12-18T00:00:00.000Z')
		});
		await insertComm({
			isPermanent: true,
			reason: 'Unbanned comm',
			removedAt: new Date('2026-12-18T12:00:00.000Z'),
			removalKind: 'unbanned'
		});
		await insertComm({
			isPermanent: true,
			reason: 'Deleted comm',
			removedAt: new Date('2026-12-18T12:00:00.000Z'),
			removalKind: 'deleted'
		});

		const result = await check(`steamid=${encodeURIComponent(STEAM_ONE.steam2)}`);
		const body = expectSuccess(result);

		expect(Object.keys(body).sort()).toEqual(TOP_KEYS);
		expect(body.schemaVersion).toBe(PUBLIC_CHECK_SCHEMA_VERSION);
		expect(body.checkedAt).toBe(NOW_ISO);
		expect(body.query).toEqual({ type: 'steamid', value: STEAM_ONE.steam64 });
		expect(Object.keys(body.query).sort()).toEqual(['type', 'value']);
		expect(body.banned).toBe(true);
		expect(body.ban).not.toBeNull();
		expect(Object.keys(body.ban!).sort()).toEqual(BAN_KEYS);
		expect(body.ban).toEqual({
			id: winnerId,
			playerName: 'Synthetic Winner',
			reason: 'Eligible permanent reason & <markup>',
			createdAt: '2026-12-15T00:00:00.000Z',
			expiresAt: null,
			permanent: true
		});

		expect(body.commsBanned).toBe(true);
		expect(Object.keys(body.comms).sort()).toEqual(['0', '1', '2'].sort());
		expect(body.comms.map((row) => row.id)).toEqual([commPermanentId, commNewerId, commOlderId]);
		for (const comm of body.comms) {
			expect(Object.keys(comm).sort()).toEqual(COMM_KEYS);
			expect(typeof comm.permanent).toBe('boolean');
			expect(typeof comm.type).toBe('string');
		}
		expect(body.comms[0]).toEqual({
			id: commPermanentId,
			type: 'gag',
			reason: 'Permanent gag',
			createdAt: '2026-12-10T00:00:00.000Z',
			expiresAt: null,
			permanent: true
		});
		expect(body.comms[1]).toMatchObject({
			id: commNewerId,
			type: 'mute',
			reason: 'Newer mute',
			createdAt: '2026-12-18T00:00:00.000Z',
			expiresAt: '2026-12-20T00:00:00.000Z',
			permanent: false
		});
		expect(body.comms[2].id).toBe(commOlderId);

		const serialized = JSON.stringify(body);
		for (const privateValue of [
			ADMIN_USERNAME,
			ADMIN_EMAIL,
			ADMIN_IP,
			PLAYER_IP,
			PRIVATE_SOURCE,
			PRIVATE_REMOVAL_REASON,
			PRIVATE_NOTE_BODY
		]) {
			expect(serialized, `leaked ${privateValue}`).not.toContain(privateValue);
		}
		for (const privateKey of [
			'adminId',
			'adminIp',
			'adminName',
			'adminEmail',
			'playerIp',
			'email',
			'notes',
			'note',
			'source',
			'country',
			'removalReason',
			'legacyId'
		]) {
			expect(serialized).not.toContain(`"${privateKey}"`);
		}
	});

	it('returns a timed ban with ISO expiry and re-evaluates at the exact boundary', async () => {
		const endsAt = new Date(NOW.getTime() + 60_000);
		const banId = await insertBan({
			isPermanent: false,
			endsAt,
			createdAt: new Date('2026-12-18T12:34:56.789Z'),
			playerName: 'Timed Player',
			reason: 'Timed reason'
		});

		const active = expectSuccess(await check(`steamid=${STEAM_ONE.steam64}`));
		expect(active.banned).toBe(true);
		expect(active.ban).toEqual({
			id: banId,
			playerName: 'Timed Player',
			reason: 'Timed reason',
			createdAt: '2026-12-18T12:34:56.789Z',
			expiresAt: '2026-12-19T00:01:00.000Z',
			permanent: false
		});
		expect(active.commsBanned).toBe(false);
		expect(active.comms).toEqual([]);

		// ends_at == now is inactive.
		clock.set(endsAt);
		const atBoundary = expectSuccess(await check(`steamid=${STEAM_ONE.steam64}`));
		expect(atBoundary.checkedAt).toBe('2026-12-19T00:01:00.000Z');
		expect(atBoundary.banned).toBe(false);
		expect(atBoundary.ban).toBeNull();
		expect(atBoundary.query).toEqual({ type: 'steamid', value: STEAM_ONE.steam64 });

		clock.advance(1);
		const afterBoundary = expectSuccess(await check(`steamid=${STEAM_ONE.steam64}`));
		expect(afterBoundary.banned).toBe(false);
		expect(afterBoundary.ban).toBeNull();
	});

	it('treats future-end bans 1 ms after now as active', async () => {
		const banId = await insertBan({
			isPermanent: false,
			endsAt: new Date(NOW.getTime() + 1),
			createdAt: new Date('2026-12-18T00:00:00.000Z')
		});
		const body = expectSuccess(await check(`steamid=${STEAM_ONE.steam64}`));
		expect(body.banned).toBe(true);
		expect(body.ban?.id).toBe(banId);
		expect(body.ban?.expiresAt).toBe('2026-12-19T00:00:00.001Z');
	});

	it('returns 200 false for expired, unbanned, deleted, and missing identities', async () => {
		await insertBan({
			isPermanent: false,
			endsAt: new Date(NOW.getTime() - 1),
			createdAt: new Date('2026-12-18T00:00:00.000Z')
		});
		await insertBan({
			isPermanent: true,
			removedAt: new Date('2026-12-18T12:00:00.000Z'),
			removalKind: 'unbanned'
		});
		await insertBan({
			isPermanent: true,
			removedAt: new Date('2026-12-18T12:00:00.000Z'),
			removalKind: 'deleted'
		});
		await insertComm({
			isPermanent: true,
			removedAt: new Date('2026-12-18T12:00:00.000Z'),
			removalKind: 'unbanned'
		});

		const removed = expectSuccess(await check(`steamid=${STEAM_ONE.steam64}`));
		expect(Object.keys(removed).sort()).toEqual(TOP_KEYS);
		expect(removed).toEqual({
			schemaVersion: 1,
			checkedAt: NOW_ISO,
			query: { type: 'steamid', value: STEAM_ONE.steam64 },
			banned: false,
			ban: null,
			commsBanned: false,
			comms: []
		});
		expect(JSON.stringify(removed)).not.toContain(JSON.stringify(PRIVATE_REMOVAL_REASON));

		const noMatchSteam = expectSuccess(await check(`steamid=${STEAM_TWO.steam64}`));
		expect(noMatchSteam).toEqual({
			schemaVersion: 1,
			checkedAt: NOW_ISO,
			query: { type: 'steamid', value: STEAM_TWO.steam64 },
			banned: false,
			ban: null,
			commsBanned: false,
			comms: []
		});

		const noMatchIp = expectSuccess(await check(`ip=${syntheticIp(200)}`));
		expect(noMatchIp).toEqual({
			schemaVersion: 1,
			checkedAt: NOW_ISO,
			query: { type: 'ip', value: syntheticIp(200) },
			banned: false,
			ban: null,
			commsBanned: false,
			comms: []
		});
	});

	it('returns comms-only matches with commsBanned true and ban null', async () => {
		const commId = await insertComm({
			steamId: STEAM_TWO.steam64,
			isPermanent: false,
			commType: 'gag',
			reason: 'Comms only gag',
			createdAt: new Date('2026-12-18T00:00:00.000Z'),
			endsAt: new Date('2026-12-20T00:00:00.000Z')
		});

		const body = expectSuccess(await check(`steamid=${encodeURIComponent(STEAM_TWO.steam3)}`));
		expect(body.query).toEqual({ type: 'steamid', value: STEAM_TWO.steam64 });
		expect(body.banned).toBe(false);
		expect(body.ban).toBeNull();
		expect(body.commsBanned).toBe(true);
		expect(body.comms).toEqual([
			{
				id: commId,
				type: 'gag',
				reason: 'Comms only gag',
				createdAt: '2026-12-18T00:00:00.000Z',
				expiresAt: '2026-12-20T00:00:00.000Z',
				permanent: false
			}
		]);
		expect(Object.keys(body.comms[0]).sort()).toEqual(COMM_KEYS);
	});

	it('returns the same canonical result for Steam2, Steam3, and Steam64 inputs', async () => {
		const banId = await insertBan({
			targetType: 'steam',
			steamId: STEAM_THREE.steam64,
			isPermanent: true,
			playerName: 'Steam Format Player',
			reason: 'Same identity across formats'
		});

		for (const input of [
			STEAM_THREE.steam2,
			`  ${STEAM_THREE.steam2}  `,
			STEAM_THREE.steam3,
			STEAM_THREE.steam3.slice(1, -1),
			STEAM_THREE.steam64
		]) {
			const encoded = encodeURIComponent(input);
			const body = expectSuccess(await check(`steamid=${encoded}`));
			expect(body.schemaVersion).toBe(1);
			expect(body.query).toEqual({ type: 'steamid', value: STEAM_THREE.steam64 });
			expect(body.banned).toBe(true);
			expect(body.ban?.id).toBe(banId);
			expect(body.ban?.permanent).toBe(true);
		}
	});

	it('matches canonical IPv4 and IPv6 input and ignores Steam ban IP metadata', async () => {
		const ipv4BanId = await insertBan({
			targetType: 'ip',
			playerIp: '192.0.2.10',
			isPermanent: true,
			playerName: 'IPv4 Player',
			reason: 'IPv4 ban'
		});
		const ipv6BanId = await insertBan({
			targetType: 'ip',
			playerIp: '2001:db8::25',
			isPermanent: false,
			endsAt: new Date('2027-01-01T00:00:00.000Z'),
			playerName: 'IPv6 Player',
			reason: 'IPv6 ban'
		});
		// A Steam-target ban records the player's last IP as metadata; an IP
		// check must not treat that metadata as an IP ban.
		await insertBan({
			targetType: 'steam',
			steamId: STEAM_TWO.steam64,
			playerIp: '192.0.2.77',
			isPermanent: true,
			playerName: 'Steam Player With IP Metadata',
			reason: 'Steam ban'
		});
		// An active comm for the SteamID must not leak into an IP query.
		await insertComm({
			steamId: STEAM_TWO.steam64,
			isPermanent: true,
			reason: 'Steam comms'
		});

		const v4 = expectSuccess(await check('ip=192.0.2.10'));
		expect(Object.keys(v4).sort()).toEqual(TOP_KEYS);
		expect(v4.query).toEqual({ type: 'ip', value: '192.0.2.10' });
		expect(v4.banned).toBe(true);
		expect(v4.ban).toEqual({
			id: ipv4BanId,
			playerName: 'IPv4 Player',
			reason: 'IPv4 ban',
			createdAt: '2026-12-18T00:00:00.000Z',
			expiresAt: null,
			permanent: true
		});
		expect(v4.commsBanned).toBe(false);
		expect(v4.comms).toEqual([]);
		const v4Serialized = JSON.stringify(v4);
		for (const privateValue of [ADMIN_IP, ADMIN_EMAIL, ADMIN_USERNAME, PRIVATE_SOURCE, '192.0.2.77']) {
			expect(v4Serialized).not.toContain(privateValue);
		}

		const expandedV6 = '2001:0DB8:0000:0000:0000:0000:0000:0025';
		const v6 = expectSuccess(await check(`ip=${encodeURIComponent(expandedV6)}`));
		expect(v6.query).toEqual({ type: 'ip', value: '2001:db8::25' });
		expect(v6.banned).toBe(true);
		expect(v6.ban).toEqual({
			id: ipv6BanId,
			playerName: 'IPv6 Player',
			reason: 'IPv6 ban',
			createdAt: '2026-12-18T00:00:00.000Z',
			expiresAt: '2027-01-01T00:00:00.000Z',
			permanent: false
		});
		expect(v6.comms).toEqual([]);

		const metadataIp = expectSuccess(await check('ip=192.0.2.77'));
		expect(metadataIp.banned).toBe(false);
		expect(metadataIp.ban).toBeNull();
		expect(metadataIp.commsBanned).toBe(false);
	});

	it('returns 400 JSON error envelopes with stable codes for invalid and ambiguous input', async () => {
		await insertBan({ isPermanent: true });

		const cases: Array<[string, string]> = [
			['', PublicCheckErrorCodes.QueryRequired],
			['other=1', PublicCheckErrorCodes.QueryRequired],
			[
				`steamid=${STEAM_ONE.steam64}&ip=192.0.2.10`,
				PublicCheckErrorCodes.AmbiguousQuery
			],
			[
				`steamid=${STEAM_ONE.steam64}&steamid=${STEAM_TWO.steam64}`,
				PublicCheckErrorCodes.AmbiguousQuery
			],
			['ip=192.0.2.10&ip=192.0.2.11', PublicCheckErrorCodes.AmbiguousQuery],
			['steamid=', PublicCheckErrorCodes.SteamIdRequired],
			['steamid=%20%20', PublicCheckErrorCodes.SteamIdRequired],
			['steamid=not-a-steamid', PublicCheckErrorCodes.InvalidSteamId],
			[`steamid=${encodeURIComponent("STEAM_0:0:1' OR 1=1--")}`, PublicCheckErrorCodes.InvalidSteamId],
			[
				`steamid=${encodeURIComponent('76561198860265728 OR 1=1')}`,
				PublicCheckErrorCodes.InvalidSteamId
			],
			['ip=', PublicCheckErrorCodes.IpRequired],
			['ip=%20%20', PublicCheckErrorCodes.IpRequired],
			['ip=999.999.999.999', PublicCheckErrorCodes.InvalidIp],
			[`ip=${encodeURIComponent("192.0.2.10' OR 1=1--")}`, PublicCheckErrorCodes.InvalidIp],
			['ip=not-an-ip', PublicCheckErrorCodes.InvalidIp]
		];

		for (const [query, code] of cases) {
			const response = await check(query);
			const body = expectError(response, code);
			const serialized = JSON.stringify(response.body);
			expect(serialized).not.toContain('1=1');
			expect(serialized).not.toContain('SQL');
			expect(serialized).not.toContain(ADMIN_EMAIL);
			expect(serialized).not.toContain(ADMIN_USERNAME);
			expect(serialized.length).toBeLessThan(400);
			expect(body.error.code).toBe(code);
		}
	});

	it('serves the SvelteKit route handler with JSON headers for 200 and 400', async () => {
		await insertBan({ isPermanent: true, playerName: 'Route Player' });
		const good = await GET({
			url: new URL(
				`http://localhost/api/v1/bans/check?steamid=${encodeURIComponent(STEAM_ONE.steam2)}`
			)
		} as never);
		expect(good.status).toBe(200);
		expect(good.headers.get('content-type')).toBe('application/json; charset=utf-8');
		expect(good.headers.get('cache-control')).toBe('no-store');
		const goodBody = (await good.json()) as PublicCheckSuccess;
		expect(Object.keys(goodBody).sort()).toEqual(TOP_KEYS);
		expect(goodBody.banned).toBe(true);
		expect(goodBody.ban?.playerName).toBe('Route Player');

		const bad = await GET({
			url: new URL('http://localhost/api/v1/bans/check?steamid=bad&ip=192.0.2.10')
		} as never);
		expect(bad.status).toBe(400);
		expect(bad.headers.get('content-type')).toBe('application/json; charset=utf-8');
		const badBody = (await bad.json()) as PublicCheckErrorBody;
		expect(badBody.error.code).toBe(PublicCheckErrorCodes.AmbiguousQuery);
	});

	it('returns 500 JSON without details when the database is unavailable', async () => {
		const saved = process.env.DATABASE_URL;
		process.env.DATABASE_URL = 'mysql://invalid:invalid@127.0.0.1:1/missing';
		try {
			// Force the lazy singleton to rebuild against the invalid URL.
			await closeAppDatabase();
			const response = await GET({
				url: new URL('http://localhost/api/v1/bans/check?steamid=76561198860265728')
			} as never);
			expect(response.status).toBe(500);
			expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
			const body = (await response.json()) as PublicCheckErrorBody;
			expect(body).toEqual({
				error: { code: PublicCheckErrorCodes.InternalError, message: 'Internal server error' }
			});
		} finally {
			await closeAppDatabase();
			process.env.DATABASE_URL = saved;
		}
	});
});
