import { constantTimeEqual, hmacSha256Hex, randomToken } from './crypto';

/**
 * Cookie serialization, parsing, and signed opaque values for session, CSRF,
 * and OpenID state cookies. Session cookies carry a random opaque token whose
 * SHA-256 hash is stored in the `sessions` table; no session state lives in
 * the cookie itself and nothing depends on PHP sessions.
 */

export const SESSION_COOKIE_NAME = 'ozf_session';
export const CSRF_COOKIE_NAME = 'ozf_csrf';
export const OPENID_STATE_COOKIE_NAME = 'ozf_openid_state';

export interface CookieSerializeOptions {
	httpOnly?: boolean;
	secure?: boolean;
	sameSite?: 'Lax' | 'Strict' | 'None';
	path?: string;
	/** Lifetime in seconds. Omit for a browser-session cookie. */
	maxAge?: number;
	expires?: Date;
}

export interface CookieReader {
	get(name: string): string | undefined | null;
}

export type CookieSource = CookieReader | Readonly<Record<string, string | undefined>>;

const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function assertCookieName(name: string): void {
	if (!COOKIE_NAME_RE.test(name)) {
		throw new TypeError('Invalid cookie name');
	}
}

function assertCookieValue(value: string): void {
	if (/[\r\n;]/.test(value)) {
		throw new TypeError('Invalid cookie value');
	}
}

export function serializeCookie(
	name: string,
	value: string,
	options: CookieSerializeOptions = {}
): string {
	assertCookieName(name);
	assertCookieValue(value);
	const parts = [`${name}=${value}`];
	parts.push(`Path=${options.path ?? '/'}`);
	if (options.maxAge !== undefined) {
		if (!Number.isFinite(options.maxAge)) throw new TypeError('Invalid cookie maxAge');
		parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
	}
	if (options.expires) {
		if (Number.isNaN(options.expires.getTime())) throw new TypeError('Invalid cookie expires');
		parts.push(`Expires=${options.expires.toUTCString()}`);
	}
	if (options.httpOnly) parts.push('HttpOnly');
	if (options.secure) parts.push('Secure');
	parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
	return parts.join('; ');
}

export function serializeClearCookie(
	name: string,
	options: Pick<CookieSerializeOptions, 'httpOnly' | 'secure' | 'sameSite' | 'path'> = {}
): string {
	const parts = [
		`${name}=`,
		`Path=${options.path ?? '/'}`,
		'Max-Age=0',
		'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
	];
	if (options.httpOnly) parts.push('HttpOnly');
	if (options.secure) parts.push('Secure');
	parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
	return parts.join('; ');
}

export function parseCookieHeader(header: string | null | undefined): Record<string, string> {
	const result: Record<string, string> = {};
	if (!header) return result;
	for (const part of header.split(';')) {
		const separator = part.indexOf('=');
		if (separator === -1) continue;
		const rawName = part.slice(0, separator).trim();
		if (!rawName) continue;
		const rawValue = part.slice(separator + 1).trim();
		let value = rawValue;
		try {
			value = decodeURIComponent(rawValue);
		} catch {
			// Keep the raw value when percent-decoding fails.
		}
		if (!(rawName in result)) result[rawName] = value;
	}
	return result;
}

export function readCookie(source: CookieSource, name: string): string | undefined {
	if (typeof (source as CookieReader).get === 'function') {
		const value = (source as CookieReader).get(name);
		return value ?? undefined;
	}
	return (source as Readonly<Record<string, string | undefined>>)[name];
}

// ---------------------------------------------------------------------------
// Signed opaque values (CSRF token cookie, OpenID state cookie)
// ---------------------------------------------------------------------------

export interface SignedCookieValue {
	value: string;
	cookieValue: string;
}

export function signPurposeValue(secret: string, purpose: string, value: string): string {
	const signature = hmacSha256Hex(secret, `${purpose}:${value}`);
	return `${value}.${signature}`;
}

export function verifyPurposeValue(
	secret: string,
	purpose: string,
	cookieValue: string | null | undefined
): string | null {
	if (typeof cookieValue !== 'string' || cookieValue.length === 0 || cookieValue.length > 512) {
		return null;
	}
	const separator = cookieValue.lastIndexOf('.');
	if (separator <= 0 || separator === cookieValue.length - 1) return null;
	const value = cookieValue.slice(0, separator);
	const signature = cookieValue.slice(separator + 1);
	const expected = hmacSha256Hex(secret, `${purpose}:${value}`);
	if (!constantTimeEqual(signature, expected)) return null;
	return value;
}

export function createSignedCookieValue(
	secret: string,
	purpose: string,
	value: string = randomToken(32)
): SignedCookieValue {
	return { value, cookieValue: signPurposeValue(secret, purpose, value) };
}

export function createCsrfCookieValue(secret: string): SignedCookieValue {
	return createSignedCookieValue(secret, 'csrf');
}

export function readCsrfToken(secret: string, cookieValue: string | null | undefined): string | null {
	return verifyPurposeValue(secret, 'csrf', cookieValue);
}

export function createOpenIdState(secret: string): SignedCookieValue {
	return createSignedCookieValue(secret, 'openid-state', randomToken(24));
}

export function readOpenIdState(secret: string, cookieValue: string | null | undefined): string | null {
	return verifyPurposeValue(secret, 'openid-state', cookieValue);
}

// ---------------------------------------------------------------------------
// Session cookie builders
// ---------------------------------------------------------------------------

export interface SessionCookieOptions {
	secure: boolean;
	/** Current instant used to compute Max-Age; defaults to expiry-based calculation. */
	now?: Date;
}

export function buildSessionCookie(
	token: string,
	expiresAt: Date,
	options: SessionCookieOptions
): string {
	const now = options.now ?? new Date();
	const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
	return serializeCookie(SESSION_COOKIE_NAME, token, {
		httpOnly: true,
		secure: options.secure,
		sameSite: 'Lax',
		path: '/',
		maxAge,
		expires: expiresAt
	});
}

export function clearSessionCookieHeader(secure: boolean): string {
	return serializeClearCookie(SESSION_COOKIE_NAME, {
		httpOnly: true,
		secure,
		sameSite: 'Lax',
		path: '/'
	});
}

export function buildCsrfCookie(cookieValue: string, options: { secure: boolean }): string {
	return serializeCookie(CSRF_COOKIE_NAME, cookieValue, {
		httpOnly: true,
		secure: options.secure,
		sameSite: 'Lax',
		path: '/'
	});
}

export function buildOpenIdStateCookie(stateCookieValue: string, options: { secure: boolean }): string {
	return serializeCookie(OPENID_STATE_COOKIE_NAME, stateCookieValue, {
		httpOnly: true,
		secure: options.secure,
		sameSite: 'Lax',
		path: '/login/steam',
		maxAge: 600
	});
}

export function clearOpenIdStateCookieHeader(secure: boolean): string {
	return serializeClearCookie(OPENID_STATE_COOKIE_NAME, {
		httpOnly: true,
		secure,
		sameSite: 'Lax',
		path: '/login/steam'
	});
}
