import { createClient } from 'redis';

/**
 * Minimal Redis surface used by the public API cache/invalidation/rate limit.
 * Production uses a lazily connected `redis` v6 client below; tests inject
 * deterministic fakes implementing the same structural interface.
 */
export interface RedisLike {
	get(key: string): Promise<string | null>;
	set(key: string, value: string, options?: { px?: number; nx?: boolean }): Promise<'OK' | null>;
	del(...keys: string[]): Promise<number>;
	incr(key: string): Promise<number>;
	expire(key: string, seconds: number): Promise<number>;
	ttl(key: string): Promise<number>;
	ping(): Promise<'PONG'>;
}

export interface ManagedRedisClient extends RedisLike {
	close(): Promise<void>;
}

interface RedisSocketOptions {
	connectTimeout: number;
	reconnectStrategy: false;
}

function createNodeRedisClient(url: string) {
	const socket: RedisSocketOptions = { connectTimeout: 1_000, reconnectStrategy: false };
	const client = createClient({ url, disableOfflineQueue: true, socket });
	// node-redis emits connection errors on the client; consumers observe
	// failures through command rejections and structured logs instead.
	client.on('error', () => {});
	return client;
}

type NodeRedisClient = ReturnType<typeof createNodeRedisClient>;

/**
 * Lazily connected Redis adapter with fail-fast semantics:
 * - no offline command queue, so an outage rejects instead of hanging;
 * - short connect timeout and no automatic reconnect loop;
 * - a failed connection is destroyed and rebuilt on the next attempt.
 * Every command rejection is propagated so callers can fall back to MariaDB
 * and the in-memory limiter.
 */
export function createRedisClient(url: string): ManagedRedisClient {
	let client: NodeRedisClient | null = null;
	let connecting: Promise<NodeRedisClient> | null = null;

	function destroyClient(): void {
		const current = client;
		client = null;
		connecting = null;
		if (current) {
			try {
				current.destroy();
			} catch {
				// Best-effort cleanup; the connection is already unusable.
			}
		}
	}

	async function ready(): Promise<NodeRedisClient> {
		if (client?.isReady) return client;
		if (!client) client = createNodeRedisClient(url);
		if (!connecting) {
			const current = client;
			connecting = current
				.connect()
				.then(() => {
					connecting = null;
					return current;
				})
				.catch((error: unknown) => {
					destroyClient();
					throw error;
				});
		}
		return connecting;
	}

	async function run<T>(operation: (current: NodeRedisClient) => Promise<T>): Promise<T> {
		const current = await ready();
		try {
			return await operation(current);
		} catch (error) {
			if (!current.isReady) destroyClient();
			throw error;
		}
	}

	return {
		async get(key: string): Promise<string | null> {
			return run(async (current) => {
				const value = await current.get(key);
				return typeof value === 'string' ? value : null;
			});
		},
		async set(
			key: string,
			value: string,
			options: { px?: number; nx?: boolean } = {}
		): Promise<'OK' | null> {
			return run(async (current) => {
				const result = await current.set(key, value, {
					...(options.px !== undefined ? { expiration: { type: 'PX' as const, value: options.px } } : {}),
					...(options.nx ? { condition: 'NX' as const } : {})
				});
				return result === 'OK' ? 'OK' : null;
			});
		},
		async del(...keys: string[]): Promise<number> {
			if (keys.length === 0) return 0;
			return run(async (current) => {
				const deleted = await current.del(keys);
				return typeof deleted === 'number' ? deleted : Number(deleted ?? 0);
			});
		},
		async incr(key: string): Promise<number> {
			return run(async (current) => Number(await current.incr(key)));
		},
		async expire(key: string, seconds: number): Promise<number> {
			return run(async (current) => {
				const changed = await current.expire(key, seconds);
				return typeof changed === 'number' ? changed : Number(changed ?? 0);
			});
		},
		async ttl(key: string): Promise<number> {
			return run(async (current) => Number(await current.ttl(key)));
		},
		async ping(): Promise<'PONG'> {
			return run(async (current): Promise<'PONG'> => {
				await current.ping();
				return 'PONG';
			});
		},
		async close(): Promise<void> {
			const current = client;
			client = null;
			connecting = null;
			if (!current) return;
			try {
				if (current.isOpen) await current.close();
				else current.destroy();
			} catch {
				try {
					current.destroy();
				} catch {
					// Ignore teardown errors.
				}
			}
		}
	};
}

/** Shared per-process production Redis client keyed by REDIS_URL. */
let runtimeRedis: { url: string; client: ManagedRedisClient } | null = null;

export function getRuntimeRedisClient(
	env: Readonly<Record<string, string | undefined>> = process.env
): RedisLike | null {
	const url = env.REDIS_URL?.trim();
	if (!url) return null;
	if (!runtimeRedis || runtimeRedis.url !== url) {
		if (runtimeRedis) void runtimeRedis.client.close();
		runtimeRedis = { url, client: createRedisClient(url) };
	}
	return runtimeRedis.client;
}

export async function resetRuntimeRedisClientForTests(): Promise<void> {
	const current = runtimeRedis;
	runtimeRedis = null;
	if (current) await current.client.close();
}
