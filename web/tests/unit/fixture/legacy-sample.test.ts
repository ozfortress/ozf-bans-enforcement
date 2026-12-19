import { describe, expect, it } from 'vitest';
import { SYNTHETIC_ADMIN_HASH } from '../../helpers/factories';
import { LEGACY_FIXTURE_PATH, readLegacyFixture } from '../../helpers/fixture';

const FIXTURE = readLegacyFixture();

const EXPECTED_TABLES = [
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

describe('synthetic legacy fixture', () => {
	it('points at the allowlisted fixture path and selects sourcebans_legacy', () => {
		expect(LEGACY_FIXTURE_PATH.replaceAll('\\', '/')).toMatch(/web\/tests\/fixtures\/legacy-sample\.sql$/);
		expect(FIXTURE).toContain('CREATE DATABASE IF NOT EXISTS `sourcebans_legacy`');
		expect(FIXTURE).toContain('USE `sourcebans_legacy`;');
		expect(FIXTURE).toContain("SET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';");
	});

	it('defines every legacy sb_* table used by the importer', () => {
		const tables = [...FIXTURE.matchAll(/CREATE TABLE `([^`]+)`/g)].map((match) => match[1]);
		expect([...tables].sort()).toEqual([...EXPECTED_TABLES].sort());
		const inserts = new Set([...FIXTURE.matchAll(/INSERT INTO `([^`]+)` VALUES/g)].map((match) => match[1]));
		expect([...inserts].sort()).toEqual([...EXPECTED_TABLES].sort());
	});

	it('covers owner/negative flags, gid=-1, and trailing SteamID spaces', () => {
		expect(FIXTURE).toContain(',16777216,');
		expect(FIXTURE).toContain(',-2147483392,');
		expect(FIXTURE).toContain('(2,0,\'Synthetic Negative Mask\',-1)');
		expect(FIXTURE).toContain("'synthetic_owner','STEAM_0:0:900000001 ','");
		expect(FIXTURE).toContain("'synthetic_blank','STEAM_0:1:900000003  ','");
		expect(FIXTURE).toContain("'STEAM_0:1:900000002 '");
		expect(FIXTURE).toContain(",-1,'owner@example.test'");
	});

	it('contains exactly one synthetic $2y$ bcrypt hash and never a real hash', () => {
		const hashes = [...new Set(FIXTURE.match(/\$2y\$10\$[./A-Za-z0-9]{53}/g) ?? [])];
		expect(hashes).toEqual([SYNTHETIC_ADMIN_HASH]);
		expect(FIXTURE).toContain('synthetic-test-password-only');
	});

	it('covers permanent, expired, future, unbanned, and deleted bans and comms', () => {
		// Permanent ban: ends=0, length=0, no removal.
		expect(FIXTURE).toContain(
			"(1,NULL,'STEAM_0:0:900000001','Synthetic Permanent Player',1796083200,0,0,'Synthetic permanent reason',1,'192.0.2.1',1,'AU',NULL,NULL,NULL,0,NULL)"
		);
		// Expired ban: ends before the fixed reference date 2026-12-19.
		const reference = Date.parse('2026-12-19T00:00:00.000Z') / 1000;
		expect(1738368000).toBeLessThan(reference);
		expect(FIXTURE).toContain('1735689600,1738368000,2678400');
		// Unbanned/deleted in both tables.
		expect((FIXTURE.match(/,'U',/g) ?? []).length).toBeGreaterThanOrEqual(2);
		expect((FIXTURE.match(/,'D',/g) ?? []).length).toBeGreaterThanOrEqual(2);
		expect(FIXTURE).toContain("'Synthetic unban explanation'");
		expect(FIXTURE).toContain("'Synthetic comms unban note'");
		// Permanent comms + expired comms.
		expect(FIXTURE).toContain(
			"(1,'STEAM_0:0:900000001','Synthetic Mute Permanent',1796083200,0,0,'Synthetic mute reason',1,'192.0.2.11',1,NULL,NULL,NULL,1,NULL)"
		);
		expect(FIXTURE).toContain(
			"(4,'STEAM_0:0:900000004','Synthetic Expired Gag',1735689600,1738368000,2678400"
		);
	});

	it('has multiple active records for the same canonical identity in bans and comms', () => {
		const activeIdentity = [...FIXTURE.matchAll(/'STEAM_0:1:900000002 ?'/g)];
		expect(activeIdentity.length).toBeGreaterThanOrEqual(4);
		expect(FIXTURE).toContain("'Synthetic Duplicate Active Player'");
		expect(FIXTURE).toContain("'Synthetic Duplicate Active Mute'");
	});

	it('covers HTML entities, invalid IDs/IPs, and null/blank fields', () => {
		expect(FIXTURE).toContain('&amp;');
		expect(FIXTURE).toContain('&lt;Player&gt;');
		expect(FIXTURE).toContain('&quot;quoted&quot;');
		expect(FIXTURE).toContain('&#39;apos&#39;');
		expect(FIXTURE).toContain('NOT-A-STEAMID');
		expect(FIXTURE).toContain('not-a-steamid');
		expect(FIXTURE).toContain('STEAM_0:7:900000012');
		expect(FIXTURE).toContain('999.999.999.999');
		expect(FIXTURE).toContain('INVALID-COMMS-ID');
		expect(FIXTURE).toContain("'   ',0,0,0,'',0,'',0");
		expect(FIXTURE).toContain('NULL');
	});

	it('includes nonempty comments, notes, and settings plus blank settings', () => {
		expect(FIXTURE).toContain('INSERT INTO `sb_comments` VALUES');
		expect(FIXTURE).toContain('Synthetic public comment on ban one');
		expect(FIXTURE).toContain('Synthetic edited comment &amp; entity');
		expect(FIXTURE).toContain('INSERT INTO `sb_notes` VALUES');
		expect(FIXTURE).toContain('Synthetic staff note about synthetic player');
		expect(FIXTURE).toContain('Synthetic second staff note');
		expect(FIXTURE).toContain('INSERT INTO `sb_settings` VALUES');
		expect(FIXTURE).toContain('Synthetic Reason Alpha');
		expect(FIXTURE).toContain('Synthetic Reason Beta');
		expect(FIXTURE).toContain('Synthetic Reason Gamma');
		expect(FIXTURE).toContain("(14,'smtp.pass','')");
		expect(FIXTURE).toContain("'Synthetic Bans Title'");
		expect(FIXTURE).toContain("'mailpit.example.test'");
	});
});
