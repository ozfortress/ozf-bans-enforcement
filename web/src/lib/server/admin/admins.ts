import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import {
	authorizeOrDeny,
	defaultClock,
	type Actor,
	type AuditSink,
	type Authorizer,
	type Clock
} from '../audit';
import {
	hasCapability,
	isKnownCapability,
	mergeEffectiveCapabilities,
	normalizeStoredCapabilities
} from '../auth/capabilities';
import { hashPassword, randomToken, sha256Hex } from '../auth/crypto';
import { loadAdminAccess } from '../auth/sessions';
import type { AppDatabase } from '../database';
import {
	adminGroupMembers,
	adminGroups,
	admins,
	passwordResetTokens,
	sessions
} from '../db/schema';
import { ConfigError } from '../errors';
import { SettingsService } from '../settings/service';
import {
	ADMIN_USERNAME_MAX,
	assertNoServerAdminFields,
	buildAuditMetadata,
	capabilitiesSubset,
	countActiveOwners,
	denyWithAudit,
	duplicateKeyName,
	generateTemporaryPassword,
	lockAdminsForOwnerChange,
	missingCapabilities,
	normalizeEmail,
	normalizeSteamIdForAdmin,
	normalizeUsername,
	parseIdList,
	parseImmunity,
	parseOptionalPositiveId,
	parsePositiveId,
	validateCapabilitiesForStorage,
	writeAdminAudit,
	type AdminOperationOptions
} from './shared';

export type AdminRow = typeof admins.$inferSelect;
export type SessionRecord = typeof sessions.$inferSelect;

export interface AdminGroupRef {
	id: number;
	name: string;
	isOwner: boolean;
}

export interface AdminListItem {
	id: number;
	legacyId: number | null;
	username: string;
	steamId: string | null;
	steamIdLegacy: string | null;
	/** Null unless the caller holds `admin.edit` (or is an owner). */
	email: string | null;
	capabilities: string[];
	isOwner: boolean;
	isActive: boolean;
	removedAt: Date | null;
	immunity: number;
	lastLoginAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	groups: AdminGroupRef[];
	groupIds: number[];
	effectiveCapabilities: string[];
	effectiveIsOwner: boolean;
}

export interface AdminSessionView {
	id: number;
	adminId: number;
	rememberMe: boolean;
	expiresAt: Date;
	lastSeenAt: Date | null;
	createdAt: Date;
	expired: boolean;
	isCurrent: boolean;
}

export interface AdminServiceOptions extends AdminOperationOptions {
	env?: Readonly<Record<string, string | undefined>>;
	authorize?: Authorizer;
	mail?: AdminMailer;
	baseUrl?: string;
	resetTokenTtlMinutes?: number;
	passwordRounds?: number;
}

export interface AdminPasswordResetMail {
	to: string;
	username: string;
	token: string;
	resetUrl: string;
	expiresAt: Date;
}

export interface AdminMailer {
	sendPasswordReset(input: AdminPasswordResetMail): Promise<void> | void;
}

export interface ListAdminsInput {
	actor: Actor;
	search?: string;
	groupId?: number | string | null;
	capability?: string | null;
	includeRemoved?: boolean;
	includeInactive?: boolean;
	limit?: number | string;
	offset?: number | string;
}

export interface CreateAdminInput {
	actor: Actor;
	username: string;
	email: string;
	steamId?: string | null;
	/** Omit or pass null to generate a temporary password returned once. */
	password?: string | null;
	capabilities?: readonly string[];
	isOwner?: boolean;
	immunity?: number | string | null;
	groupIds?: ReadonlyArray<number | string>;
}

export interface InviteAdminInput {
	actor: Actor;
	username: string;
	email: string;
	steamId?: string | null;
	capabilities?: readonly string[];
	isOwner?: boolean;
	immunity?: number | string | null;
	groupIds?: ReadonlyArray<number | string>;
	expiresInMinutes?: number;
	sendMail?: boolean;
}

export interface UpdateAdminInput {
	actor: Actor;
	adminId: number | string;
	username?: string;
	email?: string;
	steamId?: string | null;
	capabilities?: readonly string[];
	isOwner?: boolean;
	immunity?: number | string | null;
	isActive?: boolean;
}

export interface DeleteAdminInput {
	actor: Actor;
	adminId: number | string;
	reason?: string | null;
}

export interface PasswordResetTokenResult {
	adminId: number;
	token: string;
	resetUrl: string;
	expiresAt: Date;
}

export interface ListAdminSessionsInput {
	actor: Actor;
	adminId: number | string;
	currentSessionId?: number | null;
}

export interface RevokeAdminSessionsInput {
	actor: Actor;
	adminId: number | string;
	sessionId?: number | string | null;
	currentSessionId?: number | null;
}

interface MembershipRow {
	adminId: number;
	groupId: number;
	name: string;
	isOwner: boolean;
	capabilities: string[];
	position: number;
}

class LastOwnerRollbackError extends Error {
	constructor() {
		super('last-owner rollback');
	}
}

function capabilityArray(raw: unknown): string[] {
	if (Array.isArray(raw)) return normalizeStoredCapabilities(raw);
	if (typeof raw === 'string') {
		try {
			const parsed = JSON.parse(raw);
			return Array.isArray(parsed) ? normalizeStoredCapabilities(parsed) : [];
		} catch {
			return [];
		}
	}
	return [];
}

function isActiveAdminRow(admin: Pick<AdminRow, 'isActive' | 'removedAt'>): boolean {
	return admin.isActive && admin.removedAt === null;
}

function sanitizeReason(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	return trimmed.slice(0, 500);
}

export class AdminService {
	readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly env: Readonly<Record<string, string | undefined>>;
	private readonly auditSink?: AuditSink;
	private readonly authorizer?: Authorizer;
	private readonly mail?: AdminMailer;
	private readonly baseUrl: string;
	private readonly resetTokenTtlMinutes: number;
	private readonly passwordRounds?: number;

	constructor(db: AppDatabase, options: AdminServiceOptions = {}) {
		this.db = db;
		this.clock = options.clock ?? defaultClock();
		this.env = options.env ?? process.env;
		this.auditSink = options.audit;
		this.authorizer = options.authorize;
		this.mail = options.mail;
		this.resetTokenTtlMinutes = options.resetTokenTtlMinutes ?? 60;
		this.passwordRounds = options.passwordRounds;
		const base = options.baseUrl ?? this.env.PUBLIC_BASE_URL ?? this.env.ORIGIN ?? 'http://localhost:5173';
		this.baseUrl = base.replace(/\/+$/, '');
	}

	private get opOptions(): { clock: Clock; audit?: AuditSink } {
		return { clock: this.clock, audit: this.auditSink };
	}

	private async checkCapability(
		actor: Actor,
		capability: string,
		actionBase: string,
		entityType: 'admin' | 'group',
		entityId: number | null,
		targetName?: string | null,
		extra: Record<string, unknown> = {}
	): Promise<void> {
		await authorizeOrDeny(
			this.db,
			{ actor, clock: this.clock, audit: this.auditSink, authorize: this.authorizer },
			capability,
			actionBase,
			entityType,
			entityId,
			buildAuditMetadata(actor, { type: entityType, id: entityId, name: targetName ?? null }, extra)
		);
	}

	private async deny(
		actor: Actor,
		actionBase: string,
		code: string,
		message: string,
		entityId: number | null,
		targetName?: string | null,
		reason?: string,
		metadata?: Record<string, unknown>,
		status = 403
	): Promise<never> {
		return denyWithAudit(this.db, this.opOptions, {
			actor,
			actionBase,
			code,
			message,
			status,
			entityType: 'admin',
			entityId,
			targetName,
			reason,
			metadata
		});
	}

	private async minPasswordLength(): Promise<number> {
		const settings = new SettingsService(this.db, { clock: this.clock, env: this.env });
		const all = await settings.getAll();
		const value = all['config.password.minlength'];
		return typeof value === 'number' && value > 0 ? value : 8;
	}

	private async validatePassword(password: unknown): Promise<string> {
		if (typeof password !== 'string' || password.length === 0) {
			throw new ConfigError('admin.invalid_password', 'A password is required', { status: 400 });
		}
		const min = await this.minPasswordLength();
		if (password.length < min) {
			throw new ConfigError(
				'admin.invalid_password',
				`Password must be at least ${min} characters`,
				{ status: 400, details: { minLength: min } }
			);
		}
		if (password.length > 255) {
			throw new ConfigError('admin.invalid_password', 'Password is too long', { status: 400 });
		}
		return password;
	}

	private async hashPasswordValue(password: string): Promise<string> {
		return hashPassword(password, this.passwordRounds);
	}

	private async loadMemberships(adminIds: number[]): Promise<Map<number, MembershipRow[]>> {
		const map = new Map<number, MembershipRow[]>();
		if (adminIds.length === 0) return map;
		const rows = await this.db
			.select({
				adminId: adminGroupMembers.adminId,
				groupId: adminGroups.id,
				name: adminGroups.name,
				isOwner: adminGroups.isOwner,
				capabilities: adminGroups.capabilities,
				position: adminGroups.position
			})
			.from(adminGroupMembers)
			.innerJoin(adminGroups, eq(adminGroups.id, adminGroupMembers.groupId))
			.where(inArray(adminGroupMembers.adminId, adminIds))
			.orderBy(asc(adminGroups.position), asc(adminGroups.name), asc(adminGroups.id));
		for (const row of rows) {
			const item: MembershipRow = {
				adminId: row.adminId,
				groupId: row.groupId,
				name: row.name,
				isOwner: row.isOwner === true,
				capabilities: capabilityArray(row.capabilities),
				position: row.position
			};
			const existing = map.get(row.adminId);
			if (existing) existing.push(item);
			else map.set(row.adminId, [item]);
		}
		return map;
	}

	private buildItem(
		admin: AdminRow,
		memberships: MembershipRow[],
		includeEmail: boolean
	): AdminListItem {
		const effective = mergeEffectiveCapabilities({
			directCapabilities: capabilityArray(admin.capabilities),
			isOwner: admin.isOwner,
			groups: memberships.map((group) => ({
				capabilities: group.capabilities,
				isOwner: group.isOwner
			}))
		});
		const groups = memberships.map((group) => ({
			id: group.groupId,
			name: group.name,
			isOwner: group.isOwner
		}));
		return {
			id: admin.id,
			legacyId: admin.legacyId,
			username: admin.username,
			steamId: admin.steamId,
			steamIdLegacy: admin.steamIdLegacy,
			email: includeEmail ? admin.email : null,
			capabilities: capabilityArray(admin.capabilities),
			isOwner: admin.isOwner === true,
			isActive: admin.isActive === true,
			removedAt: admin.removedAt,
			immunity: admin.immunity,
			lastLoginAt: admin.lastLoginAt,
			createdAt: admin.createdAt,
			updatedAt: admin.updatedAt,
			groups,
			groupIds: groups.map((group) => group.id).sort((a, b) => a - b),
			effectiveCapabilities: effective.capabilities,
			effectiveIsOwner: effective.isOwner
		};
	}

	private async loadItem(
		admin: AdminRow,
		includeEmail: boolean
	): Promise<AdminListItem> {
		const memberships = (await this.loadMemberships([admin.id])).get(admin.id) ?? [];
		return this.buildItem(admin, memberships, includeEmail);
	}

	private async findAdminRow(adminId: number): Promise<AdminRow | null> {
		const [row] = await this.db.select().from(admins).where(eq(admins.id, adminId)).limit(1);
		return row ?? null;
	}

	private async assertUniqueAdmin(
		db: AppDatabase,
		input: {
			username?: string;
			email?: string;
			steamId?: string | null;
			excludeId?: number;
		}
	): Promise<void> {
		const conditions = [];
		if (input.username !== undefined) conditions.push(eq(admins.username, input.username));
		if (input.email !== undefined) conditions.push(eq(admins.email, input.email));
		if (input.steamId !== undefined && input.steamId !== null) {
			conditions.push(eq(admins.steamId, input.steamId));
		}
		if (conditions.length === 0) return;
		const rows = await db
			.select({
				id: admins.id,
				username: admins.username,
				email: admins.email,
				steamId: admins.steamId
			})
			.from(admins)
			.where(or(...conditions));
		for (const row of rows) {
			if (input.excludeId !== undefined && row.id === input.excludeId) continue;
			if (
				input.username !== undefined &&
				row.username.toLowerCase() === input.username.toLowerCase()
			) {
				throw new ConfigError('admin.username_in_use', 'An admin with this username already exists', {
					status: 409,
					details: { field: 'username' }
				});
			}
			if (input.email !== undefined && row.email.toLowerCase() === input.email.toLowerCase()) {
				throw new ConfigError('admin.email_in_use', 'This email address is already in use', {
					status: 409,
					details: { field: 'email' }
				});
			}
			if (input.steamId && row.steamId === input.steamId) {
				throw new ConfigError('admin.steam_id_in_use', 'This Steam ID is already in use', {
					status: 409,
					details: { field: 'steamId' }
				});
			}
		}
	}

	private mapDuplicateError(error: unknown): unknown {
		const key = duplicateKeyName(error);
		if (!key) return error;
		if (key === 'uq_admins_username') {
			return new ConfigError('admin.username_in_use', 'An admin with this username already exists', {
				status: 409,
				details: { field: 'username' }
			});
		}
		if (key === 'uq_admins_email') {
			return new ConfigError('admin.email_in_use', 'This email address is already in use', {
				status: 409,
				details: { field: 'email' }
			});
		}
		if (key === 'uq_admins_steam_id') {
			return new ConfigError('admin.steam_id_in_use', 'This Steam ID is already in use', {
				status: 409,
				details: { field: 'steamId' }
			});
		}
		return error;
	}

	private async loadTargetAccess(target: AdminRow) {
		const access = await loadAdminAccess(this.db, target.id);
		if (access) return access;
		const memberships = (await this.loadMemberships([target.id])).get(target.id) ?? [];
		const permissions = mergeEffectiveCapabilities({
			directCapabilities: capabilityArray(target.capabilities),
			isOwner: target.isOwner,
			groups: memberships.map((group) => ({
				capabilities: group.capabilities,
				isOwner: group.isOwner
			}))
		});
		return { admin: target, permissions, actor: null };
	}

	private async assertManageableTarget(
		actor: Actor,
		target: AdminRow,
		actionBase: string,
		targetAccess?: { permissions: { capabilities: string[]; isOwner: boolean } }
	): Promise<{ permissions: { capabilities: string[]; isOwner: boolean } }> {
		const access = targetAccess ?? (await this.loadTargetAccess(target));
		const targetIsOwner = access.permissions.isOwner === true;
		if (targetIsOwner && actor.isOwner !== true) {
			await this.deny(
				actor,
				actionBase,
				'admin.owner_protected',
				'Only an owner can manage an owner account',
				target.id,
				target.username,
				'owner_protected'
			);
		}
		if (actor.isOwner !== true) {
			const actorCaps = actor.capabilities ?? [];
			const missing = missingCapabilities(access.permissions.capabilities, actorCaps);
			if (missing.length > 0) {
				await this.deny(
					actor,
					actionBase,
					'admin.hierarchy_denied',
					'Cannot manage an admin with capabilities you do not hold',
					target.id,
					target.username,
					'higher_ranked_admin',
					{ missingCapabilities: missing }
				);
			}
		}
		return { permissions: access.permissions };
	}

	private async loadGroupsByIds(groupIds: number[]): Promise<Array<typeof adminGroups.$inferSelect>> {
		if (groupIds.length === 0) return [];
		const rows = await this.db
			.select()
			.from(adminGroups)
			.where(inArray(adminGroups.id, groupIds));
		const byId = new Map(rows.map((row) => [row.id, row]));
		const missing = groupIds.filter((id) => !byId.has(id));
		if (missing.length > 0) {
			throw new ConfigError('admin.invalid_group', 'One or more groups do not exist', {
				status: 400,
				details: { groupIds: missing }
			});
		}
		return groupIds.map((id) => byId.get(id)!);
	}

	private async assertCanGrant(
		actor: Actor,
		actionBase: string,
		input: {
			entityId: number | null;
			targetName?: string | null;
			capabilities?: readonly string[];
			isOwner?: boolean;
			groups?: ReadonlyArray<typeof adminGroups.$inferSelect>;
		}
	): Promise<void> {
		if (input.isOwner === true && actor.isOwner !== true) {
			await this.deny(
				actor,
				actionBase,
				'auth.owner_required',
				'Only an owner can grant owner status',
				input.entityId,
				input.targetName,
				'owner_grant_requires_owner',
				undefined,
				403
			);
		}
		if (actor.isOwner === true) return;
		const actorCaps = actor.capabilities ?? [];
		const requested = [...(input.capabilities ?? [])];
		for (const group of input.groups ?? []) {
			if (group.isOwner === true) {
				await this.deny(
					actor,
					actionBase,
					'auth.owner_required',
					'Only an owner can assign an owner group',
					input.entityId,
					input.targetName,
					'owner_group_requires_owner',
					{ groupId: group.id },
					403
				);
			}
			requested.push(...capabilityArray(group.capabilities));
		}
		const missing = missingCapabilities(requested, actorCaps);
		if (missing.length > 0) {
			await this.deny(
				actor,
				actionBase,
				'admin.capability_escalation',
				'Cannot grant capabilities you do not hold',
				input.entityId,
				input.targetName,
				'capability_escalation',
				{ missingCapabilities: [...new Set(missing)].sort() }
			);
		}
	}

	private async insertGroupMemberships(
		tx: AppDatabase,
		adminId: number,
		groupIds: number[],
		at: Date
	): Promise<void> {
		for (const groupId of groupIds) {
			await tx
				.insert(adminGroupMembers)
				.values({ adminId, groupId, createdAt: at })
				.onDuplicateKeyUpdate({ set: { createdAt: at } });
		}
	}

	private async storeResetToken(
		tx: AppDatabase,
		adminId: number,
		now: Date,
		ttlMinutes: number
	): Promise<{ token: string; expiresAt: Date }> {
		const token = randomToken(32);
		const tokenHash = sha256Hex(token);
		const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);
		await tx
			.update(passwordResetTokens)
			.set({ usedAt: now })
			.where(and(eq(passwordResetTokens.adminId, adminId), isNull(passwordResetTokens.usedAt)));
		await tx.insert(passwordResetTokens).values({
			adminId,
			tokenHash,
			expiresAt,
			usedAt: null,
			createdAt: now
		});
		return { token, expiresAt };
	}

	async listAdmins(input: ListAdminsInput): Promise<AdminListItem[]> {
		const actor = input.actor;
		await this.checkCapability(actor, 'admin.view', 'admin.list', 'admin', null, null, {
			filters: {
				search: typeof input.search === 'string' && input.search.trim() !== '' ? true : false,
				groupId: input.groupId !== undefined && input.groupId !== null,
				capability: input.capability ?? null
			}
		});
		const includeEmail = hasCapability(actor, 'admin.edit');
		const groupId = parseOptionalPositiveId(input.groupId, 'admin.invalid_group', 'Invalid group filter');
		const capabilityFilter =
			input.capability === undefined || input.capability === null || input.capability === ''
				? null
				: input.capability;
		if (capabilityFilter !== null && !isKnownCapability(capabilityFilter)) {
			throw new ConfigError('admin.invalid_capability', 'Unknown capability filter', { status: 400 });
		}
		const limitRaw = input.limit === undefined ? 200 : Number(input.limit);
		const offsetRaw = input.offset === undefined ? 0 : Number(input.offset);
		if (
			!Number.isInteger(limitRaw) ||
			limitRaw < 1 ||
			limitRaw > 1000 ||
			!Number.isInteger(offsetRaw) ||
			offsetRaw < 0
		) {
			throw new ConfigError('admin.invalid_pagination', 'Invalid pagination values', { status: 400 });
		}

		const conditions = [];
		if (input.includeRemoved !== true) conditions.push(isNull(admins.removedAt));
		if (input.includeInactive !== true) conditions.push(sql`${admins.isActive} = 1`);
		const search = typeof input.search === 'string' ? input.search.trim().slice(0, 128) : '';
		if (search) {
			const searchConditions = [
				sql`LOCATE(LOWER(${search}), LOWER(COALESCE(${admins.username}, ''))) > 0`,
				sql`LOCATE(LOWER(${search}), LOWER(COALESCE(${admins.steamId}, ''))) > 0`,
				sql`LOCATE(LOWER(${search}), LOWER(COALESCE(${admins.steamIdLegacy}, ''))) > 0`
			];
			if (includeEmail) {
				searchConditions.push(
					sql`LOCATE(LOWER(${search}), LOWER(COALESCE(${admins.email}, ''))) > 0`
				);
			}
			conditions.push(or(...searchConditions)!);
		}
		const rows = await this.db
			.select()
			.from(admins)
			.where(conditions.length > 0 ? and(...conditions) : undefined)
			.orderBy(asc(admins.username), asc(admins.id));
		const membershipMap = await this.loadMemberships(rows.map((row) => row.id));
		let items = rows.map((row) =>
			this.buildItem(row, membershipMap.get(row.id) ?? [], includeEmail)
		);
		if (groupId !== undefined) {
			items = items.filter((item) => item.groupIds.includes(groupId));
		}
		if (capabilityFilter !== null) {
			items = items.filter((item) => item.effectiveCapabilities.includes(capabilityFilter));
		}
		return items.slice(offsetRaw, offsetRaw + limitRaw);
	}

	async getAdmin(input: { actor: Actor; adminId: number | string }): Promise<AdminListItem> {
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(input.actor, 'admin.view', 'admin.view', 'admin', adminId);
		const row = await this.findAdminRow(adminId);
		if (!row) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		return this.loadItem(row, hasCapability(input.actor, 'admin.edit'));
	}

	/** Explicit protected-email reader; requires admin.edit and is audited. */
	async getAdminEmail(input: {
		actor: Actor;
		adminId: number | string;
	}): Promise<{ adminId: number; email: string }> {
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(input.actor, 'admin.edit', 'admin.email_view', 'admin', adminId);
		const row = await this.findAdminRow(adminId);
		if (!row) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		return { adminId: row.id, email: row.email };
	}

	async createAdmin(
		input: CreateAdminInput
	): Promise<{ admin: AdminListItem; generatedPassword?: string }> {
		assertNoServerAdminFields(input, 'admin.server_groups_unsupported');
		const actor = input.actor;
		await this.checkCapability(actor, 'admin.create', 'admin.create', 'admin', null);
		const username = normalizeUsername(input.username);
		const email = normalizeEmail(input.email);
		const steam = normalizeSteamIdForAdmin(input.steamId);
		const capabilities = validateCapabilitiesForStorage(input.capabilities, 'admin');
		const immunity = parseImmunity(input.immunity);
		const groupIds = parseIdList(
			input.groupIds as unknown,
			'admin.invalid_group',
			'Invalid group identifier'
		);
		if (input.isOwner !== undefined && typeof input.isOwner !== 'boolean') {
			throw new ConfigError('admin.invalid_owner_flag', 'isOwner must be a boolean', { status: 400 });
		}
		const isOwner = input.isOwner === true;
		const groups = await this.loadGroupsByIds(groupIds);
		await this.assertCanGrant(actor, 'admin.create', {
			entityId: null,
			targetName: username,
			capabilities,
			isOwner,
			groups
		});

		let generatedPassword: string | undefined;
		let password: string;
		if (input.password === undefined || input.password === null) {
			generatedPassword = generateTemporaryPassword();
			password = generatedPassword;
		} else {
			password = await this.validatePassword(input.password);
		}
		const passwordHash = await this.hashPasswordValue(password);
		const now = this.clock.now();
		await this.assertUniqueAdmin(this.db, {
			username,
			email,
			steamId: steam.steamId
		});

		let adminId: number;
		try {
			adminId = await this.db.transaction(async (tx) => {
				const [result] = await tx.insert(admins).values({
					legacyId: null,
					username,
					steamId: steam.steamId,
					steamIdLegacy: steam.steamIdLegacy,
					email,
					passwordHash,
					capabilities,
					isOwner,
					immunity,
					isActive: true,
					failedLoginAttempts: 0,
					lockedUntil: null,
					lastLoginAt: null,
					passwordChangedAt: now,
					removedAt: null,
					createdAt: now,
					updatedAt: now
				});
				const newId = Number(result.insertId);
				await this.insertGroupMemberships(tx, newId, groupIds, now);
				return newId;
			});
		} catch (error) {
			throw this.mapDuplicateError(error);
		}

		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'admin.created',
			entityType: 'admin',
			entityId: adminId,
			targetName: username,
			message: `Admin ${username} created`,
			metadata: {
				username,
				capabilities,
				isOwner,
				immunity,
				groupIds,
				generatedPassword: generatedPassword !== undefined
			}
		});
		const row = (await this.findAdminRow(adminId))!;
		const item = await this.loadItem(row, hasCapability(actor, 'admin.edit'));
		return generatedPassword === undefined ? { admin: item } : { admin: item, generatedPassword };
	}

	async inviteAdmin(input: InviteAdminInput): Promise<{
		admin: AdminListItem;
		token: string;
		resetUrl: string;
		expiresAt: Date;
	}> {
		assertNoServerAdminFields(input, 'admin.server_groups_unsupported');
		const actor = input.actor;
		await this.checkCapability(actor, 'admin.create', 'admin.invite', 'admin', null);
		const username = normalizeUsername(input.username);
		const email = normalizeEmail(input.email);
		const steam = normalizeSteamIdForAdmin(input.steamId);
		const capabilities = validateCapabilitiesForStorage(input.capabilities, 'admin');
		const immunity = parseImmunity(input.immunity);
		const groupIds = parseIdList(
			input.groupIds as unknown,
			'admin.invalid_group',
			'Invalid group identifier'
		);
		const isOwner = input.isOwner === true;
		const groups = await this.loadGroupsByIds(groupIds);
		await this.assertCanGrant(actor, 'admin.invite', {
			entityId: null,
			targetName: username,
			capabilities,
			isOwner,
			groups
		});
		const ttl = input.expiresInMinutes ?? this.resetTokenTtlMinutes;
		if (!Number.isInteger(ttl) || ttl < 1 || ttl > 10_080) {
			throw new ConfigError('admin.invalid_expiry', 'Invalid invite expiry', { status: 400 });
		}
		await this.assertUniqueAdmin(this.db, {
			username,
			email,
			steamId: steam.steamId
		});
		const now = this.clock.now();
		const unusablePasswordHash = await this.hashPasswordValue(randomToken(48));
		let created: { adminId: number; token: string; expiresAt: Date };
		try {
			created = await this.db.transaction(async (tx) => {
				const [result] = await tx.insert(admins).values({
					legacyId: null,
					username,
					steamId: steam.steamId,
					steamIdLegacy: steam.steamIdLegacy,
					email,
					passwordHash: unusablePasswordHash,
					capabilities,
					isOwner,
					immunity,
					isActive: true,
					failedLoginAttempts: 0,
					lockedUntil: null,
					lastLoginAt: null,
					passwordChangedAt: null,
					removedAt: null,
					createdAt: now,
					updatedAt: now
				});
				const newId = Number(result.insertId);
				await this.insertGroupMemberships(tx, newId, groupIds, now);
				const reset = await this.storeResetToken(tx, newId, now, ttl);
				return { adminId: newId, token: reset.token, expiresAt: reset.expiresAt };
			});
		} catch (error) {
			throw this.mapDuplicateError(error);
		}

		const resetUrl = `${this.baseUrl}/lost-password?token=${encodeURIComponent(created.token)}`;
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'admin.invited',
			entityType: 'admin',
			entityId: created.adminId,
			targetName: username,
			message: `Invite issued for admin ${username}`,
			metadata: {
				username,
				capabilities,
				isOwner,
				immunity,
				groupIds,
				tokenIssued: true
			}
		});
		if (this.mail && input.sendMail !== false) {
			try {
				await this.mail.sendPasswordReset({
					to: email,
					username,
					token: created.token,
					resetUrl,
					expiresAt: created.expiresAt
				});
			} catch {
				await writeAdminAudit(this.db, this.opOptions, {
					actor,
					action: 'admin.invite.mail_failed',
					severity: 'error',
					entityType: 'admin',
					entityId: created.adminId,
					targetName: username,
					message: 'Invite email could not be sent',
					metadata: { username }
				});
			}
		}
		const row = (await this.findAdminRow(created.adminId))!;
		const item = await this.loadItem(row, hasCapability(actor, 'admin.edit'));
		return {
			admin: item,
			token: created.token,
			resetUrl,
			expiresAt: created.expiresAt
		};
	}

	async generatePassword(input: { actor: Actor }): Promise<{ password: string }> {
		await this.checkCapability(input.actor, 'admin.create', 'admin.password_generate', 'admin', null);
		const password = generateTemporaryPassword();
		await writeAdminAudit(this.db, this.opOptions, {
			actor: input.actor,
			action: 'admin.password_generated',
			entityType: 'admin',
			entityId: null,
			message: 'Temporary password generated for admin form',
			metadata: { generated: true }
		});
		return { password };
	}

	async issuePasswordResetToken(input: {
		actor: Actor;
		adminId: number | string;
		expiresInMinutes?: number;
	}): Promise<PasswordResetTokenResult> {
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(input.actor, 'admin.edit', 'admin.password_reset_issue', 'admin', adminId);
		const target = await this.findAdminRow(adminId);
		if (!target || !isActiveAdminRow(target)) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		await this.assertManageableTarget(input.actor, target, 'admin.password_reset_issue');
		const ttl = input.expiresInMinutes ?? this.resetTokenTtlMinutes;
		if (!Number.isInteger(ttl) || ttl < 1 || ttl > 10_080) {
			throw new ConfigError('admin.invalid_expiry', 'Invalid reset expiry', { status: 400 });
		}
		const now = this.clock.now();
		const stored = await this.db.transaction((tx) =>
			this.storeResetToken(tx, target.id, now, ttl)
		);
		const resetUrl = `${this.baseUrl}/lost-password?token=${encodeURIComponent(stored.token)}`;
		await writeAdminAudit(this.db, this.opOptions, {
			actor: input.actor,
			action: 'admin.password_reset_issued',
			entityType: 'admin',
			entityId: target.id,
			targetName: target.username,
			message: `Password reset token issued for ${target.username}`,
			metadata: { expiresAt: stored.expiresAt.toISOString(), tokenIssued: true }
		});
		return {
			adminId: target.id,
			token: stored.token,
			resetUrl,
			expiresAt: stored.expiresAt
		};
	}

	async setAdminPassword(input: {
		actor: Actor;
		adminId: number | string;
		newPassword?: string | null;
	}): Promise<{ adminId: number; sessionsRevoked: number; generatedPassword?: string }> {
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(input.actor, 'admin.edit', 'admin.password_reset', 'admin', adminId);
		const target = await this.findAdminRow(adminId);
		if (!target || !isActiveAdminRow(target)) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		if (target.id === input.actor.adminId) {
			await this.deny(
				input.actor,
				'admin.password_reset',
				'admin.self_password_change_required',
				'Use the account page to change your own password',
				target.id,
				target.username,
				'self_password_change_required'
			);
		}
		await this.assertManageableTarget(input.actor, target, 'admin.password_reset');
		let generatedPassword: string | undefined;
		let password: string;
		if (input.newPassword === undefined || input.newPassword === null) {
			generatedPassword = generateTemporaryPassword();
			password = generatedPassword;
		} else {
			password = await this.validatePassword(input.newPassword);
		}
		const passwordHash = await this.hashPasswordValue(password);
		const now = this.clock.now();
		const sessionsRevoked = await this.db.transaction(async (tx) => {
			await tx
				.update(admins)
				.set({
					passwordHash,
					passwordChangedAt: now,
					failedLoginAttempts: 0,
					lockedUntil: null,
					updatedAt: now
				})
				.where(eq(admins.id, target.id));
			const [deleted] = await tx.delete(sessions).where(eq(sessions.adminId, target.id));
			return Number(deleted.affectedRows ?? 0);
		});
		await writeAdminAudit(this.db, this.opOptions, {
			actor: input.actor,
			action: 'admin.password_reset',
			entityType: 'admin',
			entityId: target.id,
			targetName: target.username,
			message: `Password reset for admin ${target.username}`,
			metadata: { sessionsRevoked, generatedPassword: generatedPassword !== undefined }
		});
		return generatedPassword === undefined
			? { adminId: target.id, sessionsRevoked }
			: { adminId: target.id, sessionsRevoked, generatedPassword };
	}

	async updateAdmin(input: UpdateAdminInput): Promise<AdminListItem> {
		assertNoServerAdminFields(input, 'admin.server_groups_unsupported');
		const actor = input.actor;
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(actor, 'admin.edit', 'admin.update', 'admin', adminId);
		const target = await this.findAdminRow(adminId);
		if (!target || !isActiveAdminRow(target)) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		const targetAccess = await this.loadTargetAccess(target);
		await this.assertManageableTarget(actor, target, 'admin.update', targetAccess);

		const updates: Partial<typeof admins.$inferInsert> = {};
		const changedFields: string[] = [];
		const now = this.clock.now();

		let nextUsername = target.username;
		if (input.username !== undefined) {
			nextUsername = normalizeUsername(input.username);
			if (nextUsername !== target.username) {
				updates.username = nextUsername;
				changedFields.push('username');
			}
		}
		let nextEmail = target.email;
		if (input.email !== undefined) {
			nextEmail = normalizeEmail(input.email);
			if (nextEmail !== target.email) {
				updates.email = nextEmail;
				changedFields.push('email');
			}
		}
		let nextSteamId = target.steamId;
		let nextSteamIdLegacy = target.steamIdLegacy;
		if (input.steamId !== undefined) {
			const steam = normalizeSteamIdForAdmin(input.steamId);
			if (steam.steamId !== target.steamId || steam.steamIdLegacy !== target.steamIdLegacy) {
				nextSteamId = steam.steamId;
				nextSteamIdLegacy = steam.steamIdLegacy;
				updates.steamId = steam.steamId;
				updates.steamIdLegacy = steam.steamIdLegacy;
				changedFields.push('steamId');
			}
		}
		if (input.immunity !== undefined) {
			const immunity = parseImmunity(input.immunity);
			if (immunity !== target.immunity) {
				updates.immunity = immunity;
				changedFields.push('immunity');
			}
		}

		let nextCapabilities = capabilityArray(target.capabilities);
		if (input.capabilities !== undefined) {
			nextCapabilities = validateCapabilitiesForStorage(input.capabilities, 'admin');
			const currentSorted = [...capabilityArray(target.capabilities)].sort();
			if (JSON.stringify(nextCapabilities) !== JSON.stringify(currentSorted)) {
				updates.capabilities = nextCapabilities;
				changedFields.push('capabilities');
			}
		}
		let nextIsOwner = target.isOwner === true;
		if (input.isOwner !== undefined) {
			if (typeof input.isOwner !== 'boolean') {
				throw new ConfigError('admin.invalid_owner_flag', 'isOwner must be a boolean', {
					status: 400
				});
			}
			if (input.isOwner !== nextIsOwner) {
				updates.isOwner = input.isOwner;
				nextIsOwner = input.isOwner;
				changedFields.push('isOwner');
			}
		}
		let nextIsActive = target.isActive === true;
		if (input.isActive !== undefined) {
			if (typeof input.isActive !== 'boolean') {
				throw new ConfigError('admin.invalid_active_flag', 'isActive must be a boolean', {
					status: 400
				});
			}
			if (input.isActive !== nextIsActive) {
				updates.isActive = input.isActive;
				nextIsActive = input.isActive;
				changedFields.push('isActive');
			}
		}

		if ((updates.isOwner === true || input.isOwner === true) && actor.isOwner !== true) {
			await this.deny(
				actor,
				'admin.update',
				'auth.owner_required',
				'Only an owner can grant owner status',
				target.id,
				target.username,
				'owner_grant_requires_owner'
			);
		}
		if (actor.isOwner !== true) {
			const requested = (updates.capabilities as string[] | undefined) ?? [];
			const missing = missingCapabilities(requested, actor.capabilities ?? []);
			if (missing.length > 0) {
				await this.deny(
					actor,
					'admin.update',
					'admin.capability_escalation',
					'Cannot grant capabilities you do not hold',
					target.id,
					target.username,
					'capability_escalation',
					{ missingCapabilities: missing }
				);
			}
		}

		if (target.id === actor.adminId) {
			if (nextIsActive === false && target.isActive === true) {
				await this.deny(
					actor,
					'admin.update',
					'admin.self_delete_denied',
					'You cannot deactivate your own account',
					target.id,
					target.username,
					'self_deactivation'
				);
			}
			const memberships = (await this.loadMemberships([target.id])).get(target.id) ?? [];
			const prospective = mergeEffectiveCapabilities({
				directCapabilities: nextCapabilities,
				isOwner: nextIsOwner,
				groups: memberships.map((group) => ({
					capabilities: group.capabilities,
					isOwner: group.isOwner
				}))
			});
			const currentCaps = new Set(targetAccess.permissions.capabilities);
			const lost = [...currentCaps].filter(
				(capability) => !prospective.capabilities.includes(capability)
			);
			if (lost.length > 0 || (targetAccess.permissions.isOwner && !prospective.isOwner)) {
				await this.deny(
					actor,
					'admin.update',
					'admin.self_demote_denied',
					'You cannot remove your own capabilities or owner status',
					target.id,
					target.username,
					'self_demote',
					{ lostCapabilities: lost }
				);
			}
		}

		if (changedFields.length === 0) {
			return this.loadItem(target, hasCapability(actor, 'admin.edit'));
		}

		await this.assertUniqueAdmin(this.db, {
			...(updates.username !== undefined ? { username: nextUsername } : {}),
			...(updates.email !== undefined ? { email: nextEmail } : {}),
			...(updates.steamId !== undefined ? { steamId: nextSteamId } : {}),
			excludeId: target.id
		});

		try {
			await this.db.transaction(async (tx) => {
				await lockAdminsForOwnerChange(tx);
				await tx
					.update(admins)
					.set({
						...updates,
						...(updates.steamId !== undefined
							? { steamIdLegacy: nextSteamIdLegacy }
							: {}),
						updatedAt: now
					})
					.where(eq(admins.id, target.id));
				const owners = await countActiveOwners(tx);
				if (owners < 1) throw new LastOwnerRollbackError();
			});
		} catch (error) {
			if (error instanceof LastOwnerRollbackError) {
				await this.deny(
					actor,
					'admin.update',
					'admin.last_owner_protected',
					'At least one active owner must remain',
					target.id,
					target.username,
					'last_owner'
				);
			}
			throw this.mapDuplicateError(error);
		}

		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'admin.updated',
			entityType: 'admin',
			entityId: target.id,
			targetName: nextUsername,
			message: `Admin ${target.username} updated`,
			metadata: { changedFields, username: nextUsername }
		});
		const row = (await this.findAdminRow(target.id))!;
		return this.loadItem(row, hasCapability(actor, 'admin.edit'));
	}

	async deleteAdmin(input: DeleteAdminInput): Promise<{ adminId: number; deletedAt: Date }> {
		assertNoServerAdminFields(input, 'admin.server_groups_unsupported');
		const actor = input.actor;
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(actor, 'admin.delete', 'admin.delete', 'admin', adminId);
		const target = await this.findAdminRow(adminId);
		if (!target || !isActiveAdminRow(target)) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		if (target.id === actor.adminId) {
			await this.deny(
				actor,
				'admin.delete',
				'admin.self_delete_denied',
				'You cannot delete your own account',
				target.id,
				target.username,
				'self_delete'
			);
		}
		await this.assertManageableTarget(actor, target, 'admin.delete');
		const now = this.clock.now();
		const reason = sanitizeReason(input.reason);
		try {
			await this.db.transaction(async (tx) => {
				await lockAdminsForOwnerChange(tx);
				await tx
					.update(admins)
					.set({ isActive: false, removedAt: now, updatedAt: now })
					.where(eq(admins.id, target.id));
				await tx.delete(adminGroupMembers).where(eq(adminGroupMembers.adminId, target.id));
				await tx.delete(sessions).where(eq(sessions.adminId, target.id));
				const owners = await countActiveOwners(tx);
				if (owners < 1) throw new LastOwnerRollbackError();
			});
		} catch (error) {
			if (error instanceof LastOwnerRollbackError) {
				await this.deny(
					actor,
					'admin.delete',
					'admin.last_owner_protected',
					'At least one active owner must remain',
					target.id,
					target.username,
					'last_owner'
				);
			}
			throw error;
		}
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'admin.deleted',
			entityType: 'admin',
			entityId: target.id,
			targetName: target.username,
			message: `Admin ${target.username} deleted`,
			metadata: { username: target.username, ...(reason ? { reason } : {}) }
		});
		return { adminId: target.id, deletedAt: now };
	}

	async listAdminSessions(input: ListAdminSessionsInput): Promise<AdminSessionView[]> {
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		const actor = input.actor;
		const isSelf = actor.adminId !== null && actor.adminId === adminId;
		if (!isSelf) {
			await this.checkCapability(actor, 'admin.edit', 'admin.session_list', 'admin', adminId);
			const target = await this.findAdminRow(adminId);
			if (!target) {
				throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
			}
			await this.assertManageableTarget(actor, target, 'admin.session_list');
		}
		const now = this.clock.now();
		const rows = await this.db
			.select({
				id: sessions.id,
				adminId: sessions.adminId,
				rememberMe: sessions.rememberMe,
				expiresAt: sessions.expiresAt,
				lastSeenAt: sessions.lastSeenAt,
				createdAt: sessions.createdAt
			})
			.from(sessions)
			.where(eq(sessions.adminId, adminId))
			.orderBy(desc(sessions.createdAt), desc(sessions.id));
		return rows.map((row) => ({
			id: row.id,
			adminId: row.adminId,
			rememberMe: row.rememberMe === true,
			expiresAt: row.expiresAt,
			lastSeenAt: row.lastSeenAt,
			createdAt: row.createdAt,
			expired: row.expiresAt.getTime() <= now.getTime(),
			isCurrent: input.currentSessionId !== undefined && input.currentSessionId !== null
				? row.id === input.currentSessionId
				: false
		}));
	}

	async revokeAdminSessions(
		input: RevokeAdminSessionsInput
	): Promise<{ adminId: number; revoked: number }> {
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		const actor = input.actor;
		const target = await this.findAdminRow(adminId);
		if (!target) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		const isSelf = actor.adminId !== null && actor.adminId === target.id;
		if (!isSelf) {
			await this.checkCapability(actor, 'admin.edit', 'admin.sessions_revoke', 'admin', adminId, target.username);
			await this.assertManageableTarget(actor, target, 'admin.sessions_revoke');
		}
		const now = this.clock.now();
		const activeCondition = and(
			eq(sessions.adminId, target.id),
			gt(sessions.expiresAt, now)
		);

		if (input.sessionId !== undefined && input.sessionId !== null && input.sessionId !== '') {
			const sessionId = parsePositiveId(input.sessionId, 'admin.invalid_session', 'Invalid session id');
			const [row] = await this.db
				.select()
				.from(sessions)
				.where(and(eq(sessions.id, sessionId), eq(sessions.adminId, target.id)))
				.limit(1);
			if (!row) {
				throw new ConfigError('admin.session_not_found', 'Session not found', { status: 404 });
			}
			if (isSelf && row.expiresAt.getTime() > now.getTime()) {
				const active = await this.db.select({ id: sessions.id }).from(sessions).where(activeCondition);
				if (active.length <= 1) {
					await this.deny(
						actor,
						'admin.sessions_revoke',
						'admin.cannot_revoke_own_only_session',
						'You cannot revoke your only active session',
						target.id,
						target.username,
						'own_only_session',
						{ sessionId }
					);
				}
			}
			const [deleted] = await this.db.delete(sessions).where(eq(sessions.id, sessionId));
			const revoked = Number(deleted.affectedRows ?? 0);
			await writeAdminAudit(this.db, this.opOptions, {
				actor,
				action: 'admin.sessions_revoked',
				entityType: 'admin',
				entityId: target.id,
				targetName: target.username,
				message: `Revoked ${revoked} session(s) for ${target.username}`,
				metadata: { revoked, scope: 'single' }
			});
			return { adminId: target.id, revoked };
		}

		if (isSelf) {
			const currentId =
				input.currentSessionId !== undefined && input.currentSessionId !== null
					? input.currentSessionId
					: null;
			const active = await this.db.select({ id: sessions.id }).from(sessions).where(activeCondition);
			const activeOthers = currentId === null ? active : active.filter((row) => row.id !== currentId);
			if (active.length <= 1 || (currentId !== null && activeOthers.length === 0)) {
				await this.deny(
					actor,
					'admin.sessions_revoke',
					'admin.cannot_revoke_own_only_session',
					'You cannot revoke your only active session',
					target.id,
					target.username,
					'own_only_session'
				);
			}
			const condition =
				currentId === null
					? eq(sessions.adminId, target.id)
					: and(eq(sessions.adminId, target.id), ne(sessions.id, currentId));
			const [deleted] = await this.db.delete(sessions).where(condition);
			const revoked = Number(deleted.affectedRows ?? 0);
			await writeAdminAudit(this.db, this.opOptions, {
				actor,
				action: 'admin.sessions_revoked',
				entityType: 'admin',
				entityId: target.id,
				targetName: target.username,
				message: `Revoked ${revoked} session(s) for ${target.username}`,
				metadata: { revoked, scope: 'others' }
			});
			return { adminId: target.id, revoked };
		}

		const [deleted] = await this.db.delete(sessions).where(eq(sessions.adminId, target.id));
		const revoked = Number(deleted.affectedRows ?? 0);
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'admin.sessions_revoked',
			entityType: 'admin',
			entityId: target.id,
			targetName: target.username,
			message: `Revoked all ${revoked} session(s) for ${target.username}`,
			metadata: { revoked, scope: 'all' }
		});
		return { adminId: target.id, revoked };
	}
}

export { ADMIN_USERNAME_MAX, capabilitiesSubset };
