import { describe, expect, it } from 'vitest';
import { redactIpLiterals, PUBLIC_BAN_TARGET_HIDDEN } from '../../src/lib/server/public-bans';

describe('public ban list text redaction', () => {
	it('replaces IPv4 literals embedded in untrusted display text', () => {
		expect(redactIpLiterals('Evaded from 203.0.113.77.')).toBe('Evaded from [IP withheld].');
		expect(redactIpLiterals('Player_198.51.100.24-host')).toBe('Player_[IP withheld]-host');
		expect(redactIpLiterals('198.51.100.24:27015')).toBe('[IP withheld]:27015');
	});

	it('replaces compressed and expanded IPv6 literals', () => {
		expect(redactIpLiterals('IPv6 2001:db8::1 and [fe80::1]')).toBe(
			'IPv6 [IP withheld] and [IP withheld]'
		);
		expect(redactIpLiterals('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('[IP withheld]');
	});

	it('leaves Steam IDs, times, and dotted versions alone', () => {
		expect(redactIpLiterals('STEAM_0:1:123456 and [U:1:123456]')).toBe(
			'STEAM_0:1:123456 and [U:1:123456]'
		);
		expect(redactIpLiterals('2026-12-20 03:14:00 UTC')).toBe('2026-12-20 03:14:00 UTC');
		expect(redactIpLiterals('version 1.2.3.4.5')).toBe('version 1.2.3.4.5');
		expect(PUBLIC_BAN_TARGET_HIDDEN).toBe('IP withheld');
	});
});
