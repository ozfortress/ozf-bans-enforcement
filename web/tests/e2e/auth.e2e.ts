import { expect, test, type Page } from '@playwright/test';
import {
	E2E_ACCOUNTS,
	E2E_NEW_EMAIL,
	E2E_NEW_PASSWORD
} from './e2e-config';
import {
	countE2eSessions,
	getE2eAdminState,
	resetE2eAccounts
} from './db';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
	await resetE2eAccounts();
});

async function loginAs(page: Page, username: string, password: string): Promise<void> {
	await page.goto('/login');
	await expect(page.getByTestId('login-form')).toBeVisible();
	await page.getByTestId('login-username').fill(username);
	await page.getByTestId('login-password').fill(password);
	await page.getByTestId('login-submit').click();
	await expect(page).toHaveURL(/\/account$/);
}

test('owner logs in, sees owner-only menu, and logs out with session revoked', async ({
	page,
	context
}) => {
	const owner = E2E_ACCOUNTS.owner;
	await loginAs(page, owner.username, owner.password);

	await expect(page.getByTestId('account-username')).toHaveText(owner.username);
	await expect(page.getByTestId('account-email')).toHaveText(owner.email);
	await expect(page.getByTestId('owner-only-menu')).toBeVisible();
	await expect(page.getByTestId('account-capabilities')).toContainText('Owner');

	const cookies = await context.cookies();
	const sessionCookie = cookies.find((cookie) => cookie.name === 'ozf_session');
	expect(sessionCookie, 'session cookie is set on login').toBeTruthy();
	expect(sessionCookie?.httpOnly).toBe(true);
	expect(sessionCookie?.sameSite).toBe('Lax');
	expect(sessionCookie?.value.length).toBeGreaterThan(20);

	await page.goto('/admin');
	await expect(page.getByTestId('admin-welcome')).toContainText(owner.username);
	await expect(page.getByTestId('menu-owner')).toBeVisible();

	await page.goto('/account');
	await page.getByTestId('logout-button').click();
	await expect(page).toHaveURL(/\/login\?notice=logged_out$/);
	await expect(page.getByTestId('login-notice')).toContainText('logged out');
	expect(await countE2eSessions('owner')).toBe(0);

	await page.goto('/account');
	await expect(page).toHaveURL(/\/login\?redirect=/);
});

test('limited admin has no owner menu and is denied owner-only routes', async ({ page }) => {
	const limited = E2E_ACCOUNTS.limited;
	await loginAs(page, limited.username, limited.password);

	await expect(page.getByTestId('account-username')).toHaveText(limited.username);
	await expect(page.getByTestId('owner-only-menu')).toHaveCount(0);

	await page.goto('/admin');
	await expect(page.getByTestId('menu-bans')).toBeVisible();
	await expect(page.getByTestId('menu-owner')).toHaveCount(0);

	const response = await page.goto('/admin/owner');
	expect(response?.status()).toBe(403);
	await expect(page.getByTestId('owner-tools-heading')).toHaveCount(0);
});

test('wrong password five times locks the account and rejects the correct password', async ({
	page
}) => {
	const lock = E2E_ACCOUNTS.lock;

	for (let attempt = 1; attempt <= 4; attempt += 1) {
		await page.goto('/login');
		await page.getByTestId('login-username').fill(lock.username);
		await page.getByTestId('login-password').fill('wrong-password');
		await page.getByTestId('login-submit').click();
		await expect(page.getByTestId('login-error')).toContainText('Invalid username or password');
	}

	await page.goto('/login');
	await page.getByTestId('login-username').fill(lock.username);
	await page.getByTestId('login-password').fill('wrong-password');
	await page.getByTestId('login-submit').click();
	await expect(page.getByTestId('login-error')).toContainText('Too many failed attempts');

	const state = await getE2eAdminState('lock');
	expect(state?.failedLoginAttempts).toBe(5);
	expect(state?.lockedUntil).not.toBeNull();
	expect((state?.lockedUntil?.getTime() ?? 0) > Date.now()).toBe(true);

	await page.goto('/login');
	await page.getByTestId('login-username').fill(lock.username);
	await page.getByTestId('login-password').fill(lock.password);
	await page.getByTestId('login-submit').click();
	await expect(page.getByTestId('login-error')).toContainText('Too many failed attempts');
	await expect(page).toHaveURL(/\/login$/);
	expect(await countE2eSessions('lock')).toBe(0);
});

test('account email and password changes revoke the old session', async ({
	page,
	context,
	request
}) => {
	const owner = E2E_ACCOUNTS.owner;
	await loginAs(page, owner.username, owner.password);

	const before = await context.cookies();
	const oldToken = before.find((cookie) => cookie.name === 'ozf_session')?.value ?? '';
	expect(oldToken.length).toBeGreaterThan(20);
	const beforeState = await getE2eAdminState('owner');

	// Change email (requires current password).
	await page.getByTestId('email-new').fill(E2E_NEW_EMAIL);
	await page.getByTestId('email-current-password').fill(owner.password);
	await page.getByTestId('email-submit').click();
	await expect(page.getByTestId('account-success')).toContainText('Email address updated');
	await expect(page.getByTestId('account-email')).toHaveText(E2E_NEW_EMAIL);
	expect((await getE2eAdminState('owner'))?.email).toBe(E2E_NEW_EMAIL);

	// Change password: all sessions revoked and redirected to login.
	await page.getByTestId('password-current').fill(owner.password);
	await page.getByTestId('password-new').fill(E2E_NEW_PASSWORD);
	await page.getByTestId('password-confirm').fill(E2E_NEW_PASSWORD);
	await page.getByTestId('password-submit').click();
	await expect(page).toHaveURL(/\/login\?notice=password_changed$/);
	await expect(page.getByTestId('login-notice')).toContainText('Password changed');

	const afterState = await getE2eAdminState('owner');
	expect(afterState?.passwordHash).not.toBe(beforeState?.passwordHash);
	expect(await countE2eSessions('owner')).toBe(0);

	// The captured old session cookie is rejected server-side.
	const oldSessionResponse = await request.get('/account', {
		headers: { cookie: `ozf_session=${oldToken}` },
		maxRedirects: 0,
		failOnStatusCode: false
	});
	expect(oldSessionResponse.status()).toBe(303);
	expect(oldSessionResponse.headers()['location']).toContain('/login');

	// Old password fails; new password works and shows the updated email.
	await page.goto('/login');
	await page.getByTestId('login-username').fill(owner.username);
	await page.getByTestId('login-password').fill(owner.password);
	await page.getByTestId('login-submit').click();
	await expect(page.getByTestId('login-error')).toBeVisible();
	await expect(page).toHaveURL(/\/login$/);

	await loginAs(page, owner.username, E2E_NEW_PASSWORD);
	await expect(page.getByTestId('account-email')).toHaveText(E2E_NEW_EMAIL);
});

test('bad CSRF/origin form posts and forged session cookies are rejected without state change', async ({
	page,
	context,
	baseURL,
	request
}) => {
	const owner = E2E_ACCOUNTS.owner;

	const missingOrigin = await request.post('/login', {
		form: { username: owner.username, password: owner.password },
		maxRedirects: 0,
		failOnStatusCode: false
	});
	expect(missingOrigin.status()).toBe(403);
	expect(missingOrigin.headers()['set-cookie'] ?? '').not.toContain('ozf_session=');

	const badOrigin = await request.post('/login', {
		form: { username: owner.username, password: owner.password },
		headers: { origin: 'https://evil.example.test' },
		maxRedirects: 0,
		failOnStatusCode: false
	});
	expect(badOrigin.status()).toBe(403);

	const badCsrf = await request.post('/login', {
		form: { username: owner.username, password: owner.password, csrf_token: 'forged' },
		headers: { origin: baseURL ?? 'http://127.0.0.1:4173' },
		maxRedirects: 0,
		failOnStatusCode: false
	});
	expect(badCsrf.status()).toBe(403);
	expect(await countE2eSessions('owner')).toBe(0);

	await context.addCookies([
		{
			name: 'ozf_session',
			value: 'forged-session-token-not-in-the-database-123456',
			url: baseURL ?? 'http://127.0.0.1:4173'
		}
	]);
	await page.goto('/account');
	await expect(page).toHaveURL(/\/login\?redirect=/);
	await expect(page.getByTestId('account-username')).toHaveCount(0);
});
