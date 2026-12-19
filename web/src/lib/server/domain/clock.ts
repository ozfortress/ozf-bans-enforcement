/**
 * Injectable clock contract for domain logic. Never read the wall clock or
 * the server-local timezone inside domain modules: tests advance a fake clock
 * and pass site timezones explicitly.
 */
export interface Clock {
	now(): Date;
}

/** Production clock wiring. Tests should inject a deterministic Clock. */
export const systemClock: Clock = {
	now: () => new Date()
};

/** Read the current instant in epoch milliseconds and verify the clock is sane. */
export function clockNowMs(clock: Clock): number {
	const now = clock.now();
	if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
		throw new TypeError('Clock.now() must return a valid Date');
	}
	return now.getTime();
}
