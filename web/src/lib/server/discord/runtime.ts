/**
 * Process-global Discord worker cache keyed by the encryption-relevant
 * environment and scoped per database handle. The custom Node server (T27)
 * calls `getRuntimeDiscordWorker(...).start()` once at boot and stops it on
 * shutdown; tests reset the cache between cases.
 */

import type { AppDatabase } from '../database';
import { getAppDatabase } from '../db/client';
import { DiscordWorker, type DiscordWorkerOptions } from './worker';

export type DiscordRuntimeEnv = Readonly<Record<string, string | undefined>>;

const RUNTIME_ENV_KEYS = ['APP_ENCRYPTION_KEY', 'PUBLIC_BASE_URL', 'ORIGIN'] as const;

function runtimeKey(env: DiscordRuntimeEnv): string {
	return JSON.stringify(RUNTIME_ENV_KEYS.map((key) => [key, env[key] ?? null]));
}

let runtimeWorkers = new WeakMap<AppDatabase, Map<string, DiscordWorker>>();

export function resetRuntimeDiscordWorkersForTests(): void {
	runtimeWorkers = new WeakMap<AppDatabase, Map<string, DiscordWorker>>();
}

export type RuntimeDiscordWorkerOptions = Omit<DiscordWorkerOptions, 'db' | 'env' | 'clock'> & {
	db?: AppDatabase;
	env?: DiscordRuntimeEnv;
	clock?: DiscordWorkerOptions['clock'];
};

export function getRuntimeDiscordWorker(options: RuntimeDiscordWorkerOptions = {}): DiscordWorker {
	const db = options.db ?? getAppDatabase();
	const env = options.env ?? process.env;
	let workers = runtimeWorkers.get(db);
	if (!workers) {
		workers = new Map<string, DiscordWorker>();
		runtimeWorkers.set(db, workers);
	}
	const key = runtimeKey(env);
	let worker = workers.get(key);
	if (!worker) {
		worker = new DiscordWorker({
			...options,
			db,
			env,
			clock: options.clock ?? { now: () => new Date() }
		});
		workers.set(key, worker);
	}
	return worker;
}
