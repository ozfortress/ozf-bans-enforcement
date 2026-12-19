import type { Clock } from './clock';
import { clockNowMs } from './clock';
import { parseUtcTimestamp } from './time';

/**
 * Lifecycle status derivation for bans and comms.
 *
 * Status order of precedence:
 *  1. removed rows: `deleted` when `removalKind === 'deleted'`, else
 *     `unbanned` (soft removal always wins over expiry/permanence);
 *  2. `permanent` when `isPermanent`;
 *  3. `timed` while `endsAt > now`;
 *  4. `expired` when `endsAt <= now` (exact boundary `endsAt == now` is
 *     inactive, matching the SQL active predicate `ends_at > now`).
 */

export type BanStatus = 'permanent' | 'timed' | 'expired' | 'unbanned' | 'deleted';
export type RemovalKind = 'unbanned' | 'deleted';

export interface StatusRecord {
	isPermanent: boolean | number | null | undefined;
	endsAt?: Date | string | null;
	removedAt?: Date | string | null;
	removalKind?: string | null;
}

function timestampOrNull(value: Date | string | null | undefined, field: string): number | null {
	if (value == null) return null;
	return parseUtcTimestamp(value, field).getTime();
}

/**
 * Derive the lifecycle status of a ban or comms record at the clock's now.
 */
export function deriveBanStatus(record: StatusRecord, clock: Clock): BanStatus {
	const removedAt = timestampOrNull(record.removedAt, 'removed_at');
	if (removedAt !== null || record.removalKind != null) {
		return record.removalKind === 'deleted' ? 'deleted' : 'unbanned';
	}
	if (Boolean(record.isPermanent)) return 'permanent';

	const endsAt = timestampOrNull(record.endsAt, 'ends_at');
	if (endsAt === null) return 'expired';
	return endsAt > clockNowMs(clock) ? 'timed' : 'expired';
}

export const deriveCommsStatus = deriveBanStatus;
export const deriveRecordStatus = deriveBanStatus;

/** Active statuses: permanent or a timed ban whose end is still in the future. */
export function isActiveBanStatus(status: BanStatus): boolean {
	return status === 'permanent' || status === 'timed';
}

/** Pure in-memory equivalent of the SQL active predicate at the clock's now. */
export function isRecordActive(record: StatusRecord, clock: Clock): boolean {
	return isActiveBanStatus(deriveBanStatus(record, clock));
}

export interface PrecedenceFields {
	id: number;
	isPermanent: boolean | number | null | undefined;
	createdAt: Date | string;
}

/**
 * Deterministic ban precedence comparator:
 * `is_permanent DESC, created_at DESC, id DESC`.
 * Negative return means `a` sorts before `b`.
 */
export function compareRecordPrecedence(a: PrecedenceFields, b: PrecedenceFields): number {
	const permA = a.isPermanent ? 1 : 0;
	const permB = b.isPermanent ? 1 : 0;
	if (permA !== permB) return permB - permA;

	const createdA = parseUtcTimestamp(a.createdAt, 'created_at').getTime();
	const createdB = parseUtcTimestamp(b.createdAt, 'created_at').getTime();
	if (createdA !== createdB) return createdB - createdA;

	return Number(b.id) - Number(a.id);
}

export const compareBanPrecedence = compareRecordPrecedence;

/** Return a new array sorted by {@link compareRecordPrecedence}. */
export function sortByBanPrecedence<T extends PrecedenceFields>(rows: readonly T[]): T[] {
	return [...rows].sort(compareRecordPrecedence);
}
