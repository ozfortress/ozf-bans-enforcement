import { and, desc, eq, gte, lte, or, sql } from 'drizzle-orm';
import {
	defaultClock,
	type Actor,
	type AuditSeverity,
	type AuditSink,
	type Clock
} from '../audit';
import type { AppDatabase } from '../database';
import { auditLog, type AuditLogEntry } from '../db/schema';
import { ConfigError } from '../errors';
import { denyWithAudit, parseOptionalPositiveId, parsePositiveId } from './shared';

export const AUDIT_SEARCH_DEFAULT_LIMIT = 50;
export const AUDIT_SEARCH_MAX_LIMIT = 500;
const SEVERITIES: readonly AuditSeverity[] = ['debug', 'info', 'warning', 'error', 'security'];

export interface AuditQueryServiceOptions {
	clock?: Clock;
	audit?: AuditSink;
}

export interface AuditSearchQuery {
	actorAdminId?: number | string | null;
	actorName?: string | null;
	/** Exact action, or a prefix when ending in `*`. */
	action?: string | null;
	entityType?: string | null;
	entityId?: number | string | null;
	severity?: string | null;
	/** Inclusive lower bound on created_at. */
	from?: Date | string | null;
	/** Inclusive upper bound on created_at. */
	to?: Date | string | null;
	/** Case-insensitive substring across message, action, actor name and entity type. */
	text?: string | null;
	limit?: number | string;
	offset?: number | string;
}

export interface AuditSearchResult {
	rows: AuditLogEntry[];
	total: number;
	limit: number;
	offset: number;
	filters: {
		actorAdminId: number | null;
		actorName: string | null;
		action: string | null;
		entityType: string | null;
		entityId: number | null;
		severity: AuditSeverity | null;
		from: Date | null;
		to: Date | null;
		text: string | null;
	};
}

function parseDateFilter(raw: unknown, field: string): Date | null {
	if (raw === undefined || raw === null || raw === '') return null;
	let value: Date | null = null;
	if (raw instanceof Date) value = raw;
	else if (typeof raw === 'string') {
		let text = raw.trim();
		// `datetime-local` inputs omit a zone; treat them as UTC like the label says.
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) text += 'Z';
		value = new Date(text);
	}
	if (!value || Number.isNaN(value.getTime())) {
		throw new ConfigError('audit.invalid_date', `Invalid ${field} date`, {
			status: 400,
			details: { field }
		});
	}
	return value;
}

function optionalText(raw: unknown, maxLength: number): string | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== 'string') {
		throw new ConfigError('audit.invalid_filter', 'Invalid audit filter', { status: 400 });
	}
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	return trimmed.slice(0, maxLength);
}

/**
 * Read-only audit-log query service. Audit rows are append-only: this service
 * exposes no update or delete operation, and every query is owner-only.
 */
export class AuditQueryService {
	readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly auditSink?: AuditSink;

	constructor(db: AppDatabase, options: AuditQueryServiceOptions = {}) {
		this.db = db;
		this.clock = options.clock ?? defaultClock();
		this.auditSink = options.audit;
	}

	private async requireOwner(actor: Actor): Promise<void> {
		if (actor.isOwner === true) return;
		await denyWithAudit(
			this.db,
			{ clock: this.clock, audit: this.auditSink },
			{
				actor,
				actionBase: 'audit.query',
				code: 'auth.owner_required',
				message: 'Only owners can view the audit log',
				entityType: 'audit',
				entityId: null,
				targetName: 'audit_log',
				reason: 'owner_required'
			}
		);
	}

	async searchAuditLog(actor: Actor, query: AuditSearchQuery = {}): Promise<AuditSearchResult> {
		await this.requireOwner(actor);

		const actorAdminId = parseOptionalPositiveId(
			query.actorAdminId,
			'audit.invalid_filter',
			'Invalid actor filter'
		);
		const entityId = parseOptionalPositiveId(
			query.entityId,
			'audit.invalid_filter',
			'Invalid entity filter'
		);
		const actorName = optionalText(query.actorName, 64);
		const action = optionalText(query.action, 128);
		const entityType = optionalText(query.entityType, 32);
		const text = optionalText(query.text, 128);
		const severityRaw = optionalText(query.severity, 16);
		let severity: AuditSeverity | null = null;
		if (severityRaw !== null) {
			if (!SEVERITIES.includes(severityRaw as AuditSeverity)) {
				throw new ConfigError('audit.invalid_filter', 'Invalid severity filter', { status: 400 });
			}
			severity = severityRaw as AuditSeverity;
		}
		const from = parseDateFilter(query.from, 'from');
		const to = parseDateFilter(query.to, 'to');
		if (from && to && from.getTime() > to.getTime()) {
			throw new ConfigError('audit.invalid_date', 'The from date must not be after the to date', {
				status: 400
			});
		}
		const limitRaw =
			query.limit === undefined || query.limit === null || query.limit === ''
				? AUDIT_SEARCH_DEFAULT_LIMIT
				: Number(query.limit);
		const offsetRaw =
			query.offset === undefined || query.offset === null || query.offset === ''
				? 0
				: Number(query.offset);
		if (
			!Number.isInteger(limitRaw) ||
			limitRaw < 1 ||
			limitRaw > AUDIT_SEARCH_MAX_LIMIT ||
			!Number.isInteger(offsetRaw) ||
			offsetRaw < 0
		) {
			throw new ConfigError('audit.invalid_pagination', 'Invalid audit pagination', {
				status: 400
			});
		}

		const conditions = [];
		if (actorAdminId !== undefined) conditions.push(eq(auditLog.actorAdminId, actorAdminId));
		if (actorName !== null) {
			conditions.push(
				sql`LOCATE(LOWER(${actorName}), LOWER(COALESCE(${auditLog.actorName}, ''))) > 0`
			);
		}
		if (action !== null) {
			if (action.endsWith('*')) {
				const prefix = action.slice(0, -1);
				conditions.push(
					sql`LEFT(COALESCE(${auditLog.action}, ''), ${prefix.length}) = ${prefix}`
				);
			} else {
				conditions.push(eq(auditLog.action, action));
			}
		}
		if (entityType !== null) conditions.push(eq(auditLog.entityType, entityType));
		if (entityId !== undefined) conditions.push(eq(auditLog.entityId, entityId));
		if (severity !== null) conditions.push(eq(auditLog.severity, severity));
		if (from) conditions.push(gte(auditLog.createdAt, from));
		if (to) conditions.push(lte(auditLog.createdAt, to));
		if (text !== null) {
			conditions.push(
				or(
					sql`LOCATE(LOWER(${text}), LOWER(COALESCE(${auditLog.message}, ''))) > 0`,
					sql`LOCATE(LOWER(${text}), LOWER(COALESCE(${auditLog.action}, ''))) > 0`,
					sql`LOCATE(LOWER(${text}), LOWER(COALESCE(${auditLog.actorName}, ''))) > 0`,
					sql`LOCATE(LOWER(${text}), LOWER(COALESCE(${auditLog.entityType}, ''))) > 0`
				)!
			);
		}
		const where = conditions.length > 0 ? and(...conditions) : undefined;

		const rows = await this.db
			.select()
			.from(auditLog)
			.where(where)
			.orderBy(desc(auditLog.createdAt), desc(auditLog.id))
			.limit(limitRaw)
			.offset(offsetRaw);
		const [countRow] = await this.db
			.select({ total: sql<number>`COUNT(*)` })
			.from(auditLog)
			.where(where);
		const total = Number(countRow?.total ?? 0);
		return {
			rows,
			total,
			limit: limitRaw,
			offset: offsetRaw,
			filters: {
				actorAdminId: actorAdminId ?? null,
				actorName,
				action,
				entityType,
				entityId: entityId ?? null,
				severity,
				from,
				to,
				text
			}
		};
	}
}
