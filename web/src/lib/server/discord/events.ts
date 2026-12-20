/**
 * Discord event catalog and allowlisted embed payload builder.
 *
 * Payloads are built from an explicit set of safe moderation fields only:
 * event, player, reason, duration/expiry, acting admin display name, and a
 * deep link. IP addresses, emails, password hashes, private notes, and webhook
 * URLs are never part of the event input or embedded into the payload.
 */

import { ConfigError } from '../errors';

export const DISCORD_EVENT_TYPES = [
	'ban.created',
	'ban.updated',
	'ban.unbanned',
	'ban.deleted',
	'ban.expired',
	'comm.created',
	'comm.updated',
	'comm.unbanned',
	'comm.deleted',
	'comm.expired',
	'submission.created',
	'protest.created'
] as const;

export type DiscordEventType = (typeof DISCORD_EVENT_TYPES)[number];

const EVENT_TYPE_SET = new Set<string>(DISCORD_EVENT_TYPES);

export function isDiscordEventType(value: unknown): value is DiscordEventType {
	return typeof value === 'string' && EVENT_TYPE_SET.has(value);
}

/** Validate, dedupe, and order a webhook's subscribed events. */
export function normalizeSubscribedEvents(input: unknown): DiscordEventType[] {
	if (!Array.isArray(input)) {
		throw new ConfigError('discord.events_invalid', 'Subscribed events must be an array', {
			status: 400
		});
	}
	const seen = new Set<DiscordEventType>();
	const events: DiscordEventType[] = [];
	for (const value of input) {
		if (!isDiscordEventType(value)) {
			throw new ConfigError('discord.event_unknown', 'Unknown Discord event type', {
				status: 400
			});
		}
		if (seen.has(value)) continue;
		seen.add(value);
		events.push(value);
	}
	if (events.length === 0) {
		throw new ConfigError('discord.events_empty', 'At least one event must be subscribed', {
			status: 400
		});
	}
	return events;
}

export interface DiscordEmbedField {
	name: string;
	value: string;
	inline?: boolean;
}

export interface DiscordEmbed {
	title: string;
	color: number;
	fields: DiscordEmbedField[];
	footer?: { text: string };
	timestamp?: string;
}

export interface DiscordWebhookPayload {
	embeds: DiscordEmbed[];
	allowed_mentions: { parse: string[] };
}

/**
 * Callers pass structured safe fields. Any extra property (IP, email, hash,
 * notes, URL) is ignored by construction.
 */
export interface DiscordEventInput {
	eventType: DiscordEventType;
	entityType?: string | null;
	entityId?: number | null;
	playerName: string;
	reason?: string | null;
	durationSeconds?: number | null;
	isPermanent?: boolean;
	endsAt?: Date | string | null;
	adminDisplay?: string | null;
	deepLink?: string | null;
	occurredAt?: Date | string | null;
	/** Optional public origin used to derive a deep link when none is given. */
	publicBaseUrl?: string | null;
}

const MAX_FIELD_VALUE = 1024;
const MAX_TITLE = 256;

function sanitizeText(value: unknown, maxLength: number): string {
	if (typeof value !== 'string') return '';
	// Strip ASCII control characters (including CR/LF) and collapse whitespace.
	const cleaned = value
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

/** Allowlisted display token: Unicode letters/numbers/marks/emoji plus safe name punctuation. */
const SAFE_DISPLAY_TOKEN = /^[\p{L}\p{N}\p{M}\p{So}_][\p{L}\p{N}\p{M}\p{So}._'-]*$/u;
const DOTTED_NUMERIC = /^(?:\d{1,3}\.){1,3}\d{1,3}$/;
const EMBEDDED_DOTTED_NUMERIC = /\d{1,3}(?:\.\d{1,3}){2,3}/;
const LONG_HEX = /^[0-9a-fA-F]{32,}$/;
const EMBEDDED_LONG_HEX = /[0-9a-fA-F]{32,}/;

function isSafeDisplayToken(token: string): boolean {
	if (!SAFE_DISPLAY_TOKEN.test(token)) return false;
	const core = token.replace(/^['._-]+|['._-]+$/g, '');
	if (core === '') return false;
	if (DOTTED_NUMERIC.test(core)) return false;
	if (EMBEDDED_DOTTED_NUMERIC.test(token)) return false;
	if (LONG_HEX.test(core)) return false;
	if (EMBEDDED_LONG_HEX.test(token)) return false;
	return true;
}

/**
 * Sanitize player/acting-admin/webhook display values using an allowlist
 * tokenizer instead of narrow deny regexes. Each whitespace-separated token
 * must consist only of safe name characters and must not be an IP-like or
 * long-hex token; otherwise the whole token is replaced with `[redacted]`.
 * This covers IPv4/IPv6 (compressed, bracketed, mixed, `::` forms), quoted
 * and display-name email forms, URLs (`http(s)://`, protocol-relative `//`,
 * `mailto:`, webhook paths), bcrypt hashes, and arbitrary paths/queries,
 * because `@ : / \\ [ ] " $ = ? % + < >` and other separators are never
 * allowlisted. Control characters are stripped before tokenization.
 */
export function sanitizeDiscordDisplayName(value: unknown, maxLength = 128): string {
	if (typeof value !== 'string') return '';
	const normalized = value
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (normalized === '') return '';
	const cleaned = normalized
		.split(' ')
		.map((token) => (isSafeDisplayToken(token) ? token : '[redacted]'))
		.join(' ');
	return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

function isoString(value: Date | string | null | undefined): string | null {
	if (value === null || value === undefined) return null;
	const date = value instanceof Date ? value : new Date(value);
	if (!Number.isFinite(date.getTime())) return null;
	return date.toISOString();
}

/** Human-readable duration from whole seconds. */
export function formatDiscordDuration(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return 'Not specified';
	const whole = Math.floor(seconds);
	const days = Math.floor(whole / 86_400);
	const hours = Math.floor((whole % 86_400) / 3_600);
	const minutes = Math.floor((whole % 3_600) / 60);
	const parts: string[] = [];
	if (days > 0) parts.push(`${days} day${days === 1 ? '' : 's'}`);
	if (hours > 0) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
	if (parts.length < 2 && minutes > 0) parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
	if (parts.length === 0) return `${whole} second${whole === 1 ? '' : 's'}`;
	return parts.join(' ');
}

const DEEP_LINK_PREFIX: Record<string, string> = {
	ban: '/bans',
	comm: '/comms',
	submission: '/admin/submissions',
	protest: '/admin/protests'
};

/** Derive a stable deep link path from the entity and optional base URL. */
export function deriveDiscordDeepLink(
	entityType: string | null | undefined,
	entityId: number | null | undefined,
	publicBaseUrl?: string | null
): string | null {
	if (!entityType || !entityId) return null;
	const prefix = DEEP_LINK_PREFIX[entityType];
	if (!prefix) return null;
	const path = `${prefix}/${entityId}`;
	const base = (publicBaseUrl ?? '').trim().replace(/\/+$/, '');
	return base === '' ? path : `${base}${path}`;
}

function eventColor(eventType: DiscordEventType): number {
	if (eventType.startsWith('ban.')) return 0xd9480f;
	if (eventType.startsWith('comm.')) return 0x1c7ed6;
	return 0x2f9e44;
}

/** Build the outbound Discord webhook payload (safe allowlist projection). */
export function buildDiscordEventPayload(input: DiscordEventInput): DiscordWebhookPayload {
	const eventType = input.eventType;
	const player = sanitizeDiscordDisplayName(input.playerName, 256) || 'Unknown player';
	const reason = sanitizeText(input.reason, MAX_FIELD_VALUE) || 'No reason provided';
	const isPermanent = input.isPermanent === true;
	const duration = isPermanent
		? 'Permanent'
		: typeof input.durationSeconds === 'number'
			? formatDiscordDuration(input.durationSeconds)
			: 'Not specified';
	const expires = isPermanent
		? 'Never'
		: (isoString(input.endsAt) ?? 'Not specified');
	const adminDisplay = sanitizeDiscordDisplayName(input.adminDisplay, 128) || 'System';
	const deepLink =
		sanitizeText(input.deepLink, 512) ||
		sanitizeText(
			deriveDiscordDeepLink(input.entityType, input.entityId, input.publicBaseUrl),
			512
		) ||
		'Not available';
	const occurred = isoString(input.occurredAt);

	const embed: DiscordEmbed = {
		title: sanitizeText(`[${eventType}] ${player}`, MAX_TITLE),
		color: eventColor(eventType),
		fields: [
			{ name: 'Event', value: eventType, inline: true },
			{ name: 'Player', value: sanitizeText(player, MAX_FIELD_VALUE), inline: true },
			{ name: 'Reason', value: reason, inline: false },
			{ name: 'Duration', value: duration, inline: true },
			{ name: 'Expires', value: sanitizeText(expires, MAX_FIELD_VALUE), inline: true },
			{ name: 'Admin', value: sanitizeText(adminDisplay, MAX_FIELD_VALUE), inline: true },
			{ name: 'Link', value: sanitizeText(deepLink, MAX_FIELD_VALUE), inline: false }
		]
	};
	if (occurred) embed.timestamp = occurred;

	return {
		embeds: [embed],
		allowed_mentions: { parse: [] }
	};
}

/** Safe synthetic embed used by the admin test-send action. */
export function buildDiscordTestPayload(input: {
	webhookName?: string | null;
	occurredAt?: Date | string | null;
	publicBaseUrl?: string | null;
} = {}): DiscordWebhookPayload {
	const name = sanitizeDiscordDisplayName(input.webhookName, 128) || 'Discord webhook';
	const occurred = isoString(input.occurredAt) ?? new Date().toISOString();
	return {
		embeds: [
			{
				title: 'ozfortress bans webhook test',
				color: 0x2f9e44,
				fields: [
					{ name: 'Event', value: 'webhook.test', inline: true },
					{ name: 'Webhook', value: name, inline: true },
					{ name: 'Status', value: 'Test delivery from the admin panel', inline: false }
				],
				footer: { text: 'No moderation action was taken' },
				timestamp: occurred
			}
		],
		allowed_mentions: { parse: [] }
	};
}
