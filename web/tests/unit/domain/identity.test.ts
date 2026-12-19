import { describe, expect, it } from 'vitest';
import {
	STEAM64_BASE,
	STEAM64_MAX,
	STEAM64_MIN,
	ValidationCodes,
	ValidationError,
	canonicalizeSteamId,
	canonicalizeIpAddress,
	ipToStorage,
	isValidIpAddress,
	isValidSteamId,
	parseIpAddress,
	parseSteamId,
	steam64ToSteam2,
	steam64ToSteam3,
	steamIdToStorage,
	tryParseIpAddress,
	tryParseSteamId
} from '../../../src/lib/server/domain';

function expectDomainError(fn: () => unknown, code: string): ValidationError {
	let caught: unknown;
	try {
		fn();
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(ValidationError);
	expect((caught as ValidationError).code).toBe(code);
	return caught as ValidationError;
}

const steam64For = (accountId: bigint | number): string => (STEAM64_BASE + BigInt(accountId)).toString();

describe('Steam identity parsing', () => {
	it('parses Steam2 (universe 0 and 1), Steam3 (bracketed and bare), and Steam64 to the same canonical forms', () => {
		// account id 3 -> STEAM_0:1:1
		const forms = ['STEAM_0:1:1', 'STEAM_1:1:1', '[U:1:3]', 'U:1:3', '76561197960265731'];
		for (const form of forms) {
			const parsed = parseSteamId(form);
			expect(parsed.steam64, form).toBe('76561197960265731');
			expect(parsed.steam2, form).toBe('STEAM_0:1:1');
			expect(parsed.steam3, form).toBe('[U:1:3]');
			expect(parsed.accountId, form).toBe(3);
			expect(parsed.legacy, form).toBe(form);
		}
		expect(parseSteamId('STEAM_0:1:1').inputFormat).toBe('steam2');
		expect(parseSteamId('[U:1:3]').inputFormat).toBe('steam3');
		expect(parseSteamId('U:1:3').inputFormat).toBe('steam3');
		expect(parseSteamId('76561197960265731').inputFormat).toBe('steam64');
	});

	it('handles the Steam64 base and maximum account ids', () => {
		expect(STEAM64_MIN).toBe(76561197960265728n);
		expect(STEAM64_MAX).toBe(76561202255233023n);
		const base = parseSteamId('76561197960265728');
		expect(base.accountId).toBe(0);
		expect(base.steam2).toBe('STEAM_0:0:0');
		expect(base.steam3).toBe('[U:1:0]');
		const max = parseSteamId('76561202255233023');
		expect(max.accountId).toBe(4294967295);
		expect(max.steam3).toBe('[U:1:4294967295]');
		expect(max.steam64).toBe('76561202255233023');
	});

	it('trims whitespace and preserves the trimmed legacy string for storage', () => {
		const steam2Storage = steamIdToStorage('  STEAM_1:0:900000005 \t');
		expect(steam2Storage).toEqual({
			steamId: steam64For(900000005 * 2),
			steamIdLegacy: 'STEAM_1:0:900000005'
		});
		const steam3Storage = steamIdToStorage('\n [U:1:1800000005] ');
		expect(steam3Storage).toEqual({
			steamId: steam64For(1800000005),
			steamIdLegacy: '[U:1:1800000005]'
		});
		const steam64Storage = steamIdToStorage(' 76561197960265730 ');
		expect(steam64Storage).toEqual({
			steamId: '76561197960265730',
			steamIdLegacy: '76561197960265730'
		});
	});

	it('canonicalizes helper and conversion functions', () => {
		expect(canonicalizeSteamId('  STEAM_0:0:1  ')).toBe('76561197960265730');
		expect(isValidSteamId(' [U:1:2] ')).toBe(true);
		expect(tryParseSteamId('not-a-steamid')).toBeNull();
		expect(steam64ToSteam2('76561197960265730')).toBe('STEAM_0:0:1');
		expect(steam64ToSteam3('76561197960265730')).toBe('[U:1:2]');
	});

	it('rejects blank input with identity_required', () => {
		expectDomainError(() => parseSteamId(''), ValidationCodes.IdentityRequired);
		expectDomainError(() => parseSteamId('   \t\n'), ValidationCodes.IdentityRequired);
		expectDomainError(() => parseSteamId(null as unknown as string), ValidationCodes.IdentityRequired);
	});

	it('rejects malformed and out-of-range Steam IDs with invalid_steam_id', () => {
		const invalid = [
			'STEAM_2:0:1',
			'STEAM_0:2:1',
			'STEAM_0:0:',
			'STEAM_0:0:abc',
			'STEAM_0:0:-1',
			'asdfSTEAM_0:0:123',
			'STEAM_0:0:123 garbage',
			'[U:2:1]',
			'[U:0:1]',
			'U:1:',
			'[U:1:1',
			'U:1:1]',
			'[U:1:abc]',
			'[U:1:4294967296]',
			'7656119796026572', // 16 digits
			'7656119796026572a',
			'76561197960265727', // below base
			'76561202255233024', // above max account id
			'99999999999999999'
		];
		for (const value of invalid) {
			expectDomainError(() => parseSteamId(value), ValidationCodes.InvalidSteamId);
			expect(tryParseSteamId(value), value).toBeNull();
			expect(isValidSteamId(value), value).toBe(false);
		}
		// Steam2 z that overflows the 32-bit account id.
		expectDomainError(
			() => parseSteamId('STEAM_0:1:2147483648'),
			ValidationCodes.InvalidSteamId
		);
		// Whitespace (including a trailing newline) is trimmed, never embedded.
		expect(parseSteamId('STEAM_0:0:123\n').legacy).toBe('STEAM_0:0:123');
	});
});

describe('IP address parsing and canonicalization', () => {
	it('accepts canonical IPv4 and trims whitespace', () => {
		expect(parseIpAddress('192.0.2.1')).toEqual({
			ip: '192.0.2.1',
			inputFamily: 4,
			family: 4,
			legacy: '192.0.2.1'
		});
		expect(ipToStorage(' 198.51.100.7 \t')).toEqual({
			playerIp: '198.51.100.7',
			playerIpLegacy: '198.51.100.7'
		});
		expect(canonicalizeIpAddress('0.0.0.0')).toBe('0.0.0.0');
		expect(canonicalizeIpAddress('255.255.255.255')).toBe('255.255.255.255');
	});

	it('canonicalizes IPv6 to lowercase RFC 5952 compressed form', () => {
		const cases: Array<[string, string]> = [
			['2001:0db8:0000:0000:0000:0000:0000:0001', '2001:db8::1'],
			['2001:DB8::1', '2001:db8::1'],
			['::1', '::1'],
			['::', '::'],
			['fe80:0:0:0:0:0:0:1', 'fe80::1'],
			['1:2:3:4:5:6:7:8', '1:2:3:4:5:6:7:8'],
			['0:0:0:0:0:0:0:0', '::'],
			['2001:db8:0:1:1:1:1:1', '2001:db8:0:1:1:1:1:1'],
			['2001:0:0:1:0:0:0:1', '2001:0:0:1::1'],
			['::ffff:192.0.2.1', '::ffff:c000:201'],
			['2001:db8::192.0.2.1', '2001:db8::c000:201']
		];
		for (const [input, expected] of cases) {
			expect(canonicalizeIpAddress(input), input).toBe(expected);
			expect(parseIpAddress(input).family, input).toBe(6);
		}
		expect(ipToStorage(' 2001:DB8::1 ')).toEqual({
			playerIp: '2001:db8::1',
			playerIpLegacy: '2001:DB8::1'
		});
	});

	it('rejects blank input with ip_required', () => {
		expectDomainError(() => parseIpAddress(''), ValidationCodes.IpRequired);
		expectDomainError(() => parseIpAddress('  \n'), ValidationCodes.IpRequired);
		expectDomainError(() => parseIpAddress(null as unknown as string), ValidationCodes.IpRequired);
	});

	it('rejects malformed IPv4/IPv6 with invalid_ip', () => {
		const invalid = [
			'256.0.0.1',
			'192.168.1',
			'192.168.1.1.1',
			'192.168.001.1',
			'192.168.1.1:27015',
			'999.999.999.999',
			'abc',
			'192.168.1.-1',
			'192.168.1.1/24',
			'2001:db8::1::2',
			'2001:db8:1',
			'2001:db8:1:2:3:4:5:6:7',
			'gggg::1',
			'[::1]',
			'fe80::1%eth0',
			'::ffff:999.1.1.1',
			'1:2:3:4:5:6:7:8:9',
			':::'
		];
		for (const value of invalid) {
			expectDomainError(() => parseIpAddress(value), ValidationCodes.InvalidIp);
			expect(tryParseIpAddress(value), value).toBeNull();
			expect(isValidIpAddress(value), value).toBe(false);
		}
	});
});
