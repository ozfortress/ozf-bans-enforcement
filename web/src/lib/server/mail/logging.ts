/**
 * Sanitized mail logging.
 *
 * Error objects from SMTP libraries can contain the recipient address, the
 * SMTP response body, or (if a caller misbuilt a message) credentials. Only an
 * allowlisted, structured subset is ever logged: event name, mail kind,
 * attempt counters, and SMTP status/command/code tokens.
 */

import type { MailKind, MailUnavailableReason } from './types';

export interface MailLogEvent {
	event:
		| 'mail.sent'
		| 'mail.failed'
		| 'mail.skipped';
	kind: MailKind;
	attempt?: number;
	maxAttempts?: number;
	willRetry?: boolean;
	reason?: MailUnavailableReason | 'no_recipients' | 'disabled' | 'unconfigured';
	errorName?: string;
	errorCode?: string | null;
	responseCode?: number | null;
	command?: string | null;
}

export interface MailLogger {
	log(event: MailLogEvent): void;
}

const SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_COMMAND = /^[A-Z]{3,12}$/;

export interface SanitizedMailError {
	errorName: string;
	errorCode: string | null;
	responseCode: number | null;
	command: string | null;
}

function readString(record: Record<string, unknown>, key: string): string | null {
	const value = record[key];
	return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : null;
}

/**
 * Extract only safe structured fields from an unknown thrown value. The raw
 * `message`, `stack`, recipient fields, and SMTP server text are discarded.
 */
export function sanitizeMailError(error: unknown): SanitizedMailError {
	const record =
		error !== null && typeof error === 'object'
			? (error as Record<string, unknown>)
			: {};
	const rawName = record.name;
	const errorName = typeof rawName === 'string' && SAFE_TOKEN.test(rawName) ? rawName : 'Error';
	const responseCode =
		typeof record.responseCode === 'number' && Number.isInteger(record.responseCode)
			? record.responseCode
			: null;
	const rawCommand = record.command;
	const command =
		typeof rawCommand === 'string' && SAFE_COMMAND.test(rawCommand) ? rawCommand : null;
	return {
		errorName,
		errorCode: readString(record, 'code'),
		responseCode,
		command
	};
}

/** Default logger writes one structured JSON line per event; tests capture it. */
export const consoleMailLogger: MailLogger = {
	log(event) {
		// `console.warn` keeps failures visible without ever printing mail bodies.
		console.warn(JSON.stringify(event));
	}
};

/** Helper for tests and callers that want to collect redacted events. */
export class MemoryMailLogger implements MailLogger {
	readonly events: MailLogEvent[] = [];

	log(event: MailLogEvent): void {
		this.events.push({ ...event });
	}
}
