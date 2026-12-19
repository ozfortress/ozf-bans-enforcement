import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';

/**
 * Idempotent, advisory-locked database migrator for the clean ozf-bans schema.
 *
 * Usage:
 *   DATABASE_URL=mysql://user:pass@host:3306/db pnpm --dir web db:migrate
 *
 * Steps:
 *   1. Acquire MariaDB advisory lock GET_LOCK('ozf_bans_schema_migrate', 30).
 *   2. Apply pending Drizzle SQL migrations from web/drizzle.
 *   3. INSERT IGNORE default settings, ban reasons, and duration presets.
 *   4. Record a migration_runs audit row only when something actually changed.
 *
 * Reruns apply zero migrations and insert zero seed rows (true no-op).
 * Failure exits non-zero and never prints the database URL or credentials.
 */

const scriptDir = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(scriptDir, '..');
const migrationsFolder = resolve(webDir, 'drizzle');

if (!process.env.DATABASE_URL && existsSync(resolve(webDir, '.env'))) {
	try {
		process.loadEnvFile(resolve(webDir, '.env'));
	} catch {
		// A malformed .env still fails below with a missing DATABASE_URL message.
	}
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	console.error('db:migrate: DATABASE_URL is required (environment or web/.env).');
	process.exit(1);
}

const LOCK_NAME = 'ozf_bans_schema_migrate';
const LOCK_TIMEOUT_SECONDS = 30;

const DEFAULT_SETTINGS: ReadonlyArray<[key: string, value: string, secret?: boolean]> = [
	['site.title', 'Ozfortress Bans'],
	['site.timezone', 'Australia/Sydney'],
	['config.timezone', 'Australia/Sydney'],
	['config.dateformat', 'Y-m-d H:i'],
	['config.password.minlength', '7'],
	['config.debug', '0'],
	['config.defaultpage', '0'],
	['config.exportpublic', '0'],
	['config.enablepubliccomments', '0'],
	['config.enableprotest', '0'],
	['config.enablesubmit', '1'],
	['config.enablesteamlogin', '0'],
	['steam.api_key', '', true],
	['config.enablecomms', '1'],
	['config.enablegroupbanning', '0'],
	['config.enablefriendsbanning', '0'],
	['config.enablenormallogin', '1'],
	['banlist.bansperpage', '100'],
	['banlist.hideadminname', '0'],
	['banlist.hideplayerips', '1'],
	['banlist.nocountryfetch', '1'],
	['auth.maxlife', '1440'],
	['auth.maxlife.remember', '10080'],
	['auth.maxlife.steam', '10080'],
	['dash.intro.title', 'Ozfortress Ban List'],
	['dash.intro.text', ''],
	['template.title', 'Ozfortress Bans'],
	['template.logo', ''],
	['config.mail.from_email', ''],
	['config.mail.from_name', 'Ozfortress Bans'],
	['smtp.host', ''],
	['smtp.port', '587'],
	['smtp.user', ''],
	['smtp.pass', '', true],
	['smtp.verify_peer', '1'],
	['protest.emailonlyinvolved', '0'],
	['api.cache_ttl_seconds', '30'],
	['api.rate_limit_per_minute', '600']
];

// Legacy customreasons labels, in order. Durations use 30-day months and
// 360-day years per docs/data-migration.md.
const DEFAULT_REASONS: ReadonlyArray<[label: string, preset: string, labelText: string, seconds: number]> = [
	['3-Month OZF Ban', '3m', '3 months', 7_776_000],
	['6-Month OZF Ban', '6m', '6 months', 15_552_000],
	['1-Year OZF Ban', '1y', '1 year', 31_104_000],
	['2-Year OZF Ban', '2y', '2 years', 62_208_000],
	['3-Year OZF Ban', '3y', '3 years', 93_312_000],
	['4-Year OZF Ban', '4y', '4 years', 124_416_000],
	['5-Year OZF Ban', '5y', '5 years', 155_520_000],
	['Permanent OZF Ban', 'permanent', 'Permanent', 0]
];

async function main(): Promise<void> {
	const connection = await mysql.createConnection({
		uri: databaseUrl,
		timezone: 'Z',
		dateStrings: true
	});

	let lockHeld = false;
	try {
		const [lockRows] = await connection.query<mysql.RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS locked', [
			LOCK_NAME,
			LOCK_TIMEOUT_SECONDS
		]);
		lockHeld = lockRows[0]?.locked === 1;
		if (!lockHeld) {
			throw new Error(`could not acquire migration advisory lock "${LOCK_NAME}" within ${LOCK_TIMEOUT_SECONDS}s`);
		}

		await connection.query("SET time_zone = '+00:00'");

		const appliedBefore = await countAppliedMigrations(connection);
		const db = drizzle({ client: connection });
		await migrate(db, { migrationsFolder });
		const appliedAfter = await countAppliedMigrations(connection);

		let seeded = 0;
		seeded += await seedSettings(connection);
		seeded += await seedReasonsAndPresets(connection);

		const migrationsApplied = Math.max(0, appliedAfter - appliedBefore);
		if (migrationsApplied > 0 || seeded > 0) {
			await connection.query(
				`INSERT INTO migration_runs (kind, status, started_at, finished_at)
				 VALUES ('schema-migrate', 'complete', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`
			);
		}

		await connection.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
		lockHeld = false;

		console.log(
			JSON.stringify({
				ok: true,
				migrationsApplied,
				seedRowsInserted: seeded,
				alreadyCurrent: migrationsApplied === 0 && seeded === 0
			})
		);
	} finally {
		if (lockHeld) {
			try {
				await connection.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
			} catch {
				// Connection close releases the lock regardless.
			}
		}
		await connection.end();
	}
}

async function countAppliedMigrations(connection: mysql.Connection): Promise<number> {
	const [tables] = await connection.query<mysql.RowDataPacket[]>(
		`SELECT COUNT(*) AS n FROM information_schema.tables
		 WHERE table_schema = DATABASE() AND table_name = '__drizzle_migrations'`
	);
	if (Number(tables[0]?.n ?? 0) === 0) return 0;
	const [rows] = await connection.query<mysql.RowDataPacket[]>(
		'SELECT COUNT(*) AS n FROM `__drizzle_migrations`'
	);
	return Number(rows[0]?.n ?? 0);
}

async function seedSettings(connection: mysql.Connection): Promise<number> {
	let inserted = 0;
	for (const [key, value, secret] of DEFAULT_SETTINGS) {
		const [result] = await connection.query<mysql.ResultSetHeader>(
			`INSERT IGNORE INTO settings (\`key\`, value, is_secret, created_at, updated_at)
			 VALUES (?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
			[key, value, secret ? 1 : 0]
		);
		inserted += result.affectedRows;
	}
	return inserted;
}

async function seedReasonsAndPresets(connection: mysql.Connection): Promise<number> {
	let inserted = 0;
	let position = 0;
	for (const [label, presetName, presetLabel, seconds] of DEFAULT_REASONS) {
		position += 1;
		const [reasonResult] = await connection.query<mysql.ResultSetHeader>(
			`INSERT IGNORE INTO ban_reasons (label, description, is_active, position, created_at, updated_at)
			 VALUES (?, NULL, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
			[label, position]
		);
		inserted += reasonResult.affectedRows;

		// Permanent is a mode on the ban form, not a duration_presets seconds row.
		if (seconds <= 0) continue;
		const [presetResult] = await connection.query<mysql.ResultSetHeader>(
			`INSERT IGNORE INTO duration_presets (name, label, length_seconds, is_active, position, created_at, updated_at)
			 VALUES (?, ?, ?, 1, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
			[presetName, presetLabel, seconds, position]
		);
		inserted += presetResult.affectedRows;
	}
	return inserted;
}

main().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	// Never echo DATABASE_URL or raw credentials.
	console.error(`db:migrate failed: ${message.replace(/mysql:\/\/[^\s]+/g, 'mysql://<redacted>')}`);
	process.exitCode = 1;
});
