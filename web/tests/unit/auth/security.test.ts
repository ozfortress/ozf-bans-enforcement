import { describe, expect, it } from 'vitest';
import {
	CSRF_COOKIE_NAME,
	OPENID_STATE_COOKIE_NAME,
	SESSION_COOKIE_NAME,
	buildCsrfCookie,
	buildOpenIdStateCookie,
	buildSessionCookie,
	clearSessionCookieHeader,
	createCsrfCookieValue,
	createOpenIdState,
	parseCookieHeader,
	readCsrfToken,
	readOpenIdState,
	serializeCookie,
	serializeClearCookie
} from '../../../src/lib/server/auth/cookies';
import {
	checkRequestOrigin,
	ensureCsrfToken,
	normalizeAllowedOrigins,
	verifyCsrfAndOrigin,
	verifyCsrfToken
} from '../../../src/lib/server/auth/csrf';
import { FakeClock } from '../../helpers/clock';
import { FakeHttpClient } from '../../helpers/http';
import {
	SYNTHETIC_ADMIN_HASH,
	SYNTHETIC_PASSWORD
} from '../../helpers/factories';
import {
	buildSteamReturnTo,
	SteamOpenIdClient
} from '../../../src/lib/server/auth/steam-openid';
import { parseSteamId } from '../../../src/lib/server/domain/identity';
import { syntheticSteamId } from '../../helpers/factories';
import {
	constantTimeEqual,
	hashPassword,
	isBcryptHash,
	sha256Hex,
	verifyPassword
} from '../../../src/lib/server/auth/crypto';
import { FixedWindowRateLimiter } from '../../../src/lib/server/auth/rate-limit';
import {
	getRuntimeAuthService,
	resetRuntimeAuthCachesForTests,
	safeRedirectTarget
} from '../../../src/lib/server/auth/http';
import type { AppDatabase } from '../../../src/lib/server/database';

describe('session cookies', () => {
	const expires = new Date('2026-12-20T00:00:00.000Z');
	const now = new Date('2026-12-19T00:00:00.000Z');

	it('sets HttpOnly, Secure, SameSite=Lax and the expiry on session cookies', () => {
		const header = buildSessionCookie('synthetic-session-token', expires, { secure: true, now });
		expect(header).toContain(`${SESSION_COOKIE_NAME}=synthetic-session-token`);
		expect(header).toContain('HttpOnly');
		expect(header).toContain('Secure');
		expect(header).toContain('SameSite=Lax');
		expect(header).toContain('Path=/');
		expect(header).toContain('Max-Age=86400');
		expect(header).toContain(`Expires=${expires.toUTCString()}`);
	});

	it('omits Secure only when explicitly configured for plain-http development', () => {
		const header = buildSessionCookie('synthetic-session-token', expires, { secure: false, now });
		expect(header).not.toContain('Secure');
		expect(header).toContain('HttpOnly');
		expect(header).toContain('SameSite=Lax');
	});

	it('clears cookies with Max-Age=0 and an epoch expiry', () => {
		const header = clearSessionCookieHeader(true);
		expect(header).toContain(`${SESSION_COOKIE_NAME}=;`);
		expect(header).toContain('Max-Age=0');
		expect(header).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
		expect(header).toContain('HttpOnly');
		expect(header).toContain('Secure');
	});

	it('serializes CSRF and OpenID state cookies as HttpOnly and signed', () => {
		const csrf = createCsrfCookieValue('synthetic-secret');
		const csrfHeader = buildCsrfCookie(csrf.cookieValue, { secure: true });
		expect(csrfHeader).toContain(`${CSRF_COOKIE_NAME}=${csrf.cookieValue}`);
		expect(csrfHeader).toContain('HttpOnly');
		expect(csrfHeader).toContain('SameSite=Lax');
		expect(csrfHeader).toContain('Secure');

		const state = createOpenIdState('synthetic-secret');
		const stateHeader = buildOpenIdStateCookie(state.cookieValue, { secure: true });
		expect(stateHeader).toContain('HttpOnly');
		expect(stateHeader).toContain('Path=/login/steam');
		expect(stateHeader).toContain('Max-Age=600');

		const parsed = parseCookieHeader(`${csrfHeader}; ${stateHeader}`);
		expect(parsed[CSRF_COOKIE_NAME]).toBe(csrf.cookieValue);
		expect(parsed[OPENID_STATE_COOKIE_NAME]).toBe(state.cookieValue);
	});

	it('rejects tampered signed values and malformed cookie injection', () => {
		const csrf = createCsrfCookieValue('synthetic-secret');
		expect(readCsrfToken('synthetic-secret', csrf.cookieValue)).toBe(csrf.value);
		expect(readCsrfToken('other-secret', csrf.cookieValue)).toBeNull();
		expect(readCsrfToken('synthetic-secret', `${csrf.value}.deadbeef`)).toBeNull();
		expect(readCsrfToken('synthetic-secret', null)).toBeNull();

		const state = createOpenIdState('synthetic-secret');
		expect(readOpenIdState('synthetic-secret', state.cookieValue)).toBe(state.value);
		expect(readOpenIdState('synthetic-secret', `${state.value}.tampered`)).toBeNull();

		expect(() => serializeCookie('bad;name', 'x')).toThrow(TypeError);
		expect(() => serializeCookie('ok', 'bad\r\nvalue')).toThrow(TypeError);
		expect(serializeClearCookie('ok', { httpOnly: true })).toContain('Max-Age=0');
	});
});

describe('CSRF and origin checks', () => {
	const secret = 'synthetic-csrf-secret';
	const allowed = normalizeAllowedOrigins(['https://bans.example.test']);
	const csrf = createCsrfCookieValue(secret);

	function headers(init: Record<string, string>): Headers {
		return new Headers(init);
	}

	it('accepts a matching origin and signed double-submit token', () => {
		const result = verifyCsrfAndOrigin({
			secret,
			cookies: { get: (name) => (name === CSRF_COOKIE_NAME ? csrf.cookieValue : undefined) },
			submittedToken: csrf.value,
			headers: headers({ origin: 'https://bans.example.test' }),
			allowedOrigins: allowed
		});
		expect(result).toEqual({ ok: true });
	});

	it('rejects missing and mismatched origins and cross-site fetch metadata', () => {
		expect(checkRequestOrigin(headers({}), allowed)).toEqual({ ok: false, code: 'origin_missing' });
		expect(checkRequestOrigin(headers({ origin: 'https://evil.example.test' }), allowed)).toEqual({
			ok: false,
			code: 'origin_mismatch'
		});
		expect(
			checkRequestOrigin(
				headers({ origin: 'https://bans.example.test', 'sec-fetch-site': 'cross-site' }),
				allowed
			)
		).toEqual({ ok: false, code: 'cross_site' });
		expect(
			checkRequestOrigin(headers({ referer: 'https://evil.example.test/page' }), allowed)
		).toEqual({ ok: false, code: 'origin_mismatch' });
		expect(
			checkRequestOrigin(headers({ referer: 'https://bans.example.test/account' }), allowed)
		).toEqual({ ok: true });
	});

	it('rejects missing, wrong, or cookie-less CSRF tokens', () => {
		expect(
			verifyCsrfToken({
				secret,
				cookies: { get: () => undefined },
				submittedToken: csrf.value
			})
		).toEqual({ ok: false, code: 'csrf_missing' });
		expect(
			verifyCsrfToken({
				secret,
				cookies: { get: () => csrf.cookieValue },
				submittedToken: null
			})
		).toEqual({ ok: false, code: 'csrf_missing' });
		expect(
			verifyCsrfToken({
				secret,
				cookies: { get: () => csrf.cookieValue },
				submittedToken: 'wrong-token'
			})
		).toEqual({ ok: false, code: 'csrf_invalid' });
		expect(
			verifyCsrfToken({
				secret,
				cookies: { get: () => 'tampered.signature' },
				submittedToken: csrf.value
			})
		).toEqual({ ok: false, code: 'csrf_missing' });
	});

	it('ensures a CSRF token, reusing a valid cookie and minting a new one otherwise', () => {
		const reused = ensureCsrfToken(secret, { get: () => csrf.cookieValue });
		expect(reused).toEqual({ token: csrf.value, cookieValue: csrf.cookieValue, setCookie: false });

		const fresh = ensureCsrfToken(secret, { get: () => undefined });
		expect(fresh.setCookie).toBe(true);
		expect(fresh.token).not.toBe(csrf.value);
		expect(readCsrfToken(secret, fresh.cookieValue)).toBe(fresh.token);
	});

	it('keeps redirect targets local and rejects open redirects', () => {
		expect(safeRedirectTarget('/account?tab=1', '/fallback')).toBe('/account?tab=1');
		expect(safeRedirectTarget('https://evil.example.test', '/fallback')).toBe('/fallback');
		expect(safeRedirectTarget('//evil.example.test', '/fallback')).toBe('/fallback');
		expect(safeRedirectTarget('/\\evil.example.test', '/fallback')).toBe('/fallback');
		expect(safeRedirectTarget(null, '/fallback')).toBe('/fallback');
	});
});

describe('password and crypto helpers', () => {
	it('verifies synthetic legacy $2y$ bcrypt hashes and rejects wrong passwords', async () => {
		expect(SYNTHETIC_ADMIN_HASH.startsWith('$2y$')).toBe(true);
		expect(await verifyPassword(SYNTHETIC_PASSWORD, SYNTHETIC_ADMIN_HASH)).toBe(true);
		expect(await verifyPassword('wrong-password', SYNTHETIC_ADMIN_HASH)).toBe(false);
		expect(await verifyPassword('', SYNTHETIC_ADMIN_HASH)).toBe(false);
		expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
		expect(isBcryptHash(SYNTHETIC_ADMIN_HASH)).toBe(true);

		const fresh = await hashPassword('new-synthetic-password', 4);
		expect(isBcryptHash(fresh)).toBe(true);
		expect(await verifyPassword('new-synthetic-password', fresh)).toBe(true);
		expect(await verifyPassword('other', fresh)).toBe(false);
	});

	it('hashes deterministically and compares in constant time', () => {
		expect(sha256Hex('synthetic')).toBe(sha256Hex('synthetic'));
		expect(sha256Hex('synthetic')).toHaveLength(64);
		expect(constantTimeEqual('abc', 'abc')).toBe(true);
		expect(constantTimeEqual('abc', 'abd')).toBe(false);
		expect(constantTimeEqual('abc', 'abcd')).toBe(false);
	});
});

describe('runtime auth service cache', () => {
	it('reuses the same runtime service/limiter for equivalent config and isolates different configs', () => {
		const fakeDb = {} as AppDatabase;
		const env = {
			ORIGIN: 'http://127.0.0.1:4173',
			SESSION_SECRET: 'synthetic-runtime-secret',
			COOKIE_SECURE: '0'
		};
		resetRuntimeAuthCachesForTests();
		const first = getRuntimeAuthService(env, fakeDb);
		const second = getRuntimeAuthService({ ...env }, fakeDb);
		expect(second).toBe(first);

		const otherOrigin = getRuntimeAuthService(
			{ ...env, ORIGIN: 'https://other.example.test' },
			fakeDb
		);
		expect(otherOrigin).not.toBe(first);

		resetRuntimeAuthCachesForTests();
		const fresh = getRuntimeAuthService(env, fakeDb);
		expect(fresh).not.toBe(first);
		resetRuntimeAuthCachesForTests();
	});
});

describe('fixed-window rate limiter', () => {
	it('allows up to the limit and resets after the window using the fake clock', () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const limiter = new FixedWindowRateLimiter({ limit: 2, windowSeconds: 60, clock });
		expect(limiter.consume('login:192.0.2.1').allowed).toBe(true);
		const second = limiter.consume('login:192.0.2.1');
		expect(second.allowed).toBe(true);
		expect(second.remaining).toBe(0);
		const third = limiter.consume('login:192.0.2.1');
		expect(third.allowed).toBe(false);
		expect(third.retryAfterSeconds).toBe(60);
		expect(limiter.consume('login:192.0.2.2').allowed).toBe(true);
		clock.advanceSeconds(60);
		expect(limiter.consume('login:192.0.2.1').allowed).toBe(true);
		limiter.reset();
		expect(limiter.peek('login:192.0.2.1')).toBeNull();
	});
});

describe('Steam OpenID 2.0 verification', () => {
	const issuer = 'https://fake-steam.example.test';
	const returnTo = 'http://127.0.0.1:4173/login/steam/callback';
	const state = 'synthetic-openid-state';
	const parsed = parseSteamId(syntheticSteamId(7));

	function assertion(overrides: Record<string, string> = {}): Record<string, string> {
		const claimed = `${issuer}/openid/id/${parsed.steam64}`;
		return {
			'openid.ns': 'http://specs.openid.net/auth/2.0',
			'openid.mode': 'id_res',
			'openid.op_endpoint': `${issuer}/openid/login`,
			'openid.return_to': buildSteamReturnTo(returnTo, state),
			'openid.claimed_id': claimed,
			'openid.identity': claimed,
			'openid.response_nonce': '2026-12-19T00:00:00Zsynthetic',
			'openid.assoc_handle': 'synthetic-handle',
			'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
			'openid.sig': 'synthetic-signature',
			...overrides
		};
	}

	it('builds a checkid_setup URL with return_to state binding', () => {
		const client = new SteamOpenIdClient({ issuerBaseUrl: issuer });
		const url = new URL(
			client.buildLoginUrl({ returnTo, realm: 'http://127.0.0.1:4173', state })
		);
		expect(url.origin + url.pathname).toBe(`${issuer}/openid/login`);
		expect(url.searchParams.get('openid.mode')).toBe('checkid_setup');
		expect(url.searchParams.get('openid.ns')).toBe('http://specs.openid.net/auth/2.0');
		expect(url.searchParams.get('openid.return_to')).toBe(buildSteamReturnTo(returnTo, state));
		expect(url.searchParams.get('openid.claimed_id')).toBe(
			'http://specs.openid.net/auth/2.0/identifier_select'
		);
	});

	it('accepts a valid fake-issuer assertion and posts check_authentication', async () => {
		const http = new FakeHttpClient();
		http.enqueueResponse({
			status: 200,
			body: 'ns:http://specs.openid.net/auth/2.0\nis_valid:true\n',
			headers: { 'content-type': 'text/plain' }
		});
		const client = new SteamOpenIdClient({ issuerBaseUrl: issuer, http });
		const result = await client.verifyAssertion(assertion(), { returnTo, state });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.steam64).toBe(parsed.steam64);
		expect(result.steam2).toBe(parsed.steam2);
		expect(result.claimedId).toBe(`${issuer}/openid/id/${parsed.steam64}`);

		expect(http.calls).toHaveLength(1);
		expect(http.calls[0].method).toBe('POST');
		expect(http.calls[0].url).toBe(`${issuer}/openid/login`);
		expect(http.calls[0].headers['content-type']).toBe('application/x-www-form-urlencoded');
		const body = new URLSearchParams(http.calls[0].body ?? '');
		expect(body.get('openid.mode')).toBe('check_authentication');
		expect(body.get('openid.claimed_id')).toBe(`${issuer}/openid/id/${parsed.steam64}`);
	});

	it('rejects mismatched identity, issuer, endpoint, return_to, state, and missing fields', async () => {
		const http = new FakeHttpClient();
		const client = new SteamOpenIdClient({ issuerBaseUrl: issuer, http });
		const expectations = { returnTo, state };

		const wrongIdentity = await client.verifyAssertion(
			assertion({
				'openid.claimed_id': `${issuer}/openid/id/76561197960265728`,
				'openid.identity': `${issuer}/openid/id/${parsed.steam64}`
			}),
			expectations
		);
		expect(wrongIdentity).toEqual({ ok: false, code: 'identity_mismatch' });

		const wrongIssuer = await client.verifyAssertion(
			assertion({
				'openid.claimed_id': `https://evil.example.test/openid/id/${parsed.steam64}`,
				'openid.identity': `https://evil.example.test/openid/id/${parsed.steam64}`
			}),
			expectations
		);
		expect(wrongIssuer).toEqual({ ok: false, code: 'identity_mismatch' });

		const wrongEndpoint = await client.verifyAssertion(
			assertion({ 'openid.op_endpoint': 'https://evil.example.test/openid/login' }),
			expectations
		);
		expect(wrongEndpoint).toEqual({ ok: false, code: 'invalid_endpoint' });

		const wrongReturn = await client.verifyAssertion(
			assertion({ 'openid.return_to': buildSteamReturnTo('https://evil.example.test/cb', state) }),
			expectations
		);
		expect(wrongReturn).toEqual({ ok: false, code: 'return_to_mismatch' });

		const wrongState = await client.verifyAssertion(
			assertion({ 'openid.return_to': buildSteamReturnTo(returnTo, 'other-state') }),
			expectations
		);
		expect(wrongState).toEqual({ ok: false, code: 'state_mismatch' });

		const missingField = assertion();
		delete missingField['openid.sig'];
		expect(await client.verifyAssertion(missingField, expectations)).toEqual({
			ok: false,
			code: 'invalid_request'
		});

		const invalidSteam = await client.verifyAssertion(
			assertion({
				'openid.claimed_id': `${issuer}/openid/id/10000000000000000`,
				'openid.identity': `${issuer}/openid/id/10000000000000000`
			}),
			expectations
		);
		expect(invalidSteam).toEqual({ ok: false, code: 'invalid_steam_id' });
		expect(http.calls).toHaveLength(0);
	});

	it('rejects a failed check_authentication response, http error, or network outage', async () => {
		const failedHttp = new FakeHttpClient();
		failedHttp.enqueueResponse({ status: 200, body: 'is_valid:false\n' });
		const failedClient = new SteamOpenIdClient({ issuerBaseUrl: issuer, http: failedHttp });
		expect(await failedClient.verifyAssertion(assertion(), { returnTo, state })).toEqual({
			ok: false,
			code: 'verification_failed'
		});

		const errorHttp = new FakeHttpClient();
		errorHttp.enqueueResponse({ status: 500, body: 'error' });
		const errorClient = new SteamOpenIdClient({ issuerBaseUrl: issuer, http: errorHttp });
		expect(await errorClient.verifyAssertion(assertion(), { returnTo, state })).toEqual({
			ok: false,
			code: 'verification_http_error'
		});

		const offlineHttp = new FakeHttpClient();
		offlineHttp.enqueueFault({ kind: 'network', message: 'synthetic outage' });
		const offlineClient = new SteamOpenIdClient({ issuerBaseUrl: issuer, http: offlineHttp });
		expect(await offlineClient.verifyAssertion(assertion(), { returnTo, state })).toEqual({
			ok: false,
			code: 'verification_unavailable'
		});
	});
});
