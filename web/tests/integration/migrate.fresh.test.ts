import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import {
	DEFAULT_BAN_REASON_LABELS,
	DEFAULT_DURATION_PRESETS,
	SETTING_ALIASES,
	SETTING_ALIAS_DEFAULTS,
	SETTING_DEFINITIONS
} from '../../src/lib/server/settings/defaults';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const FRESH_DB = 'ozf_bans_test_fresh';
const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const EXPECTED_SETTING_KEYS = [
	...SETTING_DEFINITIONS.map((definition) => definition.key),
	...Object.keys(SETTING_ALIASES)
].sort();

/**
 * Proves a fresh database migrated from web/drizzle by scripts/migrate.ts gets
 * every canonical catalog setting plus both legacy aliases (36 + 2 = 38),
 * the 8 legacy reasons, and the 7 timed duration presets — independent of any
 * pre-existing/stale test volume.
 */
describe.skipIf(!servicesEnabled)('fresh database migration seed parity', () => {
	it('fresh db:migrate seeds all catalog settings, reasons, and presets and reruns as a no-op', async () => {
		const admin = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'root',
			password: 'test-root-password'
		});
		try {
			await admin.query(`DROP DATABASE IF EXISTS \`${FRESH_DB}\``);
			await admin.query(
				`CREATE DATABASE \`${FRESH_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
			);
			await admin.query(`GRANT ALL PRIVILEGES ON \`${FRESH_DB}\`.* TO 'ozf_test'@'%'`);
			await admin.query('FLUSH PRIVILEGES');
		} finally {
			await admin.end();
		}

		const databaseUrl = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_SERVICE_PORTS.mariadb}/${FRESH_DB}`;
		const runMigrate = (): Record<string, unknown> => {
			const output = execFileSync(process.execPath, ['scripts/migrate.ts'], {
				cwd: webDir,
				env: { ...process.env, DATABASE_URL: databaseUrl },
				encoding: 'utf8',
				timeout: 60_000
			});
			const lines = output.trim().split(/\r?\n/);
			return JSON.parse(lines[lines.length - 1] ?? '{}') as Record<string, unknown>;
		};

		try {
			const expectedSettingCount = EXPECTED_SETTING_KEYS.length;
			expect(expectedSettingCount).toBe(38);

			const first = runMigrate();
			// 0000 base schema + 0001 admins steam_id columns + 0002 mail_outbox.
			expect(first).toMatchObject({
				ok: true,
				migrationsApplied: 3,
				seedRowsInserted: expectedSettingCount + DEFAULT_BAN_REASON_LABELS.length + DEFAULT_DURATION_PRESETS.length,
				alreadyCurrent: false
			});

			const app = await mysql.createConnection({
				host: '127.0.0.1',
				port: TEST_SERVICE_PORTS.mariadb,
				user: 'ozf_test',
				password: 'ozf_test_password',
				database: FRESH_DB,
				dateStrings: true
			});
			try {
				const [settingRows] = await app.query<mysql.RowDataPacket[]>(
					'SELECT `key`, value, is_secret FROM settings ORDER BY `key`'
				);
				expect(settingRows).toHaveLength(expectedSettingCount);
				expect(settingRows.map((row) => String(row.key))).toEqual(EXPECTED_SETTING_KEYS);
				for (const definition of SETTING_DEFINITIONS) {
					const row = settingRows.find((candidate) => candidate.key === definition.key);
					expect(row, definition.key).toBeTruthy();
					expect(String(row?.value), definition.key).toBe(definition.defaultValue);
					expect(Boolean(Number(row?.is_secret)), definition.key).toBe(
						definition.secret === true
					);
				}
				for (const [alias, canonical] of Object.entries(SETTING_ALIASES)) {
					const row = settingRows.find((candidate) => candidate.key === alias);
					const expectedValue =
						SETTING_ALIAS_DEFAULTS[alias] ??
						SETTING_DEFINITIONS.find((definition) => definition.key === canonical)!.defaultValue;
					expect(String(row?.value), alias).toBe(expectedValue);
				}

				const [reasonRows] = await app.query<mysql.RowDataPacket[]>(
					'SELECT label FROM ban_reasons ORDER BY position, id'
				);
				expect(reasonRows.map((row) => String(row.label))).toEqual([...DEFAULT_BAN_REASON_LABELS]);

				const [presetRows] = await app.query<mysql.RowDataPacket[]>(
					'SELECT name, length_seconds FROM duration_presets ORDER BY position, id'
				);
				expect(
					presetRows.map((row) => [String(row.name), Number(row.length_seconds)])
				).toEqual(DEFAULT_DURATION_PRESETS.map((preset) => [preset.name, preset.lengthSeconds]));
			} finally {
				await app.end();
			}

			const second = runMigrate();
			expect(second).toMatchObject({
				ok: true,
				migrationsApplied: 0,
				seedRowsInserted: 0,
				alreadyCurrent: true
			});
		} finally {
			const cleanup = await mysql.createConnection({
				host: '127.0.0.1',
				port: TEST_SERVICE_PORTS.mariadb,
				user: 'root',
				password: 'test-root-password'
			});
			try {
				await cleanup.query(`DROP DATABASE IF EXISTS \`${FRESH_DB}\``);
			} finally {
				await cleanup.end();
			}
		}
	});
});
