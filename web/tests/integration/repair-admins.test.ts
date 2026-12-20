import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repairLegacyAdminGroups, repairMissingLegacyAdmins } from '../../src/lib/server/importer/repair-admins';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const APPDB = 'ozf_bans_test';

describe.skipIf(!servicesEnabled)('legacy admin repair', () => {
	let connection: mysql.Connection;
	let databaseUrl: string;
	const ids = [990001, 990002];

	beforeAll(async () => {
		databaseUrl = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_SERVICE_PORTS.mariadb}/${APPDB}`;
		connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: APPDB,
			timezone: 'Z'
		});
		await connection.query("SET time_zone = '+00:00'");
		const db = drizzle({ client: connection });
		await migrate(db, {
			migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url))
		});
	});

	afterAll(async () => {
		if (!connection) return;
		await cleanup();
		await connection.end();
	});

	async function cleanup() {
		await connection.query('DROP TABLE IF EXISTS sb_admins');
		await connection.query('DROP TABLE IF EXISTS sb_groups');
		await connection.query('DELETE FROM admins WHERE legacy_id IN (?, ?)', ids);
		await connection.query('DELETE FROM admin_groups WHERE legacy_id = 9901');
		await connection.query('DELETE FROM migration_runs WHERE kind IN (?, ?)', [
			'legacy-admin-repair',
			'legacy-admin-group-repair'
		]);
	}

	it('imports missing admins with blank legacy email and refuses to run twice', async () => {
		await cleanup();
		await connection.query(`
			CREATE TABLE sb_admins (
				aid INT NOT NULL,
				user VARCHAR(64) NOT NULL,
				authid VARCHAR(64) NOT NULL,
				password VARCHAR(128) NOT NULL,
				gid INT NOT NULL,
				email VARCHAR(128) NOT NULL,
				extraflags INT NOT NULL,
				immunity INT NOT NULL
			)
		`);
		await connection.query(`
			CREATE TABLE sb_groups (
				gid INT NOT NULL,
				type INT NOT NULL,
				name VARCHAR(128) NOT NULL,
				flags INT NOT NULL
			)
		`);
		await connection.query(
			`INSERT INTO sb_groups (gid, type, name, flags)
			 VALUES (9901, 1, 'Synthetic Repair Group', 13), (9902, 3, 'Synthetic Server Group', 0)`
		);
		await connection.query(
			`INSERT INTO sb_admins (aid, user, authid, password, gid, email, extraflags, immunity)
			 VALUES (?, ?, ?, ?, 9901, '', 0, 50), (?, ?, ?, ?, -1, '', 0, 10)`,
			[
				ids[0],
				'synthetic_repair_a',
				'STEAM_0:0:990001',
				'$2y$04$syntheticrepairhashaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
				ids[1],
				'synthetic_repair_b',
				'STEAM_0:0:990002',
				'$2y$04$syntheticrepairhashbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
			]
		);

		const first = await repairMissingLegacyAdmins(databaseUrl);
		expect(first).toEqual({ status: 'complete', inserted: 2, memberships: 0, skipped: 0 });
		const [rows] = await connection.query<mysql.RowDataPacket[]>(
			'SELECT legacy_id, steam_id, email, immunity FROM admins WHERE legacy_id IN (?, ?) ORDER BY legacy_id',
			ids
		);
		expect(rows.map((row) => Number(row.legacy_id))).toEqual(ids);
		expect(rows.map((row) => String(row.email)).sort()).toEqual([
			'legacy-admin-990001@imported.invalid',
			'legacy-admin-990002@imported.invalid'
		]);
		expect(rows.every((row) => /^7656119\d{10}$/.test(String(row.steam_id)))).toBe(true);
		expect(rows.map((row) => Number(row.immunity)).sort((a, b) => a - b)).toEqual([10, 50]);

		const second = await repairMissingLegacyAdmins(databaseUrl);
		expect(second.status).toBe('already_complete');
		expect(second.inserted).toBe(0);

		const groupRepair = await repairLegacyAdminGroups(databaseUrl);
		expect(groupRepair).toEqual({ status: 'complete', groupsInserted: 1, memberships: 1, skippedGroups: 1 });
		const [groups] = await connection.query<mysql.RowDataPacket[]>(
			'SELECT id, legacy_id, name, capabilities FROM admin_groups WHERE legacy_id = 9901'
		);
		expect(groups).toHaveLength(1);
		expect(groups[0].name).toBe('Synthetic Repair Group');
		const [members] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT m.admin_id FROM admin_group_members m
			 JOIN admins a ON a.id = m.admin_id
			 JOIN admin_groups g ON g.id = m.group_id
			 WHERE a.legacy_id = ? AND g.legacy_id = 9901`,
			[ids[0]]
		);
		expect(members).toHaveLength(1);
		const groupSecond = await repairLegacyAdminGroups(databaseUrl);
		expect(groupSecond.status).toBe('already_complete');
	});
});
