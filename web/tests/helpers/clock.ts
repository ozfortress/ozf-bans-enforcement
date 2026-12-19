/**
 * Injectable clock contract for deterministic tests.
 * Never use real sleeps or wall-clock reads in domain/outbox/cache logic;
 * depend on Clock instead and advance a FakeClock in tests.
 */
export interface Clock {
	now(): Date;
}

export class FakeClock implements Clock {
	private currentMs: number;

	constructor(start: string | number | Date = '2026-12-19T00:00:00.000Z') {
		this.currentMs = FakeClock.toMs(start);
	}

	static toMs(value: string | number | Date): number {
		const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
		if (!Number.isFinite(ms)) {
			throw new TypeError('FakeClock received an invalid date/time');
		}
		return ms;
	}

	now(): Date {
		return new Date(this.currentMs);
	}

	nowMs(): number {
		return this.currentMs;
	}

	advance(ms: number): Date {
		if (!Number.isFinite(ms)) throw new TypeError('FakeClock.advance requires a finite number of milliseconds');
		this.currentMs += ms;
		return this.now();
	}

	advanceSeconds(seconds: number): Date {
		return this.advance(seconds * 1000);
	}

	advanceMinutes(minutes: number): Date {
		return this.advance(minutes * 60_000);
	}

	advanceHours(hours: number): Date {
		return this.advance(hours * 3_600_000);
	}

	advanceDays(days: number): Date {
		return this.advance(days * 86_400_000);
	}

	set(value: string | number | Date): Date {
		this.currentMs = FakeClock.toMs(value);
		return this.now();
	}

	toISOString(): string {
		return this.now().toISOString();
	}
}

/** Real clock for production wiring; tests should inject FakeClock instead. */
export const systemClock: Clock = {
	now: () => new Date()
};
