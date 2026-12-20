/**
 * Plain-text mail templates. Bodies keep only the context the recipient needs:
 * reset links contain the single-use token, staff notifications carry target
 * context and a queue link, and never include IPs, hashes, submitter emails,
 * or other private fields.
 */

import type { PasswordResetMailInput } from '../auth/auth-service';
import type { MailMessage } from './types';

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_EMAIL_LENGTH = 255;

export function isValidEmail(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value.length <= MAX_EMAIL_LENGTH &&
		EMAIL_PATTERN.test(value) &&
		!/[\r\n]/.test(value)
	);
}

function boundedText(value: unknown, max = 500): string {
	if (typeof value !== 'string') return '';
	return value.replace(/\u0000/g, '').trim().slice(0, max);
}

function appTitle(value: string | undefined): string {
	const title = boundedText(value, 128);
	return title || 'ozfortress bans';
}

export function buildPasswordResetMessage(
	input: PasswordResetMailInput,
	options: { siteTitle?: string } = {}
): MailMessage {
	const title = appTitle(options.siteTitle);
	const expires = input.expiresAt.toISOString();
	return {
		to: input.to,
		subject: `${title} password reset`,
		text: [
			`Hello ${boundedText(input.username, 128) || 'admin'},`,
			'',
			'A password reset was requested for your account. Open the link below to choose a new password:',
			input.resetUrl,
			'',
			`This link expires at ${expires} and can be used once.`,
			'If you did not request this reset, you can ignore this email; your password will not change.'
		].join('\n')
	};
}

export function buildTestMessage(
	to: string,
	options: { siteTitle?: string } = {}
): MailMessage {
	const title = appTitle(options.siteTitle);
	return {
		to,
		subject: `${title} SMTP test`,
		text: [
			`This is a test email from ${title}.`,
			'',
			'If you received this message, outgoing SMTP delivery is configured correctly.'
		].join('\n')
	};
}

export interface SubmissionNotificationInput {
	id: number;
	playerName: string;
	steamId?: string | null;
	steamIdLegacy?: string | null;
	reason: string;
	source?: string | null;
}

export function buildSubmissionNotificationMessage(
	to: string,
	input: SubmissionNotificationInput,
	options: { siteTitle?: string; baseUrl: string }
): MailMessage {
	const title = appTitle(options.siteTitle);
	const baseUrl = options.baseUrl.replace(/\/+$/, '');
	const steam = boundedText(input.steamId || input.steamIdLegacy, 64) || 'unknown';
	const source = boundedText(input.source, 128);
	const lines = [
		`A new ban submission (#${input.id}) is awaiting review.`,
		'',
		`Player: ${boundedText(input.playerName, 128) || 'unknown'}`,
		`SteamID: ${steam}`,
		`Reason: ${boundedText(input.reason, 500)}`
	];
	if (source) lines.push(`Source: ${source}`);
	lines.push('', `Review queue: ${baseUrl}/admin/submissions`);
	return {
		to,
		subject: `${title} submission #${input.id} awaiting review`,
		text: lines.join('\n')
	};
}

export interface ProtestNotificationInput {
	id: number;
	banAdminId?: number | null;
	banId?: number | null;
	playerName?: string | null;
	steamId?: string | null;
	reason: string;
}

export function buildProtestNotificationMessage(
	to: string,
	input: ProtestNotificationInput,
	options: { siteTitle?: string; baseUrl: string }
): MailMessage {
	const title = appTitle(options.siteTitle);
	const baseUrl = options.baseUrl.replace(/\/+$/, '');
	const lines = [
		`A new ban protest/appeal (#${input.id}) is awaiting review.`,
		'',
		...(input.banId !== null && input.banId !== undefined
			? [`Ban: #${input.banId}`]
			: []),
		`Player: ${boundedText(input.playerName, 128) || 'unknown'}`,
		`SteamID: ${boundedText(input.steamId, 64) || 'unknown'}`,
		`Message: ${boundedText(input.reason, 500)}`,
		'',
		`Review queue: ${baseUrl}/admin/protests`
	];
	return {
		to,
		subject: `${title} protest #${input.id} awaiting review`,
		text: lines.join('\n')
	};
}
