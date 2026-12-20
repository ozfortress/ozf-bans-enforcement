import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../src/lib/server/audit';
import type { AppDatabase } from '../../src/lib/server/database';
import {
	admins,
	auditLog,
	banReasons,
	bans,
	comments,
	comms,
	discordDeliveries,
	discordWebhooks,
	durationPresets,
	playerNotes,
	settings
} from '../../src/lib/server/db/schema';
import { ConfigError } from '../../src/lib/server/errors';
import { ModerationService } from '../../src/lib/server/moderation';
import { seedDefaultBanReasonsAndPresets } from '../../src/lib/server/reasons/seed';
import { FakeClock } from '../helpers/clock';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const APPDB = 'ozf_bans_test';

const OWNER: Actor = { adminId: null, adminName: 'synthetic_mod_owner', isOwner: true };
const LIMITED: Actor = {
	adminId: 101,
	adminName: 'synthetic_mod_limited',
	capabilities: ['ban.create', 'ban.edit.own', 'ban.unban.own']
};

function fakeRedis() {
	const deleted: string[] = [];
	return {
		deleted,
		redis: {
			get: async () => null,
			set: async () => 'OK' as const,
			del: async (...keys: string[]) => {
				deleted.push(...keys);
				return keys.length;
			},
			incr: async () => 1,
			expire: async () => 1,
			ttl: async () => 60,
			ping: async () => 'PONG' as const
		}
	};
}

async function expectConfigError(promise: Promise<unknown>, code: string, status?: number) {
	let caught: unknown;
	try {
		await promise;
	} catch (error) {
		caught = error;
	}
	expect(caught, `expected ConfigError ${code}`).toBeInstanceOf(ConfigError);
	const error = caught as ConfigError;
	expect(error.code).toBe(code);
	if (status !== undefined) expect(error.status).toBe(status);
}

describe.skipIf(!servicesEnabled)('staff moderation services', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	const clock = new FakeClock('2026-12-20T00:00:00.000Z');

	beforeAll(async () => {
		connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: APPDB,
			timezone: 'Z'
		});
		await connection.query("SET time_zone = '+00:00'");
		const drizzleDb = drizzle({ client: connection });
		await migrate(drizzleDb, {
			migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url))
		});
		db = drizzleDb;
	});

	afterAll(async () => {
		await connection?.end();
	});

	beforeEach(async () => {
		clock.set('2026-12-20T00:00:00.000Z');
		await db.delete(discordDeliveries);
		await db.delete(discordWebhooks);
		await db.delete(comments);
		await db.delete(playerNotes);
		await db.delete(comms);
		await db.delete(bans);
		await db.delete(durationPresets);
		await db.delete(banReasons);
		await db.delete(settings);
		await db.delete(auditLog);
		await seedDefaultBanReasonsAndPresets(db);
		await db.insert(durationPresets).values({
			name: '90d',
			label: '90 days',
			lengthSeconds: 90 * 86_400,
			isActive: true,
			position: 50
		});
		await db.insert(admins).values({
			id: 101,
			username: 'synthetic_mod_limited',
			email: 'synthetic-mod-limited@example.invalid',
			passwordHash: 'synthetic',
			capabilities: ['ban.create', 'ban.edit.own', 'ban.unban.own'],
			isOwner: false,
			immunity: 0,
			isActive: true
		}).onDuplicateKeyUpdate({ set: { username: 'synthetic_mod_limited' } });
	});

	function service() {
		const fake = fakeRedis();
		return {
			fake,
			svc: new ModerationService(db, {
				clock,
				env: { ORIGIN: 'https://bans.synthetic.test' },
				redis: fake.redis
			})
		};
	}

	it('creates preset and end-date bans, prevents active duplicates, updates, unbans, reapplies, and audits', async () => {
		const { svc, fake } = service();
		const [preset] = await db
			.select()
			.from(durationPresets)
			.where(eq(durationPresets.name, '90d'))
			.limit(1);
		const created = await svc.createBan(OWNER, {
			targetType: 'steam',
			steamId: 'STEAM_0:0:12345',
			playerName: 'Synthetic Player',
			reason: 'Synthetic preset ban',
			durationMode: 'preset',
			presetId: preset.id,
			source: 'synthetic'
		});
		expect(created.status).toBe('active');
		expect(created.isPermanent).toBe(false);
		expect(created.lengthSeconds).toBe(90 * 86_400);
		expect(created.endsAt?.toISOString()).toBe('2027-03-20T00:00:00.000Z');
		expect(created.steamId).toBe('76561197960290418');
		expect(fake.deleted.some((key) => key.includes('steam64:76561197960290418'))).toBe(true);

		await expectConfigError(
			svc.createBan(OWNER, {
				targetType: 'steam',
				steamId: 'STEAM_0:0:12345',
				playerName: 'Duplicate',
				reason: 'Duplicate',
				durationMode: 'permanent'
			}),
			'ban.duplicate_active',
			409
		);

		const endDate = await svc.createBan(OWNER, {
			targetType: 'ip',
			playerIp: '198.51.100.20',
			playerName: 'IP Player',
			reason: 'Synthetic end date ban',
			durationMode: 'end_date',
			endsAtLocal: '2027-01-10T12:00'
		});
		expect(endDate.targetType).toBe('ip');
		expect(endDate.playerIp).toBe('198.51.100.20');
		expect(endDate.endsAt?.toISOString()).toBe('2027-01-10T01:00:00.000Z');

		await expectConfigError(
			svc.createBan(OWNER, {
				targetType: 'steam',
				steamId: 'STEAM_0:0:12345',
				playerName: 'Past',
				reason: 'Past date',
				durationMode: 'end_date',
				endsAtLocal: '2026-12-19T12:00'
			}),
			'end_date_in_past',
			400
		);

		const updated = await svc.updateBan(OWNER, created.id, {
			targetType: 'steam',
			steamId: 'STEAM_0:0:12345',
			playerName: 'Synthetic Player Updated',
			reason: 'Updated reason',
			durationMode: 'end_date',
			endsAtLocal: '2027-02-01T00:00'
		});
		expect(updated.playerName).toBe('Synthetic Player Updated');
		expect(updated.endsAt?.toISOString()).toBe('2027-01-31T13:00:00.000Z');

		const unbanned = await svc.unbanBan(OWNER, created.id, { reason: 'Synthetic unban' });
		expect(unbanned.status).toBe('removed');
		expect(unbanned.removalKind).toBe('unbanned');

		const reapplied = await svc.reapplyBan(OWNER, created.id);
		expect(reapplied.id).not.toBe(created.id);
		expect(reapplied.status).toBe('active');

		const auditRows = await db.select().from(auditLog);
		expect(auditRows.some((row) => row.action === 'ban.create')).toBe(true);
		expect(auditRows.some((row) => row.action === 'ban.update')).toBe(true);
		expect(auditRows.some((row) => row.action === 'ban.unban')).toBe(true);
		expect(auditRows.some((row) => row.action === 'ban.reapply')).toBe(true);
	});

	it('enforces permissions, handles comms, notes, comments, and Discord outbox rows', async () => {
		const { svc } = service();
		const otherAdmin = { adminId: null, adminName: 'Other Synthetic Admin' };
		const created = await svc.createBan(LIMITED, {
			targetType: 'steam',
			steamId: '[U:1:77777]',
			playerName: 'Owned Player',
			reason: 'Owned reason',
			durationMode: 'custom',
			customAmount: '2',
			customUnit: 'days'
		});
		expect(created.lengthSeconds).toBe(2 * 86_400);
		await expectConfigError(
			svc.updateBan(otherAdmin, created.id, {
				targetType: 'steam',
				steamId: '[U:1:77777]',
				playerName: 'Hijack',
				reason: 'Hijack',
				durationMode: 'permanent'
			}),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			svc.deleteBan(LIMITED, created.id),
			'auth.forbidden',
			403
		);

		const comm = await svc.createComm(OWNER, {
			steamId: 'STEAM_0:0:55555',
			playerName: 'Comms Player',
			commType: 'gag',
			reason: 'Synthetic comms',
			durationMode: 'permanent'
		});
		expect(comm.commType).toBe('gag');
		expect(comm.status).toBe('active');

		const comment = await svc.addComment(OWNER, 'ban', created.id, 'Synthetic staff comment');
		expect(comment.body).toBe('Synthetic staff comment');
		const note = await svc.addPlayerNote(OWNER, created.steamId ?? '', 'Synthetic private note');
		expect(note.steamId).toBe(created.steamId);
		const history = await svc.playerHistory(OWNER, created.steamId ?? '');
		expect(history.bans).toHaveLength(1);
		expect(history.notes).toHaveLength(1);

		await db.insert(discordWebhooks).values({
			name: 'Synthetic Hook',
			urlEncrypted: 'v1.invalid',
			urlHint: 'https://discord.com/****',
			enabled: true,
			events: ['ban.created', 'comm.created'],
			createdAt: clock.now(),
			updatedAt: clock.now()
		});
		const created2 = await svc.createBan(OWNER, {
			targetType: 'steam',
			steamId: 'STEAM_0:0:66666',
			playerName: 'Outbox Player',
			reason: 'Outbox reason',
			durationMode: 'permanent'
		});
		const deliveries = await db.select().from(discordDeliveries);
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]?.eventType).toBe('ban.created');
		expect(deliveries[0]?.entityId).toBe(created2.id);
		const payload = JSON.stringify(deliveries[0]?.payload);
		expect(payload).not.toContain('STEAM_0:0:66666');
	});
});
