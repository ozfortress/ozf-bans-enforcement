/**
 * SMTP configuration resolved through the settings service so environment
 * variables override database settings and the UI's SMTP fields take effect.
 * Mailpit-compatible dev config: host 127.0.0.1, port 18025 (test compose),
 * empty username/password, plain SMTP without STARTTLS.
 */

import type { Clock } from '../audit';
import type { AppDatabase } from '../database';
import { SettingsService, type SettingsEnv } from '../settings/service';

export const DEFAULT_SMTP_PORT = 587;
export const FALLBACK_FROM_EMAIL = 'no-reply@ozf-bans.local';
export const FALLBACK_FROM_NAME = 'ozfortress bans';

export interface SmtpConfig {
	host: string;
	port: number;
	user: string;
	pass: string;
	verifyPeer: boolean;
	fromEmail: string;
	fromName: string;
	/** True when mail-dependent actions are available (a host is configured). */
	configured: boolean;
}

export interface SmtpConfigOptions {
	clock?: Clock;
	env?: SettingsEnv;
}

function sanitizeHeaderText(value: string): string {
	return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
}

export async function loadSmtpConfig(
	db: AppDatabase,
	options: SmtpConfigOptions = {}
): Promise<SmtpConfig> {
	const service = new SettingsService(db, { clock: options.clock, env: options.env });
	const all = await service.getAll();
	const pass = await service.getSecret('smtp.pass');
	const host = String(all['smtp.host'] ?? '').trim();
	const port = Number(all['smtp.port'] ?? DEFAULT_SMTP_PORT);
	const fromEmail = String(all['config.mail.from_email'] ?? '').trim();
	const fromName = sanitizeHeaderText(String(all['config.mail.from_name'] ?? ''));
	return {
		host,
		port: Number.isInteger(port) && port > 0 && port <= 65_535 ? port : DEFAULT_SMTP_PORT,
		user: String(all['smtp.user'] ?? '').trim(),
		pass: typeof pass === 'string' ? pass : '',
		verifyPeer: Boolean(all['smtp.verify_peer']),
		fromEmail,
		fromName,
		configured: host !== ''
	};
}

/**
 * Format the envelope From header. A blank configured address falls back to a
 * local placeholder so Mailpit/dev delivery works; the display name is
 * stripped of CR/LF to prevent header injection.
 */
export function formatFromAddress(config: Pick<SmtpConfig, 'fromEmail' | 'fromName'>): string {
	const email = config.fromEmail || FALLBACK_FROM_EMAIL;
	const name = sanitizeHeaderText(config.fromName || FALLBACK_FROM_NAME);
	return `${name} <${email}>`;
}
