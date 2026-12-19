/**
 * Job-safe mail queue for non-critical messages (admin notifications).
 *
 * Sending is never performed synchronously by `enqueue`: work is scheduled
 * through an injectable scheduler so a caller can finish its DB transaction
 * and commit before any SMTP I/O begins. Failures are retried with
 * clock-driven exponential backoff and recorded through redacted log events
 * and audit callbacks; after `maxAttempts` the job is dead-lettered.
 *
 * The queue is intentionally in-process (no schema change in T9). Password
 * reset and test mail are awaited directly instead of queued.
 */

import type { Clock } from '../audit';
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
		// Do not keep the Node process alive solely for a queued mail retry.
		handle.unref?.();
		return () => clearTimeout(handle);
	}
};

export interface MailJob {
	id: number;
	kind: MailKind;
	message: MailMessage;
	attempts: number;
	maxAttempts: number;
	nextAttemptAtMs: number;
}

export interface MailQueueProcessSummary {
	processed: number;
	sent: number;
	retried: number;
	dead: number;
}

export type MailFailureHook = (
	job: MailJob,
	error: SanitizedMailError,
	willRetry: boolean
) => void | Promise<void>;

export interface MailQueueOptions {
	clock: Clock;
	logger: MailLogger;
	deliver: (job: MailJob) => Promise<MailDeliveryResult>;
	scheduler?: MailQueueScheduler;
	maxAttempts?: number;
	retryBaseMs?: number;
	maxRetryDelayMs?: number;
	onFailure?: MailFailureHook;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 60_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 15 * 60_000;

function backoffMs(baseMs: number, maxMs: number, attempts: number): number {
	const exponent = Math.max(0, attempts - 1);
	const delay = baseMs * 2 ** exponent;
	return Math.min(Number.isFinite(delay) ? delay : maxMs, maxMs);
}

export class MailQueue {
	private readonly clock: Clock;
	private readonly logger: MailLogger;
	private readonly deliver: (job: MailJob) => Promise<MailDeliveryResult>;
	private readonly scheduler: MailQueueScheduler;
	private readonly maxAttempts: number;
	private readonly retryBaseMs: number;
	private readonly maxRetryDelayMs: number;
	private readonly onFailure?: MailFailureHook;

	private readonly pending = new Map<number, MailJob>();
	private nextId = 1;
	private chain: Promise<void> = Promise.resolve();
	private timerCancel: (() => void) | null = null;
	private timerDueAtMs: number | null = null;

	constructor(options: MailQueueOptions) {
		this.clock = options.clock;
		this.logger = options.logger;
		this.deliver = options.deliver;
		this.scheduler = options.scheduler ?? timerMailScheduler;
		this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
		this.retryBaseMs = Math.max(1, options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS);
		this.maxRetryDelayMs = Math.max(this.retryBaseMs, options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS);
		this.onFailure = options.onFailure;
	}

	/** Queue a message; delivery starts only after the scheduler runs. */
	enqueue(kind: MailKind, message: MailMessage): MailJob {
		const job: MailJob = {
			id: this.nextId++,
			kind,
			message: { ...message },
			attempts: 0,
			maxAttempts: this.maxAttempts,
			nextAttemptAtMs: this.clock.now().getTime()
		};
		this.pending.set(job.id, job);
		this.scheduleWake(job.nextAttemptAtMs);
		return { ...job };
	}

	pendingCount(): number {
		return this.pending.size;
	}

	/** Resolves when all currently scheduled processing calls settle. */
	async flush(): Promise<void> {
		await this.chain;
	}

	/** Attempt every pending job that is due at the injected clock's now. */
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

	/** Drop scheduled timers (tests and graceful shutdown). */
	close(): void {
		this.cancelTimer();
		this.pending.clear();
	}

	private cancelTimer(): void {
		if (this.timerCancel) {
			this.timerCancel();
			this.timerCancel = null;
		}
		this.timerDueAtMs = null;
	}

	private scheduleWake(atMs: number): void {
		if (this.timerCancel && this.timerDueAtMs !== null && this.timerDueAtMs <= atMs) return;
		this.cancelTimer();
		const delay = Math.max(0, atMs - this.clock.now().getTime());
		this.timerDueAtMs = atMs;
		this.timerCancel = this.scheduler.schedule(delay, () => {
			this.timerCancel = null;
			this.timerDueAtMs = null;
			void this.processDue().catch(() => undefined);
		});
	}

	private async runDue(summary: MailQueueProcessSummary): Promise<void> {
		const nowMs = this.clock.now().getTime();
		// A fired timer may still be recorded by a manual scheduler when tests
		// call processDue() directly; clear any due timer so the next failure
		// schedules a fresh retry wake.
		if (this.timerCancel && this.timerDueAtMs !== null && this.timerDueAtMs <= nowMs) {
			this.cancelTimer();
		}
		const due = [...this.pending.values()]
			.filter((job) => job.nextAttemptAtMs <= nowMs)
			.sort((a, b) => a.nextAttemptAtMs - b.nextAttemptAtMs || a.id - b.id);

		for (const job of due) {
			if (!this.pending.has(job.id)) continue;
			job.attempts += 1;
			summary.processed += 1;
			try {
				await this.deliver(job);
				this.pending.delete(job.id);
				summary.sent += 1;
				this.logger.log({
					event: 'mail.sent',
					kind: job.kind,
					attempt: job.attempts,
					maxAttempts: job.maxAttempts
				});
			} catch (error) {
				if (error instanceof ConfigError && error.code === 'mail.smtp_not_configured') {
					this.pending.delete(job.id);
					summary.dead += 1;
					this.logger.log({
						event: 'mail.skipped',
						kind: job.kind,
						attempt: job.attempts,
						reason: 'unconfigured'
					});
					await this.notifyFailure(
						job,
						{
							errorName: 'ConfigError',
							errorCode: 'mail.smtp_not_configured',
							responseCode: null,
							command: null
						},
						false
					);
					continue;
				}

				const info = sanitizeMailError(error);
				if (job.attempts >= job.maxAttempts) {
					this.pending.delete(job.id);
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

				const delay = backoffMs(this.retryBaseMs, this.maxRetryDelayMs, job.attempts);
				job.nextAttemptAtMs = nowMs + delay;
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
				this.scheduleWake(job.nextAttemptAtMs);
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
