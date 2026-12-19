import { fileURLToPath } from 'node:url';
import { eq, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	AuthService,
	GENERIC_PASSWORD_RESET_MESSAGE,
	type AuthMailer,
	type PasswordResetMailInput
} from '../../src/lib/server/auth/auth-service';
import {
	OWNER_CAPABILITY,
	hasCapability,
	mapLegacyWebFlags,
	requireCapability
} from '../../src/lib/server/auth/capabilities';
import {
	CSRF_COOKIE_NAME,
	buildSessionCookie,
	createCsrfCookieValue,
	readCsrfToken
} from '../../src/lib/server/auth/cookies';
import { sha256Hex, verifyPassword } from '../../src/lib/server/auth/crypto';
import { verifyCsrfAndOrigin } from '../../src/lib/server/auth/csrf';
import {
	FixedWindowRateLimiter
} from '../../src/lib/server/auth/rate-limit';
import {
	loadAdminAccess
} from '../../src/lib/server/auth/sessions';
import {
	SteamOpenIdClient,
	buildSteamReturnTo
} from '../../src/lib/server/auth/steam-openid';
import type { AppDatabase } from '../../src/lib/server/database';
import {
	adminGroupMembers,
	adminGroups,
	admins,
	auditLog,
	passwordResetTokens,
	sessions,
	settings
} from '../../src/lib/server/db/schema';
import { parseSteamId } from '../../src/lib/server/domain/identity';
import { ConfigError } from '../../src/lib/server/errors';
import { SettingsService, seedDefaultSettings } from '../../src/lib/server/settings/service';
import { FakeClock } from '../helpers/clock';
import {
	SYNTHETIC_ADMIN_HASH,
	SYNTHETIC_PASSWORD,
	syntheticEmail,
	syntheticSteamId
} from '../helpers/factories';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';
import { FakeHttpClient } from '../helpers/http';

const servicesEnabled = process.env.TEST_SERVICES === '1';

const STEAM_ISSUER = 'https://fake-steam.example.test';
const STEAM_RETURN_TO = 'http://127.0.0.1:4173/login/steam/callback';
const STEAM_STATE = 'synthetic-openid-state-123';

async function expectConfigError(
	promise: Promise<unknown>,
	code: string,
	status?: number
): Promise<ConfigError> {
	let caught: unknown;
	try {
		await promise;
	} catch (error) {
		caught = error;
	}
	expect(caught, `expected ConfigError ${code}`).toBeInstanceOf(ConfigError);
	const configError = caught as ConfigError;
	expect(configError.code).toBe(code);
	if (status !== undefined) expect(configError.status).toBe(status);
	return configError;
}

function steamAssertion(
	steam64: string,
	overrides: Record<string, string> = {}
): Record<string, string> {
	const claimed = `${STEAM_ISSUER}/openid/id/${steam64}`;
	return {
		'openid.ns': 'http://specs.openid.net/auth/2.0',
		'openid.mode': 'id_res',
		'openid.op_endpoint': `${STEAM_ISSUER}/openid/login`,
		'openid.return_to': buildSteamReturnTo(STEAM_RETURN_TO, STEAM_STATE),
		'openid.claimed_id': claimed,
		'openid.identity': claimed,
		'openid.response_nonce': '2026-12-19T00:00:00Zsynthetic',
		'openid.assoc_handle': 'synthetic-handle',
		'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
		'openid.sig': 'synthetic-signature',
		...overrides
	};
}

describe.skipIf(!servicesEnabled)('auth, sessions, Steam OpenID, CSRF and account flows', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	const clock = new FakeClock('2026-12-19T00:00:00.000Z');

	beforeAll(async () => {
		connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
			timezone: 'Z'
		});
		await connection.query("SET time_zone = '+00:00'");
		const drizzleDb = drizzle({ client: connection });
		await migrate(drizzleDb, {
			migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url))
		});
		db = drizzleDb;
	});

	afterAll(async () => {
		await connection.end();
	});

	beforeEach(async () => {
		clock.set('2026-12-19T00:00:00.000Z');
		await db.delete(sessions);
		await db.delete(passwordResetTokens);
		await db.delete(adminGroupMembers);
		await db.delete(adminGroups);
		await db.delete(admins).where(like(admins.username, 'synthetic_auth_%'));
		await db.delete(auditLog);
		await db.delete(settings);
		await seedDefaultSettings(db);
	});

	async function insertAdmin(
		overrides: Partial<typeof admins.$inferInsert> & { username: string }
	): Promise<number> {
		const now = clock.now();
		const [result] = await db.insert(admins).values({
			email: syntheticEmail(overrides.username),
			passwordHash: SYNTHETIC_ADMIN_HASH,
			capabilities: ['ban.create'],
			isOwner: false,
			steamId: null,
			steamIdLegacy: null,
			createdAt: now,
			updatedAt: now,
			...overrides
		});
		return Number(result.insertId);
	}

	function makeMailer(): { mailer: AuthMailer; sent: PasswordResetMailInput[] } {
		const sent: PasswordResetMailInput[] = [];
		return {
			sent,
			mailer: {
				sendPasswordReset(input) {
					sent.push(input);
				}
			}
		};
	}

	function makeService(
		overrides: Partial<ConstructorParameters<typeof AuthService>[1]> = {}
	): AuthService {
		return new AuthService(db, {
			clock,
			env: { PUBLIC_BASE_URL: 'https://bans.example.test' },
			...overrides
		});
	}

	async function enableSteamLogin(): Promise<void> {
		const settingsService = new SettingsService(db, { clock, env: {} });
		await settingsService.set(
			{ adminId: null, adminName: 'synthetic_owner', isOwner: true },
			'config.enablesteamlogin',
			true
		);
	}

	it('logs in with a synthetic legacy $2y$ bcrypt hash and hashed server-side session cookie', async () => {
		expect(SYNTHETIC_ADMIN_HASH.startsWith('$2y$')).toBe(true);
		const adminId = await insertAdmin({ username: 'synthetic_auth_owner' });
		const auth = makeService();

		const login = await auth.loginWithPassword({
			username: 'synthetic_auth_owner',
			password: SYNTHETIC_PASSWORD
		});
		expect(login.token.length).toBeGreaterThanOrEqual(32);
		expect(login.profile).toMatchObject({
			id: adminId,
			username: 'synthetic_auth_owner',
			email: 'synthetic_auth_owner@example.test',
			isOwner: false
		});
		expect(login.profile.capabilities).toEqual(['ban.create']);

		const rows = await db.select().from(sessions);
		expect(rows).toHaveLength(1);
		expect(rows[0].tokenHash).toBe(sha256Hex(login.token));
		expect(rows[0].tokenHash).not.toBe(login.token);
		expect(rows[0].tokenHash).toHaveLength(64);
		expect(rows[0].expiresAt.getTime()).toBe(clock.now().getTime() + 1440 * 60_000);

		const cookie = buildSessionCookie(login.token, login.expiresAt, {
			secure: true,
			now: clock.now()
		});
		expect(cookie).toContain('HttpOnly');
		expect(cookie).toContain('Secure');
		expect(cookie).toContain('SameSite=Lax');
		expect(cookie).toContain('Path=/');

		const session = await auth.getSession(login.token);
		expect(session).not.toBeNull();
		expect(session?.profile.username).toBe('synthetic_auth_owner');
		expect(session?.admin.permissions.capabilities).toEqual(['ban.create']);

		// Session lookup never returns the password hash or exposes it on the profile.
		expect('passwordHash' in (session?.profile ?? {})).toBe(false);
	});

	it('locks an account after five failed passwords, rejects the correct password while locked, and unlocks after ten minutes', async () => {
		const adminId = await insertAdmin({ username: 'synthetic_auth_lock' });
		const auth = makeService();

		for (let attempt = 1; attempt <= 4; attempt += 1) {
			await expectConfigError(
				auth.loginWithPassword({ username: 'synthetic_auth_lock', password: 'wrong-password' }),
				'auth.invalid_credentials',
				401
			);
			const [row] = await db.select().from(admins).where(eq(admins.id, adminId));
			expect(row.failedLoginAttempts).toBe(attempt);
			expect(row.lockedUntil).toBeNull();
		}

		const fifth = await expectConfigError(
			auth.loginWithPassword({ username: 'synthetic_auth_lock', password: 'wrong-password' }),
			'auth.locked',
			429
		);
		expect(fifth.details?.retryAfterSeconds).toBe(600);

		const [locked] = await db.select().from(admins).where(eq(admins.id, adminId));
		expect(locked.failedLoginAttempts).toBe(5);
		expect(locked.lockedUntil?.getTime()).toBe(clock.now().getTime() + 10 * 60_000);

		// Correct password is rejected while the lockout is active.
		await expectConfigError(
			auth.loginWithPassword({ username: 'synthetic_auth_lock', password: SYNTHETIC_PASSWORD }),
			'auth.locked',
			429
		);
		expect(await db.select().from(sessions)).toHaveLength(0);

		// Unknown user and wrong password produce the same generic error.
		await expectConfigError(
			auth.loginWithPassword({ username: 'synthetic_auth_missing', password: 'anything' }),
			'auth.invalid_credentials',
			401
		);

		clock.advanceMinutes(10);
		clock.advance(1);
		const success = await auth.loginWithPassword({
			username: 'synthetic_auth_lock',
			password: SYNTHETIC_PASSWORD
		});
		expect(success.token.length).toBeGreaterThan(10);
		const [unlocked] = await db.select().from(admins).where(eq(admins.id, adminId));
		expect(unlocked.failedLoginAttempts).toBe(0);
		expect(unlocked.lockedUntil).toBeNull();
		expect(unlocked.lastLoginAt?.getTime()).toBe(clock.now().getTime());

		const failedAudits = await db
			.select()
			.from(auditLog)
			.where(eq(auditLog.action, 'auth.login.failed'));
		expect(failedAudits.length).toBeGreaterThanOrEqual(4);
		expect(JSON.stringify(failedAudits)).not.toContain('wrong-password');
	});

	it('rate-limits repeated login attempts by client IP', async () => {
		await insertAdmin({ username: 'synthetic_auth_rate' });
		const limiter = new FixedWindowRateLimiter({ limit: 2, windowSeconds: 60, clock });
		const auth = makeService({ loginRateLimiter: limiter });
		await auth.loginWithPassword({
			username: 'synthetic_auth_rate',
			password: 'wrong',
			ip: '192.0.2.10'
		}).catch(() => undefined);
		await auth.loginWithPassword({
			username: 'synthetic_auth_rate',
			password: 'wrong',
			ip: '192.0.2.10'
		}).catch(() => undefined);
		const error = await expectConfigError(
			auth.loginWithPassword({
				username: 'synthetic_auth_rate',
				password: SYNTHETIC_PASSWORD,
				ip: '192.0.2.10'
			}),
			'auth.rate_limited',
			429
		);
		expect(error.details?.retryAfterSeconds).toBe(60);
		clock.advanceSeconds(60);
		const ok = await auth.loginWithPassword({
			username: 'synthetic_auth_rate',
			password: SYNTHETIC_PASSWORD,
			ip: '192.0.2.10'
		});
		expect(ok.token).toBeTruthy();
	});

	it('rotates session cookies on login, rejects forged/expired tokens, and deletes sessions on logout', async () => {
		const adminId = await insertAdmin({ username: 'synthetic_auth_rot' });
		const auth = makeService();

		const first = await auth.loginWithPassword({
			username: 'synthetic_auth_rot',
			password: SYNTHETIC_PASSWORD
		});
		const second = await auth.loginWithPassword({
			username: 'synthetic_auth_rot',
			password: SYNTHETIC_PASSWORD,
			previousToken: first.token
		});
		expect(second.token).not.toBe(first.token);
		expect(await auth.getSession(first.token)).toBeNull();
		expect((await auth.getSession(second.token))?.profile.id).toBe(adminId);

		expect(await auth.getSession('forged-cookie-token-not-in-database-123456')).toBeNull();
		expect(await auth.getSession('')).toBeNull();

		const remembered = await auth.loginWithPassword({
			username: 'synthetic_auth_rot',
			password: SYNTHETIC_PASSWORD,
			remember: true,
			previousToken: second.token
		});
		expect(remembered.expiresAt.getTime()).toBe(clock.now().getTime() + 10080 * 60_000);

		const loggedOut = await auth.logout(remembered.token);
		expect(loggedOut).toBe(true);
		expect(await auth.getSession(remembered.token)).toBeNull();
		expect(await db.select().from(sessions)).toHaveLength(0);

		// Expired session rows are rejected and garbage-collected.
		const expiring = await auth.loginWithPassword({
			username: 'synthetic_auth_rot',
			password: SYNTHETIC_PASSWORD
		});
		clock.advanceMinutes(1441);
		expect(await auth.getSession(expiring.token)).toBeNull();
		expect(await db.select().from(sessions)).toHaveLength(0);

		// Disabling the admin invalidates an otherwise valid session.
		const active = await auth.loginWithPassword({
			username: 'synthetic_auth_rot',
			password: SYNTHETIC_PASSWORD
		});
		await db.update(admins).set({ isActive: false }).where(eq(admins.id, adminId));
		expect(await auth.getSession(active.token)).toBeNull();
		expect(await db.select().from(sessions)).toHaveLength(0);
	});

	it('accepts a fake Steam issuer assertion and rejects mismatches with no session state change', async () => {
		await enableSteamLogin();
		const parsed = parseSteamId(syntheticSteamId(11));
		const adminId = await insertAdmin({
			username: 'synthetic_auth_steam',
			capabilities: ['admin.view'],
			steamId: parsed.steam64,
			steamIdLegacy: parsed.legacy
		});
		const http = new FakeHttpClient(clock);
		const steam = new SteamOpenIdClient({ issuerBaseUrl: STEAM_ISSUER, http });
		const auth = makeService({ steam });

		// Success
		http.enqueueResponse({
			status: 200,
			body: 'ns:http://specs.openid.net/auth/2.0\nis_valid:true\n'
		});
		const success = await auth.loginWithSteam({
			params: steamAssertion(parsed.steam64),
			returnTo: STEAM_RETURN_TO,
			state: STEAM_STATE
		});
		expect(success.profile.id).toBe(adminId);
		expect(success.profile.capabilities).toEqual(['admin.view']);
		expect(success.expiresAt.getTime()).toBe(clock.now().getTime() + 10080 * 60_000);
		const sessionsAfterSuccess = await db.select().from(sessions);
		expect(sessionsAfterSuccess).toHaveLength(1);
		const [adminAfterSuccess] = await db.select().from(admins).where(eq(admins.id, adminId));
		expect(adminAfterSuccess.lastLoginAt?.getTime()).toBe(clock.now().getTime());

		// Mismatched identity is rejected before any HTTP verification call.
		const callsBefore = http.calls.length;
		const wrongIdentityParams = steamAssertion(parsed.steam64, {
			'openid.claimed_id': `${STEAM_ISSUER}/openid/id/76561197960265728`,
			'openid.identity': `${STEAM_ISSUER}/openid/id/${parsed.steam64}`
		});
		await expectConfigError(
			auth.loginWithSteam({
				params: wrongIdentityParams,
				returnTo: STEAM_RETURN_TO,
				state: STEAM_STATE
			}),
			'auth.steam_failed',
			401
		);
		expect(http.calls.length).toBe(callsBefore);

		// Wrong SteamID (valid assertion but no matching admin) rejected with no session change.
		const otherParsed = parseSteamId(syntheticSteamId(12));
		http.enqueueResponse({
			status: 200,
			body: 'ns:http://specs.openid.net/auth/2.0\nis_valid:true\n'
		});
		await expectConfigError(
			auth.loginWithSteam({
				params: steamAssertion(otherParsed.steam64),
				returnTo: STEAM_RETURN_TO,
				state: STEAM_STATE
			}),
			'auth.steam_failed',
			401
		);
		expect(await db.select().from(sessions)).toHaveLength(1);

		// Failed check_authentication response rejected with no session state change.
		http.enqueueResponse({ status: 200, body: 'is_valid:false\n' });
		await expectConfigError(
			auth.loginWithSteam({
				params: steamAssertion(parsed.steam64),
				returnTo: STEAM_RETURN_TO,
				state: STEAM_STATE
			}),
			'auth.steam_failed',
			401
		);
		expect(await db.select().from(sessions)).toHaveLength(1);
		const [adminAfterFailure] = await db.select().from(admins).where(eq(admins.id, adminId));
		expect(adminAfterFailure.lastLoginAt?.getTime()).toBe(adminAfterSuccess.lastLoginAt?.getTime());

		// Feature flag gate.
		const disabledAuth = makeService({
			steam: new SteamOpenIdClient({ issuerBaseUrl: STEAM_ISSUER, http }),
			env: { PUBLIC_BASE_URL: 'https://bans.example.test' }
		});
		await new SettingsService(db, { clock, env: {} }).set(
			{ adminId: null, adminName: 'synthetic_owner', isOwner: true },
			'config.enablesteamlogin',
			false
		);
		await expectConfigError(
			disabledAuth.loginWithSteam({
				params: steamAssertion(parsed.steam64),
				returnTo: STEAM_RETURN_TO,
				state: STEAM_STATE
			}),
			'auth.steam_disabled',
			403
		);
	});

	it('rejects bad CSRF tokens and origins before any auth state changes', () => {
		const secret = 'synthetic-integration-secret';
		const allowed = ['https://bans.example.test'];
		const csrf = createCsrfCookieValue(secret);
		const headers = (init: Record<string, string>) => new Headers(init);

		expect(
			verifyCsrfAndOrigin({
				secret,
				cookies: { get: (name) => (name === CSRF_COOKIE_NAME ? csrf.cookieValue : undefined) },
				submittedToken: csrf.value,
				headers: headers({ origin: 'https://bans.example.test' }),
				allowedOrigins: allowed
			})
		).toEqual({ ok: true });

		expect(
			verifyCsrfAndOrigin({
				secret,
				cookies: { get: () => csrf.cookieValue },
				submittedToken: csrf.value,
				headers: headers({ origin: 'https://evil.example.test' }),
				allowedOrigins: allowed
			})
		).toEqual({ ok: false, code: 'origin_mismatch' });

		expect(
			verifyCsrfAndOrigin({
				secret,
				cookies: { get: () => csrf.cookieValue },
				submittedToken: 'forged-token',
				headers: headers({ origin: 'https://bans.example.test' }),
				allowedOrigins: allowed
			})
		).toEqual({ ok: false, code: 'csrf_invalid' });

		expect(
			verifyCsrfAndOrigin({
				secret,
				cookies: { get: () => undefined },
				submittedToken: csrf.value,
				headers: headers({ origin: 'https://bans.example.test' }),
				allowedOrigins: allowed
			})
		).toEqual({ ok: false, code: 'csrf_missing' });

		expect(readCsrfToken(secret, csrf.cookieValue)).toBe(csrf.value);
	});

	it('changes email and password, rehashes, and revokes old sessions', async () => {
		const adminId = await insertAdmin({
			username: 'synthetic_auth_account',
			email: 'synthetic-auth-account@example.test'
		});
		const otherId = await insertAdmin({
			username: 'synthetic_auth_other',
			email: 'synthetic-auth-other@example.test'
		});
		void otherId;
		const auth = makeService();
		const login = await auth.loginWithPassword({
			username: 'synthetic_auth_account',
			password: SYNTHETIC_PASSWORD
		});

		// Email change requires the current password and a valid, unique address.
		await expectConfigError(
			auth.changeEmail({
				adminId,
				currentPassword: 'wrong-password',
				newEmail: 'synthetic-auth-new@example.test'
			}),
			'auth.invalid_password',
			401
		);
		await expectConfigError(
			auth.changeEmail({
				adminId,
				currentPassword: SYNTHETIC_PASSWORD,
				newEmail: 'not-an-email'
			}),
			'auth.invalid_email',
			400
		);
		await expectConfigError(
			auth.changeEmail({
				adminId,
				currentPassword: SYNTHETIC_PASSWORD,
				newEmail: 'synthetic-auth-other@example.test'
			}),
			'auth.email_in_use',
			409
		);

		const updatedProfile = await auth.changeEmail({
			adminId,
			currentPassword: SYNTHETIC_PASSWORD,
			newEmail: 'synthetic-auth-new@example.test'
		});
		expect(updatedProfile.email).toBe('synthetic-auth-new@example.test');
		const emailAudit = await db
			.select()
			.from(auditLog)
			.where(eq(auditLog.action, 'auth.email_changed'));
		expect(emailAudit).toHaveLength(1);
		expect(JSON.stringify(emailAudit)).not.toContain('synthetic-auth-new@example.test');

		// Password change validates length/confirmation and rejects wrong current password.
		await expectConfigError(
			auth.changePassword({
				adminId,
				currentPassword: 'wrong-password',
				newPassword: 'new-synthetic-password'
			}),
			'auth.invalid_password',
			401
		);
		await expectConfigError(
			auth.changePassword({
				adminId,
				currentPassword: SYNTHETIC_PASSWORD,
				newPassword: 'short'
			}),
			'auth.password_too_short',
			400
		);
		await expectConfigError(
			auth.changePassword({
				adminId,
				currentPassword: SYNTHETIC_PASSWORD,
				newPassword: 'new-synthetic-password',
				confirmPassword: 'different-synthetic-password'
			}),
			'auth.password_mismatch',
			400
		);

		const result = await auth.changePassword({
			adminId,
			currentPassword: SYNTHETIC_PASSWORD,
			newPassword: 'new-synthetic-password',
			confirmPassword: 'new-synthetic-password'
		});
		expect(result.adminId).toBe(adminId);
		expect(result.sessionsRevoked).toBe(1);
		expect(await db.select().from(sessions)).toHaveLength(0);
		expect(await auth.getSession(login.token)).toBeNull();

		const [row] = await db.select().from(admins).where(eq(admins.id, adminId));
		expect(row.passwordHash).not.toBe(SYNTHETIC_ADMIN_HASH);
		expect(await verifyPassword('new-synthetic-password', row.passwordHash)).toBe(true);
		expect(await verifyPassword(SYNTHETIC_PASSWORD, row.passwordHash)).toBe(false);
		expect(row.passwordChangedAt?.getTime()).toBe(clock.now().getTime());

		// Old password fails, new password works, and old session remains revoked.
		await expectConfigError(
			auth.loginWithPassword({
				username: 'synthetic_auth_account',
				password: SYNTHETIC_PASSWORD
			}),
			'auth.invalid_credentials',
			401
		);
		const relogin = await auth.loginWithPassword({
			username: 'synthetic_auth_account',
			password: 'new-synthetic-password'
		});
		expect(relogin.token).not.toBe(login.token);
		expect(await auth.getSession(login.token)).toBeNull();
		expect((await auth.getSession(relogin.token))?.profile.email).toBe(
			'synthetic-auth-new@example.test'
		);
	});

	it('issues generic lost-password responses, delivers a single-use expiring token via the mail hook, and revokes sessions on reset', async () => {
		const adminId = await insertAdmin({
			username: 'synthetic_auth_reset',
			email: 'synthetic-auth-reset@example.test'
		});
		const { mailer, sent } = makeMailer();
		const auth = makeService({ mail: mailer });

		const login = await auth.loginWithPassword({
			username: 'synthetic_auth_reset',
			password: SYNTHETIC_PASSWORD
		});

		const existing = await auth.requestPasswordReset({ email: 'synthetic-auth-reset@example.test' });
		expect(existing).toEqual({ message: GENERIC_PASSWORD_RESET_MESSAGE });
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			to: 'synthetic-auth-reset@example.test',
			username: 'synthetic_auth_reset'
		});
		expect(sent[0].resetUrl).toContain('/lost-password?token=');
		expect(sent[0].resetUrl).toContain(encodeURIComponent(sent[0].token));

		const unknown = await auth.requestPasswordReset({ email: 'nobody@example.test' });
		expect(unknown).toEqual({ message: GENERIC_PASSWORD_RESET_MESSAGE });
		expect(sent).toHaveLength(1);

		const invalidEmail = await auth.requestPasswordReset({ email: 'not-an-email' });
		expect(invalidEmail).toEqual({ message: GENERIC_PASSWORD_RESET_MESSAGE });

		const rows = await db.select().from(passwordResetTokens);
		expect(rows).toHaveLength(1);
		expect(rows[0].tokenHash).toBe(sha256Hex(sent[0].token));
		expect(rows[0].tokenHash).not.toContain(sent[0].token);

		// The token is never stored in audit messages or metadata.
		const audits = await db.select().from(auditLog);
		const auditText = JSON.stringify(audits);
		expect(auditText).not.toContain(sent[0].token);
		expect(auditText).not.toContain('synthetic-auth-reset@example.test');

		// Single-use reset.
		const consumed = await auth.consumePasswordReset({
			token: sent[0].token,
			newPassword: 'reset-synthetic-password',
			confirmPassword: 'reset-synthetic-password'
		});
		expect(consumed.adminId).toBe(adminId);
		expect(await db.select().from(sessions)).toHaveLength(0);
		expect(await auth.getSession(login.token)).toBeNull();

		await expectConfigError(
			auth.consumePasswordReset({
				token: sent[0].token,
				newPassword: 'another-synthetic-password'
			}),
			'auth.reset_token_invalid',
			400
		);

		const resetLogin = await auth.loginWithPassword({
			username: 'synthetic_auth_reset',
			password: 'reset-synthetic-password'
		});
		expect(resetLogin.token).toBeTruthy();

		// Expired token.
		await auth.requestPasswordReset({ email: 'synthetic-auth-reset@example.test' });
		expect(sent).toHaveLength(2);
		clock.advanceMinutes(61);
		await expectConfigError(
			auth.consumePasswordReset({
				token: sent[1].token,
				newPassword: 'expired-synthetic-password'
			}),
			'auth.reset_token_expired',
			400
		);

		// Mail hook failures stay generic and never leak the recipient or token.
		const failingAuth = makeService({
			mail: {
				sendPasswordReset() {
					throw new Error('synthetic smtp failure');
				}
			}
		});
		const failedMail = await failingAuth.requestPasswordReset({
			email: 'synthetic-auth-reset@example.test'
		});
		expect(failedMail).toEqual({ message: GENERIC_PASSWORD_RESET_MESSAGE });
		const mailFailedAudit = await db
			.select()
			.from(auditLog)
			.where(eq(auditLog.action, 'auth.password_reset.mail_failed'));
		expect(mailFailedAudit.length).toBeGreaterThanOrEqual(1);
		expect(JSON.stringify(mailFailedAudit)).not.toContain('synthetic-auth-reset@example.test');
	});

	it('claims a password-reset token atomically so only one concurrent consumer succeeds', async () => {
		const adminId = await insertAdmin({
			username: 'synthetic_auth_concurrent_reset',
			email: 'synthetic-auth-concurrent-reset@example.test'
		});
		const { mailer, sent } = makeMailer();
		const auth = makeService({ mail: mailer });
		await auth.requestPasswordReset({ email: 'synthetic-auth-concurrent-reset@example.test' });
		expect(sent).toHaveLength(1);

		// Use two independent DB connections so both transactions really race at MariaDB.
		const connection2 = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
			timezone: 'Z'
		});
		await connection2.query("SET time_zone = '+00:00'");
		const db2 = drizzle({ client: connection2 });
		const auth2 = new AuthService(db2, {
			clock,
			env: { PUBLIC_BASE_URL: 'https://bans.example.test' }
		});

		try {
			const [first, second] = await Promise.allSettled([
				auth.consumePasswordReset({
					token: sent[0].token,
					newPassword: 'concurrent-reset-password-a'
				}),
				auth2.consumePasswordReset({
					token: sent[0].token,
					newPassword: 'concurrent-reset-password-b'
				})
			]);
			const fulfilled = [first, second].filter((result) => result.status === 'fulfilled');
			const rejected = [first, second].filter(
				(result): result is PromiseRejectedResult => result.status === 'rejected'
			);
			expect(fulfilled).toHaveLength(1);
			expect(rejected).toHaveLength(1);
			expect(rejected[0].reason).toBeInstanceOf(ConfigError);
			expect((rejected[0].reason as ConfigError).code).toBe('auth.reset_token_invalid');
			expect((rejected[0].reason as ConfigError).status).toBe(400);

			const [admin] = await db.select().from(admins).where(eq(admins.id, adminId));
			const [passwordA, passwordB] = await Promise.all([
				verifyPassword('concurrent-reset-password-a', admin.passwordHash),
				verifyPassword('concurrent-reset-password-b', admin.passwordHash)
			]);
			expect([passwordA, passwordB].filter(Boolean)).toHaveLength(1);
			const [tokenRow] = await db.select().from(passwordResetTokens);
			expect(tokenRow.usedAt).not.toBeNull();
		} finally {
			await connection2.end();
		}
	});

	it('unions direct and group capabilities from the database and denies missing capabilities', async () => {
		const adminId = await insertAdmin({
			username: 'synthetic_auth_groups',
			capabilities: ['ban.create']
		});
		const now = clock.now();
		const [groupOne] = await db.insert(adminGroups).values({
			name: 'Synthetic Auth Moderators',
			capabilities: ['settings.manage', 'ban.create'],
			isOwner: false,
			createdAt: now,
			updatedAt: now
		});
		const [groupTwo] = await db.insert(adminGroups).values({
			name: 'Synthetic Auth Viewers',
			capabilities: ['group.view', 'unknown.legacy.cap'],
			isOwner: false,
			createdAt: now,
			updatedAt: now
		});
		await db.insert(adminGroupMembers).values([
			{ adminId, groupId: Number(groupOne.insertId), createdAt: now },
			{ adminId, groupId: Number(groupTwo.insertId), createdAt: now }
		]);

		const access = await loadAdminAccess(db, adminId);
		expect(access).not.toBeNull();
		expect(access?.permissions.isOwner).toBe(false);
		expect(access?.permissions.capabilities).toEqual([
			'ban.create',
			'group.view',
			'settings.manage'
		]);
		expect(hasCapability(access?.actor, 'settings.manage')).toBe(true);
		expect(hasCapability(access?.actor, 'ban.delete')).toBe(false);
		expect(() => requireCapability(access?.actor, 'ban.delete')).toThrow(ConfigError);

		// A group flagged owner grants owner and every included capability.
		await db
			.update(adminGroups)
			.set({ isOwner: true })
			.where(eq(adminGroups.id, Number(groupTwo.insertId)));
		const ownerAccess = await loadAdminAccess(db, adminId);
		expect(ownerAccess?.permissions.isOwner).toBe(true);
		expect(hasCapability(ownerAccess?.actor, 'ban.delete')).toBe(true);
		expect(hasCapability(ownerAccess?.actor, 'settings.manage')).toBe(true);
		expect(hasCapability(ownerAccess?.actor, OWNER_CAPABILITY)).toBe(true);

		// Legacy flags stored into groups map through the same catalog.
		const mapped = mapLegacyWebFlags(256 | 524288 | 8192);
		expect(mapped.capabilities).toEqual(
			['ban.create', 'ban.import', 'comm.create', 'protest.manage', 'settings.manage', 'steam.helpers'].sort()
		);
	});
});
