import { describe, expect, it } from 'vitest';
import { FakeClock, systemClock } from '../../helpers/clock';

describe('FakeClock', () => {
	it('starts at a deterministic instant and returns cloned Dates', () => {
		const clock = new FakeClock();
		expect(clock.toISOString()).toBe('2026-12-19T00:00:00.000Z');
		const first = clock.now();
		first.setUTCFullYear(1999);
		expect(clock.toISOString()).toBe('2026-12-19T00:00:00.000Z');
	});

	it('advances deterministically with no real time elapsed', () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		clock.advanceSeconds(30);
		clock.advanceMinutes(2);
		clock.advanceHours(1);
		clock.advanceDays(1);
		expect(clock.toISOString()).toBe('2026-12-20T01:02:30.000Z');
		expect(clock.nowMs()).toBe(Date.parse('2026-12-20T01:02:30.000Z'));
	});

	it('rejects invalid dates and non-finite advances', () => {
		expect(() => new FakeClock('not-a-date')).toThrow(TypeError);
		expect(() => new FakeClock(Number.NaN)).toThrow(TypeError);
		const clock = new FakeClock();
		expect(() => clock.advance(Number.POSITIVE_INFINITY)).toThrow(TypeError);
	});

	it('supports explicit set and system clock fallback', () => {
		const clock = new FakeClock();
		clock.set('2027-03-01T00:00:00.000Z');
		expect(clock.toISOString()).toBe('2027-03-01T00:00:00.000Z');
		expect(systemClock.now()).toBeInstanceOf(Date);
	});
});
