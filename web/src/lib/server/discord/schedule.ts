/**
 * Pure retry/backoff decision logic for the Discord outbox worker.
 *
 * All delays are computed from an injected clock by the caller (worker) so
 * tests can advance a FakeClock and assert schedules without real waits.
 */

export const DEFAULT_DISCORD_MAX_ATTEMPTS = 5;
export const DEFAULT_DISCORD_RETRY_BASE_MS = 30_000;
export const DEFAULT_DISCORD_MAX_RETRY_DELAY_MS = 15 * 60_000;
export const DEFAULT_DISCORD_LEASE_MS = 60_000;
export const DEFAULT_DISCORD_WORKER_POLL_MS = 250;
export const DEFAULT_DISCORD_BATCH_SIZE = 10;
export const DEFAULT_DISCORD_TIMEOUT_MS = 5_000;
/** Upper bound for a server-supplied Retry-After (one day); larger values fall back to backoff. */
export const MAX_DISCORD_RETRY_AFTER_MS = 24 * 60 * 60_000;
export const DEFAULT_DISCORD_RATE_LIMIT_FALLBACK_MS = 1_000;

export interface DiscordHttpOutcome {
	ok: boolean;
	status: number | null;
	errorCode: string | null;
	retryAfterMs: number | null;
}

export type DiscordDeliveryDecision =
	| { kind: 'delivered'; attempts: number; errorCode: null }
	| { kind: 'retry'; attempts: number; delayMs: number; errorCode: string }
	| { kind: 'dead_letter'; attempts: number; errorCode: string };

export function computeDiscordBackoffMs(baseMs: number, maxMs: number, attempt: number): number {
	const exponent = Math.max(0, attempt - 1);
	const delay = baseMs * 2 ** exponent;
	return Math.min(Number.isFinite(delay) ? delay : maxMs, maxMs);
}

export function isRetryableDiscordOutcome(outcome: DiscordHttpOutcome): boolean {
	if (outcome.ok) return false;
	if (outcome.status === 429) return true;
	if (outcome.status !== null && outcome.status >= 500) return true;
	if (outcome.status !== null && outcome.status >= 400 && outcome.status < 500) return false;
	if (outcome.status !== null) return false;
	const code = outcome.errorCode ?? '';
	return code === 'timeout' || code === 'network_error' || code === 'rate_limited';
}

/**
 * Decide what to do after one delivery attempt.
 * - 2xx: delivered.
 * - 429: retry with Retry-After (or fallback), then dead-letter at max attempts.
 * - 5xx/timeout/network: exponential backoff, then dead-letter at max attempts.
 * - other 4xx (and unclassified non-2xx): permanent dead-letter immediately.
 */
export function planDiscordAttempt(params: {
	outcome: DiscordHttpOutcome;
	priorAttempts: number;
	maxAttempts: number;
	retryBaseMs: number;
	maxRetryDelayMs: number;
}): DiscordDeliveryDecision {
	const { outcome, priorAttempts, maxAttempts, retryBaseMs, maxRetryDelayMs } = params;
	const attempts = priorAttempts + 1;
	const status = outcome.status;
	const isRateLimited = status === 429 || outcome.errorCode === 'rate_limited';
	const errorCode = isRateLimited
		? 'rate_limited'
		: (outcome.errorCode ?? (status !== null ? `http_${status}` : 'unknown_error'));

	if (outcome.ok) {
		return { kind: 'delivered', attempts, errorCode: null };
	}

	const permanent =
		!isRetryableDiscordOutcome(outcome) ||
		(status !== null && status >= 400 && status < 500 && status !== 429);
	if (permanent) {
		return { kind: 'dead_letter', attempts, errorCode };
	}

	if (attempts >= maxAttempts) {
		return { kind: 'dead_letter', attempts, errorCode };
	}

	if (isRateLimited) {
		const retryAfter = outcome.retryAfterMs;
		const bounded =
			retryAfter !== null &&
			Number.isFinite(retryAfter) &&
			retryAfter >= 0 &&
			retryAfter <= MAX_DISCORD_RETRY_AFTER_MS
				? retryAfter
				: null;
		return {
			kind: 'retry',
			attempts,
			delayMs:
				bounded ?? computeDiscordBackoffMs(retryBaseMs, maxRetryDelayMs, attempts),
			errorCode: 'rate_limited'
		};
	}

	return {
		kind: 'retry',
		attempts,
		delayMs: computeDiscordBackoffMs(retryBaseMs, maxRetryDelayMs, attempts),
		errorCode
	};
}
