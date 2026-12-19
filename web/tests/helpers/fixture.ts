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
export const TEST_SERVICE_PORTS = {
	mariadb: 13306,
	redis: 16379,
	mailpitSmtp: 18025,
	mailpitHttp: 18026,
	fakeWebhook: 18080
} as const;

export const TEST_SERVICE_URLS = {
	redis: `redis://127.0.0.1:${TEST_SERVICE_PORTS.redis}/0`,
	mailpit: `http://127.0.0.1:${TEST_SERVICE_PORTS.mailpitHttp}`,
	fakeWebhook: `http://127.0.0.1:${TEST_SERVICE_PORTS.fakeWebhook}`
} as const;

export function readLegacyFixture(): string {
	return readFileSync(LEGACY_FIXTURE_PATH, 'utf8');
}
