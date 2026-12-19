import { describe, expect, it } from 'vitest';
import {
	ALL_ASSIGNABLE_CAPABILITIES,
	ALL_WEB_MASK,
	CAPABILITY_CATALOG,
	LEGACY_WEB_FLAGS,
	OWNER_BIT,
	OWNER_CAPABILITY,
	effectiveCapabilityList,
	hasCapability,
	isAssignableCapability,
	isKnownCapability,
	listCapabilityGroups,
	mapLegacyWebFlags,
	mergeEffectiveCapabilities,
	normalizeLegacyMask,
	requireCapability,
	resolveLegacyAdminAccess
} from '../../../src/lib/server/auth/capabilities';
import { ConfigError } from '../../../src/lib/server/errors';

describe('capability catalog', () => {
	it('contains the documented capability ids and no duplicate ids', () => {
		const ids = CAPABILITY_CATALOG.map((entry) => entry.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ids).toEqual(
			expect.arrayContaining([
				'admin.view',
				'admin.create',
				'admin.edit',
				'admin.delete',
				'ban.create',
				'ban.edit.own',
				'ban.edit.group',
				'ban.edit.all',
				'ban.delete',
				'ban.unban.any',
				'ban.unban.own',
				'ban.unban.group',
				'ban.import',
				'comm.create',
				'protest.manage',
				'submission.manage',
				'group.view',
				'group.create',
				'group.edit',
				'group.delete',
				'settings.manage',
				'notify.submissions',
				'notify.protests',
				'steam.helpers',
				OWNER_CAPABILITY
			])
		);
		expect(isKnownCapability('ban.create')).toBe(true);
		expect(isKnownCapability('server.register')).toBe(false);
		expect(isAssignableCapability(OWNER_CAPABILITY)).toBe(false);
		expect(effectiveCapabilityList({ capabilities: ['ban.create', 'bogus'], isOwner: false })).toEqual([
			'ban.create'
		]);
		const groups = listCapabilityGroups();
		expect(groups.map((g) => g.key)).toEqual([
			'bans',
			'reports',
			'admins',
			'groups',
			'settings',
			'steam',
			'owner'
		]);
	});
});

describe('legacy web flag mapping', () => {
	it('locks the 32 baseline flag bit values', () => {
		const byName = new Map(LEGACY_WEB_FLAGS.map((flag) => [flag.name, flag.bit]));
		expect(byName.get('ADMIN_LIST_ADMINS')).toBe(1);
		expect(byName.get('ADMIN_ADD_ADMINS')).toBe(2);
		expect(byName.get('ADMIN_EDIT_ADMINS')).toBe(4);
		expect(byName.get('ADMIN_DELETE_ADMINS')).toBe(8);
		expect(byName.get('ADMIN_ADD_BAN')).toBe(256);
		expect(byName.get('ADMIN_EDIT_OWN_BANS')).toBe(1024);
		expect(byName.get('ADMIN_EDIT_GROUP_BANS')).toBe(2048);
		expect(byName.get('ADMIN_EDIT_ALL_BANS')).toBe(4096);
		expect(byName.get('ADMIN_BAN_PROTESTS')).toBe(8192);
		expect(byName.get('ADMIN_BAN_SUBMISSIONS')).toBe(16384);
		expect(byName.get('ADMIN_OWNER')).toBe(16777216);
		expect(byName.get('ADMIN_DELETE_BAN')).toBe(33554432);
		expect(byName.get('ADMIN_UNBAN')).toBe(67108864);
		expect(byName.get('ADMIN_BAN_IMPORT')).toBe(134217728);
		expect(byName.get('ADMIN_UNBAN_OWN_BANS')).toBe(1073741824);
		expect(byName.get('ADMIN_UNBAN_GROUP_BANS')).toBe(2147483648);
		expect(byName.get('ALL_WEB')).toBe(ALL_WEB_MASK);
	});

	it('maps every mapped single-bit flag to its documented capabilities', () => {
		const expected: Record<string, string[]> = {
			ADMIN_LIST_ADMINS: ['admin.view'],
			ADMIN_ADD_ADMINS: ['admin.create'],
			ADMIN_EDIT_ADMINS: ['admin.edit'],
			ADMIN_DELETE_ADMINS: ['admin.delete'],
			ADMIN_ADD_BAN: ['ban.import', 'ban.create', 'comm.create', 'steam.helpers'],
			ADMIN_EDIT_OWN_BANS: ['ban.edit.own'],
			ADMIN_EDIT_GROUP_BANS: ['ban.edit.group'],
			ADMIN_EDIT_ALL_BANS: ['ban.edit.all'],
			ADMIN_BAN_PROTESTS: ['protest.manage'],
			ADMIN_BAN_SUBMISSIONS: ['submission.manage'],
			ADMIN_LIST_GROUPS: ['group.view'],
			ADMIN_ADD_GROUP: ['group.create'],
			ADMIN_EDIT_GROUPS: ['group.edit'],
			ADMIN_DELETE_GROUPS: ['group.delete'],
			ADMIN_WEB_SETTINGS: ['settings.manage'],
			ADMIN_DELETE_BAN: ['ban.delete'],
			ADMIN_UNBAN: ['ban.unban.any'],
			ADMIN_BAN_IMPORT: ['ban.import'],
			ADMIN_NOTIFY_SUB: ['notify.submissions'],
			ADMIN_NOTIFY_PROTEST: ['notify.protests'],
			ADMIN_UNBAN_OWN_BANS: ['ban.unban.own'],
			ADMIN_UNBAN_GROUP_BANS: ['ban.unban.group']
		};
		for (const [name, capabilities] of Object.entries(expected)) {
			const flag = LEGACY_WEB_FLAGS.find((entry) => entry.name === name)!;
			const mapping = mapLegacyWebFlags(flag.bit);
			expect(mapping.isOwner, name).toBe(false);
			expect(mapping.skipped, name).toBeNull();
			expect(mapping.mappedCapabilities, name).toEqual([...capabilities].sort());
			expect(mapping.capabilities, name).toEqual([...capabilities].sort());
			expect(mapping.unknownBits, name).toEqual([]);
			expect(mapping.excludedBits, name).toEqual([]);
		}
	});

	it('ignores excluded server and mod bits and reports them', () => {
		const serverMask = 16 | 32 | 64 | 128;
		const server = mapLegacyWebFlags(serverMask);
		expect(server.capabilities).toEqual([]);
		expect(server.excludedBits).toEqual([16, 32, 64, 128]);
		expect(server.unknownBits).toEqual([]);
		expect(server.anomalies.map((a) => a.code)).toContain('excluded_permission_bits');

		const modMask = 1048576 | 2097152 | 4194304 | 8388608;
		const mods = mapLegacyWebFlags(modMask);
		expect(mods.capabilities).toEqual([]);
		expect(mods.excludedBits).toEqual([1048576, 2097152, 4194304, 8388608]);
	});

	it('derives owner from the owner bit and from gid=-1', () => {
		const byFlag = mapLegacyWebFlags(OWNER_BIT);
		expect(byFlag.isOwner).toBe(true);
		expect(byFlag.ownerSources).toEqual(['flag']);
		expect(byFlag.capabilities).toEqual(
			[...ALL_ASSIGNABLE_CAPABILITIES, OWNER_CAPABILITY].sort()
		);
		expect(byFlag.mappedCapabilities).toEqual([]);
		expect(byFlag.anomalies).toContainEqual({ code: 'owner_derived', source: 'flag' });

		const byGid = mapLegacyWebFlags(0, { gid: -1 });
		expect(byGid.isOwner).toBe(true);
		expect(byGid.ownerSources).toEqual(['gid']);
		expect(byGid.capabilities).toContain('ban.create');

		const both = mapLegacyWebFlags(OWNER_BIT, { gid: -1 });
		expect(both.ownerSources).toEqual(['flag', 'gid']);
	});

	it('interprets negative signed masks as unsigned 32-bit values', () => {
		// -2147483392 = unsigned 0x80000100: ADMIN_ADD_BAN (256) | ADMIN_UNBAN_GROUP_BANS (2^31).
		const negative = mapLegacyWebFlags(-2147483392);
		expect(negative.mask).toBe(2147483904);
		expect(negative.isOwner).toBe(false);
		expect(negative.mappedCapabilities).toEqual(
			['ban.create', 'ban.import', 'ban.unban.group', 'comm.create', 'steam.helpers'].sort()
		);
		expect(negative.unknownBits).toEqual([]);

		const all = mapLegacyWebFlags(-1);
		expect(all.mask).toBe(4294967295);
		expect(all.isOwner).toBe(true);
		expect(all.unknownBits).toEqual([512]);
		expect(all.unknownBitPositions).toEqual([9]);
		expect(all.excludedBits).toEqual(
			[16, 32, 64, 128, 1048576, 2097152, 4194304, 8388608]
		);
		expect(all.capabilities).toEqual(
			[...ALL_ASSIGNABLE_CAPABILITIES, OWNER_CAPABILITY].sort()
		);
		expect(all.anomalies.map((a) => a.code)).toEqual(
			expect.arrayContaining(['unknown_permission_bits', 'excluded_permission_bits', 'owner_derived'])
		);
	});

	it('gracefully ignores and reports unknown bits without crashing', () => {
		const mapping = mapLegacyWebFlags(256 | 2048 | 512);
		expect(mapping.mappedCapabilities).toEqual(
			['ban.create', 'ban.edit.group', 'ban.import', 'comm.create', 'steam.helpers'].sort()
		);
		expect(mapping.unknownBits).toEqual([512]);
		expect(mapping.unknownBitPositions).toEqual([9]);
		expect(mapping.anomalies).toContainEqual({ code: 'unknown_permission_bits', bits: [512] });
	});

	it('skips the CONSOLE row (aid 0) and rejects malformed masks', () => {
		const consoleMapping = mapLegacyWebFlags(-1, { aid: 0, gid: -1 });
		expect(consoleMapping.skipped).toBe('console');
		expect(consoleMapping.isOwner).toBe(false);
		expect(consoleMapping.capabilities).toEqual([]);
		expect(consoleMapping.anomalies).toEqual([{ code: 'console_admin_skipped' }]);

		expect(() => normalizeLegacyMask('not-a-number')).toThrow(ConfigError);
		expect(() => normalizeLegacyMask(2 ** 32)).toThrow(ConfigError);
		expect(() => normalizeLegacyMask(1.5)).toThrow(ConfigError);
		expect(normalizeLegacyMask('-1')).toBe(4294967295);
		expect(normalizeLegacyMask('4294966783')).toBe(ALL_WEB_MASK);
	});

	it('unions direct flags with group flags and derives group owner', () => {
		const mapping = resolveLegacyAdminAccess({
			aid: 5,
			extraflags: 256,
			gid: 2,
			groupFlags: [2048, -2147483392]
		});
		expect(mapping.isOwner).toBe(false);
		expect(mapping.capabilities).toEqual(
			expect.arrayContaining(['ban.create', 'comm.create', 'ban.edit.group', 'ban.unban.group'])
		);

		const ownerGroup = resolveLegacyAdminAccess({
			aid: 6,
			extraflags: 0,
			gid: 1,
			groupFlags: [OWNER_BIT]
		});
		expect(ownerGroup.isOwner).toBe(true);
	});
});

describe('effective capabilities and authorization', () => {
	it('unions direct and multiple group capabilities into a sorted unique list', () => {
		const merged = mergeEffectiveCapabilities({
			directCapabilities: ['ban.create', 'admin.view'],
			isOwner: false,
			groups: [
				{ capabilities: ['ban.create', 'settings.manage'], isOwner: false },
				{ capabilities: ['group.view', 'unknown.cap'], isOwner: false }
			]
		});
		expect(merged.isOwner).toBe(false);
		expect(merged.capabilities).toEqual([
			'admin.view',
			'ban.create',
			'group.view',
			'settings.manage'
		]);
	});

	it('grants owner every included capability when admin or any group is owner', () => {
		const byAdmin = mergeEffectiveCapabilities({ directCapabilities: [], isOwner: true, groups: [] });
		expect(byAdmin.isOwner).toBe(true);
		expect(byAdmin.capabilities).toContain('settings.manage');
		expect(byAdmin.capabilities).toContain(OWNER_CAPABILITY);

		const byGroup = mergeEffectiveCapabilities({
			directCapabilities: [],
			isOwner: false,
			groups: [{ capabilities: [], isOwner: true }]
		});
		expect(byGroup.isOwner).toBe(true);
		expect(byGroup.capabilities).toEqual(
			[...ALL_ASSIGNABLE_CAPABILITIES, OWNER_CAPABILITY].sort()
		);
	});

	it('explicitly denies a missing capability and unknown capability names', () => {
		const actor = { capabilities: ['ban.create'], isOwner: false };
		expect(hasCapability(actor, 'ban.create')).toBe(true);
		expect(hasCapability(actor, 'settings.manage')).toBe(false);
		expect(hasCapability(actor, 'not.a.capability')).toBe(false);
		expect(hasCapability({ capabilities: [], isOwner: true }, 'not.a.capability')).toBe(false);
		expect(hasCapability(null, 'ban.create')).toBe(false);

		expect(() => requireCapability(actor, 'ban.create')).not.toThrow();
		let caught: unknown;
		try {
			requireCapability(actor, 'settings.manage');
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(ConfigError);
		expect((caught as ConfigError).code).toBe('auth.forbidden');
		expect((caught as ConfigError).status).toBe(403);
		expect((caught as ConfigError).details).toEqual({ capability: 'settings.manage' });
	});
});
