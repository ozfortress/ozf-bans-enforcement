import { and, count, desc, eq, like, or, type SQL } from 'drizzle-orm';
import type { AppDatabase } from './database';
import { bans } from './db/schema';
import { tryParseIpAddress, tryParseSteamId } from './domain/identity';
import { activeBanCondition } from './domain/queries';
import { parseUtcTimestamp } from './domain/time';

export const PUBLIC_BAN_PAGE_SIZE = 25;
export const PUBLIC_BAN_TARGET_HIDDEN = 'IP withheld';

export interface PublicBanRow {
	readonly id: number;
	readonly playerName: string;
	readonly steamId: string | null;
	readonly target: string;
	readonly reason: string;
	readonly isPermanent: boolean;
	readonly createdAt: string;
	readonly endsAt: string | null;
}

export interface PublicBanListResult {
	readonly rows: PublicBanRow[];
	readonly total: number;
	readonly page: number;
	readonly pageCount: number;
	readonly search: string;
}

export interface ListPublicBansOptions {
	search?: string | null;
	page?: number | null;
	pageSize?: number;
	now?: Date;
}

const IPV6_PATTERN =
	/(?<![0-9A-Fa-f:])(?:\[)?(?:(?:[0-9A-Fa-f]{1,4}:){1,7}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,6})?|(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|::(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,7})?)(?:\])?(?![0-9A-Fa-f:])/g;

const IPV4_PATTERN =
	/(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)(?!\d|\.\d)/g;

export function redactIpLiterals(value: string): string {
	return String(value)
		.replace(IPV6_PATTERN, '[IP withheld]')
		.replace(IPV4_PATTERN, '[IP withheld]');
}

function toIso(value: Date | string, field: string): string {
	return parseUtcTimestamp(value, field).toISOString();
}

export async function listPublicBans(
	db: AppDatabase,
	options: ListPublicBansOptions = {}
): Promise<PublicBanListResult> {
	const now = options.now ?? new Date();
	const pageSize = Math.min(
		50,
		Math.max(1, Math.trunc(options.pageSize ?? PUBLIC_BAN_PAGE_SIZE))
	);
	const requestedPage =
		typeof options.page === 'number' && Number.isFinite(options.page) && options.page >= 1
			? Math.floor(options.page)
			: 1;
	const search =
		typeof options.search === 'string' ? options.search.trim().slice(0, 100) : '';

	const conditions: SQL[] = [activeBanCondition(now)];
	if (search !== '') {
		if (tryParseIpAddress(search)) {
			return { search, total: 0, page: 1, pageCount: 1, rows: [] };
		}
		const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
		const clauses: SQL[] = [
			like(bans.playerName, pattern),
			like(bans.steamId, pattern),
			like(bans.reason, pattern)
		];
		const parsed = tryParseSteamId(search);
		if (parsed) clauses.push(eq(bans.steamId, parsed.steam64));
		conditions.push(or(...clauses)!);
	}
	const where = and(...conditions);

	const [totalRow] = await db.select({ total: count() }).from(bans).where(where);
	const total = Number(totalRow?.total ?? 0);
	const pageCount = Math.max(1, Math.ceil(total / pageSize));
	const page = Math.min(requestedPage, pageCount);

	const rows = await db
		.select({
			id: bans.id,
			playerName: bans.playerName,
			targetType: bans.targetType,
			steamId: bans.steamId,
			reason: bans.reason,
			isPermanent: bans.isPermanent,
			endsAt: bans.endsAt,
			createdAt: bans.createdAt
		})
		.from(bans)
		.where(where)
		.orderBy(desc(bans.createdAt), desc(bans.id))
		.limit(pageSize)
		.offset((page - 1) * pageSize);

	return {
		search,
		total,
		page,
		pageCount,
		rows: rows.map((row) => {
			const permanent = Boolean(row.isPermanent);
			return {
				id: Number(row.id),
				playerName: redactIpLiterals(row.playerName),
				steamId: row.targetType === 'steam' && row.steamId ? row.steamId : null,
				target:
					row.targetType === 'steam' && row.steamId
						? row.steamId
						: row.targetType === 'ip'
							? PUBLIC_BAN_TARGET_HIDDEN
							: 'Unavailable',
				reason: redactIpLiterals(row.reason),
				isPermanent: permanent,
				createdAt: toIso(row.createdAt, 'created_at'),
				endsAt: permanent || row.endsAt === null ? null : toIso(row.endsAt, 'ends_at')
			};
		})
	};
}
