import { logRedisFailure, type PublicApiLogger } from './logging';
import type { RedisLike } from './redis';

/**
 * Public check API rate limiter: a 60-second fixed window keyed by the
 * trusted client IP. Defaults to 600 requests/minute (configurable through
 * `api.rate_limit_per_minute` / `API_RATE_LIMIT_PER_MINUTE`).
 *
 * Redis provides the shared atomic counter (`INCR`, unique key per window).
 * When Redis is unavailable the caller falls back to the per-instance
 * in-memory counter below; it still enforces the same fixed-window limit over
 * the same clock-derived window, so an outage cannot bypass rate limiting.
 */
export const PUBLIC_CHECK_RATE_LIMIT_KEY_PREFIX = 'ozf:api:v1:rate';
export const PUBLIC_CHECK_RATE_WINDOW_MS = 60_000;
export const PUBLIC_CHECK_RATE_WINDOW_EXPIRE_SECONDS = 120;

export interface PublicCheckRateLimitState {
	readonly allowed: boolean;
	readonly limit: number;
	readonly remaining: number;
	/** Unix epoch milliseconds when the current fixed window ends. */
	readonly resetAtMs: number;
	readonly retryAfterSeconds: number;
	readonly source: 'redis' | 'memory';
	readonly redisFailed: boolean;
}

export interface MemoryRateLimitEntry {
	count: number;
	windowStartMs: number;
}

/**
 * Per-instance in-memory fixed-window limiter. Used only for Redis outages
 * (or when Redis is intentionally unconfigured); state is not shared across
 * processes and is keyed by client IP with the same aligned window as Redis.
 */
export class MemoryFixedWindowRateLimiter {
	private readonly buckets = new Map<string, MemoryRateLimitEntry>();

	consume(clientIp: string, limit: number, nowMs: number): Omit<PublicCheckRateLimitState, 'source' | 'redisFailed'> {
		const windowStartMs = fixedWindowStart(nowMs);
		let entry = this.buckets.get(clientIp);
		if (!entry || entry.windowStartMs !== windowStartMs) {
			entry = { count: 0, windowStartMs };
			this.buckets.set(clientIp, entry);
		}
		entry.count += 1;
		if (this.buckets.size > 4096) this.prune(windowStartMs);
		return buildOutcome(entry.count, limit, windowStartMs, nowMs);
	}

	reset(): void {
		this.buckets.clear();
	}

	private prune(currentWindowStartMs: number): void {
		for (const [key, entry] of this.buckets) {
			if (entry.windowStartMs !== currentWindowStartMs) this.buckets.delete(key);
		}
	}
}

export function fixedWindowStart(nowMs: number, windowMs = PUBLIC_CHECK_RATE_WINDOW_MS): number {
	return Math.floor(nowMs / windowMs) * windowMs;
}

function buildOutcome(
	count: number,
	limit: number,
	windowStartMs: number,
	nowMs: number
): Omit<PublicCheckRateLimitState, 'source' | 'redisFailed'> {
	const resetAtMs = windowStartMs + PUBLIC_CHECK_RATE_WINDOW_MS;
	return {
		allowed: count <= limit,
		limit,
		remaining: Math.max(0, limit - count),
		resetAtMs,
		retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1_000))
	};
}

export function publicCheckRateLimitKey(clientIp: string, nowMs: number): string {
	return `${PUBLIC_CHECK_RATE_LIMIT_KEY_PREFIX}:${clientIp}:${fixedWindowStart(nowMs)}`;
}

export interface ConsumeRateLimitOptions {
	redis: RedisLike | null | undefined;
	clientIp: string;
	limit: number;
	nowMs: number;
	memoryLimiter: MemoryFixedWindowRateLimiter;
	logger?: PublicApiLogger;
}

export async function consumePublicCheckRateLimit(
	options: ConsumeRateLimitOptions
): Promise<PublicCheckRateLimitState> {
	const { redis, clientIp, limit, nowMs, memoryLimiter, logger } = options;
	if (redis) {
		const windowStartMs = fixedWindowStart(nowMs);
		const key = publicCheckRateLimitKey(clientIp, nowMs);
		try {
			const count = await redis.incr(key);
			if (count === 1) {
				await redis.expire(key, PUBLIC_CHECK_RATE_WINDOW_EXPIRE_SECONDS);
			}
			return {
				...buildOutcome(count, limit, windowStartMs, nowMs),
				source: 'redis',
				redisFailed: false
			};
		} catch (error) {
			logRedisFailure(logger, 'rate_limit', error);
		}
	}
	return {
		...memoryLimiter.consume(clientIp, limit, nowMs),
		source: 'memory',
		redisFailed: redis !== null && redis !== undefined
	};
}
