import { describe, expect, it } from 'vitest';
import { steamIdFormats } from '../../src/lib/steam-id';

describe('SteamID format helpers', () => {
	it('converts Steam64 to Steam2, Steam3, and profile URL', () => {
		expect(steamIdFormats('76561199999999101')).toEqual({
			steam64: '76561199999999101',
			steam2: 'STEAM_0:1:1019866686',
			steam3: '[U:1:2039733373]',
			profileUrl: 'https://steamcommunity.com/profiles/76561199999999101',
			ozfortressUrl: 'https://ozfortress.com/users/steam_id/76561199999999101'
		});
		expect(steamIdFormats('76561197960265728')).toEqual({
			steam64: '76561197960265728',
			steam2: 'STEAM_0:0:0',
			steam3: '[U:1:0]',
			profileUrl: 'https://steamcommunity.com/profiles/76561197960265728',
			ozfortressUrl: 'https://ozfortress.com/users/steam_id/76561197960265728'
		});
	});

	it('rejects malformed, missing, and out-of-range identifiers', () => {
		expect(steamIdFormats(null)).toBeNull();
		expect(steamIdFormats(undefined)).toBeNull();
		expect(steamIdFormats('')).toBeNull();
		expect(steamIdFormats('STEAM_0:0:123')).toBeNull();
		expect(steamIdFormats('76561197960265727')).toBeNull();
		expect(steamIdFormats('76561202255233025')).toBeNull();
	});
});
