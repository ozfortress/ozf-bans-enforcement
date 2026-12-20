/**
 * SMTP mail service: configuration status, direct sends (password reset and
 * admin test email), queued staff notifications, and sanitized failure
 * recording. Nothing in this module logs secrets, reset tokens, recipients,
 * or message bodies.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
	SYSTEM_ACTOR,
	authorizeOrDeny,
	defaultClock,
	writeAudit,
	type Actor,
	type AuditSink,
	type Authorizer,
	type Clock
} from '../audit';
import type { AppDatabase } from '../database';
import { admins } from '../db/schema';
import { eq } from 'drizzle-orm';
import { ConfigError } from '../errors';
import type { PasswordResetMailInput } from '../auth/auth-service';
import { SettingsService, type SettingsEnv } from '../settings/service';
import { loadSmtpConfig } from './config';
import {
	consoleMailLogger,
	sanitizeMailError,
	type MailLogger,
	type SanitizedMailError
} from './logging';
import {
	resolveProtestNotificationRecipients,
	resolveSubmissionNotificationRecipients
} from './notifications';
import {
	MailQueue,
	type MailEnqueueOptions,
	type MailJob,
	type MailQueueScheduler
} from './queue';
import { SmtpMailTransport } from './transport';
import {
	buildPasswordResetMessage,
	buildProtestNotificationMessage,
	buildSubmissionNotificationMessage,
	buildTestMessage,
	isValidEmail,
	type ProtestNotificationInput,
	type SubmissionNotificationInput
} from './templates';
import type { MailDeliveryResult, MailKind, MailMessage, MailStatus, MailTransport, NotificationResult } from './types';

export interface MailServiceOptions {
	clock?: Clock;
	env?: SettingsEnv;
	logger?: MailLogger;
	audit?: AuditSink;
	authorize?: Authorizer;
	transport?: MailTransport;
	scheduler?: MailQueueScheduler;
	workerDb?: AppDatabase;
	workerPollMs?: number;
	leaseMs?: number;
	batchSize?: number;
	workerId?: string;
	autoStart?: boolean;
	maxAttempts?: number;
	retryBaseMs?: number;
	maxRetryDelayMs?: number;
	baseUrl?: string;
	siteTitle?: string;
}

export interface TestEmailInput {
	to?: string;
}

/**
 * Tracks the active transaction for a database handle so notification calls
 * made inside `db.transaction(...)` automatically enqueue on that transaction
 * even when the caller omits the explicit `{ transaction: tx }` option.
 * Rows then stay invisible to the polling worker until the transaction commits.
 */
const activeMailTransaction = new AsyncLocalStorage<AppDatabase>();
const patchedDatabases = new WeakSet<object>();

interface TransactionCapable {
	transaction: (...args: unknown[]) => unknown;
}

function installTransactionContext(db: AppDatabase): void {
	if (patchedDatabases.has(db)) return;
	const target = db as unknown as Partial<TransactionCapable>;
	const original = target.transaction;
	if (typeof original !== 'function') return;
	patchedDatabases.add(db);
	const wrapped = function (this: unknown, ...args: unknown[]): unknown {
		const callback = args[0];
		if (typeof callback !== 'function') return original.apply(this, args);
		const wrappedCallback = (tx: AppDatabase) =>
			activeMailTransaction.run(tx, () => (callback as (tx: AppDatabase) => unknown)(tx));
		return original.apply(this, [wrappedCallback, ...args.slice(1)]);
	};
	target.transaction = wrapped as TransactionCapable['transaction'];
}

export function getActiveMailTransaction(): AppDatabase | undefined {
	return activeMailTransaction.getStore();
}

function safeErrorFields(error: unknown): { errorCode: string | null; responseCode: number | null } {
	if (error instanceof ConfigError) {
		const code = error.details?.errorCode;
		const responseCode = error.details?.responseCode;
		return {
			errorCode: typeof code === 'string' ? code : error.code,
			responseCode: typeof responseCode === 'number' ? responseCode : null
		};
	}
	const info = sanitizeMailError(error);
	return { errorCode: info.errorCode, responseCode: info.responseCode };
}

export class MailService {
	readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly env: SettingsEnv;
	private readonly logger: MailLogger;
	private readonly audit?: AuditSink;
	private readonly authorize?: Authorizer;
	private readonly transport?: MailTransport;
	private readonly baseUrlOverride?: string;
	private readonly siteTitleOverride?: string;
	private readonly queue: MailQueue;

	constructor(db: AppDatabase, options: MailServiceOptions = {}) {
		this.db = db;
		installTransactionContext(db);
		this.clock = options.clock ?? defaultClock();
		this.env = options.env ?? process.env;
		this.logger = options.logger ?? consoleMailLogger;
		this.audit = options.audit;
		this.authorize = options.authorize;
		this.transport = options.transport;
		this.baseUrlOverride = options.baseUrl;
		this.siteTitleOverride = options.siteTitle;
		this.queue = new MailQueue({
			db: this.db,
			workerDb: options.workerDb,
			clock: this.clock,
			logger: this.logger,
			scheduler: options.scheduler,
			workerPollMs: options.workerPollMs,
			leaseMs: options.leaseMs,
			batchSize: options.batchSize,
			workerId: options.workerId,
			autoStart: options.autoStart,
			maxAttempts: options.maxAttempts,
			retryBaseMs: options.retryBaseMs,
			maxRetryDelayMs: options.maxRetryDelayMs,
			deliver: (job) => this.deliverTransport(job.kind, job.message),
			onFailure: (job, error, willRetry) => this.recordQueueFailure(job, error, willRetry)
		});
	}

	/** Safe availability snapshot for UI disabled states (no credentials). */
	async getStatus(db: AppDatabase = this.db): Promise<MailStatus> {
		const config = await loadSmtpConfig(db, { clock: this.clock, env: this.env });
		return config.configured
			? { configured: true, reason: null }
			: { configured: false, reason: 'smtp_unconfigured' };
	}

	getQueue(): MailQueue {
		return this.queue;
	}

	async pendingMailCount(): Promise<number> {
		return this.queue.pendingCount();
	}

	async flush(): Promise<void> {
		await this.queue.flush();
	}

	async cleanupOutbox(retentionDays?: number): Promise<number> {
		return this.queue.cleanupTerminal(retentionDays);
	}

	close(): void {
		this.queue.close();
	}

	private async loadSiteTitle(db: AppDatabase = this.db): Promise<string> {
		if (this.siteTitleOverride !== undefined) return this.siteTitleOverride;
		try {
			const service = new SettingsService(db, { clock: this.clock, env: this.env });
			return await service.get('site.title');
		} catch {
			return 'ozfortress bans';
		}
	}

	private getBaseUrl(): string {
		const raw =
			this.baseUrlOverride ?? this.env.PUBLIC_BASE_URL ?? this.env.ORIGIN ?? 'http://localhost:5173';
		return raw.replace(/\/+$/, '');
	}

	private async deliverTransport(kind: MailKind, message: MailMessage): Promise<MailDeliveryResult> {
		if (!isValidEmail(message.to)) {
			throw new ConfigError('mail.invalid_recipient', 'Email recipient is invalid.', {
				status: 400
			});
		}
		const config = await loadSmtpConfig(this.db, { clock: this.clock, env: this.env });
		if (!config.configured) {
			throw new ConfigError('mail.smtp_not_configured', 'Email delivery is not configured.', {
				status: 409
			});
		}
		const transport = this.transport ?? new SmtpMailTransport(config);
		return transport.send(message);
	}

	private async sendTracked(kind: MailKind, message: MailMessage): Promise<MailDeliveryResult> {
		try {
			const result = await this.deliverTransport(kind, message);
			this.logger.log({ event: 'mail.sent', kind, attempt: 1 });
			return result;
		} catch (error) {
			if (error instanceof ConfigError && error.code === 'mail.smtp_not_configured') {
				this.logger.log({ event: 'mail.skipped', kind, attempt: 1, reason: 'unconfigured' });
				throw error;
			}
			if (error instanceof ConfigError && error.code === 'mail.invalid_recipient') {
				this.logger.log({
					event: 'mail.failed',
					kind,
					attempt: 1,
					willRetry: false,
					errorName: 'ConfigError',
					errorCode: 'mail.invalid_recipient',
					responseCode: null,
					command: null
				});
				throw error;
			}
			const info = sanitizeMailError(error);
			this.logger.log({
				event: 'mail.failed',
				kind,
				attempt: 1,
				willRetry: false,
				...info
			});
			throw new ConfigError('mail.send_failed', 'Email could not be sent.', {
				status: 502,
				details: { errorCode: info.errorCode, responseCode: info.responseCode }
			});
		}
	}

	private async recordAudit(event: {
		actor: Actor;
		action: string;
		severity: 'info' | 'warning' | 'error' | 'security';
		entityType: 'submission' | 'protest' | 'system';
		entityId: number | null;
		message: string;
		metadata?: Record<string, unknown>;
	}): Promise<void> {
		try {
			await writeAudit(this.db, this.audit, {
				actor: event.actor,
				action: event.action,
				severity: event.severity,
				entityType: event.entityType,
				entityId: event.entityId,
				message: event.message,
				metadata: event.metadata,
				at: this.clock.now()
			});
		} catch {
			// Audit persistence must not break mail flows or hide mail errors.
		}
	}

	private async recordQueueFailure(
		job: MailJob,
		error: SanitizedMailError,
		willRetry: boolean
	): Promise<void> {
		const entityType =
			job.kind === 'submission_notification'
				? 'submission'
				: job.kind === 'protest_notification'
					? 'protest'
					: 'system';
		await this.recordAudit({
			actor: SYSTEM_ACTOR,
			action: willRetry ? 'mail.notification.retry' : 'mail.notification.failed',
			severity: willRetry ? 'warning' : 'error',
			entityType,
			entityId: null,
			message: willRetry
				? `Mail notification retry scheduled (${job.kind})`
				: `Mail notification failed permanently (${job.kind})`,
			metadata: {
				kind: job.kind,
				attempts: job.attempts,
				maxAttempts: job.maxAttempts,
				willRetry,
				errorCode: error.errorCode,
				responseCode: error.responseCode
			}
		});
	}

	/** Send the lost-password email through the configured SMTP transport. */
	async sendPasswordReset(input: PasswordResetMailInput): Promise<void> {
		const siteTitle = await this.loadSiteTitle();
		const message = buildPasswordResetMessage(
			{
				to: input.to,
				username: input.username,
				token: input.token,
				resetUrl: input.resetUrl,
				expiresAt: input.expiresAt
			},
			{ siteTitle }
		);
		await this.sendTracked('password_reset', message);
	}

	/**
	 * Admin test-email action. Requires `settings.manage`, validates the
	 * recipient, reports a clear disabled error when SMTP is unconfigured, and
	 * records audit rows without recipient addresses or credentials.
	 */
	async sendTestEmail(
		actor: Actor,
		input: TestEmailInput = {}
	): Promise<{ sent: true }> {
		await authorizeOrDeny(
			this.db,
			{ actor, clock: this.clock, audit: this.audit, authorize: this.authorize },
			'settings.manage',
			'mail.test_email',
			'system',
			null,
			{}
		);

		let to = typeof input.to === 'string' ? input.to.trim() : '';
		if (!to) {
			if (actor.adminId === null || actor.adminId === undefined) {
				throw new ConfigError('mail.recipient_required', 'Enter a recipient email address.', {
					status: 400
				});
			}
			const [admin] = await this.db
				.select({ email: admins.email })
				.from(admins)
				.where(eq(admins.id, actor.adminId))
				.limit(1);
			to = admin?.email?.trim() ?? '';
			if (!to) {
				throw new ConfigError('mail.recipient_required', 'Enter a recipient email address.', {
					status: 400
				});
			}
		}
		if (!isValidEmail(to)) {
			throw new ConfigError('mail.invalid_email', 'Enter a valid email address.', {
				status: 400
			});
		}

		const status = await this.getStatus();
		if (!status.configured) {
			this.logger.log({ event: 'mail.skipped', kind: 'test', attempt: 1, reason: 'unconfigured' });
			await this.recordAudit({
				actor,
				action: 'mail.test_email.disabled',
				severity: 'warning',
				entityType: 'system',
				entityId: null,
				message: 'Test email requested while SMTP is not configured'
			});
			throw new ConfigError('mail.smtp_not_configured', 'Email delivery is not configured.', {
				status: 409
			});
		}

		const siteTitle = await this.loadSiteTitle();
		try {
			await this.sendTracked('test', buildTestMessage(to, { siteTitle }));
		} catch (error) {
			if (error instanceof ConfigError && error.code === 'mail.smtp_not_configured') {
				throw error;
			}
			const fields = safeErrorFields(error);
			await this.recordAudit({
				actor,
				action: 'mail.test_email.failed',
				severity: 'error',
				entityType: 'system',
				entityId: null,
				message: 'Test email failed to send',
				metadata: { kind: 'test', errorCode: fields.errorCode, responseCode: fields.responseCode }
			});
			throw new ConfigError('mail.send_failed', 'Test email could not be sent. Check SMTP settings.', {
				status: 502,
				details: fields
			});
		}

		await this.recordAudit({
			actor,
			action: 'mail.test_email.sent',
			severity: 'info',
			entityType: 'system',
			entityId: null,
			message: 'Test email sent',
			metadata: { kind: 'test' }
		});
		return { sent: true };
	}

	/**
	 * Queue staff notifications for a new submission. Never throws: a mail
	 * lookup or configuration problem returns a skipped result and is recorded
	 * without recipient details. Call after the submission transaction commits.
	 */
	async notifySubmissionCreated(
		input: SubmissionNotificationInput,
		options: MailEnqueueOptions = {}
	): Promise<NotificationResult> {
		const tx = options.transaction ?? getActiveMailTransaction();
		const db = tx ?? this.db;
		try {
			const status = await this.getStatus(db);
			if (!status.configured) {
				this.logger.log({
					event: 'mail.skipped',
					kind: 'submission_notification',
					reason: 'unconfigured'
				});
				await this.recordAudit({
					actor: SYSTEM_ACTOR,
					action: 'mail.notification.skipped',
					severity: 'info',
					entityType: 'submission',
					entityId: input.id,
					message: 'Submission notification skipped: SMTP is not configured',
					metadata: { kind: 'submission_notification', reason: 'smtp_unconfigured' }
				});
				return { queued: 0, skipped: 'smtp_unconfigured' };
			}

			const recipients = await resolveSubmissionNotificationRecipients(db);
			if (recipients.length === 0) {
				this.logger.log({
					event: 'mail.skipped',
					kind: 'submission_notification',
					reason: 'no_recipients'
				});
				await this.recordAudit({
					actor: SYSTEM_ACTOR,
					action: 'mail.notification.skipped',
					severity: 'info',
					entityType: 'submission',
					entityId: input.id,
					message: 'Submission notification skipped: no eligible recipients',
					metadata: { kind: 'submission_notification', reason: 'no_recipients' }
				});
				return { queued: 0, skipped: 'no_recipients' };
			}

			const siteTitle = await this.loadSiteTitle(db);
			const baseUrl = this.getBaseUrl();
			const jobs = await this.queue.enqueueMany(
				recipients.map((recipient) => ({
					kind: 'submission_notification' as const,
					message: buildSubmissionNotificationMessage(recipient.email, input, { siteTitle, baseUrl }),
					meta: { entityType: 'submission', entityId: input.id }
				})),
				{ transaction: tx }
			);
			return { queued: jobs.length, skipped: null };
		} catch (error) {
			const info = sanitizeMailError(error);
			this.logger.log({
				event: 'mail.failed',
				kind: 'submission_notification',
				attempt: 1,
				willRetry: false,
				...info
			});
			await this.recordAudit({
				actor: SYSTEM_ACTOR,
				action: 'mail.notification.skipped',
				severity: 'error',
				entityType: 'submission',
				entityId: input.id,
				message: 'Submission notification skipped: recipient lookup failed',
				metadata: { kind: 'submission_notification', reason: 'lookup_failed' }
			});
			return { queued: 0, skipped: 'lookup_failed' };
		}
	}

	/**
	 * Queue staff notifications for a new protest. Respects
	 * `protest.emailonlyinvolved` and admin notification capabilities. Never
	 * throws; call after the protest transaction commits.
	 */
	async notifyProtestCreated(
		input: ProtestNotificationInput,
		options: MailEnqueueOptions = {}
	): Promise<NotificationResult> {
		const tx = options.transaction ?? getActiveMailTransaction();
		const db = tx ?? this.db;
		try {
			const status = await this.getStatus(db);
			if (!status.configured) {
				this.logger.log({
					event: 'mail.skipped',
					kind: 'protest_notification',
					reason: 'unconfigured'
				});
				await this.recordAudit({
					actor: SYSTEM_ACTOR,
					action: 'mail.notification.skipped',
					severity: 'info',
					entityType: 'protest',
					entityId: input.id,
					message: 'Protest notification skipped: SMTP is not configured',
					metadata: { kind: 'protest_notification', reason: 'smtp_unconfigured' }
				});
				return { queued: 0, skipped: 'smtp_unconfigured' };
			}

			const settings = new SettingsService(db, { clock: this.clock, env: this.env });
			const emailOnlyInvolved = await settings.get('protest.emailonlyinvolved');
			const recipients = await resolveProtestNotificationRecipients(db, {
				banAdminId: input.banAdminId ?? null,
				emailOnlyInvolved
			});
			if (recipients.length === 0) {
				this.logger.log({
					event: 'mail.skipped',
					kind: 'protest_notification',
					reason: 'no_recipients'
				});
				await this.recordAudit({
					actor: SYSTEM_ACTOR,
					action: 'mail.notification.skipped',
					severity: 'info',
					entityType: 'protest',
					entityId: input.id,
					message: 'Protest notification skipped: no eligible recipients',
					metadata: { kind: 'protest_notification', reason: 'no_recipients' }
				});
				return { queued: 0, skipped: 'no_recipients' };
			}

			const siteTitle = await this.loadSiteTitle(db);
			const baseUrl = this.getBaseUrl();
			const jobs = await this.queue.enqueueMany(
				recipients.map((recipient) => ({
					kind: 'protest_notification' as const,
					message: buildProtestNotificationMessage(recipient.email, input, { siteTitle, baseUrl }),
					meta: { entityType: 'protest', entityId: input.id }
				})),
				{ transaction: tx }
			);
			return { queued: jobs.length, skipped: null };
		} catch (error) {
			const info = sanitizeMailError(error);
			this.logger.log({
				event: 'mail.failed',
				kind: 'protest_notification',
				attempt: 1,
				willRetry: false,
				...info
			});
			await this.recordAudit({
				actor: SYSTEM_ACTOR,
				action: 'mail.notification.skipped',
				severity: 'error',
				entityType: 'protest',
				entityId: input.id,
				message: 'Protest notification skipped: recipient lookup failed',
				metadata: { kind: 'protest_notification', reason: 'lookup_failed' }
			});
			return { queued: 0, skipped: 'lookup_failed' };
		}
	}
}
