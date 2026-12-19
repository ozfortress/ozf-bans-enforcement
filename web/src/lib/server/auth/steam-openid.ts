import { parseSteamId } from '../domain/identity';
import type { Clock } from '../audit';

/**
 * Steam OpenID 2.0 login helper.
 *
 * - `buildLoginUrl()` builds the `checkid_setup` redirect URL.
 * - `verifyAssertion()` validates the callback fields, checks the claimed
 *   identity against the configured issuer (`<issuer>/openid/id/<steam64>`),
 *   verifies the `return_to`/state binding, then performs server-side
 *   `check_authentication` against the configured OpenID endpoint. The issuer
 *   base URL, login endpoint, and HTTP client are injectable so tests can run
 *   a deterministic fake issuer without network access.
 *
 * The returned identity is always a canonical parsed SteamID; malformed or
 * mismatched claims are rejected before any session or admin state changes.
 */

export interface SteamOpenIdHttpClient {
	fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export interface SteamOpenIdClientOptions {
	http?: SteamOpenIdHttpClient;
	/** Issuer origin, e.g. `https://steamcommunity.com` (no trailing slash). */
	issuerBaseUrl?: string;
	/** OpenID endpoint; defaults to `<issuerBaseUrl>/openid/login`. */
	loginUrl?: string;
	/** Optional clock used only to bound verification requests in tests. */
	clock?: Clock;
}

export interface SteamLoginUrlOptions {
	returnTo: string;
	realm: string;
	state: string;
}

export interface SteamAssertionExpectations {
	returnTo: string;
	state: string;
}

export type SteamOpenIdErrorCode =
	| 'invalid_request'
	| 'invalid_endpoint'
	| 'return_to_mismatch'
	| 'state_mismatch'
	| 'identity_mismatch'
	| 'invalid_steam_id'
	| 'verification_http_error'
	| 'verification_failed'
	| 'verification_unavailable';

export type SteamAssertionResult =
	| {
			ok: true;
			steam64: string;
			steam2: string;
			steam3: string;
			accountId: number;
			claimedId: string;
	  }
	| { ok: false; code: SteamOpenIdErrorCode };

export const STEAM_OPENID_NS = 'http://specs.openid.net/auth/2.0';
export const STEAM_IDENTIFIER_SELECT = 'http://specs.openid.net/auth/2.0/identifier_select';
export const DEFAULT_STEAM_ISSUER = 'https://steamcommunity.com';

const REQUIRED_ASSERTION_FIELDS = [
	'openid.mode',
	'openid.ns',
	'openid.op_endpoint',
	'openid.return_to',
	'openid.claimed_id',
	'openid.identity',
	'openid.response_nonce',
	'openid.assoc_handle',
	'openid.signed',
	'openid.sig'
] as const;

function normalizeBaseUrl(value: string): string {
	return value.replace(/\/+$/, '');
}

function normalizeEndpoint(value: string): string | null {
	try {
		const url = new URL(value);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
	} catch {
		return null;
	}
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildSteamReturnTo(returnTo: string, state: string): string {
	const url = new URL(returnTo);
	url.searchParams.set('state', state);
	return url.toString();
}

function normalizeAssertionParams(
	input: Record<string, string | undefined> | URLSearchParams
): Record<string, string> | null {
	const result: Record<string, string> = {};
	if (input instanceof URLSearchParams) {
		const seen = new Set<string>();
		for (const [key, value] of input.entries()) {
			if (seen.has(key)) return null;
			seen.add(key);
			result[key] = value;
		}
		return result;
	}
	for (const [key, value] of Object.entries(input)) {
		if (value === undefined) continue;
		if (typeof value !== 'string') return null;
		result[key] = value;
	}
	return result;
}

export class SteamOpenIdClient {
	private readonly http: SteamOpenIdHttpClient;
	private readonly issuerBaseUrl: string;
	private readonly loginUrl: string;

	constructor(options: SteamOpenIdClientOptions = {}) {
		this.http = options.http ?? { fetch: (input, init) => fetch(input, init) };
		this.issuerBaseUrl = normalizeBaseUrl(options.issuerBaseUrl ?? DEFAULT_STEAM_ISSUER);
		const configuredLoginUrl = options.loginUrl ?? `${this.issuerBaseUrl}/openid/login`;
		const normalized = normalizeEndpoint(configuredLoginUrl);
		if (!normalized) throw new TypeError('SteamOpenIdClient requires a valid loginUrl');
		this.loginUrl = normalized;
	}

	buildLoginUrl(options: SteamLoginUrlOptions): string {
		const params = new URLSearchParams();
		params.set('openid.ns', STEAM_OPENID_NS);
		params.set('openid.mode', 'checkid_setup');
		params.set('openid.return_to', buildSteamReturnTo(options.returnTo, options.state));
		params.set('openid.realm', options.realm);
		params.set('openid.identity', STEAM_IDENTIFIER_SELECT);
		params.set('openid.claimed_id', STEAM_IDENTIFIER_SELECT);
		return `${this.loginUrl}?${params.toString()}`;
	}

	async verifyAssertion(
		rawParams: Record<string, string | undefined> | URLSearchParams,
		expected: SteamAssertionExpectations
	): Promise<SteamAssertionResult> {
		const params = normalizeAssertionParams(rawParams);
		if (!params) return { ok: false, code: 'invalid_request' };

		for (const field of REQUIRED_ASSERTION_FIELDS) {
			if (typeof params[field] !== 'string' || params[field].length === 0) {
				return { ok: false, code: 'invalid_request' };
			}
		}
		if (params['openid.mode'] !== 'id_res') {
			return { ok: false, code: 'invalid_request' };
		}
		if (params['openid.ns'] !== STEAM_OPENID_NS) {
			return { ok: false, code: 'invalid_request' };
		}

		const opEndpoint = normalizeEndpoint(params['openid.op_endpoint']!);
		if (!opEndpoint || opEndpoint !== this.loginUrl) {
			return { ok: false, code: 'invalid_endpoint' };
		}

		// return_to must point at our callback and carry the same state.
		let returnToUrl: URL;
		let expectedReturnToUrl: URL;
		try {
			returnToUrl = new URL(params['openid.return_to']!);
			expectedReturnToUrl = new URL(buildSteamReturnTo(expected.returnTo, expected.state));
		} catch {
			return { ok: false, code: 'return_to_mismatch' };
		}
		if (
			returnToUrl.origin !== expectedReturnToUrl.origin ||
			returnToUrl.pathname !== expectedReturnToUrl.pathname
		) {
			return { ok: false, code: 'return_to_mismatch' };
		}
		const returnedState = returnToUrl.searchParams.get('state');
		if (returnedState !== expected.state) {
			return { ok: false, code: 'state_mismatch' };
		}

		// claimed_id and identity must both reference the configured issuer
		// and resolve to the same 17-digit Steam64.
		const idPattern = new RegExp(
			`^${escapeRegExp(this.issuerBaseUrl)}/openid/id/(\\d{17})$`
		);
		const claimedMatch = idPattern.exec(params['openid.claimed_id']!);
		const identityMatch = idPattern.exec(params['openid.identity']!);
		if (!claimedMatch || !identityMatch || claimedMatch[1] !== identityMatch[1]) {
			return { ok: false, code: 'identity_mismatch' };
		}

		let parsed;
		try {
			parsed = parseSteamId(claimedMatch[1]);
		} catch {
			return { ok: false, code: 'invalid_steam_id' };
		}

		// OpenID 2.0 stateless verification: send every received openid.*
		// field back to the verified OP endpoint with mode=check_authentication.
		const verifyParams = new URLSearchParams();
		for (const key of Object.keys(params).sort()) {
			if (!key.startsWith('openid.')) continue;
			verifyParams.set(key, key === 'openid.mode' ? 'check_authentication' : params[key]!);
		}

		let response: Response;
		try {
			response = await this.http.fetch(this.loginUrl, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					accept: 'text/plain'
				},
				body: verifyParams.toString()
			});
		} catch {
			return { ok: false, code: 'verification_unavailable' };
		}

		if (!response.ok) {
			return { ok: false, code: 'verification_http_error' };
		}

		const body = await response.text();
		const fields = new Map<string, string>();
		for (const line of body.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			const colon = trimmed.indexOf(':');
			if (colon <= 0) continue;
			fields.set(trimmed.slice(0, colon).trim().toLowerCase(), trimmed.slice(colon + 1).trim());
		}
		if (fields.get('is_valid') !== 'true') {
			return { ok: false, code: 'verification_failed' };
		}
		if (fields.has('ns') && fields.get('ns') !== STEAM_OPENID_NS) {
			return { ok: false, code: 'verification_failed' };
		}

		return {
			ok: true,
			steam64: parsed.steam64,
			steam2: parsed.steam2,
			steam3: parsed.steam3,
			accountId: parsed.accountId,
			claimedId: params['openid.claimed_id']!
		};
	}
}
