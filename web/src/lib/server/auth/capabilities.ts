import { ConfigError } from '../errors';

/**
 * Capability catalog and the mapping from legacy Sourcebans++ web permission
 * bitmasks (unsigned 32-bit, including negative signed masks) to capabilities.
 *
 * The legacy on-disk representation is a signed 32-bit integer column
 * (`extraflags` / `flags`). Bit 31 (`ADMIN_UNBAN_GROUP_BANS`) therefore shows
 * up as a negative number, and `-1` means all 32 bits are set. Owner can come
 * from the `ADMIN_OWNER` bit (0x1000000) or from the legacy sentinel
 * `gid = -1`. `aid = 0` is the CONSOLE row and is never an admin identity.
 *
 * Server groups and mod permissions are intentionally not mapped: those
 * features are excluded from this suite. Known-but-excluded and unknown bits
 * are ignored (grace) and reported so the importer can record anomalies.
 */

export type CapabilityGroup = 'admins' | 'bans' | 'reports' | 'groups' | 'settings' | 'steam' | 'owner';

export interface CapabilityDefinition {
	id: string;
	label: string;
	group: CapabilityGroup;
	/** False for the synthetic `owner` marker that is only derived. */
	assignable: boolean;
}

export const OWNER_CAPABILITY = 'owner';
export const OWNER_BIT = 0x1000000; // 16777216
export const ALL_WEB_MASK = 4294966783; // 0xfffffdff

export const CAPABILITY_CATALOG: readonly CapabilityDefinition[] = [
	{ id: 'admin.view', label: 'View admins', group: 'admins', assignable: true },
	{ id: 'admin.create', label: 'Add admins', group: 'admins', assignable: true },
	{ id: 'admin.edit', label: 'Edit admins', group: 'admins', assignable: true },
	{ id: 'admin.delete', label: 'Delete admins', group: 'admins', assignable: true },
	{ id: 'ban.create', label: 'Add bans and comms', group: 'bans', assignable: true },
	{ id: 'ban.edit.own', label: 'Edit own bans', group: 'bans', assignable: true },
	{ id: 'ban.edit.group', label: 'Edit group bans', group: 'bans', assignable: true },
	{ id: 'ban.edit.all', label: 'Edit all bans', group: 'bans', assignable: true },
	{ id: 'ban.delete', label: 'Delete bans', group: 'bans', assignable: true },
	{ id: 'ban.unban.any', label: 'Unban all bans', group: 'bans', assignable: true },
	{ id: 'ban.unban.own', label: 'Unban own bans', group: 'bans', assignable: true },
	{ id: 'ban.unban.group', label: 'Unban group bans', group: 'bans', assignable: true },
	{ id: 'ban.import', label: 'Import bans', group: 'bans', assignable: true },
	{ id: 'comm.create', label: 'Add comms blocks', group: 'bans', assignable: true },
	{ id: 'protest.manage', label: 'Manage protests', group: 'reports', assignable: true },
	{ id: 'submission.manage', label: 'Manage submissions', group: 'reports', assignable: true },
	{ id: 'group.view', label: 'View groups', group: 'groups', assignable: true },
	{ id: 'group.create', label: 'Add groups', group: 'groups', assignable: true },
	{ id: 'group.edit', label: 'Edit groups', group: 'groups', assignable: true },
	{ id: 'group.delete', label: 'Delete groups', group: 'groups', assignable: true },
	{ id: 'settings.manage', label: 'Manage settings', group: 'settings', assignable: true },
	{ id: 'notify.submissions', label: 'Submission notifications', group: 'reports', assignable: true },
	{ id: 'notify.protests', label: 'Protest notifications', group: 'reports', assignable: true },
	{ id: 'steam.helpers', label: 'Steam group/friend helpers', group: 'steam', assignable: true },
	{ id: OWNER_CAPABILITY, label: 'Owner', group: 'owner', assignable: false }
];

const CAPABILITY_BY_ID = new Map(CAPABILITY_CATALOG.map((entry) => [entry.id, entry]));

export const ALL_ASSIGNABLE_CAPABILITIES: readonly string[] = CAPABILITY_CATALOG.filter(
	(entry) => entry.assignable
).map((entry) => entry.id);

export const ALL_CAPABILITY_IDS: readonly string[] = CAPABILITY_CATALOG.map((entry) => entry.id);

export function isKnownCapability(capability: unknown): capability is string {
	return typeof capability === 'string' && CAPABILITY_BY_ID.has(capability);
}

export function isAssignableCapability(capability: unknown): capability is string {
	return typeof capability === 'string' && CAPABILITY_BY_ID.get(capability)?.assignable === true;
}

export function getCapabilityDefinition(capability: string): CapabilityDefinition | undefined {
	return CAPABILITY_BY_ID.get(capability);
}

export interface CapabilityGroupListing {
	key: CapabilityGroup;
	label: string;
	capabilities: Array<{ id: string; label: string }>;
}

/** Display order for the account page / admin navigation. */
export function listCapabilityGroups(): CapabilityGroupListing[] {
	const order: Array<{ key: CapabilityGroup; label: string }> = [
		{ key: 'bans', label: 'Bans' },
		{ key: 'reports', label: 'Reports' },
		{ key: 'admins', label: 'Admins' },
		{ key: 'groups', label: 'Groups' },
		{ key: 'settings', label: 'Settings' },
		{ key: 'steam', label: 'Steam helpers' },
		{ key: 'owner', label: 'Owner' }
	];
	return order.map(({ key, label }) => ({
		key,
		label,
		capabilities: CAPABILITY_CATALOG.filter((entry) => entry.group === key).map((entry) => ({
			id: entry.id,
			label: entry.label
		}))
	}));
}

export type LegacyFlagDisposition = 'mapped' | 'excluded' | 'owner' | 'meta';

export interface LegacyWebFlag {
	name: string;
	bit: number;
	capabilities: readonly string[];
	disposition: LegacyFlagDisposition;
}

/**
 * The 32 flags from the imported Sourcebans++ `configs/permissions/web.json`.
 * `ALL_WEB` is the meta-bucket, not an individual bit.
 */
export const LEGACY_WEB_FLAGS: readonly LegacyWebFlag[] = [
	{ name: 'ADMIN_LIST_ADMINS', bit: 1, capabilities: ['admin.view'], disposition: 'mapped' },
	{ name: 'ADMIN_ADD_ADMINS', bit: 2, capabilities: ['admin.create'], disposition: 'mapped' },
	{ name: 'ADMIN_EDIT_ADMINS', bit: 4, capabilities: ['admin.edit'], disposition: 'mapped' },
	{ name: 'ADMIN_DELETE_ADMINS', bit: 8, capabilities: ['admin.delete'], disposition: 'mapped' },
	{ name: 'ADMIN_LIST_SERVERS', bit: 16, capabilities: [], disposition: 'excluded' },
	{ name: 'ADMIN_ADD_SERVER', bit: 32, capabilities: [], disposition: 'excluded' },
	{ name: 'ADMIN_EDIT_SERVERS', bit: 64, capabilities: [], disposition: 'excluded' },
	{ name: 'ADMIN_DELETE_SERVERS', bit: 128, capabilities: [], disposition: 'excluded' },
	{
		name: 'ADMIN_ADD_BAN',
		bit: 256,
		capabilities: ['ban.create', 'comm.create', 'ban.import', 'steam.helpers'],
		disposition: 'mapped'
	},
	{ name: 'ADMIN_EDIT_OWN_BANS', bit: 1024, capabilities: ['ban.edit.own'], disposition: 'mapped' },
	{ name: 'ADMIN_EDIT_GROUP_BANS', bit: 2048, capabilities: ['ban.edit.group'], disposition: 'mapped' },
	{ name: 'ADMIN_EDIT_ALL_BANS', bit: 4096, capabilities: ['ban.edit.all'], disposition: 'mapped' },
	{ name: 'ADMIN_BAN_PROTESTS', bit: 8192, capabilities: ['protest.manage'], disposition: 'mapped' },
	{ name: 'ADMIN_BAN_SUBMISSIONS', bit: 16384, capabilities: ['submission.manage'], disposition: 'mapped' },
	{ name: 'ADMIN_LIST_GROUPS', bit: 32768, capabilities: ['group.view'], disposition: 'mapped' },
	{ name: 'ADMIN_ADD_GROUP', bit: 65536, capabilities: ['group.create'], disposition: 'mapped' },
	{ name: 'ADMIN_EDIT_GROUPS', bit: 131072, capabilities: ['group.edit'], disposition: 'mapped' },
	{ name: 'ADMIN_DELETE_GROUPS', bit: 262144, capabilities: ['group.delete'], disposition: 'mapped' },
	{ name: 'ADMIN_WEB_SETTINGS', bit: 524288, capabilities: ['settings.manage'], disposition: 'mapped' },
	{ name: 'ADMIN_LIST_MODS', bit: 1048576, capabilities: [], disposition: 'excluded' },
	{ name: 'ADMIN_ADD_MODS', bit: 2097152, capabilities: [], disposition: 'excluded' },
	{ name: 'ADMIN_EDIT_MODS', bit: 4194304, capabilities: [], disposition: 'excluded' },
	{ name: 'ADMIN_DELETE_MODS', bit: 8388608, capabilities: [], disposition: 'excluded' },
	{ name: 'ADMIN_OWNER', bit: OWNER_BIT, capabilities: [], disposition: 'owner' },
	{ name: 'ADMIN_DELETE_BAN', bit: 33554432, capabilities: ['ban.delete'], disposition: 'mapped' },
	{ name: 'ADMIN_UNBAN', bit: 67108864, capabilities: ['ban.unban.any'], disposition: 'mapped' },
	{ name: 'ADMIN_BAN_IMPORT', bit: 134217728, capabilities: ['ban.import'], disposition: 'mapped' },
	{ name: 'ADMIN_NOTIFY_SUB', bit: 268435456, capabilities: ['notify.submissions'], disposition: 'mapped' },
	{ name: 'ADMIN_NOTIFY_PROTEST', bit: 536870912, capabilities: ['notify.protests'], disposition: 'mapped' },
	{ name: 'ADMIN_UNBAN_OWN_BANS', bit: 1073741824, capabilities: ['ban.unban.own'], disposition: 'mapped' },
	{ name: 'ADMIN_UNBAN_GROUP_BANS', bit: 2147483648, capabilities: ['ban.unban.group'], disposition: 'mapped' },
	{ name: 'ALL_WEB', bit: ALL_WEB_MASK, capabilities: [], disposition: 'meta' }
];

const FLAG_BY_BIT = new Map<number, LegacyWebFlag>();
for (const flag of LEGACY_WEB_FLAGS) {
	if (flag.disposition === 'meta') continue;
	// All single-bit flags are powers of two; ALL_WEB is a mask.
	if (flag.bit > 0 && (flag.bit & (flag.bit - 1)) === 0) {
		FLAG_BY_BIT.set(flag.bit, flag);
	}
}

/** Normalize a signed/unsigned/string legacy mask to a 32-bit unsigned number. */
export function normalizeLegacyMask(mask: number | bigint | string): number {
	let value: bigint;
	if (typeof mask === 'bigint') {
		value = mask;
	} else if (typeof mask === 'number') {
		if (!Number.isFinite(mask) || !Number.isInteger(mask)) {
			throw new ConfigError('permissions.invalid_mask', 'Permission mask must be a 32-bit integer', {
				status: 400
			});
		}
		value = BigInt(mask);
	} else if (typeof mask === 'string') {
		const trimmed = mask.trim();
		if (!/^-?\d+$/.test(trimmed)) {
			throw new ConfigError('permissions.invalid_mask', 'Permission mask must be an integer', {
				status: 400
			});
		}
		value = BigInt(trimmed);
	} else {
		throw new ConfigError('permissions.invalid_mask', 'Permission mask must be an integer', {
			status: 400
		});
	}
	if (value < -(2n ** 31n) || value > 2n ** 32n - 1n) {
		throw new ConfigError('permissions.invalid_mask', 'Permission mask must fit in 32 bits', {
			status: 400
		});
	}
	return Number(BigInt.asUintN(32, value));
}

export type LegacyPermissionAnomalyCode =
	| 'console_admin_skipped'
	| 'owner_derived'
	| 'unknown_permission_bits'
	| 'excluded_permission_bits';

export interface LegacyPermissionAnomaly {
	code: LegacyPermissionAnomalyCode;
	bits?: number[];
	source?: 'flag' | 'gid';
}

export interface LegacyPermissionMapping {
	/** Unsigned 32-bit normalized mask. */
	mask: number;
	isOwner: boolean;
	ownerSources: Array<'flag' | 'gid'>;
	/** Effective capabilities (owner expands to every assignable capability). */
	capabilities: string[];
	/** Capabilities mapped directly from the mask bits without owner expansion. */
	mappedCapabilities: string[];
	excludedBits: number[];
	unknownBits: number[];
	unknownBitPositions: number[];
	anomalies: LegacyPermissionAnomaly[];
	/** Set when `aid <= 0` (CONSOLE row) and the row must not be an admin. */
	skipped: 'console' | null;
}

export interface MapLegacyFlagsOptions {
	aid?: number;
	gid?: number;
}

function bitValues(bits: number[]): number[] {
	return bits.map((position) => 2 ** position);
}

/**
 * Map legacy web permission flags to capabilities. Unknown/excluded bits are
 * ignored (grace) and reported; negative masks are interpreted as unsigned
 * 32-bit values; `participant` owner bit and `gid = -1` both derive owner.
 */
export function mapLegacyWebFlags(
	mask: number | bigint | string,
	options: MapLegacyFlagsOptions = {}
): LegacyPermissionMapping {
	const normalized = normalizeLegacyMask(mask);
	const skipped = options.aid !== undefined && options.aid <= 0 ? 'console' : null;
	const anomalies: LegacyPermissionAnomaly[] = [];

	const mapped = new Set<string>();
	const excludedPositions: number[] = [];
	const unknownPositions: number[] = [];

	for (let bit = 0; bit < 32; bit += 1) {
		const bitValue = 2 ** bit;
		if ((normalized & bitValue) === 0) continue;
		const flag = FLAG_BY_BIT.get(bitValue);
		if (!flag) {
			unknownPositions.push(bit);
			continue;
		}
		if (flag.disposition === 'owner') continue;
		if (flag.disposition === 'excluded') {
			excludedPositions.push(bit);
			continue;
		}
		for (const capability of flag.capabilities) mapped.add(capability);
	}

	const ownerSources: Array<'flag' | 'gid'> = [];
	if ((normalized & OWNER_BIT) !== 0) ownerSources.push('flag');
	if (options.gid === -1) ownerSources.push('gid');
	const isOwner = ownerSources.length > 0;

	if (skipped === 'console') {
		anomalies.push({ code: 'console_admin_skipped' });
		return {
			mask: normalized,
			isOwner: false,
			ownerSources: [],
			capabilities: [],
			mappedCapabilities: [],
			excludedBits: bitValues(excludedPositions),
			unknownBits: bitValues(unknownPositions),
			unknownBitPositions: unknownPositions,
			anomalies,
			skipped
		};
	}

	if (unknownPositions.length > 0) {
		anomalies.push({
			code: 'unknown_permission_bits',
			bits: bitValues(unknownPositions)
		});
	}
	if (excludedPositions.length > 0) {
		anomalies.push({
			code: 'excluded_permission_bits',
			bits: bitValues(excludedPositions)
		});
	}
	if (isOwner) {
		anomalies.push({ code: 'owner_derived', source: ownerSources[0] });
	}

	const mappedCapabilities = [...mapped].sort();
	let capabilities: string[];
	if (isOwner) {
		capabilities = [...ALL_ASSIGNABLE_CAPABILITIES, OWNER_CAPABILITY].sort();
	} else {
		capabilities = mappedCapabilities;
	}

	return {
		mask: normalized,
		isOwner,
		ownerSources,
		capabilities,
		mappedCapabilities,
		excludedBits: bitValues(excludedPositions),
		unknownBits: bitValues(unknownPositions),
		unknownBitPositions: unknownPositions,
		anomalies,
		skipped
	};
}

export interface LegacyAdminAccessInput {
	aid?: number;
	extraflags: number | bigint | string;
	gid?: number;
	groupFlags?: ReadonlyArray<number | bigint | string>;
}

/**
 * Resolve a legacy admin row (`extraflags`, `gid`, optional web group flags)
 * into effective capabilities. Legacy effective flags are the OR of the
 * admin's direct flags and the web group flags; `gid = -1` means owner.
 */
export function resolveLegacyAdminAccess(input: LegacyAdminAccessInput): LegacyPermissionMapping {
	if (input.aid !== undefined && input.aid <= 0) {
		return mapLegacyWebFlags(input.extraflags, { aid: input.aid });
	}
	let combined = normalizeLegacyMask(input.extraflags);
	for (const groupMask of input.groupFlags ?? []) {
		combined = Number(BigInt.asUintN(32, BigInt(combined) | BigInt(normalizeLegacyMask(groupMask))));
	}
	return mapLegacyWebFlags(combined, { aid: input.aid, gid: input.gid });
}

export function normalizeStoredCapabilities(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const set = new Set<string>();
	for (const value of raw) {
		if (isAssignableCapability(value)) set.add(value.trim());
	}
	return [...set].sort();
}

export interface GroupCapabilityInput {
	capabilities: unknown;
	isOwner?: boolean;
}

export interface EffectivePermissionSet {
	isOwner: boolean;
	capabilities: string[];
}

/**
 * Effective capabilities are the union of direct capabilities and every group
 * the admin belongs to. Owner (admin row, group flag, or legacy owner marker)
 * grants every included capability. Unknown/removed capabilities are ignored.
 */
export function mergeEffectiveCapabilities(input: {
	directCapabilities?: unknown;
	isOwner?: boolean;
	groups?: ReadonlyArray<GroupCapabilityInput>;
}): EffectivePermissionSet {
	const granted = new Set<string>(normalizeStoredCapabilities(input.directCapabilities));
	let isOwner = input.isOwner === true;
	for (const group of input.groups ?? []) {
		if (group.isOwner === true) isOwner = true;
		for (const capability of normalizeStoredCapabilities(group.capabilities)) {
			granted.add(capability);
		}
	}
	if (isOwner) {
		return {
			isOwner: true,
			capabilities: [...ALL_ASSIGNABLE_CAPABILITIES, OWNER_CAPABILITY].sort()
		};
	}
	return { isOwner: false, capabilities: [...granted].sort() };
}

export interface CapabilitySubject {
	capabilities?: readonly string[] | null;
	isOwner?: boolean | null;
}

/**
 * Check a capability against an actor. Unknown capability names always deny,
 * even for owners (guards against typos and accidental pseudo-capabilities).
 * Missing capabilities deny explicitly.
 */
export function hasCapability(subject: CapabilitySubject | null | undefined, capability: string): boolean {
	if (!subject) return false;
	if (!isKnownCapability(capability)) return false;
	if (subject.isOwner === true) return true;
	return Array.isArray(subject.capabilities) && subject.capabilities.includes(capability);
}

export function requireCapability(subject: CapabilitySubject | null | undefined, capability: string): void {
	if (hasCapability(subject, capability)) return;
	throw new ConfigError('auth.forbidden', `Missing required capability: ${capability}`, {
		status: 403,
		details: { capability }
	});
}

/** Return only the catalog capabilities an actor effectively holds. */
export function effectiveCapabilityList(subject: CapabilitySubject | null | undefined): string[] {
	if (!subject) return [];
	if (subject.isOwner === true) {
		return [...ALL_ASSIGNABLE_CAPABILITIES, OWNER_CAPABILITY].sort();
	}
	const set = new Set<string>();
	for (const capability of subject.capabilities ?? []) {
		if (isKnownCapability(capability)) set.add(capability);
	}
	return [...set].sort();
}
