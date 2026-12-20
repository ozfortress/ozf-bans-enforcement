import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hashSync } from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import type { AppDatabase } from '../database';
import { closeAppDatabase, getAppDatabase } from '../db/client';
import { admins } from '../db/schema';
import { resolveEncryptionKey } from '../discord/crypto';
import { getRuntimeDiscordWorker, type DiscordWorker } from '../discord';
import { runLegacyImport } from '../importer/run';
import { redactErrorSummary } from '../importer/mapping';
import { repairMissingLegacyAdmins, repairLegacyAdminGroups } from '../importer/repair-admins';
import { resetRuntimeRedisClientForTests } from '../api/redis';
import { seedDefaultBanReasonsAndPresets } from '../reasons/seed';
import {
	SETTING_ALIASES,
	SETTING_ALIAS_DEFAULTS,
	SETTING_DEFINITIONS
} from '../settings/defaults';

export interface RuntimeEnv {
	readonly [key: string]: string | undefined;
}

interface RuntimeState {
	startedAt: Date;
	worker: DiscordWorker;
}

let runtimeState: RuntimeState | null = null;

function flagEnabled(value: string | undefined): boolean {
	return value === '1' || value?.toLowerCase() === 'true' || value?.toLowerCase() === 'yes';
}

function requireEnv(env: RuntimeEnv, key: string): string {
	const value = env[key]?.trim();
	if (!value) throw new Error(`Missing required environment variable: ${key}`);
	return value;
}

export function validateRuntimeEnv(env: RuntimeEnv = process.env): void {
	const databaseUrl = requireEnv(env, 'DATABASE_URL');
	if (!/^mysql:\/\//i.test(databaseUrl)) {
		throw new Error('DATABASE_URL must be a mysql:// connection URL');
	}
	const origin = requireEnv(env, 'ORIGIN');
	let parsedOrigin: URL;
	try {
		parsedOrigin = new URL(origin);
	} catch {
		throw new Error('ORIGIN must be a valid absolute URL');
	}
	if (parsedOrigin.protocol !== 'https:' && env.NODE_ENV === 'production') {
		throw new Error('ORIGIN must use https in production');
	}
	const sessionSecret = requireEnv(env, 'SESSION_SECRET');
	if (sessionSecret.length < 32) {
		throw new Error('SESSION_SECRET must be at least 32 characters');
	}
	resolveEncryptionKey(env);
	if (flagEnabled(env.RUN_LEGACY_IMPORT)) {
		if (!env.LEGACY_DUMP_PATH?.trim() && !env.LEGACY_DATABASE_URL?.trim()) {
			throw new Error('RUN_LEGACY_IMPORT requires LEGACY_DUMP_PATH or LEGACY_DATABASE_URL');
		}
	}
	const uploadDir = env.UPLOAD_DIR?.trim() || '/app/data/uploads';
	mkdirSync(uploadDir, { recursive: true });
}

async function runStartupMigrations(databaseUrl: string, migrationsFolder: string): Promise<number> {
	if (!existsSync(migrationsFolder)) {
		throw new Error(`Migrations folder not found: ${migrationsFolder}`);
	}
	const connection = await mysql.createConnection({
		uri: databaseUrl,
		timezone: 'Z',
		dateStrings: true
	});
	let lockHeld = false;
	try {
		const [lockRows] = await connection.query<mysql.RowDataPacket[]>(
			'SELECT GET_LOCK(?, ?) AS locked',
			['ozf_bans_schema_migrate', 30]
		);
		lockHeld = Number(lockRows[0]?.locked ?? 0) === 1;
		if (!lockHeld) throw new Error('Could not acquire schema migration lock');
		await connection.query("SET time_zone = '+00:00'");
		const db = drizzle({ client: connection });
		await migrate(db, { migrationsFolder });
		let seeded = 0;
		for (const definition of SETTING_DEFINITIONS) {
			const [result] = await connection.query<mysql.ResultSetHeader>(
				`INSERT IGNORE INTO settings (\`key\`, value, is_secret, created_at, updated_at)
				 VALUES (?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
				[definition.key, definition.defaultValue, definition.secret ? 1 : 0]
			);
			seeded += result.affectedRows;
		}
		for (const [alias, canonical] of Object.entries(SETTING_ALIASES)) {
			const definition = SETTING_DEFINITIONS.find((item) => item.key === canonical);
			if (!definition) continue;
			const [result] = await connection.query<mysql.ResultSetHeader>(
				`INSERT IGNORE INTO settings (\`key\`, value, is_secret, created_at, updated_at)
				 VALUES (?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
				[
					alias,
					SETTING_ALIAS_DEFAULTS[alias] ?? definition.defaultValue,
					definition.secret ? 1 : 0
				]
			);
			seeded += result.affectedRows;
		}
		seeded += await seedDefaultBanReasonsAndPresets(db as unknown as AppDatabase);
		if (seeded > 0) {
			await connection.query(
				`INSERT INTO migration_runs (kind, status, started_at, finished_at)
				 VALUES ('schema-migrate', 'complete', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`
			);
		}
		await connection.query('SELECT RELEASE_LOCK(?)', ['ozf_bans_schema_migrate']);
		lockHeld = false;
		return seeded;
	} finally {
		if (lockHeld) {
			try {
				await connection.query('SELECT RELEASE_LOCK(?)', ['ozf_bans_schema_migrate']);
			} catch {
			}
		}
		await connection.end();
	}
}

async function executeLegacyDumpIfPresent(env: RuntimeEnv, databaseUrl: string): Promise<void> {
	const dumpPath = env.LEGACY_DUMP_PATH?.trim();
	if (!dumpPath) return;
	if (!existsSync(dumpPath)) throw new Error(`LEGACY_DUMP_PATH file not found: ${dumpPath}`);
	const connection = await mysql.createConnection({
		uri: databaseUrl,
		timezone: 'Z',
		multipleStatements: true,
		charset: 'utf8mb4'
	});
	try {
		const [existing] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT id FROM migration_runs
			 WHERE kind = 'legacy-dump' AND status = 'complete'
			 ORDER BY id DESC LIMIT 1`
		);
		if (existing.length > 0) return;
		const sqlText = readFileSync(dumpPath, 'utf8');
		await connection.query("SET time_zone = '+00:00'");
		await connection.query(sqlText);
		await connection.query(
			`INSERT INTO migration_runs (kind, status, started_at, finished_at)
			 VALUES ('legacy-dump', 'complete', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`
		);
		console.log(JSON.stringify({ event: 'runtime.legacy_dump_imported', bytes: sqlText.length }));
	} finally {
		await connection.end();
	}
}

async function runStartupLegacyImport(env: RuntimeEnv, databaseUrl: string): Promise<void> {
	if (!flagEnabled(env.RUN_LEGACY_IMPORT)) return;
	await executeLegacyDumpIfPresent(env, databaseUrl);
	const legacyDatabaseUrl = env.LEGACY_DATABASE_URL?.trim() || databaseUrl;
	const result = await runLegacyImport({
		legacyDatabaseUrl,
		targetDatabaseUrl: databaseUrl,
		uploadDir: env.UPLOAD_DIR?.trim() || '/app/data/uploads'
	});
	const report = result.report as { balanced?: boolean; importedCounts?: Record<string, number> } | undefined;
	console.log(
		JSON.stringify({
			event: 'runtime.legacy_import_complete',
			status: result.status,
			runId: result.runId ?? null,
			balanced: report?.balanced ?? null,
			importedCounts: report?.importedCounts ?? {}
		})
	);
}

async function applyBootstrapAdmin(env: RuntimeEnv, db: AppDatabase): Promise<void> {
	const username = env.BOOTSTRAP_ADMIN_USERNAME?.trim();
	const password = env.BOOTSTRAP_ADMIN_PASSWORD;
	if (!username || !password) return;
	if (password.length < 8) throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters');
	const now = new Date();
	const passwordHash = hashSync(password, 12);
	const [existing] = await db.select().from(admins).where(eq(admins.username, username)).limit(1);
	if (existing) {
		await db
			.update(admins)
			.set({
				passwordHash,
				isActive: true,
				failedLoginAttempts: 0,
				lockedUntil: null,
				passwordChangedAt: now,
				updatedAt: now
			})
			.where(eq(admins.id, existing.id));
		console.log(JSON.stringify({ event: 'runtime.bootstrap_admin_updated', username }));
		return;
	}
	const email = env.BOOTSTRAP_ADMIN_EMAIL?.trim() || `${username}@ozfortress.invalid`;
	await db.insert(admins).values({
		username,
		email,
		steamId: null,
		steamIdLegacy: null,
		passwordHash,
		capabilities: ['owner'],
		isOwner: true,
		immunity: 100,
		isActive: true,
		failedLoginAttempts: 0,
		lockedUntil: null,
		passwordChangedAt: now,
		createdAt: now,
		updatedAt: now
	});
	console.log(JSON.stringify({ event: 'runtime.bootstrap_admin_created', username }));
}

export async function startProductionRuntime(env: RuntimeEnv = process.env): Promise<void> {
	if (runtimeState) return;
	validateRuntimeEnv(env);
	const databaseUrl = requireEnv(env, 'DATABASE_URL');
	const migrationsFolder = env.MIGRATIONS_DIR?.trim() || resolve(process.cwd(), 'drizzle');
	const seeded = await runStartupMigrations(databaseUrl, migrationsFolder);
	console.log(JSON.stringify({ event: 'runtime.migrations_ready', seedRowsInserted: seeded }));
	await runStartupLegacyImport(env, databaseUrl);
	try {
		const repair = await repairMissingLegacyAdmins(databaseUrl);
		if (repair.status === 'complete') {
			console.log(JSON.stringify({ event: 'runtime.legacy_admin_repair', ...repair }));
		}
		const groupRepair = await repairLegacyAdminGroups(databaseUrl);
		if (groupRepair.status === 'complete') {
			console.log(JSON.stringify({ event: 'runtime.legacy_admin_group_repair', ...groupRepair }));
		}
	} catch (error) {
		console.error(
			JSON.stringify({
				event: 'runtime.legacy_admin_repair_failed',
				error: redactErrorSummary(error)
			})
		);
	}
	const db = getAppDatabase();
	await applyBootstrapAdmin(env, db);
	const worker = getRuntimeDiscordWorker({ db, env });
	worker.start();
	runtimeState = { startedAt: new Date(), worker };
	console.log(
		JSON.stringify({
			event: 'runtime.started',
			workerId: worker.workerId,
			pollMs: worker.getStats().workerPollMs
		})
	);
	registerShutdownHandlers();
}

let shutdownRegistered = false;
function registerShutdownHandlers(): void {
	if (shutdownRegistered) return;
	shutdownRegistered = true;
	const shutdown = (signal: string) => {
		console.log(JSON.stringify({ event: 'runtime.shutdown_requested', signal }));
		stopProductionRuntime();
	};
	process.once('SIGTERM', () => shutdown('SIGTERM'));
	process.once('SIGINT', () => shutdown('SIGINT'));
	process.on('sveltekit:shutdown', () => shutdown('sveltekit:shutdown'));
}

export function stopProductionRuntime(): void {
	if (!runtimeState) return;
	runtimeState.worker.stop();
	runtimeState = null;
	void resetRuntimeRedisClientForTests().catch(() => {});
	void closeAppDatabase().catch(() => {});
}

export function getStartupState(): { started: boolean; startedAt: string | null; worker: ReturnType<DiscordWorker['getStats']> | null } {
	if (!runtimeState) return { started: false, startedAt: null, worker: null };
	return {
		started: true,
		startedAt: runtimeState.startedAt.toISOString(),
		worker: runtimeState.worker.getStats()
	};
}
