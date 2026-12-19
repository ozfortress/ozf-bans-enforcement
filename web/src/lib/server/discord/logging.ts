/**
 * Sanitized Discord delivery logging.
 *
 * Only allowlisted structured fields reach the logger: event name, ids,
 * attempt counters, HTTP status, and bounded machine error codes. Webhook URLs,
 * ciphertext, tokens, payload bodies, and raw error messages are never logged.
 */

export interface DiscordLogEvent {
	event:
		| 'discord.delivered'
		| 'discord.retry'
		| 'discord.dead_letter'
		| 'discord.test_sent'
		| 'discord.test_failed'
		| 'discord.replayed'
		| 'discord.skipped';
	deliveryId?: number;
	webhookId?: number | null;
	eventType?: string;
	attempt?: number;
	maxAttempts?: number;
	statusCode?: number | null;
	errorCode?: string | null;
	willRetry?: boolean;
	reason?: string;
}

export interface DiscordLogger {
	log(event: DiscordLogEvent): void;
}

const SAFE_CODE = /^[a-z0-9_.-]{1,64}$/;

/** Keep only a safe machine error code token; discard raw messages/URLs. */
export function sanitizeDiscordErrorCode(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (trimmed === '' || trimmed.length > 64) return null;
	// Any value that looks like it contains a URL, path, or token is discarded.
	if (/[/\\:?#&=@\s]/.test(trimmed)) return null;
	const normalized = trimmed.toLowerCase();
	return SAFE_CODE.test(normalized) ? normalized : null;
}

/** Default logger emits one JSON line per event; it never receives payload data. */
export const consoleDiscordLogger: DiscordLogger = {
	log(event) {
		console.warn(JSON.stringify(event));
	}
};

/** Collect redacted events in tests. */
export class MemoryDiscordLogger implements DiscordLogger {
	readonly events: DiscordLogEvent[] = [];

	log(event: DiscordLogEvent): void {
		this.events.push({ ...event });
	}
}
