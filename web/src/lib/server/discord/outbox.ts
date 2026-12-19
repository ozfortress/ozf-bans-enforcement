/**
 * Transactional Discord outbox helpers.
 *
 * `enqueueDiscordEvent` runs on the caller's transaction handle so the
 * moderation mutation and its outbox rows commit or roll back together.
 * Delivery rows are fanned out only to enabled webhooks subscribed to the
 * event, and the unique per-webhook dedupe key prevents duplicate rows.
 * Legacy imports never call this module, so they emit no webhook rows.
 */

import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../database';
import { discordDeliveries, discordWebhooks } from '../db/schema';
import { ConfigError } from '../errors';
import {
	buildDiscordEventPayload,
	isDiscordEventType,
	type DiscordEventInput,
	type DiscordEventType
} from './events';

export interface DiscordOutboxEventInput extends Omit<DiscordEventInput, 'occurredAt'> {
	/** Event instant from the caller's injected Clock (never read the wall clock here). */
	occurredAt: Date | string;
	/**
	 * Event-level idempotency key (for example an audit/event id or mutation
	 * nonce). The webhook id is appended per fan-out row. Defaults to
	 * `eventType:entityType:entityId`.
	 */
	dedupeKey?: string | null;
}

function buildDedupeKey(base: string, webhookId: number): string {
	const raw = `${base}:${webhookId}`;
	if (raw.length <= 128) return raw;
	return `sha256:${createHash('sha256').update(raw, 'utf8').digest('hex')}`;
}

/**
 * Build and insert one outbox row per subscribed webhook on the supplied
 * transaction handle. Returns the delivery ids (including an existing row when
 * the dedupe key already existed). Throws on invalid event types; database
 * errors propagate so the enclosing transaction rolls back.
 */
export async function enqueueDiscordEvent(
	tx: AppDatabase,
	input: DiscordOutboxEventInput
): Promise<number[]> {
	if (!isDiscordEventType(input.eventType)) {
		throw new ConfigError('discord.event_unknown', 'Unknown Discord event type', { status: 400 });
	}
	const eventType: DiscordEventType = input.eventType;

	const webhooks = await tx
		.select({
			id: discordWebhooks.id,
			events: discordWebhooks.events
		})
		.from(discordWebhooks)
		.where(eq(discordWebhooks.enabled, true));

	const matching = webhooks.filter(
		(webhook) => Array.isArray(webhook.events) && webhook.events.includes(eventType)
	);
	if (matching.length === 0) return [];

	const occurredAt = new Date(input.occurredAt);
	if (!Number.isFinite(occurredAt.getTime())) {
		throw new ConfigError('validation.invalid_input', 'Event timestamp is invalid', { status: 400 });
	}
	const payload = buildDiscordEventPayload({
		...input,
		eventType,
		occurredAt
	}) as unknown as Record<string, unknown>;

	const baseKey =
		input.dedupeKey?.trim() ||
		`${eventType}:${input.entityType ?? 'none'}:${input.entityId ?? 'none'}`;

	const ids: number[] = [];
	for (const webhook of matching) {
		const dedupeKey = buildDedupeKey(baseKey, webhook.id);
		await tx
			.insert(discordDeliveries)
			.values({
				webhookId: webhook.id,
				eventType,
				entityType: input.entityType ?? null,
				entityId: input.entityId ?? null,
				payload,
				status: 'pending',
				attempts: 0,
				nextAttemptAt: occurredAt,
				dedupeKey,
				createdAt: occurredAt,
				updatedAt: occurredAt
			})
			.onDuplicateKeyUpdate({ set: { dedupeKey } });
		const [row] = await tx
			.select({ id: discordDeliveries.id })
			.from(discordDeliveries)
			.where(eq(discordDeliveries.dedupeKey, dedupeKey))
			.limit(1);
		if (row) ids.push(row.id);
	}
	return ids;
}
