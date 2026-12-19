import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../helpers/clock';
import {
	DEFAULT_SITE_TIMEZONE,
	ValidationCodes,
	ValidationError,
	assertValidTimeZone,
	datetimeLocalToUtc,
	formatTimeZoneOffset,
	getTimeZoneOffsetMinutes,
	isValidTimeZone,
	localPartsToUtc,
	parseDateTimeLocal,
	parseUtcTimestamp,
	resolveEndDate,
	utcToDatetimeLocal,
	zonedParts
} from '../../../src/lib/server/domain';

function expectDomainError(fn: () => unknown, code: string): ValidationError {
	let caught: unknown;
	try {
		fn();
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(ValidationError);
	expect((caught as ValidationError).code).toBe(code);
	return caught as ValidationError;
}

describe('site timezone helpers', () => {
	it('defaults to Australia/Sydney and validates IANA zones', () => {
		expect(DEFAULT_SITE_TIMEZONE).toBe('Australia/Sydney');
		expect(assertValidTimeZone('Australia/Sydney')).toBe('Australia/Sydney');
		expect(isValidTimeZone('America/New_York')).toBe(true);
		expect(isValidTimeZone('UTC')).toBe(true);
		expect(isValidTimeZone('Mars/Olympus')).toBe(false);
		expect(isValidTimeZone('+11:00')).toBe(false);
		expect(isValidTimeZone('')).toBe(false);
		expectDomainError(() => assertValidTimeZone('Mars/Olympus'), ValidationCodes.InvalidTimeZone);
		expectDomainError(() => assertValidTimeZone(''), ValidationCodes.InvalidTimeZone);
	});

	it('reports offsets and labels for summer/winter and half-hour zones', () => {
		expect(getTimeZoneOffsetMinutes(Date.parse('2026-12-19T00:00:00Z'), 'Australia/Sydney')).toBe(660);
		expect(getTimeZoneOffsetMinutes(Date.parse('2026-07-19T00:00:00Z'), 'Australia/Sydney')).toBe(600);
		expect(formatTimeZoneOffset(Date.parse('2026-12-19T00:00:00Z'), 'Australia/Sydney')).toBe(
			'UTC+11:00'
		);
		expect(formatTimeZoneOffset(Date.parse('2026-01-15T00:00:00Z'), 'America/New_York')).toBe(
			'UTC-05:00'
		);
		expect(formatTimeZoneOffset(Date.parse('2026-12-19T00:00:00Z'), 'Asia/Kolkata')).toBe(
			'UTC+05:30'
		);
	});
});

describe('datetime-local parsing and conversion', () => {
	it('parses valid datetime-local shapes and rejects malformed ones', () => {
		expect(parseDateTimeLocal('2026-12-20T11:00')).toEqual({
			parts: {
				year: 2026,
				month: 12,
				day: 20,
				hour: 11,
				minute: 0,
				second: 0,
				millisecond: 0
			},
			normalized: '2026-12-20T11:00'
		});
		expect(parseDateTimeLocal(' 2026-12-20T11:00:05.250 ').normalized).toBe(
			'2026-12-20T11:00:05.250'
		);
		expect(parseDateTimeLocal('2024-02-29T00:00').parts.day).toBe(29);
		const invalid = [
			'',
			'not-a-date',
			'2026-12-20 11:00',
			'2026-12-20T11:00Z',
			'2026-12-20T11:00+11:00',
			'2026-02-30T10:00',
			'2025-02-29T10:00',
			'2026-13-01T10:00',
			'2026-12-20T25:00',
			'2026-12-20T10:60',
			'2026-12-20T10:00:60',
			'2026-12-20T10:00.1234'
		];
		for (const value of invalid) {
			expectDomainError(() => parseDateTimeLocal(value), ValidationCodes.InvalidDateTime);
		}
	});

	it('converts site-timezone wall time to the expected UTC instant', () => {
		// 2026-12-20 11:00 AEDT (UTC+11) == 2026-12-20T00:00:00Z
		const result = datetimeLocalToUtc('2026-12-20T11:00', 'Australia/Sydney');
		expect(result.utc.toISOString()).toBe('2026-12-20T00:00:00.000Z');
		expect(result.timeZone).toBe('Australia/Sydney');
		expect(result.ambiguous).toBe(false);
		expect(result.local).toBe('2026-12-20T11:00');

		// Half-hour offset zone: 2026-12-19 10:00 IST (UTC+05:30) == 04:30Z
		expect(datetimeLocalToUtc('2026-12-19T10:00', 'Asia/Kolkata').utc.toISOString()).toBe(
			'2026-12-19T04:30:00.000Z'
		);
		// Default timezone is Australia/Sydney.
		expect(datetimeLocalToUtc('2026-07-19T10:00').utc.toISOString()).toBe(
			'2026-07-19T00:00:00.000Z'
		);
	});

	it('round-trips UTC <-> site-timezone datetime-local', () => {
		const instants = [
			'2026-12-19T04:30:00.000Z',
			'2026-07-19T04:30:00.000Z',
			'2026-04-04T15:30:00.000Z',
			'2026-10-03T15:30:00.000Z'
		];
		for (const iso of instants) {
			const local = utcToDatetimeLocal(new Date(iso), 'Australia/Sydney');
			expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
			const back = datetimeLocalToUtc(local, 'Australia/Sydney');
			// Minute precision round-trip.
			expect(back.utc.toISOString()).toBe(
				new Date(Math.floor(Date.parse(iso) / 60000) * 60000).toISOString()
			);
			const localSeconds = utcToDatetimeLocal(new Date(iso), 'Australia/Sydney', {
				includeSeconds: true
			});
			expect(datetimeLocalToUtc(localSeconds, 'Australia/Sydney').utc.toISOString()).toBe(iso);
		}

		// Millisecond precision round-trip.
		const precise = utcToDatetimeLocal(
			new Date('2026-12-19T04:30:45.250Z'),
			'Australia/Sydney',
			{ includeMilliseconds: true }
		);
		expect(precise).toBe('2026-12-19T15:30:45.250');
		expect(datetimeLocalToUtc(precise, 'Australia/Sydney').utc.toISOString()).toBe(
			'2026-12-19T04:30:45.250Z'
		);

		// zonedParts agrees with the formatted local wall clock.
		expect(zonedParts(Date.parse('2026-12-19T00:00:00.000Z'), 'Australia/Sydney')).toEqual({
			year: 2026,
			month: 12,
			day: 19,
			hour: 11,
			minute: 0,
			second: 0,
			millisecond: 0
		});
	});

	it('rejects a nonexistent wall time in the DST spring-forward gap', () => {
		// Sydney 2026-10-04 02:00 AEST jumps to 03:00 AEDT; 02:30 does not exist.
		const error = expectDomainError(
			() => datetimeLocalToUtc('2026-10-04T02:30', 'Australia/Sydney'),
			ValidationCodes.NonexistentLocalTime
		);
		expect(error.details).toMatchObject({ timezone: 'Australia/Sydney' });
		expectDomainError(
			() => localPartsToUtc(parseDateTimeLocal('2026-10-04T02:30').parts, 'Australia/Sydney'),
			ValidationCodes.NonexistentLocalTime
		);
		// 01:59 and 03:00 exist on either side of the gap.
		expect(datetimeLocalToUtc('2026-10-04T01:59', 'Australia/Sydney').utc.toISOString()).toBe(
			'2026-10-03T15:59:00.000Z'
		);
		expect(datetimeLocalToUtc('2026-10-04T03:00', 'Australia/Sydney').utc.toISOString()).toBe(
			'2026-10-03T16:00:00.000Z'
		);
	});

	it('resolves a DST fall-back overlap deterministically to the earlier instant', () => {
		// Sydney 2026-04-05 03:00 AEDT falls back to 02:00 AEST; 02:30 occurs twice.
		const result = datetimeLocalToUtc('2026-04-05T02:30', 'Australia/Sydney');
		expect(result.ambiguous).toBe(true);
		expect(result.candidates.map((d) => d.toISOString())).toEqual([
			'2026-04-04T15:30:00.000Z',
			'2026-04-04T16:30:00.000Z'
		]);
		expect(result.utc.toISOString()).toBe('2026-04-04T15:30:00.000Z');
	});

	it('uses the injected clock for past-date rejection and rejects ends_at == now', () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const resolved = resolveEndDate('2026-12-20T11:00', { clock });
		expect(resolved.endsAt.toISOString()).toBe('2026-12-20T00:00:00.000Z');
		expect(resolved.timeZone).toBe('Australia/Sydney');
		expect(resolved.ambiguous).toBe(false);

		// Local 2026-12-18 11:00 AEDT == 2026-12-18T00:00Z (past).
		expectDomainError(
			() => resolveEndDate('2026-12-18T11:00', { clock }),
			ValidationCodes.EndDateInPast
		);
		// Local 2026-12-19 11:00 AEDT == exactly now -> rejected (must be future).
		expectDomainError(
			() => resolveEndDate('2026-12-19T11:00', { clock }),
			ValidationCodes.EndDateInPast
		);
		expect(resolveEndDate('2026-12-19T11:00:01', { clock }).endsAt.toISOString()).toBe(
			'2026-12-19T00:00:01.000Z'
		);

		// Non-Sydney timezone is used when supplied.
		expect(
			resolveEndDate('2026-12-19T12:00', { clock, timeZone: 'America/New_York' }).endsAt.toISOString()
		).toBe('2026-12-19T17:00:00.000Z');
		expectDomainError(
			() => resolveEndDate('2026-12-20T11:00', { clock, timeZone: 'Not/AZone' }),
			ValidationCodes.InvalidTimeZone
		);
	});
});

describe('parseUtcTimestamp', () => {
	it('treats naive database timestamps as UTC and accepts explicit ISO zones', () => {
		expect(parseUtcTimestamp('2026-12-19 00:00:00.123').toISOString()).toBe(
			'2026-12-19T00:00:00.123Z'
		);
		expect(parseUtcTimestamp('2026-12-19T00:00:00').toISOString()).toBe('2026-12-19T00:00:00.000Z');
		expect(parseUtcTimestamp('2026-12-19T11:00:00+11:00').toISOString()).toBe(
			'2026-12-19T00:00:00.000Z'
		);
		expect(parseUtcTimestamp(new Date('2026-12-19T00:00:00.000Z')).toISOString()).toBe(
			'2026-12-19T00:00:00.000Z'
		);
	});

	it('rejects naive strings with no UTC zone only when they are not database-shaped', () => {
		// `YYYY-MM-DD 10:00` is accepted as a UTC DB-style timestamp, but a
		// random local string with no offset is rejected.
		expect(parseUtcTimestamp('2026-12-19 10:00').toISOString()).toBe('2026-12-19T10:00:00.000Z');
		expectDomainError(() => parseUtcTimestamp('12/19/2026 10:00'), ValidationCodes.InvalidDateTime);
		expectDomainError(() => parseUtcTimestamp(''), ValidationCodes.InvalidDateTime);
		expectDomainError(() => parseUtcTimestamp('2026-02-30 10:00:00'), ValidationCodes.InvalidDateTime);
		expectDomainError(
			() => parseUtcTimestamp(new Date(Number.NaN)),
			ValidationCodes.InvalidDateTime
		);
	});

	it('strictly validates calendar dates, leap years, times, and offsets in explicit-zone timestamps', () => {
		const invalid = [
			'2026-02-30T00:00:00Z', // rolled over to Mar 2 by Date.parse
			'2025-02-29T00:00:00Z', // non-leap year
			'2026-04-31T12:00:00+10:00',
			'2026-13-01T00:00:00Z',
			'2026-00-10T00:00:00Z',
			'2026-12-00T00:00:00Z',
			'2026-12-19T24:00:00Z',
			'2026-12-19T25:00:00Z',
			'2026-12-19T10:60:00Z',
			'2026-12-19T10:00:60Z',
			'2026-12-19T00:00:00+24:00',
			'2026-12-19T00:00:00+11:60',
			'2026-12-19T00:00:00ZZ',
			'2026-12-19T00:00:00+11000',
			'2026-12-19T00:00:00.1234567890Z'
		];
		for (const value of invalid) {
			expectDomainError(() => parseUtcTimestamp(value), ValidationCodes.InvalidDateTime);
		}

		// Valid leap day, offsets (with and without colon), fractional truncation.
		expect(parseUtcTimestamp('2024-02-29T23:59:59.999Z').toISOString()).toBe(
			'2024-02-29T23:59:59.999Z'
		);
		expect(parseUtcTimestamp('2026-04-30T12:00:00+10:00').toISOString()).toBe(
			'2026-04-30T02:00:00.000Z'
		);
		expect(parseUtcTimestamp('2026-12-19T11:00:00+1100').toISOString()).toBe(
			'2026-12-19T00:00:00.000Z'
		);
		expect(parseUtcTimestamp('2026-12-19T00:00:00.123456Z').toISOString()).toBe(
			'2026-12-19T00:00:00.123Z'
		);
	});
});

describe('server-timezone independence', () => {
	it('parses naive/UTC strings deterministically regardless of process TZ', () => {
		const originalTz = process.env.TZ;
		try {
			for (const tz of ['UTC', 'America/Los_Angeles', 'Australia/Sydney']) {
				process.env.TZ = tz;
				expect(utcToDatetimeLocal('2026-12-19 00:00:00', 'Australia/Sydney'), tz).toBe(
					'2026-12-19T11:00'
				);
				expect(utcToDatetimeLocal('2026-12-19T00:00:00Z', 'Australia/Sydney'), tz).toBe(
					'2026-12-19T11:00'
				);
				expect(utcToDatetimeLocal('2026-12-19 00:00:00+00:00', 'Australia/Sydney'), tz).toBe(
					'2026-12-19T11:00'
				);
				expect(
					utcToDatetimeLocal(Date.parse('2026-12-19T00:00:00Z'), 'Australia/Sydney'),
					tz
				).toBe('2026-12-19T11:00');
				expect(parseUtcTimestamp('2026-12-19 00:00:00').toISOString(), tz).toBe(
					'2026-12-19T00:00:00.000Z'
				);
				expect(parseUtcTimestamp('2026-12-19T00:00:00Z').toISOString(), tz).toBe(
					'2026-12-19T00:00:00.000Z'
				);
			}
		} finally {
			if (originalTz === undefined) delete process.env.TZ;
			else process.env.TZ = originalTz;
		}
	});
});
