/**
 * Synthetic factories for tests. All identities are invented:
 * - SteamIDs use the reserved synthetic base 900000000+
 * - Emails use the reserved .test TLD
 * - IPv4 addresses use RFC 5737 TEST-NET ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24)
 * - The bcrypt hash is a generated test-only hash for SYNTHETIC_PASSWORD
 */
export const SYNTHETIC_STEAM_ID_BASE = 900_000_000;
export const SYNTHETIC_PASSWORD = 'synthetic-test-password-only';
export const SYNTHETIC_ADMIN_HASH = '$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De';
export const SYNTHETIC_EPOCH = 1_796_083_200; // 2026-12-01T00:00:00Z

export function syntheticSteamId(index: number, universe: 0 | 1 = 0): string {
	if (!Number.isInteger(index) || index < 1) throw new RangeError('index must be a positive integer');
	return `STEAM_${universe}:0:${SYNTHETIC_STEAM_ID_BASE + index}`;
}

export function syntheticEmail(label: string): string {
	const safe = label.toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
	return `${safe}@example.test`;
}

export function syntheticIp(index: number, range: 'doc1' | 'doc2' | 'doc3' = 'doc1'): string {
	if (!Number.isInteger(index) || index < 1 || index > 254) {
		throw new RangeError('index must be between 1 and 254');
	}
	const prefix = range === 'doc1' ? '192.0.2' : range === 'doc2' ? '198.51.100' : '203.0.113';
	return `${prefix}.${index}`;
}

export interface SyntheticAdmin {
	aid: number;
	user: string;
	authid: string;
	password: string;
	gid: number;
	email: string;
	extraflags: number;
	immunity: number;
}

export function makeAdmin(overrides: Partial<SyntheticAdmin> = {}): SyntheticAdmin {
	return {
		aid: 1,
		user: 'synthetic_admin',
		authid: `${syntheticSteamId(1)} `,
		password: SYNTHETIC_ADMIN_HASH,
		gid: -1,
		email: syntheticEmail('admin'),
		extraflags: 0,
		immunity: 0,
		...overrides
	};
}

export interface SyntheticBan {
	bid: number;
	ip: string | null;
	authid: string;
	name: string;
	created: number;
	ends: number;
	length: number;
	reason: string;
	aid: number;
	adminIp: string;
	sid: number;
	country: string | null;
	RemovedBy: number | null;
	RemoveType: 'U' | 'D' | null;
	RemovedOn: number | null;
	type: 0 | 1;
	ureason: string | null;
}

export function makeBan(overrides: Partial<SyntheticBan> = {}): SyntheticBan {
	return {
		bid: 1,
		ip: null,
		authid: syntheticSteamId(1),
		name: 'Synthetic Player',
		created: SYNTHETIC_EPOCH,
		ends: 0,
		length: 0,
		reason: 'Synthetic reason',
		aid: 1,
		adminIp: syntheticIp(1),
		sid: 1,
		country: 'AU',
		RemovedBy: null,
		RemoveType: null,
		RemovedOn: null,
		type: 0,
		ureason: null,
		...overrides
	};
}

export interface SyntheticComms {
	bid: number;
	authid: string;
	name: string;
	created: number;
	ends: number;
	length: number;
	reason: string;
	aid: number;
	adminIp: string;
	sid: number;
	RemovedBy: number | null;
	RemoveType: 'U' | 'D' | null;
	RemovedOn: number | null;
	type: 1 | 2;
	ureason: string | null;
}

export function makeComms(overrides: Partial<SyntheticComms> = {}): SyntheticComms {
	return {
		bid: 1,
		authid: syntheticSteamId(1),
		name: 'Synthetic Player',
		created: SYNTHETIC_EPOCH,
		ends: 0,
		length: 0,
		reason: 'Synthetic comms reason',
		aid: 1,
		adminIp: syntheticIp(1),
		sid: 1,
		RemovedBy: null,
		RemoveType: null,
		RemovedOn: null,
		type: 1,
		ureason: null,
		...overrides
	};
}
