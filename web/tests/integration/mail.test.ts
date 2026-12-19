import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { asc, eq, inArray, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthService, GENERIC_PASSWORD_RESET_MESSAGE } from '../../src/lib/server/auth/auth-service';
import { sha256Hex, verifyPassword } from '../../src/lib/server/auth/crypto';
import { FixedWindowRateLimiter } from '../../src/lib/server/auth/rate-limit';
import type { AppDatabase } from '../../src/lib/server/database';
import {
	adminGroupMembers,
	adminGroups,
	admins,
	auditLog,
	mailOutbox,
	passwordResetTokens,
	sessions,
	settings
} from '../../src/lib/server/db/schema';
import { ConfigError } from '../../src/lib/server/errors';
import { createAuthMailer } from '../../src/lib/server/mail/auth-mailer';
import { loadSmtpConfig } from '../../src/lib/server/mail/config';
import { MemoryMailLogger } from '../../src/lib/server/mail/logging';
import { MailService } from '../../src/lib/server/mail/mail-service';
import { SmtpMailTransport } from '../../src/lib/server/mail/transport';
import type { MailMessage, MailTransport, NotificationResult } from '../../src/lib/server/mail/types';
import { SettingsService, seedDefaultSettings } from '../../src/lib/server/settings/service';
import { FakeClock } from '../helpers/clock';
import { SYNTHETIC_ADMIN_HASH } from '../helpers/factories';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';
import { ManualMailScheduler } from '../helpers/mail';
import {
	messagesTo,
	waitForMailpitMessages,
	waitForMessageWithSubject,
	waitForMessagesTo
} from '../helpers/mailpit';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const BASE_URL = 'https://bans.synthetic.test';
const SYNTHETIC_SMTP_PASSWORD = 'synthetic-smtp-pass-never-log';
const SYNTHETIC_ERROR_TOKEN = 'synthetic-error-token-never-log';
const OWNER_ACTOR = { adminId: null, adminName: 'synthetic_mail_owner', isOwner: true } as const;

let emailCounter = 0;
function uniqueEmail(prefix: string): string {
	emailCounter += 1;
	return `${prefix}-${emailCounter}-${randomBytes(4).toString('hex')}@synthetic.test`;
}

async function expectConfigError(
	promise: Promise<unknown>,
	code: string,
	status?: number
): Promise<ConfigError> {
	let caught: unknown;
	try {
		await promise;
	} catch (error) {
		caught = error;
	}
	expect(caught, `expected ConfigError ${code}`).toBeInstanceOf(ConfigError);
	const configError = caught as ConfigError;
	expect(configError.code).toBe(code);
	if (status !== undefined) expect(configError.status).toBe(status);
	return configError;
}

function failingError(fields: Record<string, unknown>, message: string): Error {
	return Object.assign(new Error(message), fields);
}

/** Bounded polling helper for real worker timing; never a fixed sleep. */
async function waitUntil(
	predicate: () => boolean | Promise<boolean>,
	timeoutMs = 3_000,
	label = 'condition'
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (await predicate()) return;
		if (Date.now() >= deadline) {
			throw new Error(`Timed out waiting for ${label} within ${timeoutMs}ms`);
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

class ScriptedTransport implements MailTransport {
	readonly calls: MailMessage[] = [];
	private readonly script: Array<Error | 'ok'>;

	constructor(script: Array<Error | 'ok'>) {
		this.script = [...script];
	}

	async send(message: MailMessage): Promise<{ acceptedCount: number }> {
		this.calls.push(message);
		const next = this.script.shift();
		if (next === undefined || next === 'ok') return { acceptedCount: 1 };
		throw next;
	}
}

class CountingSmtpTransport implements MailTransport {
	readonly calls: MailMessage[] = [];
	private readonly inner: SmtpMailTransport;

	constructor(inner: SmtpMailTransport) {
		this.inner = inner;
	}

	async send(message: MailMessage): Promise<{ acceptedCount: number }> {
		this.calls.push(message);
		return this.inner.send(message);
	}
}

describe.skipIf(!servicesEnabled)('SMTP mail, lost-password, notifications, and test email', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	const clock = new FakeClock('2026-12-19T00:00:00.000Z');

	beforeAll(async () => {
		connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
			timezone: 'Z'
		});
		await connection.query("SET time_zone = '+00:00'");
		const drizzleDb = drizzle({ client: connection });
		await migrate(drizzleDb, {
			migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url))
		});
		db = drizzleDb;
	});

	afterAll(async () => {
		await connection.end();
	});

	beforeEach(async () => {
		clock.set('2026-12-19T00:00:00.000Z');
		await db.delete(mailOutbox);
		await db.delete(passwordResetTokens);
		await db.delete(sessions);
		await db.delete(adminGroupMembers);
		await db.delete(adminGroups);
		await db.delete(admins);
		await db.delete(auditLog);
		await db.delete(settings);
		await seedDefaultSettings(db);
	});

	async function insertAdmin(input: {
		username: string;
		email: string;
		capabilities?: string[];
		isOwner?: boolean;
		isActive?: boolean;
	}): Promise<number> {
		const now = clock.now();
		const [result] = await db.insert(admins).values({
			username: input.username,
			email: input.email,
			passwordHash: SYNTHETIC_ADMIN_HASH,
			capabilities: input.capabilities ?? [],
			isOwner: input.isOwner ?? false,
			isActive: input.isActive ?? true,
			createdAt: now,
			updatedAt: now
		});
		return Number(result.insertId);
	}

	async function configureSmtp(
		overrides: Record<string, unknown> = {}
	): Promise<void> {
		const service = new SettingsService(db, { clock, env: {} });
		await service.update(OWNER_ACTOR, {
			'smtp.host': '127.0.0.1',
			'smtp.port': TEST_SERVICE_PORTS.mailpitSmtp,
			'smtp.user': 'synthetic-mail-user',
			'smtp.pass': SYNTHETIC_SMTP_PASSWORD,
			'smtp.verify_peer': false,
			'config.mail.from_email': 'no-reply@ozf-bans.test',
			'config.mail.from_name': 'Ozfortress Bans Test',
			...overrides
		});
	}

	async function setSetting(key: string, value: unknown): Promise<void> {
		const service = new SettingsService(db, { clock, env: {} });
		await service.set(OWNER_ACTOR, key, value);
	}

	async function auditRows() {
		return db.select().from(auditLog).orderBy(asc(auditLog.id));
	}

	function makeAuth(mail: MailService): AuthService {
		return new AuthService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			mail: createAuthMailer(mail),
			resetRateLimiter: new FixedWindowRateLimiter({
				limit: 100,
				windowSeconds: 60,
				clock
			})
		});
	}

	it('returns the same generic response for known and unknown emails and delivers a single-use expiring reset link via Mailpit', async () => {
		await configureSmtp();
		const adminEmail = uniqueEmail('reset-known');
		const unknownEmail = uniqueEmail('reset-unknown');
		const adminId = await insertAdmin({
			username: 'synthetic_mail_reset',
			email: adminEmail
		});
		const logger = new MemoryMailLogger();
		const mail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger,
			scheduler: new ManualMailScheduler(),
			baseUrl: BASE_URL
		});
		const auth = makeAuth(mail);

		const unknownResponse = await auth.requestPasswordReset({ email: unknownEmail });
		const knownResponse = await auth.requestPasswordReset({ email: adminEmail });
		expect(unknownResponse.message).toBe(GENERIC_PASSWORD_RESET_MESSAGE);
		expect(knownResponse.message).toBe(GENERIC_PASSWORD_RESET_MESSAGE);
		expect(unknownResponse).toEqual(knownResponse);

		// Unknown accounts never generate a message.
		expect(await messagesTo(unknownEmail)).toHaveLength(0);

		const summaries = await waitForMessagesTo(adminEmail, 1);
		expect(summaries).toHaveLength(1);
		const summary = summaries[0];
		expect(summary.From.Address).toBe('no-reply@ozf-bans.test');
		expect(summary.To.map((entry) => entry.Address)).toEqual([adminEmail]);
		expect(summary.Subject.toLowerCase()).toContain('password reset');

		const { getMailpitMessage } = await import('../helpers/mailpit');
		const detail = await getMailpitMessage(summary.ID);
		const match = detail.Text.match(/\/lost-password\?token=([A-Za-z0-9_-]+)/);
		expect(match, 'reset email contains a tokenized link').not.toBeNull();
		const token = match![1];
		expect(detail.Text).toContain(BASE_URL);

		const tokenRows = await db
			.select()
			.from(passwordResetTokens)
			.where(eq(passwordResetTokens.adminId, adminId));
		expect(tokenRows).toHaveLength(1);
		expect(tokenRows[0].tokenHash).toBe(sha256Hex(token));
		expect(tokenRows[0].usedAt).toBeNull();
		expect(tokenRows[0].expiresAt.getTime()).toBe(clock.now().getTime() + 60 * 60_000);

		const newPassword = 'synthetic-mail-reset-password-1';
		await auth.consumePasswordReset({
			token,
			newPassword,
			confirmPassword: newPassword
		});
		const [updatedAdmin] = await db.select().from(admins).where(eq(admins.id, adminId)).limit(1);
		expect(await verifyPassword(newPassword, updatedAdmin.passwordHash)).toBe(true);
		const [usedToken] = await db
			.select()
			.from(passwordResetTokens)
			.where(eq(passwordResetTokens.adminId, adminId))
			.limit(1);
		expect(usedToken.usedAt?.getTime()).toBe(clock.now().getTime());

		// Same token is rejected on reuse.
		await expectConfigError(
			auth.consumePasswordReset({
				token,
				newPassword: 'synthetic-mail-reset-password-2'
			}),
			'auth.reset_token_invalid',
			400
		);

		// A fresh token expires by the fake clock.
		await auth.requestPasswordReset({ email: adminEmail });
		const secondSummaries = await waitForMessagesTo(adminEmail, 2);
		expect(secondSummaries.length).toBeGreaterThanOrEqual(2);
		const newest = [...secondSummaries].sort(
			(a, b) => Date.parse(b.Created) - Date.parse(a.Created)
		)[0];
		const secondDetail = await getMailpitMessage(newest.ID);
		const secondMatch = secondDetail.Text.match(/\/lost-password\?token=([A-Za-z0-9_-]+)/);
		expect(secondMatch).not.toBeNull();
		const secondToken = secondMatch![1];
		expect(secondToken).not.toBe(token);

		clock.advanceMinutes(61);
		await expectConfigError(
			auth.consumePasswordReset({
				token: secondToken,
				newPassword: 'synthetic-mail-reset-password-3'
			}),
			'auth.reset_token_expired',
			400
		);

		const serializedLogs = JSON.stringify(logger.events);
		const serializedAudit = JSON.stringify(await auditRows());
		for (const forbidden of [
			adminEmail,
			unknownEmail,
			token,
			secondToken,
			SYNTHETIC_SMTP_PASSWORD,
			newPassword
		]) {
			expect(serializedLogs).not.toContain(forbidden);
			expect(serializedAudit).not.toContain(forbidden);
		}
		mail.close();
	});

	it('delivers the admin test email, denies unauthorized callers, and disables safely when SMTP is unconfigured', async () => {
		await configureSmtp();
		const adminEmail = uniqueEmail('test-admin');
		const directRecipient = uniqueEmail('test-direct');
		const adminId = await insertAdmin({
			username: 'synthetic_mail_settings',
			email: adminEmail,
			capabilities: ['settings.manage']
		});
		const logger = new MemoryMailLogger();
		const mail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger,
			scheduler: new ManualMailScheduler(),
			baseUrl: BASE_URL
		});
		const authorized = {
			adminId,
			adminName: 'synthetic_mail_settings',
			capabilities: ['settings.manage']
		};

		const denied = await expectConfigError(
			mail.sendTestEmail(
				{ adminId: null, adminName: 'synthetic_mail_limited', capabilities: ['ban.create'] },
				{ to: directRecipient }
			),
			'auth.forbidden',
			403
		);
		expect(denied.message).toContain('settings.manage');
		expect(await messagesTo(directRecipient)).toHaveLength(0);
		const deniedAudit = (await auditRows()).find(
			(row) => row.action === 'mail.test_email.denied'
		);
		expect(deniedAudit).toBeTruthy();

		const sent = await mail.sendTestEmail(authorized, { to: directRecipient });
		expect(sent).toEqual({ sent: true });
		const detail = await waitForMessageWithSubject(directRecipient, 'SMTP test');
		expect(detail.Subject).toContain('Ozfortress Bans');
		expect(detail.From.Address).toBe('no-reply@ozf-bans.test');
		expect(detail.To.map((entry) => entry.Address)).toEqual([directRecipient]);
		expect(detail.Text).toContain('test email');

		// Omitting `to` uses the acting admin's stored email.
		await mail.sendTestEmail(authorized, {});
		await waitForMessagesTo(adminEmail, 1);

		// Invalid recipients are rejected before any SMTP I/O.
		const invalidTo = `bad\r\nbcc:${uniqueEmail('injected')}`;
		await expectConfigError(mail.sendTestEmail(authorized, { to: invalidTo }), 'mail.invalid_email', 400);

		const sentAudit = (await auditRows()).filter((row) => row.action === 'mail.test_email.sent');
		expect(sentAudit).toHaveLength(2);
		expect(JSON.stringify(sentAudit)).not.toContain(directRecipient);
		expect(JSON.stringify(sentAudit)).not.toContain(adminEmail);
		expect(JSON.stringify(logger.events)).not.toContain(directRecipient);
		expect(JSON.stringify(logger.events)).not.toContain(SYNTHETIC_SMTP_PASSWORD);

		// Unconfigured SMTP disables test email clearly and safely.
		await setSetting('smtp.host', '');
		const status = await mail.getStatus();
		expect(status).toEqual({ configured: false, reason: 'smtp_unconfigured' });
		const disabledTo = uniqueEmail('test-disabled');
		const disabledError = await expectConfigError(
			mail.sendTestEmail(authorized, { to: disabledTo }),
			'mail.smtp_not_configured',
			409
		);
		expect(JSON.stringify(disabledError)).not.toContain(disabledTo);
		expect(JSON.stringify(disabledError)).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		expect(await messagesTo(disabledTo)).toHaveLength(0);
		const disabledAudit = (await auditRows()).find(
			(row) => row.action === 'mail.test_email.disabled'
		);
		expect(disabledAudit).toBeTruthy();
		expect(JSON.stringify(disabledAudit)).not.toContain(disabledTo);

		// Lost-password with unconfigured SMTP keeps the generic response and leaks nothing.
		const resetEmail = uniqueEmail('reset-disabled');
		await insertAdmin({ username: 'synthetic_mail_reset_disabled', email: resetEmail });
		const auth = makeAuth(mail);
		const response = await auth.requestPasswordReset({ email: resetEmail });
		expect(response.message).toBe(GENERIC_PASSWORD_RESET_MESSAGE);
		expect(await messagesTo(resetEmail)).toHaveLength(0);
		const resetFailAudit = (await auditRows()).find(
			(row) => row.action === 'auth.password_reset.mail_failed'
		);
		expect(resetFailAudit).toBeTruthy();
		const [tokenRow] = await db.select().from(passwordResetTokens).limit(1);
		for (const forbidden of [resetEmail, SYNTHETIC_SMTP_PASSWORD, tokenRow?.tokenHash ?? '']) {
			if (!forbidden) continue;
			expect(JSON.stringify(logger.events)).not.toContain(forbidden);
			expect(JSON.stringify(await auditRows())).not.toContain(forbidden);
		}
		expect(
			logger.events.some(
				(event) =>
					event.event === 'mail.skipped' &&
					event.kind === 'password_reset' &&
					event.reason === 'unconfigured'
			)
		).toBe(true);
		mail.close();
	});

	it('enqueues job-safe submission and protest notifications respecting admin preferences and settings', async () => {
		await configureSmtp();
		const subOnlyEmail = uniqueEmail('notify-sub-manage');
		const notifySubEmail = uniqueEmail('notify-sub-flag');
		const groupMemberEmail = uniqueEmail('notify-sub-group');
		const plainEmail = uniqueEmail('notify-plain');
		const inactiveEmail = uniqueEmail('notify-inactive');
		const protestFullEmail = uniqueEmail('notify-protest-full');
		const protestNoNotifyEmail = uniqueEmail('notify-protest-nonotify');
		const protestNotifyOnlyEmail = uniqueEmail('notify-protest-manageonly');
		const involvedEmail = uniqueEmail('notify-protest-involved');

		await insertAdmin({
			username: 'synthetic_mail_sub_manage',
			email: subOnlyEmail,
			capabilities: ['submission.manage']
		});
		await insertAdmin({
			username: 'synthetic_mail_sub_flag',
			email: notifySubEmail,
			capabilities: ['notify.submissions']
		});
		await insertAdmin({
			username: 'synthetic_mail_plain',
			email: plainEmail,
			capabilities: ['ban.create']
		});
		await insertAdmin({
			username: 'synthetic_mail_inactive',
			email: inactiveEmail,
			capabilities: ['notify.submissions'],
			isActive: false
		});
		const groupMemberId = await insertAdmin({
			username: 'synthetic_mail_group_member',
			email: groupMemberEmail,
			capabilities: []
		});
		const [groupResult] = await db.insert(adminGroups).values({
			name: 'synthetic_mail_notify_group',
			capabilities: ['notify.submissions'],
			isOwner: false,
			position: 0
		});
		await db.insert(adminGroupMembers).values({
			adminId: groupMemberId,
			groupId: Number(groupResult.insertId)
		});
		await insertAdmin({
			username: 'synthetic_mail_protest_full',
			email: protestFullEmail,
			capabilities: ['protest.manage', 'notify.protests']
		});
		await insertAdmin({
			username: 'synthetic_mail_protest_nonotify',
			email: protestNoNotifyEmail,
			capabilities: ['protest.manage']
		});
		await insertAdmin({
			username: 'synthetic_mail_protest_manageonly',
			email: protestNotifyOnlyEmail,
			capabilities: ['notify.protests']
		});
		const involvedId = await insertAdmin({
			username: 'synthetic_mail_protest_involved',
			email: involvedEmail,
			capabilities: ['protest.manage', 'notify.protests']
		});
		const nonNotifyAdminId = await insertAdmin({
			username: 'synthetic_mail_protest_banadmin',
			email: uniqueEmail('notify-protest-banadmin'),
			capabilities: []
		});
		const inactiveInvolvedId = await insertAdmin({
			username: 'synthetic_mail_protest_inactive',
			email: uniqueEmail('notify-protest-inactive'),
			capabilities: ['protest.manage', 'notify.protests'],
			isActive: false
		});

		const config = await loadSmtpConfig(db, { clock, env: {} });
		const transport = new CountingSmtpTransport(new SmtpMailTransport(config));
		const scheduler = new ManualMailScheduler();
		const logger = new MemoryMailLogger();
		const mail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger,
			scheduler,
			transport,
			baseUrl: BASE_URL
		});

		// Calling inside a DB transaction with the transaction handle must keep the
		// outbox rows uncommitted and must not perform SMTP I/O synchronously.
		let queuedResult!: NotificationResult;
		await db.transaction(async (tx) => {
			queuedResult = await mail.notifySubmissionCreated(
				{
					id: 101,
					playerName: 'Synthetic Player',
					steamId: 'STEAM_0:0:900000101',
					reason: 'Synthetic reason',
					source: 'Synthetic server'
				},
				{ transaction: tx }
			);
			expect(queuedResult).toEqual({ queued: 3, skipped: null });
			expect(transport.calls).toHaveLength(0);
		});
		expect(transport.calls).toHaveLength(0);
		expect(await mail.pendingMailCount()).toBe(3);

		const submissionRun = await mail.getQueue().processDue();
		expect(submissionRun).toEqual({ processed: 3, sent: 3, retried: 0, dead: 0 });
		expect(await mail.pendingMailCount()).toBe(0);
		expect(transport.calls.map((call) => call.to).sort()).toEqual(
			[groupMemberEmail, notifySubEmail, subOnlyEmail].sort()
		);

		for (const recipient of [subOnlyEmail, notifySubEmail, groupMemberEmail]) {
			const detail = await waitForMessageWithSubject(recipient, '#101');
			expect(detail.Text).toContain('Synthetic Player');
			expect(detail.Text).toContain('Synthetic reason');
			expect(detail.Text).toContain(`${BASE_URL}/admin/submissions`);
			expect(detail.Text).not.toContain('@synthetic.test');
		}
		expect(await messagesTo(plainEmail)).toHaveLength(0);
		expect(await messagesTo(inactiveEmail)).toHaveLength(0);
		expect(await messagesTo(protestFullEmail)).toHaveLength(0);

		// Protest notifications: all admins with protest.manage + notify.protests.
		const protestAll = await mail.notifyProtestCreated({
			id: 201,
			banId: 12,
			banAdminId: involvedId,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000201',
			reason: 'Synthetic appeal'
		});
		expect(protestAll).toEqual({ queued: 2, skipped: null });
		await mail.getQueue().processDue();
		const protestFullMessage = await waitForMessageWithSubject(protestFullEmail, '#201');
		expect(protestFullMessage.Text).toContain(`${BASE_URL}/admin/protests`);
		await waitForMessageWithSubject(involvedEmail, '#201');
		expect(await messagesTo(protestNoNotifyEmail)).toHaveLength(0);
		expect(await messagesTo(protestNotifyOnlyEmail)).toHaveLength(0);

		// protest.emailonlyinvolved restricts the notification to the ban's admin.
		await setSetting('protest.emailonlyinvolved', true);
		const protestRestricted = await mail.notifyProtestCreated({
			id: 202,
			banId: 13,
			banAdminId: involvedId,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000202',
			reason: 'Synthetic restricted appeal'
		});
		expect(protestRestricted).toEqual({ queued: 1, skipped: null });
		await mail.getQueue().processDue();
		await waitForMessageWithSubject(involvedEmail, '#202');
		const protestFullMessages = await messagesTo(protestFullEmail);
		expect(protestFullMessages.some((message) => message.Subject.includes('#202'))).toBe(false);

		// Involved admin without notification capability yields no recipients.
		const protestNone = await mail.notifyProtestCreated({
			id: 203,
			banId: 14,
			banAdminId: nonNotifyAdminId,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000203',
			reason: 'Synthetic ineligible appeal'
		});
		expect(protestNone).toEqual({ queued: 0, skipped: 'no_recipients' });
		expect(
			(await auditRows()).some(
				(row) =>
					row.action === 'mail.notification.skipped' &&
					row.entityId === 203 &&
					(row.metadata as Record<string, unknown> | null)?.reason === 'no_recipients'
			)
		).toBe(true);

		// Strict emailonlyinvolved: unknown, inactive, or unqualified involved
		// admin must never fall back to broadcasting to qualified admins.
		const callsBeforeStrict = transport.calls.length;
		const protestUnknown = await mail.notifyProtestCreated({
			id: 205,
			banId: 16,
			banAdminId: 99_999_999,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000205',
			reason: 'Synthetic unknown involved appeal'
		});
		expect(protestUnknown).toEqual({ queued: 0, skipped: 'no_recipients' });
		const protestInactive = await mail.notifyProtestCreated({
			id: 206,
			banId: 17,
			banAdminId: inactiveInvolvedId,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000206',
			reason: 'Synthetic inactive involved appeal'
		});
		expect(protestInactive).toEqual({ queued: 0, skipped: 'no_recipients' });
		const protestUnqualified = await mail.notifyProtestCreated({
			id: 207,
			banId: 18,
			banAdminId: nonNotifyAdminId,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000207',
			reason: 'Synthetic unqualified involved appeal'
		});
		expect(protestUnqualified).toEqual({ queued: 0, skipped: 'no_recipients' });
		expect(transport.calls).toHaveLength(callsBeforeStrict);
		expect(await mail.pendingMailCount()).toBe(0);
		expect(await messagesTo(protestFullEmail)).toHaveLength(1);

		// Disabling SMTP skips notifications with an audit record and no SMTP calls.
		await setSetting('smtp.host', '');
		const callsBefore = transport.calls.length;
		const skippedSubmission = await mail.notifySubmissionCreated({
			id: 102,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000102',
			reason: 'Synthetic reason'
		});
		expect(skippedSubmission).toEqual({ queued: 0, skipped: 'smtp_unconfigured' });
		const skippedProtest = await mail.notifyProtestCreated({
			id: 204,
			banId: 15,
			banAdminId: involvedId,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000204',
			reason: 'Synthetic reason'
		});
		expect(skippedProtest).toEqual({ queued: 0, skipped: 'smtp_unconfigured' });
		expect(transport.calls).toHaveLength(callsBefore);
		expect(
			(await auditRows()).filter(
				(row) =>
					row.action === 'mail.notification.skipped' &&
					(row.metadata as Record<string, unknown> | null)?.reason === 'smtp_unconfigured'
			).length
		).toBeGreaterThanOrEqual(2);

		const serializedLogs = JSON.stringify(logger.events);
		const serializedAudit = JSON.stringify(await auditRows());
		for (const email of [
			subOnlyEmail,
			notifySubEmail,
			groupMemberEmail,
			plainEmail,
			inactiveEmail,
			protestFullEmail,
			protestNoNotifyEmail,
			protestNotifyOnlyEmail,
			involvedEmail
		]) {
			expect(serializedLogs).not.toContain(email);
			expect(serializedAudit).not.toContain(email);
		}
		expect(serializedLogs).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		expect(serializedAudit).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		mail.close();
	});

	it('handles SMTP 550 and network failures with safe messages, retries, and redacted logs', async () => {
		await configureSmtp();
		const resetEmail = uniqueEmail('fail-reset');
		const testRecipient = uniqueEmail('fail-test');
		const notifyEmail = uniqueEmail('fail-notify');
		const recoverEmail = uniqueEmail('recover-notify');
		const resetAdminId = await insertAdmin({
			username: 'synthetic_mail_fail_reset',
			email: resetEmail
		});
		const settingsAdminId = await insertAdmin({
			username: 'synthetic_mail_fail_settings',
			email: uniqueEmail('fail-settings'),
			capabilities: ['settings.manage']
		});
		await insertAdmin({
			username: 'synthetic_mail_fail_notify',
			email: notifyEmail,
			capabilities: ['notify.submissions']
		});
		const settingsActor = {
			adminId: settingsAdminId,
			adminName: 'synthetic_mail_fail_settings',
			capabilities: ['settings.manage']
		};

		const rejected = () =>
			failingError(
				{
					name: 'Error',
					code: 'EENVELOPE',
					responseCode: 550,
					command: 'RCPT',
					recipient: resetEmail,
					password: SYNTHETIC_SMTP_PASSWORD
				},
				`550 5.1.1 <${resetEmail}> rejected ${SYNTHETIC_ERROR_TOKEN} password=${SYNTHETIC_SMTP_PASSWORD}`
			);
		const networkDown = () =>
			failingError(
				{
					name: 'Error',
					code: 'EENETUNREACH',
					recipient: notifyEmail
				},
				`connect EENETUNREACH <${notifyEmail}> ${SYNTHETIC_ERROR_TOKEN}`
			);

		// 1. Lost-password request with SMTP 550 still responds generically.
		const resetLogger = new MemoryMailLogger();
		const resetTransport = new ScriptedTransport([rejected()]);
		const resetMail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: resetLogger,
			scheduler: new ManualMailScheduler(),
			transport: resetTransport,
			baseUrl: BASE_URL
		});
		const auth = makeAuth(resetMail);
		const response = await auth.requestPasswordReset({ email: resetEmail });
		expect(response.message).toBe(GENERIC_PASSWORD_RESET_MESSAGE);
		expect(resetTransport.calls).toHaveLength(1);
		expect(resetLogger.events).toContainEqual({
			event: 'mail.failed',
			kind: 'password_reset',
			attempt: 1,
			willRetry: false,
			errorName: 'Error',
			errorCode: 'EENVELOPE',
			responseCode: 550,
			command: 'RCPT'
		});
		const [resetToken] = await db
			.select()
			.from(passwordResetTokens)
			.where(eq(passwordResetTokens.adminId, resetAdminId))
			.limit(1);
		expect(resetToken).toBeTruthy();
		let auditSerialized = JSON.stringify(await auditRows());
		let logSerialized = JSON.stringify(resetLogger.events);
		expect(auditSerialized).toContain('auth.password_reset.mail_failed');
		for (const forbidden of [
			resetEmail,
			SYNTHETIC_SMTP_PASSWORD,
			SYNTHETIC_ERROR_TOKEN,
			resetToken.tokenHash,
			'550 5.1.1'
		]) {
			expect(logSerialized).not.toContain(forbidden);
			expect(auditSerialized).not.toContain(forbidden);
		}
		resetMail.close();

		// 2. Test email surfaces a safe failure, never credentials or recipients.
		const testLogger = new MemoryMailLogger();
		const testTransport = new ScriptedTransport([rejected()]);
		const testMail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: testLogger,
			scheduler: new ManualMailScheduler(),
			transport: testTransport,
			baseUrl: BASE_URL
		});
		const testError = await expectConfigError(
			testMail.sendTestEmail(settingsActor, { to: testRecipient }),
			'mail.send_failed',
			502
		);
		expect(testError.message).toBe('Test email could not be sent. Check SMTP settings.');
		const testErrorSerialized = JSON.stringify(testError);
		for (const forbidden of [testRecipient, SYNTHETIC_SMTP_PASSWORD, SYNTHETIC_ERROR_TOKEN, '550 5.1.1']) {
			expect(testErrorSerialized).not.toContain(forbidden);
		}
		expect(testLogger.events).toContainEqual({
			event: 'mail.failed',
			kind: 'test',
			attempt: 1,
			willRetry: false,
			errorName: 'Error',
			errorCode: 'EENVELOPE',
			responseCode: 550,
			command: 'RCPT'
		});
		const failedAudit = (await auditRows()).find((row) => row.action === 'mail.test_email.failed');
		expect(failedAudit).toBeTruthy();
		expect(JSON.stringify(failedAudit)).not.toContain(testRecipient);
		expect(JSON.stringify(failedAudit)).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		expect(JSON.stringify(failedAudit)).not.toContain(SYNTHETIC_ERROR_TOKEN);
		testMail.close();

		// 3. Notification retries on 550/network failure by fake clock then dead-letters.
		const retryLogger = new MemoryMailLogger();
		const retryScheduler = new ManualMailScheduler();
		const retryTransport = new ScriptedTransport([rejected(), networkDown(), networkDown()]);
		const retryMail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: retryLogger,
			scheduler: retryScheduler,
			transport: retryTransport,
			maxAttempts: 2,
			retryBaseMs: 60_000,
			baseUrl: BASE_URL
		});
		const queuedRetry = await retryMail.notifySubmissionCreated({
			id: 301,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000301',
			reason: 'Synthetic reason'
		});
		expect(queuedRetry.queued).toBe(1);
		expect(retryTransport.calls).toHaveLength(0);

		const firstAttempt = await retryMail.getQueue().processDue();
		expect(firstAttempt).toEqual({ processed: 1, sent: 0, retried: 1, dead: 0 });
		expect(firstAttempt.dead).toBe(0);
		expect(await retryMail.pendingMailCount()).toBe(1);
		const [retryRow] = await db.select().from(mailOutbox).limit(1);
		expect(retryRow.status).toBe('pending');
		expect(retryRow.attempts).toBe(1);
		expect(retryRow.lockedBy).toBeNull();
		expect(retryRow.nextAttemptAt.getTime()).toBe(clock.now().getTime() + 60_000);
		expect(retryRow.recipient).toBe(notifyEmail);
		expect(retryRow.body).toContain('Synthetic reason');
		expect(retryLogger.events.at(-1)).toMatchObject({
			event: 'mail.failed',
			kind: 'submission_notification',
			attempt: 1,
			willRetry: true,
			responseCode: 550
		});
		auditSerialized = JSON.stringify(await auditRows());
		expect(auditSerialized).toContain('mail.notification.retry');

		const notYet = await retryMail.getQueue().processDue();
		expect(notYet.processed).toBe(0);
		clock.advanceSeconds(60);
		const secondAttempt = await retryMail.getQueue().processDue();
		expect(secondAttempt.dead).toBeGreaterThanOrEqual(1);
		expect(await retryMail.pendingMailCount()).toBe(0);
		const [deadRow] = await db.select().from(mailOutbox).limit(1);
		expect(deadRow.status).toBe('dead');
		expect(deadRow.attempts).toBe(2);
		expect(deadRow.recipient).toBe('');
		expect(deadRow.subject).toBe('');
		expect(deadRow.body).toBe('');
		expect(deadRow.redactedAt).toBeTruthy();
		expect(deadRow.lastErrorCode).toBe('EENETUNREACH');
		expect(deadRow.lastResponseCode).toBeNull();
		expect(retryLogger.events.at(-1)).toMatchObject({
			event: 'mail.failed',
			kind: 'submission_notification',
			attempt: 2,
			willRetry: false,
			errorCode: 'EENETUNREACH'
		});
		auditSerialized = JSON.stringify(await auditRows());
		expect(auditSerialized).toContain('mail.notification.failed');
		const retryLogSerialized = JSON.stringify(retryLogger.events);
		for (const forbidden of [
			notifyEmail,
			recoverEmail,
			SYNTHETIC_SMTP_PASSWORD,
			SYNTHETIC_ERROR_TOKEN,
			'550 5.1.1',
			'Synthetic reason'
		]) {
			expect(retryLogSerialized).not.toContain(forbidden);
			expect(auditSerialized).not.toContain(forbidden);
		}
		retryMail.close();

		// Only the recovery recipient remains eligible.
		await db.update(admins).set({ isActive: false }).where(eq(admins.email, notifyEmail));
		await insertAdmin({
			username: 'synthetic_mail_recover_notify',
			email: recoverEmail,
			capabilities: ['notify.submissions']
		});

		// 4. A notification that fails once recovers on the next scheduled attempt.
		const recoverLogger = new MemoryMailLogger();
		const recoverScheduler = new ManualMailScheduler();
		const recoverTransport = new ScriptedTransport([rejected(), 'ok']);
		const recoverMail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: recoverLogger,
			scheduler: recoverScheduler,
			transport: recoverTransport,
			maxAttempts: 3,
			retryBaseMs: 60_000,
			baseUrl: BASE_URL
		});
		const queuedRecover = await recoverMail.notifySubmissionCreated({
			id: 302,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000302',
			reason: 'Synthetic reason'
		});
		expect(queuedRecover.queued).toBeGreaterThanOrEqual(1);
		await recoverMail.getQueue().processDue();
		expect(recoverLogger.events.at(-1)).toMatchObject({
			event: 'mail.failed',
			willRetry: true
		});
		clock.advanceSeconds(60);
		const recovered = await recoverMail.getQueue().processDue();
		expect(recovered).toEqual({ processed: 1, sent: 1, retried: 0, dead: 0 });
		expect(recoverLogger.events.at(-1)).toMatchObject({
			event: 'mail.sent',
			kind: 'submission_notification',
			attempt: 2
		});
		const [recoveredRow] = await db
			.select()
			.from(mailOutbox)
			.where(eq(mailOutbox.entityId, 302));
		expect(recoveredRow.status).toBe('delivered');
		expect(recoveredRow.attempts).toBe(2);
		expect(recoveredRow.deliveredAt).toBeTruthy();
		expect(recoveredRow.recipient).toBe('');
		expect(recoveredRow.body).toBe('');
		expect(recoveredRow.redactedAt).toBeTruthy();
		recoverMail.close();

		// 5. Real nodemailer transport against an unreachable port fails cleanly.
		await setSetting('smtp.host', '127.0.0.1');
		await setSetting('smtp.port', 1);
		const networkLogger = new MemoryMailLogger();
		const networkMail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: networkLogger,
			scheduler: new ManualMailScheduler(),
			baseUrl: BASE_URL
		});
		const networkRecipient = uniqueEmail('fail-network');
		const networkError = await expectConfigError(
			networkMail.sendTestEmail(settingsActor, { to: networkRecipient }),
			'mail.send_failed',
			502
		);
		expect(networkError.message).toBe('Test email could not be sent. Check SMTP settings.');
		expect(networkLogger.events.some((event) => event.event === 'mail.failed' && event.kind === 'test')).toBe(
			true
		);
		const networkLogSerialized = JSON.stringify(networkLogger.events);
		expect(networkLogSerialized).not.toContain(networkRecipient);
		expect(networkLogSerialized).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		expect(networkLogSerialized).not.toContain(SYNTHETIC_ERROR_TOKEN);
		const networkAudit = JSON.stringify(
			(await auditRows()).filter((row) => row.action === 'mail.test_email.failed')
		);
		expect(networkAudit).not.toContain(networkRecipient);
		expect(networkAudit).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		networkMail.close();
	});

	it('persists outbox jobs across service instances, recovers expired leases, and purges redacted terminal rows after retention', async () => {
		await configureSmtp();
		const notifyEmail = uniqueEmail('restart-notify');
		await insertAdmin({
			username: 'synthetic_mail_restart_notify',
			email: notifyEmail,
			capabilities: ['notify.submissions']
		});

		// Instance A queues two notifications, then is discarded without processing.
		const transportA = new ScriptedTransport([]);
		const mailA = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: new MemoryMailLogger(),
			scheduler: new ManualMailScheduler(),
			transport: transportA,
			baseUrl: BASE_URL
		});
		const firstQueued = await mailA.notifySubmissionCreated({
			id: 401,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000401',
			reason: 'Synthetic restart reason one'
		});
		const secondQueued = await mailA.notifySubmissionCreated({
			id: 402,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000402',
			reason: 'Synthetic restart reason two'
		});
		expect(firstQueued).toEqual({ queued: 1, skipped: null });
		expect(secondQueued).toEqual({ queued: 1, skipped: null });
		expect(await mailA.pendingMailCount()).toBe(2);
		expect(transportA.calls).toHaveLength(0);
		mailA.close();

		// Simulate a crashed worker holding one lease; the other row is free.
		await db
			.update(mailOutbox)
			.set({
				lockedBy: 'crashed-worker',
				lockedUntil: new Date(clock.now().getTime() + 30_000)
			})
			.where(eq(mailOutbox.entityId, 401));

		// Instance B against the same DB recovers both rows.
		const transportB = new ScriptedTransport([]);
		const mailB = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: new MemoryMailLogger(),
			scheduler: new ManualMailScheduler(),
			transport: transportB,
			baseUrl: BASE_URL
		});
		expect(await mailB.pendingMailCount()).toBe(2);

		const firstRun = await mailB.getQueue().processDue();
		expect(firstRun).toEqual({ processed: 1, sent: 1, retried: 0, dead: 0 });
		expect(await mailB.pendingMailCount()).toBe(1);
		expect(transportB.calls.map((call) => call.to)).toEqual([notifyEmail]);

		clock.advanceSeconds(31);
		const secondRun = await mailB.getQueue().processDue();
		expect(secondRun).toEqual({ processed: 1, sent: 1, retried: 0, dead: 0 });
		expect(await mailB.pendingMailCount()).toBe(0);
		expect(transportB.calls).toHaveLength(2);
		expect(transportB.calls.every((call) => call.to === notifyEmail)).toBe(true);

		const delivered = await db.select().from(mailOutbox).orderBy(mailOutbox.id);
		expect(delivered).toHaveLength(2);
		for (const row of delivered) {
			expect(row.status).toBe('delivered');
			expect(row.attempts).toBe(1);
			expect(row.recipient).toBe('');
			expect(row.subject).toBe('');
			expect(row.body).toBe('');
			expect(row.redactedAt).toBeTruthy();
			expect(row.lockedBy).toBeNull();
		}

		// Terminal rows are purged after the retention window; new pending work survives.
		clock.advanceDays(31);
		const newPending = await mailB.notifySubmissionCreated({
			id: 403,
			playerName: 'Synthetic Player',
			steamId: 'STEAM_0:0:900000403',
			reason: 'Synthetic retention reason'
		});
		expect(newPending).toEqual({ queued: 1, skipped: null });
		expect(await mailB.pendingMailCount()).toBe(1);
		const purged = await mailB.cleanupOutbox(30);
		expect(purged).toBe(2);
		const remaining = await db.select().from(mailOutbox);
		expect(remaining).toHaveLength(1);
		expect(remaining[0].status).toBe('pending');
		expect(remaining[0].entityId).toBe(403);
		mailB.close();
	});

	it('default polling worker sends nothing during an open transaction and delivers after commit', async () => {
		await configureSmtp();
		const notifyEmail = uniqueEmail('default-worker');
		await insertAdmin({
			username: 'synthetic_mail_default_worker',
			email: notifyEmail,
			capabilities: ['notify.submissions']
		});
		const workerConnection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
			timezone: 'Z'
		});
		await workerConnection.query("SET time_zone = '+00:00'");
		const workerDb = drizzle({ client: workerConnection });
		const transport = new ScriptedTransport([]);
		const mail = new MailService(db, {
			clock,
			env: { PUBLIC_BASE_URL: BASE_URL },
			logger: new MemoryMailLogger(),
			workerDb,
			transport,
			workerPollMs: 40,
			leaseMs: 5_000,
			baseUrl: BASE_URL
		});
		try {
			await db.transaction(async (tx) => {
				const queuedExplicit = await mail.notifySubmissionCreated(
					{
						id: 501,
						playerName: 'Synthetic Player',
						steamId: 'STEAM_0:0:900000501',
						reason: 'Synthetic default worker reason'
					},
					{ transaction: tx }
				);
				// Even without the explicit option, the active transaction is detected
				// and used so the row cannot be seen by another connection yet.
				const queuedImplicit = await mail.notifySubmissionCreated({
					id: 502,
					playerName: 'Synthetic Player',
					steamId: 'STEAM_0:0:900000502',
					reason: 'Synthetic implicit transaction reason'
				});
				expect(queuedExplicit).toEqual({ queued: 1, skipped: null });
				expect(queuedImplicit).toEqual({ queued: 1, skipped: null });
				const inside = await tx
					.select()
					.from(mailOutbox)
					.where(inArray(mailOutbox.entityId, [501, 502]));
				expect(inside).toHaveLength(2);

				const pollsBefore = mail.getQueue().getStats().polls;
				await waitUntil(
					() => mail.getQueue().getStats().polls >= pollsBefore + 3,
					3_000,
					'default worker polls while transaction is open'
				);
				expect(transport.calls).toHaveLength(0);
				const outside = await workerDb
					.select()
					.from(mailOutbox)
					.where(inArray(mailOutbox.entityId, [501, 502]));
				expect(outside).toHaveLength(0);
			});

			await waitUntil(
				() => transport.calls.length === 2,
				3_000,
				'default worker delivery after commit'
			);
			expect(transport.calls.every((call) => call.to === notifyEmail)).toBe(true);
			await waitUntil(
				async () => (await mail.pendingMailCount()) === 0,
				3_000,
				'outbox delivered status after commit'
			);
			const rows = await workerDb
				.select()
				.from(mailOutbox)
				.where(inArray(mailOutbox.entityId, [501, 502]));
			expect(rows).toHaveLength(2);
			for (const row of rows) {
				expect(row.status).toBe('delivered');
				expect(row.recipient).toBe('');
				expect(row.body).toBe('');
				expect(row.redactedAt).toBeTruthy();
			}
		} finally {
			mail.close();
			await workerConnection.end();
		}
	});
});
