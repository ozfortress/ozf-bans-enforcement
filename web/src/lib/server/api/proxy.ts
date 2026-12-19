import { tryParseIpAddress } from '../domain/identity';

/**
 * Trusted client IP resolution for the public API rate limiter.
 *
 * In production SvelteKit's adapter-node is the source of truth when
 * `ADDRESS_HEADER=X-Forwarded-For` and `XFF_DEPTH=<trusted proxies>` are set:
 * `event.getClientAddress()` already returns the client entry from the right
 * side of X-Forwarded-For, so attacker-supplied left-hand entries are ignored.
 *
 * `TRUST_PROXY_HOPS` is an equivalent app-level setting (used by Coolify):
 * when `ADDRESS_HEADER` is not configured, the resolver selects the
 * `TRUST_PROXY_HOPS`-th address from the right. With no trusted-proxy
 * configuration at all, X-Forwarded-For is never consulted and only the
 * adapter/socket address is used.
 */
export interface ClientAddressEventLike {
	getClientAddress?: () => string;
	request?: {
		headers?: {
			get(name: string): string | null;
		};
	};
}

export type ProxyEnv = Readonly<Record<string, string | undefined>>;

function parsePositiveInteger(raw: string | undefined): number | null {
	if (raw === undefined) return null;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function trustedProxyHops(env: ProxyEnv): number {
	const explicitRaw = env.TRUST_PROXY_HOPS ?? env.XFF_DEPTH;
	if (explicitRaw !== undefined && explicitRaw.trim() !== '') {
		return parsePositiveInteger(explicitRaw) ?? 0;
	}
	if (env.ADDRESS_HEADER !== undefined && env.ADDRESS_HEADER.trim() !== '') {
		// adapter-node defaults XFF_DEPTH to 1 when ADDRESS_HEADER is set.
		return 1;
	}
	return 0;
}

function normalizeClientAddress(raw: string | null | undefined): string | null {
	if (typeof raw !== 'string') return null;
	let trimmed = raw.trim();
	if (trimmed === '' || trimmed.length > 128) return null;
	if (trimmed.startsWith('"') && trimmed.endsWith('"')) trimmed = trimmed.slice(1, -1).trim();
	// Strip an optional :port suffix from bare IPv4 entries.
	const hostPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(trimmed);
	if (hostPort) trimmed = hostPort[1];
	const parsed = tryParseIpAddress(trimmed);
	if (parsed) return parsed.ip;
	// Keep unusual socket addresses (e.g. platform placeholders) stable and
	// bounded; they are only used as opaque rate-limit bucket keys.
	return trimmed.toLowerCase();
}

function headerValue(event: ClientAddressEventLike, name: string): string | null {
	try {
		return event.request?.headers?.get(name) ?? null;
	} catch {
		return null;
	}
}

function pickFromForwardedFor(value: string | null, hops: number): string | null {
	if (value === null || hops < 1) return null;
	const addresses = value.split(',');
	if (addresses.length < hops) return null;
	const selected = addresses[addresses.length - hops]?.trim() ?? '';
	return normalizeClientAddress(selected);
}

function safeAdapterAddress(event: ClientAddressEventLike): string | null {
	if (typeof event.getClientAddress !== 'function') return null;
	try {
		return normalizeClientAddress(event.getClientAddress());
	} catch {
		return null;
	}
}

export function resolveClientIp(
	event: ClientAddressEventLike,
	env: ProxyEnv = process.env
): string {
	const hops = trustedProxyHops(env);
	const addressHeader = (env.ADDRESS_HEADER ?? '').trim().toLowerCase();

	// TRUST_PROXY_HOPS/XFF_DEPTH without ADDRESS_HEADER: adapter-node is not
	// parsing the header for us, so apply the trusted-hop rule ourselves.
	if (!addressHeader && hops > 0) {
		const forwarded = pickFromForwardedFor(headerValue(event, 'x-forwarded-for'), hops);
		if (forwarded) return forwarded;
	}

	// Prefer SvelteKit/adapter-node's client address whenever available.
	const adapter = safeAdapterAddress(event);
	if (adapter) return adapter;

	// Direct handler callers/tests without an adapter: mirror adapter-node's
	// configured header extraction only when a trusted proxy hop is configured.
	if (addressHeader && hops > 0) {
		const raw = headerValue(event, addressHeader);
		const selected =
			addressHeader === 'x-forwarded-for'
				? pickFromForwardedFor(raw, hops)
				: normalizeClientAddress(raw);
		if (selected) return selected;
	}

	return 'unknown';
}
