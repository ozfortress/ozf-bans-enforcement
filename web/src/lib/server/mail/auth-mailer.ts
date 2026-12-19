/**
 * Bridges T6's AuthMailer hook to the SMTP mail service. `AuthService`
 * already catches mail errors and keeps the lost-password response generic;
 * this adapter simply sends the reset message or raises a typed, secret-free
 * error for that hook to swallow and audit.
 */

import type {
	AuthMailer,
	PasswordResetMailInput
} from '../auth/auth-service';
import { ConfigError } from '../errors';
import type { MailService } from './mail-service';

export class SmtpAuthMailer implements AuthMailer {
	private readonly mail: MailService;

	constructor(mail: MailService) {
		this.mail = mail;
	}

	async sendPasswordReset(input: PasswordResetMailInput): Promise<void> {
		if (!input || typeof input.to !== 'string' || typeof input.resetUrl !== 'string') {
			throw new ConfigError('mail.invalid_message', 'Password reset message is incomplete.', {
				status: 400
			});
		}
		await this.mail.sendPasswordReset(input);
	}
}

export function createAuthMailer(mail: MailService): AuthMailer {
	return new SmtpAuthMailer(mail);
}
