import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { and, asc, eq, gt, inArray, like, or } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import {
	adminGroupMembers,
	adminGroups,
	admins,
	auditLog,
	banReasons,
	bans,
	comments,
	comms,
	demos,
	discordDeliveries,
	discordWebhooks,
	durationPresets,
	passwordResetTokens,
	playerNotes,
	sessions
} from '../../src/lib/server/db/schema';
import { E2E_ACCOUNTS, E2E_DB } from './e2e-config';

type AccountKey = keyof typeof E2E_ACCOUNTS;

export async function setE2eSetting(key: string, value: string): Promise<void> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		await connection.query(
			`INSERT INTO settings (\`key\`, \`value\`, is_secret, created_at, updated_at)
			 VALUES (?, ?, 0, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
			 ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`), updated_at = UTC_TIMESTAMP(3)`,
			[key, value]
		);
	} finally {
		await connection.end();
	}
}

export async function resetE2eAccounts(): Promise<void> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		const db = drizzle({ client: connection });
		const usernames = Object.values(E2E_ACCOUNTS).map((account) => account.username);
		const existing = await db
			.select({ id: admins.id })
			.from(admins)
			.where(or(inArray(admins.username, usernames), like(admins.username, 'e2e_perm_%')));
		const ids = existing.map((row) => row.id);
		if (ids.length > 0) {
			await db.delete(sessions).where(inArray(sessions.adminId, ids));
			await db.delete(passwordResetTokens).where(inArray(passwordResetTokens.adminId, ids));
			await db.delete(adminGroupMembers).where(inArray(adminGroupMembers.adminId, ids));
			await db.delete(admins).where(inArray(admins.id, ids));
		}
		const staleGroups = await db
			.select({ id: adminGroups.id })
			.from(adminGroups)
			.where(like(adminGroups.name, 'e2e_perm_%'));
		const staleGroupIds = staleGroups.map((row) => row.id);
		if (staleGroupIds.length > 0) {
			await db
				.delete(adminGroupMembers)
				.where(inArray(adminGroupMembers.groupId, staleGroupIds));
			await db.delete(adminGroups).where(inArray(adminGroups.id, staleGroupIds));
		}
		const hashCache = new Map<string, string>();
		const now = new Date();
		for (const account of Object.values(E2E_ACCOUNTS)) {
			let hash = hashCache.get(account.password);
			if (!hash) {
				hash = await bcrypt.hash(account.password, 4);
				hashCache.set(account.password, hash);
			}
			await db.insert(admins).values({
				username: account.username,
				email: account.email,
				passwordHash: hash,
				capabilities: [...account.capabilities],
				isOwner: account.isOwner,
				isActive: true,
				failedLoginAttempts: 0,
				lockedUntil: null,
				createdAt: now,
				updatedAt: now
			});
		}
	} finally {
		await connection.end();
	}
}

export async function resetE2eModeration(): Promise<void> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		const db = drizzle({ client: connection });
		await db.delete(discordDeliveries);
		await db.delete(discordWebhooks);
		await db.delete(comments);
		await db.delete(playerNotes);
		await db.delete(comms);
		await db.delete(bans);
		await db.delete(banReasons).where(like(banReasons.label, 'e2e_%'));
		await db.delete(durationPresets).where(like(durationPresets.name, 'e2e_%'));
	} finally {
		await connection.end();
	}
}

export async function listE2eWebhooks(): Promise<
	Array<{
		id: number;
		name: string;
		urlEncrypted: string;
		urlHint: string | null;
		enabled: boolean;
		events: string[];
	}>
> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		return await db
			.select({
				id: discordWebhooks.id,
				name: discordWebhooks.name,
				urlEncrypted: discordWebhooks.urlEncrypted,
				urlHint: discordWebhooks.urlHint,
				enabled: discordWebhooks.enabled,
				events: discordWebhooks.events
			})
			.from(discordWebhooks)
			.orderBy(asc(discordWebhooks.id));
	} finally {
		await connection.end();
	}
}

export async function getE2eWebhook(id: number): Promise<{
	id: number;
	name: string;
	urlEncrypted: string;
	urlHint: string | null;
	enabled: boolean;
	events: string[];
} | null> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const [row] = await db
			.select({
				id: discordWebhooks.id,
				name: discordWebhooks.name,
				urlEncrypted: discordWebhooks.urlEncrypted,
				urlHint: discordWebhooks.urlHint,
				enabled: discordWebhooks.enabled,
				events: discordWebhooks.events
			})
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, id))
			.limit(1);
		return row ?? null;
	} finally {
		await connection.end();
	}
}

export async function resetE2eEvidence(): Promise<void> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		const db = drizzle({ client: connection });
		const usernames = Object.values(E2E_ACCOUNTS).map((account) => account.username);
		const existing = await db
			.select({ id: admins.id })
			.from(admins)
			.where(inArray(admins.username, usernames));
		const ids = existing.map((row) => row.id);
		await db.delete(auditLog).where(eq(auditLog.entityType, 'demo'));
		if (ids.length > 0) {
			await db.delete(demos).where(inArray(demos.uploadedBy, ids));
		}
	} finally {
		await connection.end();
	}
}

export async function getE2eDemo(id: number): Promise<{
	id: number;
	storedFilename: string;
	originalFilename: string;
	sha256: string | null;
	sizeBytes: number | null;
	uploadedBy: number | null;
	removedAt: Date | null;
} | null> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const [row] = await db.select().from(demos).where(eq(demos.id, id)).limit(1);
		return row ?? null;
	} finally {
		await connection.end();
	}
}

export async function countE2eDemoAudits(id: number, action: string): Promise<number> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const rows = await db
			.select({ id: auditLog.id })
			.from(auditLog)
			.where(
				and(
					eq(auditLog.entityType, 'demo'),
					eq(auditLog.entityId, id),
					eq(auditLog.action, action)
				)
			);
		return rows.length;
	} finally {
		await connection.end();
	}
}

export async function createE2eResetToken(account: AccountKey, token: string): Promise<number> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		const db = drizzle({ client: connection });
		const [admin] = await db
			.select({ id: admins.id })
			.from(admins)
			.where(inArray(admins.username, [E2E_ACCOUNTS[account].username]))
			.limit(1);
		if (!admin) throw new Error('E2E account not found');
		const now = new Date();
		const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
		await db.insert(passwordResetTokens).values({
			adminId: admin.id,
			tokenHash,
			expiresAt: new Date(now.getTime() + 60 * 60_000),
			usedAt: null,
			createdAt: now
		});
		return admin.id;
	} finally {
		await connection.end();
	}
}

export async function getE2eAdminState(
	account: AccountKey
): Promise<{
	id: number;
	email: string;
	failedLoginAttempts: number;
	lockedUntil: Date | null;
	passwordHash: string;
} | null> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const [row] = await db
			.select({
				id: admins.id,
				email: admins.email,
				failedLoginAttempts: admins.failedLoginAttempts,
				lockedUntil: admins.lockedUntil,
				passwordHash: admins.passwordHash
			})
			.from(admins)
			.where(inArray(admins.username, [E2E_ACCOUNTS[account].username]))
			.limit(1);
		return row ?? null;
	} finally {
		await connection.end();
	}
}

export async function countE2eSessions(account: AccountKey): Promise<number> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const [admin] = await db
			.select({ id: admins.id })
			.from(admins)
			.where(inArray(admins.username, [E2E_ACCOUNTS[account].username]))
			.limit(1);
		if (!admin) return 0;
		const rows = await connection.query<mysql.RowDataPacket[]>(
			'SELECT COUNT(*) AS n FROM sessions WHERE admin_id = ?',
			[admin.id]
		);
		return Number(rows[0][0]?.n ?? 0);
	} finally {
		await connection.end();
	}
}

export async function findE2eAdminByUsername(username: string): Promise<{
	id: number;
	username: string;
	email: string;
	isOwner: boolean;
	isActive: boolean;
	capabilities: string[];
	removedAt: Date | null;
} | null> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const [row] = await db
			.select({
				id: admins.id,
				username: admins.username,
				email: admins.email,
				isOwner: admins.isOwner,
				isActive: admins.isActive,
				capabilities: admins.capabilities,
				removedAt: admins.removedAt
			})
			.from(admins)
			.where(eq(admins.username, username))
			.limit(1);
		return row ?? null;
	} finally {
		await connection.end();
	}
}

export async function findE2eGroupByName(name: string): Promise<{
	id: number;
	name: string;
	capabilities: string[];
	isOwner: boolean;
	position: number;
} | null> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const [row] = await db
			.select({
				id: adminGroups.id,
				name: adminGroups.name,
				capabilities: adminGroups.capabilities,
				isOwner: adminGroups.isOwner,
				position: adminGroups.position
			})
			.from(adminGroups)
			.where(eq(adminGroups.name, name))
			.limit(1);
		return row ?? null;
	} finally {
		await connection.end();
	}
}

export async function getE2eGroupMemberIds(groupId: number): Promise<number[]> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const rows = await db
			.select({ adminId: adminGroupMembers.adminId })
			.from(adminGroupMembers)
			.where(eq(adminGroupMembers.groupId, groupId));
		return rows.map((row) => row.adminId);
	} finally {
		await connection.end();
	}
}

export async function listE2eAudits(filter: {
	actorName?: string;
	action?: string;
	entityType?: string;
	sinceId?: number;
} = {}): Promise<
	Array<{
		id: number;
		actorAdminId: number | null;
		actorName: string | null;
		action: string | null;
		entityType: string | null;
		entityId: number | null;
		severity: string;
		metadata: Record<string, unknown> | null;
	}>
> {
	const connection = await mysql.createConnection({
		host: E2E_DB.host,
		port: E2E_DB.port,
		user: E2E_DB.user,
		password: E2E_DB.password,
		database: E2E_DB.database,
		timezone: 'Z'
	});
	try {
		const db = drizzle({ client: connection });
		const conditions = [];
		if (filter.actorName !== undefined) conditions.push(eq(auditLog.actorName, filter.actorName));
		if (filter.action !== undefined) conditions.push(eq(auditLog.action, filter.action));
		if (filter.entityType !== undefined) conditions.push(eq(auditLog.entityType, filter.entityType));
		if (filter.sinceId !== undefined) conditions.push(gt(auditLog.id, filter.sinceId));
		const rows = await db
			.select({
				id: auditLog.id,
				actorAdminId: auditLog.actorAdminId,
				actorName: auditLog.actorName,
				action: auditLog.action,
				entityType: auditLog.entityType,
				entityId: auditLog.entityId,
				severity: auditLog.severity,
				metadata: auditLog.metadata
			})
			.from(auditLog)
			.where(conditions.length > 0 ? and(...conditions) : undefined)
			.orderBy(asc(auditLog.id));
		return rows;
	} finally {
		await connection.end();
	}
}
