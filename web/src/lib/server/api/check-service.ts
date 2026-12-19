import type { AppDatabase } from '../database';
import { systemClock, type Clock } from '../domain/clock';
import { ConfigError } from '../errors';
import { getSettingDefinition, normalizeSettingValue } from '../settings/defaults';
import { SettingsService } from '../settings/service';
import {
	parseCachedPublicCheck,
	publicCheckCacheKey,
	reEvaluateCachedPublicCheck,
	serializeCachedPublicCheck
} from './cache';
import { logRedisFailure, structuredPublicApiLogger, type PublicApiLogger } from './logging';
import {
	checkPublicBan,
	parsePublicCheckQuery,
	PUBLIC_CHECK_JSON_HEADERS,
	type PublicCheckErrorBody,
	type PublicCheckSuccess
} from './public-check';
import {
	consumePublicCheckRateLimit,
	MemoryFixedWindowRateLimiter,
	type PublicCheckRateLimitState
} from './rate-limit';
import { getRuntimeRedisClient, type RedisLike } from './redis';

export const PUBLIC_CHECK_RATE_LIMITED_CODE = 'rate_limited';

export interface PublicCheckRateLimitBody {
	readonly error: {
		readonly code: typeof PUBLIC_CHECK_RATE_LIMITED_CODE;
		readonly message: string;
	};
}

export interface PublicCheckServiceResult {
	readonly status: number;
	readonly body: PublicCheckSuccess | PublicCheckErrorBody | PublicCheckRateLimitBody;
	readonly headers: Record<string, string>;
}

export interface PublicCheckApiConfig {
	readonly cacheTtlSeconds: number;
	readonly rateLimitPerMinute: number;
}

export type PublicCheckEnv = Readonly<Record<string, string | undefined>>;

function positiveSettingFromEnv(
	env: PublicCheckEnv,
	key: 'api.cache_ttl_seconds' | 'api.rate_limit_per_minute',
	envVar: string
): number | null {
	const raw = env[envVar];
	if (raw === undefined || raw === '') return null;
	const stored = normalizeSettingValue(getSettingDefinition(key), raw, { envVar, key });
	return Number(stored);
}

/**
 * Resolve API cache/rate settings with env > DB > default precedence. When
 * both env overrides are present the DB is not queried; otherwise one
 * SettingsService read applies the same validation and precedence as T7.
 */
export async function resolvePublicCheckApiConfig(
	db: AppDatabase,
	env: PublicCheckEnv = process.env
): Promise<PublicCheckApiConfig> {
	const envTtl = positiveSettingFromEnv(env, 'api.cache_ttl_seconds', 'API_CACHE_TTL_SECONDS');
	const envLimit = positiveSettingFromEnv(
		env,
		'api.rate_limit_per_minute',
		'API_RATE_LIMIT_PER_MINUTE'
	);
	if (envTtl !== null && envLimit !== null) {
		return { cacheTtlSeconds: envTtl, rateLimitPerMinute: envLimit };
	}
	const all = await new SettingsService(db, { env }).getAll();
	return {
		cacheTtlSeconds: all['api.cache_ttl_seconds'],
		rateLimitPerMinute: all['api.rate_limit_per_minute']
	};
}

export interface PublicCheckServiceOptions {
	readonly db: AppDatabase;
	/** Explicit Redis client (including null to disable); defaults to REDIS_URL runtime client. */
	readonly redis?: RedisLike | null;
	readonly clock?: Clock;
	readonly env?: PublicCheckEnv;
	readonly logger?: PublicApiLogger;
	readonly memoryLimiter?: MemoryFixedWindowRateLimiter;
}

function rateLimitHeaders(state: PublicCheckRateLimitState): Record<string, string> {
	return {
		'X-RateLimit-Limit': String(state.limit),
		'X-RateLimit-Remaining': String(state.remaining),
		'X-RateLimit-Reset': String(Math.ceil(state.resetAtMs / 1000))
	};
}

function baseHeaders(state: PublicCheckRateLimitState): Record<string, string> {
	return {
		...PUBLIC_CHECK_JSON_HEADERS,
		...rateLimitHeaders(state)
	};
}

/**
 * Cache + rate-limit wrapper around the frozen v1 public check decision.
 *
 * Response headers:
 * - `X-Cache: HIT|MISS|BYPASS` on every decision/validation response
 * - `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`
 * - `Retry-After` on 429 with `{ "error": { "code": "rate_limited", ... } }`
 * - `cache-control: no-store` so shared proxies never cache past the limiter
 */
export class PublicCheckService {
	private readonly db: AppDatabase;
	private readonly redis: RedisLike | null;
	private readonly clock: Clock;
	private readonly env: PublicCheckEnv;
	private readonly logger: PublicApiLogger;
	private readonly memoryLimiter: MemoryFixedWindowRateLimiter;

	constructor(options: PublicCheckServiceOptions) {
		this.db = options.db;
		this.redis = 'redis' in options ? (options.redis ?? null) : getRuntimeRedisClient(options.env ?? process.env);
		this.clock = options.clock ?? systemClock;
		this.env = options.env ?? process.env;
		this.logger = options.logger ?? structuredPublicApiLogger;
		this.memoryLimiter = options.memoryLimiter ?? new MemoryFixedWindowRateLimiter();
	}

	async handle(searchParams: URLSearchParams, clientIp: string): Promise<PublicCheckServiceResult> {
		const now = this.clock.now();
		if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
			throw new TypeError('public check requires a valid clock');
		}
		const nowMs = now.getTime();
		const ip = clientIp.trim() !== '' ? clientIp.trim() : 'unknown';
		const config = await resolvePublicCheckApiConfig(this.db, this.env);
		const rate = await consumePublicCheckRateLimit({
			redis: this.redis,
			clientIp: ip,
			limit: config.rateLimitPerMinute,
			nowMs,
			memoryLimiter: this.memoryLimiter,
			logger: this.logger
		});
		const headers = baseHeaders(rate);

		if (!rate.allowed) {
			return {
				status: 429,
				body: {
					error: {
						code: PUBLIC_CHECK_RATE_LIMITED_CODE,
						message: 'Too many requests'
					}
				},
				headers: {
					...headers,
					'Retry-After': String(rate.retryAfterSeconds),
					'X-Cache': 'BYPASS'
				}
			};
		}

		let query: ReturnType<typeof parsePublicCheckQuery>;
		try {
			query = parsePublicCheckQuery(searchParams);
		} catch (error) {
			if (error instanceof ConfigError) {
				return {
					status: error.status,
					body: { error: { code: error.code, message: error.message } },
					headers: { ...headers, 'X-Cache': 'BYPASS' }
				};
			}
			throw error;
		}

		const cacheTtl = config.cacheTtlSeconds;
		const key = publicCheckCacheKey(query);

		if (this.redis && cacheTtl > 0) {
			let cacheReadable = true;
			try {
				const raw = await this.redis.get(key);
				if (raw !== null) {
					const cached = parseCachedPublicCheck(raw, query);
					if (cached) {
						return {
							status: 200,
							body: reEvaluateCachedPublicCheck(cached, now),
							headers: { ...headers, 'X-Cache': 'HIT' }
						};
					}
				}
			} catch (error) {
				cacheReadable = false;
				logRedisFailure(this.logger, 'cache_get', error);
			}

			if (cacheReadable) {
				const body = await this.queryDatabase(searchParams, now);
				let cacheLabel: 'MISS' | 'BYPASS' = 'MISS';
				try {
					await this.redis.set(key, serializeCachedPublicCheck(body), {
						px: Math.round(cacheTtl * 1_000)
					});
				} catch (error) {
					cacheLabel = 'BYPASS';
					logRedisFailure(this.logger, 'cache_set', error);
				}
				return {
					status: 200,
					body,
					headers: { ...headers, 'X-Cache': cacheLabel }
				};
			}
		}

		// Redis is unconfigured, caching is disabled, or the read failed:
		// return the authoritative database decision and mark the response BYPASS.
		const body = await this.queryDatabase(searchParams, now);
		return {
			status: 200,
			body,
			headers: { ...headers, 'X-Cache': 'BYPASS' }
		};
	}

	private queryDatabase(searchParams: URLSearchParams, now: Date): Promise<PublicCheckSuccess> {
		return checkPublicBan(this.db, searchParams, { clock: { now: () => now } });
	}
}
