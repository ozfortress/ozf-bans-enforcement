import { expect, test, type Page } from '@playwright/test';
import { E2E_ACCOUNTS } from './e2e-config';
import { getE2eWebhook, listE2eWebhooks, resetE2eAccounts, resetE2eModeration } from './db';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
	await resetE2eAccounts();
	await resetE2eModeration();
});

test.afterAll(async () => {
	await resetE2eModeration();
});

async function loginAsOwner(page: Page): Promise<void> {
	const owner = E2E_ACCOUNTS.owner;
	await page.goto('/login');
	await page.getByTestId('login-username').fill(owner.username);
	await page.getByTestId('login-password').fill(owner.password);
	await page.getByTestId('login-submit').click();
	await expect(page).toHaveURL(/\/account$/);
}

test('staff configures reasons and presets then creates, edits, unbans, and reapplies a ban', async ({ page }) => {
	await loginAsOwner(page);
	await page.goto('/admin/reasons');
	await expect(page.getByText('Reasons & duration presets')).toBeVisible();

	const reasonForm = page.getByTestId('reason-create-form');
	await reasonForm.locator('input[name="label"]').fill('e2e_reason');
	await reasonForm.locator('input[name="description"]').fill('E2E configured reason');
	await reasonForm.locator('button[type="submit"]').click();
	await expect(page.getByTestId('reasons-success')).toContainText('Reason created');
	await expect
		.poll(() =>
			page
				.locator('[data-testid^="reason-row-"] input[name="label"]')
				.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
		)
		.toContain('e2e_reason');

	const presetForm = page.getByTestId('preset-create-form');
	await presetForm.locator('input[name="name"]').fill('e2e_2d');
	await presetForm.locator('input[name="label"]').fill('e2e 2 days');
	await presetForm.locator('input[name="length_amount"]').fill('2');
	await presetForm.locator('select[name="length_unit"]').selectOption('days');
	await presetForm.locator('button[type="submit"]').click();
	await expect(page.getByTestId('reasons-success')).toContainText('Duration preset created');
	await expect
		.poll(() =>
			page
				.locator('[data-testid^="preset-row-"] input[name="label"]')
				.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))
		)
		.toContain('e2e 2 days');

	await page.goto('/admin/bans');
	await page.getByTestId('ban-create-panel').locator('summary').click();
	const createForm = page.getByTestId('ban-create-form');
	await createForm.locator('input[name="player_name"]').fill('E2E Ban Player');
	await createForm.locator('input[name="steam_id"]').fill('STEAM_0:0:424242');
	await createForm.locator('select[name="reason_id"]').selectOption({ label: 'e2e_reason' });
	await createForm.locator('select[name="duration_mode"]').selectOption('preset');
	await createForm.locator('select[name="preset_id"]').selectOption({ label: 'e2e 2 days' });
	await createForm.locator('button[type="submit"]').click();
	await expect(page).toHaveURL(/\/admin\/bans\/\d+\?created=1$/);
	await expect(page.getByTestId('ban-created-notice')).toBeVisible();
	const banId = Number(page.url().match(/\/admin\/bans\/(\d+)/)?.[1]);
	expect(banId).toBeGreaterThan(0);
	await expect(page.locator('main')).toContainText('active');
	await expect(page.locator('main')).toContainText('Permanent');

	await page.goto('/admin/bans');
	await page.getByTestId('ban-create-panel').locator('summary').click();
	await createForm.locator('input[name="player_name"]').fill('E2E Duplicate');
	await createForm.locator('input[name="steam_id"]').fill('STEAM_0:0:424242');
	await createForm.locator('textarea[name="reason"]').fill('E2E duplicate reason');
	await createForm.locator('select[name="duration_mode"]').selectOption('custom');
	await page.getByTestId('ban-custom-amount').fill('1');
	await createForm.locator('button[type="submit"]').click();
	await expect(page.getByTestId('ban-error')).toContainText('active ban already exists');

	await page.goto(`/admin/bans/${banId}`);
	const editForm = page.getByTestId('ban-edit-form');
	await editForm.locator('textarea[name="reason"]').fill('E2E updated reason');
	await editForm.locator('select[name="duration_mode"]').selectOption('end_date');
	await editForm.locator('input[name="ends_at_local"]').fill('2027-05-01T12:00');
	await page.getByTestId('ban-update-submit').click();
	await expect(page.getByTestId('ban-detail-success')).toContainText('Ban updated');
	await expect(page.locator('main')).toContainText('E2E updated reason');
	await expect(page.locator('main')).toContainText('2027-05-01T02:00:00.000Z');

	const unbanForm = page.getByTestId('ban-unban-form');
	await unbanForm.locator('input[name="removal_reason"]').fill('E2E unban');
	await unbanForm.locator('button[type="submit"]').click();
	await expect(page.getByTestId('ban-detail-success')).toContainText('Ban unbanned');
	await expect(page.locator('main')).toContainText('removed');

	await page.getByTestId('ban-reapply-form').locator('button[type="submit"]').click();
	await expect(page).toHaveURL(/\/admin\/bans\/\d+\?created=1$/);
	expect(Number(page.url().match(/\/admin\/bans\/(\d+)/)?.[1])).not.toBe(banId);
	await expect(page.getByTestId('ban-created-notice')).toBeVisible();
	await expect(page.locator('main')).toContainText('active');
});

test('staff creates an IP end-date ban and comms block, configures a Discord webhook, and saves settings', async ({ page }) => {
	await loginAsOwner(page);
	await page.goto('/admin/bans');
	await page.getByTestId('ban-create-panel').locator('summary').click();
	const createForm = page.getByTestId('ban-create-form');
	await createForm.locator('select[name="target_type"]').selectOption('ip');
	await createForm.locator('input[name="player_name"]').fill('E2E IP Player');
	await createForm.locator('input[name="player_ip"]').fill('198.51.100.200');
	await createForm.locator('textarea[name="reason"]').fill('E2E IP reason');
	await createForm.locator('select[name="duration_mode"]').selectOption('end_date');
	await createForm.locator('input[name="ends_at_local"]').fill('2027-06-01T12:00');
	await createForm.locator('button[type="submit"]').click();
	await expect(page).toHaveURL(/\/admin\/bans\/\d+\?created=1$/);
	await expect(page.locator('main')).toContainText('198.51.100.200');
	await expect(page.locator('main')).toContainText('active');

	await page.goto('/admin/comms');
	await page.getByTestId('comm-create-panel').locator('summary').click();
	const commForm = page.getByTestId('comm-create-form');
	await commForm.locator('input[name="player_name"]').fill('E2E Comms Player');
	await commForm.locator('input[name="steam_id"]').fill('STEAM_0:0:535353');
	await commForm.locator('select[name="comm_type"]').selectOption('gag');
	await commForm.locator('textarea[name="reason"]').fill('E2E comms reason');
	await commForm.locator('button[type="submit"]').click();
	await expect(page).toHaveURL(/\/admin\/comms\/\d+\?created=1$/);
	await expect(page.getByTestId('comm-created-notice')).toBeVisible();
	await expect(page.locator('main')).toContainText('gag');
	await expect(page.locator('main')).toContainText('active');

	await page.goto('/admin/discord');
	await expect(page.getByTestId('discord-key-missing')).toHaveCount(0);
	const hookForm = page.getByTestId('webhook-create-form');
	await hookForm.locator('input[name="name"]').fill('e2e_hook');
	await hookForm.locator('input[name="url"]').fill('https://discord.com/api/webhooks/123456789/e2e-synthetic-token-9876');
	await hookForm.locator('button[type="submit"]').click();
	await expect(page.getByTestId('discord-success')).toContainText('Discord webhook created');
	const webhooks = await listE2eWebhooks();
	expect(webhooks).toHaveLength(1);
	expect(webhooks[0].name).toBe('e2e_hook');
	expect(webhooks[0].urlEncrypted.startsWith('v1.')).toBe(true);
	expect(webhooks[0].urlEncrypted).not.toContain('discord.com');
	expect(webhooks[0].urlEncrypted).not.toContain('synthetic-token');
	expect(webhooks[0].urlHint ?? '').not.toContain('synthetic-token');
	const hookId = webhooks[0].id;
	const updateForm = page.getByTestId(`webhook-update-form-${hookId}`);
	await updateForm.locator('input[name="name"]').fill('e2e_hook_updated');
	await updateForm.locator('button[type="submit"]').click();
	await expect(page.getByTestId('discord-success')).toContainText('Discord webhook updated');
	expect((await getE2eWebhook(hookId))?.name).toBe('e2e_hook_updated');
	await page.getByTestId(`webhook-delete-form-${hookId}`).locator('button[type="submit"]').click();
	await expect(page.getByTestId('discord-success')).toContainText('Discord webhook deleted');
	expect(await listE2eWebhooks()).toHaveLength(0);

	await page.goto('/admin/settings');
	const settingsForm = page.getByTestId('settings-form');
	await page.getByTestId('setting-site.title').fill('ozfortress bans E2E');
	await page.getByTestId('settings-submit').click();
	await expect(page.getByTestId('settings-success')).toContainText('Settings saved');
	await page.getByTestId('setting-site.title').fill('ozfortress bans');
	await page.getByTestId('settings-submit').click();
	await expect(page.getByTestId('settings-success')).toContainText('Settings saved');
	await expect(page.locator('main')).toContainText('SMTP is optional');
});
