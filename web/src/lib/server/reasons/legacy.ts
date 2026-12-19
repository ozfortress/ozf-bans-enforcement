import { authorizeOrDeny, mutationAt, SYSTEM_ACTOR, writeAudit, type MutationOptions } from '../audit';
import type { AppDatabase } from '../database';
import { banReasons, durationPresets } from '../db/schema';
import { ConfigError } from '../errors';
import { MONTH_SECONDS, YEAR_SECONDS } from '../settings/defaults';
import { REASONS_CAPABILITY } from './constants';
import type { BanReasonsRow, DurationPresetRow } from './types';

/**
 * Parse the legacy `sb_settings` value for `bans.customreasons`, which is a
 * PHP-serialized array of strings, e.g.
 *   a:8:{i:0;s:15:"3-Month OZF Ban";...}
 * Length prefixes are byte lengths (UTF-8), matching PHP's serialize().
 */
export function parseLegacyCustomReasons(serialized: string): string[] {
	if (typeof serialized !== 'string') {
		throw invalidSerialized();
	}
	const trimmed = serialized.trim();
	if (trimmed === '') {
		throw invalidSerialized();
	}
	const buffer = Buffer.from(trimmed, 'utf8');
	let position = 0;

	const expectAscii = (text: string): void => {
		const bytes = Buffer.from(text, 'ascii');
		if (position + bytes.length > buffer.length) throw invalidSerialized();
		for (let index = 0; index < bytes.length; index += 1) {
			if (buffer[position + index] !== bytes[index]) throw invalidSerialized();
		}
		position += bytes.length;
	};

	const readMatch = (pattern: RegExp): RegExpExecArray => {
		const rest = buffer.subarray(position).toString('latin1');
		const match = pattern.exec(rest);
		if (!match) throw invalidSerialized();
		position += match[0].length;
		return match;
	};

	const header = readMatch(/^a:(\d+):\{/);
	const count = Number(header[1]);
	if (!Number.isSafeInteger(count) || count < 0 || count > 10_000) throw invalidSerialized();

	const labels: string[] = [];
	for (let index = 0; index < count; index += 1) {
		readMatch(/^i:-?\d+;/);
		const stringHeader = readMatch(/^s:(\d+):/);
		const byteLength = Number(stringHeader[1]);
		if (!Number.isSafeInteger(byteLength) || byteLength < 0) throw invalidSerialized();
		expectAscii('"');
		if (position + byteLength > buffer.length) throw invalidSerialized();
		const value = buffer.subarray(position, position + byteLength).toString('utf8');
		position += byteLength;
		expectAscii('";');
		labels.push(value);
	}
	readMatch(/^\}/);
	if (buffer.subarray(position).toString('utf8').trim() !== '') throw invalidSerialized();
	return labels;
}

function invalidSerialized(): ConfigError {
	return new ConfigError(
		'validation.invalid_legacy_reasons',
		'Legacy custom reasons must be a PHP-serialized array of labels',
		{ status: 400 }
	);
}

export interface LegacyDurationPreset {
	name: string;
	label: string;
	lengthSeconds: number;
}

/**
 * Derive a duration preset from a legacy reason label. Uses the documented
 * 30-day month and 360-day year convention. Labels without a leading duration
 * (including Permanent, which is a mode not a preset) return null.
 */
export function parseLegacyDurationLabel(label: string): LegacyDurationPreset | null {
	if (typeof label !== 'string') return null;
	const trimmed = label.trim();
	if (/^permanent\b/i.test(trimmed)) return null;
	const match = /^(\d+)\s*-?\s*(month|months|year|years)\b/i.exec(trimmed);
	if (!match) return null;
	const amount = Number(match[1]);
	if (!Number.isSafeInteger(amount) || amount <= 0) return null;
	const isYear = match[2].toLowerCase().startsWith('year');
	const lengthSeconds = amount * (isYear ? YEAR_SECONDS : MONTH_SECONDS);
	if (lengthSeconds <= 0 || lengthSeconds > 4_294_967_295) return null;
	const unit = isYear ? 'year' : 'month';
	return {
		name: `${amount}${isYear ? 'y' : 'm'}`,
		label: `${amount} ${unit}${amount === 1 ? '' : 's'}`,
		lengthSeconds
	};
}

export interface ImportLegacyReasonsResult {
	labels: string[];
	reasonsCreated: number;
	presetsCreated: number;
	reasons: BanReasonsRow[];
	presets: DurationPresetRow[];
}

export interface ImportLegacyReasonsOptions extends Partial<MutationOptions> {}

/**
 * Idempotently seed `ban_reasons` (and matching timed `duration_presets`)
 * from the legacy `bans.customreasons` value or an explicit label list.
 * Existing admin-created or renamed rows are preserved; only missing labels
 * and presets are appended in legacy order. Never removes or deactivates rows.
 */
export async function importLegacyReasons(
	db: AppDatabase,
	serializedOrLabels: string | readonly string[],
	options: ImportLegacyReasonsOptions = {}
): Promise<ImportLegacyReasonsResult> {
	const actor = options.actor ?? SYSTEM_ACTOR;
	const mutationOptions: MutationOptions = {
		actor,
		...(options.clock ? { clock: options.clock } : {}),
		...(options.audit ? { audit: options.audit } : {}),
		...(options.authorize ? { authorize: options.authorize } : {})
	};

	const rawLabels =
		typeof serializedOrLabels === 'string'
			? parseLegacyCustomReasons(serializedOrLabels)
			: [...serializedOrLabels];

	const labels: string[] = [];
	const seen = new Set<string>();
	for (const raw of rawLabels) {
		if (typeof raw !== 'string') throw invalidSerialized();
		const label = raw.trim();
		if (label === '') throw invalidSerialized();
		if (label.length > 128) {
			throw new ConfigError('validation.too_long', 'Reason label must be at most 128 characters', {
				status: 400
			});
		}
		const dedupeKey = label.toLowerCase();
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);
		labels.push(label);
	}

	await authorizeOrDeny(
		db,
		mutationOptions,
		REASONS_CAPABILITY,
		'reason.legacy_import',
		'ban_reason',
		null,
		{ labelCount: labels.length }
	);

	const at = mutationAt(mutationOptions);
	return db.transaction(async (tx) => {
		const existingReasons = await tx.select().from(banReasons).orderBy(banReasons.id);
		const existingPresets = await tx.select().from(durationPresets).orderBy(durationPresets.id);
		const reasonByLabel = new Map(existingReasons.map((row) => [row.label.toLowerCase(), row]));
		const presetByName = new Map(existingPresets.map((row) => [row.name.toLowerCase(), row]));

		let reasonPosition = Math.max(0, ...existingReasons.map((row) => row.position));
		let presetPosition = Math.max(0, ...existingPresets.map((row) => row.position));
		let reasonsCreated = 0;
		let presetsCreated = 0;

		for (const label of labels) {
			if (!reasonByLabel.has(label.toLowerCase())) {
				reasonPosition += 1;
				await tx.insert(banReasons).values({
					label,
					description: null,
					isActive: true,
					position: reasonPosition,
					createdAt: at,
					updatedAt: at
				});
				reasonsCreated += 1;
			}

			const preset = parseLegacyDurationLabel(label);
			if (preset && !presetByName.has(preset.name.toLowerCase())) {
				presetPosition += 1;
				await tx.insert(durationPresets).values({
					name: preset.name,
					label: preset.label,
					lengthSeconds: preset.lengthSeconds,
					isActive: true,
					position: presetPosition,
					createdAt: at,
					updatedAt: at
				});
				presetByName.set(preset.name.toLowerCase(), {
					id: 0,
					name: preset.name,
					label: preset.label,
					lengthSeconds: preset.lengthSeconds,
					isActive: true,
					position: presetPosition,
					createdAt: at,
					updatedAt: at
				});
				presetsCreated += 1;
			}
		}

		if (reasonsCreated > 0 || presetsCreated > 0) {
			await writeAudit(tx, mutationOptions.audit, {
				actor,
				action: 'reason.legacy_import',
				severity: 'info',
				entityType: 'ban_reason',
				entityId: null,
				message: `Imported ${reasonsCreated} ban reasons and ${presetsCreated} duration presets from legacy settings`,
				metadata: { labelCount: labels.length, reasonsCreated, presetsCreated },
				at
			});
		}

		const reasons = await tx.select().from(banReasons).orderBy(banReasons.position, banReasons.id);
		const presets = await tx
			.select()
			.from(durationPresets)
			.orderBy(durationPresets.position, durationPresets.id);
		return { labels, reasonsCreated, presetsCreated, reasons, presets };
	});
}
