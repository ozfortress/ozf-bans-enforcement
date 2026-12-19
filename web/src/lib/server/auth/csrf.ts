import { ConfigError } from '../errors';
import { constantTimeEqual } from './crypto';
import {
	CSRF_COOKIE_NAME,
	createCsrfCookieValue,
	readCookie,
	readCsrfToken,
	type CookieSource
} from './cookies';

/**
 * CSRF and same-origin protection for state-changing requests.
 *
 * CSRF uses a signed double-submit cookie: the cookie is HttpOnly and holds
 * `<random token>.<HMAC(secret, "csrf:" + token)>`; the server-rendered form
 * embeds the raw token as a hidden field. A request passes only when the
 * Origin (or Referer fallback) matches the configured site origin AND the
 * submitted token matches the signed cookie token in constant time.
 *
 * Missing Origin/Referer on an unsafe request is rejected, not silently
 * allowed; browser form posts always send Origin.
 */

export interface HeaderReader {
	get(name: string): string | null;
}

export type OriginFailure = 'origin_missing' | 'origin_mismatch' | 'cross_site';
export type CsrfFailure = 'csrf_missing' | 'csrf_invalid';

export type CsrfOriginResult =
	| { ok: true }
	| { ok: false; code: OriginFailure | CsrfFailure };

export function normalizeOrigin(input: string): string | null {
	const trimmed = input.trim();
	if (!trimmed) return null;
	try {
		const url = new URL(trimmed);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		return url.origin.toLowerCase();
	} catch {
		return null;
	}
}

export function normalizeAllowedOrigins(
	origins: ReadonlyArray<string | null | undefined>
): string[] {
	const result: string[] = [];
	for (const candidate of origins) {
		if (!candidate) continue;
		const normalized = normalizeOrigin(candidate);
		if (normalized && !result.includes(normalized)) result.push(normalized);
	}
	return result;
}

export function isOriginAllowed(origin: string, allowedOrigins: readonly string[]): boolean {
	const normalized = normalizeOrigin(origin);
	if (!normalized) return false;
	return allowedOrigins.some((allowed) => normalizeOrigin(allowed) === normalized);
}

export function checkRequestOrigin(
	headers: HeaderReader,
	allowedOrigins: readonly string[]
): { ok: true } | { ok: false; code: OriginFailure } {
	const allowed = normalizeAllowedOrigins(allowedOrigins);

	const fetchSite = headers.get('sec-fetch-site');
	if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
		return { ok: false, code: 'cross_site' };
	}

	const origin = headers.get('origin');
	if (origin !== null && origin.trim() !== '') {
		if (!isOriginAllowed(origin, allowed)) {
			return { ok: false, code: 'origin_mismatch' };
		}
		return { ok: true };
	}

	const referer = headers.get('referer');
	if (referer !== null && referer.trim() !== '') {
		if (!isOriginAllowed(referer, allowed)) {
			return { ok: false, code: 'origin_mismatch' };
		}
		return { ok: true };
	}

	return { ok: false, code: 'origin_missing' };
}

export interface VerifyCsrfInput {
	secret: string;
	cookies: CookieSource;
	submittedToken: string | null | undefined;
	headers?: HeaderReader;
	allowedOrigins?: readonly string[];
}

export function verifyCsrfToken(input: VerifyCsrfInput): { ok: true } | { ok: false; code: CsrfFailure } {
	const cookieValue = readCookie(input.cookies, CSRF_COOKIE_NAME);
	const cookieToken = readCsrfToken(input.secret, cookieValue);
	if (!cookieToken) return { ok: false, code: 'csrf_missing' };
	if (typeof input.submittedToken !== 'string' || input.submittedToken.length === 0) {
		return { ok: false, code: 'csrf_missing' };
	}
	if (!constantTimeEqual(cookieToken, input.submittedToken)) {
		return { ok: false, code: 'csrf_invalid' };
	}
	return { ok: true };
}

export function verifyCsrfAndOrigin(input: VerifyCsrfInput): CsrfOriginResult {
	if (input.headers && input.allowedOrigins) {
		const originResult = checkRequestOrigin(input.headers, input.allowedOrigins);
		if (!originResult.ok) return originResult;
	}
	return verifyCsrfToken(input);
}

export interface EnsureCsrfCookieResult {
	token: string;
	cookieValue: string;
	/** True when a fresh signed cookie value must be set on the response. */
	setCookie: boolean;
}

/**
 * Return the current CSRF token, minting a signed cookie value when missing
 * or invalid. Route handlers persist `cookieValue` with `buildCsrfCookie`
 * when `setCookie` is true.
 */
export function ensureCsrfToken(
	secret: string,
	cookies: CookieSource
): EnsureCsrfCookieResult {
	const existingCookie = readCookie(cookies, CSRF_COOKIE_NAME);
	const existingToken = readCsrfToken(secret, existingCookie);
	if (existingToken) {
		return { token: existingToken, cookieValue: existingCookie!, setCookie: false };
	}
	const fresh = createCsrfCookieValue(secret);
	return { token: fresh.value, cookieValue: fresh.cookieValue, setCookie: true };
}

export function assertCsrfAndOrigin(input: VerifyCsrfInput): void {
	const result = verifyCsrfAndOrigin(input);
	if (result.ok) return;
	if (
		result.code === 'origin_missing' ||
		result.code === 'origin_mismatch' ||
		result.code === 'cross_site'
	) {
		throw new ConfigError('auth.origin_rejected', 'Request origin is not allowed', {
			status: 403,
			details: { reason: result.code }
		});
	}
	throw new ConfigError('auth.csrf_rejected', 'CSRF token is missing or invalid', {
		status: 403,
		details: { reason: result.code }
	});
}

