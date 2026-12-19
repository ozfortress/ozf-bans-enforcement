import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
	authorizeOrDeny,
	defaultClock,
	type Actor,
	type AuditEntityType,
	type AuditSink,
	type Authorizer,
	type Clock
} from '../audit';
import {
	isAssignableCapability,
	isKnownCapability,
	listCapabilityGroups,
	mergeEffectiveCapabilities,
	normalizeStoredCapabilities
} from '../auth/capabilities';
import type { AppDatabase } from '../database';
import { adminGroupMembers, adminGroups, admins } from '../db/schema';
import { ConfigError } from '../errors';
import {
	assertNoServerAdminFields,
	buildAuditMetadata,
	capabilitiesSubset,
	countActiveOwners,
	denyWithAudit,
	duplicateKeyName,
	lockAdminsForOwnerChange,
	missingCapabilities,
	parseIdList,
	parseOptionalPositiveId,
	parsePositiveId,
	validateCapabilitiesForStorage,
	writeAdminAudit,
	type AdminOperationOptions
} from './shared';

export type AdminGroupRow = typeof adminGroups.$inferSelect;

export interface GroupMemberView {
	adminId: number;
	username: string;
	isActive: boolean;
	removedAt: Date | null;
	isOwner: boolean;
}

export interface GroupView {
	id: number;
	legacyId: number | null;
	name: string;
	capabilities: string[];
	isOwner: boolean;
	position: number;
	createdAt: Date;
	updatedAt: Date;
	memberCount: number;
	members: GroupMemberView[];
}

export interface GroupServiceOptions extends AdminOperationOptions {
	authorize?: Authorizer;
}

export interface GroupCapabilityMatrixEntry {
	key: string;
	label: string;
	capabilities: Array<{ id: string; label: string; assignable: boolean }>;
}

export interface CreateGroupInput {
	actor: Actor;
	name: string;
	capabilities?: readonly string[];
	isOwner?: boolean;
	position?: number | string | null;
}

export interface UpdateGroupInput {
	actor: Actor;
	groupId: number | string;
	name?: string;
	capabilities?: readonly string[];
	isOwner?: boolean;
	position?: number | string | null;
}

export interface GroupMemberInput {
	actor: Actor;
	groupId: number | string;
	adminId: number | string;
}

export interface SetAdminGroupsInput {
	actor: Actor;
	adminId: number | string;
	groupIds: ReadonlyArray<number | string>;
}

interface GroupUpdate {
	name?: string;
	capabilities?: string[];
	isOwner?: boolean;
	position?: number;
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

function normalizeGroupName(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new ConfigError('group.invalid_name', 'A group name is required', { status: 400 });
	}
	const name = raw.trim();
	if (
		name.length === 0 ||
		name.length > 128 ||
		/[\u0000-\u001f\u007f,]/.test(name)
	) {
		throw new ConfigError(
			'group.invalid_name',
			'Group name must be 1-128 characters and cannot contain commas or control characters',
			{ status: 400 }
		);
	}
	return name;
}

function parsePosition(raw: unknown): number {
	if (raw === undefined || raw === null || raw === '') return 0;
	const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
	if (!Number.isInteger(value) || value < -1_000_000 || value > 1_000_000) {
		throw new ConfigError('group.invalid_position', 'Invalid group position', { status: 400 });
	}
	return value;
}

function assertSupportedGroupType(input: unknown): void {
	if (!input || typeof input !== 'object') return;
	if ('type' in input) {
		const type = (input as { type?: unknown }).type;
		if (type !== undefined && type !== null && String(type).trim().toLowerCase() !== 'web') {
			throw new ConfigError(
				'group.server_groups_unsupported',
				'Only web admin groups are supported; server groups are excluded',
				{ status: 400 }
			);
		}
	}
}

/** Capability matrix exposed to the admin UI: assignable web capabilities only. */
export function getCapabilityMatrix(): GroupCapabilityMatrixEntry[] {
	return listCapabilityGroups()
		.filter((group) => group.key !== 'owner')
		.map((group) => ({
			key: group.key,
			label: group.label,
			capabilities: group.capabilities.map((capability) => ({
				id: capability.id,
				label: capability.label,
				assignable: isAssignableCapability(capability.id)
			}))
		}));
}

export class GroupService {
	readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly auditSink?: AuditSink;
	private readonly authorizer?: Authorizer;

	constructor(db: AppDatabase, options: GroupServiceOptions = {}) {
		this.db = db;
		this.clock = options.clock ?? defaultClock();
		this.auditSink = options.audit;
		this.authorizer = options.authorize;
	}

	private get opOptions(): { clock: Clock; audit?: AuditSink } {
		return { clock: this.clock, audit: this.auditSink };
	}

	private async checkCapability(
		actor: Actor,
		capability: string,
		actionBase: string,
		entityType: Extract<AuditEntityType, 'admin' | 'group'>,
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
		entityType: Extract<AuditEntityType, 'admin' | 'group'>,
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
			entityType,
			entityId,
			targetName,
			reason,
			metadata
		});
	}

	private async findGroupRow(groupId: number): Promise<AdminGroupRow | null> {
		const [row] = await this.db
			.select()
			.from(adminGroups)
			.where(eq(adminGroups.id, groupId))
			.limit(1);
		return row ?? null;
	}

	private async findAdminRow(adminId: number) {
		const [row] = await this.db.select().from(admins).where(eq(admins.id, adminId)).limit(1);
		return row ?? null;
	}

	private async loadMembers(groupIds: number[]): Promise<Map<number, GroupMemberView[]>> {
		const map = new Map<number, GroupMemberView[]>();
		if (groupIds.length === 0) return map;
		const rows = await this.db
			.select({
				groupId: adminGroupMembers.groupId,
				adminId: admins.id,
				username: admins.username,
				isActive: admins.isActive,
				removedAt: admins.removedAt,
				isOwner: admins.isOwner
			})
			.from(adminGroupMembers)
			.innerJoin(admins, eq(admins.id, adminGroupMembers.adminId))
			.where(inArray(adminGroupMembers.groupId, groupIds))
			.orderBy(asc(admins.username), asc(admins.id));
		for (const row of rows) {
			const member: GroupMemberView = {
				adminId: row.adminId,
				username: row.username,
				isActive: row.isActive === true,
				removedAt: row.removedAt,
				isOwner: row.isOwner === true
			};
			const existing = map.get(row.groupId);
			if (existing) existing.push(member);
			else map.set(row.groupId, [member]);
		}
		return map;
	}

	private buildGroupView(row: AdminGroupRow, members: GroupMemberView[]): GroupView {
		return {
			id: row.id,
			legacyId: row.legacyId,
			name: row.name,
			capabilities: capabilityArray(row.capabilities),
			isOwner: row.isOwner === true,
			position: row.position,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
			memberCount: members.length,
			members
		};
	}

	private async loadGroupView(row: AdminGroupRow): Promise<GroupView> {
		const members = (await this.loadMembers([row.id])).get(row.id) ?? [];
		return this.buildGroupView(row, members);
	}

	private async assertUniqueGroupName(name: string, excludeId?: number): Promise<void> {
		const [existing] = await this.db
			.select({ id: adminGroups.id, name: adminGroups.name })
			.from(adminGroups)
			.where(eq(adminGroups.name, name))
			.limit(1);
		if (existing && existing.id !== excludeId) {
			throw new ConfigError('group.name_in_use', 'A group with that name already exists', {
				status: 409
			});
		}
	}

	private mapDuplicateError(error: unknown): unknown {
		const key = duplicateKeyName(error);
		if (!key) return error;
		if (key === 'uq_admin_groups_name') {
			return new ConfigError('group.name_in_use', 'A group with that name already exists', {
				status: 409
			});
		}
		if (key === 'uq_admin_group_members_pair') {
			return new ConfigError('group.member_exists', 'Admin is already a member of this group', {
				status: 409
			});
		}
		return error;
	}

	/**
	 * Compute an admin's effective permissions for the current state or for a
	 * proposed change to one group (used for self-demotion checks).
	 */
	private async effectiveForAdmin(
		adminId: number,
		override?: {
			groupId: number;
			capabilities?: string[];
			isOwner?: boolean;
			remove?: boolean;
		}
	): Promise<{ isOwner: boolean; capabilities: string[] } | null> {
		const admin = await this.findAdminRow(adminId);
		if (!admin) return null;
		const memberships = await this.db
			.select({
				groupId: adminGroupMembers.groupId,
				capabilities: adminGroups.capabilities,
				isOwner: adminGroups.isOwner
			})
			.from(adminGroupMembers)
			.innerJoin(adminGroups, eq(adminGroups.id, adminGroupMembers.groupId))
			.where(eq(adminGroupMembers.adminId, adminId));
		const groups: Array<{ capabilities: unknown; isOwner: boolean }> = [];
		let sawOverride = false;
		for (const membership of memberships) {
			if (override && membership.groupId === override.groupId) {
				sawOverride = true;
				if (override.remove) continue;
				groups.push({
					capabilities: override.capabilities ?? capabilityArray(membership.capabilities),
					isOwner: override.isOwner ?? membership.isOwner === true
				});
			} else {
				groups.push({
					capabilities: capabilityArray(membership.capabilities),
					isOwner: membership.isOwner === true
				});
			}
		}
		if (override && !override.remove && !sawOverride) {
			groups.push({
				capabilities: override.capabilities ?? [],
				isOwner: override.isOwner ?? false
			});
		}
		return mergeEffectiveCapabilities({
			directCapabilities: capabilityArray(admin.capabilities),
			isOwner: admin.isOwner,
			groups
		});
	}

	private async denySelfDemotionOrLastOwner(
		actor: Actor,
		adminId: number,
		targetAdminName: string,
		actionBase: string,
		entityType: Extract<AuditEntityType, 'admin' | 'group'>,
		entityId: number,
		targetName: string,
		current: { isOwner: boolean; capabilities: string[] },
		prospective: { isOwner: boolean; capabilities: string[] }
	): Promise<void> {
		const lostOwner = current.isOwner && !prospective.isOwner;
		const lostCapabilities = current.capabilities.filter(
			(capability) => !prospective.capabilities.includes(capability)
		);
		if (lostCapabilities.length === 0 && !lostOwner) return;
		if (lostOwner) {
			const owners = await countActiveOwners(this.db);
			if (owners <= 1) {
				await this.deny(
					actor,
					actionBase,
					'admin.last_owner_protected',
					'At least one active owner must remain',
					entityType,
					entityId,
					targetName,
					'last_owner',
					{ targetAdminId: adminId }
				);
			}
		}
		await this.deny(
			actor,
			actionBase,
			'admin.self_demote_denied',
			'You cannot remove your own capabilities or owner status',
			entityType,
			entityId,
			targetName,
			'self_demote',
			{ targetAdminId: adminId, lostCapabilities: lostCapabilities.filter((c) => c !== 'owner') }
		);
	}

	private async assertGroupOwnerAllowed(
		actor: Actor,
		groupIsOwner: boolean,
		actionBase: string,
		entityId: number | null,
		targetName: string,
		reason: string
	): Promise<void> {
		if (groupIsOwner && actor.isOwner !== true) {
			await this.deny(
				actor,
				actionBase,
				'auth.owner_required',
				'Only an owner can manage an owner group',
				'group',
				entityId,
				targetName,
				reason
			);
		}
	}

	private async assertGroupCapabilitiesWithinActor(
		actor: Actor,
		groupId: number | null,
		groupName: string,
		capabilities: readonly string[],
		actionBase: string,
		reason = 'capability_escalation'
	): Promise<void> {
		if (actor.isOwner === true) return;
		const missing = missingCapabilities(capabilities, actor.capabilities ?? []);
		if (missing.length > 0) {
			await this.deny(
				actor,
				actionBase,
				'admin.capability_escalation',
				'Cannot grant capabilities you do not hold',
				'group',
				groupId,
				groupName,
				reason,
				{ missingCapabilities: missing }
			);
		}
	}

	private async assertGroupHigherRankDenied(
		actor: Actor,
		group: AdminGroupRow,
		actionBase: string
	): Promise<void> {
		if (actor.isOwner === true) return;
		const groupCaps = capabilityArray(group.capabilities);
		const missing = missingCapabilities(groupCaps, actor.capabilities ?? []);
		if (missing.length > 0) {
			await this.deny(
				actor,
				actionBase,
				'admin.hierarchy_denied',
				'Cannot manage a group with capabilities you do not hold',
				'group',
				group.id,
				group.name,
				'higher_ranked_group',
				{ missingCapabilities: missing }
			);
		}
	}

	private async assertAdminTargetManageable(
		actor: Actor,
		target: { id: number; username: string; isOwner: boolean; capabilities: unknown },
		actionBase: string,
		targetName: string
	): Promise<void> {
		const effective = await this.effectiveForAdmin(target.id);
		const targetIsOwner = target.isOwner === true || effective?.isOwner === true;
		if (targetIsOwner && actor.isOwner !== true) {
			await this.deny(
				actor,
				actionBase,
				'admin.owner_protected',
				'Only an owner can manage an owner account',
				'admin',
				target.id,
				targetName,
				'owner_protected'
			);
		}
		if (actor.isOwner !== true && effective) {
			const missing = missingCapabilities(effective.capabilities, actor.capabilities ?? []);
			if (missing.length > 0) {
				await this.deny(
					actor,
					actionBase,
					'admin.hierarchy_denied',
					'Cannot manage an admin with capabilities you do not hold',
					'admin',
					target.id,
					targetName,
					'higher_ranked_admin',
					{ missingCapabilities: missing }
				);
			}
		}
	}

	async listGroups(input: {
		actor: Actor;
		search?: string;
		capability?: string | null;
	}): Promise<GroupView[]> {
		await this.checkCapability(input.actor, 'group.view', 'group.list', 'group', null);
		const capabilityFilter =
			input.capability === undefined || input.capability === null || input.capability === ''
				? null
				: input.capability;
		if (capabilityFilter !== null && !isKnownCapability(capabilityFilter)) {
			throw new ConfigError('group.invalid_capability', 'Unknown capability filter', { status: 400 });
		}
		const rows = await this.db
			.select()
			.from(adminGroups)
			.orderBy(asc(adminGroups.position), asc(adminGroups.name), asc(adminGroups.id));
		const memberMap = await this.loadMembers(rows.map((row) => row.id));
		const search =
			typeof input.search === 'string' ? input.search.trim().toLowerCase().slice(0, 128) : '';
		let groups = rows.map((row) => this.buildGroupView(row, memberMap.get(row.id) ?? []));
		if (search) {
			groups = groups.filter((group) => group.name.toLowerCase().includes(search));
		}
		if (capabilityFilter !== null) {
			groups = groups.filter((group) => group.capabilities.includes(capabilityFilter));
		}
		return groups;
	}

	async getGroup(input: { actor: Actor; groupId: number | string }): Promise<GroupView> {
		const groupId = parsePositiveId(input.groupId, 'group.invalid_id', 'Invalid group id');
		await this.checkCapability(input.actor, 'group.view', 'group.view', 'group', groupId);
		const row = await this.findGroupRow(groupId);
		if (!row) {
			throw new ConfigError('group.not_found', 'Group not found', { status: 404 });
		}
		return this.loadGroupView(row);
	}

	capabilityMatrix(): GroupCapabilityMatrixEntry[] {
		return getCapabilityMatrix();
	}

	async createGroup(input: CreateGroupInput): Promise<GroupView> {
		// Runtime guard for fields the typed service does not accept.
		assertNoServerAdminFields(input, 'group.server_groups_unsupported');
		assertSupportedGroupType(input);
		const actor = input.actor;
		await this.checkCapability(actor, 'group.create', 'group.create', 'group', null);
		const name = normalizeGroupName(input.name);
		const capabilities = validateCapabilitiesForStorage(input.capabilities, 'group');
		const position = parsePosition(input.position);
		if (input.isOwner !== undefined && typeof input.isOwner !== 'boolean') {
			throw new ConfigError('group.invalid_owner_flag', 'isOwner must be a boolean', { status: 400 });
		}
		const isOwner = input.isOwner === true;
		if (isOwner && actor.isOwner !== true) {
			await this.deny(
				actor,
				'group.create',
				'auth.owner_required',
				'Only an owner can create an owner group',
				'group',
				null,
				name,
				'owner_group_requires_owner'
			);
		}
		await this.assertGroupCapabilitiesWithinActor(actor, null, name, capabilities, 'group.create');
		await this.assertUniqueGroupName(name);
		const now = this.clock.now();
		let groupId: number;
		try {
			const [result] = await this.db.insert(adminGroups).values({
				legacyId: null,
				name,
				capabilities,
				isOwner,
				position,
				createdAt: now,
				updatedAt: now
			});
			groupId = Number(result.insertId);
		} catch (error) {
			throw this.mapDuplicateError(error);
		}
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'group.created',
			entityType: 'group',
			entityId: groupId,
			targetName: name,
			message: `Group ${name} created`,
			metadata: { name, capabilities, isOwner, position }
		});
		const row = (await this.findGroupRow(groupId))!;
		return this.loadGroupView(row);
	}

	async updateGroup(input: UpdateGroupInput): Promise<GroupView> {
		assertNoServerAdminFields(input, 'group.server_groups_unsupported');
		assertSupportedGroupType(input);
		const actor = input.actor;
		const groupId = parsePositiveId(input.groupId, 'group.invalid_id', 'Invalid group id');
		await this.checkCapability(actor, 'group.edit', 'group.update', 'group', groupId);
		const target = await this.findGroupRow(groupId);
		if (!target) {
			throw new ConfigError('group.not_found', 'Group not found', { status: 404 });
		}
		await this.assertGroupOwnerAllowed(
			actor,
			target.isOwner === true,
			'group.update',
			target.id,
			target.name,
			'owner_group_requires_owner'
		);
		await this.assertGroupHigherRankDenied(actor, target, 'group.update');

		const updates: GroupUpdate = {};
		const changedFields: string[] = [];
		const now = this.clock.now();
		let nextName = target.name;
		if (input.name !== undefined) {
			nextName = normalizeGroupName(input.name);
			if (nextName !== target.name) {
				updates.name = nextName;
				changedFields.push('name');
			}
		}
		let nextCapabilities = capabilityArray(target.capabilities);
		if (input.capabilities !== undefined) {
			nextCapabilities = validateCapabilitiesForStorage(input.capabilities, 'group');
			await this.assertGroupCapabilitiesWithinActor(
				actor,
				target.id,
				target.name,
				nextCapabilities,
				'group.update'
			);
			if (JSON.stringify(nextCapabilities) !== JSON.stringify(capabilityArray(target.capabilities))) {
				updates.capabilities = nextCapabilities;
				changedFields.push('capabilities');
			}
		}
		let nextIsOwner = target.isOwner === true;
		if (input.isOwner !== undefined) {
			if (typeof input.isOwner !== 'boolean') {
				throw new ConfigError('group.invalid_owner_flag', 'isOwner must be a boolean', {
					status: 400
				});
			}
			if (input.isOwner !== target.isOwner) {
				if (actor.isOwner !== true) {
					await this.deny(
						actor,
						'group.update',
						'auth.owner_required',
						'Only an owner can change owner group status',
						'group',
						target.id,
						target.name,
						'owner_group_requires_owner'
					);
				}
				updates.isOwner = input.isOwner;
				nextIsOwner = input.isOwner;
				changedFields.push('isOwner');
			}
		}
		let nextPosition = target.position;
		if (input.position !== undefined) {
			nextPosition = parsePosition(input.position);
			if (nextPosition !== target.position) {
				updates.position = nextPosition;
				changedFields.push('position');
			}
		}
		if (changedFields.length === 0) return this.loadGroupView(target);

		if (
			actor.adminId !== null &&
			(updates.capabilities !== undefined || updates.isOwner !== undefined)
		) {
			const [membership] = await this.db
				.select({ adminId: adminGroupMembers.adminId })
				.from(adminGroupMembers)
				.where(
					and(
						eq(adminGroupMembers.groupId, target.id),
						eq(adminGroupMembers.adminId, actor.adminId)
					)
				)
				.limit(1);
			if (membership) {
				const current = await this.effectiveForAdmin(actor.adminId);
				const prospective = await this.effectiveForAdmin(actor.adminId, {
					groupId: target.id,
					capabilities: nextCapabilities,
					isOwner: nextIsOwner
				});
				if (current && prospective) {
					await this.denySelfDemotionOrLastOwner(
						actor,
						actor.adminId,
						actor.adminName ?? target.name,
						'group.update',
						'group',
						target.id,
						target.name,
						current,
						prospective
					);
				}
			}
		}

		if (updates.name !== undefined) await this.assertUniqueGroupName(nextName, target.id);
		try {
			await this.db.transaction(async (tx) => {
				await lockAdminsForOwnerChange(tx);
				await tx
					.update(adminGroups)
					.set({ ...updates, updatedAt: now })
					.where(eq(adminGroups.id, target.id));
				const owners = await countActiveOwners(tx);
				if (owners < 1) throw new LastOwnerRollbackError();
			});
		} catch (error) {
			if (error instanceof LastOwnerRollbackError) {
				await this.deny(
					actor,
					'group.update',
					'admin.last_owner_protected',
					'At least one active owner must remain',
					'group',
					target.id,
					target.name,
					'last_owner'
				);
			}
			throw this.mapDuplicateError(error);
		}
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'group.updated',
			entityType: 'group',
			entityId: target.id,
			targetName: nextName,
			message: `Group ${target.name} updated`,
			metadata: { changedFields, name: nextName }
		});
		const row = (await this.findGroupRow(target.id))!;
		return this.loadGroupView(row);
	}

	async deleteGroup(input: {
		actor: Actor;
		groupId: number | string;
	}): Promise<{ groupId: number; deletedAt: Date }> {
		assertNoServerAdminFields(input, 'group.server_groups_unsupported');
		const actor = input.actor;
		const groupId = parsePositiveId(input.groupId, 'group.invalid_id', 'Invalid group id');
		await this.checkCapability(actor, 'group.delete', 'group.delete', 'group', groupId);
		const target = await this.findGroupRow(groupId);
		if (!target) {
			throw new ConfigError('group.not_found', 'Group not found', { status: 404 });
		}
		await this.assertGroupOwnerAllowed(
			actor,
			target.isOwner === true,
			'group.delete',
			target.id,
			target.name,
			'owner_group_requires_owner'
		);
		await this.assertGroupHigherRankDenied(actor, target, 'group.delete');

		if (actor.adminId !== null) {
			const [membership] = await this.db
				.select({ adminId: adminGroupMembers.adminId })
				.from(adminGroupMembers)
				.where(
					and(
						eq(adminGroupMembers.groupId, target.id),
						eq(adminGroupMembers.adminId, actor.adminId)
					)
				)
				.limit(1);
			if (membership) {
				const current = await this.effectiveForAdmin(actor.adminId);
				const prospective = await this.effectiveForAdmin(actor.adminId, {
					groupId: target.id,
					remove: true
				});
				if (current && prospective) {
					await this.denySelfDemotionOrLastOwner(
						actor,
						actor.adminId,
						actor.adminName ?? target.name,
						'group.delete',
						'group',
						target.id,
						target.name,
						current,
						prospective
					);
				}
			}
		}

		const now = this.clock.now();
		let removedMembers = 0;
		try {
			await this.db.transaction(async (tx) => {
				await lockAdminsForOwnerChange(tx);
				const [members] = await tx
					.select({ count: sql<number>`COUNT(*)` })
					.from(adminGroupMembers)
					.where(eq(adminGroupMembers.groupId, target.id));
				removedMembers = Number(members?.count ?? 0);
				await tx.delete(adminGroupMembers).where(eq(adminGroupMembers.groupId, target.id));
				await tx.delete(adminGroups).where(eq(adminGroups.id, target.id));
				const owners = await countActiveOwners(tx);
				if (owners < 1) throw new LastOwnerRollbackError();
			});
		} catch (error) {
			if (error instanceof LastOwnerRollbackError) {
				await this.deny(
					actor,
					'group.delete',
					'admin.last_owner_protected',
					'At least one active owner must remain',
					'group',
					target.id,
					target.name,
					'last_owner'
				);
			}
			throw error;
		}
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'group.deleted',
			entityType: 'group',
			entityId: target.id,
			targetName: target.name,
			message: `Group ${target.name} deleted`,
			metadata: { name: target.name, removedMembers }
		});
		return { groupId: target.id, deletedAt: now };
	}

	async addGroupMember(input: GroupMemberInput): Promise<{ groupId: number; adminId: number }> {
		assertNoServerAdminFields(input, 'group.server_groups_unsupported');
		const actor = input.actor;
		const groupId = parsePositiveId(input.groupId, 'group.invalid_id', 'Invalid group id');
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(actor, 'admin.edit', 'group.member_add', 'group', groupId);
		const group = await this.findGroupRow(groupId);
		if (!group) {
			throw new ConfigError('group.not_found', 'Group not found', { status: 404 });
		}
		const target = await this.findAdminRow(adminId);
		if (!target || target.isActive !== true || target.removedAt !== null) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		await this.assertGroupOwnerAllowed(
			actor,
			group.isOwner === true,
			'group.member_add',
			group.id,
			group.name,
			'owner_group_requires_owner'
		);
		await this.assertGroupCapabilitiesWithinActor(
			actor,
			group.id,
			group.name,
			capabilityArray(group.capabilities),
			'group.member_add'
		);
		await this.assertAdminTargetManageable(actor, target, 'group.member_add', target.username);
		const [existing] = await this.db
			.select({ id: adminGroupMembers.id })
			.from(adminGroupMembers)
			.where(
				and(
					eq(adminGroupMembers.adminId, adminId),
					eq(adminGroupMembers.groupId, groupId)
				)
			)
			.limit(1);
		if (existing) {
			throw new ConfigError('group.member_exists', 'Admin is already a member of this group', {
				status: 409
			});
		}
		const now = this.clock.now();
		try {
			await this.db
				.insert(adminGroupMembers)
				.values({ adminId, groupId, createdAt: now });
		} catch (error) {
			throw this.mapDuplicateError(error);
		}
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'group.member_added',
			entityType: 'group',
			entityId: group.id,
			targetName: group.name,
			message: `Admin ${target.username} added to group ${group.name}`,
			metadata: { groupId: group.id, groupName: group.name, adminId, adminUsername: target.username }
		});
		return { groupId: group.id, adminId };
	}

	async removeGroupMember(input: GroupMemberInput): Promise<{ groupId: number; adminId: number }> {
		assertNoServerAdminFields(input, 'group.server_groups_unsupported');
		const actor = input.actor;
		const groupId = parsePositiveId(input.groupId, 'group.invalid_id', 'Invalid group id');
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		await this.checkCapability(actor, 'admin.edit', 'group.member_remove', 'group', groupId);
		const group = await this.findGroupRow(groupId);
		if (!group) {
			throw new ConfigError('group.not_found', 'Group not found', { status: 404 });
		}
		const target = await this.findAdminRow(adminId);
		if (!target) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		await this.assertGroupOwnerAllowed(
			actor,
			group.isOwner === true,
			'group.member_remove',
			group.id,
			group.name,
			'owner_group_requires_owner'
		);
		await this.assertAdminTargetManageable(actor, target, 'group.member_remove', target.username);
		const [existing] = await this.db
			.select({ id: adminGroupMembers.id })
			.from(adminGroupMembers)
			.where(
				and(
					eq(adminGroupMembers.adminId, adminId),
					eq(adminGroupMembers.groupId, groupId)
				)
			)
			.limit(1);
		if (!existing) {
			throw new ConfigError('group.member_not_found', 'Admin is not a member of this group', {
				status: 404
			});
		}
		if (actor.adminId !== null && actor.adminId === adminId) {
			const current = await this.effectiveForAdmin(adminId);
			const prospective = await this.effectiveForAdmin(adminId, {
				groupId: group.id,
				remove: true
			});
			if (current && prospective) {
				await this.denySelfDemotionOrLastOwner(
					actor,
					adminId,
					actor.adminName ?? target.username,
					'group.member_remove',
					'group',
					group.id,
					group.name,
					current,
					prospective
				);
			}
		}
		try {
			await this.db.transaction(async (tx) => {
				await lockAdminsForOwnerChange(tx);
				await tx.delete(adminGroupMembers).where(eq(adminGroupMembers.id, existing.id));
				const owners = await countActiveOwners(tx);
				if (owners < 1) throw new LastOwnerRollbackError();
			});
		} catch (error) {
			if (error instanceof LastOwnerRollbackError) {
				await this.deny(
					actor,
					'group.member_remove',
					'admin.last_owner_protected',
					'At least one active owner must remain',
					'group',
					group.id,
					group.name,
					'last_owner',
					{ targetAdminId: adminId }
				);
			}
			throw error;
		}
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'group.member_removed',
			entityType: 'group',
			entityId: group.id,
			targetName: group.name,
			message: `Admin ${target.username} removed from group ${group.name}`,
			metadata: { groupId: group.id, groupName: group.name, adminId, adminUsername: target.username }
		});
		return { groupId: group.id, adminId };
	}

	async setAdminGroups(input: SetAdminGroupsInput): Promise<{ adminId: number; groupIds: number[] }> {
		assertNoServerAdminFields(input, 'group.server_groups_unsupported');
		const actor = input.actor;
		const adminId = parsePositiveId(input.adminId, 'admin.invalid_id', 'Invalid admin id');
		const groupIds = parseIdList(input.groupIds as unknown, 'group.invalid_id', 'Invalid group id');
		await this.checkCapability(actor, 'admin.edit', 'group.members_set', 'admin', adminId);
		const target = await this.findAdminRow(adminId);
		if (!target || target.isActive !== true || target.removedAt !== null) {
			throw new ConfigError('admin.not_found', 'Admin not found', { status: 404 });
		}
		await this.assertAdminTargetManageable(actor, target, 'group.members_set', target.username);
		const groups =
			groupIds.length === 0
				? []
				: await this.db.select().from(adminGroups).where(inArray(adminGroups.id, groupIds));
		const byId = new Map(groups.map((group) => [group.id, group]));
		const missing = groupIds.filter((id) => !byId.has(id));
		if (missing.length > 0) {
			throw new ConfigError('group.not_found', 'One or more groups do not exist', {
				status: 400,
				details: { groupIds: missing }
			});
		}
		const orderedGroups = groupIds.map((id) => byId.get(id)!);
		for (const group of orderedGroups) {
			await this.assertGroupOwnerAllowed(
				actor,
				group.isOwner === true,
				'group.members_set',
				group.id,
				group.name,
				'owner_group_requires_owner'
			);
			await this.assertGroupCapabilitiesWithinActor(
				actor,
				group.id,
				group.name,
				capabilityArray(group.capabilities),
				'group.members_set'
			);
		}
		const existingRows = await this.db
			.select({ groupId: adminGroupMembers.groupId })
			.from(adminGroupMembers)
			.where(eq(adminGroupMembers.adminId, adminId));
		const existingIds = existingRows.map((row) => row.groupId).sort((a, b) => a - b);
		if (JSON.stringify(existingIds) === JSON.stringify(groupIds)) {
			return { adminId, groupIds };
		}
		if (actor.adminId !== null && actor.adminId === adminId) {
			const current = await this.effectiveForAdmin(adminId);
			const prospective = await this.computeEffectiveWithGroupIds(adminId, groupIds);
			if (current && prospective) {
				const lostOwner = current.isOwner && !prospective.isOwner;
				const lost = current.capabilities.filter((cap) => !prospective.capabilities.includes(cap));
				if (lost.length > 0 || lostOwner) {
					if (lostOwner) {
						const owners = await countActiveOwners(this.db);
						if (owners <= 1) {
							await this.deny(
								actor,
								'group.members_set',
								'admin.last_owner_protected',
								'At least one active owner must remain',
								'admin',
								adminId,
								target.username,
								'last_owner'
							);
						}
					}
					await this.deny(
						actor,
						'group.members_set',
						'admin.self_demote_denied',
						'You cannot remove your own capabilities or owner status',
						'admin',
						adminId,
						target.username,
						'self_demote'
					);
				}
			}
		}
		const now = this.clock.now();
		try {
			await this.db.transaction(async (tx) => {
				await lockAdminsForOwnerChange(tx);
				await tx.delete(adminGroupMembers).where(eq(adminGroupMembers.adminId, adminId));
				for (const groupId of groupIds) {
					await tx
						.insert(adminGroupMembers)
						.values({ adminId, groupId, createdAt: now });
				}
				const owners = await countActiveOwners(tx);
				if (owners < 1) throw new LastOwnerRollbackError();
			});
		} catch (error) {
			if (error instanceof LastOwnerRollbackError) {
				await this.deny(
					actor,
					'group.members_set',
					'admin.last_owner_protected',
					'At least one active owner must remain',
					'admin',
					adminId,
					target.username,
					'last_owner'
				);
			}
			throw this.mapDuplicateError(error);
		}
		await writeAdminAudit(this.db, this.opOptions, {
			actor,
			action: 'group.members_set',
			entityType: 'admin',
			entityId: adminId,
			targetName: target.username,
			message: `Group membership updated for ${target.username}`,
			metadata: { adminId, adminUsername: target.username, groupIds, previousGroupIds: existingIds }
		});
		return { adminId, groupIds };
	}

	private async computeEffectiveWithGroupIds(
		adminId: number,
		groupIds: number[]
	): Promise<{ isOwner: boolean; capabilities: string[] } | null> {
		const admin = await this.findAdminRow(adminId);
		if (!admin) return null;
		const groups =
			groupIds.length === 0
				? []
				: await this.db.select().from(adminGroups).where(inArray(adminGroups.id, groupIds));
		return mergeEffectiveCapabilities({
			directCapabilities: capabilityArray(admin.capabilities),
			isOwner: admin.isOwner,
			groups: groups.map((group) => ({
				capabilities: capabilityArray(group.capabilities),
				isOwner: group.isOwner === true
			}))
		});
	}
}

export { capabilitiesSubset, parseOptionalPositiveId };
