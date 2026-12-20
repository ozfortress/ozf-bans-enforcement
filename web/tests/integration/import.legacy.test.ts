import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import { loadAdminAccessBySteamId } from '../../src/lib/server/auth/sessions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSteamId } from '../../src/lib/server/domain/identity';
import { runLegacyImport } from '../../src/lib/server/importer';
import type { LegacyImportReport } from '../../src/lib/server/importer/types';
import { FakeClock } from '../helpers/clock';
import { SYNTHETIC_ADMIN_HASH } from '../helpers/factories';
import {
	LEGACY_FIXTURE_PATH,
	LEGACY_TEST_DB,
	TEST_SERVICE_PORTS,
	readLegacyFixture
} from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TARGET_DB = 'ozf_bans_import_test';
const ROLLBACK_DB = 'ozf_bans_import_rollback_test';
const CLI_DB = 'ozf_bans_import_cli_test';
const CLOCK_START = '2026-12-19T00:00:00.000Z';

function databaseUrl(database: string): string {
	return `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_SERVICE_PORTS.mariadb}/${database}`;
}

function legacyUrl(database = LEGACY_TEST_DB): string {
	return databaseUrl(database);
}

async function rootConnection(): Promise<mysql.Connection> {
	return mysql.createConnection({
		host: '127.0.0.1',
		port: TEST_SERVICE_PORTS.mariadb,
		user: 'root',
		password: 'test-root-password',
		multipleStatements: true
	});
}

async function createFreshDatabase(database: string): Promise<void> {
	const root = await rootConnection();
	try {
		await root.query(`DROP DATABASE IF EXISTS \`${database}\``);
		await root.query(
			`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
		);
		await root.query(`GRANT ALL PRIVILEGES ON \`${database}\`.* TO 'ozf_test'@'%'`);
		await root.query('FLUSH PRIVILEGES');
	} finally {
		await root.end();
	}
	const migrated = execFileSync(process.execPath, ['scripts/migrate.ts'], {
		cwd: webDir,
		env: { ...process.env, DATABASE_URL: databaseUrl(database) },
		encoding: 'utf8',
		timeout: 60_000
	});
	const output = JSON.parse(migrated.trim().split(/\r?\n/).pop() ?? '{}') as {
		ok?: boolean;
		migrationsApplied?: number;
	};
	expect(output.ok, `migrate for ${database}`).toBe(true);
	expect(output.migrationsApplied).toBeGreaterThan(0);
}

async function appConnection(database: string): Promise<mysql.Connection> {
	const connection = await mysql.createConnection({
		host: '127.0.0.1',
		port: TEST_SERVICE_PORTS.mariadb,
		user: 'ozf_test',
		password: 'ozf_test_password',
		database,
		timezone: 'Z'
	});
	await connection.query("SET time_zone = '+00:00'");
	return connection;
}

async function count(connection: mysql.Connection, table: string): Promise<number> {
	const [rows] = await connection.query<mysql.RowDataPacket[]>(
		`SELECT COUNT(*) AS n FROM \`${table}\``
	);
	return Number(rows[0]?.n ?? 0);
}

async function rows(connection: mysql.Connection, query: string): Promise<mysql.RowDataPacket[]> {
	const [result] = await connection.query<mysql.RowDataPacket[]>(query);
	return result;
}

async function loadFixture(): Promise<void> {
	const root = await rootConnection();
	try {
		await root.query(readLegacyFixture());
	} finally {
		await root.end();
	}
}

function asReport(value: unknown): LegacyImportReport {
	return value as LegacyImportReport;
}

function parseJsonColumn(value: unknown): Record<string, unknown> {
	if (typeof value === 'string') return JSON.parse(value) as Record<string, unknown>;
	return value as Record<string, unknown>;
}

describe.skipIf(!servicesEnabled)('legacy Sourcebans++ importer', () => {
	const clock = new FakeClock(CLOCK_START);
	let target: mysql.Connection;
	let report: LegacyImportReport;
	let completedRunId: number;

	beforeAll(async () => {
		await loadFixture();
		await createFreshDatabase(TARGET_DB);
		target = await appConnection(TARGET_DB);
	});

	afterAll(async () => {
		if (target) await target.end();
		const root = await rootConnection();
		try {
			for (const database of [TARGET_DB, ROLLBACK_DB, CLI_DB]) {
				await root.query(`DROP DATABASE IF EXISTS \`${database}\``);
			}
		} finally {
			await root.end();
		}
	});

	it('runs a dry-run that reports every table without writing target rows', async () => {
		clock.set(CLOCK_START);
		const runsBefore = await count(target, 'migration_runs');
		const result = await runLegacyImport({
			legacyDatabaseUrl: legacyUrl(),
			targetDatabaseUrl: databaseUrl(TARGET_DB),
			dryRun: true,
			clock
		});
		expect(result.status).toBe('dry-run');
		expect(result.runId).toBeUndefined();
		const dryReport = asReport(result.report);
		expect(dryReport.balanced).toBe(true);
		expect(dryReport.sourceCounts).toMatchObject({
			sb_admins: 6,
			sb_bans: 11,
			sb_comms: 8,
			sb_comments: 4,
			sb_notes: 2,
			sb_submissions: 2,
			sb_protests: 2,
			sb_demos: 2,
			sb_settings: 20,
			sb_log: 3,
			sb_login_tokens: 1,
			sb_servers: 2,
			sb_mods: 1
		});
		expect(dryReport.importedCounts).toMatchObject({
			admins: 5,
			admin_groups: 4,
			admin_group_members: 4,
			bans: 11,
			comms: 8,
			comments: 4,
			player_notes: 2,
			submissions: 2,
			protests: 2,
			demos: 2,
			audit_log: 3,
			ban_reasons: 3,
			settings: 16
		});
		expect(await count(target, 'admins')).toBe(0);
		expect(await count(target, 'bans')).toBe(0);
		expect(await count(target, 'comms')).toBe(0);
		expect(await count(target, 'legacy_archive')).toBe(0);
		expect(await count(target, 'migration_runs')).toBe(runsBefore);
	});

	it('imports the full fixture, reconciles counts and ID maps, and leaves no webhook rows', async () => {
		clock.set(CLOCK_START);
		const result = await runLegacyImport({
			legacyDatabaseUrl: legacyUrl(),
			targetDatabaseUrl: databaseUrl(TARGET_DB),
			clock
		});
		expect(result.status).toBe('complete');
		expect(result.runId).toBeGreaterThan(0);
		completedRunId = result.runId as number;
		report = asReport(result.report);

		expect(report.balanced, JSON.stringify(report.reconciliation)).toBe(true);
		expect(report.mode).toBe('import');
		expect(report.sourceTables).toHaveLength(20);
		expect(report.anomaliesByRule).toMatchObject({
			skipped_console: 1,
			normalized_whitespace: expect.any(Number),
			invalid_identity: expect.any(Number),
			invalid_ip: expect.any(Number),
			owner_derived: expect.any(Number),
			unknown_permission_bits: expect.any(Number),
			duplicate_active_ban: expect.any(Number),
			permanent_sentinel: expect.any(Number),
			normalized_entities: expect.any(Number),
			unknown_comms_type: 1,
			suspicious_timestamp: expect.any(Number),
			secret_redacted: 1,
			rcon_stripped: 1,
			missing_demo_file: 2,
			orphan_reference: expect.any(Number)
		});
		for (const entry of Object.values(report.reconciliation)) {
			expect(entry.balanced).toBe(true);
			expect(entry.imported + entry.archived + entry.skipped).toBe(entry.source);
		}

		// Admin mapping, hashes, emails, ownership, capabilities, groups.
		expect(await count(target, 'admins')).toBe(5);
		const adminRows = await rows(
			target,
			`SELECT a.id, a.legacy_id, a.username, a.steam_id, a.steam_id_legacy, a.email,
			        a.password_hash, a.is_owner, a.capabilities, a.immunity,
			        GROUP_CONCAT(g.legacy_id ORDER BY g.legacy_id) AS group_ids
			 FROM admins a
			 LEFT JOIN admin_group_members m ON m.admin_id = a.id
			 LEFT JOIN admin_groups g ON g.id = m.group_id
			 GROUP BY a.id ORDER BY a.legacy_id`
		);
		expect(adminRows.map((r) => Number(r.legacy_id))).toEqual([1, 2, 3, 4, 5]);
		const adminByLegacyId = new Map(adminRows.map((r) => [Number(r.legacy_id), r]));
		expect(String(adminByLegacyId.get(1)?.steam_id)).toBe(
			parseSteamId('STEAM_0:0:900000001').steam64
		);
		expect(String(adminByLegacyId.get(1)?.steam_id_legacy)).toBe('STEAM_0:0:900000001');
		expect(String(adminByLegacyId.get(2)?.steam_id)).toBe(
			parseSteamId('STEAM_0:1:900000002').steam64
		);
		expect(String(adminByLegacyId.get(2)?.steam_id_legacy)).toBe('STEAM_0:1:900000002');
		expect(String(adminByLegacyId.get(3)?.steam_id)).toBe(
			parseSteamId('STEAM_0:1:900000003').steam64
		);
		expect(String(adminByLegacyId.get(3)?.steam_id_legacy)).toBe('STEAM_0:1:900000003');
		expect(adminByLegacyId.get(4)?.steam_id).toBeNull();
		expect(adminByLegacyId.get(4)?.steam_id_legacy).toBeNull();
		expect(String(adminByLegacyId.get(5)?.steam_id)).toBe(
			parseSteamId('STEAM_1:0:900000005').steam64
		);
		expect(String(adminByLegacyId.get(5)?.steam_id_legacy)).toBe('STEAM_1:0:900000005');
		expect(adminRows.find((r) => Number(r.legacy_id) === 4 && r.steam_id === null)).toBeTruthy();
		const owner = adminByLegacyId.get(1)!;
		expect(owner.username).toBe('synthetic_owner');
		expect(owner.email).toBe('owner@example.test');
		expect(owner.password_hash).toBe(SYNTHETIC_ADMIN_HASH);
		expect(Number(owner.is_owner)).toBe(1);
		expect(owner.immunity).toBe(100);
		expect(owner.group_ids).toBeNull();
		const negflags = adminByLegacyId.get(2)!;
		expect(Number(negflags.is_owner)).toBe(0);
		const negflagsCaps = (
			typeof negflags.capabilities === 'string'
				? JSON.parse(negflags.capabilities)
				: negflags.capabilities
		) as string[];
		expect(negflagsCaps).toEqual(
			expect.arrayContaining(['ban.create', 'comm.create', 'ban.import', 'ban.unban.group'])
		);
		expect(negflags.group_ids).toBe('1');
		const blank = adminByLegacyId.get(3)!;
		expect(blank.email).toBe('legacy-admin-3@imported.invalid');
		expect(blank.group_ids).toBe('1');
		const groupadmin = adminByLegacyId.get(5)!;
		expect(Number(groupadmin.is_owner)).toBe(1);
		expect(groupadmin.group_ids).toBe('2');

		// An invalid legacy authid stays null on both columns and is reported.
		expect(
			report.anomalies.some(
				(a) => a.table === 'sb_admins' && a.legacyKey === '4' && a.rule === 'invalid_identity'
			)
		).toBe(true);

		// T6 Steam OpenID admin lookup resolves an imported admin by canonical Steam64.
		const targetDb = drizzle({ client: target });
		const access = await loadAdminAccessBySteamId(
			targetDb as unknown as Parameters<typeof loadAdminAccessBySteamId>[0],
			parseSteamId('STEAM_0:0:900000001').steam64
		);
		expect(access).not.toBeNull();
		expect(access?.admin.legacyId).toBe(1);
		expect(access?.admin.steamIdLegacy).toBe('STEAM_0:0:900000001');
		expect(access?.permissions.isOwner).toBe(true);

		expect(await count(target, 'admin_groups')).toBe(4);
		const groupRows = await rows(
			target,
			'SELECT legacy_id, name, is_owner, capabilities FROM admin_groups ORDER BY legacy_id'
		);
		expect(groupRows.map((r) => Number(r.legacy_id))).toEqual([1, 2, 3, 4]);
		expect(groupRows.map((r) => String(r.name))).toEqual([
			'Synthetic Moderators',
			'Synthetic Negative Mask',
			'Synthetic Owner Group',
			'Synthetic Empty Group'
		]);
		expect(Number(groupRows[2].is_owner)).toBe(1);
		expect(await count(target, 'admin_group_members')).toBe(4);

		// Bans: permanent/expired/timed/removed/IP/entities/invalid IDs and duplicate report.
		expect(await count(target, 'bans')).toBe(11);
		const banRows = await rows(
			target,
			`SELECT id, legacy_id, target_type, steam_id, steam_id_legacy, player_ip,
			        player_ip_legacy, player_name, reason, length_seconds, is_permanent,
			        DATE_FORMAT(ends_at, '%Y-%m-%d %H:%i:%s') AS ends_at,
			        admin_id, admin_ip, source, country, removal_kind, removed_by,
			        removal_reason, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
			 FROM bans ORDER BY legacy_id`
		);
		expect(banRows.map((r) => Number(r.legacy_id))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
		const byBid = new Map(banRows.map((r) => [Number(r.legacy_id), r]));
		const steam2 = parseSteamId('STEAM_0:1:900000002').steam64;
		expect(Number(byBid.get(1)?.is_permanent)).toBe(1);
		expect(byBid.get(1)?.ends_at).toBeNull();
		expect(byBid.get(1)?.length_seconds).toBeNull();
		expect(byBid.get(2)?.ends_at).toBe('2025-02-01 00:00:00');
		expect(String(byBid.get(3)?.steam_id)).toBe(steam2);
		expect(String(byBid.get(3)?.steam_id_legacy)).toBe('STEAM_0:1:900000002');
		expect(Number(byBid.get(3)?.length_seconds)).toBe(7_776_000);
		expect(String(byBid.get(5)?.removal_kind)).toBe('unbanned');
		expect(String(byBid.get(5)?.removal_reason)).toBe('Synthetic unban explanation');
		expect(Number(byBid.get(5)?.removed_by)).toBe(Number(adminRows[0].id));
		expect(String(byBid.get(6)?.removal_kind)).toBe('deleted');
		expect(String(byBid.get(7)?.target_type)).toBe('ip');
		expect(String(byBid.get(7)?.player_ip)).toBe('203.0.113.77');
		expect(String(byBid.get(8)?.player_name)).toBe('Synthetic & Entity <Player>');
		expect(String(byBid.get(8)?.reason)).toBe(
			`Synthetic reason "quoted" 'apos' & more`
		);
		expect(byBid.get(9)?.player_ip).toBeNull();
		expect(String(byBid.get(9)?.player_ip_legacy)).toBe('999.999.999.999');
		expect(String(byBid.get(10)?.steam_id)).toBe(
			parseSteamId('STEAM_0:0:900000010').steam64
		);
		expect(String(byBid.get(10)?.created_at)).toBe('1970-01-01 00:00:00');
		expect(byBid.get(11)?.steam_id).toBeNull();
		expect(String(byBid.get(1)?.source)).toBe('legacy-server-1');
		expect(String(byBid.get(7)?.admin_ip)).toBe('192.0.2.7');

		// Comms.
		expect(await count(target, 'comms')).toBe(8);
		const commRows = await rows(
			target,
			`SELECT id, legacy_id, steam_id, steam_id_legacy, comm_type, is_permanent,
			        removal_kind, player_name, reason, length_seconds
			 FROM comms ORDER BY legacy_id`
		);
		expect(commRows.map((r) => Number(r.legacy_id))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		const commByBid = new Map(commRows.map((r) => [Number(r.legacy_id), r]));
		expect(String(commByBid.get(1)?.comm_type)).toBe('mute');
		expect(String(commByBid.get(2)?.comm_type)).toBe('gag');
		expect(String(commByBid.get(2)?.steam_id)).toBe(steam2);
		expect(String(commByBid.get(5)?.removal_kind)).toBe('unbanned');
		expect(String(commByBid.get(6)?.removal_kind)).toBe('deleted');
		expect(String(commByBid.get(7)?.player_name)).toBe('Synthetic & Gag <Player>');
		expect(String(commByBid.get(8)?.comm_type)).toBe('unknown');
		expect(commByBid.get(8)?.steam_id).toBeNull();
		expect(Number(commByBid.get(8)?.is_permanent)).toBe(1);

		// Comments, notes, submissions, protests, demos.
		expect(await count(target, 'comments')).toBe(4);
		const commentRows = await rows(
			target,
			'SELECT id, legacy_id, parent_type, parent_id, body, edited_by, edited_at FROM comments ORDER BY legacy_id'
		);
		const commentById = new Map(commentRows.map((r) => [Number(r.legacy_id), r]));
		expect(String(commentById.get(1)?.parent_type)).toBe('ban');
		expect(Number(commentById.get(1)?.parent_id)).toBe(Number(byBid.get(1)?.id));
		expect(String(commentById.get(3)?.parent_type)).toBe('comm');
		expect(Number(commentById.get(3)?.parent_id)).toBe(Number(commByBid.get(2)?.id));
		expect(String(commentById.get(2)?.body)).toBe('Synthetic edited comment & entity');
		expect(Number(commentById.get(2)?.edited_by)).toBe(Number(adminRows[0].id));
		expect(commentById.get(2)?.edited_at).not.toBeNull();

		expect(await count(target, 'player_notes')).toBe(2);
		const noteRows = await rows(
			target,
			'SELECT legacy_id, steam_id, author_admin_id, body FROM player_notes ORDER BY legacy_id'
		);
		expect(String(noteRows[0].steam_id)).toBe(steam2);
		expect(Number(noteRows[0].author_admin_id)).toBe(Number(adminRows[0].id));

		expect(await count(target, 'submissions')).toBe(2);
		const submissionRows = await rows(
			target,
			'SELECT id, legacy_id, steam_id, player_name, submitter_name, submitter_email, status, archived_by, source FROM submissions ORDER BY legacy_id'
		);
		expect(String(submissionRows[0].steam_id)).toBe(parseSteamId('STEAM_0:1:900000009').steam64);
		expect(String(submissionRows[0].source)).toBe('legacy-server-1');
		expect(String(submissionRows[1].status)).toBe('archived');
		expect(Number(submissionRows[1].archived_by)).toBe(Number(adminRows[0].id));

		expect(await count(target, 'protests')).toBe(2);
		const protestRows = await rows(
			target,
			'SELECT legacy_id, ban_id, steam_id, status, archived_by, reason FROM protests ORDER BY legacy_id'
		);
		expect(Number(protestRows[0].ban_id)).toBe(Number(byBid.get(1)?.id));
		expect(String(protestRows[0].steam_id)).toBe(String(byBid.get(1)?.steam_id));
		expect(String(protestRows[0].reason)).toBe('Synthetic protest reason & appeal');
		expect(String(protestRows[1].status)).toBe('archived');
		expect(Number(protestRows[1].archived_by)).toBe(Number(adminRows[0].id));

		expect(await count(target, 'demos')).toBe(2);
		const demoRows = await rows(
			target,
			'SELECT id, legacy_key, ban_id, submission_id, demo_type, stored_filename, original_filename, sha256 FROM demos ORDER BY legacy_key'
		);
		const demoByKey = new Map(demoRows.map((r) => [String(r.legacy_key), r]));
		expect(Number(demoByKey.get('B:1')?.ban_id)).toBe(Number(byBid.get(1)?.id));
		expect(demoByKey.get('C:2')?.ban_id).toBeNull();
		expect(demoByKey.get('C:2')?.submission_id).toBeNull();
		expect(String(demoByKey.get('B:1')?.stored_filename)).toBe('');
		expect(String(demoByKey.get('B:1')?.original_filename)).toBe('synthetic-ban-demo.dem');
		expect(demoByKey.get('B:1')?.sha256).toBeNull();

		// Settings, reasons, archives, audit log.
		const settingRows = await rows(
			target,
			`SELECT \`key\`, value, is_secret FROM settings
			 WHERE \`key\` IN ('site.title','template.title','config.enablepubliccomments','config.enableprotest',
			                  'config.enablecomms','config.enablesubmit','config.enablesteamlogin',
			                  'config.dateformat','banlist.bansperpage','banlist.hideadminname',
			                  'banlist.hideplayerips','smtp.host','smtp.user','smtp.port','smtp.verify_peer',
			                  'dash.intro.text','auth.maxlife','smtp.pass')`
		);
		const settingMap = Object.fromEntries(settingRows.map((r) => [String(r.key), r.value]));
		expect(settingMap['site.title']).toBe('Synthetic Bans Title');
		expect(settingMap['template.title']).toBe('Synthetic Bans Title');
		expect(settingMap['config.enablepubliccomments']).toBe('1');
		expect(settingMap['config.enableprotest']).toBe('1');
		expect(settingMap['config.enablecomms']).toBe('1');
		expect(settingMap['banlist.bansperpage']).toBe('25');
		expect(settingMap['smtp.host']).toBe('mailpit.example.test');
		expect(settingMap['smtp.pass']).toBe('');
		expect(settingMap['auth.maxlife']).toBe('3600');
		expect(await count(target, 'settings')).toBe(38);

		expect(await count(target, 'ban_reasons')).toBe(11);
		const reasonRows = await rows(
			target,
			'SELECT label FROM ban_reasons ORDER BY position, id'
		);
		expect(reasonRows.map((r) => String(r.label))).toEqual(
			expect.arrayContaining([
				'Synthetic Reason Alpha',
				'Synthetic Reason Beta',
				'Synthetic Reason Gamma'
			])
		);
		expect(await count(target, 'duration_presets')).toBe(7);

		expect(await count(target, 'legacy_settings_archive')).toBe(3);
		const archivedSettings = await rows(
			target,
			'SELECT setting_key, value, is_redacted, archive_reason FROM legacy_settings_archive ORDER BY legacy_id'
		);
		expect(archivedSettings.map((r) => String(r.setting_key)).sort()).toEqual([
			'config.theme',
			'config.version',
			'smtp.pass'
		]);
		const passArchive = archivedSettings.find((r) => r.setting_key === 'smtp.pass');
		expect(Number(passArchive?.is_redacted)).toBe(1);
		expect(passArchive?.value).toBeNull();

		expect(await count(target, 'legacy_archive')).toBe(15);
		const archiveRows = await rows(
			target,
			'SELECT source_table, legacy_pk, row_json FROM legacy_archive ORDER BY source_table, legacy_pk'
		);
		const archiveByTable: Record<string, number> = {};
		for (const row of archiveRows) {
			const table = String(row.source_table);
			archiveByTable[table] = (archiveByTable[table] ?? 0) + 1;
		}
		expect(archiveByTable).toEqual({
			sb_admins_servers_groups: 3,
			sb_banlog: 2,
			sb_mods: 1,
			sb_overrides: 1,
			sb_servers: 2,
			sb_servers_groups: 2,
			sb_srvgroups: 2,
			sb_srvgroups_overrides: 2
		});
		const archiveJson = JSON.stringify(archiveRows);
		expect(archiveJson).not.toContain('synthetic-rcon-placeholder');
		expect(archiveJson).not.toContain('sb_login_tokens');

		expect(await count(target, 'audit_log')).toBe(3);
		const auditRows = await rows(
			target,
			'SELECT legacy_id, severity, message, actor_admin_id, metadata FROM audit_log ORDER BY legacy_id'
		);
		expect(auditRows.map((r) => String(r.severity))).toEqual(['info', 'warning', 'error']);
		expect(String(auditRows[0].message)).toBe('Synthetic log title: Synthetic log message');
		expect(Number(auditRows[0].actor_admin_id)).toBe(Number(adminRows[0].id));
		expect(auditRows[2].actor_admin_id).toBeNull();
		const auditJson = JSON.stringify(auditRows);
		expect(auditJson).not.toContain('synthetic query placeholder');
		expect(auditJson).not.toContain('synthetic_function');
		expect(auditJson).not.toContain('192.0.2.60');

		expect(await count(target, 'discord_webhooks')).toBe(0);
		expect(await count(target, 'discord_deliveries')).toBe(0);

		// ID maps in the report match the actual generated IDs for every table.
		const idMapChecks: Array<[string, string, string]> = [
			['admins', 'legacy_id', 'admins'],
			['admin_groups', 'legacy_id', 'admin_groups'],
			['bans', 'legacy_id', 'bans'],
			['comms', 'legacy_id', 'comms'],
			['comments', 'legacy_id', 'comments'],
			['player_notes', 'legacy_id', 'player_notes'],
			['submissions', 'legacy_id', 'submissions'],
			['protests', 'legacy_id', 'protests'],
			['audit_log', 'legacy_id', 'audit_log']
		];
		for (const [mapName, column, table] of idMapChecks) {
			const actual = await rows(target, `SELECT ${column} AS k, id FROM \`${table}\` ORDER BY id`);
			const actualMap = Object.fromEntries(actual.map((r) => [String(r.k), Number(r.id)]));
			expect(report.idMaps[mapName], mapName).toEqual(actualMap);
		}
		const actualDemos = await rows(target, 'SELECT legacy_key AS k, id FROM demos ORDER BY id');
		expect(report.idMaps.demos).toEqual(
			Object.fromEntries(actualDemos.map((r) => [String(r.k), Number(r.id)]))
		);

		// Report stored on migration_runs and balanced; no PII/secrets in report.
		const runRows = await rows(
			target,
			`SELECT id, status, error_summary, report FROM migration_runs
			 WHERE kind = 'legacy-import' ORDER BY id`
		);
		expect(runRows).toHaveLength(1);
		expect(String(runRows[0].status)).toBe('complete');
		expect(runRows[0].error_summary).toBeNull();
		expect(Number(runRows[0].id)).toBe(completedRunId);
		const storedReport = parseJsonColumn(runRows[0].report) as unknown as LegacyImportReport;
		expect(storedReport.balanced).toBe(true);
		expect(storedReport.anomalies.length).toBe(report.anomalies.length);
		const reportJson = JSON.stringify(report);
		for (const forbidden of [
			'owner@example.test',
			SYNTHETIC_ADMIN_HASH,
			'192.0.2.',
			'synthetic-rcon-placeholder',
			'synthetic-token-secret-not-real',
			'ozf_test_password'
		]) {
			expect(reportJson, forbidden).not.toContain(forbidden);
		}
	});

	it('reruns as a no-op without a force flag', async () => {
		clock.set(CLOCK_START);
		const before = {
			admins: await count(target, 'admins'),
			bans: await count(target, 'bans'),
			comms: await count(target, 'comms'),
			runs: await count(target, 'migration_runs'),
			archive: await count(target, 'legacy_archive')
		};
		const result = await runLegacyImport({
			legacyDatabaseUrl: legacyUrl(),
			targetDatabaseUrl: databaseUrl(TARGET_DB),
			clock
		});
		expect(result.status).toBe('noop');
		expect(result.runId).toBe(completedRunId);
		expect(await count(target, 'admins')).toBe(before.admins);
		expect(await count(target, 'bans')).toBe(before.bans);
		expect(await count(target, 'comms')).toBe(before.comms);
		expect(await count(target, 'migration_runs')).toBe(before.runs);
		expect(await count(target, 'legacy_archive')).toBe(before.archive);
	});

	it('rolls back all imported rows on an injected mid-import SQL failure and records a failed run', async () => {
		clock.set(CLOCK_START);
		await createFreshDatabase(ROLLBACK_DB);
		const rollbackTarget = await appConnection(ROLLBACK_DB);
		try {
			await expect(
				runLegacyImport({
					legacyDatabaseUrl: legacyUrl(),
					targetDatabaseUrl: databaseUrl(ROLLBACK_DB),
					clock,
					onStage: async (stage, tx) => {
						if (stage === 'bans') {
							await tx.execute(sql`SELECT * FROM __injected_mid_import_failure__`);
						}
					}
				})
			).rejects.toThrow();

			for (const table of [
				'admins',
				'admin_groups',
				'admin_group_members',
				'bans',
				'comms',
				'comments',
				'player_notes',
				'submissions',
				'protests',
				'demos',
				'legacy_archive',
				'legacy_settings_archive',
				'discord_webhooks',
				'discord_deliveries',
				'mail_outbox'
			]) {
				expect(await count(rollbackTarget, table), table).toBe(0);
			}
			// Reasons added before the failure rolled back too; migrations/seeds remain.
			expect(await count(rollbackTarget, 'ban_reasons')).toBe(8);
			expect(await count(rollbackTarget, 'duration_presets')).toBe(7);
			expect(await count(rollbackTarget, 'settings')).toBe(38);

			const runRows = await rows(
				rollbackTarget,
				`SELECT status, error_summary, report FROM migration_runs
				 WHERE kind = 'legacy-import' ORDER BY id`
			);
			expect(runRows).toHaveLength(1);
			expect(String(runRows[0].status)).toBe('failed');
			expect(runRows[0].report).toBeNull();
			expect(String(runRows[0].error_summary)).not.toContain('ozf_test_password');
			expect(String(runRows[0].error_summary)).not.toContain('mysql://');

			// A subsequent run without the injected failure resumes cleanly.
			const resumed = await runLegacyImport({
				legacyDatabaseUrl: legacyUrl(),
				targetDatabaseUrl: databaseUrl(ROLLBACK_DB),
				clock
			});
			expect(resumed.status).toBe('complete');
			expect(asReport(resumed.report).balanced).toBe(true);
			expect(await count(rollbackTarget, 'admins')).toBe(5);
			expect(await count(rollbackTarget, 'bans')).toBe(11);
			const completeCount = await rows(
				rollbackTarget,
				`SELECT COUNT(*) AS n FROM migration_runs WHERE kind='legacy-import' AND status='complete'`
			);
			expect(Number(completeCount[0].n)).toBe(1);
		} finally {
			await rollbackTarget.end();
		}
	});

	it('exposes the CLI verify command that prints reconciliation and stores the run', async () => {
		clock.set(CLOCK_START);
		await createFreshDatabase(CLI_DB);
		const env = { ...process.env };
		delete env.LEGACY_DATABASE_URL;
		delete env.DATABASE_URL;
		const first = execFileSync(
			process.execPath,
			[
				'scripts/run-import-legacy.mjs',
				'--source',
				LEGACY_TEST_DB,
				'--target',
				databaseUrl(CLI_DB)
			],
			{ cwd: webDir, env, encoding: 'utf8', timeout: 60_000 }
		);
		const firstJson = JSON.parse(first.trim().split(/\r?\n/).pop() ?? '{}') as {
			ok: boolean;
			status: string;
			runId: number;
			report: LegacyImportReport;
		};
		expect(firstJson.ok).toBe(true);
		expect(firstJson.status).toBe('complete');
		expect(firstJson.report.balanced).toBe(true);
		expect(firstJson.report.importedCounts.bans).toBe(11);
		expect(first).not.toContain('owner@example.test');
		expect(first).not.toContain('synthetic-token-secret-not-real');

		const cliTarget = await appConnection(CLI_DB);
		try {
			const runRows = await rows(
				cliTarget,
				`SELECT id, status, report FROM migration_runs WHERE kind='legacy-import' ORDER BY id`
			);
			expect(runRows).toHaveLength(1);
			expect(Number(runRows[0].id)).toBe(firstJson.runId);
			expect(String(runRows[0].status)).toBe('complete');
			expect(parseJsonColumn(runRows[0].report).balanced).toBe(true);
		} finally {
			await cliTarget.end();
		}

		const second = execFileSync(
			process.execPath,
			[
				'scripts/run-import-legacy.mjs',
				'--source',
				LEGACY_TEST_DB,
				'--target',
				databaseUrl(CLI_DB)
			],
			{ cwd: webDir, env, encoding: 'utf8', timeout: 60_000 }
		);
		const secondJson = JSON.parse(second.trim().split(/\r?\n/).pop() ?? '{}') as {
			status: string;
		};
		expect(secondJson.status).toBe('noop');
	});
});
