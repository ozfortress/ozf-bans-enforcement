import type { AppDatabase } from '../database';
import { PublicCheckService } from './check-service';
import { resetRuntimeRedisClientForTests } from './redis';

const RUNTIME_ENV_KEYS = [
	'REDIS_URL',
	'API_CACHE_TTL_SECONDS',
	'API_RATE_LIMIT_PER_MINUTE',
	'TRUST_PROXY_HOPS',
	'XFF_DEPTH',
	'ADDRESS_HEADER'
] as const;

function envSignature(env: Readonly<Record<string, string | undefined>>): string {
	return JSON.stringify(RUNTIME_ENV_KEYS.map((key) => [key, env[key] ?? null]));
}

interface RuntimeState {
	readonly db: AppDatabase;
	readonly signature: string;
	readonly service: PublicCheckService;
}

let runtime: RuntimeState | null = null;

/**
 * Process-wide public check service so the in-memory Redis-outage limiter and
 * the production Redis connection persist across requests. Rebuilt when the
 * database handle or relevant environment configuration changes.
 */
export function getRuntimePublicCheckService(
	db: AppDatabase,
	env: Readonly<Record<string, string | undefined>> = process.env
): PublicCheckService {
	const signature = envSignature(env);
	if (!runtime || runtime.db !== db || runtime.signature !== signature) {
		runtime = { db, signature, service: new PublicCheckService({ db, env }) };
	}
	return runtime.service;
}

export async function resetPublicCheckRuntimeForTests(): Promise<void> {
	runtime = null;
	await resetRuntimeRedisClientForTests();
}
