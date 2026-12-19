import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, request, test, type Page } from '@playwright/test';
import { E2E_ACCOUNTS, E2E_UPLOAD_DIR } from './e2e-config';
import {
	countE2eDemoAudits,
	getE2eDemo,
	resetE2eAccounts,
	resetE2eEvidence
} from './db';

test.describe.configure({ mode: 'serial' });

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173';

async function loginAs(page: Page, username: string, password: string): Promise<void> {
	await page.goto('/login');
	await expect(page.getByTestId('login-form')).toBeVisible();
	await page.getByTestId('login-username').fill(username);
	await page.getByTestId('login-password').fill(password);
	await page.getByTestId('login-submit').click();
	await expect(page).toHaveURL(/\/account$/);
}

function sha256(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function demoIdFromHref(href: string | null): number {
	const match = href?.match(/\/api\/evidence\/(\d+)\/download$/);
	expect(match, `download href should contain a demo id, got ${href}`).toBeTruthy();
	return Number(match![1]);
}

test.beforeEach(async () => {
	rmSync(E2E_UPLOAD_DIR, { recursive: true, force: true });
	// Clear demo rows while the E2E admin ids still exist, then reset accounts.
	await resetE2eEvidence();
	await resetE2eAccounts();
});

test.afterAll(async () => {
	await resetE2eEvidence();
	rmSync(E2E_UPLOAD_DIR, { recursive: true, force: true });
});

test('owner uploads a demo through the real form and downloads exact bytes with matching SHA-256', async ({
	page
}) => {
	const owner = E2E_ACCOUNTS.owner;
	await loginAs(page, owner.username, owner.password);
	await page.goto('/admin/evidence');
	await expect(page.getByTestId('evidence-upload-form')).toBeVisible();
	await expect(page.getByTestId('evidence-empty')).toBeVisible();

	const bytes = Buffer.alloc(4096);
	for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 7) % 251;
	Buffer.from('e2e-synthetic-upload-body').copy(bytes, 32);
	const expectedSha = sha256(bytes);

	await page.getByTestId('evidence-file-input').setInputFiles({
		name: 'e2e-synthetic-match.dem',
		mimeType: 'application/octet-stream',
		buffer: bytes
	});
	await page.getByTestId('evidence-upload-submit').click();

	await expect(page.getByTestId('evidence-success')).toContainText('Uploaded e2e-synthetic-match.dem');
	await expect(page.getByTestId('evidence-empty')).toHaveCount(0);
	await expect(page.getByTestId('evidence-table')).toContainText(expectedSha);
	await expect(page.getByTestId('evidence-table')).toContainText('e2e-synthetic-match.dem');

	const downloadLink = page.locator('[data-testid^="evidence-download-"]');
	await expect(downloadLink).toHaveCount(1);
	const href = await downloadLink.getAttribute('href');
	const demoId = demoIdFromHref(href);
	expect(href).toBe(`/api/evidence/${demoId}/download`);

	// The DB row stores a random key and SHA-256; the private file is outside static.
	const demo = await getE2eDemo(demoId);
	expect(demo).toBeTruthy();
	expect(demo?.storedFilename).toMatch(/^[a-f0-9]{32}\.dem$/);
	expect(demo?.storedFilename).not.toContain('e2e-synthetic-match');
	expect(demo?.sha256).toBe(expectedSha);
	expect(demo?.sizeBytes).toBe(bytes.length);
	expect(demo?.removedAt).toBeNull();
	expect(demo?.uploadedBy).not.toBeNull();

	const storedPath = join(E2E_UPLOAD_DIR, demo!.storedFilename);
	expect(existsSync(storedPath)).toBe(true);
	expect(readFileSync(storedPath)).toEqual(bytes);
	expect(existsSync(join(process.cwd(), 'static', demo!.storedFilename))).toBe(false);
	expect(readdirSync(E2E_UPLOAD_DIR)).toEqual([demo!.storedFilename]);
	expect(await countE2eDemoAudits(demoId, 'demo.uploaded')).toBe(1);

	// Authorized download over the real route: exact bytes, SHA, and safe headers.
	const response = await page.request.get(href!);
	expect(response.status()).toBe(200);
	expect(Buffer.from(await response.body())).toEqual(bytes);
	const headers = response.headers();
	expect(headers['x-upload-sha256']).toBe(expectedSha);
	expect(headers['content-type']).toBe('application/octet-stream');
	expect(headers['content-length']).toBe(String(bytes.length));
	expect(headers['x-content-type-options']).toBe('nosniff');
	expect(headers['cache-control']).toContain('no-store');
	expect(headers['content-security-policy']).toContain('default-src');
	expect(headers['content-security-policy']).toContain('frame-ancestors');
	expect(headers['content-disposition']).toContain('attachment');
	expect(headers['content-disposition']).toContain('e2e-synthetic-match.dem');

	// Browser click download also yields exact bytes.
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		downloadLink.click()
	]);
	expect(download.suggestedFilename()).toBe('e2e-synthetic-match.dem');
	const downloadedPath = await download.path();
	expect(downloadedPath).toBeTruthy();
	expect(readFileSync(downloadedPath!)).toEqual(bytes);

	// Removal through the real form deletes the file and keeps an audit row.
	await page.getByTestId(`evidence-remove-reason-${demoId}`).fill('E2E synthetic cleanup');
	await page.getByTestId(`evidence-remove-${demoId}`).click();
	await expect(page.getByTestId('evidence-success')).toContainText('Demo evidence removed.');
	await expect(page.getByTestId('evidence-empty')).toBeVisible();
	expect(existsSync(storedPath)).toBe(false);
	expect(await countE2eDemoAudits(demoId, 'demo.removed')).toBe(1);
	const afterRemoval = await page.request.get(href!);
	expect(afterRemoval.status()).toBe(410);
	expect((await afterRemoval.json()).code).toBe('upload.removed');
});

test('disallowed HTML upload is rejected through the form and no file persists', async ({ page }) => {
	const owner = E2E_ACCOUNTS.owner;
	await loginAs(page, owner.username, owner.password);
	await page.goto('/admin/evidence');

	await page.getByTestId('evidence-file-input').setInputFiles({
		name: 'e2e-disallowed.html',
		mimeType: 'text/html',
		buffer: Buffer.from('<html><body>synthetic</body></html>')
	});
	await page.getByTestId('evidence-upload-submit').click();

	await expect(page.getByTestId('evidence-error')).toContainText('extension is not allowed');
	await expect(page.getByTestId('evidence-empty')).toBeVisible();
	const files = existsSync(E2E_UPLOAD_DIR) ? readdirSync(E2E_UPLOAD_DIR) : [];
	expect(files).toEqual([]);
});

test('unauthenticated and unrelated admins cannot download uploaded evidence', async ({
	page,
	browser
}) => {
	const owner = E2E_ACCOUNTS.owner;
	await loginAs(page, owner.username, owner.password);
	await page.goto('/admin/evidence');

	const bytes = Buffer.from('e2e-private-demo-bytes');
	await page.getByTestId('evidence-file-input').setInputFiles({
		name: 'e2e-private.dem',
		mimeType: 'application/octet-stream',
		buffer: bytes
	});
	await page.getByTestId('evidence-upload-submit').click();
	await expect(page.getByTestId('evidence-success')).toBeVisible();
	const href = await page.locator('[data-testid^="evidence-download-"]').getAttribute('href');
	const demoId = demoIdFromHref(href);

	// No session cookie -> 401 typed JSON, no bytes.
	const anonymous = await request.newContext({ baseURL: BASE_URL });
	try {
		const response = await anonymous.get(href!);
		expect(response.status()).toBe(401);
		const body = await response.json();
		expect(body.code).toBe('auth.unauthorized');
		expect(JSON.stringify(body)).not.toContain('e2e-private-demo-bytes');
	} finally {
		await anonymous.dispose();
	}

	// A different admin with only ban.create can open the page but cannot download
	// or remove the owner's private demo.
	const limited = E2E_ACCOUNTS.limited;
	const limitedContext = await browser.newContext({ baseURL: BASE_URL });
	try {
		const limitedPage = await limitedContext.newPage();
		await loginAs(limitedPage, limited.username, limited.password);
		await limitedPage.goto('/admin/evidence');
		await expect(limitedPage.getByTestId(`evidence-row-${demoId}`)).toBeVisible();
		await expect(limitedPage.locator('[data-testid^="evidence-download-"]')).toHaveCount(0);
		await expect(limitedPage.locator('[data-testid^="evidence-remove-"]')).toHaveCount(0);

		const response = await limitedPage.request.get(href!);
		expect(response.status()).toBe(403);
		const body = await response.json();
		expect(body.code).toBe('auth.forbidden');
	} finally {
		await limitedContext.close();
	}
});
