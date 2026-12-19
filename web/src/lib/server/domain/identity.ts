import { ValidationCodes, ValidationError } from './errors';

/**
 * Steam identity parsing and IP address canonicalization.
 *
 * Accepted Steam input shapes (whitespace trimmed first):
 *  - Steam2: `STEAM_X:Y:Z` where X is 0 or 1 (universe), Y is 0 or 1, Z digits.
 *  - Steam3: `[U:1:N]` or bare `U:1:N`, where N is the 32-bit account id.
 *  - Steam64: 17 decimal digits within the individual-account range
 *    `76561197960265728..76561202255233023`.
 *
 * Canonical storage is always the Steam64 decimal string; the trimmed
 * original input is preserved in the legacy column (`steam_id_legacy`).
 *
 * Accepted IP input shapes (whitespace trimmed first): dotted-quad IPv4 with
 * no leading zeros, and colon/hex IPv6 (including `::` compression and an
 * embedded IPv4 tail). Canonical IP text is lowercase RFC 5952 compressed
 * IPv6 (pure hex, no dotted-quad tail) or dotted-quad IPv4. The trimmed
 * original input is preserved in the legacy IP column.
 *
 * Every parser either returns values built purely from digits, hex digits,
 * dots, and colons or throws a {@link ValidationError}; raw input is never
 * passed through for storage.
 */

export const STEAM64_BASE = 76561197960265728n;
export const STEAM_ACCOUNT_ID_MAX = 4294967295n;
export const STEAM64_MIN = STEAM64_BASE;
export const STEAM64_MAX = STEAM64_BASE + STEAM_ACCOUNT_ID_MAX;

export type SteamInputFormat = 'steam2' | 'steam3' | 'steam64';

export interface ParsedSteamId {
	/** Format detected in the caller-supplied input. */
	inputFormat: SteamInputFormat;
	/** Canonical 17-digit Steam64 decimal string (canonical storage value). */
	steam64: string;
	/** Canonical Steam2 string, always with universe 0: `STEAM_0:Y:Z`. */
	steam2: string;
	/** Canonical Steam3 string: `[U:1:N]`. */
	steam3: string;
	/** 32-bit unsigned Steam account id (`steam64 - STEAM64_BASE`). */
	accountId: number;
	/** Trimmed original input, suitable for the legacy column. */
	legacy: string;
}

export interface SteamIdStorage {
	/** Canonical Steam64 decimal string (schema `steam_id`). */
	steamId: string;
	/** Trimmed original input (schema `steam_id_legacy`). */
	steamIdLegacy: string;
}

const STEAM2_RE = /^STEAM_[01]:([01]):(\d+)$/;
const STEAM3_BRACKETED_RE = /^\[U:1:(\d+)\]$/;
const STEAM3_BARE_RE = /^U:1:(\d+)$/;
const STEAM64_RE = /^\d{17}$/;

function invalidSteamId(input: string, reason: string): ValidationError {
	return new ValidationError(ValidationCodes.InvalidSteamId, `Invalid Steam ID: ${reason}`, {
		field: 'steamid',
		details: { input: input.slice(0, 64), reason }
	});
}

function parseSteamAccountDigits(digits: string, input: string): bigint {
	// A 10-digit decimal bound keeps us safely within the 32-bit account range
	// and avoids handing unbounded digit strings to BigInt.
	if (digits.length > 10) throw invalidSteamId(input, 'account number out of range');
	const value = BigInt(digits);
	if (value < 0n || value > STEAM_ACCOUNT_ID_MAX) {
		throw invalidSteamId(input, 'account number out of range');
	}
	return value;
}

function buildParsedSteamId(
	inputFormat: SteamInputFormat,
	accountId: bigint,
	legacy: string
): ParsedSteamId {
	const steam64 = (STEAM64_BASE + accountId).toString();
	const y = (accountId % 2n).toString();
	const z = (accountId / 2n).toString();
	return {
		inputFormat,
		steam64,
		steam2: `STEAM_0:${y}:${z}`,
		steam3: `[U:1:${accountId.toString()}]`,
		accountId: Number(accountId),
		legacy
	};
}

/**
 * Parse any accepted SteamID shape into canonical Steam64, Steam2, Steam3,
 * the numeric account id, and the trimmed legacy string.
 *
 * @throws {ValidationError} `identity_required` for blank input,
 *   `invalid_steam_id` for malformed or out-of-range input.
 */
export function parseSteamId(input: string): ParsedSteamId {
	if (typeof input !== 'string') {
		throw new ValidationError(ValidationCodes.IdentityRequired, 'Steam ID is required', {
			field: 'steamid'
		});
	}
	const trimmed = input.trim();
	if (trimmed === '') {
		throw new ValidationError(ValidationCodes.IdentityRequired, 'Steam ID is required', {
			field: 'steamid'
		});
	}

	const steam2 = STEAM2_RE.exec(trimmed);
	if (steam2) {
		const y = BigInt(steam2[1]);
		const z = parseSteamAccountDigits(steam2[2], trimmed);
		const accountId = z * 2n + y;
		if (accountId > STEAM_ACCOUNT_ID_MAX) {
			throw invalidSteamId(trimmed, 'account number out of range');
		}
		return buildParsedSteamId('steam2', accountId, trimmed);
	}

	const steam3Bracketed = STEAM3_BRACKETED_RE.exec(trimmed);
	const steam3Bare = steam3Bracketed ? null : STEAM3_BARE_RE.exec(trimmed);
	const steam3Digits = steam3Bracketed?.[1] ?? steam3Bare?.[1];
	if (steam3Digits !== undefined) {
		const accountId = parseSteamAccountDigits(steam3Digits, trimmed);
		return buildParsedSteamId('steam3', accountId, trimmed);
	}

	if (STEAM64_RE.test(trimmed)) {
		const value = BigInt(trimmed);
		if (value < STEAM64_MIN || value > STEAM64_MAX) {
			throw invalidSteamId(trimmed, 'Steam64 out of account range');
		}
		return buildParsedSteamId('steam64', value - STEAM64_BASE, trimmed);
	}

	throw invalidSteamId(trimmed, 'unrecognized SteamID shape');
}

/** Non-throwing variant of {@link parseSteamId}. */
export function tryParseSteamId(input: string): ParsedSteamId | null {
	try {
		return parseSteamId(input);
	} catch (error) {
		if (error instanceof ValidationError) return null;
		throw error;
	}
}

export function isValidSteamId(input: string): boolean {
	return tryParseSteamId(input) !== null;
}

/** Return the canonical Steam64 decimal string for any accepted input. */
export function canonicalizeSteamId(input: string): string {
	return parseSteamId(input).steam64;
}

/** Canonical Steam64 -> Steam2 (`STEAM_0:Y:Z`); validates the input first. */
export function steam64ToSteam2(steam64: string): string {
	return parseSteamId(steam64).steam2;
}

/** Canonical Steam64 -> Steam3 (`[U:1:N]`); validates the input first. */
export function steam64ToSteam3(steam64: string): string {
	return parseSteamId(steam64).steam3;
}

/**
 * Build the pair of database columns for a Steam identity: canonical Steam64
 * plus the trimmed original legacy string.
 */
export function steamIdToStorage(input: string): SteamIdStorage {
	const parsed = parseSteamId(input);
	return { steamId: parsed.steam64, steamIdLegacy: parsed.legacy };
}

// ---------------------------------------------------------------------------
// IP addresses
// ---------------------------------------------------------------------------

export interface ParsedIpAddress {
	/** Canonical IP text (IPv4 dotted-quad or RFC 5952 lowercase hex IPv6). */
	ip: string;
	/** Whether the input was written as an IPv4 or IPv6 literal. */
	inputFamily: 4 | 6;
	family: 4 | 6;
	/** Trimmed original input, suitable for the legacy IP column. */
	legacy: string;
}

export interface IpStorage {
	/** Canonical IP text (schema `player_ip` / `admin_ip` / `submitter_ip`). */
	playerIp: string;
	/** Trimmed original input (schema `player_ip_legacy`). */
	playerIpLegacy: string;
}

function parseIpv4Octets(input: string): [number, number, number, number] | null {
	if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(input)) return null;
	const pieces = input.split('.');
	const octets: number[] = [];
	for (const piece of pieces) {
		// Reject leading zeros (e.g. 192.168.001.001): ambiguous legacy forms
		// have historically been parsed as octal by some resolvers.
		if (piece.length > 1 && piece.startsWith('0')) return null;
		const value = Number(piece);
		if (!Number.isInteger(value) || value < 0 || value > 255) return null;
		octets.push(value);
	}
	return octets as [number, number, number, number];
}

function formatIpv4(octets: readonly number[]): string {
	return octets.join('.');
}

function parseIpv6Hextets(input: string): number[] | null {
	if (input.length === 0 || input.length > 45) return null;
	if (/[^0-9a-fA-F:.]/.test(input)) return null;

	let text = input;
	const lastColon = text.lastIndexOf(':');
	if (lastColon === -1) return null;
	const tail = text.slice(lastColon + 1);
	if (tail.includes('.')) {
		const octets = parseIpv4Octets(tail);
		if (!octets) return null;
		const high = ((octets[0] << 8) | octets[1]).toString(16);
		const low = ((octets[2] << 8) | octets[3]).toString(16);
		text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
	}

	const parseGroups = (part: string): number[] | null => {
		if (part === '') return [];
		const groups: number[] = [];
		for (const piece of part.split(':')) {
			if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return null;
			groups.push(parseInt(piece, 16));
		}
		return groups;
	};

	const doubleColonParts = text.split('::');
	if (doubleColonParts.length > 2) return null;

	if (doubleColonParts.length === 2) {
		const left = parseGroups(doubleColonParts[0]);
		const right = parseGroups(doubleColonParts[1]);
		if (!left || !right) return null;
		// `::` must stand for at least one zero group.
		if (left.length + right.length >= 8) return null;
		const zeros = new Array<number>(8 - left.length - right.length).fill(0);
		return [...left, ...zeros, ...right];
	}

	const groups = parseGroups(text);
	if (!groups || groups.length !== 8) return null;
	return groups;
}

/** RFC 5952 text form: lowercase, no leading zeros, compress longest zero run. */
function formatIpv6(groups: readonly number[]): string {
	let bestStart = -1;
	let bestLength = 0;
	let index = 0;
	while (index < groups.length) {
		if (groups[index] !== 0) {
			index += 1;
			continue;
		}
		let end = index;
		while (end < groups.length && groups[end] === 0) end += 1;
		const length = end - index;
		// Only compress runs of two or more groups; keep the leftmost on a tie.
		if (length >= 2 && length > bestLength) {
			bestStart = index;
			bestLength = length;
		}
		index = end;
	}

	const hex = groups.map((group) => group.toString(16));
	if (bestStart === -1) return hex.join(':');
	const left = hex.slice(0, bestStart).join(':');
	const right = hex.slice(bestStart + bestLength).join(':');
	if (left === '' && right === '') return '::';
	if (left === '') return `::${right}`;
	if (right === '') return `${left}::`;
	return `${left}::${right}`;
}

/**
 * Parse an IPv4/IPv6 literal into canonical text.
 *
 * @throws {ValidationError} `ip_required` for blank input, `invalid_ip` for
 *   malformed input.
 */
export function parseIpAddress(input: string): ParsedIpAddress {
	if (typeof input !== 'string') {
		throw new ValidationError(ValidationCodes.IpRequired, 'IP address is required', {
			field: 'ip'
		});
	}
	const trimmed = input.trim();
	if (trimmed === '') {
		throw new ValidationError(ValidationCodes.IpRequired, 'IP address is required', {
			field: 'ip'
		});
	}

	const v4 = parseIpv4Octets(trimmed);
	if (v4) {
		return { ip: formatIpv4(v4), inputFamily: 4, family: 4, legacy: trimmed };
	}

	const v6 = parseIpv6Hextets(trimmed);
	if (v6) {
		return { ip: formatIpv6(v6), inputFamily: 6, family: 6, legacy: trimmed };
	}

	throw new ValidationError(ValidationCodes.InvalidIp, 'Invalid IP address', {
		field: 'ip',
		details: { input: trimmed.slice(0, 64) }
	});
}

export function tryParseIpAddress(input: string): ParsedIpAddress | null {
	try {
		return parseIpAddress(input);
	} catch (error) {
		if (error instanceof ValidationError) return null;
		throw error;
	}
}

export function isValidIpAddress(input: string): boolean {
	return tryParseIpAddress(input) !== null;
}

/** Return canonical IPv4/IPv6 text for any accepted input. */
export function canonicalizeIpAddress(input: string): string {
	return parseIpAddress(input).ip;
}

/**
 * Build the pair of database columns for an IP: canonical IP text plus the
 * trimmed original legacy string.
 */
export function ipToStorage(input: string): IpStorage {
	const parsed = parseIpAddress(input);
	return { playerIp: parsed.ip, playerIpLegacy: parsed.legacy };
}
