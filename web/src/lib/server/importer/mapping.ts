import { parseLegacyCustomReasons } from '../reasons/legacy';

/**
 * Pure legacy mapping rules for the Sourcebans++ importer. Everything here is
 * deterministic and side-effect free so the rules can be unit-tested without a
 * database.
 */

export function asString(value: unknown): string {
	if (value === null || value === undefined) return '';
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'bigint') return String(value);
	if (Buffer.isBuffer(value)) return value.toString('utf8');
	return String(value);
}

export function asNullableString(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	const text = asString(value);
	return text === '' ? null : text;
}

export function asNumber(value: unknown, fallback = 0): number {
	if (value === null || value === undefined || value === '') return fallback;
	const parsed = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

export function toUnsigned32(value: unknown): number {
	return asNumber(value, 0) >>> 0;
}

export function unixSecondsToDate(seconds: number): Date {
	return new Date(seconds * 1000);
}

export function timestampToIso(seconds: number): string {
	return unixSecondsToDate(seconds).toISOString();
}

/** Legacy timestamps before 2000 or after 2099 are imported and flagged. */
export function isSuspiciousTimestamp(seconds: number): boolean {
	if (!Number.isFinite(seconds)) return true;
	return seconds < 946_684_800 || seconds > 4_102_444_800;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' '
};

/**
 * Decode HTML entities exactly once. Unknown entities are left untouched.
 */
export function decodeHtmlEntities(input: string): { value: string; changed: boolean } {
	if (!input.includes('&')) return { value: input, changed: false };
	const decoded = input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body: string) => {
		if (body.startsWith('#x') || body.startsWith('#X')) {
			const code = Number.parseInt(body.slice(2), 16);
			if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
				try {
					return String.fromCodePoint(code);
				} catch {
					return match;
				}
			}
			return match;
		}
		if (body.startsWith('#')) {
			const code = Number.parseInt(body.slice(1), 10);
			if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
				try {
					return String.fromCodePoint(code);
				} catch {
					return match;
				}
			}
			return match;
		}
		const named = NAMED_ENTITIES[body.toLowerCase()];
		return named ?? match;
	});
	return { value: decoded, changed: decoded !== input };
}

// ---------------------------------------------------------------------------
// Sourcebans++ web permission flags (web/configs/permissions/web.json)
// ---------------------------------------------------------------------------

interface PermissionFlag {
	name: string;
	bit: number;
	capabilities: readonly string[];
}

export const OWNER_BIT = 0x0100_0000;

/**
 * Server (0x10..0x80) and mod (0x100000..0x800000) flags are known legacy
 * flags but deliberately excluded; they count as unknown/unmapped bits so the
 * importer reports them instead of silently dropping them.
 */
const PERMISSION_FLAGS: readonly PermissionFlag[] = [
	{ name: 'ADMIN_LIST_ADMINS', bit: 0x1, capabilities: ['admin.view'] },
	{ name: 'ADMIN_ADD_ADMINS', bit: 0x2, capabilities: ['admin.create'] },
	{ name: 'ADMIN_EDIT_ADMINS', bit: 0x4, capabilities: ['admin.edit'] },
	{ name: 'ADMIN_DELETE_ADMINS', bit: 0x8, capabilities: ['admin.delete'] },
	{ name: 'ADMIN_ADD_BAN', bit: 0x100, capabilities: ['ban.create', 'comm.create', 'ban.import'] },
	{ name: 'ADMIN_EDIT_OWN_BANS', bit: 0x400, capabilities: ['ban.edit.own'] },
	{ name: 'ADMIN_EDIT_GROUP_BANS', bit: 0x800, capabilities: ['ban.edit.group'] },
	{ name: 'ADMIN_EDIT_ALL_BANS', bit: 0x1000, capabilities: ['ban.edit.all'] },
	{ name: 'ADMIN_BAN_PROTESTS', bit: 0x2000, capabilities: ['protest.manage'] },
	{ name: 'ADMIN_BAN_SUBMISSIONS', bit: 0x4000, capabilities: ['submission.manage'] },
	{ name: 'ADMIN_LIST_GROUPS', bit: 0x8000, capabilities: ['group.view'] },
	{ name: 'ADMIN_ADD_GROUP', bit: 0x1_0000, capabilities: ['group.create'] },
	{ name: 'ADMIN_EDIT_GROUPS', bit: 0x2_0000, capabilities: ['group.edit'] },
	{ name: 'ADMIN_DELETE_GROUPS', bit: 0x4_0000, capabilities: ['group.delete'] },
	{ name: 'ADMIN_WEB_SETTINGS', bit: 0x8_0000, capabilities: ['settings.manage'] },
	{ name: 'ADMIN_NOTIFY_SUB', bit: 0x1000_0000, capabilities: ['notify.submissions'] },
	{ name: 'ADMIN_NOTIFY_PROTEST', bit: 0x2000_0000, capabilities: ['notify.protests'] },
	{ name: 'ADMIN_DELETE_BAN', bit: 0x200_0000, capabilities: ['ban.delete'] },
	{ name: 'ADMIN_UNBAN', bit: 0x400_0000, capabilities: ['ban.unban.any'] },
	{ name: 'ADMIN_BAN_IMPORT', bit: 0x800_0000, capabilities: ['ban.import'] },
	{ name: 'ADMIN_UNBAN_OWN_BANS', bit: 0x4000_0000, capabilities: ['ban.unban.own'] },
	{ name: 'ADMIN_UNBAN_GROUP_BANS', bit: 0x8000_0000, capabilities: ['ban.unban.group'] }
];

export const UNMAPPED_KNOWN_BITS: readonly number[] = [
	0x10, 0x20, 0x40, 0x80, // server flags
	0x10_0000, 0x20_0000, 0x40_0000, 0x80_0000 // mod flags
];

const IMPLEMENTED_BITS = PERMISSION_FLAGS.reduce((mask, flag) => (mask | flag.bit) >>> 0, 0);

export interface PermissionMapping {
	capabilities: string[];
	ownerBit: boolean;
	ownerFromGid: boolean;
	isOwner: boolean;
	unknownBits: number[];
	unknownMask: number;
}

export function mapLegacyPermissions(maskValue: unknown, gid?: number): PermissionMapping {
	const mask = toUnsigned32(maskValue);
	const capabilities: string[] = [];
	const seen = new Set<string>();

	for (const flag of PERMISSION_FLAGS) {
		if ((mask & flag.bit) !== 0) {
			for (const capability of flag.capabilities) {
				if (!seen.has(capability)) {
					seen.add(capability);
					capabilities.push(capability);
				}
			}
		}
	}

	const ownerBit = (mask & OWNER_BIT) !== 0;
	const ownerFromGid = gid === -1;
	const unknownMask = (mask & ~(IMPLEMENTED_BITS | OWNER_BIT)) >>> 0;
	const unknownBits: number[] = [];
	for (let bit = 0; bit < 32; bit += 1) {
		const value = (1 << bit) >>> 0;
		if ((unknownMask & value) !== 0) unknownBits.push(value);
	}

	return {
		capabilities,
		ownerBit,
		ownerFromGid,
		isOwner: ownerBit || ownerFromGid,
		unknownBits,
		unknownMask
	};
}

/** All included web capabilities granted to an owner (owner bit + all mapped bits). */
export const ALL_MAPPED_CAPABILITIES: readonly string[] = Array.from(
	new Set(PERMISSION_FLAGS.flatMap((flag) => flag.capabilities))
);

// ---------------------------------------------------------------------------
// Legacy reason labels
// ---------------------------------------------------------------------------

export interface ParsedLegacyReasons {
	labels: string[];
	format: 'php-serialized' | 'lines';
}

/**
 * Legacy `bans.customreasons` is normally a PHP-serialized array in the dump,
 * while synthetic/legacy exports can be newline-separated labels. Support both
 * without discarding any label silently.
 */
export function parseLegacyReasonSetting(raw: string): ParsedLegacyReasons | null {
	const trimmed = raw.trim();
	if (trimmed === '') return null;
	if (trimmed.startsWith('a:')) {
		try {
			return { labels: parseLegacyCustomReasons(trimmed), format: 'php-serialized' };
		} catch {
			// Fall through to line parsing so a malformed serialization is still
			// visible as labels rather than silently dropped.
		}
	}
	const labels = trimmed
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '');
	return { labels, format: 'lines' };
}

// ---------------------------------------------------------------------------
// Ban/comms timing and permanent sentinel rules
// ---------------------------------------------------------------------------

export interface LegacyTimingInput {
	created: number;
	ends: number;
	length: number;
}

export interface MappedTiming {
	createdAt: Date;
	createdSeconds: number;
	isPermanent: boolean;
	endsAt: Date | null;
	lengthSeconds: number | null;
	rules: string[];
}

/**
 * Map Sourcebans++ `created`/`ends`/`length` Unix seconds into the clean
 * schema's strict permanent/timed shape.
 *
 * Legacy permanent rows normally carry `length = 0` with `ends = 0` (or
 * `ends = created`); both sentinel shapes become `is_permanent = 1` with null
 * ends/length. Timed rows with missing/inconsistent ends derive from
 * `created + length`; a valid stored end wins when it disagrees with length.
 */
export function mapLegacyTiming(input: LegacyTimingInput): MappedTiming {
	const created = asNumber(input.created, 0);
	const ends = asNumber(input.ends, 0);
	const length = asNumber(input.length, 0);
	const createdAt = unixSecondsToDate(created);
	const rules: string[] = [];

	if (length > 0) {
		if (ends > created) {
			if (ends !== created + length) rules.push('length_ends_mismatch');
			return {
				createdAt,
				createdSeconds: created,
				isPermanent: false,
				endsAt: unixSecondsToDate(ends),
				lengthSeconds: length,
				rules
			};
		}
		rules.push('length_ends_mismatch');
		return {
			createdAt,
			createdSeconds: created,
			isPermanent: false,
			endsAt: unixSecondsToDate(created + length),
			lengthSeconds: length,
			rules
		};
	}

	if (length === 0 && ends > created) {
		rules.push('length_ends_mismatch');
		const derived = ends - created;
		return {
			createdAt,
			createdSeconds: created,
			isPermanent: false,
			endsAt: unixSecondsToDate(ends),
			lengthSeconds: derived > 0 ? derived : null,
			rules
		};
	}

	if (length < 0) rules.push('length_ends_mismatch');
	rules.push('permanent_sentinel');
	return {
		createdAt,
		createdSeconds: created,
		isPermanent: true,
		endsAt: null,
		lengthSeconds: null,
		rules
	};
}

export type RemovalKind = 'unbanned' | 'deleted';

export interface LegacyRemovalInput {
	removeType: unknown;
	removedOn: unknown;
	removedBy: unknown;
	ureason: unknown;
	createdAt: Date;
}

export interface MappedRemoval {
	removedAt: Date | null;
	removalKind: RemovalKind | null;
	removedByLegacyAid: number | null;
	removalReason: string | null;
	rules: string[];
}

export function mapLegacyRemoval(input: LegacyRemovalInput): MappedRemoval {
	const type = asString(input.removeType).trim().toUpperCase();
	const removedOn = asNumber(input.removedOn, 0);
	const removedByAid = asNumber(input.removedBy, 0);
	const hasActor = removedByAid > 0;
	const hasTimestamp = removedOn > 0;
	const rawReason = asString(input.ureason);
	const decoded = decodeHtmlEntities(rawReason);
	const rules: string[] = [];
	if (decoded.changed) rules.push('normalized_entities');

	let removedAt: Date | null = null;
	let removalKind: RemovalKind | null = null;
	let removedByLegacyAid: number | null = null;
	let removalReason: string | null = null;

	if (type === 'U' || type === 'D') {
		removalKind = type === 'U' ? 'unbanned' : 'deleted';
		if (hasTimestamp) {
			removedAt = unixSecondsToDate(removedOn);
		} else {
			rules.push('removal_metadata_mismatch');
			removedAt = input.createdAt;
		}
		removedByLegacyAid = hasActor ? removedByAid : null;
		removalReason = decoded.value === '' ? null : decoded.value;
		return { removedAt, removalKind, removedByLegacyAid, removalReason, rules };
	}

	if (type === 'E' || type === '') {
		if (hasTimestamp || hasActor) {
			rules.push('removal_metadata_mismatch');
			removalKind = 'unbanned';
			removedAt = hasTimestamp ? unixSecondsToDate(removedOn) : input.createdAt;
			removedByLegacyAid = hasActor ? removedByAid : null;
			removalReason = decoded.value === '' ? null : decoded.value;
			return { removedAt, removalKind, removedByLegacyAid, removalReason, rules };
		}
		return { removedAt: null, removalKind: null, removedByLegacyAid: null, removalReason: null, rules };
	}

	// Unknown removal type: import as not removed, flag for review.
	rules.push('unknown_remove_type');
	return {
		removedAt: null,
		removalKind: null,
		removedByLegacyAid: null,
		removalReason: decoded.value === '' ? null : decoded.value,
		rules
	};
}

/** Source label for legacy sid values without copying server connection data. */
export function legacyServerLabel(sidValue: unknown): string | null {
	const sid = asNumber(sidValue, 0);
	if (sid <= 0) return null;
	return `legacy-server-${sid}`;
}

/** Settings keys that are deliberately archive-only or excluded. */
export const LEGACY_ARCHIVE_ONLY_SETTINGS = new Set([
	'config.version',
	'config.theme',
	'dash.lognopopup',
	'config.enableadminrehashing',
	'telemetry.enabled',
	'telemetry.last_ping',
	'telemetry.instance_id',
	'telemetry.endpoint'
]);

export const LEGACY_EXCLUDED_SETTINGS = new Set(['config.enablekickit']);

const SECRET_SETTING_PATTERN = /(pass(word)?|secret|token|api[_-]?key|webhook|instance_id|private[_-]?key)/i;

export function isSecretSettingKey(key: string): boolean {
	return SECRET_SETTING_PATTERN.test(key);
}

export function redactErrorSummary(error: unknown): string {
	const raw = error instanceof Error ? error.message : String(error);
	const redacted = raw
		.replace(/mysql:\/\/[^\s"'`]+/gi, 'mysql://<redacted>')
		.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<redacted-email>')
		.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<redacted-ip>')
		.replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, '<redacted-hash>')
		.replace(/https?:\/\/[^\s"'`]+/gi, '<redacted-url>');
	return redacted.slice(0, 900);
}
