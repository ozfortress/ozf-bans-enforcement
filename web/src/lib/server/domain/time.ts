import type { Clock } from './clock';
import { clockNowMs } from './clock';
import { ValidationCodes, ValidationError } from './errors';

/**
 * Site-timezone wall-clock <-> UTC conversion.
 *
 * All timestamps stored by the suite are UTC. Admin forms submit HTML
 * `datetime-local` values (a wall-clock date/time with no offset) in the
 * configured site timezone (default `Australia/Sydney`). Conversion always
 * uses `Intl.DateTimeFormat` with an explicit IANA timezone — never the
 * server-local `Date` getters/setters or `Date.parse` of naive strings.
 *
 * DST policy:
 *  - Gap (spring-forward, nonexistent wall time): rejected with the stable
 *    `nonexistent_local_time` validation code.
 *  - Overlap (fall-back, wall time occurs twice): resolved deterministically
 *    to the earlier instant (the first occurrence, i.e. the larger UTC
 *    offset). The result reports `ambiguous: true` and both candidates.
 */

export const DEFAULT_SITE_TIMEZONE = 'Australia/Sydney';

export interface LocalDateTimeParts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	millisecond: number;
}

/** Zoned wall-clock parts for a UTC instant (millisecond preserved). */
export type ZonedDateTimeParts = LocalDateTimeParts;

export interface LocalToUtcResult {
	/** Resolved UTC instant. For overlaps this is the earlier occurrence. */
	utc: Date;
	/** Canonical IANA timezone used for the conversion. */
	timeZone: string;
	/** Normalized `datetime-local` wall-clock string. */
	local: string;
	/** True when the wall time occurs twice (DST fall-back overlap). */
	ambiguous: boolean;
	/** All valid UTC instants for the wall time, earliest first. */
	candidates: Date[];
}

const DATE_TIME_LOCAL_RE =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

const naiveTimestampRe = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/;

// Explicit-zone ISO timestamp: date + time + `Z` or `±HH:MM` / `±HHMM`.
// Calendar validity and offset ranges are validated separately below; this
// regex only fixes the shape (no `Date.parse` of unvalidated strings).
const zonedTimestampRe =
	/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})$/i;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
	let formatter = formatterCache.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hourCycle: 'h23'
		});
		formatterCache.set(timeZone, formatter);
	}
	return formatter;
}

function invalidTimeZone(timeZone: unknown): ValidationError {
	return new ValidationError(ValidationCodes.InvalidTimeZone, 'Invalid or unsupported timezone', {
		field: 'timezone',
		details: { timezone: typeof timeZone === 'string' ? timeZone.slice(0, 64) : typeof timeZone }
	});
}

/**
 * Validate and canonicalize an IANA timezone name. Offset strings such as
 * `+11:00` are rejected: the site timezone must be a named IANA zone.
 *
 * @throws {ValidationError} `invalid_timezone`.
 */
export function assertValidTimeZone(timeZone: string): string {
	if (typeof timeZone !== 'string' || timeZone.trim() === '') throw invalidTimeZone(timeZone);
	const trimmed = timeZone.trim();
	if (/^[+-]/.test(trimmed)) throw invalidTimeZone(timeZone);
	try {
		return new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone;
	} catch {
		throw invalidTimeZone(timeZone);
	}
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
	if (typeof timeZone !== 'string' || timeZone.trim() === '') return false;
	try {
		assertValidTimeZone(timeZone);
		return true;
	} catch {
		return false;
	}
}

function daysInMonth(year: number, month: number): number {
	const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	return days[month - 1];
}

function validateCalendarParts(parts: LocalDateTimeParts, field: string, original: string): void {
	const invalid = (reason: string): ValidationError =>
		new ValidationError(ValidationCodes.InvalidDateTime, `Invalid date/time: ${reason}`, {
			field,
			details: { input: original.slice(0, 64), reason }
		});

	if (parts.year < 1 || parts.year > 9999) throw invalid('year out of range');
	if (parts.month < 1 || parts.month > 12) throw invalid('month out of range');
	if (parts.day < 1 || parts.day > daysInMonth(parts.year, parts.month)) {
		throw invalid('day out of range');
	}
	if (parts.hour < 0 || parts.hour > 23) throw invalid('hour out of range');
	if (parts.minute < 0 || parts.minute > 59) throw invalid('minute out of range');
	if (parts.second < 0 || parts.second > 59) throw invalid('second out of range');
	if (parts.millisecond < 0 || parts.millisecond > 999) throw invalid('millisecond out of range');
}

/** Construct epoch ms from UTC calendar parts without the 0-99 year quirk. */
function utcMsFromParts(parts: LocalDateTimeParts): number {
	const date = new Date(0);
	date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
	date.setUTCHours(parts.hour, parts.minute, parts.second, parts.millisecond);
	return date.getTime();
}

function pad(value: number, length = 2): string {
	return String(value).padStart(length, '0');
}

interface LocalFormatOptions {
	seconds?: boolean;
	milliseconds?: boolean;
}

function formatLocalParts(parts: LocalDateTimeParts, options: LocalFormatOptions = {}): string {
	const base = `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
	if (options.milliseconds) {
		return `${base}:${pad(parts.second)}.${pad(parts.millisecond, 3)}`;
	}
	if (options.seconds) return `${base}:${pad(parts.second)}`;
	return base;
}

export interface ParsedDateTimeLocal {
	parts: LocalDateTimeParts;
	/** Normalized `YYYY-MM-DDTHH:mm[:ss[.SSS]]` string. */
	normalized: string;
}

/**
 * Parse an HTML `datetime-local` wall-clock string. No offset/`Z` suffix is
 * allowed; whitespace is trimmed; seconds and up to 3 fractional digits are
 * optional. Calendar validity (e.g. Feb 30) is enforced.
 *
 * @throws {ValidationError} `invalid_datetime`.
 */
export function parseDateTimeLocal(input: string): ParsedDateTimeLocal {
	const invalid = (reason: string): ValidationError =>
		new ValidationError(ValidationCodes.InvalidDateTime, `Invalid datetime-local value: ${reason}`, {
			field: 'datetime',
			details: { input: typeof input === 'string' ? input.slice(0, 64) : typeof input, reason }
		});

	if (typeof input !== 'string') throw invalid('must be a string');
	const trimmed = input.trim();
	if (trimmed === '') throw invalid('value is required');
	const match = DATE_TIME_LOCAL_RE.exec(trimmed);
	if (!match) throw invalid('expected YYYY-MM-DDTHH:mm[:ss[.SSS]]');

	const parts: LocalDateTimeParts = {
		year: Number(match[1]),
		month: Number(match[2]),
		day: Number(match[3]),
		hour: Number(match[4]),
		minute: Number(match[5]),
		second: match[6] ? Number(match[6]) : 0,
		millisecond: match[7] ? Number(match[7].padEnd(3, '0')) : 0
	};
	validateCalendarParts(parts, 'datetime', trimmed);
	return { parts, normalized: formatLocalParts(parts, { milliseconds: parts.millisecond !== 0, seconds: match[6] !== undefined || parts.millisecond !== 0 }) };
}

/** Wall-clock parts for a UTC instant in the given IANA timezone. */
export function zonedParts(instant: Date | number, timeZone: string): ZonedDateTimeParts {
	const tz = assertValidTimeZone(timeZone);
	const ms = typeof instant === 'number' ? instant : instant.getTime();
	if (!Number.isFinite(ms)) {
		throw new ValidationError(ValidationCodes.InvalidDateTime, 'Invalid instant', {
			field: 'datetime'
		});
	}
	const secondMs = Math.floor(ms / 1000) * 1000;
	const parts = getFormatter(tz).formatToParts(new Date(secondMs));
	const read = (type: Intl.DateTimeFormatPartTypes): number => {
		const found = parts.find((part) => part.type === type);
		return found ? Number(found.value) : 0;
	};
	return {
		year: read('year'),
		month: read('month'),
		day: read('day'),
		hour: read('hour'),
		minute: read('minute'),
		second: read('second'),
		millisecond: ((ms % 1000) + 1000) % 1000
	};
}

/**
 * UTC offset of a timezone at an instant, in milliseconds east of UTC
 * (e.g. `Australia/Sydney` in December returns +39600000 = +11:00).
 */
export function getTimeZoneOffsetMs(instant: Date | number, timeZone: string): number {
	const tz = assertValidTimeZone(timeZone);
	const ms = typeof instant === 'number' ? instant : instant.getTime();
	if (!Number.isFinite(ms)) {
		throw new ValidationError(ValidationCodes.InvalidDateTime, 'Invalid instant', {
			field: 'datetime'
		});
	}
	const secondMs = Math.floor(ms / 1000) * 1000;
	const parts = zonedParts(new Date(secondMs), tz);
	return utcMsFromParts(parts) - secondMs;
}

export function getTimeZoneOffsetMinutes(instant: Date | number, timeZone: string): number {
	return getTimeZoneOffsetMs(instant, timeZone) / 60_000;
}

/** Format the UTC offset at an instant, e.g. `UTC+11:00`, `UTC-05:00`. */
export function formatTimeZoneOffset(instant: Date | number, timeZone: string): string {
	const offsetMinutes = getTimeZoneOffsetMinutes(instant, timeZone);
	const sign = offsetMinutes < 0 ? '-' : '+';
	const absolute = Math.abs(offsetMinutes);
	const hours = Math.floor(absolute / 60);
	const minutes = absolute % 60;
	return `UTC${sign}${pad(hours)}:${pad(minutes)}`;
}

/**
 * Convert wall-clock parts in an IANA timezone to UTC.
 *
 * @throws {ValidationError} `invalid_timezone`, `invalid_datetime`, or
 *   `nonexistent_local_time` (DST gap).
 */
export function localPartsToUtc(parts: LocalDateTimeParts, timeZone: string): LocalToUtcResult {
	const tz = assertValidTimeZone(timeZone);
	validateCalendarParts(parts, 'datetime', formatLocalParts(parts));
	const naiveMs = utcMsFromParts(parts);

	// Probe offsets around the wall time to collect every relevant offset
	// (usually one, two around a DST transition).
	const offsets = new Set<number>();
	for (const delta of [-172_800_000, -86_400_000, 0, 86_400_000, 172_800_000]) {
		offsets.add(getTimeZoneOffsetMs(naiveMs + delta, tz));
	}

	const validCandidates: number[] = [];
	for (const offset of offsets) {
		const candidateMs = naiveMs - offset;
		const roundTrip = zonedParts(new Date(candidateMs), tz);
		if (
			roundTrip.year === parts.year &&
			roundTrip.month === parts.month &&
			roundTrip.day === parts.day &&
			roundTrip.hour === parts.hour &&
			roundTrip.minute === parts.minute &&
			roundTrip.second === parts.second &&
			roundTrip.millisecond === parts.millisecond &&
			!validCandidates.includes(candidateMs)
		) {
			validCandidates.push(candidateMs);
		}
	}
	validCandidates.sort((a, b) => a - b);

	if (validCandidates.length === 0) {
		throw new ValidationError(
			ValidationCodes.NonexistentLocalTime,
			'Local time does not exist in the site timezone (daylight-saving gap)',
			{
				field: 'datetime',
				details: { local: formatLocalParts(parts), timezone: tz }
			}
		);
	}

	const ambiguous = validCandidates.length > 1;
	// Deterministic overlap policy: choose the earlier instant.
	const chosenMs = validCandidates[0];
	return {
		utc: new Date(chosenMs),
		timeZone: tz,
		local: formatLocalParts(parts, {
			milliseconds: parts.millisecond !== 0,
			seconds: parts.second !== 0 || parts.millisecond !== 0
		}),
		ambiguous,
		candidates: validCandidates.map((ms) => new Date(ms))
	};
}

/**
 * Convert an HTML `datetime-local` string in the site timezone to UTC.
 * Defaults to `Australia/Sydney` when no timezone is supplied.
 *
 * @throws {ValidationError} `invalid_timezone`, `invalid_datetime`, or
 *   `nonexistent_local_time`.
 */
export function datetimeLocalToUtc(
	input: string,
	timeZone: string = DEFAULT_SITE_TIMEZONE
): LocalToUtcResult {
	const tz = assertValidTimeZone(timeZone);
	const parsed = parseDateTimeLocal(input);
	const result = localPartsToUtc(parsed.parts, tz);
	return { ...result, local: parsed.normalized };
}

export interface DateFormatOptions {
	includeSeconds?: boolean;
	includeMilliseconds?: boolean;
}

/**
 * Format a UTC instant as a `datetime-local` wall-clock string in the site
 * timezone. Minutes are the default precision for HTML inputs; set
 * `includeSeconds`/`includeMilliseconds` for lossless round-trips.
 */
export function utcToDatetimeLocal(
	instant: Date | string | number,
	timeZone: string = DEFAULT_SITE_TIMEZONE,
	options: DateFormatOptions = {}
): string {
	let date: Date;
	if (instant instanceof Date) {
		date = instant;
	} else if (typeof instant === 'number') {
		if (!Number.isFinite(instant)) {
			throw new ValidationError(ValidationCodes.InvalidDateTime, 'Invalid instant', {
				field: 'datetime'
			});
		}
		date = new Date(instant);
	} else {
		// Never use `new Date(string)`: naive DB/UTC strings would be interpreted
		// in the server-local timezone. `parseUtcTimestamp` treats naive strings
		// as UTC and validates explicit-zone strings deterministically.
		date = parseUtcTimestamp(instant, 'datetime');
	}
	const parts = zonedParts(date, timeZone);
	return formatLocalParts(parts, {
		seconds: options.includeSeconds || options.includeMilliseconds,
		milliseconds: options.includeMilliseconds
	});
}

/** Extract validated calendar parts from a timestamp regex match. */
function timestampParts(match: RegExpExecArray, field: string, original: string): LocalDateTimeParts {
	const millisRaw = match[7] ?? '';
	const parts: LocalDateTimeParts = {
		year: Number(match[1]),
		month: Number(match[2]),
		day: Number(match[3]),
		hour: Number(match[4]),
		minute: Number(match[5]),
		second: match[6] ? Number(match[6]) : 0,
		// Truncate beyond millisecond precision (schema is datetime(3)).
		millisecond: millisRaw ? Number(millisRaw.slice(0, 3).padEnd(3, '0')) : 0
	};
	validateCalendarParts(parts, field, original);
	return parts;
}

/**
 * Parse a UTC timestamp value coming from the app or database.
 * Naive `YYYY-MM-DD HH:mm[:ss[.SSS]]` / `YYYY-MM-DDTHH:mm...` strings are
 * interpreted as UTC (matching the schema convention); strings with an
 * explicit `Z` or numeric offset are validated component-by-component
 * (calendar, leap year, hour/minute/second, offset range) and converted with
 * UTC arithmetic. Naive strings are never interpreted in the server-local
 * timezone and impossible dates are rejected rather than rolled over.
 *
 * @throws {ValidationError} `invalid_datetime`.
 */
export function parseUtcTimestamp(value: Date | string, field = 'timestamp'): Date {
	const invalid = (reason: string): ValidationError =>
		new ValidationError(ValidationCodes.InvalidDateTime, `Invalid timestamp: ${reason}`, {
			field,
			details: { input: typeof value === 'string' ? value.slice(0, 64) : typeof value, reason }
		});

	if (value instanceof Date) {
		if (!Number.isFinite(value.getTime())) throw invalid('invalid Date instance');
		return new Date(value.getTime());
	}
	if (typeof value !== 'string') throw invalid('must be a Date or string');
	const trimmed = value.trim();
	if (trimmed === '') throw invalid('value is required');

	const naive = naiveTimestampRe.exec(trimmed);
	if (naive) {
		return new Date(utcMsFromParts(timestampParts(naive, field, trimmed)));
	}

	const zoned = zonedTimestampRe.exec(trimmed);
	if (zoned) {
		const parts = timestampParts(zoned, field, trimmed);
		const zone = zoned[8];
		let offsetMs = 0;
		if (zone.toUpperCase() !== 'Z') {
			const sign = zone[0] === '-' ? -1 : 1;
			const digits = zone.slice(1).replace(':', '');
			const offsetHours = Number(digits.slice(0, 2));
			const offsetMinutes = Number(digits.slice(2, 4));
			if (offsetHours > 23 || offsetMinutes > 59) throw invalid('UTC offset out of range');
			offsetMs = sign * (offsetHours * 60 + offsetMinutes) * 60_000;
		}
		return new Date(utcMsFromParts(parts) - offsetMs);
	}

	if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) throw invalid('missing UTC offset');
	throw invalid('unparseable timestamp');
}

export interface ResolveEndDateOptions {
	clock: Clock;
	timeZone?: string;
	field?: string;
}

export interface ResolvedEndDate {
	endsAt: Date;
	timeZone: string;
	local: string;
	/** True when the wall time was ambiguous (DST fall-back overlap). */
	ambiguous: boolean;
}

/**
 * Resolve an admin-entered `datetime-local` end date in the site timezone
 * (default `Australia/Sydney`) to UTC and reject any instant that is not
 * strictly in the future (`ends_at <= now` is rejected, matching the
 * `ends_at > now` active rule).
 *
 * @throws {ValidationError} `invalid_timezone`, `invalid_datetime`,
 *   `nonexistent_local_time`, or `end_date_in_past`.
 */
export function resolveEndDate(
	localDateTime: string,
	options: ResolveEndDateOptions
): ResolvedEndDate {
	const timeZone = options.timeZone
		? assertValidTimeZone(options.timeZone)
		: DEFAULT_SITE_TIMEZONE;
	const converted = datetimeLocalToUtc(localDateTime, timeZone);
	const nowMs = clockNowMs(options.clock);
	if (converted.utc.getTime() <= nowMs) {
		throw new ValidationError(
			ValidationCodes.EndDateInPast,
			'End date/time must be in the future',
			{
				field: options.field ?? 'ends_at',
				details: {
					endsAt: converted.utc.toISOString(),
					now: new Date(nowMs).toISOString(),
					timezone: converted.timeZone
				}
			}
		);
	}
	return {
		endsAt: converted.utc,
		timeZone: converted.timeZone,
		local: converted.local,
		ambiguous: converted.ambiguous
	};
}
