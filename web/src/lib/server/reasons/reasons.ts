import { and, asc, eq, max, ne } from 'drizzle-orm';
import {
	authorizeOrDeny,
	defaultClock,
	mutationAt,
	writeAudit,
	type AuditSink,
	type Authorizer,
	type Clock,
	type MutationOptions
} from '../audit';
import type { AppDatabase } from '../database';
import { banReasons } from '../db/schema';
import type { BanReasonsRow } from './types';
import { ConfigError } from '../errors';
import { REASONS_CAPABILITY } from './constants';
import {
	parseBooleanInput,
	parseId,
	parseLabelValue,
	parseOptionalDescription,
	parseOrderedIds,
	translateWriteError
} from './validation';


export interface CreateBanReasonInput {
	label: unknown;
	description?: unknown;
	isActive?: unknown;
}

export interface UpdateBanReasonInput {
	label?: unknown;
	description?: unknown;
	isActive?: unknown;
}

export async function listBanReasons(
	db: AppDatabase,
	options: { activeOnly?: boolean } = {}
): Promise<BanReasonsRow[]> {
	const base = db.select().from(banReasons);
	const query = options.activeOnly ? base.where(eq(banReasons.isActive, true)) : base;
	return query.orderBy(asc(banReasons.position), asc(banReasons.id));
}

export async function listActiveBanReasons(db: AppDatabase): Promise<BanReasonsRow[]> {
	return listBanReasons(db, { activeOnly: true });
}

export async function getBanReason(db: AppDatabase, id: number): Promise<BanReasonsRow | null> {
	const reasonId = parseId(id);
	const [row] = await db.select().from(banReasons).where(eq(banReasons.id, reasonId)).limit(1);
	return row ?? null;
}

function duplicateLabelError(): ConfigError {
	return new ConfigError('reason.duplicate_label', 'A ban reason with this label already exists', {
		status: 409
	});
}

export async function createBanReason(
	db: AppDatabase,
	input: CreateBanReasonInput,
	options: MutationOptions
): Promise<BanReasonsRow> {
	await authorizeOrDeny(
		db,
		options,
		REASONS_CAPABILITY,
		'reason.create',
		'ban_reason',
		null
	);

	const label = parseLabelValue(input.label, 'Reason label', 128);
	const description = parseOptionalDescription(input.description);
	const isActive =
		input.isActive === undefined ? true : parseBooleanInput(input.isActive, 'isActive');

	const clock = options.clock ?? defaultClock();
	const at = mutationAt(options);

	try {
		return await db.transaction(async (tx) => {
			const [duplicate] = await tx
				.select({ id: banReasons.id })
				.from(banReasons)
				.where(eq(banReasons.label, label))
				.limit(1);
			if (duplicate) throw duplicateLabelError();

			const [maxRow] = await tx
				.select({ max: max(banReasons.position) })
				.from(banReasons);
			const position = Number(maxRow?.max ?? 0) + 1;

			const [result] = await tx.insert(banReasons).values({
				label,
				description,
				isActive,
				position,
				createdAt: at,
				updatedAt: at
			});
			const id = Number(result.insertId);
			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: 'reason.create',
				severity: 'info',
				entityType: 'ban_reason',
				entityId: id,
				message: `Created ban reason ${label}`,
				metadata: { label, isActive },
				at: clock.now()
			});
			const [created] = await tx.select().from(banReasons).where(eq(banReasons.id, id)).limit(1);
			return created;
		});
	} catch (error) {
		translateWriteError(error, 'reason.duplicate_label', 'A ban reason with this label already exists');
	}
}

export async function updateBanReason(
	db: AppDatabase,
	id: number,
	input: UpdateBanReasonInput,
	options: MutationOptions
): Promise<BanReasonsRow> {
	const reasonId = parseId(id);
	await authorizeOrDeny(db, options, REASONS_CAPABILITY, 'reason.update', 'ban_reason', reasonId, {
		reasonId
	});

	const updates: Partial<{
		label: string;
		description: string | null;
		isActive: boolean;
		updatedAt: Date;
	}> = {};
	if (input.label !== undefined) updates.label = parseLabelValue(input.label, 'Reason label', 128);
	if (input.description !== undefined) {
		updates.description = parseOptionalDescription(input.description);
	}
	if (input.isActive !== undefined) {
		updates.isActive = parseBooleanInput(input.isActive, 'isActive');
	}
	const at = mutationAt(options);
	updates.updatedAt = at;

	try {
		return await db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(banReasons)
				.where(eq(banReasons.id, reasonId))
				.limit(1);
			if (!existing) {
				throw new ConfigError('reason.not_found', `Ban reason ${reasonId} was not found`, {
					status: 404
				});
			}
			if (updates.label !== undefined) {
				const [duplicate] = await tx
					.select({ id: banReasons.id })
					.from(banReasons)
					.where(and(eq(banReasons.label, updates.label), ne(banReasons.id, reasonId)))
					.limit(1);
				if (duplicate) throw duplicateLabelError();
			}

			await tx.update(banReasons).set(updates).where(eq(banReasons.id, reasonId));

			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: 'reason.update',
				severity: 'info',
				entityType: 'ban_reason',
				entityId: reasonId,
				message: `Updated ban reason ${updates.label ?? existing.label}`,
				metadata: {
					reasonId,
					...(updates.label !== undefined ? { label: updates.label } : {}),
					...(updates.isActive !== undefined ? { isActive: updates.isActive } : {})
				},
				at
			});
			const [updated] = await tx
				.select()
				.from(banReasons)
				.where(eq(banReasons.id, reasonId))
				.limit(1);
			return updated;
		});
	} catch (error) {
		translateWriteError(error, 'reason.duplicate_label', 'A ban reason with this label already exists');
	}
}

export async function setBanReasonActive(
	db: AppDatabase,
	id: number,
	isActive: unknown,
	options: MutationOptions
): Promise<BanReasonsRow> {
	const reasonId = parseId(id);
	const active = parseBooleanInput(isActive, 'isActive');
	await authorizeOrDeny(
		db,
		options,
		REASONS_CAPABILITY,
		active ? 'reason.activate' : 'reason.deactivate',
		'ban_reason',
		reasonId,
		{ reasonId, isActive: active }
	);

	const at = mutationAt(options);
	return db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(banReasons)
			.where(eq(banReasons.id, reasonId))
			.limit(1);
		if (!existing) {
			throw new ConfigError('reason.not_found', `Ban reason ${reasonId} was not found`, {
				status: 404
			});
		}
		if (existing.isActive !== active) {
			await tx
				.update(banReasons)
				.set({ isActive: active, updatedAt: at })
				.where(eq(banReasons.id, reasonId));
			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: active ? 'reason.activate' : 'reason.deactivate',
				severity: 'info',
				entityType: 'ban_reason',
				entityId: reasonId,
				message: `${active ? 'Activated' : 'Deactivated'} ban reason ${existing.label}`,
				metadata: { reasonId, label: existing.label, isActive: active },
				at
			});
		}
		const [updated] = await tx
			.select()
			.from(banReasons)
			.where(eq(banReasons.id, reasonId))
			.limit(1);
		return updated;
	});
}

export async function deleteBanReason(
	db: AppDatabase,
	id: number,
	options: MutationOptions
): Promise<void> {
	const reasonId = parseId(id);
	await authorizeOrDeny(db, options, REASONS_CAPABILITY, 'reason.delete', 'ban_reason', reasonId, {
		reasonId
	});
	const at = mutationAt(options);
	await db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(banReasons)
			.where(eq(banReasons.id, reasonId))
			.limit(1);
		if (!existing) {
			throw new ConfigError('reason.not_found', `Ban reason ${reasonId} was not found`, {
				status: 404
			});
		}
		await tx.delete(banReasons).where(eq(banReasons.id, reasonId));
		await writeAudit(tx, options.audit, {
			actor: options.actor,
			action: 'reason.delete',
			severity: 'warning',
			entityType: 'ban_reason',
			entityId: reasonId,
			message: `Deleted ban reason ${existing.label}`,
			metadata: { reasonId, label: existing.label },
			at
		});
	});
}

/** Reorder all reasons; `orderedIds` must contain every existing id once. */
export async function reorderBanReasons(
	db: AppDatabase,
	orderedIds: unknown,
	options: MutationOptions
): Promise<BanReasonsRow[]> {
	await authorizeOrDeny(db, options, REASONS_CAPABILITY, 'reason.reorder', 'ban_reason', null);
	const ids = parseOrderedIds(orderedIds);
	const at = mutationAt(options);

	return db.transaction(async (tx) => {
		const existing = await tx.select({ id: banReasons.id }).from(banReasons);
		const existingIds = new Set(existing.map((row) => row.id));
		if (
			existingIds.size !== ids.length ||
			ids.some((id) => !existingIds.has(id))
		) {
			throw new ConfigError(
				'validation.invalid_order',
				'Order must include every ban reason exactly once',
				{ status: 400 }
			);
		}
		for (let index = 0; index < ids.length; index += 1) {
			await tx
				.update(banReasons)
				.set({ position: index + 1, updatedAt: at })
				.where(eq(banReasons.id, ids[index]));
		}
		if (ids.length > 0) {
			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: 'reason.reorder',
				severity: 'info',
				entityType: 'ban_reason',
				entityId: null,
				message: 'Reordered ban reasons',
				metadata: { orderedIds: ids },
				at
			});
		}
		return tx
			.select()
			.from(banReasons)
			.orderBy(asc(banReasons.position), asc(banReasons.id));
	});
}

export type { AuditSink, Authorizer, Clock };
