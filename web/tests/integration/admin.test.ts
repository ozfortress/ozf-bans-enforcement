import { fileURLToPath } from 'node:url';
import { asc, eq, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	AdminService,
	AuditQueryService,
	GroupService,
	generateTemporaryPassword,
	getCapabilityMatrix
} from '../../src/lib/server/admin';
import { AuthService } from '../../src/lib/server/auth/auth-service';
import { sha256Hex, verifyPassword } from '../../src/lib/server/auth/crypto';
import {
	createSession,
	findSessionByToken,
	loadAdminAccess
} from '../../src/lib/server/auth/sessions';
import type { Actor } from '../../src/lib/server/audit';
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
import { ConfigError } from '../../src/lib/server/errors';
import { seedDefaultSettings } from '../../src/lib/server/settings/service';
import { FakeClock } from '../helpers/clock';
import {
	SYNTHETIC_ADMIN_HASH,
	syntheticEmail
} from '../helpers/factories';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const PASSWORD = 'synthetic-adm-pass-123';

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

describe.skipIf(!servicesEnabled)('admin, group, audit-query, and account administration services', () => {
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
		await db.delete(admins);
		await db.delete(auditLog);
		await db.delete(settings);
		await seedDefaultSettings(db);
	});

	function adminService(
		overrides: Partial<ConstructorParameters<typeof AdminService>[1]> = {}
	): AdminService {
		return new AdminService(db, {
			clock,
			passwordRounds: 4,
			env: { PUBLIC_BASE_URL: 'https://bans.example.test' },
			...overrides
		});
	}

	function groupService(): GroupService {
		return new GroupService(db, { clock });
	}

	function auditService(): AuditQueryService {
		return new AuditQueryService(db, { clock });
	}

	async function insertAdmin(
		overrides: Partial<typeof admins.$inferInsert> & { username: string }
	): Promise<number> {
		const now = clock.now();
		const [result] = await db.insert(admins).values({
			email: syntheticEmail(overrides.username),
			passwordHash: SYNTHETIC_ADMIN_HASH,
			capabilities: [],
			isOwner: false,
			immunity: 0,
			isActive: true,
			steamId: null,
			steamIdLegacy: null,
			createdAt: now,
			updatedAt: now,
			...overrides
		});
		return Number(result.insertId);
	}

	async function actorFor(adminId: number): Promise<Actor> {
		const access = await loadAdminAccess(db, adminId);
		if (!access) throw new Error(`synthetic admin ${adminId} has no access record`);
		return access.actor;
	}

	async function insertGroupRaw(input: {
		name: string;
		capabilities: string[];
		isOwner?: boolean;
		position?: number;
	}): Promise<number> {
		const now = clock.now();
		const [result] = await db.insert(adminGroups).values({
			name: input.name,
			capabilities: input.capabilities,
			isOwner: input.isOwner === true,
			position: input.position ?? 0,
			createdAt: now,
			updatedAt: now
		});
		return Number(result.insertId);
	}

	async function addMembershipRaw(adminId: number, groupId: number): Promise<void> {
		await db.insert(adminGroupMembers).values({ adminId, groupId, createdAt: clock.now() });
	}

	async function allAudits() {
		return db.select().from(auditLog).orderBy(asc(auditLog.id));
	}

	it('exposes an assignable web capability matrix without server or owner pseudo-capabilities', () => {
		const matrix = getCapabilityMatrix();
		const ids = matrix.flatMap((group) => group.capabilities.map((capability) => capability.id));
		expect(ids).toContain('admin.view');
		expect(ids).toContain('group.edit');
		expect(ids).not.toContain('owner');
		expect(ids.every((id) => !/server|mod|rcon/i.test(id))).toBe(true);
		expect(
			matrix.every((group) =>
				group.capabilities.every((capability) => capability.assignable === true)
			)
		).toBe(true);
	});

	it('enforces owner-only and capability matrix rules across owner, managers, viewer, and limited admins', async () => {
		const ownerId = await insertAdmin({
			username: 'synthetic_adm_owner',
			capabilities: [],
			isOwner: true
		});
		const adminManagerId = await insertAdmin({
			username: 'synthetic_adm_manager',
			capabilities: ['admin.view', 'admin.create', 'admin.edit', 'admin.delete']
		});
		const groupManagerId = await insertAdmin({
			username: 'synthetic_adm_groupmgr',
			capabilities: ['group.view', 'group.create', 'group.edit', 'group.delete']
		});
		const viewerId = await insertAdmin({
			username: 'synthetic_adm_viewer',
			capabilities: ['admin.view']
		});
		const limitedId = await insertAdmin({
			username: 'synthetic_adm_limited',
			capabilities: ['ban.create']
		});
		const unionId = await insertAdmin({
			username: 'synthetic_adm_union',
			capabilities: ['admin.view']
		});
		const owner = await actorFor(ownerId);
		const adminManager = await actorFor(adminManagerId);
		const groupManager = await actorFor(groupManagerId);
		const viewer = await actorFor(viewerId);
		const limited = await actorFor(limitedId);
		const union = await actorFor(unionId);

		const adminSvc = adminService();
		const groupSvc = groupService();

		// Viewer: can list admins, but both emails and hashes are protected.
		const viewerList = await adminSvc.listAdmins({ actor: viewer });
		expect(viewerList.length).toBeGreaterThanOrEqual(5);
		expect(viewerList.every((item) => item.email === null)).toBe(true);
		expect(viewerList.every((item) => !('passwordHash' in item))).toBe(true);
		expect(JSON.stringify(viewerList)).not.toContain('@example.test');
		expect(JSON.stringify(viewerList)).not.toContain(SYNTHETIC_ADMIN_HASH);
		const viewerDetail = await adminSvc.getAdmin({ actor: viewer, adminId: ownerId });
		expect(viewerDetail.email).toBeNull();
		expect('passwordHash' in viewerDetail).toBe(false);
		await expectConfigError(
			adminSvc.getAdminEmail({ actor: viewer, adminId: ownerId }),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			adminSvc.createAdmin({
				actor: viewer,
				username: 'synthetic_adm_viewer_created',
				email: 'synthetic_adm_viewer_created@example.test',
				password: PASSWORD
			}),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			adminSvc.updateAdmin({ actor: viewer, adminId: ownerId, immunity: 1 }),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			adminSvc.deleteAdmin({ actor: viewer, adminId: limitedId }),
			'auth.forbidden',
			403
		);
		await expectConfigError(groupSvc.listGroups({ actor: viewer }), 'auth.forbidden', 403);
		await expectConfigError(
			auditService().searchAuditLog(viewer, {}),
			'auth.owner_required',
			403
		);

		// Limited admin: denied on every admin/group/audit surface.
		for (const attempt of [
			() => adminSvc.listAdmins({ actor: limited }),
			() => groupSvc.listGroups({ actor: limited }),
			() => groupSvc.createGroup({ actor: limited, name: 'synthetic_adm_nope' })
		]) {
			await expectConfigError(attempt(), 'auth.forbidden', 403);
		}

		// Escalation beyond caller capabilities is denied and audited.
		const escalation = await expectConfigError(
			adminSvc.createAdmin({
				actor: adminManager,
				username: 'synthetic_adm_escalated',
				email: 'synthetic_adm_escalated@example.test',
				password: PASSWORD,
				capabilities: ['ban.create']
			}),
			'admin.capability_escalation',
			403
		);
		expect(escalation.details?.reason).toBe('capability_escalation');
		await expectConfigError(
			adminSvc.createAdmin({
				actor: adminManager,
				username: 'synthetic_adm_new_owner',
				email: 'synthetic_adm_new_owner@example.test',
				password: PASSWORD,
				isOwner: true
			}),
			'auth.owner_required',
			403
		);

		// Allowed: admin manager creates and edits a lower-ranked admin.
		const created = await adminSvc.createAdmin({
			actor: adminManager,
			username: 'synthetic_adm_lower',
			email: 'synthetic_adm_lower@example.test',
			password: PASSWORD,
			capabilities: ['admin.view'],
			immunity: 2
		});
		expect(created.generatedPassword).toBeUndefined();
		expect(created.admin.capabilities).toEqual(['admin.view']);
		expect(JSON.stringify(created)).not.toContain('passwordHash');
		expect(created.admin.email).toBe('synthetic_adm_lower@example.test');
		const updated = await adminSvc.updateAdmin({
			actor: adminManager,
			adminId: created.admin.id,
			immunity: 7,
			capabilities: ['admin.view', 'admin.edit']
		});
		expect(updated.immunity).toBe(7);
		expect(updated.capabilities).toEqual(['admin.edit', 'admin.view']);

		await expectConfigError(
			adminSvc.updateAdmin({
				actor: adminManager,
				adminId: created.admin.id,
				capabilities: ['settings.manage']
			}),
			'admin.capability_escalation',
			403
		);
		await expectConfigError(
			adminSvc.updateAdmin({ actor: adminManager, adminId: ownerId, immunity: 9 }),
			'admin.owner_protected',
			403
		);
		await expectConfigError(
			adminSvc.updateAdmin({ actor: adminManager, adminId: adminManagerId, capabilities: ['admin.view'] }),
			'admin.self_demote_denied',
			403
		);
		await expectConfigError(
			adminSvc.deleteAdmin({ actor: adminManager, adminId: adminManagerId }),
			'admin.self_delete_denied',
			403
		);
		await expectConfigError(
			adminSvc.deleteAdmin({ actor: adminManager, adminId: ownerId }),
			'admin.owner_protected',
			403
		);
		// Non-owner cannot edit an admin holding capabilities the caller lacks.
		await expectConfigError(
			adminSvc.updateAdmin({ actor: adminManager, adminId: ownerId, username: 'synthetic_adm_x' }),
			'admin.owner_protected',
			403
		);
		const higherId = await insertAdmin({
			username: 'synthetic_adm_higher',
			capabilities: ['settings.manage']
		});
		await expectConfigError(
			adminSvc.updateAdmin({ actor: adminManager, adminId: higherId, immunity: 1 }),
			'admin.hierarchy_denied',
			403
		);
		await adminSvc.deleteAdmin({ actor: adminManager, adminId: created.admin.id });
		const afterDelete = await adminSvc.listAdmins({ actor: owner });
		expect(afterDelete.some((item) => item.id === created.admin.id)).toBe(false);
		const withRemoved = await adminSvc.listAdmins({ actor: owner, includeRemoved: true });
		expect(withRemoved.find((item) => item.id === created.admin.id)?.removedAt).not.toBeNull();

		// Group manager: subset capabilities allowed; escalation, owner groups, admin edits and audit denied.
		const ownGroup = await groupSvc.createGroup({
			actor: groupManager,
			name: 'synthetic_adm_own_group',
			capabilities: ['group.view', 'group.edit']
		});
		expect(ownGroup.capabilities).toEqual(['group.edit', 'group.view']);
		await expectConfigError(
			groupSvc.createGroup({
				actor: groupManager,
				name: 'synthetic_adm_escalate_group',
				capabilities: ['settings.manage']
			}),
			'admin.capability_escalation',
			403
		);
		await expectConfigError(
			groupSvc.createGroup({
				actor: groupManager,
				name: 'synthetic_adm_owner_group',
				isOwner: true
			}),
			'auth.owner_required',
			403
		);
		await expectConfigError(
			adminSvc.listAdmins({ actor: groupManager }),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			groupSvc.addGroupMember({ actor: groupManager, groupId: ownGroup.id, adminId: ownerId }),
			'auth.forbidden',
			403
		);

		// Owner creates an owner group; non-owner group manager cannot manage it.
		const ownerGroup = await groupSvc.createGroup({
			actor: owner,
			name: 'synthetic_adm_owner_group',
			isOwner: true
		});
		expect(ownerGroup.isOwner).toBe(true);
		await expectConfigError(
			groupSvc.updateGroup({
				actor: groupManager,
				groupId: ownerGroup.id,
				name: 'synthetic_adm_owner_group_renamed'
			}),
			'auth.owner_required',
			403
		);
		await expectConfigError(
			groupSvc.deleteGroup({ actor: groupManager, groupId: ownerGroup.id }),
			'auth.owner_required',
			403
		);

		// Effective capability union across direct grants and groups.
		const unionGroup = await groupSvc.createGroup({
			actor: owner,
			name: 'synthetic_adm_union_group',
			capabilities: ['admin.edit']
		});
		await groupSvc.addGroupMember({ actor: owner, groupId: unionGroup.id, adminId: unionId });
		const unionActor = await actorFor(unionId);
		expect(unionActor.capabilities).toEqual(['admin.edit', 'admin.view']);
		const unionTarget = await adminSvc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_union_target',
			email: 'synthetic_adm_union_target@example.test',
			password: PASSWORD,
			capabilities: ['admin.view']
		});
		const unionUpdated = await adminSvc.updateAdmin({
			actor: unionActor,
			adminId: unionTarget.admin.id,
			capabilities: ['admin.edit']
		});
		expect(unionUpdated.capabilities).toEqual(['admin.edit']);

		// Denied attempts are recorded with structured actor/target metadata.
		const audits = await allAudits();
		const denied = audits.find(
			(row) =>
				row.action === 'admin.create.denied' &&
				row.actorAdminId === adminManagerId &&
				(row.metadata as Record<string, unknown> | null)?.reason === 'capability_escalation'
		);
		expect(denied).toBeTruthy();
		const deniedMeta = denied!.metadata as {
			actor: { adminId: number; adminName: string };
			target: { type: string; id: number | null; name: string };
		};
		expect(deniedMeta.actor).toEqual({
			adminId: adminManagerId,
			adminName: 'synthetic_adm_manager'
		});
		expect(deniedMeta.target.type).toBe('admin');
		expect(deniedMeta.target.name).toBe('synthetic_adm_escalated');
		const emailDenied = audits.find(
			(row) => row.action === 'admin.email_view.denied' && row.actorAdminId === viewerId
		);
		expect(emailDenied).toBeTruthy();
		const auditDenied = audits.find(
			(row) => row.action === 'audit.query.denied' && row.actorAdminId === viewerId
		);
		expect(auditDenied?.severity).toBe('security');
	});

	it('rejects duplicate usernames, SteamIDs, and emails on create and update', async () => {
		const ownerId = await insertAdmin({ username: 'synthetic_adm_dup_owner', isOwner: true });
		const owner = await actorFor(ownerId);
		const svc = adminService();
		const steam2 = 'STEAM_0:1:900000101';
		const first = await svc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_dup',
			email: 'synthetic_adm_dup@example.test',
			steamId: steam2,
			password: PASSWORD,
			capabilities: ['admin.view']
		});
		expect(first.admin.steamId).toMatch(/^\d{17}$/);
		expect(first.admin.steamIdLegacy).toBe(steam2);
		const steam64 = first.admin.steamId!;

		await expectConfigError(
			svc.createAdmin({
				actor: owner,
				username: 'SYNTHETIC_ADM_DUP',
				email: 'synthetic_adm_dup2@example.test',
				password: PASSWORD
			}),
			'admin.username_in_use',
			409
		);
		await expectConfigError(
			svc.createAdmin({
				actor: owner,
				username: 'synthetic_adm_dup2',
				email: 'SYNTHETIC_ADM_DUP@EXAMPLE.TEST',
				password: PASSWORD
			}),
			'admin.email_in_use',
			409
		);
		await expectConfigError(
			svc.createAdmin({
				actor: owner,
				username: 'synthetic_adm_dup3',
				email: 'synthetic_adm_dup3@example.test',
				steamId: ` ${steam64} `,
				password: PASSWORD
			}),
			'admin.steam_id_in_use',
			409
		);

		const second = await svc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_dup_second',
			email: 'synthetic_adm_dup_second@example.test',
			steamId: 'STEAM_0:1:900000102',
			password: PASSWORD
		});
		await expectConfigError(
			svc.updateAdmin({ actor: owner, adminId: second.admin.id, username: 'synthetic_adm_dup' }),
			'admin.username_in_use',
			409
		);
		await expectConfigError(
			svc.updateAdmin({
				actor: owner,
				adminId: second.admin.id,
				email: 'synthetic_adm_dup@example.test'
			}),
			'admin.email_in_use',
			409
		);
		await expectConfigError(
			svc.updateAdmin({ actor: owner, adminId: second.admin.id, steamId: steam64 }),
			'admin.steam_id_in_use',
			409
		);
		// Updating an admin with its own unchanged values is not a duplicate.
		const selfUpdate = await svc.updateAdmin({
			actor: owner,
			adminId: first.admin.id,
			username: 'synthetic_adm_dup',
			email: 'synthetic_adm_dup@example.test'
		});
		expect(selfUpdate.username).toBe('synthetic_adm_dup');
	});

	it('generates password and reset tokens once without storing plaintext or revealing hashes', async () => {
		const ownerId = await insertAdmin({ username: 'synthetic_adm_tok_owner', isOwner: true });
		const owner = await actorFor(ownerId);
		const svc = adminService();

		const created = await svc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_tok_user',
			email: 'synthetic_adm_tok_user@example.test',
			capabilities: ['ban.create'],
			groupIds: []
		});
		expect(created.generatedPassword).toBeTruthy();
		expect(created.generatedPassword!.length).toBeGreaterThanOrEqual(12);
		expect(JSON.stringify(created)).not.toContain('passwordHash');
		const [row] = await db.select().from(admins).where(eq(admins.id, created.admin.id));
		expect(row.passwordHash).not.toContain(created.generatedPassword!);
		expect(await verifyPassword(created.generatedPassword!, row.passwordHash)).toBe(true);
		expect(await verifyPassword('wrong', row.passwordHash)).toBe(false);
		let audits = await allAudits();
		expect(JSON.stringify(audits)).not.toContain(created.generatedPassword!);
		expect(JSON.stringify(audits)).not.toContain('@example.test');

		// Password generation helper never stores or logs the generated value.
		const generated = await svc.generatePassword({ actor: owner });
		expect(generated.password.length).toBeGreaterThanOrEqual(12);
		audits = await allAudits();
		expect(JSON.stringify(audits)).not.toContain(generated.password);
		const manualGenerated = generateTemporaryPassword(24);
		expect(manualGenerated).toHaveLength(24);
		expect(manualGenerated).not.toBe(generateTemporaryPassword(24));

		// Reset tokens: raw token returned once, only its SHA-256 hash is stored.
		const firstToken = await svc.issuePasswordResetToken({
			actor: owner,
			adminId: created.admin.id
		});
		expect(firstToken.token.length).toBeGreaterThanOrEqual(32);
		const firstRows = await db
			.select()
			.from(passwordResetTokens)
			.where(eq(passwordResetTokens.adminId, created.admin.id));
		expect(firstRows).toHaveLength(1);
		expect(firstRows[0].tokenHash).toBe(sha256Hex(firstToken.token));
		expect(firstRows[0].tokenHash).not.toBe(firstToken.token);
		expect(firstRows[0].usedAt).toBeNull();
		expect(firstRows[0].expiresAt.getTime()).toBe(clock.now().getTime() + 60 * 60_000);

		clock.advanceMinutes(5);
		const secondToken = await svc.issuePasswordResetToken({
			actor: owner,
			adminId: created.admin.id,
			expiresInMinutes: 30
		});
		const tokenRows = await db
			.select()
			.from(passwordResetTokens)
			.where(eq(passwordResetTokens.adminId, created.admin.id))
			.orderBy(asc(passwordResetTokens.id));
		expect(tokenRows).toHaveLength(2);
		expect(tokenRows[0].usedAt?.getTime()).toBe(clock.now().getTime());
		expect(tokenRows[1].tokenHash).toBe(sha256Hex(secondToken.token));
		expect(tokenRows[1].expiresAt.getTime()).toBe(clock.now().getTime() + 30 * 60_000);

		const session = await createSession(db, {
			adminId: created.admin.id,
			ttlMinutes: 60,
			clock
		});
		const auth = new AuthService(db, {
			clock,
			env: { PUBLIC_BASE_URL: 'https://bans.example.test' }
		});
		await expectConfigError(
			auth.consumePasswordReset({ token: firstToken.token, newPassword: 'synthetic-new-password-1' }),
			'auth.reset_token_invalid',
			400
		);
		await auth.consumePasswordReset({
			token: secondToken.token,
			newPassword: 'synthetic-new-password-1'
		});
		await expectConfigError(
			auth.consumePasswordReset({ token: secondToken.token, newPassword: 'synthetic-new-password-2' }),
			'auth.reset_token_invalid',
			400
		);
		expect(await findSessionByToken(db, session.token, clock)).toBeNull();
		audits = await allAudits();
		expect(JSON.stringify(audits)).not.toContain(secondToken.token);
		expect(JSON.stringify(audits)).not.toContain(firstToken.token);
		expect(JSON.stringify(audits)).not.toContain('@example.test');

		// Invite issues an unusable password plus a one-time reset token and mail hook.
		const sent: Array<{ to: string; username: string; token: string }> = [];
		const inviteSvc = adminService({
			mail: {
				sendPasswordReset(input) {
					sent.push({ to: input.to, username: input.username, token: input.token });
				}
			}
		});
		const invite = await inviteSvc.inviteAdmin({
			actor: owner,
			username: 'synthetic_adm_invited',
			email: 'synthetic_adm_invited@example.test',
			capabilities: ['admin.view']
		});
		expect(invite.token.length).toBeGreaterThanOrEqual(32);
		expect(invite.resetUrl).toContain('/lost-password?token=');
		expect(sent).toHaveLength(1);
		expect(sent[0].token).toBe(invite.token);
		expect(sent[0].to).toBe('synthetic_adm_invited@example.test');
		const inviteRows = await db
			.select()
			.from(passwordResetTokens)
			.where(eq(passwordResetTokens.adminId, invite.admin.id));
		expect(inviteRows).toHaveLength(1);
		expect(inviteRows[0].tokenHash).toBe(sha256Hex(invite.token));
		const [invitedRow] = await db.select().from(admins).where(eq(admins.id, invite.admin.id));
		expect(await verifyPassword(invite.token, invitedRow.passwordHash)).toBe(false);
		expect(JSON.stringify(invite)).not.toContain('passwordHash');
		audits = await allAudits();
		expect(JSON.stringify(audits)).not.toContain(invite.token);
		expect(JSON.stringify(audits)).not.toContain('synthetic_adm_invited@example.test');

		// Admin-initiated password reset revokes sessions and returns generated password once.
		const resetSession = await createSession(db, {
			adminId: invite.admin.id,
			ttlMinutes: 60,
			clock
		});
		const resetResult = await svc.setAdminPassword({
			actor: owner,
			adminId: invite.admin.id
		});
		expect(resetResult.generatedPassword).toBeTruthy();
		expect(resetResult.sessionsRevoked).toBe(1);
		expect(await findSessionByToken(db, resetSession.token, clock)).toBeNull();
		const [resetRow] = await db.select().from(admins).where(eq(admins.id, invite.admin.id));
		expect(await verifyPassword(resetResult.generatedPassword!, resetRow.passwordHash)).toBe(true);
		await expectConfigError(
			svc.setAdminPassword({
				actor: owner,
				adminId: invite.admin.id,
				newPassword: 'short'
			}),
			'admin.invalid_password',
			400
		);
		await expectConfigError(
			svc.setAdminPassword({ actor: owner, adminId: ownerId, newPassword: PASSWORD }),
			'admin.self_password_change_required',
			403
		);
		audits = await allAudits();
		expect(JSON.stringify(audits)).not.toContain(resetResult.generatedPassword!);
	});

	it('protects the last owner and blocks self-delete and self-demote', async () => {
		const ownerId = await insertAdmin({ username: 'synthetic_adm_last_owner', isOwner: true });
		const owner = await actorFor(ownerId);
		const adminSvc = adminService();
		const groupSvc = groupService();

		await expectConfigError(
			adminSvc.updateAdmin({ actor: owner, adminId: ownerId, isOwner: false }),
			'admin.self_demote_denied',
			403
		);
		await expectConfigError(
			adminSvc.deleteAdmin({ actor: owner, adminId: ownerId }),
			'admin.self_delete_denied',
			403
		);
		await expectConfigError(
			adminSvc.updateAdmin({ actor: owner, adminId: ownerId, isActive: false }),
			'admin.self_delete_denied',
			403
		);
		const [stillOwner] = await db.select().from(admins).where(eq(admins.id, ownerId));
		expect(stillOwner.isOwner).toBe(true);
		expect(stillOwner.isActive).toBe(true);

		// With a second owner, deleting the other owner is allowed.
		const owner2Id = await insertAdmin({ username: 'synthetic_adm_second_owner', isOwner: true });
		await adminSvc.deleteAdmin({ actor: owner, adminId: owner2Id, reason: 'synthetic cleanup' });
		expect(await allAudits()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					action: 'admin.delete.denied',
					actorAdminId: ownerId,
					severity: 'security'
				}),
				expect.objectContaining({ action: 'admin.deleted', actorAdminId: ownerId })
			])
		);

		// A sole owner derived from an owner group cannot remove the last ownership.
		await db.delete(admins).where(eq(admins.id, ownerId));
		await db.delete(auditLog);
		const groupOwnerId = await insertAdmin({
			username: 'synthetic_adm_group_owner',
			capabilities: [],
			isOwner: false
		});
		const ownerGroupId = await insertGroupRaw({
			name: 'synthetic_adm_sole_owner_group',
			capabilities: [],
			isOwner: true
		});
		await addMembershipRaw(groupOwnerId, ownerGroupId);
		const groupOwner = await actorFor(groupOwnerId);
		expect(groupOwner.isOwner).toBe(true);

		await expectConfigError(
			groupSvc.deleteGroup({ actor: groupOwner, groupId: ownerGroupId }),
			'admin.last_owner_protected',
			403
		);
		await expectConfigError(
			groupSvc.updateGroup({ actor: groupOwner, groupId: ownerGroupId, isOwner: false }),
			'admin.last_owner_protected',
			403
		);
		await expectConfigError(
			groupSvc.removeGroupMember({
				actor: groupOwner,
				groupId: ownerGroupId,
				adminId: groupOwnerId
			}),
			'admin.last_owner_protected',
			403
		);
		await expectConfigError(
			groupSvc.setAdminGroups({ actor: groupOwner, adminId: groupOwnerId, groupIds: [] }),
			'admin.last_owner_protected',
			403
		);
		const [groupStill] = await db
			.select()
			.from(adminGroups)
			.where(eq(adminGroups.id, ownerGroupId));
		expect(groupStill.isOwner).toBe(true);
		const members = await db
			.select()
			.from(adminGroupMembers)
			.where(eq(adminGroupMembers.groupId, ownerGroupId));
		expect(members).toHaveLength(1);
		const audits = await allAudits();
		expect(
			audits.filter(
				(row) =>
					(row.action ?? '').endsWith('.denied') &&
					(row.metadata as Record<string, unknown> | null)?.reason === 'last_owner'
			).length
		).toBeGreaterThanOrEqual(4);

		// Non-owner member cannot strip a capability from their own group.
		const selfDemoteId = await insertAdmin({
			username: 'synthetic_adm_self_demote',
			capabilities: ['admin.view', 'admin.edit', 'group.view', 'group.edit', 'group.delete']
		});
		const limitedGroupId = await insertGroupRaw({
			name: 'synthetic_adm_self_demote_group',
			capabilities: ['ban.create']
		});
		await addMembershipRaw(selfDemoteId, limitedGroupId);
		const selfDemote = await actorFor(selfDemoteId);
		const beforeCaps = selfDemote.capabilities ?? [];
		expect(beforeCaps).toContain('ban.create');
		await expectConfigError(
			groupSvc.updateGroup({ actor: selfDemote, groupId: limitedGroupId, capabilities: ['group.view'] }),
			'admin.self_demote_denied',
			403
		);
		await expectConfigError(
			groupSvc.deleteGroup({ actor: selfDemote, groupId: limitedGroupId }),
			'admin.self_demote_denied',
			403
		);
		await expectConfigError(
			groupSvc.removeGroupMember({
				actor: selfDemote,
				groupId: limitedGroupId,
				adminId: selfDemoteId
			}),
			'admin.self_demote_denied',
			403
		);
	});

	it('manages groups, filtering, membership, and protects owner groups from non-owners', async () => {
		const ownerId = await insertAdmin({ username: 'synthetic_adm_grp_owner', isOwner: true });
		const groupManagerId = await insertAdmin({
			username: 'synthetic_adm_grp_manager',
			capabilities: ['group.view', 'group.create', 'group.edit', 'group.delete']
		});
		const owner = await actorFor(ownerId);
		const groupManager = await actorFor(groupManagerId);
		const svc = groupService();
		const adminSvc = adminService();

		const ops = await svc.createGroup({
			actor: owner,
			name: 'synthetic_adm_ops',
			capabilities: ['ban.create', 'admin.view'],
			position: 2
		});
		const view = await svc.createGroup({
			actor: owner,
			name: 'synthetic_adm_view',
			capabilities: ['admin.view'],
			position: 1
		});
		expect(ops.position).toBe(2);
		await expectConfigError(
			svc.createGroup({
				actor: owner,
				name: 'SYNTHETIC_ADM_OPS',
				capabilities: ['admin.view']
			}),
			'group.name_in_use',
			409
		);
		await expectConfigError(
			svc.createGroup({
				actor: owner,
				name: 'synthetic_adm_bad_cap',
				capabilities: ['owner']
			}),
			'group.invalid_capability',
			400
		);
		await expectConfigError(
			svc.createGroup({
				actor: owner,
				name: 'synthetic_adm_unknown_cap',
				capabilities: ['server.register']
			}),
			'group.invalid_capability',
			400
		);

		const searched = await svc.listGroups({ actor: owner, search: 'OPS' });
		expect(searched.map((group) => group.name)).toEqual(['synthetic_adm_ops']);
		const byCapability = await svc.listGroups({ actor: owner, capability: 'ban.create' });
		expect(byCapability.map((group) => group.name)).toEqual(['synthetic_adm_ops']);
		expect((await svc.listGroups({ actor: owner, capability: 'settings.manage' })).length).toBe(0);
		await expectConfigError(
			svc.listGroups({ actor: owner, capability: 'not.real' }),
			'group.invalid_capability',
			400
		);
		const ordered = await svc.listGroups({ actor: owner });
		expect(ordered[0].id).toBe(view.id);
		expect(ordered[1].id).toBe(ops.id);

		const member = await adminSvc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_member',
			email: 'synthetic_adm_member@example.test',
			password: PASSWORD,
			capabilities: ['ban.create']
		});
		await svc.addGroupMember({ actor: owner, groupId: ops.id, adminId: member.admin.id });
		await expectConfigError(
			svc.addGroupMember({ actor: owner, groupId: ops.id, adminId: member.admin.id }),
			'group.member_exists',
			409
		);
		const filteredByGroup = await adminSvc.listAdmins({
			actor: owner,
			groupId: ops.id
		});
		expect(filteredByGroup.map((item) => item.id)).toEqual([member.admin.id]);
		expect(filteredByGroup[0].groups).toEqual([
			{ id: ops.id, name: 'synthetic_adm_ops', isOwner: false }
		]);
		const filteredByCapability = await adminSvc.listAdmins({
			actor: owner,
			capability: 'ban.create'
		});
		expect(filteredByCapability.map((item) => item.id)).toContain(member.admin.id);
		const filteredBySearch = await adminSvc.listAdmins({ actor: owner, search: 'MEMBER' });
		expect(filteredBySearch.map((item) => item.id)).toContain(member.admin.id);
		const filteredByEmail = await adminSvc.listAdmins({
			actor: owner,
			search: 'synthetic_adm_member@example.test'
		});
		expect(filteredByEmail.map((item) => item.id)).toEqual([member.admin.id]);

		const groupsView = await svc.getGroup({ actor: owner, groupId: ops.id });
		expect(groupsView.memberCount).toBe(1);
		expect(groupsView.members[0].username).toBe('synthetic_adm_member');

		await svc.setAdminGroups({
			actor: owner,
			adminId: member.admin.id,
			groupIds: [view.id]
		});
		expect(
			(await adminSvc.listAdmins({ actor: owner, groupId: ops.id })).some(
				(item) => item.id === member.admin.id
			)
		).toBe(false);
		expect(
			(await adminSvc.listAdmins({ actor: owner, groupId: view.id })).map((item) => item.id)
		).toEqual([member.admin.id]);
		await svc.removeGroupMember({ actor: owner, groupId: view.id, adminId: member.admin.id });
		await expectConfigError(
			svc.removeGroupMember({ actor: owner, groupId: view.id, adminId: member.admin.id }),
			'group.member_not_found',
			404
		);
		await expectConfigError(
			svc.removeGroupMember({ actor: owner, groupId: view.id, adminId: 9_999_999 }),
			'admin.not_found',
			404
		);

		const updated = await svc.updateGroup({
			actor: owner,
			groupId: view.id,
			name: 'synthetic_adm_view_renamed',
			capabilities: ['admin.view', 'admin.edit'],
			position: 3
		});
		expect(updated.name).toBe('synthetic_adm_view_renamed');
		expect(updated.capabilities).toEqual(['admin.edit', 'admin.view']);
		expect(updated.position).toBe(3);
		await expectConfigError(
			svc.updateGroup({ actor: owner, groupId: view.id, name: 'synthetic_adm_ops' }),
			'group.name_in_use',
			409
		);

		// Group manager cannot edit a higher-ranked group or list admins.
		const highGroup = await svc.createGroup({
			actor: owner,
			name: 'synthetic_adm_high_group',
			capabilities: ['settings.manage']
		});
		await expectConfigError(
			svc.updateGroup({ actor: groupManager, groupId: highGroup.id, name: 'synthetic_adm_low' }),
			'admin.hierarchy_denied',
			403
		);
		const own = await svc.createGroup({
			actor: groupManager,
			name: 'synthetic_adm_manager_group',
			capabilities: ['group.view']
		});
		expect(own.capabilities).toEqual(['group.view']);

		await svc.deleteGroup({ actor: owner, groupId: ops.id });
		expect((await svc.listGroups({ actor: owner })).some((group) => group.id === ops.id)).toBe(
			false
		);
		await expectConfigError(
			svc.getGroup({ actor: owner, groupId: ops.id }),
			'group.not_found',
			404
		);
		const membersAfterDelete = await db
			.select()
			.from(adminGroupMembers)
			.where(eq(adminGroupMembers.groupId, ops.id));
		expect(membersAfterDelete).toHaveLength(0);
	});

	it('revokes sessions with own-only-session and owner protections', async () => {
		const ownerId = await insertAdmin({ username: 'synthetic_adm_sess_owner', isOwner: true });
		const managerId = await insertAdmin({
			username: 'synthetic_adm_sess_manager',
			capabilities: ['admin.view', 'admin.create', 'admin.edit', 'admin.delete']
		});
		const limitedId = await insertAdmin({
			username: 'synthetic_adm_sess_limited',
			capabilities: ['ban.create']
		});
		const owner = await actorFor(ownerId);
		const manager = await actorFor(managerId);
		const limited = await actorFor(limitedId);
		const svc = adminService();

		const created = await svc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_sess_target',
			email: 'synthetic_adm_sess_target@example.test',
			password: PASSWORD,
			capabilities: ['admin.view']
		});
		const targetId = created.admin.id;
		const target = await actorFor(targetId);
		const first = await createSession(db, { adminId: targetId, ttlMinutes: 60, clock });

		const listed = await svc.listAdminSessions({
			actor: target,
			adminId: targetId,
			currentSessionId: first.sessionId
		});
		expect(listed).toHaveLength(1);
		expect(listed[0].isCurrent).toBe(true);
		expect('tokenHash' in listed[0]).toBe(false);
		expect(JSON.stringify(listed)).not.toContain(first.token);

		// Revoking all own sessions when only one exists is denied and audited.
		await expectConfigError(
			svc.revokeAdminSessions({
				actor: target,
				adminId: targetId,
				currentSessionId: first.sessionId
			}),
			'admin.cannot_revoke_own_only_session',
			403
		);
		await expectConfigError(
			svc.revokeAdminSessions({
				actor: target,
				adminId: targetId,
				sessionId: first.sessionId
			}),
			'admin.cannot_revoke_own_only_session',
			403
		);
		expect(await findSessionByToken(db, first.token, clock)).not.toBeNull();

		const second = await createSession(db, { adminId: targetId, ttlMinutes: 60, clock });
		const revokedOther = await svc.revokeAdminSessions({
			actor: target,
			adminId: targetId,
			currentSessionId: first.sessionId
		});
		expect(revokedOther.revoked).toBe(1);
		expect(await findSessionByToken(db, second.token, clock)).toBeNull();
		expect(await findSessionByToken(db, first.token, clock)).not.toBeNull();
		// Now the surviving session is the only one and explicit revocation is denied.
		await expectConfigError(
			svc.revokeAdminSessions({ actor: target, adminId: targetId, sessionId: first.sessionId }),
			'admin.cannot_revoke_own_only_session',
			403
		);

		const third = await createSession(db, { adminId: targetId, ttlMinutes: 60, clock });
		const revokedOne = await svc.revokeAdminSessions({
			actor: target,
			adminId: targetId,
			sessionId: third.sessionId
		});
		expect(revokedOne.revoked).toBe(1);
		expect(await findSessionByToken(db, first.token, clock)).not.toBeNull();

		// Owner and admin.edit can revoke another admin's sessions.
		await expectConfigError(
			svc.revokeAdminSessions({ actor: limited, adminId: ownerId }),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			svc.revokeAdminSessions({ actor: manager, adminId: ownerId }),
			'admin.owner_protected',
			403
		);
		const managerRevoke = await svc.revokeAdminSessions({ actor: manager, adminId: targetId });
		expect(managerRevoke.revoked).toBe(1);
		expect(await findSessionByToken(db, first.token, clock)).toBeNull();

		await createSession(db, { adminId: targetId, ttlMinutes: 60, clock });
		const ownerRevoke = await svc.revokeAdminSessions({ actor: owner, adminId: targetId });
		expect(ownerRevoke.revoked).toBe(1);

		const audits = await allAudits();
		const ownDenied = audits.filter(
			(row) =>
				row.action === 'admin.sessions_revoke.denied' &&
				(row.metadata as Record<string, unknown> | null)?.reason === 'own_only_session'
		);
		expect(ownDenied.length).toBeGreaterThanOrEqual(3);
		expect(ownDenied.every((row) => row.severity === 'security')).toBe(true);
		expect(
			audits.some(
				(row) =>
					row.action === 'admin.sessions_revoke.denied' &&
					row.actorAdminId === limitedId
			)
		).toBe(true);
	});

	it('searches audit rows by actor, type, date, severity and text and keeps audit rows immutable', async () => {
		clock.set('2026-12-19T00:00:00.000Z');
		const ownerId = await insertAdmin({
			username: 'synthetic_adm_audit_owner',
			email: 'synthetic_adm_audit_owner@example.test',
			isOwner: true
		});
		const limitedId = await insertAdmin({
			username: 'synthetic_adm_audit_limited',
			capabilities: ['ban.create']
		});
		const owner = await actorFor(ownerId);
		const limited = await actorFor(limitedId);
		const adminSvc = adminService();
		const groupSvc = groupService();
		const auditSvc = auditService();

		const userA = await adminSvc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_audit_user_a',
			email: 'synthetic_adm_audit_user_a@example.test',
			password: PASSWORD,
			capabilities: ['admin.view']
		});
		clock.advanceHours(1);
		const t1 = clock.now();
		const group = await groupSvc.createGroup({
			actor: owner,
			name: 'synthetic_adm_audit_group',
			capabilities: ['ban.create']
		});
		clock.advanceHours(1);
		const t2 = clock.now();
		await adminSvc.updateAdmin({
			actor: owner,
			adminId: userA.admin.id,
			immunity: 5
		});
		clock.advanceHours(1);
		await expectConfigError(adminSvc.listAdmins({ actor: limited }), 'auth.forbidden', 403);
		clock.advanceHours(1);
		const t4 = clock.now();
		const userB = await adminSvc.createAdmin({
			actor: owner,
			username: 'synthetic_adm_audit_user_b',
			email: 'synthetic_adm_audit_user_b@example.test',
			password: PASSWORD,
			capabilities: ['admin.view']
		});

		const allBefore = await allAudits();
		expect(allBefore.length).toBeGreaterThanOrEqual(5);

		const createdByOwner = await auditSvc.searchAuditLog(owner, {
			actorAdminId: ownerId,
			action: 'admin.created'
		});
		expect(createdByOwner.total).toBe(2);
		expect(createdByOwner.rows.map((row) => row.entityId)).toEqual([
			userB.admin.id,
			userA.admin.id
		]);
		expect(createdByOwner.rows.every((row) => row.actorAdminId === ownerId)).toBe(true);

		const byActorName = await auditSvc.searchAuditLog(owner, {
			actorName: 'AUDIT_LIMITED'
		});
		expect(byActorName.total).toBe(1);
		expect(byActorName.rows[0].action).toBe('admin.list.denied');
		expect(byActorName.rows[0].severity).toBe('security');

		const byEntity = await auditSvc.searchAuditLog(owner, {
			entityType: 'admin',
			entityId: userA.admin.id
		});
		expect(byEntity.total).toBe(2);
		expect(byEntity.rows.map((row) => row.action)).toEqual([
			'admin.updated',
			'admin.created'
		]);

		const byDate = await auditSvc.searchAuditLog(owner, { from: t1, to: t2 });
		expect(byDate.total).toBe(2);
		expect(byDate.rows.map((row) => row.action)).toEqual([
			'admin.updated',
			'group.created'
		]);
		expect(byDate.rows.every((row) => row.createdAt.getTime() >= t1.getTime() && row.createdAt.getTime() <= t2.getTime())).toBe(true);

		const fromT4 = await auditSvc.searchAuditLog(owner, { from: t4 });
		expect(fromT4.total).toBe(1);
		expect(fromT4.rows[0].action).toBe('admin.created');

		const bySeverity = await auditSvc.searchAuditLog(owner, { severity: 'security' });
		expect(bySeverity.total).toBe(1);
		expect(bySeverity.rows[0].action).toBe('admin.list.denied');

		const byPrefix = await auditSvc.searchAuditLog(owner, { action: 'group.*' });
		expect(byPrefix.total).toBe(1);
		expect(byPrefix.rows[0].entityId).toBe(group.id);

		const byText = await auditSvc.searchAuditLog(owner, { text: 'GROUP SYNTHETIC_ADM_AUDIT_GROUP CREATED' });
		expect(byText.total).toBe(1);
		expect(byText.rows[0].action).toBe('group.created');

		const page = await auditSvc.searchAuditLog(owner, { limit: 2, offset: 1 });
		expect(page.rows).toHaveLength(2);
		expect(page.total).toBe(allBefore.length);
		expect(page.limit).toBe(2);
		expect(page.offset).toBe(1);

		await expectConfigError(
			auditSvc.searchAuditLog(owner, { from: 'not-a-date' }),
			'audit.invalid_date',
			400
		);
		await expectConfigError(
			auditSvc.searchAuditLog(owner, { from: t2, to: t1 }),
			'audit.invalid_date',
			400
		);
		await expectConfigError(
			auditSvc.searchAuditLog(owner, { severity: 'loud' }),
			'audit.invalid_filter',
			400
		);
		await expectConfigError(
			auditSvc.searchAuditLog(owner, { limit: 9999 }),
			'audit.invalid_pagination',
			400
		);
		// Non-owner queries are denied and append a security audit row.
		await expectConfigError(
			auditSvc.searchAuditLog(limited, { entityType: 'admin' }),
			'auth.owner_required',
			403
		);
		await expectConfigError(
			auditSvc.searchAuditLog(limited, { entityType: 'admin' }),
			'auth.owner_required',
			403
		);

		// Existing audit rows are immutable: only the denied-query rows were appended.
		const allAfter = await allAudits();
		expect(allAfter.length).toBe(allBefore.length + 2);
		expect(allAfter.slice(0, allBefore.length)).toEqual(allBefore);
		expect(allAfter.slice(allBefore.length).map((row) => row.action)).toEqual([
			'audit.query.denied',
			'audit.query.denied'
		]);
		// Structured actor/target metadata is export-friendly and never holds PII/secrets.
		for (const row of allAfter) {
			if (row.action === 'admin.created' && row.entityId === userA.admin.id) {
				const metadata = row.metadata as {
					actor: { adminId: number; adminName: string };
					target: { type: string; id: number; name: string };
				};
				expect(metadata.actor).toEqual({
					adminId: ownerId,
					adminName: 'synthetic_adm_audit_owner'
				});
				expect(metadata.target).toEqual({
					type: 'admin',
					id: userA.admin.id,
					name: 'synthetic_adm_audit_user_a'
				});
			}
		}
		const serialized = JSON.stringify(allAfter);
		expect(serialized).not.toContain('@example.test');
		expect(serialized).not.toContain(PASSWORD);
		expect(serialized).not.toContain(SYNTHETIC_ADMIN_HASH);
		expect(serialized).not.toContain('$2y$');
		expect(serialized).not.toContain('$2b$');
	});

	it('rejects server-group admin assignment and SourceMod flag sync inputs', async () => {
		const ownerId = await insertAdmin({ username: 'synthetic_adm_srv_owner', isOwner: true });
		const owner = await actorFor(ownerId);
		const adminSvc = adminService();
		const groupSvc = groupService();

		for (const extra of [
			{ serverGroup: 1 },
			{ server_group: '1' },
			{ srvMask: '#99' },
			{ serverPassword: 'synthetic-server-pass' },
			{ sourcemodFlags: 'abcdef' }
		] as Array<Record<string, unknown>>) {
			await expectConfigError(
				adminSvc.createAdmin({
					actor: owner,
					username: `synthetic_adm_srv_${Object.keys(extra)[0]}`,
					email: `synthetic_adm_srv_${Object.keys(extra)[0]}@example.test`,
					password: PASSWORD,
					...extra
				} as unknown as Parameters<AdminService['createAdmin']>[0]),
				'admin.server_groups_unsupported',
				400
			);
			await expectConfigError(
				groupSvc.createGroup({
					actor: owner,
					name: `synthetic_adm_srv_${Object.keys(extra)[0]}`,
					...extra
				} as unknown as Parameters<GroupService['createGroup']>[0]),
				'group.server_groups_unsupported',
				400
			);
		}
		await expectConfigError(
			groupSvc.createGroup({
				actor: owner,
				name: 'synthetic_adm_srv_group_type',
				type: 'server'
			} as unknown as Parameters<GroupService['createGroup']>[0]),
			'group.server_groups_unsupported',
			400
		);
		const rows = await db
			.select()
			.from(admins)
			.where(like(admins.username, 'synthetic_adm_srv_%'));
		expect(rows.map((row) => row.username)).toEqual(['synthetic_adm_srv_owner']);
	});

	it('keeps account email and password changes working for admin-created accounts', async () => {
		const ownerId = await insertAdmin({
			username: 'synthetic_adm_acct_owner',
			email: 'synthetic_adm_acct_owner@example.test',
			isOwner: true
		});
		const owner = await actorFor(ownerId);
		const created = await adminService().createAdmin({
			actor: owner,
			username: 'synthetic_adm_acct_user',
			email: 'synthetic_adm_acct_user@example.test',
			password: PASSWORD,
			capabilities: ['ban.create']
		});
		const adminId = created.admin.id;
		const auth = new AuthService(db, {
			clock,
			env: { PUBLIC_BASE_URL: 'https://bans.example.test' }
		});
		const login = await auth.loginWithPassword({
			username: 'synthetic_adm_acct_user',
			password: PASSWORD
		});
		await expectConfigError(
			auth.changeEmail({
				adminId,
				currentPassword: 'wrong-password',
				newEmail: 'synthetic_adm_acct_new@example.test'
			}),
			'auth.invalid_password',
			401
		);
		await expectConfigError(
			auth.changeEmail({
				adminId,
				currentPassword: PASSWORD,
				newEmail: 'synthetic_adm_acct_owner@example.test'
			}),
			'auth.email_in_use',
			409
		);
		const changedEmail = await auth.changeEmail({
			adminId,
			currentPassword: PASSWORD,
			newEmail: 'synthetic_adm_acct_new@example.test'
		});
		expect(changedEmail.email).toBe('synthetic_adm_acct_new@example.test');
		const changedPassword = await auth.changePassword({
			adminId,
			currentPassword: PASSWORD,
			newPassword: 'synthetic-adm-acct-new-pass',
			confirmPassword: 'synthetic-adm-acct-new-pass'
		});
		expect(changedPassword.sessionsRevoked).toBeGreaterThanOrEqual(1);
		expect(await findSessionByToken(db, login.token, clock)).toBeNull();
		await expectConfigError(
			auth.loginWithPassword({ username: 'synthetic_adm_acct_user', password: PASSWORD }),
			'auth.invalid_credentials',
			401
		);
		const relogin = await auth.loginWithPassword({
			username: 'synthetic_adm_acct_user',
			password: 'synthetic-adm-acct-new-pass'
		});
		expect(relogin.profile.email).toBe('synthetic_adm_acct_new@example.test');
	});
});
