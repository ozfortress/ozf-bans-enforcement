/**
 * Process-global MailService cache keyed by the mail-relevant environment and
 * scoped per database handle. Routes share it so queue/retry state and logging
 * are consistent across requests; tests call the reset helper to isolate.
 */

import type { AppDatabase } from '../database';
import { getAppDatabase } from '../db/client';
import { MailService } from './mail-service';

export type MailRuntimeEnv = Readonly<Record<string, string | undefined>>;

const RUNTIME_MAIL_ENV_KEYS = [
	'SMTP_HOST',
	'SMTP_PORT',
	'SMTP_USER',
	'SMTP_PASSWORD',
	'SMTP_FROM',
	'SMTP_FROM_NAME',
	'PUBLIC_BASE_URL',
	'ORIGIN'
] as const;

function runtimeMailKey(env: MailRuntimeEnv): string {
	return JSON.stringify(RUNTIME_MAIL_ENV_KEYS.map((key) => [key, env[key] ?? null]));
}

let runtimeMailServices = new WeakMap<AppDatabase, Map<string, MailService>>();

export function resetRuntimeMailServicesForTests(): void {
	runtimeMailServices = new WeakMap<AppDatabase, Map<string, MailService>>();
}

export function getRuntimeMailService(
	env: MailRuntimeEnv = process.env,
	db: AppDatabase = getAppDatabase()
): MailService {
	let services = runtimeMailServices.get(db);
	if (!services) {
		services = new Map<string, MailService>();
		runtimeMailServices.set(db, services);
	}
	const key = runtimeMailKey(env);
	let service = services.get(key);
	if (!service) {
		service = new MailService(db, { env });
		services.set(key, service);
	}
	return service;
}
