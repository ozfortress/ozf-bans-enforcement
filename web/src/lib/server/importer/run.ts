import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, resolve, sep } from 'node:path';
import { eq, isNotNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import type { Clock } from '../audit';
import type { AppDatabase } from '../database';
import {
	adminGroupMembers,
	adminGroups,
	admins,
	auditLog,
	banReasons,
	bans,
	comments,
	comms,
	demos,
	durationPresets,
	legacyArchive,
	legacySettingsArchive,
	migrationRuns,
	playerNotes,
	protests,
	settings,
	submissions
} from '../db/schema';
import { tryParseIpAddress, tryParseSteamId } from '../domain/identity';
import { parseLegacyDurationLabel } from '../reasons/legacy';
import {
	SETTING_ALIASES,
	getSettingDefinition,
	isCanonicalSettingKey,
	normalizeSettingValue,
	type SettingKey
} from '../settings/defaults';
import {
	asNumber,
	asString,
	decodeHtmlEntities,
	isSecretSettingKey,
	LEGACY_ARCHIVE_ONLY_SETTINGS,
	LEGACY_EXCLUDED_SETTINGS,
	legacyServerLabel,
	mapLegacyPermissions,
	mapLegacyRemoval,
	mapLegacyTiming,
	parseLegacyReasonSetting,
	redactErrorSummary,
	unixSecondsToDate
} from './mapping';
import {
	LOCK_NAME,
	LOCK_TIMEOUT_SECONDS,
	MIGRATION_KIND,
	type ImportAnomaly,
	type LegacyImportOptions,
	type LegacyImportReport,
	type LegacyImportResult,
	type LegacyTableName,
	type TableReconciliation
} from './types';

type SourceRow = Record<string, unknown>;

interface SourceData {
	tables: string[];
	counts: Record<string, number>;
	rows: Partial<Record<LegacyTableName, SourceRow[]>>;
}

interface ImportContext {
	anomalies: ImportAnomaly[];
	anomalyKeys: Set<string>;
	importedCounts: Record<string, number>;
	archivedCounts: Record<string, number>;
	skippedCounts: Record<string, number>;
	idMaps: Record<string, Record<string, number>>;
	settingsKnownRowsImported: number;
	settingsCustomReasonRows: number;
	settingsRowsArchived: number;
	settingsSecretsRedacted: number;
	settingsUnknownKeys: string[];
	reasonLabels: string[];
	reasonsCreated: number;
	presetsCreated: number;
	importedAt: Date;
}

const KNOWN_LEGACY_TABLE_SET = new Set<string>();

const KNOWN_LEGACY_TABLES: readonly LegacyTableName[] = [
	'sb_admins',
	'sb_admins_servers_groups',
	'sb_banlog',
	'sb_bans',
	'sb_comments',
	'sb_comms',
	'sb_demos',
	'sb_groups',
	'sb_log',
	'sb_login_tokens',
	'sb_mods',
	'sb_notes',
	'sb_overrides',
	'sb_protests',
	'sb_servers',
	'sb_servers_groups',
	'sb_settings',
	'sb_srvgroups',
	'sb_srvgroups_overrides',
	'sb_submissions'
];
for (const table of KNOWN_LEGACY_TABLES) KNOWN_LEGACY_TABLE_SET.add(table);

const ARCHIVE_SPECS: ReadonlyArray<{
	table: LegacyTableName;
	columns: readonly string[];
	sortKey: (row: SourceRow) => number[];
	pk: (row: SourceRow) => string;
}> = [
	{
		table: 'sb_admins_servers_groups',
		columns: ['admin_id', 'group_id', 'srv_group_id', 'server_id'],
		sortKey: (r) => [
			asNumber(r.admin_id),
			asNumber(r.group_id),
			asNumber(r.srv_group_id),
			asNumber(r.server_id)
		],
		pk: (r) =>
			[r.admin_id, r.group_id, r.srv_group_id, r.server_id].map((v) => asString(v)).join(':')
	},
	{
		table: 'sb_banlog',
		columns: ['sid', 'time', 'name', 'bid'],
		sortKey: (r) => [asNumber(r.sid), asNumber(r.time), asNumber(r.bid)],
		pk: (r) => [r.sid, r.time, r.bid].map((v) => asString(v)).join(':')
	},
	{
		table: 'sb_mods',
		columns: ['mid', 'name', 'modfolder', 'steam_universe', 'enabled'],
		sortKey: (r) => [asNumber(r.mid)],
		pk: (r) => asString(r.mid)
	},
	{
		table: 'sb_overrides',
		columns: ['id', 'type', 'name', 'flags'],
		sortKey: (r) => [asNumber(r.id)],
		pk: (r) => asString(r.id)
	},
	{
		table: 'sb_servers',
		columns: ['sid', 'ip', 'port', 'modid', 'enabled'],
		sortKey: (r) => [asNumber(r.sid)],
		pk: (r) => asString(r.sid)
	},
	{
		table: 'sb_servers_groups',
		columns: ['server_id', 'group_id'],
		sortKey: (r) => [asNumber(r.server_id), asNumber(r.group_id)],
		pk: (r) => [r.server_id, r.group_id].map((v) => asString(v)).join(':')
	},
	{
		table: 'sb_srvgroups',
		columns: ['id', 'flags', 'immunity', 'name', 'groups_immune'],
		sortKey: (r) => [asNumber(r.id)],
		pk: (r) => asString(r.id)
	},
	{
		table: 'sb_srvgroups_overrides',
		columns: ['id', 'group_id', 'type', 'name', 'access'],
		sortKey: (r) => [asNumber(r.id)],
		pk: (r) => asString(r.id)
	}
];

class DryRunRollback extends Error {
	constructor() {
		super('dry-run rollback');
	}
}

function compareNumericKeys(a: number[], b: number[]): number {
	const length = Math.max(a.length, b.length);
	for (let index = 0; index < length; index += 1) {
		const diff = (a[index] ?? 0) - (b[index] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

async function insertedId(result: PromiseLike<unknown>): Promise<number> {
	const value = await result;
	const header = Array.isArray(value) ? value[0] : value;
	return Number((header as { insertId?: number | bigint } | null)?.insertId ?? 0);
}

async function loadSourceData(connection: mysql.Connection): Promise<SourceData> {
	const [tableRows] = await connection.query<mysql.RowDataPacket[]>(
		`SELECT table_name AS name FROM information_schema.tables
		 WHERE table_schema = DATABASE() ORDER BY table_name`
	);
	const present = new Set(tableRows.map((row) => String(row.name)));
	const tables = Array.from(present).sort();
	const counts: Record<string, number> = {};
	const rows: Partial<Record<LegacyTableName, SourceRow[]>> = {};

	for (const table of KNOWN_LEGACY_TABLES) {
		if (!present.has(table)) {
			counts[table] = 0;
			continue;
		}
		// Table names come from the fixed allowlist above, never user input.
		const [countRows] = await connection.query<mysql.RowDataPacket[]>(
			`SELECT COUNT(*) AS n FROM \`${table}\``
		);
		counts[table] = Number(countRows[0]?.n ?? 0);
		if (table === 'sb_login_tokens') {
			// Token rows/secrets are never read. Only the count is reported.
			continue;
		}
		const [dataRows] = await connection.query<mysql.RowDataPacket[]>(`SELECT * FROM \`${table}\``);
		rows[table] = dataRows as unknown as SourceRow[];
	}
	return { tables, counts, rows };
}

function createContext(importedAt: Date): ImportContext {
	return {
		anomalies: [],
		anomalyKeys: new Set(),
		importedCounts: {},
		archivedCounts: {},
		skippedCounts: {},
		idMaps: {
			admins: {},
			admin_groups: {},
			bans: {},
			comms: {},
			comments: {},
			player_notes: {},
			submissions: {},
			protests: {},
			demos: {},
			audit_log: {}
		},
		settingsKnownRowsImported: 0,
		settingsCustomReasonRows: 0,
		settingsRowsArchived: 0,
		settingsSecretsRedacted: 0,
		settingsUnknownKeys: [],
		reasonLabels: [],
		reasonsCreated: 0,
		presetsCreated: 0,
		importedAt
	};
}

function addAnomaly(
	ctx: ImportContext,
	table: string,
	legacyKey: string | number,
	rule: string,
	description: string
): void {
	const key = `${table}|${legacyKey}|${rule}`;
	if (ctx.anomalyKeys.has(key)) return;
	ctx.anomalyKeys.add(key);
	ctx.anomalies.push({
		table,
		legacyKey: String(legacyKey),
		rule,
		description
	});
}

function increment(target: Record<string, number>, key: string, amount = 1): void {
	target[key] = (target[key] ?? 0) + amount;
}

function rowsOf(source: SourceData, table: LegacyTableName): SourceRow[] {
	return source.rows[table] ?? [];
}

function sortRows(
	rows: SourceRow[],
	key: (row: SourceRow) => number[]
): SourceRow[] {
	return [...rows].sort((a, b) => compareNumericKeys(key(a), key(b)));
}

function resolveAdminId(
	ctx: ImportContext,
	adminMap: Map<number, number>,
	aidValue: unknown,
	table: string,
	legacyKey: string | number,
	ruleOnMissing = 'orphan_reference'
): number | null {
	const aid = asNumber(aidValue, 0);
	if (aid <= 0) return null;
	const mapped = adminMap.get(aid);
	if (mapped === undefined) {
		addAnomaly(
			ctx,
			table,
			legacyKey,
			ruleOnMissing,
			'unresolved admin actor reference set to null'
		);
		return null;
	}
	return mapped;
}

function parseSteamField(
	raw: unknown,
	table: string,
	legacyKey: string | number,
	ctx: ImportContext,
	options: { requireValue: boolean }
): { steamId: string | null; steamIdLegacy: string | null } {
	const original = asString(raw);
	const trimmed = original.trim();
	if (original !== trimmed && original !== '') {
		addAnomaly(ctx, table, legacyKey, 'normalized_whitespace', 'trimmed leading/trailing whitespace');
	}
	if (trimmed === '') {
		if (options.requireValue) {
			addAnomaly(ctx, table, legacyKey, 'invalid_identity', 'blank SteamID stored without canonical value');
		}
		return { steamId: null, steamIdLegacy: null };
	}
	const parsed = tryParseSteamId(trimmed);
	if (!parsed) {
		addAnomaly(ctx, table, legacyKey, 'invalid_identity', 'unparseable SteamID kept for manual review');
		return { steamId: null, steamIdLegacy: trimmed.slice(0, 64) };
	}
	return { steamId: parsed.steam64, steamIdLegacy: trimmed.slice(0, 64) };
}

function parseIpField(
	raw: unknown,
	table: string,
	legacyKey: string | number,
	ctx: ImportContext,
	options: { requireValue: boolean; flagBlank?: boolean }
): { ip: string | null; legacy: string | null } {
	const original = asString(raw);
	const trimmed = original.trim();
	if (original !== trimmed && original !== '') {
		addAnomaly(ctx, table, legacyKey, 'normalized_whitespace', 'trimmed leading/trailing whitespace');
	}
	if (trimmed === '') {
		if (options.requireValue && options.flagBlank) {
			addAnomaly(ctx, table, legacyKey, 'invalid_ip', 'blank IP address stored without canonical value');
		}
		return { ip: null, legacy: null };
	}
	const parsed = tryParseIpAddress(trimmed);
	if (!parsed) {
		addAnomaly(ctx, table, legacyKey, 'invalid_ip', 'invalid IP address stored as legacy text only');
		return { ip: null, legacy: trimmed.slice(0, 64) };
	}
	return { ip: parsed.ip, legacy: trimmed.slice(0, 64) };
}

function checkSuspicious(
	ctx: ImportContext,
	table: string,
	legacyKey: string | number,
	seconds: number
): void {
	if (!Number.isFinite(seconds) || seconds < 946_684_800 || seconds > 4_102_444_800) {
		addAnomaly(ctx, table, legacyKey, 'suspicious_timestamp', 'timestamp outside 2000-2099 range');
	}
}

function decodeFields(
	ctx: ImportContext,
	table: string,
	legacyKey: string | number,
	values: Record<string, string>
): Record<string, string> {
	let anyChanged = false;
	const decoded: Record<string, string> = {};
	for (const [field, raw] of Object.entries(values)) {
		const result = decodeHtmlEntities(raw);
		decoded[field] = result.value;
		if (result.changed) anyChanged = true;
	}
	if (anyChanged) {
		addAnomaly(ctx, table, legacyKey, 'normalized_entities', 'decoded HTML entities once');
	}
	return decoded;
}

async function unknownBitsAnomaly(
	ctx: ImportContext,
	table: string,
	legacyKey: string | number,
	unknownBits: number[],
	unknownMask: number
): Promise<boolean> {
	if (unknownMask === 0) return false;
	addAnomaly(
		ctx,
		table,
		legacyKey,
		'unknown_permission_bits',
		`unmapped permission bits ignored: ${unknownBits.join(',')}`
	);
	return true;
}

async function archiveRow(
	tx: AppDatabase,
	ctx: ImportContext,
	sourceTable: string,
	legacyPk: string,
	rowJson: Record<string, unknown>
): Promise<void> {
	await tx.insert(legacyArchive).values({
		sourceTable,
		legacyPk: legacyPk.slice(0, 128),
		rowJson,
		archivedAt: ctx.importedAt
	});
	increment(ctx.archivedCounts, sourceTable);
}

async function importAdminsAndGroups(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	options: LegacyImportOptions
): Promise<{ adminMap: Map<number, number>; groupMap: Map<number, number> }> {
	const adminMap = new Map<number, number>();
	const groupMap = new Map<number, number>();
	const adminUsernamesSeen = new Set<string>();

	// Groups first so memberships can resolve.
	const groupRows = sortRows(rowsOf(source, 'sb_groups'), (r) => [asNumber(r.gid)]);
	const groupNames = new Set<string>();
	for (const row of groupRows) {
		const gid = asNumber(row.gid);
		const legacyKey = String(gid);
		if (gid === -1) {
			increment(ctx.skippedCounts, 'sb_groups');
			continue;
		}
		const type = asNumber(row.type, 0);
		if (type === 3) {
			await archiveRow(tx, ctx, 'sb_groups', legacyKey, {
				gid,
				type,
				name: asString(row.name),
				flags: asString(row.flags)
			});
			continue;
		}
		const name = asString(row.name).trim();
		if (groupNames.has(name)) {
			addAnomaly(ctx, 'sb_groups', legacyKey, 'duplicate_group_name', 'duplicate group name skipped');
			increment(ctx.skippedCounts, 'sb_groups');
			continue;
		}
		groupNames.add(name);
		const perms = mapLegacyPermissions(row.flags);
		if (perms.ownerBit) {
			addAnomaly(ctx, 'sb_groups', legacyKey, 'owner_derived', 'owner flag granted on group');
		}
		await unknownBitsAnomaly(ctx, 'sb_groups', legacyKey, perms.unknownBits, perms.unknownMask);
		const newId = await insertedId(
			tx.insert(adminGroups).values({
				legacyId: gid,
				name,
				capabilities: perms.capabilities,
				isOwner: perms.isOwner,
				position: gid,
				createdAt: ctx.importedAt,
				updatedAt: ctx.importedAt
			})
		);
		groupMap.set(gid, newId);
		ctx.idMaps.admin_groups[legacyKey] = newId;
		increment(ctx.importedCounts, 'admin_groups');
	}

	const adminRows = sortRows(rowsOf(source, 'sb_admins'), (r) => [asNumber(r.aid)]);
	const adminAuthSeen = new Map<string, number>();
	const adminEmailsSeen = new Set<string>();
	const adminGidByAid = new Map<number, number>();

	for (const row of adminRows) {
		const aid = asNumber(row.aid);
		const legacyKey = String(aid);
		const username = asString(row.user).trim();
		if (aid === 0 || username.toUpperCase() === 'CONSOLE') {
			addAnomaly(ctx, 'sb_admins', legacyKey, 'skipped_console', 'CONSOLE/aid 0 admin skipped');
			increment(ctx.skippedCounts, 'sb_admins');
			continue;
		}
		const auth = parseSteamField(row.authid, 'sb_admins', legacyKey, ctx, {
			requireValue: false
		});
		const identityKey = auth.steamId ?? asString(row.authid).trim().toLowerCase();
		if (identityKey !== '' && adminAuthSeen.has(identityKey)) {
			addAnomaly(
				ctx,
				'sb_admins',
				legacyKey,
				'duplicate_admin_identity',
				'admin authid duplicates an earlier admin; quarantined'
			);
			increment(ctx.skippedCounts, 'sb_admins');
			continue;
		}
		if (identityKey !== '') adminAuthSeen.set(identityKey, aid);

		const rawEmail = asString(row.email).trim();
		const email =
			rawEmail === '' ? `legacy-admin-${aid}@imported.invalid` : rawEmail;
		const emailKey = email.toLowerCase();
		if (rawEmail !== '' && adminEmailsSeen.has(emailKey)) {
			addAnomaly(
				ctx,
				'sb_admins',
				legacyKey,
				'duplicate_admin_identity',
				'admin email duplicates an earlier admin; quarantined'
			);
			increment(ctx.skippedCounts, 'sb_admins');
			continue;
		}
		if (adminUsernamesSeen.has(username)) {
			addAnomaly(
				ctx,
				'sb_admins',
				legacyKey,
				'duplicate_admin_identity',
				'admin username duplicates an earlier admin; quarantined'
			);
			increment(ctx.skippedCounts, 'sb_admins');
			continue;
		}
		adminUsernamesSeen.add(username);
		adminEmailsSeen.add(emailKey);

		const gid = asNumber(row.gid, -2);
		const perms = mapLegacyPermissions(row.extraflags, gid);
		if (perms.ownerBit || perms.ownerFromGid) {
			const source =
				perms.ownerBit && perms.ownerFromGid
					? 'gid=-1 and owner bit'
					: perms.ownerFromGid
						? 'gid=-1'
						: 'owner bit';
			addAnomaly(ctx, 'sb_admins', legacyKey, 'owner_derived', `owner granted from ${source}`);
		}
		await unknownBitsAnomaly(ctx, 'sb_admins', legacyKey, perms.unknownBits, perms.unknownMask);

		const immunity = Math.max(0, asNumber(row.immunity, 0));
		const newId = await insertedId(
			tx.insert(admins).values({
				legacyId: aid,
				username,
				steamId: auth.steamId,
				steamIdLegacy: auth.steamId ? auth.steamIdLegacy : null,
				email,
				passwordHash: asString(row.password),
				capabilities: perms.capabilities,
				isOwner: perms.isOwner,
				immunity,
				isActive: true,
				failedLoginAttempts: 0,
				lockedUntil: null,
				lastLoginAt: null,
				passwordChangedAt: null,
				removedAt: null,
				createdAt: ctx.importedAt,
				updatedAt: ctx.importedAt
			})
		);
		adminMap.set(aid, newId);
		adminGidByAid.set(aid, gid);
		ctx.idMaps.admins[legacyKey] = newId;
		increment(ctx.importedCounts, 'admins');
	}

	for (const [aid, gid] of [...adminGidByAid.entries()].sort((a, b) => a[0] - b[0])) {
		if (gid < 0) continue;
		const adminId = adminMap.get(aid);
		const groupId = groupMap.get(gid);
		if (adminId === undefined) continue;
		if (groupId === undefined) {
			addAnomaly(
				ctx,
				'sb_admins',
				String(aid),
				'orphan_reference',
				'admin group reference not found; membership skipped'
			);
			continue;
		}
		await tx
			.insert(adminGroupMembers)
			.values({ adminId, groupId, createdAt: ctx.importedAt })
			.onDuplicateKeyUpdate({ set: { createdAt: ctx.importedAt } });
		increment(ctx.importedCounts, 'admin_group_members');
	}

	await options.onStage?.('admins', tx);
	return { adminMap, groupMap };
}

async function importLegacyReasonsInTransaction(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext
): Promise<Map<string, number>> {
	const settingRows = sortRows(rowsOf(source, 'sb_settings'), (r) => [asNumber(r.id)]);
	const customReasonsRow = settingRows.find(
		(row) => asString(row.setting).trim() === 'bans.customreasons'
	);

	if (customReasonsRow) {
		const parsed = parseLegacyReasonSetting(asString(customReasonsRow.value));
		if (!parsed) {
			ctx.settingsCustomReasonRows += 1;
			ctx.reasonLabels = [];
		} else {
			ctx.settingsCustomReasonRows += 1;
			if (asString(customReasonsRow.value).trim().startsWith('a:') && parsed.format === 'lines') {
				addAnomaly(
					ctx,
					'sb_settings',
					asNumber(customReasonsRow.id),
					'invalid_legacy_reasons',
					'legacy custom reasons serialization could not be parsed as PHP serialized data'
				);
			}
			const seen = new Set<string>();
			const labels: string[] = [];
			for (const raw of parsed.labels) {
				const label = raw.trim();
				if (label === '' || label.length > 128) continue;
				const key = label.toLowerCase();
				if (seen.has(key)) continue;
				seen.add(key);
				labels.push(label);
			}
			ctx.reasonLabels = labels;

			const existingReasons = await tx
				.select()
				.from(banReasons)
				.orderBy(banReasons.position, banReasons.id);
			const existingPresets = await tx
				.select()
				.from(durationPresets)
				.orderBy(durationPresets.position, durationPresets.id);
			const reasonByKey = new Map(
				existingReasons.map((row) => [row.label.toLowerCase(), row] as const)
			);
			const presetByKey = new Map(
				existingPresets.map((row) => [row.name.toLowerCase(), row] as const)
			);
			let reasonPosition = Math.max(0, ...existingReasons.map((row) => row.position));
			let presetPosition = Math.max(0, ...existingPresets.map((row) => row.position));

			for (const label of labels) {
				const key = label.toLowerCase();
				if (!reasonByKey.has(key)) {
					reasonPosition += 1;
					const newId = await insertedId(
						tx.insert(banReasons).values({
							label,
							description: null,
							isActive: true,
							position: reasonPosition,
							createdAt: ctx.importedAt,
							updatedAt: ctx.importedAt
						})
					);
					reasonByKey.set(key, {
						id: newId,
						label,
						description: null,
						isActive: true,
						position: reasonPosition,
						createdAt: ctx.importedAt,
						updatedAt: ctx.importedAt
					});
					ctx.reasonsCreated += 1;
					increment(ctx.importedCounts, 'ban_reasons');
				}
				const preset = parseLegacyDurationLabel(label);
				if (preset && !presetByKey.has(preset.name.toLowerCase())) {
					presetPosition += 1;
					const newPresetId = await insertedId(
						tx.insert(durationPresets).values({
							name: preset.name,
							label: preset.label,
							lengthSeconds: preset.lengthSeconds,
							isActive: true,
							position: presetPosition,
							createdAt: ctx.importedAt,
							updatedAt: ctx.importedAt
						})
					);
					presetByKey.set(preset.name.toLowerCase(), {
						id: newPresetId,
						name: preset.name,
						label: preset.label,
						lengthSeconds: preset.lengthSeconds,
						isActive: true,
						position: presetPosition,
						createdAt: ctx.importedAt,
						updatedAt: ctx.importedAt
					});
					ctx.presetsCreated += 1;
					increment(ctx.importedCounts, 'duration_presets');
				}
			}
		}
	}

	const allReasons = await tx.select().from(banReasons).orderBy(banReasons.id);
	const reasonByLabel = new Map<string, number>();
	for (const row of allReasons) reasonByLabel.set(row.label, row.id);
	return reasonByLabel;
}

interface MappedBanRecord {
	bid: number;
	steamId: string | null;
	playerIp: string | null;
	removedAt: Date | null;
	isPermanent: boolean;
	endsAt: Date | null;
}

async function importBans(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	adminMap: Map<number, number>,
	reasonByLabel: Map<string, number>
): Promise<Map<number, MappedBanRecord>> {
	const banMap = new Map<number, MappedBanRecord>();
	const rows = sortRows(rowsOf(source, 'sb_bans'), (r) => [asNumber(r.bid)]);
	const activeGroups = new Map<string, number[]>();

	for (const row of rows) {
		const bid = asNumber(row.bid);
		const legacyKey = String(bid);
		const legacyType = asNumber(row.type, 0);
		let targetType: 'steam' | 'ip';
		if (legacyType === 0) targetType = 'steam';
		else if (legacyType === 1) targetType = 'ip';
		else {
			addAnomaly(ctx, 'sb_bans', legacyKey, 'unknown_ban_type', 'unknown ban type mapped by identity');
			targetType = tryParseSteamId(asString(row.authid).trim()) ? 'steam' : 'ip';
		}

		let steamId: string | null = null;
		let steamIdLegacy: string | null = null;
		let playerIp: string | null = null;
		let playerIpLegacy: string | null = null;

		if (targetType === 'steam') {
			const parsed = parseSteamField(row.authid, 'sb_bans', legacyKey, ctx, {
				requireValue: true
			});
			steamId = parsed.steamId;
			steamIdLegacy = parsed.steamIdLegacy;
		} else {
			const parsed = parseIpField(row.ip, 'sb_bans', legacyKey, ctx, {
				requireValue: true,
				flagBlank: true
			});
			playerIp = parsed.ip;
			playerIpLegacy = parsed.legacy;
		}

		const adminIpRaw = asString(row.adminIp).trim();
		let adminIp: string | null = null;
		if (adminIpRaw !== '') {
			const parsed = tryParseIpAddress(adminIpRaw);
			if (parsed) adminIp = parsed.ip;
			else addAnomaly(ctx, 'sb_bans', legacyKey, 'invalid_ip', 'invalid admin IP omitted');
		}

		const decoded = decodeFields(ctx, 'sb_bans', legacyKey, {
			name: asString(row.name),
			reason: asString(row.reason)
		});

		const timing = mapLegacyTiming({
			created: asNumber(row.created, 0),
			ends: asNumber(row.ends, 0),
			length: asNumber(row.length, 0)
		});
		for (const rule of timing.rules) {
			const description =
				rule === 'permanent_sentinel'
					? 'legacy permanent sentinel mapped to is_permanent'
					: rule === 'length_ends_mismatch'
						? 'legacy length/ends mismatch reconciled'
						: 'legacy timing mapped';
			addAnomaly(ctx, 'sb_bans', legacyKey, rule, description);
		}
		checkSuspicious(ctx, 'sb_bans', legacyKey, asNumber(row.created, 0));
		if (asNumber(row.ends, 0) > 0) checkSuspicious(ctx, 'sb_bans', legacyKey, asNumber(row.ends, 0));

		const removal = mapLegacyRemoval({
			removeType: row.RemoveType,
			removedOn: row.RemovedOn,
			removedBy: row.RemovedBy,
			ureason: row.ureason,
			createdAt: timing.createdAt
		});
		for (const rule of removal.rules) {
			const description =
				rule === 'removal_metadata_mismatch'
					? 'removal metadata reconciled with remove type'
					: rule === 'unknown_remove_type'
						? 'unknown removal type imported as not removed'
						: rule === 'normalized_entities'
							? 'decoded HTML entities once'
							: 'legacy removal mapped';
			addAnomaly(ctx, 'sb_bans', legacyKey, rule, description);
		}
		if (asNumber(row.RemovedOn, 0) > 0) {
			checkSuspicious(ctx, 'sb_bans', legacyKey, asNumber(row.RemovedOn, 0));
		}

		const removedBy = resolveAdminId(
			ctx,
			adminMap,
			removal.removedByLegacyAid ?? 0,
			'sb_bans',
			legacyKey
		);
		const adminId = resolveAdminId(ctx, adminMap, row.aid, 'sb_bans', legacyKey);
		const reasonId = reasonByLabel.get(decoded.reason) ?? null;
		const sourceLabel = legacyServerLabel(row.sid);
		const countryRaw = asString(row.country).trim();

		const newId = await insertedId(
			tx.insert(bans).values({
				legacyId: bid,
				targetType,
				steamId,
				steamIdLegacy,
				playerIp,
				playerIpLegacy,
				playerName: decoded.name,
				reasonId,
				reason: decoded.reason,
				lengthSeconds: timing.lengthSeconds,
				isPermanent: timing.isPermanent,
				endsAt: timing.endsAt,
				adminId,
				adminIp,
				source: sourceLabel,
				country: countryRaw === '' ? null : countryRaw.slice(0, 8),
				removedAt: removal.removedAt,
				removalKind: removal.removalKind,
				removedBy,
				removalReason: removal.removalReason,
				createdAt: timing.createdAt,
				updatedAt: ctx.importedAt
			})
		);
		ctx.idMaps.bans[legacyKey] = newId;
		increment(ctx.importedCounts, 'bans');
		banMap.set(bid, {
			bid,
			steamId,
			playerIp,
			removedAt: removal.removedAt,
			isPermanent: timing.isPermanent,
			endsAt: timing.endsAt
		});

		if (removal.removedAt === null && (timing.isPermanent || (timing.endsAt && timing.endsAt > ctx.importedAt))) {
			const identity = steamId ?? playerIp;
			if (identity) {
				const list = activeGroups.get(identity) ?? [];
				list.push(bid);
				activeGroups.set(identity, list);
			}
		}
	}

	for (const bids of activeGroups.values()) {
		if (bids.length > 1) {
			for (const bid of bids) {
				addAnomaly(
					ctx,
					'sb_bans',
					bid,
					'duplicate_active_ban',
					`identity has ${bids.length} active bans; precedence resolves enforcement`
				);
			}
		}
	}

	return banMap;
}

async function importComms(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	adminMap: Map<number, number>,
	reasonByLabel: Map<string, number>
): Promise<void> {
	const rows = sortRows(rowsOf(source, 'sb_comms'), (r) => [asNumber(r.bid)]);
	const activeGroups = new Map<string, number[]>();

	for (const row of rows) {
		const bid = asNumber(row.bid);
		const legacyKey = String(bid);
		const legacyType = asNumber(row.type, 0);
		let commType: string;
		if (legacyType === 1) commType = 'mute';
		else if (legacyType === 2) commType = 'gag';
		else if (legacyType === 3) commType = 'silence';
		else {
			commType = 'unknown';
			addAnomaly(ctx, 'sb_comms', legacyKey, 'unknown_comms_type', 'unknown comms type imported as unknown');
		}

		const parsedSteam = parseSteamField(row.authid, 'sb_comms', legacyKey, ctx, {
			requireValue: true
		});
		const adminIpRaw = asString(row.adminIp).trim();
		let adminIp: string | null = null;
		if (adminIpRaw !== '') {
			const parsed = tryParseIpAddress(adminIpRaw);
			if (parsed) adminIp = parsed.ip;
			else addAnomaly(ctx, 'sb_comms', legacyKey, 'invalid_ip', 'invalid admin IP omitted');
		}

		const decoded = decodeFields(ctx, 'sb_comms', legacyKey, {
			name: asString(row.name),
			reason: asString(row.reason)
		});
		const timing = mapLegacyTiming({
			created: asNumber(row.created, 0),
			ends: asNumber(row.ends, 0),
			length: asNumber(row.length, 0)
		});
		for (const rule of timing.rules) {
			const description =
				rule === 'permanent_sentinel'
					? 'legacy permanent sentinel mapped to is_permanent'
					: rule === 'length_ends_mismatch'
						? 'legacy length/ends mismatch reconciled'
						: 'legacy timing mapped';
			addAnomaly(ctx, 'sb_comms', legacyKey, rule, description);
		}
		checkSuspicious(ctx, 'sb_comms', legacyKey, asNumber(row.created, 0));
		if (asNumber(row.ends, 0) > 0) checkSuspicious(ctx, 'sb_comms', legacyKey, asNumber(row.ends, 0));

		const removal = mapLegacyRemoval({
			removeType: row.RemoveType,
			removedOn: row.RemovedOn,
			removedBy: row.RemovedBy,
			ureason: row.ureason,
			createdAt: timing.createdAt
		});
		for (const rule of removal.rules) {
			const description =
				rule === 'removal_metadata_mismatch'
					? 'removal metadata reconciled with remove type'
					: rule === 'unknown_remove_type'
						? 'unknown removal type imported as not removed'
						: rule === 'normalized_entities'
							? 'decoded HTML entities once'
							: 'legacy removal mapped';
			addAnomaly(ctx, 'sb_comms', legacyKey, rule, description);
		}
		if (asNumber(row.RemovedOn, 0) > 0) {
			checkSuspicious(ctx, 'sb_comms', legacyKey, asNumber(row.RemovedOn, 0));
		}

		const removedBy = resolveAdminId(
			ctx,
			adminMap,
			removal.removedByLegacyAid ?? 0,
			'sb_comms',
			legacyKey
		);
		const adminId = resolveAdminId(ctx, adminMap, row.aid, 'sb_comms', legacyKey);
		const reasonId = reasonByLabel.get(decoded.reason) ?? null;

		const newId = await insertedId(
			tx.insert(comms).values({
				legacyId: bid,
				steamId: parsedSteam.steamId,
				steamIdLegacy: parsedSteam.steamIdLegacy,
				playerName: decoded.name,
				commType,
				reasonId,
				reason: decoded.reason,
				lengthSeconds: timing.lengthSeconds,
				isPermanent: timing.isPermanent,
				endsAt: timing.endsAt,
				adminId,
				adminIp,
				source: legacyServerLabel(row.sid),
				removedAt: removal.removedAt,
				removalKind: removal.removalKind,
				removedBy,
				removalReason: removal.removalReason,
				createdAt: timing.createdAt,
				updatedAt: ctx.importedAt
			})
		);
		ctx.idMaps.comms[legacyKey] = newId;
		increment(ctx.importedCounts, 'comms');

		if (
			parsedSteam.steamId &&
			removal.removedAt === null &&
			(timing.isPermanent || (timing.endsAt && timing.endsAt > ctx.importedAt))
		) {
			const list = activeGroups.get(parsedSteam.steamId) ?? [];
			list.push(bid);
			activeGroups.set(parsedSteam.steamId, list);
		}
	}

	for (const bids of activeGroups.values()) {
		if (bids.length > 1) {
			for (const bid of bids) {
				addAnomaly(
					ctx,
					'sb_comms',
					bid,
					'duplicate_active_ban',
					`identity has ${bids.length} active comms; precedence resolves enforcement`
				);
			}
		}
	}
}

async function importSubmissions(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	adminMap: Map<number, number>
): Promise<Map<number, number>> {
	const submissionMap = new Map<number, number>();
	const rows = sortRows(rowsOf(source, 'sb_submissions'), (r) => [asNumber(r.subid)]);
	for (const row of rows) {
		const subid = asNumber(row.subid);
		const legacyKey = String(subid);
		const parsedSteam = parseSteamField(row.SteamId, 'sb_submissions', legacyKey, ctx, {
			requireValue: true
		});
		const playerIpParsed = parseIpField(row.ip, 'sb_submissions', legacyKey, ctx, {
			requireValue: false
		});
		const submitterIpParsed = parseIpField(row.sip, 'sb_submissions', legacyKey, ctx, {
			requireValue: false
		});
		const decoded = decodeFields(ctx, 'sb_submissions', legacyKey, {
			name: asString(row.name),
			reason: asString(row.reason),
			subname: asString(row.subname)
		});
		const submitted = asNumber(row.submitted, 0);
		checkSuspicious(ctx, 'sb_submissions', legacyKey, submitted);
		const archived = asNumber(row.archiv, 0) !== 0;
		const archivedBy = archived
			? resolveAdminId(ctx, adminMap, row.archivedby, 'sb_submissions', legacyKey)
			: null;
		const createdAt = unixSecondsToDate(submitted);
		const sourceLabel =
			row.server === null || row.server === undefined ? null : legacyServerLabel(row.server);

		const newId = await insertedId(
			tx.insert(submissions).values({
				legacyId: subid,
				steamId: parsedSteam.steamId,
				playerIp: playerIpParsed.ip,
				playerName: decoded.name,
				submitterName: decoded.subname === '' ? null : decoded.subname,
				submitterEmail: asString(row.email).trim(),
				submitterIp: submitterIpParsed.ip,
				reason: decoded.reason,
				source: sourceLabel,
				status: archived ? 'archived' : 'open',
				archivedAt: archived ? createdAt : null,
				archivedBy,
				createdAt,
				updatedAt: ctx.importedAt
			})
		);
		submissionMap.set(subid, newId);
		ctx.idMaps.submissions[legacyKey] = newId;
		increment(ctx.importedCounts, 'submissions');
	}
	return submissionMap;
}

async function importProtests(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	adminMap: Map<number, number>,
	banMap: Map<number, MappedBanRecord>
): Promise<Map<number, number>> {
	const protestMap = new Map<number, number>();
	const rows = sortRows(rowsOf(source, 'sb_protests'), (r) => [asNumber(r.pid)]);
	for (const row of rows) {
		const pid = asNumber(row.pid);
		const legacyKey = String(pid);
		const bid = asNumber(row.bid, 0);
		const linkedBan = banMap.get(bid);
		let banId: number | null = null;
		if (linkedBan === undefined) {
			addAnomaly(ctx, 'sb_protests', legacyKey, 'orphan_reference', 'target ban not found; reference set to null');
		} else {
			banId = ctx.idMaps.bans[String(bid)] ?? null;
		}
		const parsedIp = parseIpField(row.pip, 'sb_protests', legacyKey, ctx, {
			requireValue: false
		});
		const decoded = decodeFields(ctx, 'sb_protests', legacyKey, {
			reason: asString(row.reason)
		});
		const submitted = asNumber(row.datesubmitted, 0);
		checkSuspicious(ctx, 'sb_protests', legacyKey, submitted);
		const archived = asNumber(row.archiv, 0) !== 0;
		const archivedBy = archived
			? resolveAdminId(ctx, adminMap, row.archivedby, 'sb_protests', legacyKey)
			: null;
		const createdAt = unixSecondsToDate(submitted);

		const newId = await insertedId(
			tx.insert(protests).values({
				legacyId: pid,
				banId,
				steamId: linkedBan?.steamId ?? null,
				submitterEmail: asString(row.email).trim(),
				submitterIp: parsedIp.ip,
				reason: decoded.reason,
				status: archived ? 'archived' : 'open',
				archivedAt: archived ? createdAt : null,
				archivedBy,
				createdAt,
				updatedAt: ctx.importedAt
			})
		);
		protestMap.set(pid, newId);
		ctx.idMaps.protests[legacyKey] = newId;
		increment(ctx.importedCounts, 'protests');
	}
	return protestMap;
}

async function importNotes(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	adminMap: Map<number, number>
): Promise<void> {
	const rows = sortRows(rowsOf(source, 'sb_notes'), (r) => [asNumber(r.nid)]);
	for (const row of rows) {
		const nid = asNumber(row.nid);
		const legacyKey = String(nid);
		const rawSteam = asString(row.steam_id);
		const trimmed = rawSteam.trim();
		if (rawSteam !== trimmed && rawSteam !== '') {
			addAnomaly(ctx, 'sb_notes', legacyKey, 'normalized_whitespace', 'trimmed leading/trailing whitespace');
		}
		let steamId: string;
		const parsed = trimmed === '' ? null : tryParseSteamId(trimmed);
		if (parsed) {
			steamId = parsed.steam64;
		} else {
			addAnomaly(ctx, 'sb_notes', legacyKey, 'invalid_identity', 'unparseable SteamID kept as legacy text');
			steamId = trimmed.slice(0, 64);
		}
		const authorAdminId = resolveAdminId(ctx, adminMap, row.aid, 'sb_notes', legacyKey);
		const created = asNumber(row.created, 0);
		checkSuspicious(ctx, 'sb_notes', legacyKey, created);
		const newId = await insertedId(
			tx.insert(playerNotes).values({
				legacyId: nid,
				steamId,
				authorAdminId,
				body: asString(row.body),
				removedAt: null,
				removedBy: null,
				removalReason: null,
				createdAt: unixSecondsToDate(created),
				updatedAt: ctx.importedAt
			})
		);
		ctx.idMaps.player_notes[legacyKey] = newId;
		increment(ctx.importedCounts, 'player_notes');
	}
}

async function copyLegacyDemo(
	filename: string,
	options: LegacyImportOptions
): Promise<{
	storedFilename: string;
	originalFilename: string;
	sizeBytes: number | null;
	sha256: string | null;
} | null> {
	if (!options.legacyDemoDir || !options.uploadDir) return null;
	const base = basename(filename);
	if (base === '' || base === '.' || base === '..') return null;
	const legacyRoot = resolve(options.legacyDemoDir);
	const legacyPath = resolve(legacyRoot, base);
	if (!legacyPath.startsWith(legacyRoot + sep)) return null;
	if (!existsSync(legacyPath) || !statSync(legacyPath).isFile()) return null;
	const destRoot = resolve(options.uploadDir);
	mkdirSync(destRoot, { recursive: true });
	const rawExt = extname(base).toLowerCase();
	const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '';
	const key = `${randomBytes(16).toString('hex')}${ext}`;
	const destPath = resolve(destRoot, key);
	if (!destPath.startsWith(destRoot + sep)) return null;
	const bytes = readFileSync(legacyPath);
	writeFileSync(destPath, bytes);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	return { storedFilename: key, originalFilename: base, sizeBytes: bytes.length, sha256 };
}

async function importDemos(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	banMap: Map<number, MappedBanRecord>,
	submissionMap: Map<number, number>,
	options: LegacyImportOptions
): Promise<void> {
	const rows = sortRows(rowsOf(source, 'sb_demos'), (r) => [
		asNumber(r.demid),
		asString(r.demtype).charCodeAt(0) || 0
	]);
	for (const row of rows) {
		const demid = asNumber(row.demid);
		const demtype = asString(row.demtype).trim().toUpperCase();
		const legacyKey = `${demtype}:${demid}`;
		let banId: number | null = null;
		let submissionId: number | null = null;
		if (demtype === 'B') {
			if (banMap.has(demid)) banId = ctx.idMaps.bans[String(demid)] ?? null;
			else addAnomaly(ctx, 'sb_demos', legacyKey, 'orphan_reference', 'demo ban parent not found');
		} else if (demtype === 'S') {
			if (submissionMap.has(demid)) submissionId = submissionMap.get(demid) ?? null;
			else addAnomaly(ctx, 'sb_demos', legacyKey, 'orphan_reference', 'demo submission parent not found');
		} else {
			addAnomaly(ctx, 'sb_demos', legacyKey, 'orphan_reference', 'unknown demo type; parent reference set to null');
		}

		const filename = asString(row.filename).trim();
		const original = asString(row.origname).trim() || filename || `legacy-demo-${legacyKey}`;
		const copied = await copyLegacyDemo(filename, options);
		if (!copied) {
			addAnomaly(ctx, 'sb_demos', legacyKey, 'missing_demo_file', 'legacy demo file unavailable; metadata only');
		}
		const newId = await insertedId(
			tx.insert(demos).values({
				legacyKey,
				banId,
				submissionId,
				demoType: demtype === '' ? null : demtype,
				storedFilename: copied?.storedFilename ?? '',
				originalFilename: (copied?.originalFilename ?? original).slice(0, 255),
				contentType: null,
				sizeBytes: copied?.sizeBytes ?? null,
				sha256: copied?.sha256 ?? null,
				uploadedBy: null,
				removedAt: null,
				removedBy: null,
				removalReason: null,
				createdAt: ctx.importedAt,
				updatedAt: ctx.importedAt
			})
		);
		ctx.idMaps.demos[legacyKey] = newId;
		increment(ctx.importedCounts, 'demos');
	}
}

async function importComments(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	adminMap: Map<number, number>
): Promise<void> {
	const rows = sortRows(rowsOf(source, 'sb_comments'), (r) => [asNumber(r.cid)]);
	const parentTypes: Record<string, 'ban' | 'comm' | 'submission' | 'protest'> = {
		B: 'ban',
		C: 'comm',
		S: 'submission',
		P: 'protest'
	};
	for (const row of rows) {
		const cid = asNumber(row.cid);
		const legacyKey = String(cid);
		const rawType = asString(row.type).trim().toUpperCase();
		const parentType = parentTypes[rawType];
		const legacyParentId = asNumber(row.bid, 0);
		if (!parentType) {
			addAnomaly(ctx, 'sb_comments', legacyKey, 'orphan_reference', 'unknown comment parent type; row skipped');
			increment(ctx.skippedCounts, 'sb_comments');
			continue;
		}
		const mapKey =
			parentType === 'ban'
				? 'bans'
				: parentType === 'comm'
					? 'comms'
					: parentType === 'submission'
						? 'submissions'
						: 'protests';
		const parentId = ctx.idMaps[mapKey][String(legacyParentId)];
		if (parentId === undefined) {
			addAnomaly(ctx, 'sb_comments', legacyKey, 'orphan_reference', 'comment parent not found; row skipped');
			increment(ctx.skippedCounts, 'sb_comments');
			continue;
		}
		const decoded = decodeFields(ctx, 'sb_comments', legacyKey, {
			body: asString(row.commenttxt)
		});
		const added = asNumber(row.added, 0);
		checkSuspicious(ctx, 'sb_comments', legacyKey, added);
		const edittime = asNumber(row.edittime, 0);
		if (edittime > 0) checkSuspicious(ctx, 'sb_comments', legacyKey, edittime);
		const authorAdminId = resolveAdminId(ctx, adminMap, row.aid, 'sb_comments', legacyKey);
		const editedBy =
			row.editaid === null || row.editaid === undefined
				? null
				: resolveAdminId(ctx, adminMap, row.editaid, 'sb_comments', legacyKey);
		const editedAt = edittime > 0 ? unixSecondsToDate(edittime) : null;

		const newId = await insertedId(
			tx.insert(comments).values({
				legacyId: cid,
				parentType,
				parentId,
				authorAdminId,
				authorName: null,
				body: decoded.body,
				editedBy,
				editedAt,
				removedAt: null,
				removedBy: null,
				createdAt: unixSecondsToDate(added),
				updatedAt: ctx.importedAt
			})
		);
		ctx.idMaps.comments[legacyKey] = newId;
		increment(ctx.importedCounts, 'comments');
	}
}

async function archiveSetting(
	tx: AppDatabase,
	ctx: ImportContext,
	rowId: number,
	key: string,
	value: string | null,
	isRedacted: boolean,
	reason: string
): Promise<void> {
	await tx.insert(legacySettingsArchive).values({
		legacyId: rowId,
		settingKey: key.slice(0, 128),
		value: isRedacted ? null : value,
		isRedacted,
		archiveReason: reason.slice(0, 32),
		archivedAt: ctx.importedAt
	});
	ctx.settingsRowsArchived += 1;
}

async function importSettings(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext
): Promise<void> {
	const rows = sortRows(rowsOf(source, 'sb_settings'), (r) => [asNumber(r.id)]);
	for (const row of rows) {
		const rowId = asNumber(row.id);
		const key = asString(row.setting).trim();
		const rawValue = asString(row.value);
		if (key === 'bans.customreasons') {
			// Parsed into ban_reasons/duration_presets by importLegacyReasonsInTransaction.
			continue;
		}

		const aliasCanonical = SETTING_ALIASES[key];
		const canonical: SettingKey | null = aliasCanonical
			? aliasCanonical
			: isCanonicalSettingKey(key)
				? key
				: null;

		if (canonical) {
			const definition = getSettingDefinition(canonical);
			if (definition.secret === true || isSecretSettingKey(key)) {
				await archiveSetting(tx, ctx, rowId, key, null, true, 'secret');
				ctx.settingsSecretsRedacted += 1;
				addAnomaly(ctx, 'sb_settings', rowId, 'secret_redacted', 'secret setting archived redacted; re-entry required');
				continue;
			}
			let valueToStore = rawValue;
			if (canonical === 'config.defaultpage' && rawValue.trim() === '2') {
				valueToStore = '0';
				addAnomaly(ctx, 'sb_settings', rowId, 'defaultpage_remapped', 'legacy servers landing page remapped to home');
			}
			let normalized: string;
			try {
				normalized = normalizeSettingValue(definition, valueToStore);
			} catch {
				addAnomaly(ctx, 'sb_settings', rowId, 'invalid_setting', 'known setting value failed validation; archived');
				await archiveSetting(tx, ctx, rowId, key, rawValue, false, 'invalid');
				continue;
			}

			const targetKeys = new Set<string>([canonical]);
			for (const [alias, targetCanonical] of Object.entries(SETTING_ALIASES)) {
				if (targetCanonical === canonical) targetKeys.add(alias);
			}
			for (const targetKey of targetKeys) {
				await tx
					.insert(settings)
					.values({
						key: targetKey,
						value: normalized,
						isSecret: false,
						updatedBy: null,
						createdAt: ctx.importedAt,
						updatedAt: ctx.importedAt
					})
					.onDuplicateKeyUpdate({
						set: {
							value: normalized,
							isSecret: false,
							updatedAt: ctx.importedAt
						}
					});
			}
			ctx.settingsKnownRowsImported += 1;
			increment(ctx.importedCounts, 'settings');
			continue;
		}

		if (isSecretSettingKey(key)) {
			await archiveSetting(tx, ctx, rowId, key, null, true, 'secret');
			ctx.settingsSecretsRedacted += 1;
			addAnomaly(ctx, 'sb_settings', rowId, 'secret_redacted', 'secret setting archived redacted; re-entry required');
			continue;
		}

		let reason = 'unknown';
		if (LEGACY_ARCHIVE_ONLY_SETTINGS.has(key)) reason = 'archive_only';
		else if (LEGACY_EXCLUDED_SETTINGS.has(key)) reason = 'excluded';
		if (reason === 'unknown') ctx.settingsUnknownKeys.push(key);
		await archiveSetting(tx, ctx, rowId, key, rawValue, false, reason);
	}
}

async function importAuditLog(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext,
	adminMap: Map<number, number>,
	adminNames: Map<number, string>
): Promise<void> {
	const rows = sortRows(rowsOf(source, 'sb_log'), (r) => [asNumber(r.lid)]);
	const severityMap: Record<string, string> = { m: 'info', w: 'warning', e: 'error' };
	for (const row of rows) {
		const lid = asNumber(row.lid);
		const legacyKey = String(lid);
		const legacyType = asString(row.type).trim().toLowerCase();
		const severity = severityMap[legacyType] ?? 'info';
		if (!severityMap[legacyType]) {
			addAnomaly(ctx, 'sb_log', legacyKey, 'unknown_log_type', 'unknown log type mapped to info severity');
		}
		const title = asString(row.title);
		const message = asString(row.message);
		const combined = title !== '' && message !== '' ? `${title}: ${message}` : title || message;
		const aid = asNumber(row.aid, 0);
		const actorAdminId = resolveAdminId(ctx, adminMap, aid, 'sb_log', legacyKey);
		const actorName = actorAdminId === null ? null : (adminNames.get(aid) ?? null);
		const created = asNumber(row.created, 0);
		checkSuspicious(ctx, 'sb_log', legacyKey, created);

		const newId = await insertedId(
			tx.insert(auditLog).values({
				legacyId: lid,
				actorAdminId,
				actorName,
				severity,
				action: 'legacy.log',
				entityType: 'system',
				entityId: null,
				message: combined,
				metadata: { legacyType, title },
				createdAt: unixSecondsToDate(created),
				updatedAt: ctx.importedAt
			})
		);
		ctx.idMaps.audit_log[legacyKey] = newId;
		increment(ctx.importedCounts, 'audit_log');
	}
}

async function archiveExcludedTables(
	tx: AppDatabase,
	source: SourceData,
	ctx: ImportContext
): Promise<void> {
	for (const spec of ARCHIVE_SPECS) {
		const rows = sortRows(rowsOf(source, spec.table), spec.sortKey);
		for (const row of rows) {
			const pk = spec.pk(row);
			const rowJson: Record<string, unknown> = {};
			for (const column of spec.columns) {
				if (Object.prototype.hasOwnProperty.call(row, column)) {
					rowJson[column] = row[column];
				}
			}
			if (spec.table === 'sb_servers' && asString(row.rcon).trim() !== '') {
				addAnomaly(ctx, 'sb_servers', pk, 'rcon_stripped', 'legacy rcon value stripped before archiving');
			}
			await archiveRow(tx, ctx, spec.table, pk, rowJson);
		}
	}
	const skippedTokens = source.counts.sb_login_tokens ?? 0;
	ctx.skippedCounts.sb_login_tokens = skippedTokens;
}

function buildReconciliation(
	source: SourceData,
	ctx: ImportContext,
	anomalies: ImportAnomaly[]
): Record<string, TableReconciliation> {
	const imported = ctx.importedCounts;
	const archived = ctx.archivedCounts;
	const skipped = ctx.skippedCounts;
	const countsByTable: Record<string, { imported: number; archived: number; skipped: number }> = {
		sb_admins: { imported: imported.admins ?? 0, archived: 0, skipped: skipped.sb_admins ?? 0 },
		sb_admins_servers_groups: {
			imported: 0,
			archived: archived.sb_admins_servers_groups ?? 0,
			skipped: 0
		},
		sb_banlog: { imported: 0, archived: archived.sb_banlog ?? 0, skipped: 0 },
		sb_bans: { imported: imported.bans ?? 0, archived: 0, skipped: 0 },
		sb_comments: { imported: imported.comments ?? 0, archived: 0, skipped: skipped.sb_comments ?? 0 },
		sb_comms: { imported: imported.comms ?? 0, archived: 0, skipped: 0 },
		sb_demos: { imported: imported.demos ?? 0, archived: 0, skipped: 0 },
		sb_groups: {
			imported: imported.admin_groups ?? 0,
			archived: archived.sb_groups ?? 0,
			skipped: skipped.sb_groups ?? 0
		},
		sb_log: { imported: imported.audit_log ?? 0, archived: 0, skipped: 0 },
		sb_login_tokens: { imported: 0, archived: 0, skipped: skipped.sb_login_tokens ?? 0 },
		sb_mods: { imported: 0, archived: archived.sb_mods ?? 0, skipped: 0 },
		sb_notes: { imported: imported.player_notes ?? 0, archived: 0, skipped: 0 },
		sb_overrides: { imported: 0, archived: archived.sb_overrides ?? 0, skipped: 0 },
		sb_protests: { imported: imported.protests ?? 0, archived: 0, skipped: 0 },
		sb_servers: { imported: 0, archived: archived.sb_servers ?? 0, skipped: 0 },
		sb_servers_groups: { imported: 0, archived: archived.sb_servers_groups ?? 0, skipped: 0 },
		sb_settings: {
			imported:
				ctx.settingsKnownRowsImported +
				ctx.settingsCustomReasonRows,
			archived: ctx.settingsRowsArchived,
			skipped: 0
		},
		sb_srvgroups: { imported: 0, archived: archived.sb_srvgroups ?? 0, skipped: 0 },
		sb_srvgroups_overrides: {
			imported: 0,
			archived: archived.sb_srvgroups_overrides ?? 0,
			skipped: 0
		},
		sb_submissions: { imported: imported.submissions ?? 0, archived: 0, skipped: 0 }
	};

	const reconciliation: Record<string, TableReconciliation> = {};
	for (const table of KNOWN_LEGACY_TABLES) {
		const sourceCount = source.counts[table] ?? 0;
		const entry = countsByTable[table] ?? { imported: 0, archived: 0, skipped: 0 };
		const anomalyCount = anomalies.filter((anomaly) => anomaly.table === table).length;
		const accounted = entry.imported + entry.archived + entry.skipped;
		const balanced = accounted === sourceCount;
		reconciliation[table] = {
			source: sourceCount,
			imported: entry.imported,
			archived: entry.archived,
			skipped: entry.skipped,
			anomalies: anomalyCount,
			balanced
		};
	}
	return reconciliation;
}

async function clearImportedRows(tx: AppDatabase): Promise<void> {
	await tx.delete(comments).where(isNotNull(comments.legacyId));
	await tx.delete(demos).where(isNotNull(demos.legacyKey));
	await tx.delete(protests).where(isNotNull(protests.legacyId));
	await tx.delete(submissions).where(isNotNull(submissions.legacyId));
	await tx.delete(playerNotes).where(isNotNull(playerNotes.legacyId));
	await tx.delete(auditLog).where(isNotNull(auditLog.legacyId));
	await tx.delete(bans).where(isNotNull(bans.legacyId));
	await tx.delete(comms).where(isNotNull(comms.legacyId));
	await tx.execute(
		sql`DELETE FROM admin_group_members
		    WHERE admin_id IN (SELECT id FROM admins WHERE legacy_id IS NOT NULL)
		       OR group_id IN (SELECT id FROM admin_groups WHERE legacy_id IS NOT NULL)`
	);
	await tx.delete(admins).where(isNotNull(admins.legacyId));
	await tx.delete(adminGroups).where(isNotNull(adminGroups.legacyId));
	await tx.delete(legacySettingsArchive).where(isNotNull(legacySettingsArchive.legacyId));
	await tx.delete(legacyArchive);
}

function finalizeReport(
	source: SourceData,
	ctx: ImportContext,
	clock: Clock,
	startedAt: string,
	dryRun: boolean
): LegacyImportReport {
	const reconciliation = buildReconciliation(source, ctx, ctx.anomalies);
	for (const [table, entry] of Object.entries(reconciliation)) {
		if (!entry.balanced) {
			addAnomaly(
				ctx,
				table,
				'all',
				'reconciliation_mismatch',
				'source rows do not reconcile with imported/archived/skipped totals'
			);
		}
	}
	const finalReconciliation = buildReconciliation(source, ctx, ctx.anomalies);
	const anomaliesByRule: Record<string, number> = {};
	for (const anomaly of ctx.anomalies) increment(anomaliesByRule, anomaly.rule);

	return {
		schemaVersion: 1,
		kind: MIGRATION_KIND,
		mode: dryRun ? 'dry-run' : 'import',
		status: dryRun ? 'dry-run' : 'complete',
		startedAt,
		finishedAt: clock.now().toISOString(),
		sourceTables: source.tables,
		sourceCounts: { ...source.counts },
		importedCounts: { ...ctx.importedCounts },
		archivedCounts: { ...ctx.archivedCounts },
		skippedCounts: { ...ctx.skippedCounts },
		settings: {
			knownRowsImported: ctx.settingsKnownRowsImported,
			rowsArchived: ctx.settingsRowsArchived,
			secretsRedacted: ctx.settingsSecretsRedacted,
			unknownKeys: [...ctx.settingsUnknownKeys]
		},
		reasons: {
			labels: [...ctx.reasonLabels],
			reasonsCreated: ctx.reasonsCreated,
			presetsCreated: ctx.presetsCreated
		},
		anomalies: ctx.anomalies,
		anomaliesByRule,
		idMaps: ctx.idMaps,
		reconciliation: finalReconciliation,
		balanced: Object.values(finalReconciliation).every((entry) => entry.balanced)
	};
}

async function performImport(
	tx: AppDatabase,
	source: SourceData,
	options: LegacyImportOptions,
	clock: Clock,
	startedAt: string,
	ctx: ImportContext,
	dryRun: boolean
): Promise<LegacyImportReport> {
	if (options.force && !dryRun) await clearImportedRows(tx);
	for (const table of source.tables) {
		if (table.startsWith('sb_') && !KNOWN_LEGACY_TABLE_SET.has(table)) {
			addAnomaly(
				ctx,
				table,
				'table',
				'unknown_legacy_table',
				'unrecognized legacy table left untouched'
			);
		}
	}

	const { adminMap } = await importAdminsAndGroups(tx, source, ctx, options);
	const reasonByLabel = await importLegacyReasonsInTransaction(tx, source, ctx);
	await options.onStage?.('reasons', tx);

	const adminNames = new Map<number, string>();
	for (const [legacyKey, newId] of Object.entries(ctx.idMaps.admins)) {
		const row = sortRows(rowsOf(source, 'sb_admins'), (r) => [asNumber(r.aid)]).find(
			(candidate) => asNumber(candidate.aid) === Number(legacyKey)
		);
		if (row && newId > 0) adminNames.set(Number(legacyKey), asString(row.user).trim());
	}

	const banMap = await importBans(tx, source, ctx, adminMap, reasonByLabel);
	await options.onStage?.('bans', tx);
	await importComms(tx, source, ctx, adminMap, reasonByLabel);
	await options.onStage?.('comms', tx);
	const submissionMap = await importSubmissions(tx, source, ctx, adminMap);
	await options.onStage?.('submissions', tx);
	await importProtests(tx, source, ctx, adminMap, banMap);
	await options.onStage?.('protests', tx);
	await importNotes(tx, source, ctx, adminMap);
	await options.onStage?.('notes', tx);
	await importDemos(tx, source, ctx, banMap, submissionMap, options);
	await options.onStage?.('demos', tx);
	await importComments(tx, source, ctx, adminMap);
	await options.onStage?.('comments', tx);
	await importSettings(tx, source, ctx);
	await options.onStage?.('settings', tx);
	await importAuditLog(tx, source, ctx, adminMap, adminNames);
	await options.onStage?.('audit_log', tx);
	await archiveExcludedTables(tx, source, ctx);
	await options.onStage?.('archive', tx);

	return finalizeReport(source, ctx, clock, startedAt, dryRun);
}

function resolveUrls(options: LegacyImportOptions): { legacyUrl: string; targetUrl: string } {
	const legacyUrl = options.legacyDatabaseUrl ?? process.env.LEGACY_DATABASE_URL;
	const targetUrl = options.targetDatabaseUrl ?? process.env.DATABASE_URL;
	if (!legacyUrl) throw new Error('LEGACY_DATABASE_URL is required for legacy import');
	if (!targetUrl) throw new Error('DATABASE_URL is required for legacy import');
	return { legacyUrl, targetUrl };
}

export async function runLegacyImport(
	options: LegacyImportOptions = {}
): Promise<LegacyImportResult> {
	const clock: Clock = options.clock ?? { now: () => new Date() };
	const startedAt = clock.now();
	const { legacyUrl, targetUrl } = resolveUrls(options);
	const source = await mysql.createConnection({
		uri: legacyUrl,
		timezone: 'Z',
		charset: 'utf8mb4'
	});
	const target = await mysql.createConnection({
		uri: targetUrl,
		timezone: 'Z',
		charset: 'utf8mb4'
	});
	let lockHeld = false;
	let runId: number | undefined;

	try {
		await source.query("SET time_zone = '+00:00'");
		await target.query("SET time_zone = '+00:00'");

		const [lockRows] = await target.query<mysql.RowDataPacket[]>(
			'SELECT GET_LOCK(?, ?) AS locked',
			[LOCK_NAME, LOCK_TIMEOUT_SECONDS]
		);
		lockHeld = Number(lockRows[0]?.locked ?? 0) === 1;
		if (!lockHeld) {
			throw new Error(
				`could not acquire legacy import advisory lock "${LOCK_NAME}" within ${LOCK_TIMEOUT_SECONDS}s`
			);
		}

		if (!options.dryRun && !options.force) {
			const [existing] = await target.query<mysql.RowDataPacket[]>(
				`SELECT id, report FROM migration_runs
				 WHERE kind = ? AND status = 'complete'
				 ORDER BY id DESC LIMIT 1`,
				[MIGRATION_KIND]
			);
			if (existing.length > 0) {
				const row = existing[0];
				let report: Record<string, unknown> = {};
				if (typeof row.report === 'string') {
					try {
						report = JSON.parse(row.report) as Record<string, unknown>;
					} catch {
						report = {};
					}
				} else if (row.report && typeof row.report === 'object') {
					report = row.report as Record<string, unknown>;
				}
				return { ok: true, status: 'noop', runId: Number(row.id), report };
			}
		}

		if (!options.dryRun) {
			const [runResult] = await target.query<mysql.ResultSetHeader>(
				`INSERT INTO migration_runs (kind, status, started_at, created_at, updated_at)
				 VALUES (?, 'running', ?, ?, ?)`,
				[MIGRATION_KIND, startedAt, startedAt, startedAt]
			);
			runId = Number(runResult.insertId);
		}

		const ctx = createContext(startedAt);
		let report: LegacyImportReport | undefined;

		try {
			const sourceData = await loadSourceData(source);
			const db = drizzle({ client: target });

			if (options.dryRun) {
				try {
					await db.transaction(async (tx) => {
						report = await performImport(
							tx as unknown as AppDatabase,
							sourceData,
							{ ...options, force: false, onStage: undefined },
							clock,
							startedAt.toISOString(),
							ctx,
							true
						);
						throw new DryRunRollback();
					});
				} catch (error) {
					if (!(error instanceof DryRunRollback)) throw error;
				}
			} else {
				await db.transaction(async (tx) => {
					const txDb = tx as unknown as AppDatabase;
					report = await performImport(
						txDb,
						sourceData,
						options,
						clock,
						startedAt.toISOString(),
						ctx,
						false
					);
					await tx
						.update(migrationRuns)
						.set({
							status: 'complete',
							finishedAt: new Date(report.finishedAt),
							report: report as unknown as Record<string, unknown>,
							updatedAt: clock.now()
						})
						.where(eq(migrationRuns.id, runId ?? 0));
				});
			}
		} catch (error) {
			if (!options.dryRun && runId !== undefined) {
				const failedAt = clock.now();
				try {
					await target.query(
						`UPDATE migration_runs
						 SET status = 'failed', finished_at = ?, error_summary = ?, updated_at = ?
						 WHERE id = ?`,
						[failedAt, redactErrorSummary(error), failedAt, runId]
					);
				} catch {
					// Preserve the original failure if recording the failed run also fails.
				}
			}
			throw new Error(redactErrorSummary(error));
		}

		if (!report) throw new Error('legacy import produced no reconciliation report');
		return {
			ok: true,
			status: options.dryRun ? 'dry-run' : 'complete',
			...(runId === undefined ? {} : { runId }),
			report
		};
	} finally {
		if (lockHeld) {
			try {
				await target.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
			} catch {
				// Closing the connection releases the lock anyway.
			}
		}
		await source.end().catch(() => undefined);
		await target.end().catch(() => undefined);
	}
}
