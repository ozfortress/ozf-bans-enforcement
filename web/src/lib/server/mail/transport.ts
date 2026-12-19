/**
 * Nodemailer-backed SMTP transport. The transport is created per send from the
 * freshly resolved settings so admin setting changes apply immediately.
 */

import { createTransport } from 'nodemailer';
import { formatFromAddress, type SmtpConfig } from './config';
import type { MailDeliveryResult, MailMessage, MailTransport } from './types';

const CONNECTION_TIMEOUT_MS = 5_000;
const GREETING_TIMEOUT_MS = 5_000;
const SOCKET_TIMEOUT_MS = 10_000;

export class SmtpMailTransport implements MailTransport {
	private readonly config: SmtpConfig;

	constructor(config: SmtpConfig) {
		this.config = config;
	}

	async send(message: MailMessage): Promise<MailDeliveryResult> {
		const config = this.config;
		const transporter = createTransport({
			host: config.host,
			port: config.port,
			secure: config.port === 465,
			// STARTTLS is used when the server advertises it; Mailpit/dev needs
			// plain SMTP, so TLS is never required.
			requireTLS: false,
			auth: config.user ? { user: config.user, pass: config.pass } : undefined,
			tls: { rejectUnauthorized: config.verifyPeer },
			connectionTimeout: CONNECTION_TIMEOUT_MS,
			greetingTimeout: GREETING_TIMEOUT_MS,
			socketTimeout: SOCKET_TIMEOUT_MS
		});
		try {
			const info = await transporter.sendMail({
				from: formatFromAddress(config),
				to: message.to,
				subject: message.subject,
				text: message.text,
				...(message.html ? { html: message.html } : {}),
				...(message.headers ? { headers: message.headers } : {})
			});
			const accepted = Array.isArray(info.accepted) ? info.accepted.length : 0;
			if (accepted === 0) {
				// Do not surface the rejected recipient or SMTP response text.
				throw Object.assign(new Error('recipient rejected'), {
					name: 'MailRejectedError',
					code: 'EMAIL_REJECTED',
					command: 'RCPT'
				});
			}
			return {
				acceptedCount: accepted,
				...(typeof info.messageId === 'string' ? { messageId: info.messageId } : {})
			};
		} finally {
			transporter.close();
		}
	}
}
