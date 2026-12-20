import { defineConfig, devices } from '@playwright/test';
import {
	E2E_DATABASE_URL,
	E2E_ENCRYPTION_KEY,
	E2E_SESSION_SECRET,
	E2E_UPLOAD_DIR
} from './tests/e2e/e2e-config';

const port = 4173;
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`;

const inheritedEnv = Object.fromEntries(
	Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
);

export default defineConfig({
	testDir: '.',
	testMatch: '**/*.e2e.{ts,js}',
	testIgnore: ['node_modules/**', 'tests/unit/**', 'tests/integration/**'],
	globalSetup: './tests/e2e/global-setup.ts',
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 2 : 0,
	workers: 1,
	reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
	outputDir: 'test-results',
	use: {
		baseURL,
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure'
	},
	projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
	webServer: {
		command: `pnpm run build && pnpm exec vite preview --host 127.0.0.1 --port ${port} --strictPort`,
		url: baseURL,
		reuseExistingServer: !process.env.CI,
		timeout: 120_000,
		env: {
			...inheritedEnv,
			DATABASE_URL: E2E_DATABASE_URL,
			ORIGIN: baseURL,
			PUBLIC_BASE_URL: baseURL,
			SESSION_SECRET: E2E_SESSION_SECRET,
			APP_ENCRYPTION_KEY: E2E_ENCRYPTION_KEY,
			COOKIE_SECURE: '0',
			UPLOAD_DIR: E2E_UPLOAD_DIR
		}
	}
});
