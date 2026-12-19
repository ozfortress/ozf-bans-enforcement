import type { Clock } from '../audit';
import type { AppDatabase } from '../database';

export type LegacyTableName =
	| 'sb_admins'
	| 'sb_admins_servers_groups'
	| 'sb_banlog'
	| 'sb_bans'
	| 'sb_comments'
	| 'sb_comms'
	| 'sb_demos'
	| 'sb_groups'
	| 'sb_log'
	| 'sb_login_tokens'
	| 'sb_mods'
	| 'sb_notes'
	| 'sb_overrides'
	| 'sb_protests'
	| 'sb_servers'
	| 'sb_servers_groups'
	| 'sb_settings'
	| 'sb_srvgroups'
	| 'sb_srvgroups_overrides'
	| 'sb_submissions';

export interface ImportAnomaly {
	table: string;
	legacyKey: string;
	rule: string;
	description: string;
}

export interface TableReconciliation {
	source: number;
	imported: number;
	archived: number;
	skipped: number;
	anomalies: number;
	balanced: boolean;
}

export interface LegacyImportReport {
	schemaVersion: 1;
	kind: 'legacy-import';
	mode: 'import' | 'dry-run';
	status: 'complete' | 'dry-run';
	startedAt: string;
	finishedAt: string;
	sourceTables: string[];
	sourceCounts: Record<string, number>;
	importedCounts: Record<string, number>;
	archivedCounts: Record<string, number>;
	skippedCounts: Record<string, number>;
	settings: {
		knownRowsImported: number;
		rowsArchived: number;
		secretsRedacted: number;
		unknownKeys: string[];
	};
	reasons: {
		labels: string[];
		reasonsCreated: number;
		presetsCreated: number;
	};
	anomalies: ImportAnomaly[];
	anomaliesByRule: Record<string, number>;
	idMaps: Record<string, Record<string, number>>;
	reconciliation: Record<string, TableReconciliation>;
	balanced: boolean;
}

export interface LegacyImportResult {
	ok: true;
	status: 'complete' | 'dry-run' | 'noop';
	runId?: number;
	report: LegacyImportReport | Record<string, unknown>;
}

export interface LegacyImportOptions {
	/** Sourcebans++ read-only connection string. Falls back to LEGACY_DATABASE_URL. */
	legacyDatabaseUrl?: string;
	/** Clean target database connection string. Falls back to DATABASE_URL. */
	targetDatabaseUrl?: string;
	dryRun?: boolean;
	force?: boolean;
	clock?: Clock;
	/** Optional directory holding legacy demo files (LEGACY_DEMO_DIR). */
	legacyDemoDir?: string;
	/** Destination directory for copied demo files (UPLOAD_DIR). */
	uploadDir?: string;
	/**
	 * Test/ops hook called after each import stage inside the target
	 * transaction. Throwing (or issuing failing SQL on `tx`) rolls the whole
	 * import back and records a failed migration run.
	 */
	onStage?: (stage: string, tx: AppDatabase) => void | Promise<void>;
	/** Safe logger; importer only emits stage/count metadata, never row values. */
	logger?: (message: string) => void;
}

export const LOCK_NAME = 'ozf_bans_legacy_import';
export const LOCK_TIMEOUT_SECONDS = 30;
export const MIGRATION_KIND = 'legacy-import';
