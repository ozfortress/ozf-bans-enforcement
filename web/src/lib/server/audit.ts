import { auditLog } from './db/schema';
import type { AppDatabase } from './database';
import { ConfigError } from './errors';

/** Injectable UTC clock contract (tests pass the shared FakeClock). */
export interface Clock {
	now(): Date;
}

export type AuditSeverity = 'debug' | 'info' | 'warning' | 'error' | 'security';
export type AuditEntityType =
	| 'setting'
	| 'ban_reason'
	| 'duration_preset'
	| 'settings'
	| 'ban'
	| 'comm'
	| 'admin'
	| 'group'
	| 'submission'
	| 'protest'
	| 'player_note'
	| 'comment'
	| 'demo'
	| 'webhook'
	| 'audit'
	| 'discord_delivery'
	| 'system';

/**
 * Actor shape supplied by the session/auth layer once T6 exists. Until then
 * callers (and tests) pass the actor directly; `authorize` can be injected to
 * replace the built-in capability check with the auth service.
 */
export interface Actor {
	adminId: number | null;
	adminName?: string | null;
	capabilities?: readonly string[];
	isOwner?: boolean;
}

export const SYSTEM_ACTOR: Actor = {
	adminId: null,
	adminName: 'system',
	capabilities: [],
	isOwner: true
};

export type Authorizer = (actor: Actor, capability: string) => boolean | Promise<boolean>;

export interface AuditEvent {
	actor: Actor;
	action: string;
	severity: AuditSeverity;
	entityType: AuditEntityType;
	entityId: number | null;
	message: string;
	metadata?: Record<string, unknown>;
	at: Date;
}

/** Optional sink replacing the default `audit_log` table insert. */
export type AuditSink = (event: AuditEvent) => void | Promise<void>;

export interface MutationOptions {
	actor: Actor;
	clock?: Clock;
	audit?: AuditSink;
	authorize?: Authorizer;
}

export function actorHasCapability(actor: Actor, capability: string): boolean {
	if (actor.isOwner === true) return true;
	return Array.isArray(actor.capabilities) && actor.capabilities.includes(capability);
}

export function defaultClock(): Clock {
	return { now: () => new Date() };
}

export async function writeAudit(
	db: AppDatabase,
	sink: AuditSink | undefined,
	event: AuditEvent
): Promise<void> {
	if (sink) {
		await sink(event);
		return;
	}
	await db.insert(auditLog).values({
		actorAdminId: event.actor.adminId,
		actorName: event.actor.adminName ?? null,
		severity: event.severity,
		action: event.action,
		entityType: event.entityType,
		entityId: event.entityId,
		message: event.message,
		metadata: event.metadata ?? null,
		createdAt: event.at,
		updatedAt: event.at
	});
}

/**
 * Gate a mutation behind a capability. Denied attempts are audited before the
 * typed `auth.forbidden` error is thrown; nothing is written by the caller.
 */
export async function authorizeOrDeny(
	db: AppDatabase,
	options: MutationOptions,
	capability: string,
	actionBase: string,
	entityType: AuditEntityType,
	entityId: number | null,
	metadata: Record<string, unknown> = {}
): Promise<void> {
	const allowed = options.authorize
		? await options.authorize(options.actor, capability)
		: actorHasCapability(options.actor, capability);
	if (allowed) return;

	const clock = options.clock ?? defaultClock();
	const at = clock.now();
	await writeAudit(db, options.audit, {
		actor: options.actor,
		action: `${actionBase}.denied`,
		severity: 'security',
		entityType,
		entityId,
		message: `Denied ${actionBase}: missing capability ${capability}`,
		metadata: { ...metadata, requiredCapability: capability },
		at
	});
	throw new ConfigError('auth.forbidden', `Missing required capability: ${capability}`, {
		status: 403,
		details: { capability }
	});
}

export function mutationAt(options: { clock?: Clock }): Date {
	return (options.clock ?? defaultClock()).now();
}
