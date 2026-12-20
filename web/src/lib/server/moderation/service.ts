import {
	and,
	count,
	desc,
	eq,
	getTableColumns,
	gt,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	ne,
	or,
	type SQL
} from 'drizzle-orm';
import {
	defaultClock,
	writeAudit,
	type Actor,
	type AuditSink,
	type Authorizer,
	type Clock
} from '../audit';
import type { AppDatabase } from '../database';
import {
	adminGroupMembers,
	admins,
	banReasons,
	bans,
	comments,
	comms,
	durationPresets,
	playerNotes
} from '../db/schema';
import { reapplyDuration, resolveDuration, type DurationInput, type ResolvedDuration } from '../domain/duration';
import { parseIpAddress, parseSteamId, tryParseIpAddress, tryParseSteamId } from '../domain/identity';
import { ConfigError } from '../errors';
import { isValidationError } from '../domain/errors';
import { enqueueDiscordEvent } from '../discord/outbox';
import { invalidatePublicCheckCache, type PublicCheckCacheTarget } from '../api/cache';
import { getRuntimeRedisClient, type RedisLike } from '../api/redis';
import { SettingsService } from '../settings/service';

export type ModerationKind = 'ban' | 'comm';
export type ModerationStatusFilter = 'all' | 'active' | 'expired' | 'removed' | 'permanent';
export type CommType = 'mute' | 'gag' | 'silence';

export interface ModerationServiceOptions {
	clock?: Clock;
	env?: Readonly<Record<string, string | undefined>>;
	audit?: AuditSink;
	authorize?: Authorizer;
	redis?: RedisLike | null;
}

export interface ModerationListFilters {
	search?: string;
	status?: ModerationStatusFilter;
	targetType?: 'steam' | 'ip' | '';
	limit?: number;
	offset?: number;
}

export interface ModerationListRow {
	id: number;
	legacyId: number | null;
	targetType?: string;
	steamId: string | null;
	steamIdLegacy: string | null;
	playerIp?: string | null;
	playerIpLegacy?: string | null;
	playerName: string;
	commType?: string | null;
	reasonId: number | null;
	reason: string;
	lengthSeconds: number | null;
	isPermanent: boolean;
	endsAt: Date | null;
	adminId: number | null;
	adminName: string | null;
	source: string | null;
	removedAt: Date | null;
	removalKind: string | null;
	removedBy: number | null;
	removalReason: string | null;
	createdAt: Date;
	updatedAt: Date;
	status: 'active' | 'expired' | 'removed';
}

export interface ModerationComment {
	id: number;
	parentType: string;
	parentId: number;
	authorAdminId: number | null;
	authorName: string | null;
	body: string;
	createdAt: Date;
	updatedAt: Date;
}

export interface PlayerNoteView {
	id: number;
	steamId: string;
	authorAdminId: number | null;
	authorName: string | null;
	body: string;
	createdAt: Date;
}

type MutationInput = Record<string, unknown>;

const BAN_VIEW_CAPABILITIES = [
	'ban.create',
	'ban.edit.own',
	'ban.edit.group',
	'ban.edit.all',
	'ban.delete',
	'ban.unban.any',
	'ban.unban.own',
	'ban.unban.group'
] as const;

const EDIT_CAPABILITIES = ['ban.edit.all'] as const;
const UNBAN_CAPABILITIES = ['ban.unban.any'] as const;

function hasCapability(actor: Actor, capability: string): boolean {
	return actor.isOwner === true || (actor.capabilities ?? []).includes(capability);
}

function hasAnyCapability(actor: Actor, capabilities: readonly string[]): boolean {
	return actor.isOwner === true || capabilities.some((capability) => hasCapability(actor, capability));
}

function inputString(value: unknown): string | null {
	if (typeof value === 'string') return value;
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	return null;
}

function cleanText(value: unknown): string {
	return (inputString(value) ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim();
}

function parsePositiveInt(value: unknown, field: string): number | null {
	if (value === null || value === undefined || value === '') return null;
	const raw = inputString(value);
	if (raw === null || !/^\d+$/.test(raw.trim())) {
		throw new ConfigError('validation.invalid_input', `${field} must be a positive integer`, {
			status: 400,
			details: { field }
		});
	}
	const parsed = Number(raw.trim());
	if (!Number.isSafeInteger(parsed) || parsed < 1) {
		throw new ConfigError('validation.invalid_input', `${field} must be a positive integer`, {
			status: 400,
			details: { field }
		});
	}
	return parsed;
}

function parseOptionalBool(value: unknown): boolean | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	if (typeof value === 'boolean') return value;
	const raw = String(value).toLowerCase();
	if (['1', 'true', 'on', 'yes'].includes(raw)) return true;
	if (['0', 'false', 'off', 'no'].includes(raw)) return false;
	throw new ConfigError('validation.invalid_input', 'Expected a boolean value', { status: 400 });
}

function parseDurationMode(value: unknown): 'permanent' | 'preset' | 'custom' | 'end_date' {
	const mode = cleanText(value);
	if (mode === '' || mode === 'permanent') return 'permanent';
	if (mode === 'preset' || mode === 'custom' || mode === 'end_date') return mode;
	throw new ConfigError('validation.invalid_input', 'Unknown duration mode', {
		status: 400,
		details: { durationMode: mode.slice(0, 32) }
	});
}

function unitSeconds(unit: string): number {
	switch (unit) {
		case 'minutes':
			return 60;
		case 'hours':
			return 3_600;
		case 'days':
			return 86_400;
		case 'weeks':
			return 604_800;
		case 'months':
			return 2_592_000;
		case 'years':
			return 31_104_000;
		default:
			throw new ConfigError('validation.invalid_input', 'Unknown custom duration unit', {
				status: 400
			});
	}
}

function statusOf(
	row: { removedAt: Date | null; isPermanent: boolean; endsAt: Date | null },
	now: Date
): 'active' | 'expired' | 'removed' {
	if (row.removedAt) return 'removed';
	if (row.isPermanent) return 'active';
	if (row.endsAt && row.endsAt.getTime() > now.getTime()) return 'active';
	return 'expired';
}

function validationToConfig(error: unknown): never {
	if (isValidationError(error)) {
		throw new ConfigError(error.code, error.message, {
			status: 400,
			details: {
				...(error.field ? { field: error.field } : {}),
				...(error.details ?? {})
			}
		});
	}
	throw error;
}

export class ModerationService {
	private readonly db: AppDatabase;
	private readonly clock: Clock;
	private readonly env: Readonly<Record<string, string | undefined>>;
	private readonly audit?: AuditSink;
	private readonly authorize?: Authorizer;
	private readonly redis?: RedisLike | null;

	constructor(db: AppDatabase, options: ModerationServiceOptions = {}) {
		this.db = db;
		this.clock = options.clock ?? defaultClock();
		this.env = options.env ?? process.env;
		this.audit = options.audit;
		this.authorize = options.authorize;
		this.redis = options.redis;
	}

	private async assertListAllowed(actor: Actor, kind: ModerationKind): Promise<void> {
		if (hasAnyCapability(actor, BAN_VIEW_CAPABILITIES)) return;
		await writeAudit(this.db, this.audit, {
			actor,
			action: `${kind}.list.denied`,
			severity: 'security',
			entityType: kind,
			entityId: null,
			message: `Denied ${kind} list: missing moderation capability`,
			at: this.clock.now()
		});
		throw new ConfigError('auth.forbidden', 'Missing required moderation capability', { status: 403 });
	}

	private async deny(
		actor: Actor,
		action: string,
		kind: ModerationKind,
		entityId: number | null,
		metadata: Record<string, unknown> = {}
	): Promise<never> {
		await writeAudit(this.db, this.audit, {
			actor,
			action: `${action}.denied`,
			severity: 'security',
			entityType: kind,
			entityId,
			message: `Denied ${action}: insufficient permission`,
			metadata,
			at: this.clock.now()
		});
		throw new ConfigError('auth.forbidden', 'You do not have permission to perform this action', {
			status: 403
		});
	}

	private async requireCreate(actor: Actor, kind: ModerationKind): Promise<void> {
		if (kind === 'ban') {
			if (hasCapability(actor, 'ban.create')) return;
			await this.deny(actor, 'ban.create', kind, null);
		}
		if (hasCapability(actor, 'comm.create') || hasCapability(actor, 'ban.create')) return;
		await this.deny(actor, 'comm.create', kind, null);
	}

	private async sharedGroup(actorAdminId: number | null, ownerAdminId: number | null): Promise<boolean> {
		if (!actorAdminId || !ownerAdminId || actorAdminId === ownerAdminId) return false;
		const actorGroups = await this.db
			.select({ groupId: adminGroupMembers.groupId })
			.from(adminGroupMembers)
			.where(eq(adminGroupMembers.adminId, actorAdminId));
		if (actorGroups.length === 0) return false;
		const ownerGroups = await this.db
			.select({ groupId: adminGroupMembers.groupId })
			.from(adminGroupMembers)
			.where(
				and(
					eq(adminGroupMembers.adminId, ownerAdminId),
					inArray(
						adminGroupMembers.groupId,
						actorGroups.map((row) => row.groupId)
					)
				)
			)
			.limit(1);
		return ownerGroups.length > 0;
	}

	private async requireEdit(actor: Actor, kind: ModerationKind, record: { id: number; adminId: number | null }): Promise<void> {
		if (hasAnyCapability(actor, EDIT_CAPABILITIES)) return;
		if (
			record.adminId !== null &&
			actor.adminId === record.adminId &&
			hasCapability(actor, 'ban.edit.own')
		) {
			return;
		}
		if (
			hasCapability(actor, 'ban.edit.group') &&
			(await this.sharedGroup(actor.adminId, record.adminId))
		) {
			return;
		}
		await this.deny(actor, `${kind}.edit`, kind, record.id, { recordAdminId: record.adminId });
	}

	private async requireUnban(actor: Actor, kind: ModerationKind, record: { id: number; adminId: number | null }): Promise<void> {
		if (hasAnyCapability(actor, UNBAN_CAPABILITIES)) return;
		if (
			record.adminId !== null &&
			actor.adminId === record.adminId &&
			hasCapability(actor, 'ban.unban.own')
		) {
			return;
		}
		if (
			hasCapability(actor, 'ban.unban.group') &&
			(await this.sharedGroup(actor.adminId, record.adminId))
		) {
			return;
		}
		await this.deny(actor, `${kind}.unban`, kind, record.id, { recordAdminId: record.adminId });
	}

	private async requireDelete(actor: Actor, kind: ModerationKind, record: { id: number; adminId: number | null }): Promise<void> {
		if (hasCapability(actor, 'ban.delete')) return;
		await this.deny(actor, `${kind}.delete`, kind, record.id, { recordAdminId: record.adminId });
	}

	private async siteTimeZone(): Promise<string> {
		const service = new SettingsService(this.db, { clock: this.clock, env: this.env });
		return service.get('site.timezone');
	}

	private async resolveDurationForInput(
		input: MutationInput,
		existingCreatedAt?: Date
	): Promise<ResolvedDuration> {
		const mode = parseDurationMode(input.durationMode);
		const timeZone = await this.siteTimeZone();
		const context = {
			clock: this.clock,
			timeZone,
			createdAt: existingCreatedAt
		};
		try {
			if (mode === 'permanent') {
				return resolveDuration({ mode: 'permanent' }, context);
			}
			if (mode === 'end_date') {
				const local = cleanText(input.endsAtLocal ?? input.endsAt);
				return resolveDuration({ mode: 'end_date', localDateTime: local }, context);
			}
			if (mode === 'preset') {
				const presetId = parsePositiveInt(input.presetId, 'presetId');
				if (!presetId) {
					throw new ConfigError('validation.invalid_input', 'Choose a duration preset', {
						status: 400
					});
				}
				const [preset] = await this.db
					.select()
					.from(durationPresets)
					.where(eq(durationPresets.id, presetId))
					.limit(1);
				if (!preset) {
					throw new ConfigError('preset.not_found', 'Duration preset was not found', {
						status: 404
					});
				}
				return resolveDuration({ mode: 'preset', lengthSeconds: preset.lengthSeconds }, context);
			}
			const amountRaw = cleanText(input.customAmount);
			const amount = Number(amountRaw);
			if (!Number.isFinite(amount) || amount <= 0) {
				throw new ConfigError('validation.invalid_input', 'Custom duration must be a positive number', {
					status: 400
				});
			}
			const unit = cleanText(input.customUnit) || 'days';
			const seconds = Math.round(amount * unitSeconds(unit));
			return resolveDuration({ mode: 'custom', lengthSeconds: seconds }, context);
		} catch (error) {
			validationToConfig(error);
		}
	}

	private async resolveReason(tx: AppDatabase, input: MutationInput): Promise<{ reasonId: number | null; reason: string }> {
		const reasonId = parsePositiveInt(input.reasonId, 'reasonId');
		const custom = cleanText(input.reason);
		if (reasonId !== null) {
			const [row] = await tx
				.select({ id: banReasons.id, label: banReasons.label, isActive: banReasons.isActive })
				.from(banReasons)
				.where(eq(banReasons.id, reasonId))
				.limit(1);
			if (!row) {
				throw new ConfigError('reason.not_found', 'Ban reason was not found', { status: 404 });
			}
			const finalReason = custom === '' ? row.label : custom;
			if (finalReason.length > 1000) {
				throw new ConfigError('validation.invalid_input', 'Reason is too long', { status: 400 });
			}
			return { reasonId: row.id, reason: finalReason };
		}
		if (custom === '') {
			throw new ConfigError('validation.invalid_input', 'Reason is required', { status: 400 });
		}
		if (custom.length > 1000) {
			throw new ConfigError('validation.invalid_input', 'Reason is too long', { status: 400 });
		}
		return { reasonId: null, reason: custom };
	}

	private parsePlayerName(input: MutationInput): string {
		const name = cleanText(input.playerName);
		if (name === '' || name.length > 128) {
			throw new ConfigError('validation.invalid_input', 'Player name must be between 1 and 128 characters', {
				status: 400
			});
		}
		return name;
	}

	private parseSource(input: MutationInput): string | null {
		const source = cleanText(input.source);
		if (source === '') return 'web';
		if (source.length > 128) {
			throw new ConfigError('validation.invalid_input', 'Source label is too long', { status: 400 });
		}
		return source;
	}

	private parseAdminIp(input: MutationInput): string | null {
		const raw = cleanText(input.adminIp);
		if (raw === '') return null;
		const parsed = tryParseIpAddress(raw);
		return parsed ? parsed.ip : null;
	}

	private async targetForBan(input: MutationInput): Promise<{
		targetType: 'steam' | 'ip';
		steamId: string | null;
		steamIdLegacy: string | null;
		playerIp: string | null;
		playerIpLegacy: string | null;
	}> {
		const targetType = cleanText(input.targetType) || 'steam';
		if (targetType === 'steam') {
			const raw = cleanText(input.steamId);
			try {
				const parsed = parseSteamId(raw);
				return {
					targetType: 'steam',
					steamId: parsed.steam64,
					steamIdLegacy: parsed.legacy,
					playerIp: null,
					playerIpLegacy: null
				};
			} catch (error) {
				validationToConfig(error);
			}
		}
		if (targetType === 'ip') {
			const raw = cleanText(input.playerIp);
			try {
				const parsed = parseIpAddress(raw);
				return {
					targetType: 'ip',
					steamId: null,
					steamIdLegacy: null,
					playerIp: parsed.ip,
					playerIpLegacy: parsed.legacy
				};
			} catch (error) {
				validationToConfig(error);
			}
		}
		throw new ConfigError('validation.invalid_input', 'Target type must be steam or ip', {
			status: 400
		});
	}

	private async targetForComm(input: MutationInput): Promise<{
		steamId: string;
		steamIdLegacy: string;
	}> {
		try {
			const parsed = parseSteamId(cleanText(input.steamId));
			return { steamId: parsed.steam64, steamIdLegacy: parsed.legacy };
		} catch (error) {
			validationToConfig(error);
		}
	}

	private parseCommType(input: MutationInput): CommType {
		const commType = cleanText(input.commType) || 'mute';
		if (commType === 'mute' || commType === 'gag' || commType === 'silence') return commType;
		throw new ConfigError('validation.invalid_input', 'Comm type must be mute, gag, or silence', {
			status: 400
		});
	}

	private async findBanDuplicate(
		tx: AppDatabase,
		target: { targetType: 'steam' | 'ip'; steamId: string | null; playerIp: string | null },
		now: Date,
		excludeId?: number
	): Promise<number | null> {
		const targetCondition =
			target.targetType === 'steam'
				? and(eq(bans.targetType, 'steam'), eq(bans.steamId, target.steamId!))
				: and(eq(bans.targetType, 'ip'), eq(bans.playerIp, target.playerIp!));
		const conditions: SQL[] = [
			targetCondition!,
			isNull(bans.removedAt),
			or(eq(bans.isPermanent, true), gt(bans.endsAt, now))!
		];
		if (excludeId !== undefined) conditions.push(ne(bans.id, excludeId));
		const [row] = await tx
			.select({ id: bans.id })
			.from(bans)
			.where(and(...conditions))
			.limit(1);
		return row?.id ?? null;
	}

	private async findCommDuplicate(
		tx: AppDatabase,
		steamId: string,
		now: Date,
		excludeId?: number
	): Promise<number | null> {
		const conditions: SQL[] = [
			eq(comms.steamId, steamId),
			isNull(comms.removedAt),
			or(eq(comms.isPermanent, true), gt(comms.endsAt, now))!
		];
		if (excludeId !== undefined) conditions.push(ne(comms.id, excludeId));
		const [row] = await tx
			.select({ id: comms.id })
			.from(comms)
			.where(and(...conditions))
			.limit(1);
		return row?.id ?? null;
	}

	private async invalidateAfterCommit(targets: PublicCheckCacheTarget[]): Promise<void> {
		const redis = this.redis === undefined ? getRuntimeRedisClient(this.env) : this.redis;
		if (!redis) return;
		await invalidatePublicCheckCache(redis, targets, { logger: undefined });
	}

	private async latestAdminName(tx: AppDatabase, adminId: number | null): Promise<string | null> {
		if (!adminId) return null;
		const [row] = await tx.select({ username: admins.username }).from(admins).where(eq(admins.id, adminId)).limit(1);
		return row?.username ?? null;
	}

	async listBans(actor: Actor, filters: ModerationListFilters = {}): Promise<{ rows: ModerationListRow[]; total: number }> {
		await this.assertListAllowed(actor, 'ban');
		const now = this.clock.now();
		const status = filters.status ?? 'all';
		const limit = Math.min(500, Math.max(1, filters.limit ?? 100));
		const offset = Math.max(0, filters.offset ?? 0);
		const conditions: SQL[] = [];
		const search = cleanText(filters.search);
		if (search !== '') {
			const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
			conditions.push(
				or(
					like(bans.playerName, pattern),
					like(bans.steamId, pattern),
					like(bans.playerIp, pattern),
					like(bans.reason, pattern)
				)!
			);
		}
		if (filters.targetType === 'steam' || filters.targetType === 'ip') {
			conditions.push(eq(bans.targetType, filters.targetType));
		}
		if (status === 'active') {
			conditions.push(isNull(bans.removedAt), or(eq(bans.isPermanent, true), gt(bans.endsAt, now))!);
		} else if (status === 'expired') {
			conditions.push(isNull(bans.removedAt), eq(bans.isPermanent, false), lt(bans.endsAt, now));
		} else if (status === 'removed') {
			conditions.push(isNotNull(bans.removedAt));
		} else if (status === 'permanent') {
			conditions.push(eq(bans.isPermanent, true));
		}
		const where = conditions.length > 0 ? and(...conditions) : undefined;
		const [rows, totalRows] = await Promise.all([
			this.db
				.select({ ...getTableColumns(bans), adminName: admins.username })
				.from(bans)
				.leftJoin(admins, eq(bans.adminId, admins.id))
				.where(where)
				.orderBy(desc(bans.createdAt), desc(bans.id))
				.limit(limit)
				.offset(offset),
			this.db.select({ total: count() }).from(bans).where(where)
		]);
		return {
			rows: rows.map((row) => ({
				...row,
				status: statusOf(row, now)
			})),
			total: Number(totalRows[0]?.total ?? 0)
		};
	}

	async getBan(actor: Actor, id: number): Promise<ModerationListRow> {
		await this.assertListAllowed(actor, 'ban');
		const [row] = await this.db
			.select({ ...getTableColumns(bans), adminName: admins.username })
			.from(bans)
			.leftJoin(admins, eq(bans.adminId, admins.id))
			.where(eq(bans.id, id))
			.limit(1);
		if (!row) throw new ConfigError('ban.not_found', 'Ban was not found', { status: 404 });
		return { ...row, status: statusOf(row, this.clock.now()) };
	}

	async listComms(actor: Actor, filters: ModerationListFilters = {}): Promise<{ rows: ModerationListRow[]; total: number }> {
		await this.assertListAllowed(actor, 'comm');
		const now = this.clock.now();
		const status = filters.status ?? 'all';
		const limit = Math.min(500, Math.max(1, filters.limit ?? 100));
		const offset = Math.max(0, filters.offset ?? 0);
		const conditions: SQL[] = [];
		const search = cleanText(filters.search);
		if (search !== '') {
			const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
			conditions.push(or(like(comms.playerName, pattern), like(comms.steamId, pattern), like(comms.reason, pattern))!);
		}
		if (status === 'active') {
			conditions.push(isNull(comms.removedAt), or(eq(comms.isPermanent, true), gt(comms.endsAt, now))!);
		} else if (status === 'expired') {
			conditions.push(isNull(comms.removedAt), eq(comms.isPermanent, false), lt(comms.endsAt, now));
		} else if (status === 'removed') {
			conditions.push(isNotNull(comms.removedAt));
		} else if (status === 'permanent') {
			conditions.push(eq(comms.isPermanent, true));
		}
		const where = conditions.length > 0 ? and(...conditions) : undefined;
		const [rows, totalRows] = await Promise.all([
			this.db
				.select({ ...getTableColumns(comms), adminName: admins.username })
				.from(comms)
				.leftJoin(admins, eq(comms.adminId, admins.id))
				.where(where)
				.orderBy(desc(comms.createdAt), desc(comms.id))
				.limit(limit)
				.offset(offset),
			this.db.select({ total: count() }).from(comms).where(where)
		]);
		return {
			rows: rows.map((row) => ({ ...row, status: statusOf(row, now) })),
			total: Number(totalRows[0]?.total ?? 0)
		};
	}

	async getComm(actor: Actor, id: number): Promise<ModerationListRow> {
		await this.assertListAllowed(actor, 'comm');
		const [row] = await this.db
			.select({ ...getTableColumns(comms), adminName: admins.username })
			.from(comms)
			.leftJoin(admins, eq(comms.adminId, admins.id))
			.where(eq(comms.id, id))
			.limit(1);
		if (!row) throw new ConfigError('comm.not_found', 'Comms block was not found', { status: 404 });
		return { ...row, status: statusOf(row, this.clock.now()) };
	}

	async createBan(actor: Actor, input: MutationInput): Promise<ModerationListRow> {
		await this.requireCreate(actor, 'ban');
		const at = this.clock.now();
		const parsedTarget = await this.targetForBan(input);
		const playerName = this.parsePlayerName(input);
		const duration = await this.resolveDurationForInput(input);
		const source = this.parseSource(input);
		const adminIp = this.parseAdminIp(input);

		let createdId = 0;
		let cacheTarget: PublicCheckCacheTarget = {};
		try {
			createdId = await this.db.transaction(async (tx) => {
				const duplicate = await this.findBanDuplicate(tx, parsedTarget, at);
				if (duplicate !== null) {
					throw new ConfigError('ban.duplicate_active', 'An active ban already exists for this target', {
						status: 409,
						details: { existingId: duplicate }
					});
				}
				const { reasonId, reason } = await this.resolveReason(tx, input);
				const [result] = await tx.insert(bans).values({
					targetType: parsedTarget.targetType,
					steamId: parsedTarget.steamId,
					steamIdLegacy: parsedTarget.steamIdLegacy,
					playerIp: parsedTarget.playerIp,
					playerIpLegacy: parsedTarget.playerIpLegacy,
					playerName,
					reasonId,
					reason,
					lengthSeconds: duration.lengthSeconds,
					isPermanent: duration.isPermanent,
					endsAt: duration.endsAt,
					adminId: actor.adminId,
					adminIp,
					source,
					createdAt: at,
					updatedAt: at
				});
				const id = Number(result.insertId);
				await writeAudit(tx, this.audit, {
					actor,
					action: 'ban.create',
					severity: 'info',
					entityType: 'ban',
					entityId: id,
					message: `Created ban for ${playerName}`,
					metadata: {
						banId: id,
						targetType: parsedTarget.targetType,
						steamId: parsedTarget.steamId,
						playerIp: parsedTarget.playerIp,
						reason,
						isPermanent: duration.isPermanent,
						lengthSeconds: duration.lengthSeconds,
						endsAt: duration.endsAt?.toISOString() ?? null
					},
					at
				});
				await enqueueDiscordEvent(tx, {
					eventType: 'ban.created',
					entityType: 'ban',
					entityId: id,
					playerName,
					reason,
					durationSeconds: duration.lengthSeconds,
					isPermanent: duration.isPermanent,
					endsAt: duration.endsAt,
					adminDisplay: actor.adminName ?? 'System',
					occurredAt: at,
					dedupeKey: `ban:${id}:created:${at.getTime()}`
				});
				return id;
			});
			cacheTarget = {
				steamId: parsedTarget.steamId,
				steamIdLegacy: parsedTarget.steamIdLegacy,
				playerIp: parsedTarget.playerIp,
				playerIpLegacy: parsedTarget.playerIpLegacy
			};
		} catch (error) {
			if (error instanceof ConfigError) throw error;
			if (isValidationError(error)) validationToConfig(error);
			throw error;
		}
		await this.invalidateAfterCommit([cacheTarget]);
		return this.getBan(actor, createdId);
	}

	async updateBan(actor: Actor, id: number, input: MutationInput): Promise<ModerationListRow> {
		const existing = await this.getBan(actor, id);
		await this.requireEdit(actor, 'ban', existing);
		const at = this.clock.now();
		const parsedTarget = await this.targetForBan(input);
		const playerName = this.parsePlayerName(input);
		const duration = await this.resolveDurationForInput(input, existing.createdAt);
		const source = this.parseSource(input);
		const adminIp = this.parseAdminIp(input);
		const oldCacheTarget: PublicCheckCacheTarget = {
			steamId: existing.steamId,
			steamIdLegacy: existing.steamIdLegacy,
			playerIp: existing.playerIp ?? null,
			playerIpLegacy: existing.playerIpLegacy ?? null
		};
		try {
			await this.db.transaction(async (tx) => {
				const [locked] = await tx.select().from(bans).where(eq(bans.id, id)).limit(1).for('update');
				if (!locked) throw new ConfigError('ban.not_found', 'Ban was not found', { status: 404 });
				const duplicate = await this.findBanDuplicate(tx, parsedTarget, at, id);
				if (duplicate !== null) {
					throw new ConfigError('ban.duplicate_active', 'An active ban already exists for this target', {
						status: 409,
						details: { existingId: duplicate }
					});
				}
				const { reasonId, reason } = await this.resolveReason(tx, input);
				await tx
					.update(bans)
					.set({
						targetType: parsedTarget.targetType,
						steamId: parsedTarget.steamId,
						steamIdLegacy: parsedTarget.steamIdLegacy,
						playerIp: parsedTarget.playerIp,
						playerIpLegacy: parsedTarget.playerIpLegacy,
						playerName,
						reasonId,
						reason,
						lengthSeconds: duration.lengthSeconds,
						isPermanent: duration.isPermanent,
						endsAt: duration.endsAt,
						adminIp: adminIp ?? locked.adminIp,
						source,
						updatedAt: at
					})
					.where(eq(bans.id, id));
				await writeAudit(tx, this.audit, {
					actor,
					action: 'ban.update',
					severity: 'info',
					entityType: 'ban',
					entityId: id,
					message: `Updated ban for ${playerName}`,
					metadata: {
						banId: id,
						reason,
						isPermanent: duration.isPermanent,
						lengthSeconds: duration.lengthSeconds,
						endsAt: duration.endsAt?.toISOString() ?? null
					},
					at
				});
				await enqueueDiscordEvent(tx, {
					eventType: 'ban.updated',
					entityType: 'ban',
					entityId: id,
					playerName,
					reason,
					durationSeconds: duration.lengthSeconds,
					isPermanent: duration.isPermanent,
					endsAt: duration.endsAt,
					adminDisplay: actor.adminName ?? 'System',
					occurredAt: at,
					dedupeKey: `ban:${id}:updated:${at.getTime()}`
				});
			});
		} catch (error) {
			if (error instanceof ConfigError) throw error;
			if (isValidationError(error)) validationToConfig(error);
			throw error;
		}
		await this.invalidateAfterCommit([
			oldCacheTarget,
			{
				steamId: parsedTarget.steamId,
				steamIdLegacy: parsedTarget.steamIdLegacy,
				playerIp: parsedTarget.playerIp,
				playerIpLegacy: parsedTarget.playerIpLegacy
			}
		]);
		return this.getBan(actor, id);
	}

	async unbanBan(actor: Actor, id: number, input: MutationInput = {}): Promise<ModerationListRow> {
		const existing = await this.getBan(actor, id);
		await this.requireUnban(actor, 'ban', existing);
		const at = this.clock.now();
		const reason = cleanText(input.reason ?? input.removalReason);
		if (existing.removedAt) return existing;
		try {
			await this.db.transaction(async (tx) => {
				await tx
					.update(bans)
					.set({
						removedAt: at,
						removalKind: 'unbanned',
						removedBy: actor.adminId,
						removalReason: reason === '' ? null : reason.slice(0, 1000),
						updatedAt: at
					})
					.where(eq(bans.id, id));
				await writeAudit(tx, this.audit, {
					actor,
					action: 'ban.unban',
					severity: 'info',
					entityType: 'ban',
					entityId: id,
					message: `Unbanned ${existing.playerName}`,
					metadata: { banId: id, removalReason: reason === '' ? null : reason.slice(0, 1000) },
					at
				});
				await enqueueDiscordEvent(tx, {
					eventType: 'ban.unbanned',
					entityType: 'ban',
					entityId: id,
					playerName: existing.playerName,
					reason: existing.reason,
					durationSeconds: existing.lengthSeconds,
					isPermanent: existing.isPermanent,
					endsAt: existing.endsAt,
					adminDisplay: actor.adminName ?? 'System',
					occurredAt: at,
					dedupeKey: `ban:${id}:unbanned:${at.getTime()}`
				});
			});
		} catch (error) {
			if (error instanceof ConfigError) throw error;
			throw error;
		}
		await this.invalidateAfterCommit([
			{
				steamId: existing.steamId,
				steamIdLegacy: existing.steamIdLegacy,
				playerIp: existing.playerIp ?? null,
				playerIpLegacy: existing.playerIpLegacy ?? null
			}
		]);
		return this.getBan(actor, id);
	}

	async deleteBan(actor: Actor, id: number, input: MutationInput = {}): Promise<ModerationListRow> {
		const existing = await this.getBan(actor, id);
		await this.requireDelete(actor, 'ban', existing);
		const at = this.clock.now();
		const reason = cleanText(input.reason ?? input.removalReason);
		await this.db.transaction(async (tx) => {
			await tx
				.update(bans)
				.set({
					removedAt: existing.removedAt ?? at,
					removalKind: 'deleted',
					removedBy: actor.adminId,
					removalReason: reason === '' ? existing.removalReason : reason.slice(0, 1000),
					updatedAt: at
				})
				.where(eq(bans.id, id));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'ban.delete',
				severity: 'warning',
				entityType: 'ban',
				entityId: id,
				message: `Deleted ban for ${existing.playerName}`,
				metadata: { banId: id, removalReason: reason === '' ? null : reason.slice(0, 1000) },
				at
			});
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.deleted',
				entityType: 'ban',
				entityId: id,
				playerName: existing.playerName,
				reason: existing.reason,
				durationSeconds: existing.lengthSeconds,
				isPermanent: existing.isPermanent,
				endsAt: existing.endsAt,
				adminDisplay: actor.adminName ?? 'System',
				occurredAt: at,
				dedupeKey: `ban:${id}:deleted:${at.getTime()}`
			});
		});
		await this.invalidateAfterCommit([
			{
				steamId: existing.steamId,
				steamIdLegacy: existing.steamIdLegacy,
				playerIp: existing.playerIp ?? null,
				playerIpLegacy: existing.playerIpLegacy ?? null
			}
		]);
		return this.getBan(actor, id);
	}

	async reapplyBan(actor: Actor, id: number): Promise<ModerationListRow> {
		await this.requireCreate(actor, 'ban');
		const existing = await this.getBan(actor, id);
		const now = this.clock.now();
		if (existing.status === 'active') {
			throw new ConfigError('ban.already_active', 'This ban is already active', { status: 409 });
		}
		let duration: ResolvedDuration;
		try {
			duration = reapplyDuration(
				{ isPermanent: existing.isPermanent, lengthSeconds: existing.lengthSeconds },
				{ clock: this.clock, timeZone: await this.siteTimeZone() }
			);
		} catch (error) {
			validationToConfig(error);
		}
		let newId = 0;
		await this.db.transaction(async (tx) => {
			const duplicate = await this.findBanDuplicate(
				tx,
				{
					targetType: existing.targetType === 'ip' ? 'ip' : 'steam',
					steamId: existing.steamId,
					playerIp: existing.playerIp ?? null
				},
				now
			);
			if (duplicate !== null) {
				throw new ConfigError('ban.duplicate_active', 'An active ban already exists for this target', {
					status: 409,
					details: { existingId: duplicate }
				});
			}
			const [result] = await tx.insert(bans).values({
				targetType: existing.targetType === 'ip' ? 'ip' : 'steam',
				steamId: existing.steamId,
				steamIdLegacy: existing.steamIdLegacy,
				playerIp: existing.playerIp ?? null,
				playerIpLegacy: existing.playerIpLegacy ?? null,
				playerName: existing.playerName,
				reasonId: existing.reasonId,
				reason: existing.reason,
				lengthSeconds: duration.lengthSeconds,
				isPermanent: duration.isPermanent,
				endsAt: duration.endsAt,
				adminId: actor.adminId,
				source: 'reapply',
				createdAt: now,
				updatedAt: now
			});
			newId = Number(result.insertId);
			await writeAudit(tx, this.audit, {
				actor,
				action: 'ban.reapply',
				severity: 'info',
				entityType: 'ban',
				entityId: newId,
				message: `Reapplied ban from #${id} for ${existing.playerName}`,
				metadata: { sourceBanId: id, newBanId: newId },
				at: now
			});
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: newId,
				playerName: existing.playerName,
				reason: existing.reason,
				durationSeconds: duration.lengthSeconds,
				isPermanent: duration.isPermanent,
				endsAt: duration.endsAt,
				adminDisplay: actor.adminName ?? 'System',
				occurredAt: now,
				dedupeKey: `ban:${newId}:created:${now.getTime()}`
			});
		});
		await this.invalidateAfterCommit([
			{
				steamId: existing.steamId,
				steamIdLegacy: existing.steamIdLegacy,
				playerIp: existing.playerIp ?? null,
				playerIpLegacy: existing.playerIpLegacy ?? null
			}
		]);
		return this.getBan(actor, newId);
	}

	private async requireCommsEnabled(): Promise<void> {
		const service = new SettingsService(this.db, { clock: this.clock, env: this.env });
		if (!(await service.get('config.enablecomms'))) {
			throw new ConfigError('feature.disabled', 'Comms blocks are disabled', { status: 403 });
		}
	}

	async createComm(actor: Actor, input: MutationInput): Promise<ModerationListRow> {
		await this.requireCreate(actor, 'comm');
		await this.requireCommsEnabled();
		const at = this.clock.now();
		const parsedTarget = await this.targetForComm(input);
		const playerName = this.parsePlayerName(input);
		const commType = this.parseCommType(input);
		const duration = await this.resolveDurationForInput(input);
		const source = this.parseSource(input);
		const adminIp = this.parseAdminIp(input);
		let createdId = 0;
		try {
			createdId = await this.db.transaction(async (tx) => {
				const duplicate = await this.findCommDuplicate(tx, parsedTarget.steamId, at);
				if (duplicate !== null) {
					throw new ConfigError('comm.duplicate_active', 'An active comms block already exists for this player', {
						status: 409,
						details: { existingId: duplicate }
					});
				}
				const { reasonId, reason } = await this.resolveReason(tx, input);
				const [result] = await tx.insert(comms).values({
					steamId: parsedTarget.steamId,
					steamIdLegacy: parsedTarget.steamIdLegacy,
					playerName,
					commType,
					reasonId,
					reason,
					lengthSeconds: duration.lengthSeconds,
					isPermanent: duration.isPermanent,
					endsAt: duration.endsAt,
					adminId: actor.adminId,
					adminIp,
					source,
					createdAt: at,
					updatedAt: at
				});
				const id = Number(result.insertId);
				await writeAudit(tx, this.audit, {
					actor,
					action: 'comm.create',
					severity: 'info',
					entityType: 'comm',
					entityId: id,
					message: `Created ${commType} for ${playerName}`,
					metadata: {
						commId: id,
						steamId: parsedTarget.steamId,
						commType,
						reason,
						isPermanent: duration.isPermanent,
						lengthSeconds: duration.lengthSeconds,
						endsAt: duration.endsAt?.toISOString() ?? null
					},
					at
				});
				await enqueueDiscordEvent(tx, {
					eventType: 'comm.created',
					entityType: 'comm',
					entityId: id,
					playerName,
					reason,
					durationSeconds: duration.lengthSeconds,
					isPermanent: duration.isPermanent,
					endsAt: duration.endsAt,
					adminDisplay: actor.adminName ?? 'System',
					occurredAt: at,
					dedupeKey: `comm:${id}:created:${at.getTime()}`
				});
				return id;
			});
		} catch (error) {
			if (error instanceof ConfigError) throw error;
			if (isValidationError(error)) validationToConfig(error);
			throw error;
		}
		await this.invalidateAfterCommit([
			{ steamId: parsedTarget.steamId, steamIdLegacy: parsedTarget.steamIdLegacy }
		]);
		return this.getComm(actor, createdId);
	}

	async updateComm(actor: Actor, id: number, input: MutationInput): Promise<ModerationListRow> {
		const existing = await this.getComm(actor, id);
		await this.requireEdit(actor, 'comm', existing);
		await this.requireCommsEnabled();
		const at = this.clock.now();
		const parsedTarget = await this.targetForComm(input);
		const playerName = this.parsePlayerName(input);
		const commType = this.parseCommType(input);
		const duration = await this.resolveDurationForInput(input, existing.createdAt);
		const source = this.parseSource(input);
		const adminIp = this.parseAdminIp(input);
		try {
			await this.db.transaction(async (tx) => {
				const [locked] = await tx.select().from(comms).where(eq(comms.id, id)).limit(1).for('update');
				if (!locked) throw new ConfigError('comm.not_found', 'Comms block was not found', { status: 404 });
				const duplicate = await this.findCommDuplicate(tx, parsedTarget.steamId, at, id);
				if (duplicate !== null) {
					throw new ConfigError('comm.duplicate_active', 'An active comms block already exists for this player', {
						status: 409,
						details: { existingId: duplicate }
					});
				}
				const { reasonId, reason } = await this.resolveReason(tx, input);
				await tx
					.update(comms)
					.set({
						steamId: parsedTarget.steamId,
						steamIdLegacy: parsedTarget.steamIdLegacy,
						playerName,
						commType,
						reasonId,
						reason,
						lengthSeconds: duration.lengthSeconds,
						isPermanent: duration.isPermanent,
						endsAt: duration.endsAt,
						adminIp: adminIp ?? locked.adminIp,
						source,
						updatedAt: at
					})
					.where(eq(comms.id, id));
				await writeAudit(tx, this.audit, {
					actor,
					action: 'comm.update',
					severity: 'info',
					entityType: 'comm',
					entityId: id,
					message: `Updated comms block for ${playerName}`,
					metadata: {
						commId: id,
						commType,
						reason,
						isPermanent: duration.isPermanent,
						lengthSeconds: duration.lengthSeconds,
						endsAt: duration.endsAt?.toISOString() ?? null
					},
					at
				});
				await enqueueDiscordEvent(tx, {
					eventType: 'comm.updated',
					entityType: 'comm',
					entityId: id,
					playerName,
					reason,
					durationSeconds: duration.lengthSeconds,
					isPermanent: duration.isPermanent,
					endsAt: duration.endsAt,
					adminDisplay: actor.adminName ?? 'System',
					occurredAt: at,
					dedupeKey: `comm:${id}:updated:${at.getTime()}`
				});
			});
		} catch (error) {
			if (error instanceof ConfigError) throw error;
			if (isValidationError(error)) validationToConfig(error);
			throw error;
		}
		await this.invalidateAfterCommit([
			{ steamId: existing.steamId, steamIdLegacy: existing.steamIdLegacy },
			{ steamId: parsedTarget.steamId, steamIdLegacy: parsedTarget.steamIdLegacy }
		]);
		return this.getComm(actor, id);
	}

	async unbanComm(actor: Actor, id: number, input: MutationInput = {}): Promise<ModerationListRow> {
		const existing = await this.getComm(actor, id);
		await this.requireUnban(actor, 'comm', existing);
		const at = this.clock.now();
		const reason = cleanText(input.reason ?? input.removalReason);
		if (existing.removedAt) return existing;
		await this.db.transaction(async (tx) => {
			await tx
				.update(comms)
				.set({
					removedAt: at,
					removalKind: 'unbanned',
					removedBy: actor.adminId,
					removalReason: reason === '' ? null : reason.slice(0, 1000),
					updatedAt: at
				})
				.where(eq(comms.id, id));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'comm.unban',
				severity: 'info',
				entityType: 'comm',
				entityId: id,
				message: `Removed comms block for ${existing.playerName}`,
				metadata: { commId: id, removalReason: reason === '' ? null : reason.slice(0, 1000) },
				at
			});
			await enqueueDiscordEvent(tx, {
				eventType: 'comm.unbanned',
				entityType: 'comm',
				entityId: id,
				playerName: existing.playerName,
				reason: existing.reason,
				durationSeconds: existing.lengthSeconds,
				isPermanent: existing.isPermanent,
				endsAt: existing.endsAt,
				adminDisplay: actor.adminName ?? 'System',
				occurredAt: at,
				dedupeKey: `comm:${id}:unbanned:${at.getTime()}`
			});
		});
		await this.invalidateAfterCommit([
			{ steamId: existing.steamId, steamIdLegacy: existing.steamIdLegacy }
		]);
		return this.getComm(actor, id);
	}

	async deleteComm(actor: Actor, id: number, input: MutationInput = {}): Promise<ModerationListRow> {
		const existing = await this.getComm(actor, id);
		await this.requireDelete(actor, 'comm', existing);
		const at = this.clock.now();
		const reason = cleanText(input.reason ?? input.removalReason);
		await this.db.transaction(async (tx) => {
			await tx
				.update(comms)
				.set({
					removedAt: existing.removedAt ?? at,
					removalKind: 'deleted',
					removedBy: actor.adminId,
					removalReason: reason === '' ? existing.removalReason : reason.slice(0, 1000),
					updatedAt: at
				})
				.where(eq(comms.id, id));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'comm.delete',
				severity: 'warning',
				entityType: 'comm',
				entityId: id,
				message: `Deleted comms block for ${existing.playerName}`,
				metadata: { commId: id, removalReason: reason === '' ? null : reason.slice(0, 1000) },
				at
			});
			await enqueueDiscordEvent(tx, {
				eventType: 'comm.deleted',
				entityType: 'comm',
				entityId: id,
				playerName: existing.playerName,
				reason: existing.reason,
				durationSeconds: existing.lengthSeconds,
				isPermanent: existing.isPermanent,
				endsAt: existing.endsAt,
				adminDisplay: actor.adminName ?? 'System',
				occurredAt: at,
				dedupeKey: `comm:${id}:deleted:${at.getTime()}`
			});
		});
		await this.invalidateAfterCommit([
			{ steamId: existing.steamId, steamIdLegacy: existing.steamIdLegacy }
		]);
		return this.getComm(actor, id);
	}

	async reapplyComm(actor: Actor, id: number): Promise<ModerationListRow> {
		await this.requireCreate(actor, 'comm');
		await this.requireCommsEnabled();
		const existing = await this.getComm(actor, id);
		const now = this.clock.now();
		if (existing.status === 'active') {
			throw new ConfigError('comm.already_active', 'This comms block is already active', { status: 409 });
		}
		let duration: ResolvedDuration;
		try {
			duration = reapplyDuration(
				{ isPermanent: existing.isPermanent, lengthSeconds: existing.lengthSeconds },
				{ clock: this.clock, timeZone: await this.siteTimeZone() }
			);
		} catch (error) {
			validationToConfig(error);
		}
		let newId = 0;
		await this.db.transaction(async (tx) => {
			const duplicate = await this.findCommDuplicate(tx, existing.steamId ?? '', now);
			if (duplicate !== null) {
				throw new ConfigError('comm.duplicate_active', 'An active comms block already exists for this player', {
					status: 409,
					details: { existingId: duplicate }
				});
			}
			const [result] = await tx.insert(comms).values({
				steamId: existing.steamId,
				steamIdLegacy: existing.steamIdLegacy,
				playerName: existing.playerName,
				commType: existing.commType ?? 'mute',
				reasonId: existing.reasonId,
				reason: existing.reason,
				lengthSeconds: duration.lengthSeconds,
				isPermanent: duration.isPermanent,
				endsAt: duration.endsAt,
				adminId: actor.adminId,
				source: 'reapply',
				createdAt: now,
				updatedAt: now
			});
			newId = Number(result.insertId);
			await writeAudit(tx, this.audit, {
				actor,
				action: 'comm.reapply',
				severity: 'info',
				entityType: 'comm',
				entityId: newId,
				message: `Reapplied comms block from #${id} for ${existing.playerName}`,
				metadata: { sourceCommId: id, newCommId: newId },
				at: now
			});
			await enqueueDiscordEvent(tx, {
				eventType: 'comm.created',
				entityType: 'comm',
				entityId: newId,
				playerName: existing.playerName,
				reason: existing.reason,
				durationSeconds: duration.lengthSeconds,
				isPermanent: duration.isPermanent,
				endsAt: duration.endsAt,
				adminDisplay: actor.adminName ?? 'System',
				occurredAt: now,
				dedupeKey: `comm:${newId}:created:${now.getTime()}`
			});
		});
		await this.invalidateAfterCommit([
			{ steamId: existing.steamId, steamIdLegacy: existing.steamIdLegacy }
		]);
		return this.getComm(actor, newId);
	}

	async listComments(actor: Actor, parentType: 'ban' | 'comm', parentId: number): Promise<ModerationComment[]> {
		await this.assertListAllowed(actor, parentType);
		const rows = await this.db
			.select({
				id: comments.id,
				parentType: comments.parentType,
				parentId: comments.parentId,
				authorAdminId: comments.authorAdminId,
				authorName: comments.authorName,
				body: comments.body,
				createdAt: comments.createdAt,
				updatedAt: comments.updatedAt
			})
			.from(comments)
			.leftJoin(admins, eq(comments.authorAdminId, admins.id))
			.where(
				and(
					eq(comments.parentType, parentType),
					eq(comments.parentId, parentId),
					isNull(comments.removedAt)
				)
			)
			.orderBy(desc(comments.createdAt), desc(comments.id));
		return rows.map((row) => ({
			...row,
			authorName: row.authorName ?? null
		}));
	}

	async addComment(
		actor: Actor,
		parentType: 'ban' | 'comm',
		parentId: number,
		bodyInput: unknown
	): Promise<ModerationComment> {
		if (!hasAnyCapability(actor, BAN_VIEW_CAPABILITIES)) {
			await this.deny(actor, `${parentType}.comment`, parentType, parentId);
		}
		const body = cleanText(bodyInput);
		if (body === '' || body.length > 4000) {
			throw new ConfigError('validation.invalid_input', 'Comment must be between 1 and 4000 characters', {
				status: 400
			});
		}
		const at = this.clock.now();
		let createdId = 0;
		await this.db.transaction(async (tx) => {
			const [result] = await tx.insert(comments).values({
				parentType,
				parentId,
				authorAdminId: actor.adminId,
				authorName: actor.adminName ?? null,
				body,
				createdAt: at,
				updatedAt: at
			});
			createdId = Number(result.insertId);
			await writeAudit(tx, this.audit, {
				actor,
				action: `${parentType}.comment.create`,
				severity: 'info',
				entityType: parentType,
				entityId: parentId,
				message: `Added comment on ${parentType} #${parentId}`,
				metadata: { commentId: createdId },
				at
			});
		});
		const [row] = await this.db
			.select({
				id: comments.id,
				parentType: comments.parentType,
				parentId: comments.parentId,
				authorAdminId: comments.authorAdminId,
				authorName: comments.authorName,
				body: comments.body,
				createdAt: comments.createdAt,
				updatedAt: comments.updatedAt
			})
			.from(comments)
			.where(eq(comments.id, createdId))
			.limit(1);
		return { ...row, authorName: actor.adminName ?? row.authorName ?? null };
	}

	async deleteComment(actor: Actor, commentId: number): Promise<void> {
		const at = this.clock.now();
		const [existing] = await this.db.select().from(comments).where(eq(comments.id, commentId)).limit(1);
		if (!existing) throw new ConfigError('comment.not_found', 'Comment was not found', { status: 404 });
		if (!hasAnyCapability(actor, BAN_VIEW_CAPABILITIES)) {
			await this.deny(actor, 'comment.delete', existing.parentType === 'comm' ? 'comm' : 'ban', existing.parentId);
		}
		await this.db.transaction(async (tx) => {
			await tx
				.update(comments)
				.set({ removedAt: at, removedBy: actor.adminId, updatedAt: at })
				.where(eq(comments.id, commentId));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'comment.delete',
				severity: 'warning',
				entityType: existing.parentType === 'comm' ? 'comm' : 'ban',
				entityId: existing.parentId,
				message: `Deleted comment #${commentId}`,
				metadata: { commentId },
				at
			});
		});
	}

	async listPlayerNotes(actor: Actor, steamIdInput: string): Promise<PlayerNoteView[]> {
		await this.assertListAllowed(actor, 'ban');
		let steamId: string;
		try {
			steamId = parseSteamId(steamIdInput).steam64;
		} catch (error) {
			validationToConfig(error);
		}
		const rows = await this.db
			.select({
				id: playerNotes.id,
				steamId: playerNotes.steamId,
				authorAdminId: playerNotes.authorAdminId,
				authorName: admins.username,
				body: playerNotes.body,
				createdAt: playerNotes.createdAt
			})
			.from(playerNotes)
			.leftJoin(admins, eq(playerNotes.authorAdminId, admins.id))
			.where(and(eq(playerNotes.steamId, steamId), isNull(playerNotes.removedAt)))
			.orderBy(desc(playerNotes.createdAt), desc(playerNotes.id));
		return rows;
	}

	async addPlayerNote(actor: Actor, steamIdInput: string, bodyInput: unknown): Promise<PlayerNoteView> {
		if (!hasAnyCapability(actor, BAN_VIEW_CAPABILITIES)) {
			await this.deny(actor, 'note.create', 'ban', null);
		}
		let steamId: string;
		try {
			steamId = parseSteamId(steamIdInput).steam64;
		} catch (error) {
			validationToConfig(error);
		}
		const body = cleanText(bodyInput);
		if (body === '' || body.length > 4000) {
			throw new ConfigError('validation.invalid_input', 'Note must be between 1 and 4000 characters', {
				status: 400
			});
		}
		const at = this.clock.now();
		let createdId = 0;
		await this.db.transaction(async (tx) => {
			const [result] = await tx.insert(playerNotes).values({
				steamId,
				authorAdminId: actor.adminId,
				body,
				createdAt: at,
				updatedAt: at
			});
			createdId = Number(result.insertId);
			await writeAudit(tx, this.audit, {
				actor,
				action: 'note.create',
				severity: 'info',
				entityType: 'player_note',
				entityId: createdId,
				message: `Added private note for ${steamId}`,
				metadata: { noteId: createdId, steamId },
				at
			});
		});
		return {
			id: createdId,
			steamId,
			authorAdminId: actor.adminId,
			authorName: actor.adminName ?? null,
			body,
			createdAt: at
		};
	}

	async deletePlayerNote(actor: Actor, noteId: number): Promise<void> {
		if (!hasAnyCapability(actor, BAN_VIEW_CAPABILITIES)) {
			await this.deny(actor, 'note.delete', 'ban', null);
		}
		const at = this.clock.now();
		const [existing] = await this.db.select().from(playerNotes).where(eq(playerNotes.id, noteId)).limit(1);
		if (!existing) throw new ConfigError('note.not_found', 'Note was not found', { status: 404 });
		await this.db.transaction(async (tx) => {
			await tx
				.update(playerNotes)
				.set({ removedAt: at, removedBy: actor.adminId, updatedAt: at })
				.where(eq(playerNotes.id, noteId));
			await writeAudit(tx, this.audit, {
				actor,
				action: 'note.delete',
				severity: 'warning',
				entityType: 'player_note',
				entityId: noteId,
				message: `Deleted private note #${noteId}`,
				metadata: { noteId, steamId: existing.steamId },
				at
			});
		});
	}

	async playerHistory(actor: Actor, steamIdInput: string): Promise<{
		steamId: string;
		bans: ModerationListRow[];
		comms: ModerationListRow[];
		notes: PlayerNoteView[];
	}> {
		await this.assertListAllowed(actor, 'ban');
		const parsed = parseSteamId(steamIdInput);
		const now = this.clock.now();
		const [banRows, commRows, notes] = await Promise.all([
			this.db
				.select({ ...getTableColumns(bans), adminName: admins.username })
				.from(bans)
				.leftJoin(admins, eq(bans.adminId, admins.id))
				.where(eq(bans.steamId, parsed.steam64))
				.orderBy(desc(bans.createdAt), desc(bans.id)),
			this.db
				.select({ ...getTableColumns(comms), adminName: admins.username })
				.from(comms)
				.leftJoin(admins, eq(comms.adminId, admins.id))
				.where(eq(comms.steamId, parsed.steam64))
				.orderBy(desc(comms.createdAt), desc(comms.id)),
			this.listPlayerNotes(actor, parsed.steam64)
		]);
		return {
			steamId: parsed.steam64,
			bans: banRows.map((row) => ({ ...row, status: statusOf(row, now) })),
			comms: commRows.map((row) => ({ ...row, status: statusOf(row, now) })),
			notes
		};
	}
}
