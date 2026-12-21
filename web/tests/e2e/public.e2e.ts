import { expect, test } from '@playwright/test';
import mysql from 'mysql2/promise';
import { E2E_DB } from './e2e-config';

const ADMIN_USERNAME = 'e2e_public_admin_secret';
const ADMIN_EMAIL = 'e2e-public-admin@example.test';
const STEAM_TARGET_IP = '198.51.100.24';
const STEAM_BAN_IP = '203.0.113.77';
const IP_TARGET = '203.0.113.77';
const ADMIN_IP = '192.0.2.200';
const IPV6_REASON = '2001:db8::5';

let connection: mysql.Connection;
let adminId = 0;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	await connection.query("SET time_zone = '+00:00'");
	await connection.query("DELETE FROM bans WHERE player_name LIKE 'E2E Public %'");
	await connection.query('DELETE FROM admins WHERE username = ? OR email = ?', [
		ADMIN_USERNAME,
		ADMIN_EMAIL
	]);
	const [adminResult] = await connection.query<mysql.ResultSetHeader>(
		`INSERT INTO admins (username, email, password_hash, capabilities, is_owner, immunity, is_active, created_at, updated_at)
		 VALUES (?, ?, ?, ?, 0, 0, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
		[ADMIN_USERNAME, ADMIN_EMAIL, 'not-a-real-hash', JSON.stringify([])]
	);
	adminId = adminResult.insertId;

	const now = new Date();
	const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);
	const past = new Date(now.getTime() - 60 * 60 * 1000);
	const insertBan = async (values: {
		targetType: 'steam' | 'ip';
		steamId: string | null;
		playerIp: string | null;
		playerName: string;
		reason: string;
		isPermanent: number;
		lengthSeconds: number | null;
		endsAt: Date | null;
		removedAt?: Date | null;
		removalKind?: string | null;
		removedBy?: number | null;
		removalReason?: string | null;
	}) => {
		await connection.query(
			`INSERT INTO bans
				(target_type, steam_id, player_ip, player_name, reason, length_seconds, is_permanent, ends_at, admin_id, admin_ip, removed_at, removal_kind, removed_by, removal_reason, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
			[
				values.targetType,
				values.steamId,
				values.playerIp,
				values.playerName,
				values.reason,
				values.lengthSeconds,
				values.isPermanent,
				values.endsAt,
				adminId,
				ADMIN_IP,
				values.removedAt ?? null,
				values.removalKind ?? null,
				values.removedBy ?? null,
				values.removalReason ?? null
			]
		);
	};

	await insertBan({
		targetType: 'steam',
		steamId: '76561199999999101',
		playerIp: STEAM_TARGET_IP,
		playerName: 'E2E Public Steam Player',
		reason: `E2E public reason from ${STEAM_BAN_IP}`,
		isPermanent: 1,
		lengthSeconds: null,
		endsAt: null
	});
	await insertBan({
		targetType: 'ip',
		steamId: null,
		playerIp: IP_TARGET,
		playerName: 'E2E Public IP Player',
		reason: `E2E public IPv6 ${IPV6_REASON}`,
		isPermanent: 0,
		lengthSeconds: 86_400,
		endsAt: future
	});
	await insertBan({
		targetType: 'steam',
		steamId: '76561199999999102',
		playerIp: null,
		playerName: 'E2E Public Expired Player',
		reason: 'E2E public expired reason',
		isPermanent: 0,
		lengthSeconds: 3_600,
		endsAt: past
	});
	await insertBan({
		targetType: 'steam',
		steamId: '76561199999999103',
		playerIp: null,
		playerName: 'E2E Public Removed Player',
		reason: 'E2E public removed reason',
		isPermanent: 1,
		lengthSeconds: null,
		endsAt: null,
		removedAt: now,
		removalKind: 'unbanned',
		removedBy: adminId,
		removalReason: 'E2E hidden removal reason'
	});
});

test.afterAll(async () => {
	if (connection) {
		await connection.query("DELETE FROM bans WHERE player_name LIKE 'E2E Public %'");
		await connection.query('DELETE FROM admins WHERE username = ? OR email = ?', [
			ADMIN_USERNAME,
			ADMIN_EMAIL
		]);
		await connection.end();
	}
});

test('public home promotes the API and the API documentation is anonymous', async ({
	page,
	request
}) => {
	await page.goto('/');
	await expect(page.locator('h1')).toHaveText('ozfortress bans');
	await expect(page.locator('.site-header .brand-wordmark-light')).toHaveAttribute(
		'src',
		'/brand/ozfortress-full-mono.svg'
	);
	await expect(page.getByTestId('public-nav-bans')).toHaveAttribute('href', '/bans');
	await expect(page.getByTestId('public-nav-api')).toHaveAttribute('href', '/api');
	await expect(page.getByTestId('home-api-docs-link')).toHaveAttribute('href', '/api');
	await expect(page.locator('.endpoint-line')).toContainText('/api/v1/bans/check');

	await page.goto('/api');
	await expect(page.getByTestId('api-heading')).toBeVisible();
	await expect(page.getByTestId('api-endpoint')).toContainText('/api/v1/bans/check');
	await expect(page.getByTestId('api-params-table')).toContainText('steamid');
	await expect(page.getByTestId('api-params-table')).toContainText('IPv4 or IPv6');
	await expect(page.getByTestId('api-openapi-link')).toHaveAttribute('href', '/openapi.json');
	await expect(page.locator('body')).toContainText('requests per minute');
	await expect(page.locator('body')).toContainText('X-Cache');

	const spec = await request.get('/openapi.json');
	expect(spec.status()).toBe(200);
	const specJson = (await spec.json()) as { paths: Record<string, unknown> };
	expect(Object.keys(specJson.paths)).toEqual(['/api/v1/bans/check']);
});

test('public ban list shows active bans with admins and IP details withheld', async ({ page }) => {
	const response = await page.goto('/bans');
	expect(response?.status()).toBe(200);
	await expect(page.getByTestId('public-bans-heading')).toHaveText('Public ban list');

	await page.getByTestId('public-bans-search').fill('E2E Public');
	await page.getByTestId('public-bans-submit').click();
	await expect(page).toHaveURL(/\/bans\?search=E2E(?:\+|%20)Public/);
	await expect(page.getByTestId('public-bans-summary')).toContainText('2 active ban(s)');
	await expect(page.getByTestId('public-ban-list')).toContainText('E2E Public Steam Player');
	await expect(page.getByTestId('public-ban-list')).toContainText('E2E Public IP Player');
	await expect(page.getByTestId('public-ban-list')).toContainText('76561199999999101');
	await expect(page.getByTestId('public-ban-list')).toContainText('IP withheld');
	await expect(page.getByTestId('public-ban-list')).toContainText('[IP withheld]');
	await expect(page.getByTestId('public-ban-list')).not.toContainText('Expired Player');
	await expect(page.getByTestId('public-ban-list')).not.toContainText('Removed Player');
	await expect(page.getByTestId('public-ban-list')).not.toContainText('hidden removal reason');

	const steamRow = page
		.getByTestId('public-ban-list')
		.locator('tbody tr')
		.filter({ hasText: 'E2E Public Steam Player' });
	await expect(steamRow.getByTestId('steam-profile-link')).toHaveAttribute(
		'href',
		'https://steamcommunity.com/profiles/76561199999999101'
	);
	await expect(steamRow.getByTestId('steam-profile-link')).toHaveAttribute('target', '_blank');
	await expect(steamRow.getByTestId('steam-profile-id-link')).toHaveAttribute(
		'href',
		'https://steamcommunity.com/profiles/76561199999999101'
	);
	await expect(steamRow.getByTestId('ozf-profile-link')).toHaveAttribute(
		'href',
		'https://ozfortress.com/users/steam_id/76561199999999101'
	);
	await expect(steamRow.getByTestId('ozf-profile-link')).toHaveAttribute('target', '_blank');

	const html = await page.content();
	for (const secret of [
		ADMIN_USERNAME,
		ADMIN_EMAIL,
		ADMIN_IP,
		STEAM_TARGET_IP,
		IP_TARGET,
		IPV6_REASON,
		'E2E hidden removal reason'
	]) {
		expect(html, `public ban list HTML leaks ${secret}`).not.toContain(secret);
	}
});

test('copy SteamID dialog offers all three SteamID formats', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/bans?search=E2E%20Public');
	const row = page
		.getByTestId('public-ban-list')
		.locator('tbody tr')
		.filter({ hasText: 'E2E Public Steam Player' });
	await row.getByTestId('steam-copy-open').click();
	const dialog = row.getByTestId('steam-copy-dialog');
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText('76561199999999101');
	await expect(dialog).toContainText('STEAM_0:1:1019866686');
	await expect(dialog).toContainText('[U:1:2039733373]');
	await expect(dialog.getByTestId('ozf-profile-dialog-link')).toHaveAttribute(
		'href',
		'https://ozfortress.com/users/steam_id/76561199999999101'
	);

	await dialog.getByTestId('steam-copy-steam2').click();
	await expect(dialog.getByTestId('steam-copy-steam2')).toHaveText('Copied');
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('STEAM_0:1:1019866686');
	await dialog.getByTestId('steam-copy-steam3').click();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('[U:1:2039733373]');
	await dialog.getByTestId('steam-copy-steam64').click();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('76561199999999101');
	await dialog.getByTestId('steam-copy-close').click();
	await expect(dialog).toHaveCount(0);
});

test('public ban list never matches an IP address in search', async ({ page }) => {
	await page.goto(`/bans?search=${encodeURIComponent(IP_TARGET)}`);
	await expect(page.getByTestId('public-bans-empty')).toContainText(
		'No active bans match the current search.'
	);
	await expect(page.getByTestId('public-ban-list')).toHaveCount(0);
	await expect(page.locator('main')).not.toContainText('E2E Public IP Player');
});
