import { and, asc, eq, max, ne } from 'drizzle-orm';
import {
	authorizeOrDeny,
	defaultClock,
	mutationAt,
	writeAudit,
	type MutationOptions
} from '../audit';
import type { AppDatabase } from '../database';
import { durationPresets } from '../db/schema';
import { ConfigError } from '../errors';
import type { DurationPresetRow } from './types';
import { PRESETS_CAPABILITY } from './constants';
import {
	parseBooleanInput,
	parseDurationSeconds,
	parseId,
	parseLabelValue,
	parseOrderedIds,
	parsePresetName,
	translateWriteError
} from './validation';


export interface CreateDurationPresetInput {
	name: unknown;
	label: unknown;
	lengthSeconds: unknown;
	isActive?: unknown;
}

export interface UpdateDurationPresetInput {
	name?: unknown;
	label?: unknown;
	lengthSeconds?: unknown;
	isActive?: unknown;
}

/**
 * Duration arithmetic for presets: `endsAt = start + lengthSeconds`.
 * Permanent bans are a mode on the ban form (`is_permanent = 1`,
 * `ends_at = NULL`) and are never represented by a duration preset.
 */
export function computePresetEndsAt(lengthSeconds: number, start: Date): Date {
	const seconds = parseDurationSeconds(lengthSeconds);
	if (!(start instanceof Date) || Number.isNaN(start.getTime())) {
		throw new ConfigError('validation.invalid_date', 'A valid start date is required', {
			status: 400
		});
	}
	return new Date(start.getTime() + seconds * 1000);
}

export function presetDurationDays(lengthSeconds: number): number {
	const seconds = parseDurationSeconds(lengthSeconds);
	return seconds / 86_400;
}

export async function listDurationPresets(
	db: AppDatabase,
	options: { activeOnly?: boolean } = {}
): Promise<DurationPresetRow[]> {
	const base = db.select().from(durationPresets);
	const query = options.activeOnly ? base.where(eq(durationPresets.isActive, true)) : base;
	return query.orderBy(asc(durationPresets.position), asc(durationPresets.id));
}

export async function listActiveDurationPresets(db: AppDatabase): Promise<DurationPresetRow[]> {
	return listDurationPresets(db, { activeOnly: true });
}

export async function getDurationPreset(
	db: AppDatabase,
	id: number
): Promise<DurationPresetRow | null> {
	const presetId = parseId(id);
	const [row] = await db
		.select()
		.from(durationPresets)
		.where(eq(durationPresets.id, presetId))
		.limit(1);
	return row ?? null;
}

export async function getDurationPresetByName(
	db: AppDatabase,
	name: string
): Promise<DurationPresetRow | null> {
	const [row] = await db
		.select()
		.from(durationPresets)
		.where(eq(durationPresets.name, name))
		.limit(1);
	return row ?? null;
}

function duplicateNameError(): ConfigError {
	return new ConfigError('preset.duplicate_name', 'A duration preset with this name already exists', {
		status: 409
	});
}

function duplicateLabelError(): ConfigError {
	return new ConfigError('preset.duplicate_label', 'A duration preset with this label already exists', {
		status: 409
	});
}

export async function createDurationPreset(
	db: AppDatabase,
	input: CreateDurationPresetInput,
	options: MutationOptions
): Promise<DurationPresetRow> {
	await authorizeOrDeny(db, options, PRESETS_CAPABILITY, 'preset.create', 'duration_preset', null);

	const name = parsePresetName(input.name);
	const label = parseLabelValue(input.label, 'Preset label', 128);
	const lengthSeconds = parseDurationSeconds(input.lengthSeconds);
	const isActive =
		input.isActive === undefined ? true : parseBooleanInput(input.isActive, 'isActive');

	const at = mutationAt(options);
	try {
		return await db.transaction(async (tx) => {
			const [dupName] = await tx
				.select({ id: durationPresets.id })
				.from(durationPresets)
				.where(eq(durationPresets.name, name))
				.limit(1);
			if (dupName) throw duplicateNameError();
			const [dupLabel] = await tx
				.select({ id: durationPresets.id })
				.from(durationPresets)
				.where(eq(durationPresets.label, label))
				.limit(1);
			if (dupLabel) throw duplicateLabelError();

			const [maxRow] = await tx
				.select({ max: max(durationPresets.position) })
				.from(durationPresets);
			const position = Number(maxRow?.max ?? 0) + 1;

			const [result] = await tx.insert(durationPresets).values({
				name,
				label,
				lengthSeconds,
				isActive,
				position,
				createdAt: at,
				updatedAt: at
			});
			const id = Number(result.insertId);
			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: 'preset.create',
				severity: 'info',
				entityType: 'duration_preset',
				entityId: id,
				message: `Created duration preset ${name} (${label})`,
				metadata: { name, label, lengthSeconds, isActive },
				at: (options.clock ?? defaultClock()).now()
			});
			const [created] = await tx
				.select()
				.from(durationPresets)
				.where(eq(durationPresets.id, id))
				.limit(1);
			return created;
		});
	} catch (error) {
		translateWriteError(error, 'preset.duplicate_name', 'A duration preset with this name already exists');
	}
}

export async function updateDurationPreset(
	db: AppDatabase,
	id: number,
	input: UpdateDurationPresetInput,
	options: MutationOptions
): Promise<DurationPresetRow> {
	const presetId = parseId(id);
	await authorizeOrDeny(db, options, PRESETS_CAPABILITY, 'preset.update', 'duration_preset', presetId, {
		presetId
	});

	const at = mutationAt(options);
	const updates: Partial<{
		name: string;
		label: string;
		lengthSeconds: number;
		isActive: boolean;
		updatedAt: Date;
	}> = {};
	if (input.name !== undefined) updates.name = parsePresetName(input.name);
	if (input.label !== undefined) {
		updates.label = parseLabelValue(input.label, 'Preset label', 128);
	}
	if (input.lengthSeconds !== undefined) {
		updates.lengthSeconds = parseDurationSeconds(input.lengthSeconds);
	}
	if (input.isActive !== undefined) {
		updates.isActive = parseBooleanInput(input.isActive, 'isActive');
	}
	updates.updatedAt = at;

	try {
		return await db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(durationPresets)
				.where(eq(durationPresets.id, presetId))
				.limit(1);
			if (!existing) {
				throw new ConfigError('preset.not_found', `Duration preset ${presetId} was not found`, {
					status: 404
				});
			}
			if (updates.name !== undefined) {
				const [dupName] = await tx
					.select({ id: durationPresets.id })
					.from(durationPresets)
					.where(and(eq(durationPresets.name, updates.name), ne(durationPresets.id, presetId)))
					.limit(1);
				if (dupName) throw duplicateNameError();
			}
			if (updates.label !== undefined) {
				const [dupLabel] = await tx
					.select({ id: durationPresets.id })
					.from(durationPresets)
					.where(and(eq(durationPresets.label, updates.label), ne(durationPresets.id, presetId)))
					.limit(1);
				if (dupLabel) throw duplicateLabelError();
			}

			await tx.update(durationPresets).set(updates).where(eq(durationPresets.id, presetId));
			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: 'preset.update',
				severity: 'info',
				entityType: 'duration_preset',
				entityId: presetId,
				message: `Updated duration preset ${updates.name ?? existing.name}`,
				metadata: {
					presetId,
					...(updates.name !== undefined ? { name: updates.name } : {}),
					...(updates.label !== undefined ? { label: updates.label } : {}),
					...(updates.lengthSeconds !== undefined
						? { lengthSeconds: updates.lengthSeconds }
						: {}),
					...(updates.isActive !== undefined ? { isActive: updates.isActive } : {})
				},
				at
			});
			const [updated] = await tx
				.select()
				.from(durationPresets)
				.where(eq(durationPresets.id, presetId))
				.limit(1);
			return updated;
		});
	} catch (error) {
		translateWriteError(error, 'preset.duplicate_name', 'A duration preset with this name already exists');
	}
}

export async function setDurationPresetActive(
	db: AppDatabase,
	id: number,
	isActive: unknown,
	options: MutationOptions
): Promise<DurationPresetRow> {
	const presetId = parseId(id);
	const active = parseBooleanInput(isActive, 'isActive');
	await authorizeOrDeny(
		db,
		options,
		PRESETS_CAPABILITY,
		active ? 'preset.activate' : 'preset.deactivate',
		'duration_preset',
		presetId,
		{ presetId, isActive: active }
	);

	const at = mutationAt(options);
	return db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(durationPresets)
			.where(eq(durationPresets.id, presetId))
			.limit(1);
		if (!existing) {
			throw new ConfigError('preset.not_found', `Duration preset ${presetId} was not found`, {
				status: 404
			});
		}
		if (existing.isActive !== active) {
			await tx
				.update(durationPresets)
				.set({ isActive: active, updatedAt: at })
				.where(eq(durationPresets.id, presetId));
			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: active ? 'preset.activate' : 'preset.deactivate',
				severity: 'info',
				entityType: 'duration_preset',
				entityId: presetId,
				message: `${active ? 'Activated' : 'Deactivated'} duration preset ${existing.name}`,
				metadata: { presetId, name: existing.name, isActive: active },
				at
			});
		}
		const [updated] = await tx
			.select()
			.from(durationPresets)
			.where(eq(durationPresets.id, presetId))
			.limit(1);
		return updated;
	});
}

export async function deleteDurationPreset(
	db: AppDatabase,
	id: number,
	options: MutationOptions
): Promise<void> {
	const presetId = parseId(id);
	await authorizeOrDeny(db, options, PRESETS_CAPABILITY, 'preset.delete', 'duration_preset', presetId, {
		presetId
	});
	const at = mutationAt(options);
	await db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(durationPresets)
			.where(eq(durationPresets.id, presetId))
			.limit(1);
		if (!existing) {
			throw new ConfigError('preset.not_found', `Duration preset ${presetId} was not found`, {
				status: 404
			});
		}
		await tx.delete(durationPresets).where(eq(durationPresets.id, presetId));
		await writeAudit(tx, options.audit, {
			actor: options.actor,
			action: 'preset.delete',
			severity: 'warning',
			entityType: 'duration_preset',
			entityId: presetId,
			message: `Deleted duration preset ${existing.name}`,
			metadata: { presetId, name: existing.name },
			at
		});
	});
}

export async function reorderDurationPresets(
	db: AppDatabase,
	orderedIds: unknown,
	options: MutationOptions
): Promise<DurationPresetRow[]> {
	await authorizeOrDeny(db, options, PRESETS_CAPABILITY, 'preset.reorder', 'duration_preset', null);
	const ids = parseOrderedIds(orderedIds);
	const at = mutationAt(options);

	return db.transaction(async (tx) => {
		const existing = await tx.select({ id: durationPresets.id }).from(durationPresets);
		const existingIds = new Set(existing.map((row) => row.id));
		if (existingIds.size !== ids.length || ids.some((id) => !existingIds.has(id))) {
			throw new ConfigError(
				'validation.invalid_order',
				'Order must include every duration preset exactly once',
				{ status: 400 }
			);
		}
		for (let index = 0; index < ids.length; index += 1) {
			await tx
				.update(durationPresets)
				.set({ position: index + 1, updatedAt: at })
				.where(eq(durationPresets.id, ids[index]));
		}
		if (ids.length > 0) {
			await writeAudit(tx, options.audit, {
				actor: options.actor,
				action: 'preset.reorder',
				severity: 'info',
				entityType: 'duration_preset',
				entityId: null,
				message: 'Reordered duration presets',
				metadata: { orderedIds: ids },
				at
			});
		}
		return tx
			.select()
			.from(durationPresets)
			.orderBy(asc(durationPresets.position), asc(durationPresets.id));
	});
}
