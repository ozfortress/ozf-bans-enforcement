import { randomBytes } from 'node:crypto';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import {
	writeAudit,
	type Actor,
	type AuditEntityType,
	type AuditSeverity,
	type AuditSink,
	type Clock
} from '../audit';
import { isAssignableCapability } from '../auth/capabilities';
import type { AppDatabase } from '../database';
import { adminGroupMembers, adminGroups, admins } from '../db/schema';
import { parseSteamId } from '../domain/identity';
import { ConfigError } from '../errors';

export const ADMIN_USERNAME_MAX = 64;
export const ADMIN_EMAIL_MAX = 255;
export const ADMIN_STEAM_MAX = 64;
export const GENERATED_PASSWORD_LENGTH = 20;
export const MIN_GENERATED_PASSWORD_LENGTH = 12;
export const MAX_IMMUNITY = 4_294_967_295;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AdminOperationOptions {
	clock?: Clock;
	audit?: AuditSink;
}

export interface AuditTargetRef {
	type: AuditEntityType;
	id: number | null;
	name?: string | null;
}

/**
 * Structured actor/target metadata attached to every admin audit event so
 * exports can attribute events without parsing free-text messages. Values are
 * identifiers and display names only; never emails, passwords, hashes or
 * tokens.
 */
export function buildAuditMetadata(
	actor: Actor,
	target: AuditTargetRef,
	extra: Record<string, unknown> = {}
): Record<string, unknown> {
	const metadata: Record<string, unknown> = {
		actor: {
			adminId: actor.adminId ?? null,
			adminName: actor.adminName ?? null
		},
		target: {
			type: target.type,
			id: target.id,
			name: target.name ?? null
		},
		...extra
	};
	return metadata;
}

export async function writeAdminAudit(
	db: AppDatabase,
	options: AdminOperationOptions,
	event: {
		actor: Actor;
		action: string;
		severity?: AuditSeverity;
		entityType: AuditEntityType;
		entityId: number | null;
		targetName?: string | null;
		message: string;
		metadata?: Record<string, unknown>;
	}
): Promise<void> {
	const at = (options.clock ?? { now: () => new Date() }).now();
	await writeAudit(db, options.audit, {
		actor: event.actor,
		action: event.action,
		severity: event.severity ?? 'info',
		entityType: event.entityType,
		entityId: event.entityId,
		message: event.message,
		metadata: buildAuditMetadata(
			event.actor,
			{ type: event.entityType, id: event.entityId, name: event.targetName ?? null },
			event.metadata ?? {}
		),
		at
	});
}

export interface DenyAuditInput {
	actor: Actor;
	actionBase: string;
	code: string;
	message: string;
	status?: number;
	severity?: AuditSeverity;
	entityType: AuditEntityType;
	entityId: number | null;
	targetName?: string | null;
	reason?: string;
	requiredCapability?: string;
	metadata?: Record<string, unknown>;
}

/**
 * Append a security audit event for a denied admin/group operation and throw
 * the typed error. Denial audits are written outside transaction handles so
 * a rolled-back mutation never erases the denied attempt.
 */
export async function denyWithAudit(
	db: AppDatabase,
	options: AdminOperationOptions,
	input: DenyAuditInput
): Promise<never> {
	await writeAdminAudit(db, options, {
		actor: input.actor,
		action: `${input.actionBase}.denied`,
		severity: input.severity ?? 'security',
		entityType: input.entityType,
		entityId: input.entityId,
		targetName: input.targetName,
		message: input.message,
		metadata: {
			reason: input.reason ?? input.code,
			...(input.requiredCapability
				? { requiredCapability: input.requiredCapability }
				: {}),
			...(input.metadata ?? {})
		}
	});
	throw new ConfigError(input.code, input.message, {
		status: input.status ?? 403,
		details: {
			reason: input.reason ?? input.code,
			...(input.requiredCapability
				? { capability: input.requiredCapability }
				: {})
		}
	});
}

export function duplicateKeyName(error: unknown): string | null {
	const candidate = error as {
		code?: string;
		errno?: number;
		message?: string;
		sqlMessage?: string;
		cause?: { code?: string; message?: string; sqlMessage?: string };
	};
	const code = candidate?.code ?? candidate?.cause?.code;
	const errno = candidate?.errno;
	if (code !== 'ER_DUP_ENTRY' && errno !== 1062) return null;
	const message = [
		candidate?.sqlMessage,
		candidate?.message,
		candidate?.cause?.sqlMessage,
		candidate?.cause?.message
	]
		.filter((part): part is string => typeof part === 'string')
		.join(' ');
	for (const key of [
		'uq_admins_username',
		'uq_admins_steam_id',
		'uq_admins_email',
		'uq_admins_legacy_id',
		'uq_admin_groups_name',
		'uq_admin_groups_legacy_id',
		'uq_admin_group_members_pair'
	]) {
		if (message.includes(key)) return key;
	}
	return 'duplicate';
}

export function isDuplicateEntryError(error: unknown): boolean {
	return duplicateKeyName(error) !== null;
}

export function assertNoServerAdminFields(
	input: unknown,
	code: 'admin.server_groups_unsupported' | 'group.server_groups_unsupported'
): void {
	if (!input || typeof input !== 'object') return;
	for (const key of Object.keys(input as Record<string, unknown>)) {
		if (/server|srv|sourcemod/i.test(key)) {
			throw new ConfigError(code, 'Server group and SourceMod admin assignment are not supported', {
				status: 400,
				details: { field: key }
			});
		}
	}
}

export function parsePositiveId(
	raw: unknown,
	code: string,
	message: string
): number {
	let value: number;
	if (typeof raw === 'number') value = raw;
	else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) value = Number(raw.trim());
	else {
		throw new ConfigError(code, message, { status: 400 });
	}
	if (!Number.isSafeInteger(value) || value <= 0) {
		throw new ConfigError(code, message, { status: 400 });
	}
	return value;
}

export function parseOptionalPositiveId(
	raw: unknown,
	code: string,
	message: string
): number | undefined {
	if (raw === undefined || raw === null || raw === '') return undefined;
	return parsePositiveId(raw, code, message);
}

export function parseIdList(raw: unknown, code: string, message: string): number[] {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw)) {
		const single = parsePositiveId(raw, code, message);
		return [single];
	}
	const result = new Set<number>();
	for (const value of raw) {
		result.add(parsePositiveId(value, code, message));
	}
	return [...result].sort((a, b) => a - b);
}

export function parseImmunity(raw: unknown): number {
	if (raw === undefined || raw === null || raw === '') return 0;
	const value =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && /^\d+$/.test(raw.trim())
				? Number(raw.trim())
				: Number.NaN;
	if (!Number.isInteger(value) || value < 0 || value > MAX_IMMUNITY) {
		throw new ConfigError('admin.invalid_immunity', 'Immunity must be a non-negative integer', {
			status: 400
		});
	}
	return value;
}

export function normalizeUsername(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new ConfigError('admin.invalid_username', 'A username is required', { status: 400 });
	}
	const username = raw.trim();
	if (
		username.length === 0 ||
		username.length > ADMIN_USERNAME_MAX ||
		/[\u0000-\u001f\u007f']/.test(username)
	) {
		throw new ConfigError(
			'admin.invalid_username',
			'Username must be 1-64 characters and cannot contain control characters or apostrophes',
			{ status: 400 }
		);
	}
	return username;
}

export function normalizeEmail(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new ConfigError('admin.invalid_email', 'A valid email address is required', {
			status: 400
		});
	}
	const email = raw.trim().toLowerCase();
	if (email.length === 0 || email.length > ADMIN_EMAIL_MAX || !EMAIL_PATTERN.test(email)) {
		throw new ConfigError('admin.invalid_email', 'Enter a valid email address', { status: 400 });
	}
	return email;
}

export function normalizeSteamIdForAdmin(
	raw: unknown
): { steamId: string | null; steamIdLegacy: string | null } {
	if (raw === undefined || raw === null) return { steamId: null, steamIdLegacy: null };
	if (typeof raw !== 'string') {
		throw new ConfigError('admin.invalid_steam_id', 'Invalid Steam ID', { status: 400 });
	}
	const trimmed = raw.trim();
	if (trimmed === '') return { steamId: null, steamIdLegacy: null };
	try {
		const parsed = parseSteamId(trimmed);
		return { steamId: parsed.steam64, steamIdLegacy: trimmed.slice(0, ADMIN_STEAM_MAX) };
	} catch {
		throw new ConfigError('admin.invalid_steam_id', 'Enter a valid Steam ID or community ID', {
			status: 400
		});
	}
}

export function validateCapabilitiesForStorage(
	raw: unknown,
	prefix: 'admin' | 'group'
): string[] {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw)) {
		throw new ConfigError(`${prefix}.invalid_capability`, 'Capabilities must be a list', {
			status: 400
		});
	}
	const set = new Set<string>();
	for (const value of raw) {
		if (typeof value !== 'string' || !isAssignableCapability(value.trim())) {
			throw new ConfigError(
				`${prefix}.invalid_capability`,
				'Unknown or non-assignable capability',
				{ status: 400, details: { capability: typeof value === 'string' ? value.slice(0, 64) : null } }
			);
		}
		set.add(value.trim());
	}
	return [...set].sort();
}

export function capabilitiesSubset(needed: readonly string[], available: readonly string[]): boolean {
	const allowed = new Set(available);
	return needed.every((capability) => allowed.has(capability));
}

export function missingCapabilities(
	needed: readonly string[],
	available: readonly string[]
): string[] {
	const allowed = new Set(available);
	return needed.filter((capability) => !allowed.has(capability));
}

const PASSWORD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const PASSWORD_LOWER = 'abcdefghijkmnopqrstuvwxyz';
const PASSWORD_DIGITS = '23456789';
const PASSWORD_SYMBOLS = '!@#$%^&*-_=+';
const PASSWORD_ALPHABET = PASSWORD_UPPER + PASSWORD_LOWER + PASSWORD_DIGITS + PASSWORD_SYMBOLS;

function randomIndex(maxExclusive: number): number {
	if (!Number.isInteger(maxExclusive) || maxExclusive <= 0 || maxExclusive > 256) {
		throw new RangeError('randomIndex bound must be 1-256');
	}
	// Rejection sampling avoids modulo bias.
	const limit = Math.floor(256 / maxExclusive) * maxExclusive;
	for (;;) {
		const byte = randomBytes(1)[0];
		if (byte < limit) return byte % maxExclusive;
	}
}

/** Generate a temporary password suitable for one-time display on admin add. */
export function generateTemporaryPassword(length = GENERATED_PASSWORD_LENGTH): string {
	if (!Number.isInteger(length) || length < MIN_GENERATED_PASSWORD_LENGTH || length > 128) {
		throw new RangeError(`Temporary password length must be ${MIN_GENERATED_PASSWORD_LENGTH}-128`);
	}
	const chars: string[] = [
		PASSWORD_UPPER[randomIndex(PASSWORD_UPPER.length)],
		PASSWORD_LOWER[randomIndex(PASSWORD_LOWER.length)],
		PASSWORD_DIGITS[randomIndex(PASSWORD_DIGITS.length)],
		PASSWORD_SYMBOLS[randomIndex(PASSWORD_SYMBOLS.length)]
	];
	while (chars.length < length) {
		chars.push(PASSWORD_ALPHABET[randomIndex(PASSWORD_ALPHABET.length)]);
	}
	for (let index = chars.length - 1; index > 0; index -= 1) {
		const target = randomIndex(index + 1);
		const swap = chars[index];
		chars[index] = chars[target];
		chars[target] = swap;
	}
	return chars.join('');
}

export function escapeLikePattern(value: string): string {
	return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export async function countActiveOwners(db: AppDatabase): Promise<number> {
	const rows = await db
		.selectDistinct({ id: admins.id })
		.from(admins)
		.leftJoin(adminGroupMembers, eq(adminGroupMembers.adminId, admins.id))
		.leftJoin(adminGroups, eq(adminGroups.id, adminGroupMembers.groupId))
		.where(
			and(
				sql`${admins.isActive} = 1`,
				isNull(admins.removedAt),
				or(sql`${admins.isOwner} = 1`, sql`${adminGroups.isOwner} = 1`)
			)
		);
	return rows.length;
}

/**
 * Serialize owner-sensitive mutations inside a transaction so two concurrent
 * demotions/deletions cannot both observe a surviving owner that the other
 * is removing.
 */
export async function lockAdminsForOwnerChange(tx: AppDatabase): Promise<void> {
	await tx.select({ id: admins.id }).from(admins).for('update');
}

export function isUniqueViolation(error: unknown): boolean {
	return isDuplicateEntryError(error);
}

export { isDuplicateEntryError as isDuplicateError };
