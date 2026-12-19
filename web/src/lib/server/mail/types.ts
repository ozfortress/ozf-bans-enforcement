/**
 * Shared mail contracts for the SMTP mailer.
 *
 * Messages are plain data with a single recipient so one admin's address is
 * never disclosed to another. Secrets, tokens, and recipients must not be
 * logged; see `logging.ts`.
 */

export type MailKind =
	| 'password_reset'
	| 'test'
	| 'submission_notification'
	| 'protest_notification';

export interface MailMessage {
	to: string;
	subject: string;
	text: string;
	html?: string;
	headers?: Record<string, string>;
}

export interface MailDeliveryResult {
	acceptedCount: number;
	messageId?: string;
}

export interface MailTransport {
	send(message: MailMessage): Promise<MailDeliveryResult>;
}

export type MailUnavailableReason = 'smtp_unconfigured';

export interface MailStatus {
	configured: boolean;
	reason: MailUnavailableReason | null;
}

export interface NotificationResult {
	queued: number;
	skipped: 'smtp_unconfigured' | 'no_recipients' | 'lookup_failed' | null;
}
