import type { Clock } from './clock';
import { clockNowMs } from './clock';
import { ValidationCodes, ValidationError } from './errors';
import { DEFAULT_SITE_TIMEZONE, resolveEndDate } from './time';

/**
 * Duration and end-date arithmetic.
 *
 * A ban/comms row is either:
 *  - permanent: `isPermanent = true`, `endsAt = null`, `lengthSeconds = null`
 *    (legacy SourceBans sentinel: `length = 0` and `ends = 0`), or
 *  - timed: `isPermanent = false`, a future `endsAt`, and a positive
 *    `lengthSeconds`.
 *
 * Timed durations come from a preset/custom length in seconds (ends at
 * `createdAt/now + length`) or from an explicit site-timezone end date
 * (`endsAt` converted from `datetime-local`, length derived from the end
 * date). Every relative calculation uses the injected Clock.
 */

/** Legacy SourceBans permanent sentinel for `length` (minutes) and `ends`. */
export const PERMANENT_SENTINEL = 0;

/** 100 years of seconds; mirrors the legacy "unrealistically large" guard. */
export const MAX_LENGTH_SECONDS = 60 * 24 * 365 * 100; // 3_153_600_000

export type DurationMode = 'permanent' | 'preset' | 'custom' | 'end_date';

export type DurationInput =
	| { mode: 'permanent' }
	| { mode: 'preset'; lengthSeconds: number }
	| { mode: 'custom'; lengthSeconds: number }
	| { mode: 'end_date'; localDateTime: string };

export interface ResolvedDuration {
	mode: DurationMode;
	isPermanent: boolean;
	/** `null` for permanent; otherwise the UTC end instant. */
	endsAt: Date | null;
	/** `null` for permanent; otherwise whole seconds > 0. */
	lengthSeconds: number | null;
	/** Instant the relative calculation was anchored to (the clock's now). */
	resolvedAt: Date;
}

export interface DurationContext {
	clock: Clock;
	/** Site timezone for `end_date` inputs; defaults to Australia/Sydney. */
	timeZone?: string;
	/**
	 * For edits/derived lengths: the record's original `created_at`. The
	 * explicit end date's `lengthSeconds` is derived from
	 * `endsAt - createdAt` (creating a record omits this, so it defaults to
	 * the clock's now). Preset/custom lengths are always anchored to now.
	 */
	createdAt?: Date;
	/** Field name reported on validation errors. */
	field?: string;
}

function invalidDuration(message: string, field: string, details?: Record<string, unknown>) {
	return new ValidationError(ValidationCodes.InvalidDuration, message, { field, details });
}

/**
 * Validate a whole number of seconds for a timed duration.
 *
 * @throws {ValidationError} `invalid_duration` (non-integer/non-finite),
 *   `negative_length`, `zero_length`, or `length_too_large`.
 */
export function validateLengthSeconds(value: number, field = 'length_seconds'): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
		throw invalidDuration('Duration must be a whole number of seconds', field, { value });
	}
	if (value < 0) {
		throw new ValidationError(ValidationCodes.NegativeLength, 'Duration cannot be negative', {
			field,
			details: { value }
		});
	}
	if (value === 0) {
		throw new ValidationError(ValidationCodes.ZeroLength, 'Duration must be greater than zero', {
			field,
			details: { value }
		});
	}
	if (value > MAX_LENGTH_SECONDS) {
		throw new ValidationError(ValidationCodes.LengthTooLarge, 'Duration is too large', {
			field,
			details: { value, max: MAX_LENGTH_SECONDS }
		});
	}
	return value;
}

/** Validate and convert legacy `length` minutes to seconds. */
export function legacyMinutesToSeconds(
	lengthMinutes: number,
	field = 'length_seconds'
): number {
	if (typeof lengthMinutes !== 'number' || !Number.isFinite(lengthMinutes) || !Number.isInteger(lengthMinutes)) {
		throw invalidDuration('Legacy duration must be a whole number of minutes', field, {
			value: lengthMinutes
		});
	}
	if (lengthMinutes < 0) {
		throw new ValidationError(ValidationCodes.NegativeLength, 'Duration cannot be negative', {
			field,
			details: { value: lengthMinutes }
		});
	}
	const seconds = lengthMinutes * 60;
	if (seconds > MAX_LENGTH_SECONDS) {
		throw new ValidationError(ValidationCodes.LengthTooLarge, 'Duration is too large', {
			field,
			details: { value: seconds, max: MAX_LENGTH_SECONDS }
		});
	}
	return seconds;
}

/**
 * Legacy SourceBans permanent sentinel: `length = 0` minutes and `ends = 0`.
 * An empty/null legacy value is treated as the sentinel by importers too.
 */
export function isPermanentLegacySentinel(
	lengthMinutes: number | null | undefined,
	endsUnix: number | null | undefined = 0
): boolean {
	const lengthZero = lengthMinutes == null || lengthMinutes === PERMANENT_SENTINEL;
	const endsZero = endsUnix == null || endsUnix === PERMANENT_SENTINEL;
	return lengthZero && endsZero;
}

/** Compute the end instant for a timed duration anchored at `start`. */
export function computeEndsAt(start: Date, lengthSeconds: number): Date {
	const seconds = validateLengthSeconds(lengthSeconds);
	if (!(start instanceof Date) || !Number.isFinite(start.getTime())) {
		throw invalidDuration('Start instant is invalid', 'created_at');
	}
	return new Date(start.getTime() + seconds * 1000);
}

/**
 * Derive whole seconds from a start instant to an end instant, rounding up
 * so any fractional second still produces a positive duration (schema
 * `length_seconds` is whole seconds > 0). Requires `endsAt > start`.
 */
export function computeLengthSeconds(start: Date, endsAt: Date): number {
	if (!(start instanceof Date) || !Number.isFinite(start.getTime())) {
		throw invalidDuration('Start instant is invalid', 'created_at');
	}
	if (!(endsAt instanceof Date) || !Number.isFinite(endsAt.getTime())) {
		throw invalidDuration('End instant is invalid', 'ends_at');
	}
	const diffMs = endsAt.getTime() - start.getTime();
	if (diffMs <= 0) {
		throw new ValidationError(ValidationCodes.EndDateInPast, 'End date/time must be in the future', {
			field: 'ends_at',
			details: { endsAt: endsAt.toISOString(), start: start.toISOString() }
		});
	}
	const seconds = Math.ceil(diffMs / 1000);
	if (seconds > MAX_LENGTH_SECONDS) {
		throw new ValidationError(ValidationCodes.LengthTooLarge, 'Duration is too large', {
			field: 'length_seconds',
			details: { value: seconds, max: MAX_LENGTH_SECONDS }
		});
	}
	return seconds;
}

/**
 * Resolve a duration input into stored fields:
 *  - `permanent` -> permanent sentinel fields (`null` end/length).
 *  - `preset`/`custom` -> `endsAt = now + lengthSeconds`.
 *  - `end_date` -> site-timezone `datetime-local` converted to UTC; must be
 *    in the future; `lengthSeconds` derived from `endsAt - (createdAt ?? now)`.
 *
 * On creation, omit `context.createdAt`. On edit, pass the record's original
 * `createdAt` so the derived length spans from creation to the new end date.
 *
 * @throws {ValidationError} `invalid_duration`, `negative_length`,
 *   `zero_length`, `length_too_large`, `invalid_timezone`, `invalid_datetime`,
 *   `nonexistent_local_time`, `end_date_in_past`.
 */
export function resolveDuration(input: DurationInput, context: DurationContext): ResolvedDuration {
	const nowMs = clockNowMs(context.clock);
	const now = new Date(nowMs);
	const field = context.field;

	if (input.mode === 'permanent') {
		return {
			mode: 'permanent',
			isPermanent: true,
			endsAt: null,
			lengthSeconds: null,
			resolvedAt: now
		};
	}

	if (input.mode === 'preset' || input.mode === 'custom') {
		const lengthSeconds = validateLengthSeconds(input.lengthSeconds, field ?? 'length_seconds');
		const endsAt = new Date(nowMs + lengthSeconds * 1000);
		return {
			mode: input.mode,
			isPermanent: false,
			endsAt,
			lengthSeconds,
			resolvedAt: now
		};
	}

	if (input.mode === 'end_date') {
		const createdAt = context.createdAt ? new Date(context.createdAt.getTime()) : now;
		if (!Number.isFinite(createdAt.getTime())) {
			throw invalidDuration('Creation instant is invalid', 'created_at');
		}
		const resolved = resolveEndDate(input.localDateTime, {
			clock: context.clock,
			timeZone: context.timeZone ?? DEFAULT_SITE_TIMEZONE,
			field: field ?? 'ends_at'
		});
		const lengthSeconds = computeLengthSeconds(createdAt, resolved.endsAt);
		return {
			mode: 'end_date',
			isPermanent: false,
			endsAt: resolved.endsAt,
			lengthSeconds,
			resolvedAt: now
		};
	}

	throw invalidDuration('Unsupported duration mode', 'duration', { mode: (input as { mode?: unknown }).mode });
}

/**
 * Recalculate duration fields when editing an existing record. Explicit end
 * dates derive their length from the record's original `createdAt`; preset
 * and custom lengths restart from now; permanent clears end/length.
 */
export function recalculateEditedDuration(
	existingCreatedAt: Date,
	input: DurationInput,
	context: DurationContext
): ResolvedDuration {
	return resolveDuration(input, { ...context, createdAt: existingCreatedAt });
}

export interface ExistingDuration {
	isPermanent: boolean;
	lengthSeconds: number | null;
}

/**
 * Re-apply an expired/unbanned record using its original duration: permanent
 * stays permanent; timed records get a fresh window of the same
 * `lengthSeconds` anchored to the current clock. Never reuses the expired
 * `endsAt` (which would immediately be expired again).
 *
 * @throws {ValidationError} `invalid_duration`/`negative_length`/... when the
 *   stored duration is not usable.
 */
export function reapplyDuration(previous: ExistingDuration, context: DurationContext): ResolvedDuration {
	if (previous.isPermanent) {
		return resolveDuration({ mode: 'permanent' }, context);
	}
	if (previous.lengthSeconds == null) {
		throw invalidDuration(
			'Cannot reapply a timed record without a stored length',
			'length_seconds',
			{ value: previous.lengthSeconds }
		);
	}
	return resolveDuration({ mode: 'custom', lengthSeconds: previous.lengthSeconds }, context);
}
