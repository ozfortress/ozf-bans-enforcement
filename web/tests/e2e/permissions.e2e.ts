import { expect, test, type Page } from '@playwright/test';
import { E2E_ACCOUNTS } from './e2e-config';
import {
	findE2eAdminByUsername,
	findE2eGroupByName,
	getE2eGroupMemberIds,
	listE2eAudits,
	resetE2eAccounts
} from './db';

test.describe.configure({ mode: 'serial' });

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173';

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

test('owner creates a limited group and admin through real routes and the new admin is allowed/denied per matrix', async ({
	page,
	browser
}) => {
	const owner = E2E_ACCOUNTS.owner;
	await loginAs(page, owner.username, owner.password);

	// Owner creates a web admin group with only ban.create.
	const groupsResponse = await page.goto('/admin/groups');
	expect(groupsResponse?.status()).toBe(200);
	await expect(page.getByTestId('groups-heading')).toBeVisible();
	await expect(page.getByTestId('group-create-form')).toBeVisible();
	await page.getByTestId('group-create-name').fill('e2e_perm_limited');
	await page.getByTestId('group-capability-ban.create').check();
	await page.getByTestId('group-create-submit').click();
	await expect(page.getByTestId('group-success')).toContainText('e2e_perm_limited');
	await expect(page.getByTestId('group-list')).toContainText('e2e_perm_limited');

	const group = await findE2eGroupByName('e2e_perm_limited');
	expect(group).toBeTruthy();
	expect(group?.capabilities).toEqual(['ban.create']);
	expect(group?.isOwner).toBe(false);

	// Owner adds an admin assigned to that group.
	await page.goto('/admin/admins');
	await expect(page.getByTestId('admin-heading')).toBeVisible();
	await expect(page.getByTestId('admin-create-form')).toBeVisible();
	await page.getByTestId('admin-create-username').fill('e2e_perm_new');
	await page.getByTestId('admin-create-email').fill('e2e-perm-new@example.test');
	await page.getByTestId('admin-create-steam').fill('STEAM_0:1:900000801');
	await page.getByTestId('admin-create-password').fill('e2e-perm-new-password-1');
	await page.getByTestId('create-group-e2e_perm_limited').check();
	await page.getByTestId('admin-create-submit').click();
	await expect(page.getByTestId('admin-success')).toContainText('e2e_perm_new');
	await expect(page.getByTestId('admin-list')).toContainText('e2e_perm_new');
	await expect(page.getByTestId('admin-list')).toContainText('e2e-perm-new@example.test');
	await expect(page.getByTestId('admin-list')).toContainText('e2e_perm_limited');

	const created = await findE2eAdminByUsername('e2e_perm_new');
	expect(created).toBeTruthy();
	expect(created?.email).toBe('e2e-perm-new@example.test');
	expect(created?.isOwner).toBe(false);
	expect(await getE2eGroupMemberIds(group!.id)).toContain(created!.id);

	// Audit rows carry structured actor/target metadata but never secrets or emails.
	const createdAudits = await listE2eAudits({
		actorName: owner.username,
		action: 'admin.created'
	});
	expect(createdAudits.length).toBeGreaterThanOrEqual(1);
	const latest = createdAudits[createdAudits.length - 1];
	const metadata = latest.metadata as {
		actor?: { adminName?: string };
		target?: { type?: string; id?: number; name?: string };
	} | null;
	expect(metadata?.target).toEqual({ type: 'admin', id: created!.id, name: 'e2e_perm_new' });
	expect(metadata?.actor?.adminName).toBe(owner.username);
	const serializedAudits = JSON.stringify(createdAudits);
	expect(serializedAudits).not.toContain('e2e-perm-new@example.test');
	expect(serializedAudits).not.toContain('e2e-perm-new-password-1');

	// The new admin (group grants ban.create only) is allowed /admin but denied admin tooling.
	const newContext = await browser.newContext({ baseURL: BASE_URL });
	const newPage = await newContext.newPage();
	try {
		await loginAs(newPage, 'e2e_perm_new', 'e2e-perm-new-password-1');
		await expect(newPage.getByTestId('account-username')).toHaveText('e2e_perm_new');
		await expect(newPage.getByTestId('account-capabilities')).toContainText('Add bans and comms');
		const adminLanding = await newPage.goto('/admin');
		expect(adminLanding?.status()).toBe(200);
		await expect(newPage.getByTestId('menu-bans')).toBeVisible();
		await expect(newPage.getByTestId('menu-admins')).toHaveCount(0);
		for (const path of ['/admin/admins', '/admin/groups', '/admin/audit', '/admin/owner']) {
			const response = await newPage.goto(path);
			expect(response?.status(), `denied ${path}`).toBe(403);
		}
		await expect(newPage.getByTestId('admin-heading')).toHaveCount(0);
	} finally {
		await newContext.close();
	}
});

test('limited admin is denied admin, group, owner, and audit routes with denied audits recorded', async ({
	page
}) => {
	const limited = E2E_ACCOUNTS.limited;
	await loginAs(page, limited.username, limited.password);

	const deniedRoutes: Array<{ path: string; heading: string; action: string }> = [
		{ path: '/admin/admins', heading: 'admin-heading', action: 'admin.list.denied' },
		{ path: '/admin/groups', heading: 'groups-heading', action: 'group.list.denied' },
		{ path: '/admin/audit', heading: 'audit-heading', action: 'audit.query.denied' }
	];
	for (const route of deniedRoutes) {
		const response = await page.goto(route.path);
		expect(response?.status(), `denied ${route.path}`).toBe(403);
		await expect(page.getByTestId(route.heading)).toHaveCount(0);
		expect(await page.content()).not.toContain('@example.test');
		const audits = await listE2eAudits({ actorName: limited.username, action: route.action });
		expect(audits.length, `audit for ${route.action}`).toBeGreaterThanOrEqual(1);
		expect(audits[audits.length - 1].severity).toBe('security');
	}
	const ownerRoute = await page.goto('/admin/owner');
	expect(ownerRoute?.status()).toBe(403);
	await expect(page.getByTestId('owner-tools-heading')).toHaveCount(0);
});

test('admin manager can list admins but is denied groups, audit, owner, and escalation is rejected and audited', async ({
	page
}) => {
	const manager = E2E_ACCOUNTS.adminManager;
	await loginAs(page, manager.username, manager.password);

	const adminsResponse = await page.goto('/admin/admins');
	expect(adminsResponse?.status()).toBe(200);
	await expect(page.getByTestId('admin-heading')).toBeVisible();
	await expect(page.getByTestId('admin-list')).toBeVisible();
	await expect(page.getByTestId('admin-list')).toContainText(manager.email);

	for (const path of ['/admin/groups', '/admin/audit', '/admin/owner']) {
		const response = await page.goto(path);
		expect(response?.status(), `denied ${path}`).toBe(403);
	}
	await expect(page.getByTestId('groups-heading')).toHaveCount(0);
	await expect(page.getByTestId('audit-heading')).toHaveCount(0);

	const groupAudits = await listE2eAudits({
		actorName: manager.username,
		action: 'group.list.denied'
	});
	expect(groupAudits.length).toBeGreaterThanOrEqual(1);
	const auditDenied = await listE2eAudits({
		actorName: manager.username,
		action: 'audit.query.denied'
	});
	expect(auditDenied.length).toBeGreaterThanOrEqual(1);

	// Attempt to grant a capability the manager does not hold.
	await page.goto('/admin/admins');
	await page.getByTestId('admin-create-username').fill('e2e_perm_escalated');
	await page.getByTestId('admin-create-email').fill('e2e-perm-escalated@example.test');
	await page.getByTestId('create-capability-settings.manage').check();
	await page.getByTestId('admin-create-submit').click();
	await expect(page.getByTestId('admin-error')).toContainText('Cannot grant capabilities you do not hold');
	await expect(page.getByTestId('admin-error-code')).toHaveText('admin.capability_escalation');

	expect(await findE2eAdminByUsername('e2e_perm_escalated')).toBeNull();
	const escalationAudits = await listE2eAudits({
		actorName: manager.username,
		action: 'admin.create.denied'
	});
	expect(escalationAudits.length).toBeGreaterThanOrEqual(1);
	const escalationMetadata = escalationAudits[escalationAudits.length - 1].metadata as {
		reason?: string;
	} | null;
	expect(escalationMetadata?.reason).toBe('capability_escalation');
});

test('group manager can view groups but is denied admins, audit, and owner routes', async ({ page }) => {
	const manager = E2E_ACCOUNTS.groupManager;
	await loginAs(page, manager.username, manager.password);

	const groupsResponse = await page.goto('/admin/groups');
	expect(groupsResponse?.status()).toBe(200);
	await expect(page.getByTestId('groups-heading')).toBeVisible();
	await expect(page.getByTestId('group-create-form')).toBeVisible();

	for (const path of ['/admin/admins', '/admin/audit', '/admin/owner']) {
		const response = await page.goto(path);
		expect(response?.status(), `denied ${path}`).toBe(403);
	}
	await expect(page.getByTestId('admin-heading')).toHaveCount(0);
	await expect(page.getByTestId('audit-heading')).toHaveCount(0);

	const adminDenied = await listE2eAudits({
		actorName: manager.username,
		action: 'admin.list.denied'
	});
	expect(adminDenied.length).toBeGreaterThanOrEqual(1);
	const auditDenied = await listE2eAudits({
		actorName: manager.username,
		action: 'audit.query.denied'
	});
	expect(auditDenied.length).toBeGreaterThanOrEqual(1);
});
