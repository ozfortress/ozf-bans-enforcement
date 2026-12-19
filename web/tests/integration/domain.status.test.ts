import mysql from 'mysql2/promise';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';
import {
	activeBanCondition,
	activeCommsCondition,
	banPrecedenceOrder,
	commsPrecedenceOrder
} from '../../src/lib/server/domain';
import * as schema from '../../src/lib/server/db/schema';
import { bans, comms } from '../../src/lib/server/db/schema';

const servicesEnabled = process.env.TEST_SERVICES === '1';

const NOW = '2026-12-19 00:00:00.000';
const LEGACY_ID_MIN = 990_500;
const LEGACY_ID_MAX = 990_599;

describe.skipIf(!servicesEnabled)('domain active/precedence query helpers (MariaDB 11)', () => {
	let pool: mysql.Pool;
	let db: MySql2Database<typeof schema>;

	beforeAll(async () => {
		pool = mysql.createPool({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
			timezone: 'Z',
			dateStrings: true,
			connectionLimit: 4
		});
		db = drizzle(pool, { schema, mode: 'default' });
	});

	afterAll(async () => {
		await pool.end();
	});

	afterEach(async () => {
		await pool.query('DELETE FROM bans WHERE legacy_id BETWEEN ? AND ?', [
			LEGACY_ID_MIN,
			LEGACY_ID_MAX
		]);
		await pool.query('DELETE FROM comms WHERE legacy_id BETWEEN ? AND ?', [
			LEGACY_ID_MIN,
			LEGACY_ID_MAX
		]);
	});

	async function insertBan(legacyId: number, fields: Record<string, unknown> = {}) {
		const row: Record<string, unknown> = {
			legacy_id: legacyId,
			target_type: 'steam',
			steam_id: '76561199760265730',
			player_name: 'Synthetic Domain Player',
			reason: 'Synthetic domain reason',
			length_seconds: 7_776_000,
			is_permanent: 0,
			ends_at: '2026-12-20 00:00:00.000',
			created_at: '2026-12-18 00:00:00.000',
			updated_at: '2026-12-18 00:00:00.000',
			...fields
		};
		const columns = Object.keys(row);
		await pool.query(
			`INSERT INTO bans (${columns.map((c) => `\`${c}\``).join(', ')})
			 VALUES (${columns.map(() => '?').join(', ')})`,
			columns.map((c) => row[c])
		);
	}

	async function insertComm(legacyId: number, fields: Record<string, unknown> = {}) {
		const row: Record<string, unknown> = {
			legacy_id: legacyId,
			steam_id: '76561199760265730',
			player_name: 'Synthetic Domain Player',
			comm_type: 'mute',
			reason: 'Synthetic domain comms reason',
			length_seconds: 7_776_000,
			is_permanent: 0,
			ends_at: '2026-12-20 00:00:00.000',
			created_at: '2026-12-18 00:00:00.000',
			updated_at: '2026-12-18 00:00:00.000',
			...fields
		};
		const columns = Object.keys(row);
		await pool.query(
			`INSERT INTO comms (${columns.map((c) => `\`${c}\``).join(', ')})
			 VALUES (${columns.map(() => '?').join(', ')})`,
			columns.map((c) => row[c])
		);
	}

	it('selects active bans at the exact boundary and orders by is_permanent DESC, created_at DESC, id DESC', async () => {
		await insertBan(990_501, {
			is_permanent: 1,
			length_seconds: null,
			ends_at: null,
			created_at: '2026-12-10 00:00:00.000'
		});
		await insertBan(990_502, {
			ends_at: '2026-12-19 00:00:00.001',
			length_seconds: 1,
			created_at: '2026-12-18 00:00:00.000'
		});
		// ends_at == now is inactive (strictly `ends_at > now`).
		await insertBan(990_503, {
			ends_at: '2026-12-19 00:00:00.000',
			created_at: '2026-12-17 00:00:00.000'
		});
		// 1 ms before now is inactive.
		await insertBan(990_504, {
			ends_at: '2026-12-18 23:59:59.999',
			length_seconds: 1,
			created_at: '2026-12-16 00:00:00.000'
		});
		// Removed future ban is inactive.
		await insertBan(990_505, {
			removed_at: '2026-12-18 00:00:00.000',
			removal_kind: 'unbanned',
			created_at: '2026-12-19 00:00:00.000'
		});
		// Newer permanent sorts before the older permanent.
		await insertBan(990_506, {
			is_permanent: 1,
			length_seconds: null,
			ends_at: null,
			created_at: '2026-12-15 00:00:00.000'
		});
		// Same created_at as 990_502; higher id must sort first.
		await insertBan(990_507, {
			ends_at: '2026-12-19 00:00:00.050',
			length_seconds: 1,
			created_at: '2026-12-18 00:00:00.000'
		});

		const legacyIds = [990_501, 990_502, 990_503, 990_504, 990_505, 990_506, 990_507];
		const rows = await db
			.select({ id: bans.id, legacyId: bans.legacyId })
			.from(bans)
			.where(and(inArray(bans.legacyId, legacyIds), activeBanCondition(new Date(NOW.replace(' ', 'T') + 'Z'))))
			.orderBy(...banPrecedenceOrder());

		expect(rows.map((row) => row.legacyId)).toEqual([990_506, 990_501, 990_507, 990_502]);
	});

	it('selects active comms at the exact boundary and orders deterministically', async () => {
		await insertComm(990_511, {
			is_permanent: 1,
			length_seconds: null,
			ends_at: null,
			created_at: '2026-12-10 00:00:00.000'
		});
		await insertComm(990_512, {
			ends_at: '2026-12-19 00:00:00.001',
			length_seconds: 1,
			created_at: '2026-12-18 00:00:00.000'
		});
		await insertComm(990_513, {
			ends_at: '2026-12-19 00:00:00.000',
			created_at: '2026-12-17 00:00:00.000'
		});
		await insertComm(990_514, {
			removed_at: '2026-12-18 00:00:00.000',
			removal_kind: 'deleted',
			created_at: '2026-12-19 00:00:00.000'
		});
		await insertComm(990_515, {
			ends_at: '2026-12-21 00:00:00.000',
			created_at: '2026-12-18 00:00:00.000'
		});

		const legacyIds = [990_511, 990_512, 990_513, 990_514, 990_515];
		const rows = await db
			.select({ legacyId: comms.legacyId })
			.from(comms)
			.where(
				and(
					inArray(comms.legacyId, legacyIds),
					activeCommsCondition(new Date('2026-12-19T00:00:00.000Z'))
				)
			)
			.orderBy(...commsPrecedenceOrder());

		expect(rows.map((row) => row.legacyId)).toEqual([990_511, 990_515, 990_512]);
	});

	it('can retrieve a single active ban by canonical identity', async () => {
		await insertBan(990_521, {
			steam_id: '76561199760265731',
			ends_at: '2026-12-19 00:00:00.000' // expired at boundary
		});
		await insertBan(990_522, {
			steam_id: '76561199760265731',
			ends_at: '2026-12-20 00:00:00.000'
		});
		const rows = await db
			.select({ legacyId: bans.legacyId })
			.from(bans)
			.where(
				and(
					eq(bans.steamId, '76561199760265731'),
					activeBanCondition(new Date('2026-12-19T00:00:00.000Z'))
				)
			)
			.orderBy(...banPrecedenceOrder());
		expect(rows.map((row) => row.legacyId)).toEqual([990_522]);
	});
});
