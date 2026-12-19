import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../helpers/clock';
import {
	MAX_LENGTH_SECONDS,
	PERMANENT_SENTINEL,
	ValidationCodes,
	ValidationError,
	computeEndsAt,
	computeLengthSeconds,
	isPermanentLegacySentinel,
	legacyMinutesToSeconds,
	reapplyDuration,
	recalculateEditedDuration,
	resolveDuration,
	validateLengthSeconds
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

const NINETY_DAYS = 7_776_000;
const CLOCK_ISO = '2026-12-19T00:00:00.000Z';

describe('duration validation and arithmetic', () => {
	it('validates whole positive seconds and rejects negative/zero/non-integer/oversized', () => {
		expect(validateLengthSeconds(1)).toBe(1);
		expect(validateLengthSeconds(NINETY_DAYS)).toBe(NINETY_DAYS);
		expect(validateLengthSeconds(MAX_LENGTH_SECONDS)).toBe(MAX_LENGTH_SECONDS);
		expectDomainError(() => validateLengthSeconds(-1), ValidationCodes.NegativeLength);
		expectDomainError(() => validateLengthSeconds(0), ValidationCodes.ZeroLength);
		expectDomainError(() => validateLengthSeconds(1.5), ValidationCodes.InvalidDuration);
		expectDomainError(() => validateLengthSeconds(Number.NaN), ValidationCodes.InvalidDuration);
		expectDomainError(() => validateLengthSeconds(Number.POSITIVE_INFINITY), ValidationCodes.InvalidDuration);
		expectDomainError(
			() => validateLengthSeconds(MAX_LENGTH_SECONDS + 1),
			ValidationCodes.LengthTooLarge
		);
	});

	it('computes endsAt and derived length with the expected boundary behaviour', () => {
		const start = new Date(CLOCK_ISO);
		expect(computeEndsAt(start, 60).toISOString()).toBe('2026-12-19T00:01:00.000Z');
		expect(computeLengthSeconds(start, new Date(start.getTime() + 60_500))).toBe(61);
		expect(computeLengthSeconds(start, new Date(start.getTime() + 60_000))).toBe(60);
		expectDomainError(
			() => computeLengthSeconds(start, new Date(start.getTime())),
			ValidationCodes.EndDateInPast
		);
		expectDomainError(
			() => computeLengthSeconds(start, new Date(start.getTime() - 1)),
			ValidationCodes.EndDateInPast
		);
	});

	it('converts legacy minutes and recognises the permanent sentinel', () => {
		expect(PERMANENT_SENTINEL).toBe(0);
		expect(legacyMinutesToSeconds(90)).toBe(5400);
		expect(legacyMinutesToSeconds(0)).toBe(0);
		expectDomainError(() => legacyMinutesToSeconds(-5), ValidationCodes.NegativeLength);
		expect(isPermanentLegacySentinel(0, 0)).toBe(true);
		expect(isPermanentLegacySentinel(null, 0)).toBe(true);
		expect(isPermanentLegacySentinel(0, null)).toBe(true);
		expect(isPermanentLegacySentinel(90, 0)).toBe(false);
		expect(isPermanentLegacySentinel(0, 1_800_000_000)).toBe(false);
		expect(isPermanentLegacySentinel(90, 1_800_000_000)).toBe(false);
	});
});

describe('resolveDuration: creation', () => {
	it('resolves permanent to the explicit null sentinel fields', () => {
		const clock = new FakeClock(CLOCK_ISO);
		const resolved = resolveDuration({ mode: 'permanent' }, { clock });
		expect(resolved).toEqual({
			mode: 'permanent',
			isPermanent: true,
			endsAt: null,
			lengthSeconds: null,
			resolvedAt: new Date(CLOCK_ISO)
		});
	});

	it('resolves a preset/custom length from the fixed clock', () => {
		const clock = new FakeClock(CLOCK_ISO);
		const preset = resolveDuration({ mode: 'preset', lengthSeconds: NINETY_DAYS }, { clock });
		expect(preset.isPermanent).toBe(false);
		expect(preset.mode).toBe('preset');
		expect(preset.lengthSeconds).toBe(NINETY_DAYS);
		expect(preset.endsAt?.toISOString()).toBe('2027-03-19T00:00:00.000Z');
		expect(preset.resolvedAt.toISOString()).toBe(CLOCK_ISO);
	});

	it('resolves an explicit site-timezone end date and derives length_seconds', () => {
		const clock = new FakeClock(CLOCK_ISO);
		const resolved = resolveDuration(
			{ mode: 'end_date', localDateTime: '2026-12-20T11:00' },
			{ clock, timeZone: 'Australia/Sydney' }
		);
		expect(resolved.mode).toBe('end_date');
		expect(resolved.isPermanent).toBe(false);
		expect(resolved.endsAt?.toISOString()).toBe('2026-12-20T00:00:00.000Z');
		expect(resolved.lengthSeconds).toBe(86_400);
		expect(resolved.resolvedAt.toISOString()).toBe(CLOCK_ISO);

		// 2026-12-20 09:30 AEDT == 2026-12-19T22:30Z -> 22.5 hours.
		const earlier = resolveDuration(
			{ mode: 'end_date', localDateTime: '2026-12-20T09:30' },
			{ clock }
		);
		expect(earlier.endsAt?.toISOString()).toBe('2026-12-19T22:30:00.000Z');
		expect(earlier.lengthSeconds).toBe(81_000);
	});

	it('rejects past end dates, DST gaps, invalid dates, and timed lengths in creation', () => {
		const clock = new FakeClock(CLOCK_ISO);
		expectDomainError(
			() => resolveDuration({ mode: 'end_date', localDateTime: '2026-12-18T11:00' }, { clock }),
			ValidationCodes.EndDateInPast
		);
		expectDomainError(
			() => resolveDuration({ mode: 'end_date', localDateTime: '2026-12-19T11:00' }, { clock }),
			ValidationCodes.EndDateInPast
		);
		expectDomainError(
			() => resolveDuration({ mode: 'end_date', localDateTime: '2026-10-04T02:30' }, { clock: new FakeClock('2026-10-01T00:00:00.000Z') }),
			ValidationCodes.NonexistentLocalTime
		);
		expectDomainError(
			() => resolveDuration({ mode: 'end_date', localDateTime: '2026-02-30T10:00' }, { clock }),
			ValidationCodes.InvalidDateTime
		);
		expectDomainError(
			() => resolveDuration({ mode: 'custom', lengthSeconds: -1 }, { clock }),
			ValidationCodes.NegativeLength
		);
		expectDomainError(
			() => resolveDuration({ mode: 'preset', lengthSeconds: 0 }, { clock }),
			ValidationCodes.ZeroLength
		);
	});
});

describe('edit and reapply recalculation', () => {
	it('recalculates an edited end date length from the original created_at', () => {
		const clock = new FakeClock(CLOCK_ISO);
		const existingCreatedAt = new Date('2026-12-10T00:00:00.000Z');
		const resolved = recalculateEditedDuration(
			existingCreatedAt,
			{ mode: 'end_date', localDateTime: '2026-12-20T11:00' },
			{ clock }
		);
		expect(resolved.endsAt?.toISOString()).toBe('2026-12-20T00:00:00.000Z');
		expect(resolved.lengthSeconds).toBe(864_000); // 10 days from original creation
		expect(resolved.resolvedAt.toISOString()).toBe(CLOCK_ISO);
	});

	it('recalculates an edited preset from now and can switch to permanent', () => {
		const clock = new FakeClock(CLOCK_ISO);
		const existingCreatedAt = new Date('2026-11-01T00:00:00.000Z');
		const preset = recalculateEditedDuration(
			existingCreatedAt,
			{ mode: 'preset', lengthSeconds: NINETY_DAYS },
			{ clock }
		);
		expect(preset.endsAt?.toISOString()).toBe('2027-03-19T00:00:00.000Z');
		expect(preset.lengthSeconds).toBe(NINETY_DAYS);

		const permanent = recalculateEditedDuration(
			existingCreatedAt,
			{ mode: 'permanent' },
			{ clock }
		);
		expect(permanent.isPermanent).toBe(true);
		expect(permanent.endsAt).toBeNull();
		expect(permanent.lengthSeconds).toBeNull();
	});

	it('rejects an edit to a past end date or an invalid negative preset', () => {
		const clock = new FakeClock(CLOCK_ISO);
		const existingCreatedAt = new Date('2026-12-10T00:00:00.000Z');
		expectDomainError(
			() =>
				recalculateEditedDuration(
					existingCreatedAt,
					{ mode: 'end_date', localDateTime: '2026-12-18T11:00' },
					{ clock }
				),
			ValidationCodes.EndDateInPast
		);
		expectDomainError(
			() =>
				recalculateEditedDuration(
					existingCreatedAt,
					{ mode: 'custom', lengthSeconds: -60 },
					{ clock }
				),
			ValidationCodes.NegativeLength
		);
	});

	it('reapplies permanent and timed records with a fresh window anchored to the clock', () => {
		const clock = new FakeClock('2027-01-01T00:00:00.000Z');
		const permanent = reapplyDuration({ isPermanent: true, lengthSeconds: null }, { clock });
		expect(permanent.isPermanent).toBe(true);
		expect(permanent.endsAt).toBeNull();

		const timed = reapplyDuration({ isPermanent: false, lengthSeconds: NINETY_DAYS }, { clock });
		expect(timed.isPermanent).toBe(false);
		expect(timed.lengthSeconds).toBe(NINETY_DAYS);
		expect(timed.endsAt?.toISOString()).toBe('2027-04-01T00:00:00.000Z'); // 90 days after Jan 1

		expectDomainError(
			() => reapplyDuration({ isPermanent: false, lengthSeconds: null }, { clock }),
			ValidationCodes.InvalidDuration
		);
	});
});
