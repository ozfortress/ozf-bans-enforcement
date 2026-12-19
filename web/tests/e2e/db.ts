import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import {
	adminGroupMembers,
	admins,
	auditLog,
	demos,
	passwordResetTokens,
	sessions
} from '../../src/lib/server/db/schema';
import { E2E_ACCOUNTS, E2E_DB } from './e2e-config';

type AccountKey = keyof typeof E2E_ACCOUNTS;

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
			.where(inArray(admins.username, usernames));
		const ids = existing.map((row) => row.id);
		if (ids.length > 0) {
			await db.delete(sessions).where(inArray(sessions.adminId, ids));
			await db.delete(passwordResetTokens).where(inArray(passwordResetTokens.adminId, ids));
			await db.delete(adminGroupMembers).where(inArray(adminGroupMembers.adminId, ids));
			await db.delete(admins).where(inArray(admins.id, ids));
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
