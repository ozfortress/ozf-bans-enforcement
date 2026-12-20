import { ConfigError } from '../errors';

/**
 * Typed settings catalog for the clean suite.
 *
 * Stored form is always a string in `settings.value` (matching the legacy
 * `sb_settings` table shape and the migrator seed). The service converts to
 * typed values. Defaults mirror `web/scripts/migrate.ts` and preserve the
 * imported legacy flags (public comments/protests off, submissions/comms on,
 * hide player IPs on).
 */

export type SettingType = 'string' | 'boolean' | 'integer' | 'timezone' | 'email' | 'secret';
export type SettingGroup = 'site' | 'features' | 'display' | 'auth' | 'smtp' | 'api' | 'steam';

export interface SettingValueTypes {
	'site.title': string;
	'site.timezone': string;
	'dash.intro.title': string;
	'dash.intro.text': string;
	'config.dateformat': string;
	'banlist.bansperpage': number;
	'config.enablepubliccomments': boolean;
	'config.enableprotest': boolean;
	'config.enablesubmit': boolean;
	'config.enablecomms': boolean;
	'config.enablesteamlogin': boolean;
	'config.enablenormallogin': boolean;
	'config.enablegroupbanning': boolean;
	'config.enablefriendsbanning': boolean;
	'config.exportpublic': boolean;
	'banlist.hideplayerips': boolean;
	'banlist.hideadminname': boolean;
	'banlist.nocountryfetch': boolean;
	'protest.emailonlyinvolved': boolean;
	'config.debug': boolean;
	'config.defaultpage': number;
	'config.password.minlength': number;
	'auth.maxlife': number;
	'auth.maxlife.remember': number;
	'auth.maxlife.steam': number;
	'template.logo': string;
	'steam.api_key': string;
	'smtp.host': string;
	'smtp.port': number;
	'smtp.user': string;
	'smtp.pass': string;
	'smtp.verify_peer': boolean;
	'config.mail.from_email': string;
	'config.mail.from_name': string;
	'api.cache_ttl_seconds': number;
	'api.rate_limit_per_minute': number;
}

export type SettingKey = keyof SettingValueTypes;
export type SettingValue<K extends SettingKey = SettingKey> = SettingValueTypes[K];

export interface SettingDefinition<K extends SettingKey = SettingKey> {
	key: K;
	group: SettingGroup;
	type: SettingType;
	defaultValue: string;
	description: string;
	secret?: boolean;
	allowEmpty?: boolean;
	maxLength?: number;
	min?: number;
	max?: number;
	allowedValues?: readonly number[];
	env?: readonly string[];
	/** Legacy Sourcebans++ key kept in sync when the canonical key is written. */
	alias?: string;
}

export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
	{
		key: 'site.title',
		group: 'site',
		type: 'string',
		defaultValue: 'ozfortress bans',
		description: 'Site title used in branding and page titles.',
		maxLength: 128,
		env: ['SITE_TITLE'],
		alias: 'template.title'
	},
	{
		key: 'site.timezone',
		group: 'site',
		type: 'timezone',
		defaultValue: 'Australia/Sydney',
		description: 'IANA timezone used for display and explicit end-date entry.',
		maxLength: 64,
		env: ['SITE_TIMEZONE'],
		alias: 'config.timezone'
	},
	{
		key: 'dash.intro.title',
		group: 'site',
		type: 'string',
		defaultValue: 'ozfortress ban list',
		description: 'Dashboard intro heading.',
		allowEmpty: true,
		maxLength: 255
	},
	{
		key: 'dash.intro.text',
		group: 'site',
		type: 'string',
		defaultValue: '',
		description: 'Dashboard intro body (Markdown, sanitized when rendered).',
		allowEmpty: true,
		maxLength: 20_000
	},
	{
		key: 'config.dateformat',
		group: 'display',
		type: 'string',
		defaultValue: 'Y-m-d H:i',
		description: 'Display date format applied in the site timezone.',
		maxLength: 64
	},
	{
		key: 'banlist.bansperpage',
		group: 'display',
		type: 'integer',
		defaultValue: '100',
		description: 'Rows per page for public and admin lists.',
		min: 1,
		max: 500
	},
	{
		key: 'config.enablepubliccomments',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Gates public comment viewing and posting.'
	},
	{
		key: 'config.enableprotest',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Gates public protests/appeals.'
	},
	{
		key: 'config.enablesubmit',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Legacy flag; public submissions are disabled because this panel is staff-only.'
	},
	{
		key: 'config.enablecomms',
		group: 'features',
		type: 'boolean',
		defaultValue: '1',
		description: 'Gates the comms list and comms blocks.'
	},
	{
		key: 'config.enablesteamlogin',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Enables Steam OpenID login.'
	},
	{
		key: 'config.enablenormallogin',
		group: 'features',
		type: 'boolean',
		defaultValue: '1',
		description: 'Enables password login.'
	},
	{
		key: 'config.enablegroupbanning',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Gates the Steam group ban helper.'
	},
	{
		key: 'config.enablefriendsbanning',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Gates the Steam friend ban helper.'
	},
	{
		key: 'config.exportpublic',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Allows public download of active identity export cfg files.'
	},
	{
		key: 'banlist.hideplayerips',
		group: 'display',
		type: 'boolean',
		defaultValue: '1',
		description: 'Hides player IPs on public pages and the public API.'
	},
	{
		key: 'banlist.hideadminname',
		group: 'display',
		type: 'boolean',
		defaultValue: '0',
		description: 'Hides admin names on public pages and the public API.'
	},
	{
		key: 'banlist.nocountryfetch',
		group: 'display',
		type: 'boolean',
		defaultValue: '1',
		description: 'Disables live GeoIP lookup; only imported country values display.'
	},
	{
		key: 'protest.emailonlyinvolved',
		group: 'features',
		type: 'boolean',
		defaultValue: '0',
		description: 'Limits protest notifications to involved admins.'
	},
	{
		key: 'config.debug',
		group: 'display',
		type: 'boolean',
		defaultValue: '0',
		description: 'Debug flag; never exposes secrets or stack traces publicly.'
	},
	{
		key: 'config.defaultpage',
		group: 'display',
		type: 'integer',
		defaultValue: '0',
		description: 'Default landing page selector (0, 1, 3, or 4).',
		allowedValues: [0, 1, 3, 4]
	},
	{
		key: 'config.password.minlength',
		group: 'auth',
		type: 'integer',
		defaultValue: '7',
		description: 'Minimum password length for new and changed passwords.',
		min: 4,
		max: 128
	},
	{
		key: 'auth.maxlife',
		group: 'auth',
		type: 'integer',
		defaultValue: '1440',
		description: 'Session lifetime in minutes for normal login.',
		min: 5,
		max: 525_600
	},
	{
		key: 'auth.maxlife.remember',
		group: 'auth',
		type: 'integer',
		defaultValue: '10080',
		description: 'Session lifetime in minutes for remember-me login.',
		min: 5,
		max: 525_600
	},
	{
		key: 'auth.maxlife.steam',
		group: 'auth',
		type: 'integer',
		defaultValue: '10080',
		description: 'Session lifetime in minutes for Steam OpenID login.',
		min: 5,
		max: 525_600
	},
	{
		key: 'template.logo',
		group: 'site',
		type: 'string',
		defaultValue: '',
		description: 'Branding logo path served from app storage.',
		allowEmpty: true,
		maxLength: 255
	},
	{
		key: 'steam.api_key',
		group: 'steam',
		type: 'secret',
		defaultValue: '',
		description: 'Optional Steam Web API key for group/friend ban helpers.',
		secret: true,
		allowEmpty: true,
		maxLength: 255,
		env: ['STEAM_API_KEY']
	},
	{
		key: 'smtp.host',
		group: 'smtp',
		type: 'string',
		defaultValue: '',
		description: 'SMTP host; empty disables mail-dependent features.',
		allowEmpty: true,
		maxLength: 255,
		env: ['SMTP_HOST']
	},
	{
		key: 'smtp.port',
		group: 'smtp',
		type: 'integer',
		defaultValue: '587',
		description: 'SMTP port.',
		min: 1,
		max: 65_535,
		env: ['SMTP_PORT']
	},
	{
		key: 'smtp.user',
		group: 'smtp',
		type: 'string',
		defaultValue: '',
		description: 'SMTP username; never logged or exported.',
		allowEmpty: true,
		maxLength: 255,
		env: ['SMTP_USER']
	},
	{
		key: 'smtp.pass',
		group: 'smtp',
		type: 'secret',
		defaultValue: '',
		description: 'SMTP password; never displayed, exported, logged, or audited.',
		secret: true,
		allowEmpty: true,
		maxLength: 1024,
		env: ['SMTP_PASSWORD']
	},
	{
		key: 'smtp.verify_peer',
		group: 'smtp',
		type: 'boolean',
		defaultValue: '1',
		description: 'TLS peer verification for SMTP (defaults to secure).'
	},
	{
		key: 'config.mail.from_email',
		group: 'smtp',
		type: 'email',
		defaultValue: '',
		description: 'From address for outgoing mail.',
		allowEmpty: true,
		maxLength: 255,
		env: ['SMTP_FROM']
	},
	{
		key: 'config.mail.from_name',
		group: 'smtp',
		type: 'string',
		defaultValue: 'ozfortress bans',
		description: 'From display name for outgoing mail.',
		allowEmpty: true,
		maxLength: 128,
		env: ['SMTP_FROM_NAME']
	},
	{
		key: 'api.cache_ttl_seconds',
		group: 'api',
		type: 'integer',
		defaultValue: '30',
		description: 'Public check API Redis cache TTL in seconds.',
		min: 0,
		max: 86_400,
		env: ['API_CACHE_TTL_SECONDS']
	},
	{
		key: 'api.rate_limit_per_minute',
		group: 'api',
		type: 'integer',
		defaultValue: '600',
		description: 'Public check API per-client-IP rate limit per minute.',
		min: 1,
		max: 100_000,
		env: ['API_RATE_LIMIT_PER_MINUTE']
	}
];

/** Legacy settings keys that alias a canonical key. */
export const SETTING_ALIASES: Readonly<Record<string, SettingKey>> = {
	'template.title': 'site.title',
	'config.timezone': 'site.timezone'
};

/** Legacy defaults for the mirrored alias rows (same as canonical defaults). */
export const SETTING_ALIAS_DEFAULTS: Readonly<Record<string, string>> = {
	'template.title': 'ozfortress bans',
	'config.timezone': 'Australia/Sydney'
};

const DEFINITIONS_BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
	SETTING_DEFINITIONS.map((definition) => [definition.key, definition])
);

export function getSettingDefinition(key: string): SettingDefinition {
	const canonical = SETTING_ALIASES[key] ?? key;
	const definition = DEFINITIONS_BY_KEY.get(canonical);
	if (!definition) {
		throw new ConfigError('settings.unknown_key', `Unknown setting key: ${key}`, {
			status: 400,
			details: { key }
		});
	}
	return definition;
}

export function isCanonicalSettingKey(key: string): key is SettingKey {
	return DEFINITIONS_BY_KEY.has(key);
}

export function canonicalSettingKey(key: string): SettingKey {
	return getSettingDefinition(key).key;
}

export const DEFAULT_SETTINGS_STORED: Readonly<Record<SettingKey, string>> = Object.fromEntries(
	SETTING_DEFINITIONS.map((definition) => [definition.key, definition.defaultValue])
) as Record<SettingKey, string>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTEGER_PATTERN = /^-?\d+$/;

function invalid(code: string, message: string, details?: Record<string, unknown>): ConfigError {
	return new ConfigError(code, message, { status: 400, ...(details ? { details } : {}) });
}

export interface NormalizeContext {
	/** Environment variable name when normalizing an override, for safe errors. */
	envVar?: string;
	key?: string;
}

/**
 * Validate and normalize a raw value to its stored string form.
 * Throws a typed `ConfigError` without echoing secret values.
 */
export function normalizeSettingValue(
	definition: SettingDefinition,
	raw: unknown,
	context: NormalizeContext = {}
): string {
	if (context.envVar) {
		try {
			return normalizeByType(definition, raw);
		} catch (error) {
			const reason = error instanceof ConfigError ? ` (${error.code})` : '';
			// Env override errors never include the value (it may be a secret).
			throw new ConfigError(
				'settings.invalid_env_override',
				`Invalid environment override for ${definition.key} (${context.envVar})${reason}`,
				{
					status: 500,
					details: { key: context.key ?? definition.key, envVar: context.envVar }
				}
			);
		}
	}
	return normalizeByType(definition, raw);
}

function normalizeByType(definition: SettingDefinition, raw: unknown): string {
	switch (definition.type) {
		case 'string':
		case 'secret': {
			if (typeof raw !== 'string') {
				throw invalid('validation.invalid_type', `${definition.key} must be a string`);
			}
			let value = raw;
			if (definition.type === 'string') value = value.trim();
			if (value === '' && !definition.allowEmpty) {
				throw invalid('validation.required', `${definition.key} must not be blank`);
			}
			const maxLength = definition.maxLength ?? 255;
			if (value.length > maxLength) {
				throw invalid(
					'validation.too_long',
					`${definition.key} must be at most ${maxLength} characters`
				);
			}
			return value;
		}
		case 'boolean': {
			const parsed = parseBoolean(raw);
			if (parsed === null) {
				throw invalid('validation.invalid_boolean', `${definition.key} must be a boolean`);
			}
			return parsed ? '1' : '0';
		}
		case 'integer': {
			const parsed = parseInteger(raw);
			if (parsed === null) {
				throw invalid('validation.invalid_integer', `${definition.key} must be an integer`);
			}
			if (definition.allowedValues && !definition.allowedValues.includes(parsed)) {
				throw invalid(
					'validation.invalid_range',
					`${definition.key} must be one of ${definition.allowedValues.join(', ')}`
				);
			}
			if (definition.min !== undefined && parsed < definition.min) {
				throw invalid(
					'validation.invalid_range',
					`${definition.key} must be at least ${definition.min}`
				);
			}
			if (definition.max !== undefined && parsed > definition.max) {
				throw invalid(
					'validation.invalid_range',
					`${definition.key} must be at most ${definition.max}`
				);
			}
			return String(parsed);
		}
		case 'timezone': {
			if (typeof raw !== 'string') {
				throw invalid('validation.invalid_timezone', `${definition.key} must be an IANA timezone name`);
			}
			const value = raw.trim();
			if (value === '' || value.length > (definition.maxLength ?? 64)) {
				throw invalid('validation.invalid_timezone', `${definition.key} must be an IANA timezone name`);
			}
			try {
				new Intl.DateTimeFormat('en-AU', { timeZone: value }).format(new Date(0));
			} catch {
				throw invalid('validation.invalid_timezone', `${definition.key} is not a valid IANA timezone`);
			}
			return value;
		}
		case 'email': {
			if (typeof raw !== 'string') {
				throw invalid('validation.invalid_email', `${definition.key} must be an email address`);
			}
			const value = raw.trim();
			if (value === '') {
				if (definition.allowEmpty) return '';
				throw invalid('validation.invalid_email', `${definition.key} must be an email address`);
			}
			if (value.length > (definition.maxLength ?? 255) || !EMAIL_PATTERN.test(value)) {
				throw invalid('validation.invalid_email', `${definition.key} must be a valid email address`);
			}
			return value;
		}
	}
}

export function parseBoolean(raw: unknown): boolean | null {
	if (typeof raw === 'boolean') return raw;
	if (raw === 1 || raw === 0) return raw === 1;
	if (typeof raw === 'string') {
		const value = raw.trim().toLowerCase();
		if (value === '1' || value === 'true' || value === 'on' || value === 'yes') return true;
		if (value === '0' || value === 'false' || value === 'off' || value === 'no' || value === '') {
			return value === '' ? null : false;
		}
	}
	return null;
}

export function parseInteger(raw: unknown): number | null {
	if (typeof raw === 'number') {
		return Number.isSafeInteger(raw) ? raw : null;
	}
	if (typeof raw === 'string') {
		const value = raw.trim();
		if (!INTEGER_PATTERN.test(value)) return null;
		const parsed = Number(value);
		return Number.isSafeInteger(parsed) ? parsed : null;
	}
	return null;
}

/** Convert a normalized stored string into its typed value. */
export function parseStoredSettingValue<K extends SettingKey>(
	key: K,
	stored: string
): SettingValueTypes[K] {
	const definition = getSettingDefinition(key);
	const typed = (() => {
		switch (definition.type) {
			case 'boolean':
				return stored === '1';
			case 'integer':
				return Number(stored);
			default:
				return stored;
		}
	})();
	return typed as SettingValueTypes[K];
}

/**
 * Legacy `bans.customreasons` labels and the duration presets derived from
 * them (30-day months, 360-day years per docs/data-migration.md). Permanent is
 * a ban-form mode and never becomes a duration_presets row.
 */
export const DEFAULT_BAN_REASON_LABELS: readonly string[] = [
	'3-Month OZF Ban',
	'6-Month OZF Ban',
	'1-Year OZF Ban',
	'2-Year OZF Ban',
	'3-Year OZF Ban',
	'4-Year OZF Ban',
	'5-Year OZF Ban',
	'Permanent OZF Ban'
];

export interface DurationPresetSeed {
	name: string;
	label: string;
	lengthSeconds: number;
}

export const DEFAULT_DURATION_PRESETS: readonly DurationPresetSeed[] = [
	{ name: '3m', label: '3 months', lengthSeconds: 7_776_000 },
	{ name: '6m', label: '6 months', lengthSeconds: 15_552_000 },
	{ name: '1y', label: '1 year', lengthSeconds: 31_104_000 },
	{ name: '2y', label: '2 years', lengthSeconds: 62_208_000 },
	{ name: '3y', label: '3 years', lengthSeconds: 93_312_000 },
	{ name: '4y', label: '4 years', lengthSeconds: 124_416_000 },
	{ name: '5y', label: '5 years', lengthSeconds: 155_520_000 }
];

export const MONTH_SECONDS = 30 * 86_400;
export const YEAR_SECONDS = 360 * 86_400;
