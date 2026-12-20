import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedDefaultBanReasonsAndPresets } from '../../src/lib/server/reasons/seed';
import { seedDefaultSettings } from '../../src/lib/server/settings/service';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';

const NOW = '2026-12-19 00:00:00.000';
const FUTURE = '2026-12-20 00:00:00.000';
const PAST = '2026-12-18 00:00:00.000';

const EXPECTED_TABLES = [
	'admins',
	'admin_group_members',
	'admin_groups',
	'audit_log',
	'ban_reasons',
	'bans',
	'comments',
	'comms',
	'demos',
	'discord_deliveries',
	'discord_webhooks',
	'duration_presets',
	'legacy_archive',
	'legacy_settings_archive',
	'mail_outbox',
	'migration_runs',
	'password_reset_tokens',
	'player_notes',
	'protests',
	'sessions',
	'settings',
	'submissions'
];

interface MysqlError extends Error {
	code?: string;
	errno?: number;
	sqlMessage?: string;
}

async function expectRejected(promise: Promise<unknown>, codes: string[]): Promise<MysqlError> {
	// mysql2 maps MariaDB error 4025 (CHECK/CONSTRAINT failed) to
	// ER_INNODB_AUTOEXTEND_SIZE_OUT_OF_RANGE, so accept both code aliases.
	const accepted = codes.includes('ER_CHECK_CONSTRAINT_VIOLATED')
		? [...codes, 'ER_INNODB_AUTOEXTEND_SIZE_OUT_OF_RANGE']
		: codes;
	let caught: unknown;
	try {
		await promise;
	} catch (error) {
		caught = error;
	}
	expect(caught, 'expected the database to reject the statement').toBeInstanceOf(Error);
	const mysqlError = caught as MysqlError;
	expect(accepted, `unexpected DB error: ${mysqlError.code} ${mysqlError.message}`).toContain(
		mysqlError.code
	);
	return mysqlError;
}

describe.skipIf(!servicesEnabled)('clean schema constraints (MariaDB 11)', () => {
	let connection: mysql.Connection;

	beforeAll(async () => {
		connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
			timezone: 'Z',
			dateStrings: true
		});
		await connection.query("SET time_zone = '+00:00'");
	});

	afterAll(async () => {
		await connection.end();
	});

	beforeEach(async () => {
		await connection.beginTransaction();
	});

	afterEach(async () => {
		await connection.rollback();
	});

	async function insertAdmin(overrides: { username?: string; email?: string; legacyId?: number } = {}) {
		const [result] = await connection.query<mysql.ResultSetHeader>(
			`INSERT INTO admins (legacy_id, username, email, password_hash, capabilities, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			[
				overrides.legacyId ?? null,
				overrides.username ?? 'synthetic_admin_db',
				overrides.email ?? 'db-admin@example.test',
				'$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De',
				JSON.stringify(['admin.view']),
				NOW,
				NOW
			]
		);
		return result.insertId;
	}

	async function insertBan(overrides: Record<string, unknown> = {}) {
		const row: Record<string, unknown> = {
			legacy_id: null,
			target_type: 'steam',
			steam_id: '90000000000000001',
			player_name: 'Synthetic Player',
			reason: 'Synthetic reason',
			length_seconds: 7_776_000,
			is_permanent: 0,
			ends_at: FUTURE,
			created_at: NOW,
			updated_at: NOW,
			...overrides
		};
		const columns = Object.keys(row);
		const [result] = await connection.query<mysql.ResultSetHeader>(
			`INSERT INTO bans (${columns.map((c) => `\`${c}\``).join(', ')})
			 VALUES (${columns.map(() => '?').join(', ')})`,
			columns.map((c) => row[c])
		);
		return result.insertId;
	}

	it('creates all 22 clean tables and no sb_/server/mod/RCON tables', async () => {
		const [rows] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`
		);
		const tables = rows.map((row) => String(row.name));
		for (const table of EXPECTED_TABLES) expect(tables, table).toContain(table);
		expect(tables.filter((name) => name.startsWith('sb_'))).toEqual([]);
		expect(tables.filter((name) => /server|mod|rcon/i.test(name))).toEqual([]);
	});

	it('stores UTC datetime(3) on timestamp columns', async () => {
		const [rows] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT column_name AS name, column_type AS type FROM information_schema.columns
			 WHERE table_schema = DATABASE() AND table_name = 'bans'
			   AND column_name IN ('created_at', 'ends_at', 'removed_at')`
		);
		const types = rows.map((row) => String(row.type)).sort();
		expect(types).toEqual(['datetime(3)', 'datetime(3)', 'datetime(3)']);
		await insertBan({ created_at: '2026-12-19 00:00:00.123' });
		const [stored] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT created_at AS created FROM bans WHERE legacy_id IS NULL ORDER BY id DESC LIMIT 1`
		);
		expect(stored[0].created).toBe('2026-12-19 00:00:00.123');
	});

	it('enforces mail_outbox status, kind, and attempt constraints', async () => {
		const insertOutbox = (overrides: Record<string, unknown> = {}) => {
			const row: Record<string, unknown> = {
				kind: 'submission_notification',
				recipient: 'synthetic-outbox@example.test',
				subject: 'Synthetic outbox subject',
				body: 'Synthetic outbox body',
				status: 'pending',
				attempts: 0,
				max_attempts: 3,
				next_attempt_at: NOW,
				created_at: NOW,
				updated_at: NOW,
				...overrides
			};
			const columns = Object.keys(row);
			return connection.query(
				`INSERT INTO mail_outbox (${columns.map((c) => `\`${c}\``).join(', ')})
				 VALUES (${columns.map(() => '?').join(', ')})`,
				columns.map((c) => row[c])
			);
		};
		await insertOutbox();
		await expectRejected(insertOutbox({ status: 'bogus' }), ['ER_CHECK_CONSTRAINT_VIOLATED']);
		await expectRejected(insertOutbox({ kind: 'bogus' }), ['ER_CHECK_CONSTRAINT_VIOLATED']);
		await expectRejected(insertOutbox({ attempts: 4, max_attempts: 3 }), [
			'ER_CHECK_CONSTRAINT_VIOLATED'
		]);
		await expectRejected(insertOutbox({ max_attempts: 0 }), ['ER_CHECK_CONSTRAINT_VIOLATED']);
	});

	it('seeds default settings, eight reasons, and seven duration presets', async () => {
		await connection.query('DELETE FROM ban_reasons');
		await connection.query('DELETE FROM duration_presets');
		await connection.query('DELETE FROM settings');
		const seedDb = drizzle({ client: connection });
		await seedDefaultSettings(seedDb);
		await seedDefaultBanReasonsAndPresets(seedDb);
		const [settings] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT \`key\`, value FROM settings WHERE \`key\` IN ('site.title', 'site.timezone', 'config.enablepubliccomments', 'config.enableprotest')`
		);
		const map = Object.fromEntries(settings.map((row) => [row.key, row.value]));
		expect(map['site.timezone']).toBe('Australia/Sydney');
		expect(map['config.enablepubliccomments']).toBe('0');
		expect(map['config.enableprotest']).toBe('0');

		const [reasons] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT label FROM ban_reasons ORDER BY position, id`
		);
		expect(reasons.map((row) => row.label)).toEqual([
			'3-Month OZF Ban',
			'6-Month OZF Ban',
			'1-Year OZF Ban',
			'2-Year OZF Ban',
			'3-Year OZF Ban',
			'4-Year OZF Ban',
			'5-Year OZF Ban',
			'Permanent OZF Ban'
		]);

		const [presets] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT name, length_seconds FROM duration_presets ORDER BY position, id`
		);
		expect(presets.map((row) => [row.name, Number(row.length_seconds)])).toEqual([
			['3m', 7_776_000],
			['6m', 15_552_000],
			['1y', 31_104_000],
			['2y', 62_208_000],
			['3y', 93_312_000],
			['4y', 124_416_000],
			['5y', 155_520_000]
		]);
	});

	it('accepts valid timed and permanent bans', async () => {
		await expect(
			insertBan({ steam_id: '90000000000000010' })
		).resolves.toBeGreaterThan(0);
		await expect(
			insertBan({
				steam_id: '90000000000000011',
				is_permanent: 1,
				length_seconds: null,
				ends_at: null
			})
		).resolves.toBeGreaterThan(0);
	});

	it('rejects a permanent ban with a non-null ends_at or length_seconds', async () => {
		await expectRejected(
			insertBan({ is_permanent: 1, ends_at: FUTURE, length_seconds: null }),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expectRejected(
			insertBan({ is_permanent: 1, ends_at: null, length_seconds: 7_776_000 }),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
	});

	it('rejects timed bans without a future end or with zero/negative length', async () => {
		await expectRejected(
			insertBan({ is_permanent: 0, ends_at: null, length_seconds: 7_776_000 }),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expectRejected(
			insertBan({ is_permanent: 0, ends_at: FUTURE, length_seconds: 0 }),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expectRejected(
			insertBan({ is_permanent: 0, ends_at: FUTURE, length_seconds: -1 }),
			['ER_WARN_DATA_OUT_OF_RANGE', 'ER_CHECK_CONSTRAINT_VIOLATED', 'WARN_DATA_TRUNCATED']
		);
	});

	it('enforces the same permanent/timed/length rules on comms', async () => {
		const [ok] = await connection.query<mysql.ResultSetHeader>(
			`INSERT INTO comms (steam_id, player_name, comm_type, reason, is_permanent, ends_at, length_seconds, created_at)
			 VALUES ('90000000000000012', 'Synthetic Player', 'mute', 'Synthetic reason', 1, NULL, NULL, ?)`,
			[NOW]
		);
		expect(ok.insertId).toBeGreaterThan(0);
		await expectRejected(
			connection.query(
				`INSERT INTO comms (steam_id, player_name, comm_type, reason, is_permanent, ends_at, length_seconds, created_at)
				 VALUES ('90000000000000013', 'Synthetic Player', 'gag', 'Synthetic reason', 1, ?, NULL, ?)`,
				[FUTURE, NOW]
			),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expectRejected(
			connection.query(
				`INSERT INTO comms (steam_id, player_name, comm_type, reason, is_permanent, ends_at, length_seconds, created_at)
				 VALUES ('90000000000000014', 'Synthetic Player', 'silence', 'Synthetic reason', 0, ?, 0, ?)`,
				[FUTURE, NOW]
			),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expectRejected(
			connection.query(
				`INSERT INTO comms (steam_id, player_name, comm_type, reason, is_permanent, ends_at, length_seconds, created_at)
				 VALUES ('90000000000000015', 'Synthetic Player', 'ban', 'Synthetic reason', 1, NULL, NULL, ?)`,
				[NOW]
			),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
	});

	it('enforces removal metadata consistency and target type', async () => {
		await expectRejected(
			insertBan({ target_type: 'console' }),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expectRejected(
			insertBan({ removed_at: PAST, removal_kind: null }),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expectRejected(
			insertBan({ removed_at: PAST, removal_kind: 'expired' }),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
		await expect(
			insertBan({ removed_at: PAST, removal_kind: 'unbanned', removal_reason: 'Synthetic appeal' })
		).resolves.toBeGreaterThan(0);
	});

	it('evaluates active bans as removed_at IS NULL AND (permanent OR ends_at > now)', async () => {
		const permanentId = await insertBan({
			steam_id: '90000000000000020',
			is_permanent: 1,
			length_seconds: null,
			ends_at: null
		});
		const futureId = await insertBan({ steam_id: '90000000000000020', ends_at: FUTURE, created_at: '2026-12-18 00:00:00.000' });
		const expiredId = await insertBan({ steam_id: '90000000000000020', ends_at: PAST, created_at: '2026-12-17 00:00:00.000' });
		const removedId = await insertBan({
			steam_id: '90000000000000020',
			removed_at: PAST,
			removal_kind: 'unbanned'
		});

		const [rows] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT id FROM bans
			 WHERE steam_id = ? AND removed_at IS NULL AND (is_permanent = 1 OR ends_at > ?)
			 ORDER BY is_permanent DESC, created_at DESC, id DESC`,
			['90000000000000020', NOW]
		);
		const ids = rows.map((row) => Number(row.id));
		expect(ids).toEqual([permanentId, futureId]);
		expect(ids).not.toContain(expiredId);
		expect(ids).not.toContain(removedId);
	});

	it('rejects duplicate legacy IDs on bans, comms, admins, submissions, and archive rows', async () => {
		await insertBan({ legacy_id: 9001 });
		await expectRejected(insertBan({ legacy_id: 9001 }), ['ER_DUP_ENTRY']);

		const insertComm = (legacyId: number) =>
			connection.query(
				`INSERT INTO comms (legacy_id, steam_id, player_name, comm_type, reason, is_permanent, created_at)
				 VALUES (?, '90000000000000030', 'Synthetic Player', 'mute', 'Synthetic reason', 1, ?)`,
				[legacyId, NOW]
			);
		await insertComm(9002);
		await expectRejected(insertComm(9002), ['ER_DUP_ENTRY']);

		await insertAdmin({ legacyId: 9003, username: 'synthetic_db_admin_a', email: 'db-a@example.test' });
		await expectRejected(
			insertAdmin({ legacyId: 9003, username: 'synthetic_db_admin_b', email: 'db-b@example.test' }),
			['ER_DUP_ENTRY']
		);

		const insertSubmission = () =>
			connection.query(
				`INSERT INTO submissions (legacy_id, player_name, submitter_email, reason, created_at)
				 VALUES (9004, 'Synthetic Player', 'submitter@example.test', 'Synthetic report', ?)`,
				[NOW]
			);
		await insertSubmission();
		await expectRejected(insertSubmission(), ['ER_DUP_ENTRY']);

		const insertArchive = () =>
			connection.query(
				`INSERT INTO legacy_archive (source_table, legacy_pk, row_json) VALUES ('sb_mods', '1', ?)`,
				[JSON.stringify({ name: 'Synthetic Mod' })]
			);
		await insertArchive();
		await expectRejected(insertArchive(), ['ER_DUP_ENTRY']);
	});

	it('rejects invalid JSON capability and archive payloads', async () => {
		await expectRejected(
			connection.query(
				`INSERT INTO admins (username, email, password_hash, capabilities, created_at, updated_at)
				 VALUES ('synthetic_bad_json', 'bad-json@example.test', 'hash', ?, ?, ?)`,
				['{not-json', NOW, NOW]
			),
			['ER_CHECK_CONSTRAINT_VIOLATED', 'ER_INVALID_JSON_TEXT', 'ER_INVALID_JSON_TEXT_IN_PARAM']
		);
		await expectRejected(
			connection.query(
				`INSERT INTO duration_presets (name, label, length_seconds) VALUES ('zero', 'Zero', 0)`
			),
			['ER_CHECK_CONSTRAINT_VIOLATED']
		);
	});

	it('enforces foreign keys with restrict, set null, and cascade behavior', async () => {
		await expectRejected(
			insertBan({ admin_id: 2_147_483_600 }),
			['ER_NO_REFERENCED_ROW_2']
		);

		const adminId = await insertAdmin({
			username: 'synthetic_fk_admin',
			email: 'fk-admin@example.test',
			legacyId: 9010
		});
		const banId = await insertBan({ admin_id: adminId, legacy_id: 9011 });

		const [groupResult] = await connection.query<mysql.ResultSetHeader>(
			`INSERT INTO admin_groups (name, capabilities, created_at, updated_at) VALUES ('Synthetic FK Group', ?, ?, ?)`,
			[JSON.stringify(['ban.view']), NOW, NOW]
		);
		await connection.query(
			`INSERT INTO admin_group_members (admin_id, group_id) VALUES (?, ?)`,
			[adminId, groupResult.insertId]
		);
		await connection.query(
			`INSERT INTO sessions (admin_id, token_hash, expires_at) VALUES (?, ?, ?)`,
			[adminId, 'a'.repeat(64), FUTURE]
		);

		// Admin delete: group membership and sessions cascade; ban actor is set null.
		await connection.query('DELETE FROM admins WHERE id = ?', [adminId]);
		const [sessions] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT COUNT(*) AS n FROM sessions WHERE admin_id = ?`,
			[adminId]
		);
		expect(Number(sessions[0].n)).toBe(0);
		const [members] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT COUNT(*) AS n FROM admin_group_members WHERE admin_id = ?`,
			[adminId]
		);
		expect(Number(members[0].n)).toBe(0);
		const [banRow] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT admin_id FROM bans WHERE id = ?`,
			[banId]
		);
		expect(banRow[0].admin_id).toBeNull();

		// Deleting a group cascades its membership rows.
		const adminId2 = await insertAdmin({
			username: 'synthetic_fk_admin_2',
			email: 'fk-admin-2@example.test',
			legacyId: 9012
		});
		await connection.query(
			`INSERT INTO admin_group_members (admin_id, group_id) VALUES (?, ?)`,
			[adminId2, groupResult.insertId]
		);
		await connection.query('DELETE FROM admin_groups WHERE id = ?', [groupResult.insertId]);
		const [members2] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT COUNT(*) AS n FROM admin_group_members WHERE admin_id = ?`,
			[adminId2]
		);
		expect(Number(members2[0].n)).toBe(0);
	});

	it('has identity/status/time/search indexes and named check constraints', async () => {
		const [indexRows] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT DISTINCT index_name AS name FROM information_schema.statistics WHERE table_schema = DATABASE()`
		);
		const indexes = new Set(indexRows.map((row) => String(row.name)));
		for (const expected of [
			'uq_admins_username',
			'uq_admins_email',
			'uq_admins_legacy_id',
			'uq_bans_legacy_id',
			'idx_bans_steam_active',
			'idx_bans_ip_active',
			'idx_bans_status_active',
			'idx_bans_created_at',
			'idx_bans_player_name',
			'uq_comms_legacy_id',
			'idx_comms_steam_active',
			'idx_comms_status_active',
			'idx_submissions_status',
			'idx_protests_status',
			'idx_audit_log_severity',
			'idx_audit_log_entity',
			'idx_discord_deliveries_queue',
			'uq_legacy_archive_source_pk',
			'uq_discord_deliveries_dedupe'
		]) {
			expect(indexes.has(expected), expected).toBe(true);
		}

		const [checkRows] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT constraint_name AS name FROM information_schema.table_constraints
			 WHERE table_schema = DATABASE() AND constraint_type = 'CHECK'`
		);
		const checks = new Set(checkRows.map((row) => String(row.name)));
		for (const expected of [
			'chk_bans_permanent_duration',
			'chk_bans_length_positive',
			'chk_comms_permanent_duration',
			'chk_comms_type',
			'chk_duration_presets_positive_length',
			'chk_admins_capabilities_json',
			'chk_audit_log_severity',
			'chk_migration_runs_status'
		]) {
			expect(checks.has(expected), expected).toBe(true);
		}
	});

	it('rejects duplicate timestamps-free identity pairs via unique group membership', async () => {
		const adminId = await insertAdmin({
			username: 'synthetic_member_admin',
			email: 'member@example.test',
			legacyId: 9020
		});
		const [groupResult] = await connection.query<mysql.ResultSetHeader>(
			`INSERT INTO admin_groups (name, capabilities, created_at, updated_at) VALUES ('Synthetic Member Group', ?, ?, ?)`,
			[JSON.stringify([]), NOW, NOW]
		);
		const insertMember = () =>
			connection.query(
				`INSERT INTO admin_group_members (admin_id, group_id) VALUES (?, ?)`,
				[adminId, groupResult.insertId]
			);
		await insertMember();
		await expectRejected(insertMember(), ['ER_DUP_ENTRY']);
	});
});
