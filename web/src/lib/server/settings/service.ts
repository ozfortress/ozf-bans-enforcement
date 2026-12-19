import {
	authorizeOrDeny,
	defaultClock,
	writeAudit,
	type Actor,
	type AuditSink,
	type Authorizer,
	type Clock
} from '../audit';
import type { AppDatabase } from '../database';
import { settings } from '../db/schema';
import { ConfigError } from '../errors';
import {
	SETTING_ALIAS_DEFAULTS,
	SETTING_ALIASES,
	SETTING_DEFINITIONS,
	canonicalSettingKey,
	getSettingDefinition,
	normalizeSettingValue,
	parseStoredSettingValue,
	type SettingDefinition,
	type SettingKey,
	type SettingValue,
	type SettingValueTypes
} from './defaults';

export const SETTINGS_CAPABILITY = 'settings.manage';

export interface FeatureFlags {
	publicComments: boolean;
	protests: boolean;
	submissions: boolean;
	comms: boolean;
	steamLogin: boolean;
	normalLogin: boolean;
	groupBanning: boolean;
	friendBanning: boolean;
	exportPublic: boolean;
	hidePlayerIps: boolean;
	hideAdminNames: boolean;
	noCountryFetch: boolean;
}

export interface FeatureState extends FeatureFlags {
	steamApiKeyConfigured: boolean;
	steamGroupBanAvailable: boolean;
	steamFriendBanAvailable: boolean;
	smtpConfigured: boolean;
}

export type FeatureGate =
	| 'publicComments'
	| 'protests'
	| 'submissions'
	| 'comms'
	| 'steamLogin'
	| 'normalLogin'
	| 'exportPublic'
	| 'groupBanning'
	| 'friendBanning'
	| 'steamGroupBan'
	| 'steamFriendBan'
	| 'smtp';

export interface PublicSettings {
	title: string;
	introTitle: string;
	introText: string;
	timezone: string;
	dateFormat: string;
	pagination: number;
	logo: string;
	defaultPage: number;
	featureFlags: FeatureFlags;
}

export interface AdminSettingEntry {
	key: SettingKey;
	group: SettingDefinition['group'];
	type: SettingDefinition['type'];
	description: string;
	isSecret: boolean;
	hasValue: boolean;
	/** Masked for secrets (`********`), typed value otherwise. */
	value: unknown;
	source: 'env' | 'db' | 'default';
	overriddenByEnv: boolean;
	envVar?: string;
	legacyAlias?: string;
	defaultValue: unknown;
}

export type SettingsEnv = Readonly<Record<string, string | undefined>>;

export interface SettingsServiceOptions {
	clock?: Clock;
	env?: SettingsEnv;
	audit?: AuditSink;
	authorize?: Authorizer;
}

interface EffectiveEntry {
	stored: string;
	value: SettingValue;
	source: 'env' | 'db' | 'default';
	envVar?: string;
}

type SettingRows = Map<string, { value: string; isSecret: boolean }>;

function defaultDefinition(definition: SettingDefinition): EffectiveEntry {
	const stored = definition.defaultValue;
	return {
		stored,
		value: parseStoredSettingValue(definition.key, stored),
		source: 'default'
	};
}

function findEnvOverride(
	definition: SettingDefinition,
	env: SettingsEnv
): { name: string; value: string } | undefined {
	if (!definition.env) return undefined;
	for (const name of definition.env) {
		const value = env[name];
		if (value !== undefined && value !== '') return { name, value };
	}
	return undefined;
}

/**
 * Resolve one setting with precedence:
 *   1. non-empty environment override (validated, errors never include value)
 *   2. database value
 *   3. catalog default
 *
 * Canonical/legacy alias pairs (`site.title`/`template.title`,
 * `site.timezone`/`config.timezone`) prefer a non-default canonical row, then
 * a non-default imported legacy row, so legacy imports take effect without
 * clobbering values an admin later saved through the service.
 */
function resolveEntry(
	definition: SettingDefinition,
	rows: SettingRows,
	env: SettingsEnv
): EffectiveEntry {
	const override = findEnvOverride(definition, env);
	if (override) {
		const stored = normalizeSettingValue(definition, override.value, {
			envVar: override.name,
			key: definition.key
		});
		return {
			stored,
			value: parseStoredSettingValue(definition.key, stored),
			source: 'env',
			envVar: override.name
		};
	}

	const canonical = rows.get(definition.key);
	let raw: string | undefined;
	if (definition.alias) {
		const alias = rows.get(definition.alias);
		const aliasDefault = SETTING_ALIAS_DEFAULTS[definition.alias] ?? definition.defaultValue;
		if (canonical && canonical.value !== definition.defaultValue) {
			raw = canonical.value;
		} else if (alias && alias.value !== aliasDefault) {
			raw = alias.value;
		} else {
			raw = canonical?.value ?? alias?.value;
		}
	} else {
		raw = canonical?.value;
	}

	if (raw !== undefined) {
		try {
			const stored = normalizeSettingValue(definition, raw);
			return { stored, value: parseStoredSettingValue(definition.key, stored), source: 'db' };
		} catch {
			// A malformed imported value falls back to the safe default rather
			// than breaking every page that reads settings.
			return defaultDefinition(definition);
		}
	}
	return defaultDefinition(definition);
}

async function loadRows(db: AppDatabase): Promise<SettingRows> {
	const rows = await db
		.select({ key: settings.key, value: settings.value, isSecret: settings.isSecret })
		.from(settings);
	return new Map(rows.map((row) => [row.key, { value: row.value, isSecret: row.isSecret }]));
}

function buildEffectiveMap(rows: SettingRows, env: SettingsEnv): Map<SettingKey, EffectiveEntry> {
	const map = new Map<SettingKey, EffectiveEntry>();
	for (const definition of SETTING_DEFINITIONS) {
		map.set(definition.key, resolveEntry(definition, rows, env));
	}
	return map;
}

function flagsFromMap(effective: Map<SettingKey, EffectiveEntry>): FeatureFlags {
	const bool = (key: SettingKey) => Boolean(effective.get(key)?.value);
	return {
		publicComments: bool('config.enablepubliccomments'),
		protests: bool('config.enableprotest'),
		submissions: bool('config.enablesubmit'),
		comms: bool('config.enablecomms'),
		steamLogin: bool('config.enablesteamlogin'),
		normalLogin: bool('config.enablenormallogin'),
		groupBanning: bool('config.enablegroupbanning'),
		friendBanning: bool('config.enablefriendsbanning'),
		exportPublic: bool('config.exportpublic'),
		hidePlayerIps: bool('banlist.hideplayerips'),
		hideAdminNames: bool('banlist.hideadminname'),
		noCountryFetch: bool('banlist.nocountryfetch')
	};
}

export function isFeatureGateEnabled(state: FeatureState, gate: FeatureGate): boolean {
	switch (gate) {
		case 'steamGroupBan':
			return state.steamGroupBanAvailable;
		case 'steamFriendBan':
			return state.steamFriendBanAvailable;
		case 'smtp':
			return state.smtpConfigured;
		default:
			return state[gate] === true;
	}
}

function stateFromMap(effective: Map<SettingKey, EffectiveEntry>): FeatureState {
	const flags = flagsFromMap(effective);
	const steamApiKeyConfigured = String(effective.get('steam.api_key')?.value ?? '') !== '';
	const smtpConfigured = String(effective.get('smtp.host')?.value ?? '') !== '';
	return {
		...flags,
		steamApiKeyConfigured,
		steamGroupBanAvailable: flags.groupBanning && steamApiKeyConfigured,
		steamFriendBanAvailable: flags.friendBanning && steamApiKeyConfigured,
		smtpConfigured
	};
}

export class SettingsService {
	private readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly env: SettingsEnv;
	private readonly audit?: AuditSink;
	private readonly authorize?: Authorizer;

	constructor(db: AppDatabase, options: SettingsServiceOptions = {}) {
		this.db = db;
		this.clock = options.clock ?? defaultClock();
		this.env = options.env ?? process.env;
		this.audit = options.audit;
		this.authorize = options.authorize;
	}

	/** Typed effective value for a single setting (env > db > default). */
	async get<K extends SettingKey>(key: K): Promise<SettingValueTypes[K]> {
		const effective = buildEffectiveMap(await loadRows(this.db), this.env);
		return effective.get(key)!.value as SettingValueTypes[K];
	}

	/** Effective internal value of a secret setting. Never expose to UI. */
	async getSecret(key: 'smtp.pass' | 'steam.api_key'): Promise<string> {
		const definition = getSettingDefinition(key);
		const effective = buildEffectiveMap(await loadRows(this.db), this.env);
		return String(effective.get(definition.key)!.value);
	}

	/**
	 * Effective typed values for every canonical key. Secrets are masked so this
	 * map is safe to log or serialize; internal callers use `getSecret`.
	 */
	async getAll(): Promise<{ [K in SettingKey]: SettingValueTypes[K] }> {
		const effective = buildEffectiveMap(await loadRows(this.db), this.env);
		const result = {} as Record<SettingKey, SettingValue>;
		for (const definition of SETTING_DEFINITIONS) {
			const entry = effective.get(definition.key)!;
			result[definition.key] = definition.secret
				? entry.stored === ''
					? ''
					: '********'
				: entry.value;
		}
		return result as { [K in SettingKey]: SettingValueTypes[K] };
	}

	async getFeatureFlags(): Promise<FeatureFlags> {
		return flagsFromMap(buildEffectiveMap(await loadRows(this.db), this.env));
	}

	async getFeatureState(): Promise<FeatureState> {
		return stateFromMap(buildEffectiveMap(await loadRows(this.db), this.env));
	}

	async assertFeatureEnabled(gate: FeatureGate): Promise<void> {
		const state = await this.getFeatureState();
		if (!isFeatureGateEnabled(state, gate)) {
			throw new ConfigError('feature.disabled', `Feature "${gate}" is disabled`, {
				status: 403,
				details: { feature: gate }
			});
		}
	}

	async getPublicSettings(): Promise<PublicSettings> {
		const effective = buildEffectiveMap(await loadRows(this.db), this.env);
		return {
			title: effective.get('site.title')!.value as string,
			introTitle: effective.get('dash.intro.title')!.value as string,
			introText: effective.get('dash.intro.text')!.value as string,
			timezone: effective.get('site.timezone')!.value as string,
			dateFormat: effective.get('config.dateformat')!.value as string,
			pagination: effective.get('banlist.bansperpage')!.value as number,
			logo: effective.get('template.logo')!.value as string,
			defaultPage: effective.get('config.defaultpage')!.value as number,
			featureFlags: flagsFromMap(effective)
		};
	}

	/**
	 * Admin-facing listing. Secrets are returned masked (`********` when set)
	 * and never as their stored or environment value. Reads need no
	 * authorization here; admin settings pages enforce access at the route
	 * layer (reads contain no secret values).
	 */
	async getAdminSettings(): Promise<AdminSettingEntry[]> {
		const effective = buildEffectiveMap(await loadRows(this.db), this.env);
		return SETTING_DEFINITIONS.map((definition) => {
			const entry = effective.get(definition.key)!;
			const isSecret = definition.secret === true;
			const hasValue = entry.stored !== '';
			return {
				key: definition.key,
				group: definition.group,
				type: definition.type,
				description: definition.description,
				isSecret,
				hasValue,
				value: isSecret ? (hasValue ? '********' : '') : entry.value,
				source: entry.source,
				overriddenByEnv: entry.source === 'env',
				...(entry.envVar ? { envVar: entry.envVar } : {}),
				...(definition.alias ? { legacyAlias: definition.alias } : {}),
				defaultValue: isSecret
					? definition.defaultValue === ''
						? ''
						: '********'
					: parseStoredSettingValue(definition.key, definition.defaultValue)
			};
		});
	}

	/**
	 * Validate and persist a settings patch. Requires `settings.manage` (or
	 * owner) unless an authorizer callback is supplied. Only keys whose stored
	 * value actually changes are written and audited; secrets are never put in
	 * audit metadata.
	 */
	async update(
		actor: Actor,
		patch: unknown
	): Promise<AdminSettingEntry[]> {
		const isRecord = patch !== null && typeof patch === 'object' && !Array.isArray(patch);
		const patchKeys = isRecord ? Object.keys(patch as Record<string, unknown>) : [];

		// Authorize first with guarded metadata so malformed input from an
		// unauthorized actor is still denied and audited, and never throws a raw
		// TypeError before the capability check.
		await authorizeOrDeny(
			this.db,
			{
				actor,
				clock: this.clock,
				audit: this.audit,
				authorize: this.authorize
			},
			SETTINGS_CAPABILITY,
			'settings.update',
			'setting',
			null,
			{ keys: patchKeys }
		);

		if (!isRecord) {
			throw new ConfigError('validation.invalid_input', 'Settings patch must be an object', {
				status: 400,
				details: { received: patch === null ? 'null' : Array.isArray(patch) ? 'array' : typeof patch }
			});
		}

		const normalized = new Map<SettingKey, { definition: SettingDefinition; value: string }>();
		for (const [inputKey, raw] of Object.entries(patch as Record<string, unknown>)) {
			const definition = getSettingDefinition(inputKey);
			const value = normalizeSettingValue(definition, raw);
			normalized.set(definition.key, { definition, value });
		}
		if (normalized.size === 0) return [];

		const at = this.clock.now();
		await this.db.transaction(async (tx) => {
			const existing = await loadRows(tx);
			for (const [key, { definition, value }] of normalized) {
				const canonicalRow = existing.get(key);
				const aliasRow = definition.alias ? existing.get(definition.alias) : undefined;
				const aliasValue = definition.alias ? value : undefined;
				const canonicalChanged = !canonicalRow || canonicalRow.value !== value;
				const aliasChanged =
					definition.alias !== undefined &&
					(!aliasRow || aliasRow.value !== aliasValue || aliasRow.isSecret !== (definition.secret === true));

				if (canonicalChanged) {
					await tx
						.insert(settings)
						.values({
							key,
							value,
							isSecret: definition.secret === true,
							updatedBy: actor.adminId,
							createdAt: at,
							updatedAt: at
						})
						.onDuplicateKeyUpdate({
							set: {
								value,
								isSecret: definition.secret === true,
								updatedBy: actor.adminId,
								updatedAt: at
							}
						});
				}
				if (definition.alias && aliasChanged && aliasValue !== undefined) {
					await tx
						.insert(settings)
						.values({
							key: definition.alias,
							value: aliasValue,
							isSecret: false,
							updatedBy: actor.adminId,
							createdAt: at,
							updatedAt: at
						})
						.onDuplicateKeyUpdate({
							set: {
								value: aliasValue,
								isSecret: false,
								updatedBy: actor.adminId,
								updatedAt: at
							}
						});
				}
				if (canonicalChanged || aliasChanged) {
					await writeAudit(tx, this.audit, {
						actor,
						action: 'settings.update',
						severity: 'info',
						entityType: 'setting',
						entityId: null,
						message: `Updated setting ${key}`,
						metadata:
							definition.secret === true
								? { key, redacted: true }
								: { key, value },
						at
					});
				}
			}
		});

		const updated = await this.getAdminSettings();
		return updated.filter((entry) => normalized.has(entry.key));
	}

	async set(actor: Actor, key: string, value: unknown): Promise<AdminSettingEntry[]> {
		const canonical = canonicalSettingKey(key);
		return this.update(actor, { [canonical]: value });
	}
}

/** Idempotently insert catalog defaults (used by tests and standalone setup). */
export async function seedDefaultSettings(db: AppDatabase): Promise<number> {
	let inserted = 0;
	for (const definition of SETTING_DEFINITIONS) {
		const result = await db
			.insert(settings)
			.ignore()
			.values({
				key: definition.key,
				value: definition.defaultValue,
				isSecret: definition.secret === true
			});
		const header = Array.isArray(result) ? result[0] : result;
		inserted += Number((header as { affectedRows?: number }).affectedRows ?? 0);
	}
	// Legacy alias rows mirrored by the migrator.
	for (const [alias, value] of Object.entries(SETTING_ALIAS_DEFAULTS)) {
		const result = await db
			.insert(settings)
			.ignore()
			.values({ key: alias, value, isSecret: false });
		const header = Array.isArray(result) ? result[0] : result;
		inserted += Number((header as { affectedRows?: number }).affectedRows ?? 0);
	}
	return inserted;
}
