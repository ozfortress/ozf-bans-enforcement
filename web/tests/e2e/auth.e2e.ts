import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import bcrypt from 'bcryptjs';
import {
	E2E_ACCOUNTS,
	E2E_NEW_EMAIL,
	E2E_NEW_PASSWORD
} from './e2e-config';
import {
	countE2eSessions,
	createE2eResetToken,
	getE2eAdminState,
	resetE2eAccounts
} from './db';
import {
	createHttpProbe,
	encodeForm,
	extractCsrfCookie,
	extractCsrfToken
} from './http-probe';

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
	await expect(page.getByTestId('account-ozf-profile-link')).toHaveAttribute(
		'href',
		'https://ozfortress.com/users/steam_id/76561199999999111'
	);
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

test('concurrent password-reset posts allow exactly one success', async ({ baseURL }) => {
	const base = baseURL ?? 'http://127.0.0.1:4173';
	const owner = E2E_ACCOUNTS.owner;
	const rawToken = `synthetic-e2e-reset-${randomBytes(16).toString('hex')}`;
	await createE2eResetToken('owner', rawToken);

	const probe = createHttpProbe(base);
	const pageResponse = await probe.request({
		path: `/lost-password?token=${encodeURIComponent(rawToken)}`,
		localAddress: '127.0.0.1'
	});
	expect(pageResponse.status).toBe(200);
	const csrfCookie = extractCsrfCookie(pageResponse.setCookies);
	const csrfToken = extractCsrfToken(pageResponse.body);
	expect(csrfCookie).toBeTruthy();
	expect(csrfToken).toBeTruthy();

	const submitReset = (newPassword: string) =>
		probe.request({
			path: '/lost-password?/reset',
			method: 'POST',
			localAddress: '127.0.0.1',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: base,
				cookie: csrfCookie!
			},
			body: encodeForm({
				token: rawToken,
				new_password: newPassword,
				confirm_password: newPassword,
				csrf_token: csrfToken!
			})
		});

	const passwordA = 'e2e-concurrent-reset-password-a';
	const passwordB = 'e2e-concurrent-reset-password-b';
	const [first, second] = await Promise.all([submitReset(passwordA), submitReset(passwordB)]);
	const statuses = [first.status, second.status].sort((a, b) => a - b);
	expect(statuses).toEqual([303, 400]);
	const loser = first.status === 400 ? first : second;
	expect(loser.body).toContain('auth.reset_token_invalid');
	const winner = first.status === 303 ? first : second;
	expect(winner.headers.location).toContain('/login?notice=password_reset');

	const state = await getE2eAdminState('owner');
	expect(state?.passwordHash).toBeTruthy();
	const [matchesA, matchesB, matchesOld] = await Promise.all([
		bcrypt.compare(passwordA, state!.passwordHash),
		bcrypt.compare(passwordB, state!.passwordHash),
		bcrypt.compare(owner.password, state!.passwordHash)
	]);
	expect([matchesA, matchesB].filter(Boolean)).toHaveLength(1);
	expect(matchesOld).toBe(false);
	expect(await countE2eSessions('owner')).toBe(0);
});

test('login rate limiting persists per client IP, ignores forged XFF, and leaves other IPs unaffected', async ({
	baseURL
}) => {
	const base = baseURL ?? 'http://127.0.0.1:4173';
	const probe = createHttpProbe(base);
	// A unique loopback source address keeps this test isolated from the
	// 127.0.0.1 bucket used by the interactive browser flows above.
	const sourceIp = `127.0.0.${10 + Math.floor(Math.random() * 200)}`;

	const init = await probe.request({ path: '/login', localAddress: sourceIp });
	expect(init.status).toBe(200);
	const csrfCookie = extractCsrfCookie(init.setCookies);
	const csrfToken = extractCsrfToken(init.body);
	expect(csrfCookie).toBeTruthy();
	expect(csrfToken).toBeTruthy();

	const postLogin = (extraHeaders: Record<string, string> = {}) =>
		probe.request({
			path: '/login',
			method: 'POST',
			localAddress: sourceIp,
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: base,
				cookie: csrfCookie!,
				...extraHeaders
			},
			body: encodeForm({
				username: 'e2e_missing_account',
				password: 'wrong-password',
				csrf_token: csrfToken!
			})
		});

	for (let attempt = 1; attempt <= 30; attempt += 1) {
		const response = await postLogin();
		expect(response.status, `attempt ${attempt}`).toBe(401);
		expect(response.body).toContain('Invalid username or password');
	}

	const limited = await postLogin({ 'x-forwarded-for': '203.0.113.77' });
	expect(limited.status).toBe(429);
	expect(limited.body).toContain('auth.rate_limited');
	const retryAfter = Number(limited.headers['retry-after']);
	expect(Number.isFinite(retryAfter)).toBe(true);
	expect(retryAfter).toBeGreaterThan(0);
	expect(retryAfter).toBeLessThanOrEqual(300);
	expect(limited.setCookies.join(';')).not.toContain('ozf_session=');

	// A different forged X-Forwarded-For value must not reset the bucket.
	const stillLimited = await postLogin({ 'x-forwarded-for': '198.51.100.99' });
	expect(stillLimited.status).toBe(429);
	const stillLimited2 = await postLogin({ 'x-forwarded-for': '192.0.2.200' });
	expect(stillLimited2.status).toBe(429);

	// A different real client IP (loopback source 127.0.0.1) is unaffected.
	const otherInit = await probe.request({ path: '/login', localAddress: '127.0.0.1' });
	expect(otherInit.status).toBe(200);
	const otherCookie = extractCsrfCookie(otherInit.setCookies);
	const otherToken = extractCsrfToken(otherInit.body);
	expect(otherCookie).toBeTruthy();
	expect(otherToken).toBeTruthy();
	const owner = E2E_ACCOUNTS.owner;
	const unaffected = await probe.request({
		path: '/login',
		method: 'POST',
		localAddress: '127.0.0.1',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			origin: base,
			cookie: otherCookie!
		},
		body: encodeForm({
			username: owner.username,
			password: owner.password,
			csrf_token: otherToken!
		})
	});
	expect(unaffected.status).toBe(303);
	expect(unaffected.headers.location).toBe('/account');
	expect(unaffected.setCookies.some((cookie) => cookie.startsWith('ozf_session='))).toBe(true);
});
