import { ConfigError } from '../errors';
import { getAppDatabase } from '../db/client';
import type { AppDatabase } from '../database';
import { createAuthMailer } from '../mail/auth-mailer';
import { getRuntimeMailService, resetRuntimeMailServicesForTests } from '../mail/runtime';
import { AuthService } from './auth-service';
import {
	CSRF_COOKIE_NAME,
	OPENID_STATE_COOKIE_NAME,
	SESSION_COOKIE_NAME,
	createOpenIdState,
	readOpenIdState
} from './cookies';
import {
	assertCsrfAndOrigin,
	ensureCsrfToken,
	normalizeAllowedOrigins
} from './csrf';
import { randomToken } from './crypto';

/**
 * SvelteKit-facing glue for auth routes: runtime config from environment,
 * cookie set/clear helpers, CSRF form checks, and safe redirect validation.
 * Keep this file free of framework imports so services stay unit-testable.
 */

export interface RuntimeEnv {
	readonly [key: string]: string | undefined;
}

export interface AuthRuntimeConfig {
	secret: string;
	allowedOrigins: string[];
	secureCookies: boolean;
	baseUrl: string | null;
}

let fallbackDevSecret: string | null = null;

function getFallbackSecret(): string {
	if (!fallbackDevSecret) fallbackDevSecret = randomToken(32);
	return fallbackDevSecret;
}

export function getAuthRuntimeConfig(env: RuntimeEnv = process.env): AuthRuntimeConfig {
	const explicitOrigins = [
		env.ORIGIN,
		env.PUBLIC_BASE_URL,
		...(env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(',') : [])
	];
	const allowedOrigins = normalizeAllowedOrigins(explicitOrigins);
	const secret =
		typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.length > 0
			? env.SESSION_SECRET
			: getFallbackSecret();

	let secureCookies: boolean;
	if (env.COOKIE_SECURE === '1') secureCookies = true;
	else if (env.COOKIE_SECURE === '0') secureCookies = false;
	else if (allowedOrigins.some((origin) => origin.startsWith('https://'))) secureCookies = true;
	else if (env.NODE_ENV === 'production' && allowedOrigins.length === 0) secureCookies = true;
	else secureCookies = false;

	const baseUrl = (env.ORIGIN ?? env.PUBLIC_BASE_URL ?? null)?.replace(/\/+$/, '') ?? null;

	return { secret, allowedOrigins, secureCookies, baseUrl };
}

/**
 * Process-global runtime AuthService cache. A new AuthService per request
 * would also create a new in-memory rate limiter per request, making login
 * and reset rate limits ineffective. The cache is keyed by the auth-relevant
 * env config and scoped per database handle so tests with their own DB do
 * not share state; tests can clear it with resetRuntimeAuthCachesForTests().
 */
let runtimeAuthServices = new WeakMap<AppDatabase, Map<string, AuthService>>();

const RUNTIME_AUTH_ENV_KEYS = [
	'ORIGIN',
	'PUBLIC_BASE_URL',
	'ALLOWED_ORIGINS',
	'SESSION_SECRET',
	'NODE_ENV',
	'COOKIE_SECURE',
	'STEAM_OPENID_ISSUER',
	'STEAM_OPENID_LOGIN_URL',
	'SITE_TITLE',
	'SITE_TIMEZONE',
	'SMTP_HOST',
	'SMTP_PORT',
	'SMTP_USER',
	'SMTP_PASSWORD',
	'SMTP_FROM',
	'SMTP_FROM_NAME'
] as const;

function runtimeAuthServiceKey(env: RuntimeEnv): string {
	return JSON.stringify(RUNTIME_AUTH_ENV_KEYS.map((key) => [key, env[key] ?? null]));
}

export function resetRuntimeAuthCachesForTests(): void {
	runtimeAuthServices = new WeakMap<AppDatabase, Map<string, AuthService>>();
	resetRuntimeMailServicesForTests();
}

export function getRuntimeAuthService(
	env: RuntimeEnv = process.env,
	db: AppDatabase = getAppDatabase()
): AuthService {
	let services = runtimeAuthServices.get(db);
	if (!services) {
		services = new Map<string, AuthService>();
		runtimeAuthServices.set(db, services);
	}
	const key = runtimeAuthServiceKey(env);
	let service = services.get(key);
	if (!service) {
		const mail = createAuthMailer(getRuntimeMailService(env, db));
		service = new AuthService(db, { env, mail });
		services.set(key, service);
	}
	return service;
}

export interface SvelteCookiesLike {
	get(name: string): string | undefined;
	set(
		name: string,
		value: string,
		options: {
			path?: string;
			httpOnly?: boolean;
			secure?: boolean;
			sameSite?: 'lax' | 'strict' | 'none';
			maxAge?: number;
			expires?: Date;
		}
	): void;
	delete(
		name: string,
		options: { path?: string; httpOnly?: boolean; secure?: boolean; sameSite?: 'lax' | 'strict' | 'none' }
	): void;
}

export interface SvelteRequestEventLike {
	cookies: SvelteCookiesLike;
	request: Request;
	url: URL;
	platform?: unknown;
	setHeaders?: (headers: Record<string, string>) => void;
}

export function sessionCookieOptions(
	expiresAt: Date,
	now: Date,
	runtime: AuthRuntimeConfig
): {
	path: string;
	httpOnly: boolean;
	secure: boolean;
	sameSite: 'lax';
	maxAge: number;
	expires: Date;
} {
	return {
		path: '/',
		httpOnly: true,
		secure: runtime.secureCookies,
		sameSite: 'lax',
		maxAge: Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000)),
		expires: expiresAt
	};
}

export function setSessionCookie(
	cookies: SvelteCookiesLike,
	token: string,
	expiresAt: Date,
	runtime: AuthRuntimeConfig,
	now: Date = new Date()
): void {
	cookies.set(SESSION_COOKIE_NAME, token, sessionCookieOptions(expiresAt, now, runtime));
}

export function clearSessionCookie(cookies: SvelteCookiesLike, runtime: AuthRuntimeConfig): void {
	cookies.delete(SESSION_COOKIE_NAME, {
		path: '/',
		httpOnly: true,
		secure: runtime.secureCookies,
		sameSite: 'lax'
	});
}

export function readSessionToken(cookies: SvelteCookiesLike): string | undefined {
	return cookies.get(SESSION_COOKIE_NAME);
}

export function ensureCsrfCookie(
	cookies: SvelteCookiesLike,
	runtime: AuthRuntimeConfig
): string {
	const result = ensureCsrfToken(runtime.secret, { get: (name) => cookies.get(name) });
	if (result.setCookie) {
		cookies.set(CSRF_COOKIE_NAME, result.cookieValue, {
			path: '/',
			httpOnly: true,
			secure: runtime.secureCookies,
			sameSite: 'lax'
		});
	}
	return result.token;
}

export function allowedOriginsForUrl(runtime: AuthRuntimeConfig, url: URL): string[] {
	return runtime.allowedOrigins.length > 0 ? runtime.allowedOrigins : [url.origin];
}

/**
 * Validate CSRF token and same-origin on a form action. Returns the typed
 * ConfigError when rejected so routes can return a 403 failure without
 * leaking details; returns null when allowed.
 */
export function verifyFormSubmission(
	event: SvelteRequestEventLike,
	formData: FormData,
	runtime: AuthRuntimeConfig
): ConfigError | null {
	const submitted = formData.get('csrf_token');
	try {
		assertCsrfAndOrigin({
			secret: runtime.secret,
			cookies: { get: (name) => event.cookies.get(name) },
			submittedToken: typeof submitted === 'string' ? submitted : null,
			headers: event.request.headers,
			allowedOrigins: allowedOriginsForUrl(runtime, event.url)
		});
		return null;
	} catch (error) {
		if (error instanceof ConfigError) return error;
		throw error;
	}
}

/** Only allow local absolute paths as return-to targets (no open redirects). */
export function safeRedirectTarget(value: unknown, fallback = '/account'): string {
	if (typeof value !== 'string') return fallback;
	const trimmed = value.trim();
	if (!trimmed.startsWith('/')) return fallback;
	if (trimmed.startsWith('//')) return fallback;
	if (trimmed.includes('\\') || /[\u0000-\u001f\u007f]/.test(trimmed)) return fallback;
	try {
		const parsed = new URL(trimmed, 'http://local.invalid');
		if (parsed.origin !== 'http://local.invalid') return fallback;
		return `${parsed.pathname}${parsed.search}${parsed.hash}`;
	} catch {
		return fallback;
	}
}

export function steamReturnTo(runtime: AuthRuntimeConfig, url: URL): string {
	const base = runtime.baseUrl ?? url.origin;
	return `${base.replace(/\/+$/, '')}/login/steam/callback`;
}

export function steamRealm(runtime: AuthRuntimeConfig, url: URL): string {
	return runtime.baseUrl ?? url.origin;
}

export function issueOpenIdState(
	cookies: SvelteCookiesLike,
	runtime: AuthRuntimeConfig
): { state: string; cookieValue: string } {
	const created = createOpenIdState(runtime.secret);
	cookies.set(OPENID_STATE_COOKIE_NAME, created.cookieValue, {
		path: '/login/steam',
		httpOnly: true,
		secure: runtime.secureCookies,
		sameSite: 'lax',
		maxAge: 600
	});
	return { state: created.value, cookieValue: created.cookieValue };
}

export function readOpenIdStateCookie(
	cookies: SvelteCookiesLike,
	runtime: AuthRuntimeConfig
): { state: string; rawCookieValue: string } | null {
	const cookieValue = cookies.get(OPENID_STATE_COOKIE_NAME);
	const state = readOpenIdState(runtime.secret, cookieValue);
	if (!state) return null;
	return { state, rawCookieValue: cookieValue! };
}

export function clearOpenIdStateCookie(
	cookies: SvelteCookiesLike,
	runtime: AuthRuntimeConfig
): void {
	cookies.delete(OPENID_STATE_COOKIE_NAME, {
		path: '/login/steam',
		httpOnly: true,
		secure: runtime.secureCookies,
		sameSite: 'lax'
	});
}

/** Best-effort client address for auth rate limiting; never logged. */
export function getClientIp(event: { getClientAddress?: () => string }): string | undefined {
	try {
		return event.getClientAddress?.() ?? undefined;
	} catch {
		return undefined;
	}
}

/** Attach Retry-After to 429/423 responses produced by typed auth errors. */
export function setRetryAfterHeader(
	event: Pick<SvelteRequestEventLike, 'setHeaders'>,
	error: ConfigError
): void {
	const seconds = error.details?.retryAfterSeconds;
	if (
		typeof seconds === 'number' &&
		Number.isFinite(seconds) &&
		seconds > 0 &&
		typeof event.setHeaders === 'function'
	) {
		event.setHeaders({ 'retry-after': String(Math.ceil(seconds)) });
	}
}
