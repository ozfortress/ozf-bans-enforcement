/**
 * Outbound Discord webhook HTTP transport with timeout and 429 handling.
 *
 * The URL exists only as a function argument for the outbound request and is
 * never included in results, errors, or logs. Errors are reduced to stable
 * machine codes (`timeout`, `network_error`, `http_<status>`, `rate_limited`).
 */

import { DEFAULT_DISCORD_TIMEOUT_MS, type DiscordHttpOutcome } from './schedule';
import type { DiscordWebhookPayload } from './events';

export interface DiscordFetchResponse {
	status: number;
	headers: { get(name: string): string | null };
	text(): Promise<string>;
}

export type DiscordFetch = (
	url: string,
	init: {
		method: string;
		headers: Record<string, string>;
		body: string;
		signal?: AbortSignal;
	}
) => Promise<DiscordFetchResponse>;

export interface DiscordTransportOptions {
	fetchImpl?: DiscordFetch;
	timeoutMs?: number;
}

/** Parse a Retry-After header or Discord JSON `retry_after` (seconds). */
export function parseRetryAfterMs(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
		return Math.ceil(value * 1000);
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed === '') return null;
		const seconds = Number(trimmed);
		if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
		const dateMs = Date.parse(trimmed);
		if (Number.isFinite(dateMs)) {
			const delta = dateMs - Date.now();
			return delta > 0 ? delta : 0;
		}
	}
	return null;
}

function retryAfterFromBody(text: string): number | null {
	try {
		const parsed = JSON.parse(text) as Record<string, unknown>;
		if (parsed && typeof parsed === 'object' && 'retry_after' in parsed) {
			return parseRetryAfterMs(parsed.retry_after);
		}
	} catch {
		// Non-JSON error bodies are ignored.
	}
	return null;
}

function maxRetryAfter(a: number | null, b: number | null): number | null {
	if (a === null) return b;
	if (b === null) return a;
	return Math.max(a, b);
}

/**
 * POST a payload to a Discord webhook. Never throws for network/HTTP errors;
 * returns a sanitized outcome for the worker/decision layer.
 */
export async function postDiscordWebhook(
	url: string,
	payload: DiscordWebhookPayload,
	options: DiscordTransportOptions = {}
): Promise<DiscordHttpOutcome> {
	const fetchImpl: DiscordFetch =
		options.fetchImpl ??
		((input, init) => globalThis.fetch(input, init) as unknown as Promise<DiscordFetchResponse>);
	const timeoutMs =
		typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
			? options.timeoutMs
			: DEFAULT_DISCORD_TIMEOUT_MS;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	timer.unref?.();

	try {
		const response = await fetchImpl(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
			signal: controller.signal
		});
		const status = response.status;
		const text = await response.text().catch(() => '');
		if (status >= 200 && status < 300) {
			return { ok: true, status, errorCode: null, retryAfterMs: null };
		}
		if (status === 429) {
			const headerMs = parseRetryAfterMs(response.headers.get('retry-after'));
			const bodyMs = retryAfterFromBody(text);
			return {
				ok: false,
				status,
				errorCode: 'rate_limited',
				retryAfterMs: maxRetryAfter(headerMs, bodyMs)
			};
		}
		return {
			ok: false,
			status,
			errorCode: `http_${status}`,
			retryAfterMs: null
		};
	} catch (error) {
		const aborted =
			controller.signal.aborted ||
			(error instanceof Error &&
				(error.name === 'AbortError' || error.name === 'TimeoutError'));
		return {
			ok: false,
			status: null,
			errorCode: aborted ? 'timeout' : 'network_error',
			retryAfterMs: null
		};
	} finally {
		clearTimeout(timer);
	}
}
