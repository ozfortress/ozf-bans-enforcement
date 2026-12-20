/**
 * Admin Discord webhook configuration, test-send, delivery history, and replay.
 *
 * Every mutating method enforces `settings.manage` (owners pass), writes an
 * audit row without secrets, and keeps webhook URLs encrypted at rest. Views
 * returned to the UI contain only the masked URL hint, never ciphertext or the
 * plaintext URL. Test sends require the encryption key to decrypt the stored
 * URL and record a delivery-log row with sanitized failure codes only.
 */

import { randomBytes } from 'node:crypto';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import {
	authorizeOrDeny,
	defaultClock,
	writeAudit,
	type Actor,
	type AuditSink,
	type Authorizer,
	type Clock
} from '../audit';
import type { AppDatabase } from '../database';
import { discordDeliveries, discordWebhooks, type DiscordDelivery, type DiscordWebhook } from '../db/schema';
import { ConfigError } from '../errors';
import {
	assertSafeUrlHint,
	assertValidWebhookUrl,
	decryptWebhookUrl,
	encryptWebhookUrl,
	maskWebhookUrl,
	type EncryptionEnv
} from './crypto';
import {
	buildDiscordTestPayload,
	isDiscordEventType,
	normalizeSubscribedEvents,
	sanitizeDiscordDisplayName,
	type DiscordEventType
} from './events';
import { consoleDiscordLogger, type DiscordLogger } from './logging';
import { postDiscordWebhook, type DiscordFetch } from './transport';
import { DEFAULT_DISCORD_TIMEOUT_MS } from './schedule';

export const DISCORD_SETTINGS_CAPABILITY = 'settings.manage';

export type DiscordDeliveryStatus = 'pending' | 'delivered' | 'failed' | 'dead_letter';
const DELIVERY_STATUSES: readonly DiscordDeliveryStatus[] = [
	'pending',
	'delivered',
	'failed',
	'dead_letter'
];

export interface DiscordWebhookView {
	id: number;
	name: string;
	urlHint: string | null;
	enabled: boolean;
	events: DiscordEventType[];
	createdAt: Date;
	updatedAt: Date;
}

export interface DiscordDeliveryView {
	id: number;
	webhookId: number | null;
	eventType: string;
	entityType: string | null;
	entityId: number | null;
	payload: Record<string, unknown>;
	status: DiscordDeliveryStatus;
	attempts: number;
	nextAttemptAt: Date | null;
	lastAttemptAt: Date | null;
	deliveredAt: Date | null;
	lockedBy: string | null;
	lockedUntil: Date | null;
	responseStatus: number | null;
	lastError: string | null;
	dedupeKey: string | null;
	createdAt: Date;
	updatedAt: Date;
}

export interface DiscordTestSendResult {
	ok: boolean;
	status: number | null;
	errorCode: string | null;
	deliveryId: number;
}

export interface DiscordDeliveryFilters {
	webhookId?: number;
	status?: DiscordDeliveryStatus;
	eventType?: string;
	limit?: number;
}

export interface DiscordWebhookServiceOptions {
	clock?: Clock;
	env?: EncryptionEnv;
	audit?: AuditSink;
	authorize?: Authorizer;
	fetchImpl?: DiscordFetch;
	timeoutMs?: number;
	logger?: DiscordLogger;
}

type EnvWithOptionalBase = EncryptionEnv & { PUBLIC_BASE_URL?: string; ORIGIN?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeWebhookName(value: unknown): string {
	if (typeof value !== 'string') {
		throw new ConfigError('discord.webhook_name_invalid', 'Webhook name is required', {
			status: 400
		});
	}
	const cleaned = value
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (cleaned === '' || cleaned.length > 128) {
		throw new ConfigError(
			'discord.webhook_name_invalid',
			'Webhook name must be between 1 and 128 characters',
			{ status: 400 }
		);
	}
	// Display names are allowlist-sanitized before persistence, audit, or
	// return so sensitive shapes (URLs/IPs/emails/hashes) never leak.
	const sanitized = sanitizeDiscordDisplayName(cleaned, 128);
	if (sanitized === '') {
		throw new ConfigError('discord.webhook_name_invalid', 'Webhook name is invalid', {
			status: 400
		});
	}
	return sanitized;
}

function normalizeEnabled(value: unknown): boolean {
	if (typeof value !== 'boolean') {
		throw new ConfigError('discord.webhook_enabled_invalid', 'Enabled must be a boolean', {
			status: 400
		});
	}
	return value;
}

function storedEvents(value: unknown): DiscordEventType[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<DiscordEventType>();
	const events: DiscordEventType[] = [];
	for (const entry of value) {
		if (isDiscordEventType(entry) && !seen.has(entry)) {
			seen.add(entry);
			events.push(entry);
		}
	}
	return events;
}

function toWebhookView(row: DiscordWebhook): DiscordWebhookView {
	return {
		id: row.id,
		name: sanitizeDiscordDisplayName(row.name, 128) || 'Discord webhook',
		urlHint: row.urlHint,
		enabled: row.enabled,
		events: storedEvents(row.events),
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

function toDeliveryView(row: DiscordDelivery): DiscordDeliveryView {
	let payload: Record<string, unknown> = {};
	if (isRecord(row.payload)) payload = row.payload;
	return {
		id: row.id,
		webhookId: row.webhookId,
		eventType: row.eventType,
		entityType: row.entityType,
		entityId: row.entityId,
		payload,
		status: row.status as DiscordDeliveryStatus,
		attempts: row.attempts,
		nextAttemptAt: row.nextAttemptAt,
		lastAttemptAt: row.lastAttemptAt,
		deliveredAt: row.deliveredAt,
		lockedBy: row.lockedBy,
		lockedUntil: row.lockedUntil,
		responseStatus: row.responseStatus,
		lastError: row.lastError,
		dedupeKey: row.dedupeKey,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

interface ParsedCreateInput {
	name: string;
	url: string;
	enabled: boolean;
	events: DiscordEventType[];
}

interface ParsedUpdateInput {
	name?: string;
	url?: string;
	enabled?: boolean;
	events?: DiscordEventType[];
}

export class DiscordWebhookService {
	private readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly env: EncryptionEnv;
	private readonly audit?: AuditSink;
	private readonly authorize?: Authorizer;
	private readonly fetchImpl?: DiscordFetch;
	private readonly timeoutMs: number;
	private readonly logger: DiscordLogger;

	constructor(db: AppDatabase, options: DiscordWebhookServiceOptions = {}) {
		this.db = db;
		this.clock = options.clock ?? defaultClock();
		this.env = options.env ?? process.env;
		this.audit = options.audit;
		this.authorize = options.authorize;
		this.fetchImpl = options.fetchImpl;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_DISCORD_TIMEOUT_MS;
		this.logger = options.logger ?? consoleDiscordLogger;
	}

	private async assertAllowed(
		actor: Actor,
		action: string,
		entityId: number | null,
		metadata: Record<string, unknown> = {}
	): Promise<void> {
		await authorizeOrDeny(
			this.db,
			{
				actor,
				clock: this.clock,
				audit: this.audit,
				authorize: this.authorize
			},
			DISCORD_SETTINGS_CAPABILITY,
			action,
			'webhook',
			entityId,
			metadata
		);
	}

	private parseCreateInput(input: unknown): ParsedCreateInput {
		if (!isRecord(input)) {
			throw new ConfigError('validation.invalid_input', 'Webhook input must be an object', {
				status: 400
			});
		}
		const name = normalizeWebhookName(input.name);
		const url = assertValidWebhookUrl(input.url);
		const enabled = input.enabled === undefined ? true : normalizeEnabled(input.enabled);
		const events = normalizeSubscribedEvents(input.events);
		return { name, url, enabled, events };
	}

	private parseUpdateInput(input: unknown): ParsedUpdateInput {
		if (!isRecord(input)) {
			throw new ConfigError('validation.invalid_input', 'Webhook update must be an object', {
				status: 400
			});
		}
		const parsed: ParsedUpdateInput = {};
		if ('name' in input && input.name !== undefined) {
			parsed.name = normalizeWebhookName(input.name);
		}
		if ('url' in input && input.url !== undefined) {
			parsed.url = assertValidWebhookUrl(input.url);
		}
		if ('enabled' in input && input.enabled !== undefined) {
			parsed.enabled = normalizeEnabled(input.enabled);
		}
		if ('events' in input && input.events !== undefined) {
			parsed.events = normalizeSubscribedEvents(input.events);
		}
		return parsed;
	}

	async createWebhook(actor: Actor, input: unknown): Promise<DiscordWebhookView> {
		await this.assertAllowed(actor, 'discord.webhook.create', null, {});
		const parsed = this.parseCreateInput(input);
		// Encrypt before opening the transaction so a missing key fails closed
		// with zero persisted rows and no plaintext ever reaching the database.
		const urlEncrypted = encryptWebhookUrl(parsed.url, this.env);
		const urlHint = assertSafeUrlHint(maskWebhookUrl(parsed.url));
		const at = this.clock.now();
		const view = await this.db.transaction(async (tx) => {
			const [result] = await tx.insert(discordWebhooks).values({
				name: parsed.name,
				urlEncrypted,
				urlHint,
				enabled: parsed.enabled,
				events: parsed.events,
				createdAt: at,
				updatedAt: at
			});
			const id = Number(result.insertId);
			await writeAudit(tx, this.audit, {
				actor,
				action: 'discord.webhook.create',
				severity: 'info',
				entityType: 'webhook',
				entityId: id,
				message: `Created Discord webhook ${parsed.name}`,
				metadata: {
					webhookId: id,
					name: parsed.name,
					enabled: parsed.enabled,
					events: parsed.events
				},
				at
			});
			const [row] = await tx
				.select()
				.from(discordWebhooks)
				.where(eq(discordWebhooks.id, id))
				.limit(1);
			return row ? toWebhookView(row) : null;
		});
		if (!view) {
			throw new ConfigError('discord.webhook_create_failed', 'Webhook could not be created', {
				status: 500
			});
		}
		return view;
	}

	async updateWebhook(actor: Actor, id: number, input: unknown): Promise<DiscordWebhookView> {
		await this.assertAllowed(actor, 'discord.webhook.update', id, { webhookId: id });
		const patch = this.parseUpdateInput(input);
		let urlEncrypted: string | undefined;
		let urlHint: string | undefined;
		if (patch.url !== undefined) {
			urlEncrypted = encryptWebhookUrl(patch.url, this.env);
			urlHint = assertSafeUrlHint(maskWebhookUrl(patch.url));
		}
		const at = this.clock.now();
		const view = await this.db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(discordWebhooks)
				.where(eq(discordWebhooks.id, id))
				.limit(1)
				.for('update');
			if (!existing) {
				throw new ConfigError('discord.webhook_not_found', 'Discord webhook was not found', {
					status: 404
				});
			}
			const nextName =
				patch.name ?? (sanitizeDiscordDisplayName(existing.name, 128) || 'Discord webhook');
			const nextEnabled = patch.enabled ?? existing.enabled;
			const nextEvents = patch.events ?? storedEvents(existing.events);
			const nextEncrypted = urlEncrypted ?? existing.urlEncrypted;
			const nextHint = urlHint ?? existing.urlHint;
			await tx
				.update(discordWebhooks)
				.set({
					name: nextName,
					enabled: nextEnabled,
					events: nextEvents,
					urlEncrypted: nextEncrypted,
					urlHint: nextHint,
					updatedAt: at
				})
				.where(eq(discordWebhooks.id, id));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'discord.webhook.update',
				severity: 'info',
				entityType: 'webhook',
				entityId: id,
				message: `Updated Discord webhook ${nextName}`,
				metadata: {
					webhookId: id,
					name: nextName,
					enabled: nextEnabled,
					events: nextEvents,
					urlChanged: patch.url !== undefined
				},
				at
			});
			const [row] = await tx
				.select()
				.from(discordWebhooks)
				.where(eq(discordWebhooks.id, id))
				.limit(1);
			return row ? toWebhookView(row) : null;
		});
		if (!view) {
			throw new ConfigError('discord.webhook_not_found', 'Discord webhook was not found', {
				status: 404
			});
		}
		return view;
	}

	async deleteWebhook(actor: Actor, id: number): Promise<void> {
		await this.assertAllowed(actor, 'discord.webhook.delete', id, { webhookId: id });
		const at = this.clock.now();
		await this.db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(discordWebhooks)
				.where(eq(discordWebhooks.id, id))
				.limit(1)
				.for('update');
			if (!existing) {
				throw new ConfigError('discord.webhook_not_found', 'Discord webhook was not found', {
					status: 404
				});
			}
			const safeExistingName =
				sanitizeDiscordDisplayName(existing.name, 128) || 'Discord webhook';
			await tx.delete(discordWebhooks).where(eq(discordWebhooks.id, id));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'discord.webhook.delete',
				severity: 'info',
				entityType: 'webhook',
				entityId: id,
				message: `Deleted Discord webhook ${safeExistingName}`,
				metadata: { webhookId: id, name: safeExistingName },
				at
			});
		});
	}

	async listWebhooks(actor: Actor): Promise<DiscordWebhookView[]> {
		await this.assertAllowed(actor, 'discord.webhook.list', null, {});
		const rows = await this.db.select().from(discordWebhooks).orderBy(discordWebhooks.id);
		return rows.map(toWebhookView);
	}

	async getWebhook(actor: Actor, id: number): Promise<DiscordWebhookView> {
		await this.assertAllowed(actor, 'discord.webhook.view', id, { webhookId: id });
		const [row] = await this.db
			.select()
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, id))
			.limit(1);
		if (!row) {
			throw new ConfigError('discord.webhook_not_found', 'Discord webhook was not found', {
				status: 404
			});
		}
		return toWebhookView(row);
	}

	async testSend(actor: Actor, id: number): Promise<DiscordTestSendResult> {
		await this.assertAllowed(actor, 'discord.webhook.test', id, { webhookId: id });
		const [webhook] = await this.db
			.select()
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, id))
			.limit(1);
		if (!webhook) {
			throw new ConfigError('discord.webhook_not_found', 'Discord webhook was not found', {
				status: 404
			});
		}
		const at = this.clock.now();
		const safeWebhookName =
			sanitizeDiscordDisplayName(webhook.name, 128) || 'Discord webhook';
		const url = decryptWebhookUrl(webhook.urlEncrypted, this.env);
		const payload = buildDiscordTestPayload({
			webhookName: safeWebhookName,
			occurredAt: at,
			publicBaseUrl:
				(this.env as EnvWithOptionalBase).PUBLIC_BASE_URL ?? (this.env as EnvWithOptionalBase).ORIGIN
		});
		const dedupeKey = `webhook.test:${webhook.id}:${at.getTime()}:${randomBytes(4).toString('hex')}`;
		const [inserted] = await this.db.insert(discordDeliveries).values({
			webhookId: webhook.id,
			eventType: 'webhook.test',
			entityType: 'webhook',
			entityId: webhook.id,
			payload: payload as unknown as Record<string, unknown>,
			status: 'pending',
			attempts: 0,
			nextAttemptAt: at,
			dedupeKey,
			createdAt: at,
			updatedAt: at
		});
		const deliveryId = Number(inserted.insertId);
		const outcome = await postDiscordWebhook(url, payload, {
			fetchImpl: this.fetchImpl,
			timeoutMs: this.timeoutMs
		});
		await this.db.transaction(async (tx) => {
			await tx
				.update(discordDeliveries)
				.set({
					status: outcome.ok ? 'delivered' : 'dead_letter',
					attempts: 1,
					lastAttemptAt: at,
					deliveredAt: outcome.ok ? at : null,
					responseStatus: outcome.status,
					lastError: outcome.ok ? null : outcome.errorCode,
					nextAttemptAt: null,
					updatedAt: at
				})
				.where(eq(discordDeliveries.id, deliveryId));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'discord.webhook.test',
				severity: outcome.ok ? 'info' : 'warning',
				entityType: 'webhook',
				entityId: webhook.id,
				message: `Test delivery for Discord webhook ${safeWebhookName}`,
				metadata: {
					webhookId: webhook.id,
					deliveryId,
					ok: outcome.ok,
					responseStatus: outcome.status,
					errorCode: outcome.errorCode
				},
				at
			});
		});
		if (outcome.ok) {
			this.logger.log({
				event: 'discord.test_sent',
				deliveryId,
				webhookId: webhook.id,
				eventType: 'webhook.test',
				attempt: 1,
				statusCode: outcome.status
			});
		} else {
			this.logger.log({
				event: 'discord.test_failed',
				deliveryId,
				webhookId: webhook.id,
				eventType: 'webhook.test',
				attempt: 1,
				statusCode: outcome.status,
				errorCode: outcome.errorCode
			});
		}
		return {
			ok: outcome.ok,
			status: outcome.status,
			errorCode: outcome.errorCode,
			deliveryId
		};
	}

	async listDeliveries(
		actor: Actor,
		filters: DiscordDeliveryFilters = {}
	): Promise<DiscordDeliveryView[]> {
		await this.assertAllowed(actor, 'discord.delivery.list', null, {});
		const conditions: SQL[] = [];
		if (filters.webhookId !== undefined) {
			if (!Number.isInteger(filters.webhookId) || filters.webhookId < 1) {
				throw new ConfigError('validation.invalid_input', 'webhookId must be a positive integer', {
					status: 400
				});
			}
			conditions.push(eq(discordDeliveries.webhookId, filters.webhookId));
		}
		if (filters.status !== undefined) {
			if (!DELIVERY_STATUSES.includes(filters.status)) {
				throw new ConfigError('validation.invalid_input', 'Unknown delivery status', { status: 400 });
			}
			conditions.push(eq(discordDeliveries.status, filters.status));
		}
		if (filters.eventType !== undefined) {
			conditions.push(eq(discordDeliveries.eventType, filters.eventType));
		}
		const limit =
			filters.limit === undefined
				? 100
				: Number.isInteger(filters.limit) && filters.limit > 0 && filters.limit <= 500
					? filters.limit
					: null;
		if (limit === null) {
			throw new ConfigError('validation.invalid_input', 'limit must be between 1 and 500', {
				status: 400
			});
		}
		const base = this.db.select().from(discordDeliveries);
		const query = conditions.length > 0 ? base.where(and(...conditions)) : base;
		const rows = await query.orderBy(desc(discordDeliveries.id)).limit(limit);
		return rows.map(toDeliveryView);
	}

	async getDelivery(actor: Actor, id: number): Promise<DiscordDeliveryView> {
		await this.assertAllowed(actor, 'discord.delivery.view', id, { deliveryId: id });
		const [row] = await this.db
			.select()
			.from(discordDeliveries)
			.where(eq(discordDeliveries.id, id))
			.limit(1);
		if (!row) {
			throw new ConfigError('discord.delivery_not_found', 'Discord delivery was not found', {
				status: 404
			});
		}
		return toDeliveryView(row);
	}

	/**
	 * Requeue a dead-lettered (or failed) delivery for another worker pass.
	 * Attempts reset so the retry budget starts over; payload and event stay.
	 */
	async replayDelivery(actor: Actor, id: number): Promise<DiscordDeliveryView> {
		await this.assertAllowed(actor, 'discord.delivery.replay', id, { deliveryId: id });
		const at = this.clock.now();
		const view = await this.db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(discordDeliveries)
				.where(eq(discordDeliveries.id, id))
				.limit(1)
				.for('update');
			if (!existing) {
				throw new ConfigError('discord.delivery_not_found', 'Discord delivery was not found', {
					status: 404
				});
			}
			if (existing.status !== 'dead_letter' && existing.status !== 'failed') {
				throw new ConfigError(
					'discord.delivery_not_replayable',
					'Only dead-lettered or failed deliveries can be replayed',
					{ status: 400 }
				);
			}
			await tx
				.update(discordDeliveries)
				.set({
					status: 'pending',
					attempts: 0,
					nextAttemptAt: at,
					lastAttemptAt: null,
					deliveredAt: null,
					lockedBy: null,
					lockedUntil: null,
					responseStatus: null,
					lastError: null,
					updatedAt: at
				})
				.where(eq(discordDeliveries.id, id));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'discord.delivery.replay',
				severity: 'info',
				entityType: 'discord_delivery',
				entityId: id,
				message: 'Replayed Discord delivery',
				metadata: {
					deliveryId: id,
					webhookId: existing.webhookId,
					eventType: existing.eventType
				},
				at
			});
			const [row] = await tx
				.select()
				.from(discordDeliveries)
				.where(eq(discordDeliveries.id, id))
				.limit(1);
			return row ? toDeliveryView(row) : null;
		});
		if (!view) {
			throw new ConfigError('discord.delivery_not_found', 'Discord delivery was not found', {
				status: 404
			});
		}
		this.logger.log({
			event: 'discord.replayed',
			deliveryId: id,
			webhookId: view.webhookId,
			eventType: view.eventType
		});
		return view;
	}
}
