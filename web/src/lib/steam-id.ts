const STEAM64_BASE = 76561197960265728n;
const STEAM_ACCOUNT_ID_MAX = 4294967295n;
const STEAM64_MAX = STEAM64_BASE + STEAM_ACCOUNT_ID_MAX;

export interface SteamIdFormats {
	steam64: string;
	steam2: string;
	steam3: string;
	profileUrl: string;
	ozfortressUrl: string;
}

export function steamIdFormats(input: string | null | undefined): SteamIdFormats | null {
	const steam64 = typeof input === 'string' ? input.trim() : '';
	if (!/^\d{17}$/.test(steam64)) return null;
	const value = BigInt(steam64);
	if (value < STEAM64_BASE || value > STEAM64_MAX) return null;
	const accountId = value - STEAM64_BASE;
	const y = accountId % 2n;
	const z = accountId / 2n;
	return {
		steam64,
		steam2: `STEAM_0:${y}:${z}`,
		steam3: `[U:1:${accountId}]`,
		profileUrl: `https://steamcommunity.com/profiles/${steam64}`,
		ozfortressUrl: `https://ozfortress.com/users/steam_id/${steam64}`
	};
}
