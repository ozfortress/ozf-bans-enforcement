import { describe, expect, it } from 'vitest';
import {
	DEFAULT_BAN_REASON_LABELS,
	DEFAULT_DURATION_PRESETS,
	DEFAULT_SETTINGS_STORED,
	SETTING_ALIASES,
	SETTING_DEFINITIONS,
	getSettingDefinition,
	normalizeSettingValue,
	parseStoredSettingValue
} from '../../../src/lib/server/settings/defaults';
import {
	computePresetEndsAt,
	presetDurationDays
} from '../../../src/lib/server/reasons/presets';
import {
	parseLegacyCustomReasons,
	parseLegacyDurationLabel
} from '../../../src/lib/server/reasons/legacy';
import {
	isFeatureGateEnabled,
	type FeatureState
} from '../../../src/lib/server/settings/service';
import { ConfigError } from '../../../src/lib/server/errors';

// The legacy dump stores the eight labels as a PHP-serialized array. This is
// the exact setting shape (no PII) documented in docs/data-migration.md.
const LEGACY_CUSTOM_REASONS =
	'a:8:{i:0;s:15:"3-Month OZF Ban";i:1;s:15:"6-Month OZF Ban";i:2;s:14:"1-Year OZF Ban";i:3;s:14:"2-Year OZF Ban";i:4;s:14:"3-Year OZF Ban";i:5;s:14:"4-Year OZF Ban";i:6;s:14:"5-Year OZF Ban";i:7;s:17:"Permanent OZF Ban";}';

describe('settings catalog and validation', () => {
	it('has unique canonical keys and documented defaults', () => {
		const keys = SETTING_DEFINITIONS.map((definition) => definition.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(DEFAULT_SETTINGS_STORED['site.title']).toBe('ozfortress bans');
		expect(DEFAULT_SETTINGS_STORED['site.timezone']).toBe('Australia/Sydney');
		expect(DEFAULT_SETTINGS_STORED['config.dateformat']).toBe('Y-m-d H:i');
		expect(DEFAULT_SETTINGS_STORED['banlist.bansperpage']).toBe('100');
		expect(DEFAULT_SETTINGS_STORED['config.enablepubliccomments']).toBe('0');
		expect(DEFAULT_SETTINGS_STORED['config.enableprotest']).toBe('0');
		expect(DEFAULT_SETTINGS_STORED['config.enablesubmit']).toBe('0');
		expect(DEFAULT_SETTINGS_STORED['config.enablecomms']).toBe('1');
		expect(DEFAULT_SETTINGS_STORED['config.enablesteamlogin']).toBe('0');
		expect(DEFAULT_SETTINGS_STORED['banlist.hideplayerips']).toBe('1');
		expect(DEFAULT_SETTINGS_STORED['banlist.hideadminname']).toBe('0');
		expect(DEFAULT_SETTINGS_STORED['smtp.port']).toBe('587');
		expect(DEFAULT_SETTINGS_STORED['api.cache_ttl_seconds']).toBe('30');
		expect(DEFAULT_SETTINGS_STORED['api.rate_limit_per_minute']).toBe('600');
		expect(SETTING_ALIASES['template.title']).toBe('site.title');
		expect(SETTING_ALIASES['config.timezone']).toBe('site.timezone');
		expect(getSettingDefinition('template.title').key).toBe('site.title');
	});

	it('normalizes valid values and parses stored typed values', () => {
		expect(
			normalizeSettingValue(getSettingDefinition('site.title'), '  OZF Bans  ')
		).toBe('OZF Bans');
		expect(
			normalizeSettingValue(getSettingDefinition('config.enableprotest'), 'true')
		).toBe('1');
		expect(
			normalizeSettingValue(getSettingDefinition('config.enableprotest'), false)
		).toBe('0');
		expect(
			normalizeSettingValue(getSettingDefinition('api.cache_ttl_seconds'), '45')
		).toBe('45');
		expect(
			normalizeSettingValue(getSettingDefinition('site.timezone'), 'Australia/Perth')
		).toBe('Australia/Perth');
		expect(
			normalizeSettingValue(getSettingDefinition('config.mail.from_email'), 'ops@example.test')
		).toBe('ops@example.test');
		expect(parseStoredSettingValue('banlist.bansperpage', '100')).toBe(100);
		expect(parseStoredSettingValue('config.enableprotest', '0')).toBe(false);
		expect(parseStoredSettingValue('site.title', 'OZF Bans')).toBe('OZF Bans');
	});

	it('rejects invalid timezone, email, blank title, and bad booleans', () => {
		const expectCode = (fn: () => unknown, code: string) => {
			let caught: unknown;
			try {
				fn();
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(ConfigError);
			expect((caught as ConfigError).code).toBe(code);
		};
		expectCode(
			() => normalizeSettingValue(getSettingDefinition('site.timezone'), 'Not/AZone'),
			'validation.invalid_timezone'
		);
		expectCode(
			() => normalizeSettingValue(getSettingDefinition('site.timezone'), ''),
			'validation.invalid_timezone'
		);
		expectCode(
			() => normalizeSettingValue(getSettingDefinition('config.mail.from_email'), 'nope'),
			'validation.invalid_email'
		);
		expectCode(
			() => normalizeSettingValue(getSettingDefinition('site.title'), '   '),
			'validation.required'
		);
		expectCode(
			() => normalizeSettingValue(getSettingDefinition('config.enableprotest'), 'maybe'),
			'validation.invalid_boolean'
		);
		expectCode(
			() => normalizeSettingValue(getSettingDefinition('banlist.bansperpage'), 0),
			'validation.invalid_range'
		);
	});

	it('reports invalid env overrides without echoing the value', () => {
		let caught: unknown;
		try {
			normalizeSettingValue(getSettingDefinition('api.cache_ttl_seconds'), 'secret-ish', {
				envVar: 'API_CACHE_TTL_SECONDS'
			});
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(ConfigError);
		expect((caught as ConfigError).code).toBe('settings.invalid_env_override');
		expect((caught as ConfigError).message).not.toContain('secret-ish');
	});

	it('gates features from feature state', () => {
		const state: FeatureState = {
			publicComments: false,
			protests: true,
			submissions: true,
			comms: true,
			steamLogin: false,
			normalLogin: true,
			groupBanning: true,
			friendBanning: false,
			exportPublic: false,
			hidePlayerIps: true,
			hideAdminNames: false,
			noCountryFetch: true,
			steamApiKeyConfigured: false,
			steamGroupBanAvailable: false,
			steamFriendBanAvailable: false,
			smtpConfigured: false
		};
		expect(isFeatureGateEnabled(state, 'protests')).toBe(true);
		expect(isFeatureGateEnabled(state, 'publicComments')).toBe(false);
		expect(isFeatureGateEnabled(state, 'steamGroupBan')).toBe(false);
		expect(isFeatureGateEnabled(state, 'smtp')).toBe(false);
	});
});

describe('legacy reasons and duration presets', () => {
	it('parses the eight legacy PHP-serialized reason labels', () => {
		const labels = parseLegacyCustomReasons(LEGACY_CUSTOM_REASONS);
		expect(labels).toEqual([...DEFAULT_BAN_REASON_LABELS]);
		expect(labels).toHaveLength(8);
		// Reject malformed input rather than returning partial labels.
		expect(() => parseLegacyCustomReasons('not serialized')).toThrow(ConfigError);
		expect(() => parseLegacyCustomReasons('')).toThrow(ConfigError);
	});

	it('derives duration presets with 30-day months and 360-day years', () => {
		expect(parseLegacyDurationLabel('3-Month OZF Ban')).toEqual({
			name: '3m',
			label: '3 months',
			lengthSeconds: 7_776_000
		});
		expect(parseLegacyDurationLabel('1-Year OZF Ban')).toEqual({
			name: '1y',
			label: '1 year',
			lengthSeconds: 31_104_000
		});
		expect(parseLegacyDurationLabel('5-Year OZF Ban')).toEqual({
			name: '5y',
			label: '5 years',
			lengthSeconds: 155_520_000
		});
		expect(parseLegacyDurationLabel('Permanent OZF Ban')).toBeNull();
		expect(parseLegacyDurationLabel('Cheating')).toBeNull();
	});

	it('keeps the documented default preset lengths and never includes permanent', () => {
		const byName = new Map(
			DEFAULT_DURATION_PRESETS.map((preset) => [preset.name, preset.lengthSeconds])
		);
		expect([...byName.entries()]).toEqual([
			['3m', 7_776_000],
			['6m', 15_552_000],
			['1y', 31_104_000],
			['2y', 62_208_000],
			['3y', 93_312_000],
			['4y', 124_416_000],
			['5y', 155_520_000]
		]);
		expect(byName.has('permanent')).toBe(false);
		expect(presetDurationDays(7_776_000)).toBe(90);
		expect(presetDurationDays(31_104_000)).toBe(360);
	});

	it('computes preset expiry deterministically from a fixed clock instant', () => {
		const start = new Date('2026-12-19T00:00:00.000Z');
		expect(computePresetEndsAt(7_776_000, start).toISOString()).toBe('2027-03-19T00:00:00.000Z');
		expect(computePresetEndsAt(15_552_000, start).toISOString()).toBe('2027-06-17T00:00:00.000Z');
		expect(computePresetEndsAt(31_104_000, start).toISOString()).toBe('2027-12-14T00:00:00.000Z');
		expect(() => computePresetEndsAt(0, start)).toThrow(ConfigError);
		expect(() => computePresetEndsAt(-1, start)).toThrow(ConfigError);
	});
});
