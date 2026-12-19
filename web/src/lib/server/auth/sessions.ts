import { and, eq, lte, ne } from 'drizzle-orm';
import type { Actor, Clock } from '../audit';
import type { AppDatabase } from '../database';
import { adminGroupMembers, adminGroups, admins, sessions } from '../db/schema';
import {
	ALL_ASSIGNABLE_CAPABILITIES,
	OWNER_CAPABILITY,
	mergeEffectiveCapabilities,
	type EffectivePermissionSet
} from './capabilities';
import { randomToken, sha256Hex } from './crypto';

export type AdminRow = typeof admins.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;

export interface AdminAccessRecord {
	admin: AdminRow;
	permissions: EffectivePermissionSet;
	/** Actor shape consumed by audit/authorization helpers. */
	actor: Actor & { adminId: number; adminName: string };
}

export interface SessionContext {
	session: SessionRow;
	admin: AdminAccessRecord;
}

export interface CreateSessionInput {
	adminId: number;
	ttlMinutes: number;
	rememberMe?: boolean;
	clock: Clock;
	/** Previous session cookie token to revoke (session rotation on login). */
	previousToken?: string | null;
	/** Existing session id to revoke instead of a raw token. */
	previousSessionId?: number | null;
}

export interface CreatedSession {
	token: string;
	tokenHash: string;
	sessionId: number;
	expiresAt: Date;
}

export function hashSessionToken(token: string): string {
	return sha256Hex(token);
}

export async function createSession(
	db: AppDatabase,
	input: CreateSessionInput
): Promise<CreatedSession> {
	const now = input.clock.now();
	if (input.previousToken) {
		await revokeSessionByToken(db, input.previousToken);
	}
	if (input.previousSessionId) {
		await db.delete(sessions).where(eq(sessions.id, input.previousSessionId));
	}

	const token = randomToken(32);
	const tokenHash = hashSessionToken(token);
	const expiresAt = new Date(now.getTime() + input.ttlMinutes * 60_000);

	const [result] = await db.insert(sessions).values({
		adminId: input.adminId,
		tokenHash,
		rememberMe: input.rememberMe === true,
		expiresAt,
		lastSeenAt: now,
		createdAt: now
	});

	return {
		token,
		tokenHash,
		sessionId: Number(result.insertId),
		expiresAt
	};
}

export async function findSessionByToken(
	db: AppDatabase,
	rawToken: string | null | undefined,
	clock: Clock
): Promise<SessionRow | null> {
	if (typeof rawToken !== 'string' || rawToken.length < 16 || rawToken.length > 512) return null;
	const tokenHash = hashSessionToken(rawToken);
	const [row] = await db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1);
	if (!row) return null;
	const now = clock.now();
	if (row.expiresAt.getTime() <= now.getTime()) {
		await db.delete(sessions).where(eq(sessions.id, row.id));
		return null;
	}
	return row;
}

export async function revokeSessionByToken(
	db: AppDatabase,
	rawToken: string | null | undefined
): Promise<boolean> {
	if (typeof rawToken !== 'string' || rawToken.length < 16 || rawToken.length > 512) return false;
	const tokenHash = hashSessionToken(rawToken);
	const [result] = await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
	return Number(result.affectedRows) > 0;
}

export async function revokeSessionById(db: AppDatabase, sessionId: number): Promise<boolean> {
	const [result] = await db.delete(sessions).where(eq(sessions.id, sessionId));
	return Number(result.affectedRows) > 0;
}

export async function revokeAllSessionsForAdmin(
	db: AppDatabase,
	adminId: number,
	options: { exceptSessionId?: number } = {}
): Promise<number> {
	const condition =
		options.exceptSessionId !== undefined
			? and(eq(sessions.adminId, adminId), ne(sessions.id, options.exceptSessionId))
			: eq(sessions.adminId, adminId);
	const [result] = await db.delete(sessions).where(condition);
	return Number(result.affectedRows ?? 0);
}

export async function cleanupExpiredSessions(db: AppDatabase, clock: Clock): Promise<number> {
	const now = clock.now();
	const [result] = await db.delete(sessions).where(lte(sessions.expiresAt, now));
	return Number(result.affectedRows ?? 0);
}

/**
 * Load an active admin, union direct capabilities with every group the admin
 * belongs to, and derive owner from the admin row or any group row.
 */
export async function loadAdminAccess(
	db: AppDatabase,
	adminId: number
): Promise<AdminAccessRecord | null> {
	if (!Number.isInteger(adminId) || adminId <= 0) return null;
	const rows = await db
		.select({
			admin: admins,
			groupCapabilities: adminGroups.capabilities,
			groupIsOwner: adminGroups.isOwner
		})
		.from(admins)
		.leftJoin(adminGroupMembers, eq(adminGroupMembers.adminId, admins.id))
		.leftJoin(adminGroups, eq(adminGroups.id, adminGroupMembers.groupId))
		.where(eq(admins.id, adminId));

	if (rows.length === 0) return null;
	const admin = rows[0].admin;
	if (!admin.isActive || admin.removedAt) return null;

	const groups = rows
		.filter((row) => row.groupCapabilities !== null)
		.map((row) => ({
			capabilities: row.groupCapabilities,
			isOwner: row.groupIsOwner === true
		}));

	const permissions = mergeEffectiveCapabilities({
		directCapabilities: admin.capabilities,
		isOwner: admin.isOwner,
		groups
	});

	const actor: AdminAccessRecord['actor'] = {
		adminId: admin.id,
		adminName: admin.username,
		capabilities: permissions.capabilities,
		isOwner: permissions.isOwner
	};

	return { admin, permissions, actor };
}

export async function loadAdminAccessBySteamId(
	db: AppDatabase,
	canonicalSteam64: string
): Promise<AdminAccessRecord | null> {
	const [row] = await db
		.select({ id: admins.id })
		.from(admins)
		.where(eq(admins.steamId, canonicalSteam64))
		.limit(1);
	if (!row) return null;
	return loadAdminAccess(db, row.id);
}

/**
 * Resolve a raw session cookie to an active admin/session, deleting expired
 * rows and revoking sessions whose admin was disabled or removed. Refreshes
 * `last_seen_at`.
 */
export async function resolveSession(
	db: AppDatabase,
	rawToken: string | null | undefined,
	clock: Clock
): Promise<SessionContext | null> {
	const session = await findSessionByToken(db, rawToken, clock);
	if (!session) return null;
	const admin = await loadAdminAccess(db, session.adminId);
	if (!admin) {
		await revokeSessionById(db, session.id);
		return null;
	}
	const now = clock.now();
	await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, session.id));
	return { session: { ...session, lastSeenAt: now }, admin };
}

export { ALL_ASSIGNABLE_CAPABILITIES, OWNER_CAPABILITY };
