import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const TESTS_DIR = resolve(here, '..');
export const WEB_DIR = resolve(TESTS_DIR, '..');
export const REPO_ROOT = resolve(WEB_DIR, '..');
export const LEGACY_FIXTURE_PATH = resolve(TESTS_DIR, 'fixtures', 'legacy-sample.sql');

export const LEGACY_TEST_DB = 'sourcebans_legacy';
export const APP_TEST_DB = 'ozf_bans_test';

/** Host ports published by web/docker-compose.test.yml (loopback only). */
function hostPort(name: string, fallback: number): number {
	const raw = process.env[name];
	if (!raw) return fallback;
	const parsed = Number(raw);
	return Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535 ? parsed : fallback;
}

export const TEST_SERVICE_PORTS = {
	mariadb: hostPort('TEST_MARIADB_PORT', 13306),
	redis: hostPort('TEST_REDIS_PORT', 16379),
	mailpitSmtp: hostPort('TEST_MAILPIT_SMTP_PORT', 18025),
	mailpitHttp: hostPort('TEST_MAILPIT_HTTP_PORT', 18026),
	fakeWebhook: hostPort('TEST_FAKE_WEBHOOK_PORT', 18080)
};

export const TEST_SERVICE_URLS = {
	redis: `redis://127.0.0.1:${TEST_SERVICE_PORTS.redis}/0`,
	mailpit: `http://127.0.0.1:${TEST_SERVICE_PORTS.mailpitHttp}`,
	fakeWebhook: `http://127.0.0.1:${TEST_SERVICE_PORTS.fakeWebhook}`
} as const;

export function readLegacyFixture(): string {
	return readFileSync(LEGACY_FIXTURE_PATH, 'utf8');
}
