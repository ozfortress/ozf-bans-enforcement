import mysql from 'mysql2/promise';
import { tryParseSteamId } from '../domain/identity';
import { asNumber, asString, mapLegacyPermissions } from './mapping';

const REPAIR_KIND = 'legacy-admin-repair';

export interface LegacyAdminRepairResult {
	status: 'complete' | 'already_complete' | 'no_legacy_table';
	inserted: number;
	memberships: number;
	skipped: number;
}

export interface LegacyAdminGroupRepairResult {
	status: 'complete' | 'already_complete' | 'no_legacy_table';
	groupsInserted: number;
	memberships: number;
	skippedGroups: number;
}

const GROUP_REPAIR_KIND = 'legacy-admin-group-repair';

export async function repairLegacyAdminGroups(
	databaseUrl: string
): Promise<LegacyAdminGroupRepairResult> {
	const connection = await mysql.createConnection({
		uri: databaseUrl,
		timezone: 'Z',
		dateStrings: true
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		const [tables] = await connection.query<mysql.RowDataPacket[]>(
			"SHOW TABLES LIKE 'sb_groups'"
		);
		if (tables.length === 0) {
			return { status: 'no_legacy_table', groupsInserted: 0, memberships: 0, skippedGroups: 0 };
		}
		const [done] = await connection.query<mysql.RowDataPacket[]>(
			'SELECT id FROM migration_runs WHERE kind = ? AND status = ? LIMIT 1',
			[GROUP_REPAIR_KIND, 'complete']
		);
		if (done.length > 0) {
			return { status: 'already_complete', groupsInserted: 0, memberships: 0, skippedGroups: 0 };
		}

		await connection.beginTransaction();
		try {
			const [legacyGroups] = await connection.query<mysql.RowDataPacket[]>(
				'SELECT gid, type, name, flags FROM sb_groups ORDER BY gid'
			);
			const [existingGroups] = await connection.query<mysql.RowDataPacket[]>(
				'SELECT id, legacy_id, name FROM admin_groups'
			);
			const byLegacyId = new Map<number, number>();
			const byName = new Map<string, number>();
			for (const row of existingGroups) {
				if (row.legacy_id !== null && row.legacy_id !== undefined) {
					byLegacyId.set(Number(row.legacy_id), Number(row.id));
				}
				byName.set(String(row.name ?? '').trim().toLowerCase(), Number(row.id));
			}

			let groupsInserted = 0;
			let skippedGroups = 0;
			const gidToGroupId = new Map<number, number>();
			const legacyGroupNames = new Map<number, string>();
			for (const row of legacyGroups) {
				const gid = asNumber(row.gid, -1);
				const type = asNumber(row.type, 0);
				const name = asString(row.name).trim();
				if (gid < 0 || type === 3 || name === '') {
					skippedGroups += 1;
					continue;
				}
				legacyGroupNames.set(gid, name);
				const existing = byLegacyId.get(gid) ?? byName.get(name.toLowerCase());
				if (existing) {
					gidToGroupId.set(gid, existing);
					skippedGroups += 1;
					continue;
				}
				const perms = mapLegacyPermissions(row.flags);
				const [result] = await connection.query<mysql.ResultSetHeader>(
					`INSERT INTO admin_groups
					 (legacy_id, name, capabilities, is_owner, position, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
					[
						gid,
						name,
						JSON.stringify(perms.capabilities),
						perms.isOwner ? 1 : 0,
						gid
					]
				);
				byLegacyId.set(gid, result.insertId);
				byName.set(name.toLowerCase(), result.insertId);
				gidToGroupId.set(gid, result.insertId);
				groupsInserted += 1;
			}

			let memberships = 0;
			const [adminRows] = await connection.query<mysql.RowDataPacket[]>(
				`SELECT a.gid, c.id AS admin_id
				 FROM sb_admins a
				 JOIN admins c ON c.legacy_id = a.aid
				 WHERE a.aid > 0 AND UPPER(a.\`user\`) <> 'CONSOLE'`
			);
			for (const row of adminRows) {
				const gid = asNumber(row.gid, -1);
				if (gid < 0) continue;
				let groupId = gidToGroupId.get(gid);
				if (!groupId && legacyGroupNames.has(gid)) {
					groupId = byName.get(legacyGroupNames.get(gid)!.toLowerCase());
				}
				if (!groupId) continue;
				const [memberResult] = await connection.query<mysql.ResultSetHeader>(
					`INSERT IGNORE INTO admin_group_members (admin_id, group_id, created_at)
					 VALUES (?, ?, UTC_TIMESTAMP(3))`,
					[Number(row.admin_id), groupId]
				);
				memberships += Number(memberResult.affectedRows ?? 0);
			}

			await connection.query(
				`INSERT INTO migration_runs (kind, status, started_at, finished_at, report)
				 VALUES (?, 'complete', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), ?)`,
				[GROUP_REPAIR_KIND, JSON.stringify({ groupsInserted, memberships, skippedGroups })]
			);
			await connection.commit();
			return { status: 'complete', groupsInserted, memberships, skippedGroups };
		} catch (error) {
			await connection.rollback();
			throw error;
		}
	} finally {
		await connection.end();
	}
}


function placeholderEmail(aid: number, attempt: number): string {
	return attempt === 0
		? `legacy-admin-${aid}@imported.invalid`
		: `legacy-admin-${aid}-${attempt}@imported.invalid`;
}

export async function repairMissingLegacyAdmins(databaseUrl: string): Promise<LegacyAdminRepairResult> {
	const connection = await mysql.createConnection({
		uri: databaseUrl,
		timezone: 'Z',
		dateStrings: true
	});
	try {
		await connection.query("SET time_zone = '+00:00'");
		const [tables] = await connection.query<mysql.RowDataPacket[]>(
			"SHOW TABLES LIKE 'sb_admins'"
		);
		if (tables.length === 0) {
			return { status: 'no_legacy_table', inserted: 0, memberships: 0, skipped: 0 };
		}
		const [done] = await connection.query<mysql.RowDataPacket[]>(
			'SELECT id FROM migration_runs WHERE kind = ? AND status = ? LIMIT 1',
			[REPAIR_KIND, 'complete']
		);
		if (done.length > 0) {
			return { status: 'already_complete', inserted: 0, memberships: 0, skipped: 0 };
		}

		await connection.beginTransaction();
		try {
			const [legacyRows] = await connection.query<mysql.RowDataPacket[]>(
				'SELECT aid, `user`, authid, gid, email, `password`, extraflags, immunity FROM sb_admins ORDER BY aid'
			);
			const [existingAdmins] = await connection.query<mysql.RowDataPacket[]>(
				'SELECT legacy_id, username, steam_id, email FROM admins'
			);
			const [groupRows] = await connection.query<mysql.RowDataPacket[]>(
				'SELECT id, legacy_id FROM admin_groups WHERE legacy_id IS NOT NULL'
			);

			const legacyIds = new Set<number>();
			const usernames = new Set<string>();
			const emails = new Set<string>();
			const steamIds = new Set<string>();
			for (const row of existingAdmins) {
				if (row.legacy_id !== null && row.legacy_id !== undefined) legacyIds.add(Number(row.legacy_id));
				usernames.add(String(row.username ?? '').toLowerCase());
				emails.add(String(row.email ?? '').toLowerCase());
				if (row.steam_id) steamIds.add(String(row.steam_id));
			}
			const groupByLegacyId = new Map<number, number>();
			for (const row of groupRows) {
				if (row.legacy_id !== null && row.legacy_id !== undefined) {
					groupByLegacyId.set(Number(row.legacy_id), Number(row.id));
				}
			}

			let inserted = 0;
			let memberships = 0;
			let skipped = 0;

			for (const row of legacyRows) {
				const aid = asNumber(row.aid);
				const username = asString(row.user).trim();
				if (aid <= 0 || username.toUpperCase() === 'CONSOLE') {
					skipped += 1;
					continue;
				}
				if (legacyIds.has(aid) || usernames.has(username.toLowerCase())) {
					skipped += 1;
					continue;
				}
				const rawAuth = asString(row.authid).trim();
				const parsedSteam = rawAuth === '' ? null : tryParseSteamId(rawAuth);
				const steamId = parsedSteam?.steam64 ?? null;
				const steamIdLegacy = parsedSteam ? rawAuth.slice(0, 64) : rawAuth === '' ? null : rawAuth.slice(0, 64);
				if (steamId && steamIds.has(steamId)) {
					skipped += 1;
					continue;
				}
				const rawEmail = asString(row.email).trim();
				let email = rawEmail;
				if (email === '' || emails.has(email.toLowerCase())) {
					let attempt = 0;
					email = placeholderEmail(aid, attempt);
					while (emails.has(email.toLowerCase()) && attempt < 20) {
						attempt += 1;
						email = placeholderEmail(aid, attempt);
					}
					if (emails.has(email.toLowerCase())) {
						skipped += 1;
						continue;
					}
				}
				const gid = asNumber(row.gid, -2);
				const perms = mapLegacyPermissions(row.extraflags, gid);
				const immunity = Math.max(0, asNumber(row.immunity, 0));
				const [result] = await connection.query<mysql.ResultSetHeader>(
					`INSERT INTO admins
					 (legacy_id, username, steam_id, steam_id_legacy, email, password_hash, capabilities,
					  is_owner, immunity, is_active, failed_login_attempts, locked_until, last_login_at,
					  password_changed_at, removed_at, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, NULL, NULL, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
					[
						aid,
						username,
						steamId,
						steamIdLegacy,
						email,
						asString(row.password),
						JSON.stringify(perms.capabilities),
						perms.isOwner ? 1 : 0,
						immunity
					]
				);
				legacyIds.add(aid);
				usernames.add(username.toLowerCase());
				emails.add(email.toLowerCase());
				if (steamId) steamIds.add(steamId);
				inserted += 1;

				const groupId = gid >= 0 ? groupByLegacyId.get(gid) : undefined;
				if (groupId) {
					const [memberResult] = await connection.query<mysql.ResultSetHeader>(
						`INSERT IGNORE INTO admin_group_members (admin_id, group_id, created_at)
						 VALUES (?, ?, UTC_TIMESTAMP(3))`,
						[result.insertId, groupId]
					);
					memberships += Number(memberResult.affectedRows ?? 0);
				}
			}

			await connection.query(
				`INSERT INTO migration_runs (kind, status, started_at, finished_at, report)
				 VALUES (?, 'complete', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), ?)`,
				[REPAIR_KIND, JSON.stringify({ inserted, memberships, skipped })]
			);
			await connection.commit();
			return { status: 'complete', inserted, memberships, skipped };
		} catch (error) {
			await connection.rollback();
			throw error;
		}
	} finally {
		await connection.end();
	}
}
