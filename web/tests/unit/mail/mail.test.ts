import { describe, expect, it } from 'vitest';
import { formatFromAddress } from '../../../src/lib/server/mail/config';
import { sanitizeMailError } from '../../../src/lib/server/mail/logging';
import { computeBackoffMs } from '../../../src/lib/server/mail/queue';
import {
	buildPasswordResetMessage,
	buildProtestNotificationMessage,
	buildSubmissionNotificationMessage,
	buildTestMessage,
	isValidEmail
} from '../../../src/lib/server/mail/templates';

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

describe('mail outbox backoff schedule', () => {
	it('doubles from the base delay and caps at the maximum', () => {
		expect(computeBackoffMs(60_000, 15 * 60_000, 1)).toBe(60_000);
		expect(computeBackoffMs(60_000, 15 * 60_000, 2)).toBe(120_000);
		expect(computeBackoffMs(60_000, 15 * 60_000, 3)).toBe(240_000);
		expect(computeBackoffMs(60_000, 15 * 60_000, 10)).toBe(15 * 60_000);
		expect(computeBackoffMs(1_000, 5_000, 0)).toBe(1_000);
	});
});
