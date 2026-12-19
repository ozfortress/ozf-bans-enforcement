import type { Clock } from './clock';

/** Minimal Redis surface needed by cache/rate-limit tests (T12+). */
export interface RedisLike {
	get(key: string): Promise<string | null>;
	set(key: string, value: string, options?: { px?: number; nx?: boolean }): Promise<'OK' | null>;
	del(...keys: string[]): Promise<number>;
	incr(key: string): Promise<number>;
	expire(key: string, seconds: number): Promise<number>;
	ttl(key: string): Promise<number>;
	ping(): Promise<'PONG'>;
}

export class RedisUnavailableError extends Error {
	readonly code = 'ECONNREFUSED';

	constructor(message = 'injected Redis outage') {
		super(message);
		this.name = 'RedisUnavailableError';
	}
}

/** Always fails; use to prove Redis-outage fallback paths. */
export class UnavailableRedisClient implements RedisLike {
	async get(_key: string): Promise<string | null> {
		throw new RedisUnavailableError();
	}
	async set(_key: string, _value: string, _options?: { px?: number; nx?: boolean }): Promise<'OK' | null> {
		throw new RedisUnavailableError();
	}
	async del(..._keys: string[]): Promise<number> {
		throw new RedisUnavailableError();
	}
	async incr(_key: string): Promise<number> {
		throw new RedisUnavailableError();
	}
	async expire(_key: string, _seconds: number): Promise<number> {
		throw new RedisUnavailableError();
	}
	async ttl(_key: string): Promise<number> {
		throw new RedisUnavailableError();
	}
	async ping(): Promise<'PONG'> {
		throw new RedisUnavailableError();
	}
}

interface MemoryEntry {
	value: string;
	expiresAtMs: number | null;
}

/** In-memory Redis fake whose TTLs follow the injected Clock (no real timers). */
export class MemoryRedisClient implements RedisLike {
	private readonly store = new Map<string, MemoryEntry>();
	private readonly clock: Clock;

	constructor(options: { clock?: Clock } = {}) {
		this.clock = options.clock ?? { now: () => new Date() };
	}

	private liveEntry(key: string): MemoryEntry | null {
		const entry = this.store.get(key);
		if (!entry) return null;
		if (entry.expiresAtMs !== null && entry.expiresAtMs <= this.clock.now().getTime()) {
			this.store.delete(key);
			return null;
		}
		return entry;
	}

	async get(key: string): Promise<string | null> {
		return this.liveEntry(key)?.value ?? null;
	}

	async set(key: string, value: string, options: { px?: number; nx?: boolean } = {}): Promise<'OK' | null> {
		if (options.nx && this.liveEntry(key)) return null;
		const expiresAtMs = options.px != null ? this.clock.now().getTime() + options.px : null;
		this.store.set(key, { value, expiresAtMs });
		return 'OK';
	}

	async del(...keys: string[]): Promise<number> {
		let removed = 0;
		for (const key of keys) {
			if (this.liveEntry(key)) removed += 1;
			this.store.delete(key);
		}
		return removed;
	}

	async incr(key: string): Promise<number> {
		const entry = this.liveEntry(key);
		const next = entry ? Number.parseInt(entry.value, 10) + 1 : 1;
		this.store.set(key, { value: String(next), expiresAtMs: entry?.expiresAtMs ?? null });
		return next;
	}

	async expire(key: string, seconds: number): Promise<number> {
		const entry = this.liveEntry(key);
		if (!entry) return 0;
		entry.expiresAtMs = this.clock.now().getTime() + seconds * 1000;
		return 1;
	}

	async ttl(key: string): Promise<number> {
		const entry = this.liveEntry(key);
		if (!entry) return -2;
		if (entry.expiresAtMs === null) return -1;
		return Math.max(0, Math.ceil((entry.expiresAtMs - this.clock.now().getTime()) / 1000));
	}

	async ping(): Promise<'PONG'> {
		return 'PONG';
	}

	clear(): void {
		this.store.clear();
	}
}
