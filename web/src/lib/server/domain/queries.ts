import { and, desc, eq, gt, isNull, or, type AnyColumn, type SQL } from 'drizzle-orm';
import { bans, comms } from '../db/schema';

/**
 * Reusable Drizzle WHERE/ORDER fragments for active lookups.
 *
 * Active predicate (shared by public API, admin lists, duplicate checks):
 *   `removed_at IS NULL AND (is_permanent = 1 OR ends_at > now)`
 *
 * Ban precedence (public check picks the first active row):
 *   `is_permanent DESC, created_at DESC, id DESC`
 *
 * Callers must pass a valid UTC `now` (usually `clock.now()`); values for
 * identity lookups must come from the validated/canonicalized domain helpers
 * in `identity.ts`, never from raw user input.
 */

/** Raw SQL predicate text, parameterised by a single UTC timestamp. */
export const ACTIVE_RECORD_SQL =
	'removed_at IS NULL AND (is_permanent = 1 OR ends_at > ?)';

/** Raw SQL ORDER BY text for deterministic ban precedence. */
export const BAN_PRECEDENCE_SQL = 'is_permanent DESC, created_at DESC, id DESC';

export interface ActiveColumns {
	removedAt: AnyColumn;
	isPermanent: AnyColumn;
	endsAt: AnyColumn;
}

function assertValidNow(now: Date): Date {
	if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
		throw new TypeError('active query helper requires a valid UTC Date for `now`');
	}
	return now;
}

/** Build the active predicate for any table exposing the three status columns. */
export function activeRecordCondition(columns: ActiveColumns, now: Date): SQL {
	const at = assertValidNow(now);
	return and(
		isNull(columns.removedAt),
		or(eq(columns.isPermanent, true), gt(columns.endsAt, at))
	)!;
}

export function activeBanCondition(now: Date): SQL {
	return activeRecordCondition(
		{
			removedAt: bans.removedAt,
			isPermanent: bans.isPermanent,
			endsAt: bans.endsAt
		},
		now
	);
}

export function activeCommsCondition(now: Date): SQL {
	return activeRecordCondition(
		{
			removedAt: comms.removedAt,
			isPermanent: comms.isPermanent,
			endsAt: comms.endsAt
		},
		now
	);
}

export interface PrecedenceColumns {
	isPermanent: AnyColumn;
	createdAt: AnyColumn;
	id: AnyColumn;
}

/** ORDER BY terms implementing `is_permanent DESC, created_at DESC, id DESC`. */
export function recordPrecedenceOrder(columns: PrecedenceColumns): SQL[] {
	return [desc(columns.isPermanent), desc(columns.createdAt), desc(columns.id)];
}

export function banPrecedenceOrder(): SQL[] {
	return recordPrecedenceOrder({
		isPermanent: bans.isPermanent,
		createdAt: bans.createdAt,
		id: bans.id
	});
}

export function commsPrecedenceOrder(): SQL[] {
	return recordPrecedenceOrder({
		isPermanent: comms.isPermanent,
		createdAt: comms.createdAt,
		id: comms.id
	});
}
