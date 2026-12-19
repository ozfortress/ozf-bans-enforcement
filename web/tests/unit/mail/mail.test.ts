import { describe, expect, it } from 'vitest';
import { formatFromAddress } from '../../../src/lib/server/mail/config';
import { MemoryMailLogger, sanitizeMailError } from '../../../src/lib/server/mail/logging';
import { MailQueue } from '../../../src/lib/server/mail/queue';
import {
	buildPasswordResetMessage,
	buildProtestNotificationMessage,
	buildSubmissionNotificationMessage,
	buildTestMessage,
	isValidEmail
} from '../../../src/lib/server/mail/templates';
import { FakeClock } from '../../helpers/clock';
import { ManualMailScheduler } from '../../helpers/mail';

const SYNTHETIC_SECRET = 'synthetic-smtp-password-not-real';
const SYNTHETIC_TOKEN = 'synthetic-reset-token-not-real';

function failingError(fields: Record<string, unknown>, message: string): Error {
	return Object.assign(new Error(message), fields);
}

describe('mail templates and sanitization', () => {
	it('builds a password reset message with the one-time link and expiry only', () => {
		const expiresAt = new Date('2026-12-19T01:00:00.000Z');
		const message = buildPasswordResetMessage(
			{
				to: 'admin-reset@example.test',
				username: 'synthetic_admin',
				token: SYNTHETIC_TOKEN,
				resetUrl: `https://bans.example.test/lost-password?token=${SYNTHETIC_TOKEN}`,
				expiresAt
			},
			{ siteTitle: 'Synthetic Bans' }
		);
		expect(message.to).toBe('admin-reset@example.test');
		expect(message.subject).toBe('Synthetic Bans password reset');
		expect(message.text).toContain(`token=${SYNTHETIC_TOKEN}`);
		expect(message.text).toContain('2026-12-19T01:00:00.000Z');
		expect(message.text).toContain('used once');
	});

	it('keeps staff notifications free of private fields and escapes header text', () => {
		const submission = buildSubmissionNotificationMessage(
			'staff-sub@example.test',
			{
				id: 77,
				playerName: 'Synthetic Player',
				steamId: 'STEAM_0:0:900000077',
				reason: 'Synthetic reason',
				source: 'Synthetic server'
			},
			{ siteTitle: 'Synthetic Bans', baseUrl: 'https://bans.example.test/' }
		);
		expect(submission.to).toBe('staff-sub@example.test');
		expect(submission.subject).toContain('#77');
		expect(submission.text).toContain('STEAM_0:0:900000077');
		expect(submission.text).toContain('https://bans.example.test/admin/submissions');

		const protest = buildProtestNotificationMessage(
			'staff-protest@example.test',
			{
				id: 88,
				banId: 12,
				playerName: 'Synthetic Player',
				steamId: 'STEAM_0:0:900000088',
				reason: 'Synthetic appeal'
			},
			{ siteTitle: 'Synthetic Bans', baseUrl: 'https://bans.example.test' }
		);
		expect(protest.text).toContain('Ban: #12');
		expect(protest.text).toContain('https://bans.example.test/admin/protests');

		const testMessage = buildTestMessage('staff@example.test');
		expect(testMessage.subject).toContain('SMTP test');

		expect(formatFromAddress({ fromEmail: 'no-reply@example.test', fromName: 'Bans\r\nBcc: evil' })).toBe(
			'Bans Bcc: evil <no-reply@example.test>'
		);
	});

	it('validates recipients and rejects header injection attempts', () => {
		expect(isValidEmail('valid@example.test')).toBe(true);
		expect(isValidEmail('bad\r\nbcc@example.test')).toBe(false);
		expect(isValidEmail('not-an-email')).toBe(false);
		expect(isValidEmail('')).toBe(false);
	});

	it('sanitizes errors without leaking SMTP message text, recipients, or secrets', () => {
		const raw = failingError(
			{
				name: 'Error',
				code: 'EENVELOPE',
				responseCode: 550,
				command: 'RCPT',
				recipient: 'victim@example.test',
				password: SYNTHETIC_SECRET
			},
			`550 5.1.1 <victim@example.test> rejected password=${SYNTHETIC_SECRET}`
		);
		const info = sanitizeMailError(raw);
		expect(info).toEqual({
			errorName: 'Error',
			errorCode: 'EENVELOPE',
			responseCode: 550,
			command: 'RCPT'
		});
		const serialized = JSON.stringify(info);
		expect(serialized).not.toContain('victim@example.test');
		expect(serialized).not.toContain(SYNTHETIC_SECRET);
	});

	it('drops unsafe error fields and handles non-object throws', () => {
		const raw = failingError(
			{ name: 'Evil Name <>', code: 'bad code with spaces', command: 'RCPT to victim' },
			'raw message victim@example.test'
		);
		expect(sanitizeMailError(raw)).toEqual({
			errorName: 'Error',
			errorCode: null,
			responseCode: null,
			command: null
		});
		expect(sanitizeMailError('raw string secret')).toEqual({
			errorName: 'Error',
			errorCode: null,
			responseCode: null,
			command: null
		});
	});
});

describe('MailQueue job safety and retries', () => {
	const message = {
		to: 'staff@example.test',
		subject: 'Synthetic notification',
		text: `Synthetic body token ${SYNTHETIC_TOKEN}`
	};

	function makeQueue(options: {
		clock: FakeClock;
		logger: MemoryMailLogger;
		scheduler: ManualMailScheduler;
		deliver: (job: unknown) => Promise<{ acceptedCount: number }>;
		maxAttempts?: number;
		retryBaseMs?: number;
		failures?: Array<{ willRetry: boolean; attempts: number }>;
	}) {
		return new MailQueue({
			clock: options.clock,
			logger: options.logger,
			scheduler: options.scheduler,
			deliver: options.deliver as never,
			maxAttempts: options.maxAttempts ?? 3,
			retryBaseMs: options.retryBaseMs ?? 60_000,
			onFailure: (job, error, willRetry) => {
				options.failures?.push({ willRetry, attempts: job.attempts });
			}
		});
	}

	it('does not deliver synchronously on enqueue and processes on demand', async () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const logger = new MemoryMailLogger();
		const scheduler = new ManualMailScheduler();
		let calls = 0;
		const queue = makeQueue({
			clock,
			logger,
			scheduler,
			deliver: async () => {
				calls += 1;
				return { acceptedCount: 1 };
			}
		});
		const job = queue.enqueue('submission_notification', message);
		expect(job.attempts).toBe(0);
		expect(calls).toBe(0);
		expect(queue.pendingCount()).toBe(1);
		expect(scheduler.tasks).toHaveLength(1);
		expect(scheduler.tasks[0].delayMs).toBe(0);

		const summary = await queue.processDue();
		expect(summary).toEqual({ processed: 1, sent: 1, retried: 0, dead: 0 });
		expect(calls).toBe(1);
		expect(queue.pendingCount()).toBe(0);
		expect(logger.events).toEqual([
			{ event: 'mail.sent', kind: 'submission_notification', attempt: 1, maxAttempts: 3 }
		]);
		expect(JSON.stringify(logger.events)).not.toContain('staff@example.test');
		expect(JSON.stringify(logger.events)).not.toContain(SYNTHETIC_TOKEN);
		queue.close();
	});

	it('retries with fake-clock exponential backoff and dead-letters after max attempts', async () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const logger = new MemoryMailLogger();
		const scheduler = new ManualMailScheduler();
		const failures: Array<{ willRetry: boolean; attempts: number }> = [];
		let calls = 0;
		const queue = makeQueue({
			clock,
			logger,
			scheduler,
			maxAttempts: 3,
			retryBaseMs: 60_000,
			failures,
			deliver: async () => {
				calls += 1;
				throw failingError(
					{ name: 'Error', code: 'EENVELOPE', responseCode: 550, command: 'RCPT' },
					`550 rejected ${message.to} body ${message.text}`
				);
			}
		});
		queue.enqueue('protest_notification', message);

		const first = await queue.processDue();
		expect(first).toEqual({ processed: 1, sent: 0, retried: 1, dead: 0 });
		expect(queue.pendingCount()).toBe(1);
		expect(failures).toEqual([{ willRetry: true, attempts: 1 }]);
		expect(logger.events[0]).toMatchObject({
			event: 'mail.failed',
			kind: 'protest_notification',
			attempt: 1,
			willRetry: true,
			errorCode: 'EENVELOPE',
			responseCode: 550,
			command: 'RCPT'
		});
		// Not due yet at the same instant.
		expect((await queue.processDue()).processed).toBe(0);
		expect(calls).toBe(1);

		clock.advanceSeconds(60);
		const second = await queue.processDue();
		expect(second).toEqual({ processed: 1, sent: 0, retried: 1, dead: 0 });
		expect(failures).toEqual([
			{ willRetry: true, attempts: 1 },
			{ willRetry: true, attempts: 2 }
		]);
		// Backoff doubled to 120s.
		expect(scheduler.tasks.some((task) => task.delayMs === 120_000)).toBe(true);

		clock.advanceSeconds(119);
		expect((await queue.processDue()).processed).toBe(0);
		clock.advanceSeconds(1);
		const third = await queue.processDue();
		expect(third).toEqual({ processed: 1, sent: 0, retried: 0, dead: 1 });
		expect(queue.pendingCount()).toBe(0);
		expect(failures.at(-1)).toEqual({ willRetry: false, attempts: 3 });
		expect(logger.events.at(-1)).toMatchObject({
			event: 'mail.failed',
			attempt: 3,
			willRetry: false,
			responseCode: 550
		});
		const serializedLogs = JSON.stringify(logger.events);
		expect(serializedLogs).not.toContain('staff@example.test');
		expect(serializedLogs).not.toContain(SYNTHETIC_TOKEN);
		expect(serializedLogs).not.toContain('550 rejected');
		queue.close();
	});

	it('recovers on a later retry attempt', async () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const logger = new MemoryMailLogger();
		const scheduler = new ManualMailScheduler();
		let calls = 0;
		const queue = makeQueue({
			clock,
			logger,
			scheduler,
			maxAttempts: 3,
			retryBaseMs: 60_000,
			deliver: async () => {
				calls += 1;
				if (calls === 1) {
					throw failingError({ name: 'Error', code: 'EENETUNREACH' }, 'network down');
				}
				return { acceptedCount: 1 };
			}
		});
		queue.enqueue('submission_notification', message);
		await queue.processDue();
		expect(queue.pendingCount()).toBe(1);
		clock.advanceSeconds(60);
		const summary = await queue.processDue();
		expect(summary).toEqual({ processed: 1, sent: 1, retried: 0, dead: 0 });
		expect(calls).toBe(2);
		expect(logger.events.at(-1)).toEqual({
			event: 'mail.sent',
			kind: 'submission_notification',
			attempt: 2,
			maxAttempts: 3
		});
		queue.close();
	});
});
