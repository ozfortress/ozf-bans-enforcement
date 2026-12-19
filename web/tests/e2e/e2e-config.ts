import { fileURLToPath } from 'node:url';

/**
 * Shared synthetic E2E configuration. Values are test-only and never match
 * production credentials. The Playwright webServer and DB helpers read the
 * same constants so the built preview server talks to the test MariaDB.
 */

export const E2E_DB = {
	host: process.env.E2E_MARIADB_HOST ?? '127.0.0.1',
	port: Number(process.env.E2E_MARIADB_PORT ?? 13306),
	user: process.env.E2E_MARIADB_USER ?? 'ozf_test',
	password: process.env.E2E_MARIADB_PASSWORD ?? 'ozf_test_password',
	database: process.env.E2E_MARIADB_DATABASE ?? 'ozf_bans_test'
} as const;

export const E2E_DATABASE_URL =
	process.env.E2E_DATABASE_URL ??
	`mysql://${E2E_DB.user}:${E2E_DB.password}@${E2E_DB.host}:${E2E_DB.port}/${E2E_DB.database}`;

export const E2E_SESSION_SECRET =
	process.env.E2E_SESSION_SECRET ?? 'e2e-synthetic-session-secret-not-real';

export const E2E_ACCOUNTS = {
	owner: {
		username: 'e2e_owner',
		email: 'e2e-owner@example.test',
		password: 'e2e-owner-password-1',
		capabilities: [] as string[],
		isOwner: true
	},
	limited: {
		username: 'e2e_limited',
		email: 'e2e-limited@example.test',
		password: 'e2e-limited-password-1',
		capabilities: ['ban.create'],
		isOwner: false
	},
	lock: {
		username: 'e2e_lock',
		email: 'e2e-lock@example.test',
		password: 'e2e-lock-password-1',
		capabilities: ['ban.create'],
		isOwner: false
	}
} as const;

/** Isolated private upload root for the Playwright webServer; cleaned by tests. */
export const E2E_UPLOAD_DIR =
	process.env.E2E_UPLOAD_DIR ?? fileURLToPath(new URL('../../test-results/e2e-uploads', import.meta.url));

export const E2E_NEW_EMAIL = 'e2e-owner-new@example.test';
export const E2E_NEW_PASSWORD = 'e2e-owner-new-password-2';
