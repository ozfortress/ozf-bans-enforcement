import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { defaultClock, writeAudit, type Actor, type AuditSink, type Clock } from '../audit';
import type { AppDatabase } from '../database';
import { admins, passwordResetTokens, sessions } from '../db/schema';
import { ConfigError } from '../errors';
import { SettingsService } from '../settings/service';
import { hashPassword, randomToken, sha256Hex, verifyDummyPassword, verifyPassword } from './crypto';
import {
	createSession,
	findSessionByToken,
	loadAdminAccess,
	loadAdminAccessBySteamId,
	revokeSessionByToken,
	resolveSession,
	type AdminAccessRecord,
	type SessionRow
} from './sessions';
import {
	FixedWindowRateLimiter,
	type AuthRateLimiter
} from './rate-limit';
import {
	DEFAULT_STEAM_ISSUER,
	SteamOpenIdClient,
	type SteamAssertionResult
} from './steam-openid';

export const GENERIC_PASSWORD_RESET_MESSAGE =
	'If an account is registered to that email address, a password reset link has been sent. Please check your inbox and spam folder.';

export const DEFAULT_MAX_LOGIN_ATTEMPTS = 5;
export const DEFAULT_LOCKOUT_MINUTES = 10;
export const DEFAULT_RESET_TOKEN_TTL_MINUTES = 60;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PASSWORD_LENGTH = 255;

export interface PasswordResetMailInput {
	to: string;
	username: string;
	token: string;
	resetUrl: string;
	expiresAt: Date;
}

/** Mail hook consumed by T9's SMTP implementation; must not log secrets. */
export interface AuthMailer {
	sendPasswordReset(input: PasswordResetMailInput): Promise<void> | void;
}

export interface AuthServiceOptions {
	clock?: Clock;
	env?: Readonly<Record<string, string | undefined>>;
	mail?: AuthMailer;
	steam?: SteamOpenIdClient;
	/** Base URL used for reset links; defaults to PUBLIC_BASE_URL/ORIGIN. */
	baseUrl?: string;
	loginRateLimiter?: AuthRateLimiter;
	resetRateLimiter?: AuthRateLimiter;
	audit?: AuditSink;
	maxLoginAttempts?: number;
	lockoutMinutes?: number;
	resetTokenTtlMinutes?: number;
}

export interface AuthSettingsSnapshot {
	normalLogin: boolean;
	steamLogin: boolean;
	maxLifeMinutes: number;
	maxLifeRememberMinutes: number;
	maxLifeSteamMinutes: number;
	minPasswordLength: number;
}

export interface AccountProfile {
	id: number;
	username: string;
	email: string;
	steamId: string | null;
	isOwner: boolean;
	capabilities: string[];
}

export interface SessionInfo {
	session: SessionRow;
	admin: AdminAccessRecord;
	profile: AccountProfile;
}

export interface LoginResult {
	token: string;
	expiresAt: Date;
	sessionId: number;
	profile: AccountProfile;
}

export interface ChangePasswordResult {
	adminId: number;
	sessionsRevoked: number;
}

function profileFromAccess(access: AdminAccessRecord): AccountProfile {
	return {
		id: access.admin.id,
		username: access.admin.username,
		email: access.admin.email,
		steamId: access.admin.steamId ?? null,
		isOwner: access.permissions.isOwner,
		capabilities: access.permissions.capabilities
	};
}

function isActiveAdmin(admin: { isActive: boolean; removedAt: Date | null }): boolean {
	return admin.isActive && admin.removedAt === null;
}

function isDuplicateEntryError(error: unknown): boolean {
	const candidate = error as { code?: string; errno?: number; cause?: { code?: string } };
	return (
		candidate?.code === 'ER_DUP_ENTRY' ||
		candidate?.errno === 1062 ||
		candidate?.cause?.code === 'ER_DUP_ENTRY'
	);
}

function fail(code: string, message: string, status: number, details?: Record<string, unknown>): ConfigError {
	return new ConfigError(code, message, { status, ...(details ? { details } : {}) });
}

export class AuthService {
	readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly env: Readonly<Record<string, string | undefined>>;
	private readonly mail?: AuthMailer;
	private readonly baseUrl: string;
	private readonly loginRateLimiter: AuthRateLimiter;
	private readonly resetRateLimiter: AuthRateLimiter;
	private readonly auditSink?: AuditSink;
	private readonly maxLoginAttempts: number;
	private readonly lockoutMinutes: number;
	private readonly resetTokenTtlMinutes: number;
	private readonly steam: SteamOpenIdClient;

	constructor(db: AppDatabase, options: AuthServiceOptions = {}) {
		this.db = db;
		this.clock = options.clock ?? defaultClock();
		this.env = options.env ?? process.env;
		this.mail = options.mail;
		this.auditSink = options.audit;
		this.maxLoginAttempts = options.maxLoginAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS;
		this.lockoutMinutes = options.lockoutMinutes ?? DEFAULT_LOCKOUT_MINUTES;
		this.resetTokenTtlMinutes = options.resetTokenTtlMinutes ?? DEFAULT_RESET_TOKEN_TTL_MINUTES;
		const configuredBase =
			options.baseUrl ??
			this.env.PUBLIC_BASE_URL ??
			this.env.ORIGIN ??
			'http://localhost:5173';
		this.baseUrl = configuredBase.replace(/\/+$/, '');
		this.loginRateLimiter =
			options.loginRateLimiter ??
			new FixedWindowRateLimiter({ limit: 30, windowSeconds: 300, clock: this.clock });
		this.resetRateLimiter =
			options.resetRateLimiter ??
			new FixedWindowRateLimiter({ limit: 10, windowSeconds: 900, clock: this.clock });
		this.steam =
			options.steam ??
			new SteamOpenIdClient({
				issuerBaseUrl: this.env.STEAM_OPENID_ISSUER ?? DEFAULT_STEAM_ISSUER,
				loginUrl: this.env.STEAM_OPENID_LOGIN_URL
			});
	}

	getSteamClient(): SteamOpenIdClient {
		return this.steam;
	}

	async getAuthSettings(): Promise<AuthSettingsSnapshot> {
		const svc = new SettingsService(this.db, { clock: this.clock, env: this.env });
		const all = await svc.getAll();
		return {
			normalLogin: all['config.enablenormallogin'],
			steamLogin: all['config.enablesteamlogin'],
			maxLifeMinutes: all['auth.maxlife'],
			maxLifeRememberMinutes: all['auth.maxlife.remember'],
			maxLifeSteamMinutes: all['auth.maxlife.steam'],
			minPasswordLength: all['config.password.minlength']
		};
	}

	private consumeRate(limiter: AuthRateLimiter, key: string): void {
		const result = limiter.consume(key);
		if (!result.allowed) {
			throw fail('auth.rate_limited', 'Too many attempts. Please try again later.', 429, {
				retryAfterSeconds: result.retryAfterSeconds
			});
		}
	}

	private async audit(event: {
		actor: Actor;
		action: string;
		severity: 'info' | 'warning' | 'error' | 'security' | 'debug';
		message: string;
		metadata?: Record<string, unknown>;
	}): Promise<void> {
		await writeAudit(this.db, this.auditSink, {
			actor: event.actor,
			action: event.action,
			severity: event.severity,
			entityType: 'admin',
			entityId: event.actor.adminId,
			message: event.message,
			metadata: event.metadata,
			at: this.clock.now()
		});
	}

	private validateNewPassword(
		newPassword: string,
		minLength: number,
		confirmPassword?: string
	): void {
		if (typeof newPassword !== 'string' || newPassword.length === 0) {
			throw fail('auth.password_required', 'A new password is required', 400);
		}
		if (newPassword.length < minLength) {
			throw fail(
				'auth.password_too_short',
				`Password must be at least ${minLength} characters`,
				400,
				{ minLength }
			);
		}
		if (newPassword.length > MAX_PASSWORD_LENGTH) {
			throw fail('auth.password_too_long', 'Password is too long', 400);
		}
		if (confirmPassword !== undefined && confirmPassword !== newPassword) {
			throw fail('auth.password_mismatch', 'The passwords do not match', 400);
		}
	}

	async loginWithPassword(input: {
		username: string;
		password: string;
		remember?: boolean;
		ip?: string;
		previousToken?: string | null;
	}): Promise<LoginResult> {
		if (input.ip) this.consumeRate(this.loginRateLimiter, `password:${input.ip}`);

		const settings = await this.getAuthSettings();
		if (!settings.normalLogin) {
			throw fail('auth.login_disabled', 'Normal login is disabled', 403);
		}

		const username = typeof input.username === 'string' ? input.username.trim() : '';
		const password = typeof input.password === 'string' ? input.password : '';
		const now = this.clock.now();

		if (!username || !password) {
			if (password) await verifyDummyPassword(password);
			await this.audit({
				actor: { adminId: null, adminName: username.slice(0, 64) || null },
				action: 'auth.login.failed',
				severity: 'security',
				message: 'Login failed',
				metadata: { reason: 'invalid_credentials' }
			});
			throw fail('auth.invalid_credentials', 'Invalid username or password', 401);
		}

		const [admin] = await this.db
			.select()
			.from(admins)
			.where(eq(admins.username, username))
			.limit(1);

		if (!admin || !isActiveAdmin(admin)) {
			await verifyDummyPassword(password);
			await this.audit({
				actor: { adminId: null, adminName: username.slice(0, 64) },
				action: 'auth.login.failed',
				severity: 'security',
				message: 'Login failed',
				metadata: { reason: 'invalid_credentials' }
			});
			throw fail('auth.invalid_credentials', 'Invalid username or password', 401);
		}

		if (admin.lockedUntil && admin.lockedUntil.getTime() > now.getTime()) {
			const retryAfterSeconds = Math.max(
				1,
				Math.ceil((admin.lockedUntil.getTime() - now.getTime()) / 1000)
			);
			await this.audit({
				actor: { adminId: admin.id, adminName: admin.username },
				action: 'auth.login.locked',
				severity: 'security',
				message: 'Login rejected while account is locked',
				metadata: { retryAfterSeconds }
			});
			throw fail('auth.locked', 'Too many failed attempts. Try again later.', 429, {
				retryAfterSeconds
			});
		}

		const passwordOk = await verifyPassword(password, admin.passwordHash);
		if (!passwordOk) {
			const attempts = admin.failedLoginAttempts + 1;
			const shouldLock = attempts >= this.maxLoginAttempts;
			const lockedUntil = shouldLock
				? new Date(now.getTime() + this.lockoutMinutes * 60_000)
				: null;

			await this.db
				.update(admins)
				.set({
					failedLoginAttempts: attempts,
					lockedUntil,
					updatedAt: now
				})
				.where(eq(admins.id, admin.id));

			await this.audit({
				actor: { adminId: admin.id, adminName: admin.username },
				action: shouldLock ? 'auth.login.locked' : 'auth.login.failed',
				severity: 'security',
				message: shouldLock ? 'Account locked after repeated failed logins' : 'Login failed',
				metadata: { attempts, locked: shouldLock }
			});

			if (shouldLock) {
				throw fail('auth.locked', 'Too many failed attempts. Try again later.', 429, {
					retryAfterSeconds: this.lockoutMinutes * 60,
					attempts
				});
			}
			throw fail('auth.invalid_credentials', 'Invalid username or password', 401);
		}

		await this.db
			.update(admins)
			.set({
				failedLoginAttempts: 0,
				lockedUntil: null,
				lastLoginAt: now,
				updatedAt: now
			})
			.where(eq(admins.id, admin.id));

		const ttlMinutes = input.remember
			? settings.maxLifeRememberMinutes
			: settings.maxLifeMinutes;
		const created = await createSession(this.db, {
			adminId: admin.id,
			ttlMinutes,
			rememberMe: input.remember === true,
			clock: this.clock,
			previousToken: input.previousToken ?? null
		});

		const access = await loadAdminAccess(this.db, admin.id);
		if (!access) {
			await revokeSessionByToken(this.db, created.token);
			throw fail('auth.invalid_credentials', 'Invalid username or password', 401);
		}

		await this.audit({
			actor: access.actor,
			action: 'auth.login.success',
			severity: 'info',
			message: 'Admin logged in',
			metadata: { remember: input.remember === true }
		});

		return {
			token: created.token,
			expiresAt: created.expiresAt,
			sessionId: created.sessionId,
			profile: profileFromAccess(access)
		};
	}

	async getSession(rawToken: string | null | undefined): Promise<SessionInfo | null> {
		const context = await resolveSession(this.db, rawToken, this.clock);
		if (!context) return null;
		return {
			session: context.session,
			admin: context.admin,
			profile: profileFromAccess(context.admin)
		};
	}

	async logout(rawToken: string | null | undefined): Promise<boolean> {
		const session = await findSessionByToken(this.db, rawToken, this.clock);
		if (!session) {
			await revokeSessionByToken(this.db, rawToken);
			return false;
		}
		await revokeSessionByToken(this.db, rawToken);
		const [admin] = await this.db
			.select({ id: admins.id, username: admins.username })
			.from(admins)
			.where(eq(admins.id, session.adminId))
			.limit(1);
		if (admin) {
			await this.audit({
				actor: { adminId: admin.id, adminName: admin.username },
				action: 'auth.logout',
				severity: 'info',
				message: 'Admin logged out'
			});
		}
		return true;
	}

	private async loadOwnAdmin(adminId: number) {
		const [admin] = await this.db.select().from(admins).where(eq(admins.id, adminId)).limit(1);
		if (!admin || !isActiveAdmin(admin)) {
			throw fail('auth.unauthorized', 'Authentication required', 401);
		}
		return admin;
	}

	async changeEmail(input: {
		adminId: number;
		currentPassword: string;
		newEmail: string;
	}): Promise<AccountProfile> {
		const admin = await this.loadOwnAdmin(input.adminId);
		const now = this.clock.now();
		const passwordOk = await verifyPassword(input.currentPassword ?? '', admin.passwordHash);
		if (!passwordOk) {
			await this.audit({
				actor: { adminId: admin.id, adminName: admin.username },
				action: 'auth.email_change.denied',
				severity: 'security',
				message: 'Email change rejected: invalid current password'
			});
			throw fail('auth.invalid_password', 'Current password is incorrect', 401);
		}

		const email = typeof input.newEmail === 'string' ? input.newEmail.trim() : '';
		if (!EMAIL_PATTERN.test(email) || email.length > 255) {
			throw fail('auth.invalid_email', 'Enter a valid email address', 400);
		}

		const [existing] = await this.db
			.select({ id: admins.id })
			.from(admins)
			.where(and(eq(admins.email, email), ne(admins.id, admin.id)))
			.limit(1);
		if (existing) {
			throw fail('auth.email_in_use', 'That email address is already in use', 409);
		}

		try {
			await this.db
				.update(admins)
				.set({ email, updatedAt: now })
				.where(eq(admins.id, admin.id));
		} catch (error) {
			if (isDuplicateEntryError(error)) {
				throw fail('auth.email_in_use', 'That email address is already in use', 409);
			}
			throw error;
		}

		await this.audit({
			actor: { adminId: admin.id, adminName: admin.username },
			action: 'auth.email_changed',
			severity: 'info',
			message: 'Email address changed',
			metadata: { adminId: admin.id }
		});

		const access = await loadAdminAccess(this.db, admin.id);
		if (!access) throw fail('auth.unauthorized', 'Authentication required', 401);
		return profileFromAccess(access);
	}

	async changePassword(input: {
		adminId: number;
		currentPassword: string;
		newPassword: string;
		confirmPassword?: string;
	}): Promise<ChangePasswordResult> {
		const admin = await this.loadOwnAdmin(input.adminId);
		const now = this.clock.now();
		const passwordOk = await verifyPassword(input.currentPassword ?? '', admin.passwordHash);
		if (!passwordOk) {
			await this.audit({
				actor: { adminId: admin.id, adminName: admin.username },
				action: 'auth.password_change.denied',
				severity: 'security',
				message: 'Password change rejected: invalid current password'
			});
			throw fail('auth.invalid_password', 'Current password is incorrect', 401);
		}

		const settings = await this.getAuthSettings();
		this.validateNewPassword(
			input.newPassword,
			settings.minPasswordLength,
			input.confirmPassword
		);

		const passwordHash = await hashPassword(input.newPassword);
		let sessionsRevoked = 0;
		await this.db.transaction(async (tx) => {
			await tx
				.update(admins)
				.set({
					passwordHash,
					passwordChangedAt: now,
					failedLoginAttempts: 0,
					lockedUntil: null,
					updatedAt: now
				})
				.where(eq(admins.id, admin.id));
			const [deleted] = await tx.delete(sessions).where(eq(sessions.adminId, admin.id));
			sessionsRevoked = Number(deleted.affectedRows ?? 0);
		});

		await this.audit({
			actor: { adminId: admin.id, adminName: admin.username },
			action: 'auth.password_changed',
			severity: 'info',
			message: 'Password changed and all sessions revoked',
			metadata: { adminId: admin.id }
		});

		return { adminId: admin.id, sessionsRevoked };
	}

	async requestPasswordReset(input: {
		email: string;
		ip?: string;
	}): Promise<{ message: string }> {
		if (input.ip) this.consumeRate(this.resetRateLimiter, `reset:${input.ip}`);

		const settings = await this.getAuthSettings();
		if (!settings.normalLogin) {
			throw fail('auth.login_disabled', 'Normal login is disabled', 403);
		}

		const generic = { message: GENERIC_PASSWORD_RESET_MESSAGE };
		const email = typeof input.email === 'string' ? input.email.trim() : '';
		if (!EMAIL_PATTERN.test(email) || email.length > 255) {
			return generic;
		}

		const [admin] = await this.db
			.select()
			.from(admins)
			.where(eq(admins.email, email))
			.limit(1);
		if (!admin || !isActiveAdmin(admin)) {
			return generic;
		}

		const now = this.clock.now();
		const token = randomToken(32);
		const tokenHash = sha256Hex(token);
		const expiresAt = new Date(now.getTime() + this.resetTokenTtlMinutes * 60_000);

		await this.db.transaction(async (tx) => {
			await tx
				.update(passwordResetTokens)
				.set({ usedAt: now })
				.where(
					and(
						eq(passwordResetTokens.adminId, admin.id),
						// Only invalidate currently unused tokens; used tokens keep their timestamp.
						isNull(passwordResetTokens.usedAt)
					)
				);
			await tx.insert(passwordResetTokens).values({
				adminId: admin.id,
				tokenHash,
				expiresAt,
				usedAt: null,
				createdAt: now
			});
		});

		const resetUrl = `${this.baseUrl}/lost-password?token=${encodeURIComponent(token)}`;
		if (this.mail) {
			try {
				await this.mail.sendPasswordReset({
					to: admin.email,
					username: admin.username,
					token,
					resetUrl,
					expiresAt
				});
				await this.audit({
					actor: { adminId: admin.id, adminName: admin.username },
					action: 'auth.password_reset.requested',
					severity: 'info',
					message: 'Password reset link sent',
					metadata: { adminId: admin.id }
				});
			} catch {
				// Never surface mail errors or recipient details; generic response stays.
				await this.audit({
					actor: { adminId: admin.id, adminName: admin.username },
					action: 'auth.password_reset.mail_failed',
					severity: 'error',
					message: 'Password reset mail could not be sent',
					metadata: { adminId: admin.id }
				});
			}
		}
		return generic;
	}

	async consumePasswordReset(input: {
		token: string;
		newPassword: string;
		confirmPassword?: string;
	}): Promise<{ adminId: number }> {
		const token = typeof input.token === 'string' ? input.token.trim() : '';
		if (!token) {
			throw fail('auth.reset_token_invalid', 'Password reset link is invalid', 400);
		}
		const tokenHash = sha256Hex(token);
		const [row] = await this.db
			.select()
			.from(passwordResetTokens)
			.where(eq(passwordResetTokens.tokenHash, tokenHash))
			.limit(1);
		if (!row || row.usedAt) {
			throw fail('auth.reset_token_invalid', 'Password reset link is invalid', 400);
		}
		const now = this.clock.now();
		if (row.expiresAt.getTime() <= now.getTime()) {
			throw fail('auth.reset_token_expired', 'Password reset link has expired', 400);
		}

		const admin = await this.loadOwnAdmin(row.adminId).catch(() => null);
		if (!admin) {
			throw fail('auth.reset_token_invalid', 'Password reset link is invalid', 400);
		}

		const settings = await this.getAuthSettings();
		this.validateNewPassword(
			input.newPassword,
			settings.minPasswordLength,
			input.confirmPassword
		);

		const passwordHash = await hashPassword(input.newPassword);
		await this.db.transaction(async (tx) => {
			// Atomic single-use claim: only one concurrent request can flip
			// used_at from NULL; the loser's UPDATE affects 0 rows and rolls back
			// before touching the admin password or sessions.
			const [claim] = await tx
				.update(passwordResetTokens)
				.set({ usedAt: now })
				.where(
					and(
						eq(passwordResetTokens.id, row.id),
						isNull(passwordResetTokens.usedAt),
						gt(passwordResetTokens.expiresAt, now)
					)
				);
			if (Number(claim.affectedRows ?? 0) !== 1) {
				throw fail('auth.reset_token_invalid', 'Password reset link is invalid', 400);
			}

			await tx
				.update(passwordResetTokens)
				.set({ usedAt: now })
				.where(
					and(
						eq(passwordResetTokens.adminId, admin.id),
						ne(passwordResetTokens.id, row.id),
						isNull(passwordResetTokens.usedAt)
					)
				);
			await tx
				.update(admins)
				.set({
					passwordHash,
					passwordChangedAt: now,
					failedLoginAttempts: 0,
					lockedUntil: null,
					updatedAt: now
				})
				.where(eq(admins.id, admin.id));
			await tx.delete(sessions).where(eq(sessions.adminId, admin.id));
		});

		await this.audit({
			actor: { adminId: admin.id, adminName: admin.username },
			action: 'auth.password_reset.completed',
			severity: 'info',
			message: 'Password reset completed and all sessions revoked',
			metadata: { adminId: admin.id }
		});

		return { adminId: admin.id };
	}

	async loginWithSteam(input: {
		params: Record<string, string | undefined> | URLSearchParams;
		returnTo: string;
		state: string;
		ip?: string;
		previousToken?: string | null;
	}): Promise<LoginResult> {
		if (input.ip) this.consumeRate(this.loginRateLimiter, `steam:${input.ip}`);

		const settings = await this.getAuthSettings();
		if (!settings.steamLogin) {
			throw fail('auth.steam_disabled', 'Steam login is disabled', 403);
		}

		let verified: SteamAssertionResult;
		try {
			verified = await this.steam.verifyAssertion(input.params, {
				returnTo: input.returnTo,
				state: input.state
			});
		} catch {
			verified = { ok: false, code: 'verification_unavailable' };
		}

		if (!verified.ok) {
			await this.audit({
				actor: { adminId: null, adminName: null },
				action: 'auth.steam.failed',
				severity: 'security',
				message: 'Steam login failed',
				metadata: { reason: verified.code }
			});
			throw fail('auth.steam_failed', 'Steam login failed', 401, {
				reason: verified.code
			});
		}

		const access = await loadAdminAccessBySteamId(this.db, verified.steam64);
		if (!access) {
			await this.audit({
				actor: { adminId: null, adminName: null },
				action: 'auth.steam.failed',
				severity: 'security',
				message: 'Steam login failed',
				metadata: { reason: 'admin_not_found' }
			});
			throw fail('auth.steam_failed', 'Steam login failed', 401, {
				reason: 'admin_not_found'
			});
		}

		const now = this.clock.now();
		const admin = access.admin;
		await this.db
			.update(admins)
			.set({
				failedLoginAttempts: 0,
				lockedUntil: null,
				lastLoginAt: now,
				updatedAt: now
			})
			.where(eq(admins.id, admin.id));

		const created = await createSession(this.db, {
			adminId: admin.id,
			ttlMinutes: settings.maxLifeSteamMinutes,
			rememberMe: true,
			clock: this.clock,
			previousToken: input.previousToken ?? null
		});

		await this.audit({
			actor: access.actor,
			action: 'auth.login.steam',
			severity: 'info',
			message: 'Admin logged in with Steam OpenID',
			metadata: { steam64: verified.steam64 }
		});

		return {
			token: created.token,
			expiresAt: created.expiresAt,
			sessionId: created.sessionId,
			profile: profileFromAccess(access)
		};
	}
}
