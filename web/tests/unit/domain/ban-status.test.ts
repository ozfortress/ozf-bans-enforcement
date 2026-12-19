import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../helpers/clock';
import {
	ValidationCodes,
	ValidationError,
	compareBanPrecedence,
	deriveBanStatus,
	deriveCommsStatus,
	deriveRecordStatus,
	isActiveBanStatus,
	isRecordActive,
	sortByBanPrecedence
} from '../../../src/lib/server/domain';

const NOW = '2026-12-19T00:00:00.000Z';

describe('ban/comms status derivation', () => {
	const clock = new FakeClock(NOW);

	it('classifies active permanent and timed records', () => {
		expect(deriveBanStatus({ isPermanent: true, endsAt: null }, clock)).toBe('permanent');
		expect(
			deriveBanStatus({ isPermanent: 1, endsAt: null, removedAt: null, removalKind: null }, clock)
		).toBe('permanent');
		expect(
			deriveBanStatus(
				{ isPermanent: false, endsAt: '2026-12-19T00:00:00.001Z' },
				clock
			)
		).toBe('timed');
		expect(
			deriveBanStatus({ isPermanent: false, endsAt: '2026-12-19 00:00:00.001' }, clock)
		).toBe('timed');
		expect(isRecordActive({ isPermanent: true, endsAt: null }, clock)).toBe(true);
		expect(
			isRecordActive({ isPermanent: false, endsAt: '2026-12-19T00:00:00.001Z' }, clock)
		).toBe(true);
	});

	it('treats the exact expiry boundary ends_at == now as expired/inactive', () => {
		const atBoundary = deriveBanStatus(
			{ isPermanent: false, endsAt: new Date(NOW) },
			clock
		);
		expect(atBoundary).toBe('expired');
		expect(isRecordActive({ isPermanent: false, endsAt: '2026-12-19 00:00:00.000' }, clock)).toBe(
			false
		);
		// 1 ms before now is also expired; missing end is expired.
		expect(
			deriveBanStatus({ isPermanent: false, endsAt: '2026-12-18T23:59:59.999Z' }, clock)
		).toBe('expired');
		expect(deriveBanStatus({ isPermanent: false, endsAt: null }, clock)).toBe('expired');
	});

	it('removal wins over permanence and expiry; deleted vs unbanned are distinct', () => {
		expect(
			deriveBanStatus(
				{ isPermanent: true, endsAt: null, removedAt: '2026-12-18T00:00:00Z', removalKind: 'unbanned' },
				clock
			)
		).toBe('unbanned');
		expect(
			deriveBanStatus(
				{ isPermanent: true, endsAt: null, removedAt: '2026-12-18T00:00:00Z', removalKind: 'deleted' },
				clock
			)
		).toBe('deleted');
		expect(
			deriveBanStatus(
				{ isPermanent: false, endsAt: '2026-12-18T00:00:00Z', removedAt: '2026-12-18T00:00:00Z', removalKind: 'unbanned' },
				clock
			)
		).toBe('unbanned');
		expect(isRecordActive({ isPermanent: true, removedAt: NOW, removalKind: 'unbanned' }, clock)).toBe(
			false
		);
		// removeAt without kind defaults to unbanned (inactive).
		expect(deriveBanStatus({ isPermanent: true, removedAt: NOW }, clock)).toBe('unbanned');
	});

	it('exposes the same derivation for comms and aliases', () => {
		expect(deriveCommsStatus({ isPermanent: false, endsAt: '2027-01-01T00:00:00Z' }, clock)).toBe(
			'timed'
		);
		expect(deriveRecordStatus).toBe(deriveBanStatus);
		expect(deriveCommsStatus).toBe(deriveBanStatus);
	});

	it('maps active statuses and rejects malformed timestamps', () => {
		expect(isActiveBanStatus('permanent')).toBe(true);
		expect(isActiveBanStatus('timed')).toBe(true);
		expect(isActiveBanStatus('expired')).toBe(false);
		expect(isActiveBanStatus('unbanned')).toBe(false);
		expect(isActiveBanStatus('deleted')).toBe(false);
		let caught: unknown;
		try {
			deriveBanStatus({ isPermanent: false, endsAt: 'not-a-date' }, clock);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(ValidationError);
		expect((caught as ValidationError).code).toBe(ValidationCodes.InvalidDateTime);
	});
});

describe('deterministic ban precedence', () => {
	it('orders is_permanent DESC, created_at DESC, id DESC', () => {
		const rows = [
			{ id: 1, isPermanent: false, createdAt: '2026-12-18T00:00:00Z' },
			{ id: 3, isPermanent: false, createdAt: '2026-12-18T00:00:00Z' },
			{ id: 2, isPermanent: true, createdAt: '2026-12-10T00:00:00Z' },
			{ id: 4, isPermanent: false, createdAt: '2026-12-18T00:00:01Z' },
			{ id: 5, isPermanent: true, createdAt: '2026-12-17T00:00:00Z' }
		];
		expect(sortByBanPrecedence(rows).map((row) => row.id)).toEqual([5, 2, 4, 3, 1]);
		expect(compareBanPrecedence(rows[1], rows[0])).toBeLessThan(0);
		expect(compareBanPrecedence(rows[0], rows[1])).toBeGreaterThan(0);
		expect(
			compareBanPrecedence(
				{ id: 1, isPermanent: true, createdAt: '2026-12-01T00:00:00Z' },
				{ id: 9, isPermanent: true, createdAt: '2026-12-01T00:00:00Z' }
			)
		).toBeGreaterThan(0);
	});
});
