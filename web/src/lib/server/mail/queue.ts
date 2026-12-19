/**
 * Durable, DB-backed mail outbox and polling worker.
 *
 * Notifications are persisted in `mail_outbox` so pending work survives a
 * process restart. Rows are claimed transactionally (`SELECT ... FOR UPDATE
 * SKIP LOCKED`) with a lease, delivered outside the claim transaction, and
 * then marked delivered, rescheduled with clock-driven exponential backoff, or
 * dead-lettered. Terminal rows are redacted (recipient/subject/body cleared)
 * and can be purged after a retention window.
 *
 * The default scheduler is a polling worker: it never sends synchronously from
 * `enqueue` and never picks up rows that an open DB transaction has not
 * committed. Callers inside a transaction pass that transaction handle to
 * `enqueue`/`enqueueMany` (or call after commit) so other connections cannot
 * observe the row until commit.
 */

import { randomBytes } from 'node:crypto';
import { and, asc, count, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import type { Clock } from '../audit';
import type { AppDatabase } from '../database';
import { mailOutbox } from '../db/schema';
import { ConfigError } from '../errors';
import { sanitizeMailError, type MailLogger, type SanitizedMailError } from './logging';
import type { MailDeliveryResult, MailKind, MailMessage } from './types';

export interface MailQueueScheduler {
	/** Run `task` after `delayMs`; returns a cancel function. */
	schedule(delayMs: number, task: () => void): () => void;
}

export const timerMailScheduler: MailQueueScheduler = {
	schedule(delayMs, task) {
		const handle = setTimeout(task, delayMs);
		// Do not keep the Node process alive solely for outbox polling.
		handle.unref?.();
		return () => clearTimeout(handle);
	}
};

export const DEFAULT_WORKER_POLL_MS = 250;
export const DEFAULT_LEASE_MS = 60_000;
export const DEFAULT_BATCH_SIZE = 10;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_BASE_MS = 60_000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 15 * 60_000;
export const DEFAULT_RETENTION_DAYS = 30;

export interface MailJob {
	id: number;
	kind: MailKind;
	message: MailMessage;
	/** 1-based attempt number for the current delivery attempt. */
	attempts: number;
	maxAttempts: number;
	nextAttemptAtMs: number;
	entityType?: string | null;
	entityId?: number | null;
}

export interface MailEnqueueMeta {
	entityType?: string | null;
	entityId?: number | null;
	dedupeKey?: string | null;
}

export interface MailEnqueueOptions {
	/** Transaction handle to insert on so the row stays invisible until commit. */
	transaction?: AppDatabase;
}

export interface MailEnqueueItem {
	kind: MailKind;
	message: MailMessage;
	meta?: MailEnqueueMeta;
}

export interface MailQueueProcessSummary {
	processed: number;
	sent: number;
	retried: number;
	dead: number;
}

export interface MailWorkerStats {
	workerId: string;
	polls: number;
	batchSize: number;
	workerPollMs: number;
	leaseMs: number;
}

export type MailFailureHook = (
	job: MailJob,
	error: SanitizedMailError,
	willRetry: boolean
) => void | Promise<void>;

export interface MailQueueOptions {
	db: AppDatabase;
	/** Connection handle used for claim/update queries (defaults to `db`). */
	workerDb?: AppDatabase;
	clock: Clock;
	logger: MailLogger;
	deliver: (job: MailJob) => Promise<MailDeliveryResult>;
	scheduler?: MailQueueScheduler;
	workerPollMs?: number;
	leaseMs?: number;
	workerId?: string;
	maxAttempts?: number;
	retryBaseMs?: number;
	maxRetryDelayMs?: number;
	batchSize?: number;
	autoStart?: boolean;
	onFailure?: MailFailureHook;
}

export function computeBackoffMs(baseMs: number, maxMs: number, attempts: number): number {
	const exponent = Math.max(0, attempts - 1);
	const delay = baseMs * 2 ** exponent;
	return Math.min(Number.isFinite(delay) ? delay : maxMs, maxMs);
}

function toJob(row: typeof mailOutbox.$inferSelect): MailJob {
	return {
		id: row.id,
		kind: row.kind as MailKind,
		message: {
			to: row.recipient,
			subject: row.subject,
			text: row.body,
			...(row.html ? { html: row.html } : {})
		},
		attempts: row.attempts + 1,
		maxAttempts: row.maxAttempts,
		nextAttemptAtMs: row.nextAttemptAt.getTime(),
		entityType: row.entityType,
		entityId: row.entityId
	};
}

export class MailQueue {
	private readonly db: AppDatabase;
	private readonly workerDb: AppDatabase;
	private readonly clock: Clock;
	private readonly logger: MailLogger;
	private readonly deliver: (job: MailJob) => Promise<MailDeliveryResult>;
	private readonly scheduler: MailQueueScheduler;
	private readonly workerPollMs: number;
	private readonly leaseMs: number;
	private readonly maxAttempts: number;
	private readonly retryBaseMs: number;
	private readonly maxRetryDelayMs: number;
	private readonly batchSize: number;
	private readonly autoStart: boolean;
	private readonly onFailure?: MailFailureHook;
	readonly workerId: string;

	private chain: Promise<void> = Promise.resolve();
	private pollCancel: (() => void) | null = null;
	private closed = false;
	private pollCount = 0;

	constructor(options: MailQueueOptions) {
		this.db = options.db;
		this.workerDb = options.workerDb ?? options.db;
		this.clock = options.clock;
		this.logger = options.logger;
		this.deliver = options.deliver;
		this.scheduler = options.scheduler ?? timerMailScheduler;
		this.workerPollMs = Math.max(1, options.workerPollMs ?? DEFAULT_WORKER_POLL_MS);
		this.leaseMs = Math.max(1, options.leaseMs ?? DEFAULT_LEASE_MS);
		this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
		this.retryBaseMs = Math.max(1, options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS);
		this.maxRetryDelayMs = Math.max(
			this.retryBaseMs,
			options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS
		);
		this.batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
		this.autoStart = options.autoStart !== false;
		this.workerId = options.workerId ?? `mail-worker-${process.pid}-${randomBytes(6).toString('hex')}`;
		this.onFailure = options.onFailure;
		if (this.autoStart) this.schedulePoll();
	}

	private async insertOne(
		target: AppDatabase,
		item: MailEnqueueItem,
		now: Date
	): Promise<MailJob> {
		const [result] = await target.insert(mailOutbox).values({
			kind: item.kind,
			dedupeKey: item.meta?.dedupeKey ?? null,
			entityType: item.meta?.entityType ?? null,
			entityId: item.meta?.entityId ?? null,
			recipient: item.message.to,
			subject: item.message.subject,
			body: item.message.text,
			html: item.message.html ?? null,
			status: 'pending',
			attempts: 0,
			maxAttempts: this.maxAttempts,
			nextAttemptAt: now,
			createdAt: now,
			updatedAt: now
		});
		return {
			id: Number(result.insertId),
			kind: item.kind,
			message: { ...item.message },
			attempts: 1,
			maxAttempts: this.maxAttempts,
			nextAttemptAtMs: now.getTime(),
			entityType: item.meta?.entityType ?? null,
			entityId: item.meta?.entityId ?? null
		};
	}

	/** Persist one outbox row. Not scheduled synchronously; the worker polls. */
	async enqueue(
		kind: MailKind,
		message: MailMessage,
		meta: MailEnqueueMeta = {},
		options: MailEnqueueOptions = {}
	): Promise<MailJob> {
		const now = this.clock.now();
		if (options.transaction) {
			return this.insertOne(options.transaction, { kind, message, meta }, now);
		}
		let job!: MailJob;
		await this.db.transaction(async (tx) => {
			job = await this.insertOne(tx, { kind, message, meta }, now);
		});
		return job;
	}

	/**
	 * Persist all rows atomically. With an explicit transaction the inserts run
	 * on that handle (invisible to other connections until it commits);
	 * otherwise they are wrapped in one DB transaction of their own.
	 */
	async enqueueMany(
		items: MailEnqueueItem[],
		options: MailEnqueueOptions = {}
	): Promise<MailJob[]> {
		if (items.length === 0) return [];
		const now = this.clock.now();
		if (options.transaction) {
			const jobs: MailJob[] = [];
			for (const item of items) {
				jobs.push(await this.insertOne(options.transaction, item, now));
			}
			return jobs;
		}
		const jobs: MailJob[] = [];
		await this.db.transaction(async (tx) => {
			for (const item of items) {
				jobs.push(await this.insertOne(tx, item, now));
			}
		});
		return jobs;
	}

	async pendingCount(): Promise<number> {
		const [row] = await this.workerDb
			.select({ value: count() })
			.from(mailOutbox)
			.where(eq(mailOutbox.status, 'pending'));
		return Number(row?.value ?? 0);
	}

	getStats(): MailWorkerStats {
		return {
			workerId: this.workerId,
			polls: this.pollCount,
			batchSize: this.batchSize,
			workerPollMs: this.workerPollMs,
			leaseMs: this.leaseMs
		};
	}

	/** Resolves when all currently scheduled processing calls settle. */
	async flush(): Promise<void> {
		await this.chain;
	}

	/** Claim and attempt every due outbox row once. */
	processDue(): Promise<MailQueueProcessSummary> {
		const result: MailQueueProcessSummary = { processed: 0, sent: 0, retried: 0, dead: 0 };
		const run = async () => {
			result.processed = 0;
			result.sent = 0;
			result.retried = 0;
			result.dead = 0;
			await this.runDue(result);
		};
		const next = this.chain.then(run, run);
		this.chain = next.catch(() => undefined);
		return next.then(() => result);
	}

	/** Delete terminal rows older than the retention window. */
	async cleanupTerminal(retentionDays = DEFAULT_RETENTION_DAYS): Promise<number> {
		const cutoff = new Date(
			this.clock.now().getTime() - Math.max(0, retentionDays) * 86_400_000
		);
		const [result] = await this.workerDb
			.delete(mailOutbox)
			.where(
				and(
					inArray(mailOutbox.status, ['delivered', 'dead']),
					lte(mailOutbox.updatedAt, cutoff)
				)
			);
		return Number(result.affectedRows ?? 0);
	}

	close(): void {
		this.closed = true;
		if (this.pollCancel) {
			this.pollCancel();
			this.pollCancel = null;
		}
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
			await this.processDue();
		} catch {
			// A transient DB poll error must not kill the polling loop.
		} finally {
			if (!this.closed) this.schedulePoll();
		}
	}

	private async claimDue(now: Date, nowMs: number): Promise<MailJob[]> {
		const leaseUntil = new Date(nowMs + this.leaseMs);
		const rows = await this.workerDb.transaction(async (tx) => {
			const eligible = await tx
				.select()
				.from(mailOutbox)
				.where(
					and(
						eq(mailOutbox.status, 'pending'),
						lte(mailOutbox.nextAttemptAt, now),
						or(isNull(mailOutbox.lockedUntil), lte(mailOutbox.lockedUntil, now))
					)
				)
				.orderBy(asc(mailOutbox.nextAttemptAt), asc(mailOutbox.id))
				.limit(this.batchSize)
				.for('update', { skipLocked: true });
			if (eligible.length === 0) return [];
			const ids = eligible.map((row) => row.id);
			await tx
				.update(mailOutbox)
				.set({ lockedBy: this.workerId, lockedUntil: leaseUntil, updatedAt: now })
				.where(and(inArray(mailOutbox.id, ids), eq(mailOutbox.status, 'pending')));
			return eligible;
		});
		return rows.map(toJob);
	}

	private async markDelivered(id: number, now: Date, attempts: number): Promise<void> {
		await this.workerDb
			.update(mailOutbox)
			.set({
				status: 'delivered',
				attempts,
				lastAttemptAt: now,
				deliveredAt: now,
				lockedBy: null,
				lockedUntil: null,
				recipient: '',
				subject: '',
				body: '',
				html: null,
				redactedAt: now,
				lastErrorCode: null,
				lastResponseCode: null,
				updatedAt: now
			})
			.where(
				and(
					eq(mailOutbox.id, id),
					eq(mailOutbox.status, 'pending'),
					eq(mailOutbox.lockedBy, this.workerId)
				)
			);
	}

	private async markRetry(
		id: number,
		now: Date,
		nextAttemptAt: Date,
		attempts: number,
		info: SanitizedMailError
	): Promise<void> {
		await this.workerDb
			.update(mailOutbox)
			.set({
				attempts,
				lastAttemptAt: now,
				nextAttemptAt,
				lockedBy: null,
				lockedUntil: null,
				lastErrorCode: info.errorCode,
				lastResponseCode: info.responseCode,
				updatedAt: now
			})
			.where(
				and(
					eq(mailOutbox.id, id),
					eq(mailOutbox.status, 'pending'),
					eq(mailOutbox.lockedBy, this.workerId)
				)
			);
	}

	private async markDead(
		id: number,
		now: Date,
		attempts: number,
		info: SanitizedMailError
	): Promise<void> {
		await this.workerDb
			.update(mailOutbox)
			.set({
				status: 'dead',
				attempts,
				lastAttemptAt: now,
				deadAt: now,
				lockedBy: null,
				lockedUntil: null,
				recipient: '',
				subject: '',
				body: '',
				html: null,
				redactedAt: now,
				lastErrorCode: info.errorCode,
				lastResponseCode: info.responseCode,
				updatedAt: now
			})
			.where(
				and(
					eq(mailOutbox.id, id),
					eq(mailOutbox.status, 'pending'),
					eq(mailOutbox.lockedBy, this.workerId)
				)
			);
	}

	private async runDue(summary: MailQueueProcessSummary): Promise<void> {
		this.pollCount += 1;
		const now = this.clock.now();
		const claimed = await this.claimDue(now, now.getTime());
		for (const job of claimed) {
			summary.processed += 1;
			try {
				await this.deliver(job);
				await this.markDelivered(job.id, now, job.attempts);
				summary.sent += 1;
				this.logger.log({
					event: 'mail.sent',
					kind: job.kind,
					attempt: job.attempts,
					maxAttempts: job.maxAttempts
				});
			} catch (error) {
				if (error instanceof ConfigError && error.code === 'mail.smtp_not_configured') {
					const info: SanitizedMailError = {
						errorName: 'ConfigError',
						errorCode: 'mail.smtp_not_configured',
						responseCode: null,
						command: null
					};
					await this.markDead(job.id, now, job.attempts, info);
					summary.dead += 1;
					this.logger.log({
						event: 'mail.skipped',
						kind: job.kind,
						attempt: job.attempts,
						reason: 'unconfigured'
					});
					await this.notifyFailure(job, info, false);
					continue;
				}

				const info = sanitizeMailError(error);
				if (job.attempts >= job.maxAttempts) {
					await this.markDead(job.id, now, job.attempts, info);
					summary.dead += 1;
					this.logger.log({
						event: 'mail.failed',
						kind: job.kind,
						attempt: job.attempts,
						maxAttempts: job.maxAttempts,
						willRetry: false,
						...info
					});
					await this.notifyFailure(job, info, false);
					continue;
				}

				const delay = computeBackoffMs(this.retryBaseMs, this.maxRetryDelayMs, job.attempts);
				const nextAt = new Date(now.getTime() + delay);
				await this.markRetry(job.id, now, nextAt, job.attempts, info);
				summary.retried += 1;
				this.logger.log({
					event: 'mail.failed',
					kind: job.kind,
					attempt: job.attempts,
					maxAttempts: job.maxAttempts,
					willRetry: true,
					...info
				});
				await this.notifyFailure(job, info, true);
			}
		}
	}

	private async notifyFailure(
		job: MailJob,
		error: SanitizedMailError,
		willRetry: boolean
	): Promise<void> {
		if (!this.onFailure) return;
		try {
			await this.onFailure(job, error, willRetry);
		} catch {
			// Audit failures must never break the queue or loop back into mail.
		}
	}
}
