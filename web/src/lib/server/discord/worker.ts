/**
 * In-process Discord outbox worker.
 *
 * Due rows are claimed transactionally with `SELECT ... FOR UPDATE SKIP
 * LOCKED` and a time-limited lease (`locked_by`/`locked_until`) so multiple
 * processes or a restart can recover expired claims. Delivery happens outside
 * the claim transaction. Transient failures reschedule with clock-driven
 * exponential backoff (429 honors Retry-After), permanent 4xx responses and
 * exhausted attempts move to `dead_letter`, and every transition is logged via
 * sanitized structured events that never contain URLs or payload bodies.
 *
 * The worker is driven by an injected Clock and scheduler so tests advance a
 * FakeClock and call `tick()` with no real waits. `start()`/`stop()`/`tick()`
 * and `getStats()` are the integration points for the custom Node server.
 */

import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import type { Clock } from '../audit';
import type { AppDatabase } from '../database';
import {
	discordDeliveries,
	discordWebhooks,
	type DiscordDelivery,
	type DiscordWebhook
} from '../db/schema';
import { ConfigError } from '../errors';
import { decryptWebhookUrl } from './crypto';
import type { DiscordWebhookPayload } from './events';
import { consoleDiscordLogger, sanitizeDiscordErrorCode, type DiscordLogger } from './logging';
import {
	DEFAULT_DISCORD_BATCH_SIZE,
	DEFAULT_DISCORD_LEASE_MS,
	DEFAULT_DISCORD_MAX_ATTEMPTS,
	DEFAULT_DISCORD_MAX_RETRY_DELAY_MS,
	DEFAULT_DISCORD_RETRY_BASE_MS,
	DEFAULT_DISCORD_TIMEOUT_MS,
	DEFAULT_DISCORD_WORKER_POLL_MS,
	computeDiscordBackoffMs,
	planDiscordAttempt,
	type DiscordHttpOutcome
} from './schedule';
import { postDiscordWebhook, type DiscordFetch } from './transport';

export type DiscordEncryptionEnv = Readonly<Record<string, string | undefined>>;

export interface DiscordWorkerScheduler {
	/** Run `task` after `delayMs`; returns a cancel function. */
	schedule(delayMs: number, task: () => void): () => void;
}

export const timerDiscordScheduler: DiscordWorkerScheduler = {
	schedule(delayMs, task) {
		const handle = setTimeout(task, delayMs);
		handle.unref?.();
		return () => clearTimeout(handle);
	}
};

export interface DiscordWorkerOptions {
	db: AppDatabase;
	/** Connection handle for claim/update queries (defaults to `db`). */
	workerDb?: AppDatabase;
	clock: Clock;
	env?: DiscordEncryptionEnv;
	logger?: DiscordLogger;
	fetchImpl?: DiscordFetch;
	timeoutMs?: number;
	scheduler?: DiscordWorkerScheduler;
	workerPollMs?: number;
	leaseMs?: number;
	workerId?: string;
	maxAttempts?: number;
	retryBaseMs?: number;
	maxRetryDelayMs?: number;
	batchSize?: number;
	/** Start polling immediately; defaults to false so servers/tests call `start()`. */
	autoStart?: boolean;
}

export interface DiscordProcessSummary {
	processed: number;
	delivered: number;
	retried: number;
	dead: number;
	recovered: number;
}

export interface DiscordWorkerStats {
	workerId: string;
	running: boolean;
	polls: number;
	batchSize: number;
	workerPollMs: number;
	leaseMs: number;
	maxAttempts: number;
}

export class DiscordWorker {
	private readonly workerDb: AppDatabase;
	private readonly clock: Clock;
	private readonly env: DiscordEncryptionEnv;
	private readonly logger: DiscordLogger;
	private readonly fetchImpl?: DiscordFetch;
	private readonly timeoutMs: number;
	private readonly scheduler: DiscordWorkerScheduler;
	private readonly workerPollMs: number;
	private readonly leaseMs: number;
	private readonly maxAttempts: number;
	private readonly retryBaseMs: number;
	private readonly maxRetryDelayMs: number;
	private readonly batchSize: number;

	readonly workerId: string;

	private chain: Promise<void> = Promise.resolve();
	private pollCancel: (() => void) | null = null;
	private started = false;
	private closed = false;
	private pollCount = 0;

	constructor(options: DiscordWorkerOptions) {
		this.workerDb = options.workerDb ?? options.db;
		this.clock = options.clock;
		this.env = options.env ?? process.env;
		this.logger = options.logger ?? consoleDiscordLogger;
		this.fetchImpl = options.fetchImpl;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_DISCORD_TIMEOUT_MS;
		this.scheduler = options.scheduler ?? timerDiscordScheduler;
		this.workerPollMs = Math.max(1, options.workerPollMs ?? DEFAULT_DISCORD_WORKER_POLL_MS);
		this.leaseMs = Math.max(1, options.leaseMs ?? DEFAULT_DISCORD_LEASE_MS);
		this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_DISCORD_MAX_ATTEMPTS);
		this.retryBaseMs = Math.max(1, options.retryBaseMs ?? DEFAULT_DISCORD_RETRY_BASE_MS);
		this.maxRetryDelayMs = Math.max(
			this.retryBaseMs,
			options.maxRetryDelayMs ?? DEFAULT_DISCORD_MAX_RETRY_DELAY_MS
		);
		this.batchSize = Math.max(1, options.batchSize ?? DEFAULT_DISCORD_BATCH_SIZE);
		this.workerId =
			options.workerId ?? `discord-worker-${process.pid}-${randomBytes(6).toString('hex')}`;
		if (options.autoStart === true) this.start();
	}

	getStats(): DiscordWorkerStats {
		return {
			workerId: this.workerId,
			running: this.started && !this.closed,
			polls: this.pollCount,
			batchSize: this.batchSize,
			workerPollMs: this.workerPollMs,
			leaseMs: this.leaseMs,
			maxAttempts: this.maxAttempts
		};
	}

	/** Begin periodic polling. Safe to call once; `tick()` can also be driven manually. */
	start(): void {
		if (this.closed || this.started) return;
		this.started = true;
		this.schedulePoll();
	}

	/** Stop polling. In-flight work finishes; pending rows remain durable. */
	stop(): void {
		this.closed = true;
		if (this.pollCancel) {
			this.pollCancel();
			this.pollCancel = null;
		}
	}

	close(): void {
		this.stop();
	}

	/** Resolves when scheduled work currently in the chain settles. */
	async flush(): Promise<void> {
		await this.chain;
	}

	/**
	 * Release claims whose lease has expired so a restarted worker (or another
	 * process) can reclaim them. Returns the number of rows recovered.
	 */
	async recoverExpiredLeases(now: Date = this.clock.now()): Promise<number> {
		const [result] = await this.workerDb
			.update(discordDeliveries)
			.set({ lockedBy: null, lockedUntil: null, updatedAt: now })
			.where(
				and(
					eq(discordDeliveries.status, 'pending'),
					isNotNull(discordDeliveries.lockedUntil),
					lte(discordDeliveries.lockedUntil, now)
				)
			);
		return Number((result as { affectedRows?: number }).affectedRows ?? 0);
	}

	/**
	 * Claim up to `batchSize` due rows with SKIP LOCKED and take a lease on
	 * each. Public so restart-recovery and coordination tests can inspect the
	 * lease without sleeping.
	 */
	async claimDue(now: Date = this.clock.now()): Promise<DiscordDelivery[]> {
		const leaseUntil = new Date(now.getTime() + this.leaseMs);
		return this.workerDb.transaction(async (tx) => {
			const eligible = await tx
				.select()
				.from(discordDeliveries)
				.where(
					and(
						eq(discordDeliveries.status, 'pending'),
						lte(discordDeliveries.nextAttemptAt, now),
						or(
							isNull(discordDeliveries.lockedUntil),
							lte(discordDeliveries.lockedUntil, now)
						)
					)
				)
				.orderBy(asc(discordDeliveries.nextAttemptAt), asc(discordDeliveries.id))
				.limit(this.batchSize)
				.for('update', { skipLocked: true });
			if (eligible.length === 0) return [];
			const ids = eligible.map((row) => row.id);
			await tx
				.update(discordDeliveries)
				.set({ lockedBy: this.workerId, lockedUntil: leaseUntil, updatedAt: now })
				.where(and(eq(discordDeliveries.status, 'pending'), inArray(discordDeliveries.id, ids)));
			return eligible.map((row) => ({
				...row,
				lockedBy: this.workerId,
				lockedUntil: leaseUntil
			}));
		});
	}

	/** Claim and attempt every due outbox row once. No real timers are used. */
	tick(): Promise<DiscordProcessSummary> {
		const summary: DiscordProcessSummary = {
			processed: 0,
			delivered: 0,
			retried: 0,
			dead: 0,
			recovered: 0
		};
		const run = async () => {
			summary.processed = 0;
			summary.delivered = 0;
			summary.retried = 0;
			summary.dead = 0;
			summary.recovered = 0;
			await this.runDue(summary);
		};
		const next = this.chain.then(run, run);
		this.chain = next.catch(() => undefined);
		return next.then(() => summary);
	}

	/** Alias matching the mail queue's polling terminology. */
	processDue(): Promise<DiscordProcessSummary> {
		return this.tick();
	}

	private schedulePoll(): void {
		if (this.closed || this.pollCancel) return;
		this.pollCancel = this.scheduler.schedule(this.workerPollMs, () => {
			this.pollCancel = null;
			if (this.closed) return;
			void this.pollOnce();
		});
	}

	private async pollOnce(): Promise<void> {
		try {
			await this.tick();
		} catch {
			// A transient DB poll error must not kill the polling loop.
		} finally {
			if (!this.closed) this.schedulePoll();
		}
	}

	private async runDue(summary: DiscordProcessSummary): Promise<void> {
		this.pollCount += 1;
		const now = this.clock.now();
		summary.recovered = await this.recoverExpiredLeases(now);
		const claimed = await this.claimDue(now);
		for (const row of claimed) {
			summary.processed += 1;
			try {
				await this.attemptRow(row, now, summary);
			} catch {
				// Never let one unexpected row error abort the batch or loop, and never
				// leave the row leased forever: count the attempt, reschedule with
				// bounded backoff, or dead-letter at the budget.
				await this.handleRowProcessingError(row, now);
				this.logger.log({
					event: 'discord.skipped',
					deliveryId: row.id,
					webhookId: row.webhookId,
					eventType: row.eventType,
					reason: 'processing_error'
				});
			}
		}
	}

	private async handleRowProcessingError(row: DiscordDelivery, now: Date): Promise<void> {
		const attempts = row.attempts + 1;
		const guard = and(
			eq(discordDeliveries.id, row.id),
			eq(discordDeliveries.status, 'pending'),
			eq(discordDeliveries.lockedBy, this.workerId)
		);
		try {
			if (attempts >= this.maxAttempts) {
				await this.workerDb
					.update(discordDeliveries)
					.set({
						status: 'dead_letter',
						attempts,
						lastAttemptAt: now,
						lastError: 'processing_error',
						lockedBy: null,
						lockedUntil: null,
						updatedAt: now
					})
					.where(guard);
				return;
			}
			const delayMs = computeDiscordBackoffMs(this.retryBaseMs, this.maxRetryDelayMs, attempts);
			await this.workerDb
				.update(discordDeliveries)
				.set({
					attempts,
					lastAttemptAt: now,
					nextAttemptAt: new Date(now.getTime() + delayMs),
					lastError: 'processing_error',
					lockedBy: null,
					lockedUntil: null,
					updatedAt: now
				})
				.where(guard);
		} catch {
			// Best-effort lease release so a later tick can reclaim the row.
			try {
				await this.workerDb
					.update(discordDeliveries)
					.set({ lockedBy: null, lockedUntil: null, updatedAt: now })
					.where(and(eq(discordDeliveries.id, row.id), eq(discordDeliveries.lockedBy, this.workerId)));
			} catch {
				// Lease expiry recovery remains the final fallback.
			}
		}
	}

	private async loadWebhook(webhookId: number | null): Promise<DiscordWebhook | null> {
		if (webhookId === null) return null;
		const [webhook] = await this.workerDb
			.select()
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, webhookId))
			.limit(1);
		return webhook ?? null;
	}

	private async deliver(row: DiscordDelivery): Promise<DiscordHttpOutcome> {
		const webhook = await this.loadWebhook(row.webhookId);
		if (!webhook || row.webhookId === null) {
			return { ok: false, status: null, errorCode: 'webhook_missing', retryAfterMs: null };
		}
		if (!webhook.enabled) {
			return { ok: false, status: null, errorCode: 'webhook_disabled', retryAfterMs: null };
		}
		let url: string;
		try {
			url = decryptWebhookUrl(webhook.urlEncrypted, this.env);
		} catch (error) {
			const rawCode = error instanceof ConfigError ? error.code : 'webhook_decrypt_failed';
			return {
				ok: false,
				status: null,
				errorCode: sanitizeDiscordErrorCode(rawCode) ?? 'webhook_decrypt_failed',
				retryAfterMs: null
			};
		}
		const payload = row.payload as unknown as DiscordWebhookPayload;
		return postDiscordWebhook(url, payload, {
			fetchImpl: this.fetchImpl,
			timeoutMs: this.timeoutMs
		});
	}

	private async attemptRow(
		row: DiscordDelivery,
		now: Date,
		summary: DiscordProcessSummary
	): Promise<void> {
		const outcome = await this.deliver(row);
		const decision = planDiscordAttempt({
			outcome,
			priorAttempts: row.attempts,
			maxAttempts: this.maxAttempts,
			retryBaseMs: this.retryBaseMs,
			maxRetryDelayMs: this.maxRetryDelayMs
		});
		const safeError =
			decision.kind === 'delivered' ? null : sanitizeDiscordErrorCode(decision.errorCode) ?? 'error';
		const guard = and(
			eq(discordDeliveries.id, row.id),
			eq(discordDeliveries.status, 'pending'),
			eq(discordDeliveries.lockedBy, this.workerId)
		);

		if (decision.kind === 'delivered') {
			await this.workerDb
				.update(discordDeliveries)
				.set({
					status: 'delivered',
					attempts: decision.attempts,
					lastAttemptAt: now,
					deliveredAt: now,
					responseStatus: outcome.status,
					lastError: null,
					lockedBy: null,
					lockedUntil: null,
					updatedAt: now
				})
				.where(guard);
			summary.delivered += 1;
			this.logger.log({
				event: 'discord.delivered',
				deliveryId: row.id,
				webhookId: row.webhookId,
				eventType: row.eventType,
				attempt: decision.attempts,
				maxAttempts: this.maxAttempts,
				statusCode: outcome.status
			});
			return;
		}

		if (decision.kind === 'retry') {
			const nextAttemptAt = new Date(now.getTime() + decision.delayMs);
			await this.workerDb
				.update(discordDeliveries)
				.set({
					status: 'pending',
					attempts: decision.attempts,
					lastAttemptAt: now,
					nextAttemptAt,
					responseStatus: outcome.status,
					lastError: safeError,
					lockedBy: null,
					lockedUntil: null,
					updatedAt: now
				})
				.where(guard);
			summary.retried += 1;
			this.logger.log({
				event: 'discord.retry',
				deliveryId: row.id,
				webhookId: row.webhookId,
				eventType: row.eventType,
				attempt: decision.attempts,
				maxAttempts: this.maxAttempts,
				statusCode: outcome.status,
				errorCode: safeError,
				willRetry: true
			});
			return;
		}

		await this.workerDb
			.update(discordDeliveries)
			.set({
				status: 'dead_letter',
				attempts: decision.attempts,
				lastAttemptAt: now,
				responseStatus: outcome.status,
				lastError: safeError,
				lockedBy: null,
				lockedUntil: null,
				updatedAt: now
			})
			.where(guard);
		summary.dead += 1;
		this.logger.log({
			event: 'discord.dead_letter',
			deliveryId: row.id,
			webhookId: row.webhookId,
			eventType: row.eventType,
			attempt: decision.attempts,
			maxAttempts: this.maxAttempts,
			statusCode: outcome.status,
			errorCode: safeError,
			willRetry: false
		});
	}
}
