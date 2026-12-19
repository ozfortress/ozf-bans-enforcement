import type { Clock } from '../audit';

export interface RateLimitResult {
	allowed: boolean;
	limit: number;
	remaining: number;
	resetAt: Date;
	retryAfterSeconds: number;
}

export interface AuthRateLimiter {
	consume(key: string): RateLimitResult;
}

interface Bucket {
	count: number;
	resetAtMs: number;
}

export interface FixedWindowRateLimiterOptions {
	limit: number;
	windowSeconds: number;
	clock: Clock;
}

/**
 * In-memory fixed-window limiter for auth endpoints (login, lost password,
 * Steam callbacks). Uses the injected Clock so tests never sleep.
 */
export class FixedWindowRateLimiter implements AuthRateLimiter {
	private readonly buckets = new Map<string, Bucket>();
	private readonly limit: number;
	private readonly windowMs: number;
	private readonly clock: Clock;

	constructor(options: FixedWindowRateLimiterOptions) {
		if (!Number.isInteger(options.limit) || options.limit <= 0) {
			throw new RangeError('limit must be a positive integer');
		}
		if (!Number.isFinite(options.windowSeconds) || options.windowSeconds <= 0) {
			throw new RangeError('windowSeconds must be positive');
		}
		this.limit = options.limit;
		this.windowMs = options.windowSeconds * 1000;
		this.clock = options.clock;
	}

	consume(key: string): RateLimitResult {
		const nowMs = this.clock.now().getTime();
		let bucket = this.buckets.get(key);
		if (!bucket || bucket.resetAtMs <= nowMs) {
			bucket = { count: 0, resetAtMs: nowMs + this.windowMs };
			this.buckets.set(key, bucket);
		}
		bucket.count += 1;
		const allowed = bucket.count <= this.limit;
		const remaining = Math.max(0, this.limit - bucket.count);
		const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000));
		return {
			allowed,
			limit: this.limit,
			remaining,
			resetAt: new Date(bucket.resetAtMs),
			retryAfterSeconds
		};
	}

	/** Read the current state without consuming an attempt. */
	peek(key: string): RateLimitResult | null {
		const nowMs = this.clock.now().getTime();
		const bucket = this.buckets.get(key);
		if (!bucket || bucket.resetAtMs <= nowMs) return null;
		return {
			allowed: bucket.count < this.limit,
			limit: this.limit,
			remaining: Math.max(0, this.limit - bucket.count),
			resetAt: new Date(bucket.resetAtMs),
			retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000))
		};
	}

	reset(key?: string): void {
		if (key === undefined) {
			this.buckets.clear();
			return;
		}
		this.buckets.delete(key);
	}
}
