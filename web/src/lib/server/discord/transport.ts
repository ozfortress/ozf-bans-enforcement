/**
 * Outbound Discord webhook HTTP transport with timeout and 429 handling.
 *
 * The URL exists only as a function argument for the outbound request and is
 * never included in results, errors, or logs. Errors are reduced to stable
 * machine codes (`timeout`, `network_error`, `http_<status>`, `rate_limited`).
 */

import {
	DEFAULT_DISCORD_TIMEOUT_MS,
	MAX_DISCORD_RETRY_AFTER_MS,
	type DiscordHttpOutcome
} from './schedule';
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

/**
 * Parse a Retry-After header or Discord JSON `retry_after` (seconds).
 * Invalid, non-finite, negative, past-date, or over-cap values return null so
 * the planner falls back to normal exponential backoff instead of creating
 * an invalid/stuck next-attempt timestamp.
 */
export function parseRetryAfterMs(value: unknown): number | null {
	if (typeof value === 'number') {
		if (!Number.isFinite(value) || value < 0) return null;
		const ms = Math.ceil(value * 1000);
		if (!Number.isFinite(ms) || ms > MAX_DISCORD_RETRY_AFTER_MS) return null;
		return ms;
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed === '') return null;
		if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
			return parseRetryAfterMs(Number(trimmed));
		}
		const dateMs = Date.parse(trimmed);
		if (Number.isFinite(dateMs)) {
			const delta = dateMs - Date.now();
			if (delta <= 0 || delta > MAX_DISCORD_RETRY_AFTER_MS) return null;
			return delta;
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
