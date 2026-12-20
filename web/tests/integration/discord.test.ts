import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../src/lib/server/audit';
import type { AppDatabase } from '../../src/lib/server/database';
import { auditLog, bans, discordDeliveries, discordWebhooks } from '../../src/lib/server/db/schema';
import {
	DEFAULT_DISCORD_TIMEOUT_MS,
	MAX_URL_HINT_LENGTH,
	DiscordWebhookService,
	DiscordWorker,
	MemoryDiscordLogger,
	decryptWebhookUrl,
	enqueueDiscordEvent,
	getRuntimeDiscordWorker,
	resetRuntimeDiscordWorkersForTests,
	type DiscordFetch,
	type DiscordWorkerScheduler,
	type DiscordOutboxEventInput
} from '../../src/lib/server/discord';
import { ConfigError } from '../../src/lib/server/errors';
import { runLegacyImport } from '../../src/lib/server/importer';
import { FakeClock } from '../helpers/clock';
import {
	LEGACY_TEST_DB,
	TEST_SERVICE_PORTS,
	readLegacyFixture
} from '../helpers/fixture';
import { createFakeWebhookServer, type FakeWebhookServer } from '../servers/fake-discord-server';
import { dirname, resolve } from 'node:path';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const APPDB = 'ozf_bans_test';
const IMPORT_DB = 'ozf_bans_discord_import_test';
const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const TEST_KEY = randomBytes(32).toString('base64');
const ENV = {
	APP_ENCRYPTION_KEY: TEST_KEY,
	PUBLIC_BASE_URL: 'https://bans.synthetic.test'
} as const;

const OWNER: Actor = { adminId: null, adminName: 'synthetic_discord_owner', isOwner: true };
const LIMITED: Actor = {
	adminId: null,
	adminName: 'synthetic_discord_limited',
	capabilities: ['ban.create']
};

const TOKEN = 'synthetic-secret-token-never-log-98765';

class ManualDiscordScheduler implements DiscordWorkerScheduler {
	readonly tasks: Array<{ delayMs: number; task: () => void; cancelled: boolean }> = [];

	schedule(delayMs: number, task: () => void): () => void {
		const entry = { delayMs, task, cancelled: false };
		this.tasks.push(entry);
		return () => {
			entry.cancelled = true;
		};
	}
}

async function expectConfigError(
	promise: Promise<unknown>,
	code: string,
	status?: number
): Promise<ConfigError> {
	let caught: unknown;
	try {
		await promise;
	} catch (error) {
		caught = error;
	}
	expect(caught, `expected ConfigError ${code}`).toBeInstanceOf(ConfigError);
	const configError = caught as ConfigError;
	expect(configError.code).toBe(code);
	if (status !== undefined) expect(configError.status).toBe(status);
	return configError;
}

function serverUrl(server: FakeWebhookServer, suffix = TOKEN): string {
	return `${server.url}/api/webhooks/123456789/${suffix}`;
}

describe.skipIf(!servicesEnabled)('Discord webhooks, encrypted outbox, worker, and delivery log', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	let server: FakeWebhookServer;
	const clock = new FakeClock('2026-12-19T00:00:00.000Z');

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
		server = await createFakeWebhookServer({ retryAfterSeconds: 3 });
	});

	afterAll(async () => {
		await server?.close();
		await connection?.end();
	});

	beforeEach(async () => {
		clock.set('2026-12-19T00:00:00.000Z');
		server.reset();
		await db.delete(discordDeliveries);
		await db.delete(discordWebhooks);
		await db.delete(auditLog);
		await db.delete(bans);
	});

	function makeService(overrides: Partial<ConstructorParameters<typeof DiscordWebhookService>[1]> = {}) {
		return new DiscordWebhookService(db, {
			clock,
			env: ENV,
			...overrides
		});
	}

	function makeWorker(
		logger: MemoryDiscordLogger,
		overrides: Partial<ConstructorParameters<typeof DiscordWorker>[0]> = {}
	) {
		return new DiscordWorker({
			db,
			clock,
			env: ENV,
			logger,
			retryBaseMs: 30_000,
			maxAttempts: 5,
			leaseMs: 60_000,
			...overrides
		});
	}

	async function createWebhook(
		service: DiscordWebhookService,
		overrides: Record<string, unknown> = {}
	) {
		return service.createWebhook(OWNER, {
			name: 'Synthetic moderation webhook',
			url: serverUrl(server),
			enabled: true,
			events: ['ban.created', 'ban.updated'],
			...overrides
		});
	}

	async function auditRows() {
		return db.select().from(auditLog).orderBy(asc(auditLog.id));
	}

	it('encrypts webhook URLs at rest, enforces settings permission, and audits CRUD without URLs', async () => {
		const service = makeService();

		await expectConfigError(
			service.createWebhook(LIMITED, {
				name: 'Denied webhook',
				url: serverUrl(server),
				events: ['ban.created']
			}),
			'auth.forbidden',
			403
		);
		expect(await db.select().from(discordWebhooks)).toHaveLength(0);
		const denialAudit = await auditRows();
		expect(denialAudit.some((row) => row.action === 'discord.webhook.create.denied')).toBe(true);

		const created = await createWebhook(service);
		expect(created).toMatchObject({
			name: 'Synthetic moderation webhook',
			enabled: true,
			events: ['ban.created', 'ban.updated']
		});
		expect(JSON.stringify(created)).not.toContain(TOKEN);
		expect(JSON.stringify(created)).not.toContain('urlEncrypted');
		expect(created.urlHint).toContain('127.0.0.1');
		expect(created.urlHint?.endsWith('****8765')).toBe(true);
		expect(created.urlHint).not.toContain(TOKEN);

		const [stored] = await db
			.select()
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, created.id));
		expect(stored.urlEncrypted).not.toContain(server.url);
		expect(stored.urlEncrypted).not.toContain(TOKEN);
		expect(stored.urlEncrypted.startsWith('v1.')).toBe(true);
		expect(decryptWebhookUrl(stored.urlEncrypted, ENV)).toBe(serverUrl(server));
		expect(stored.urlHint).toBe(created.urlHint);

		// Read methods require settings.manage and never expose ciphertext/URL.
		await expectConfigError(service.listWebhooks(LIMITED), 'auth.forbidden', 403);
		const listed = await service.listWebhooks(OWNER);
		expect(listed).toHaveLength(1);
		expect(JSON.stringify(listed)).not.toContain(TOKEN);
		expect(JSON.stringify(listed)).not.toContain(stored.urlEncrypted);

		// Validation rejects unknown events and invalid URLs without echoing the URL.
		await expectConfigError(
			service.updateWebhook(OWNER, created.id, { events: ['ban.exploded'] }),
			'discord.event_unknown',
			400
		);
		const badUrl = 'ftp://synthetic.invalid/secret-token-never-echo';
		const badUrlError = await expectConfigError(
			service.updateWebhook(OWNER, created.id, { url: badUrl }),
			'discord.webhook_url_invalid',
			400
		);
		expect(badUrlError.message).not.toContain('synthetic.invalid');
		expect(JSON.stringify(badUrlError.details ?? {})).not.toContain('synthetic.invalid');

		// Update rotates the URL (new ciphertext) and changes metadata.
		const rotatedUrl = serverUrl(server, 'synthetic-rotated-token-never-log-54321');
		const updated = await service.updateWebhook(OWNER, created.id, {
			name: 'Renamed webhook',
			enabled: false,
			events: ['comm.created'],
			url: rotatedUrl
		});
		expect(updated).toMatchObject({
			name: 'Renamed webhook',
			enabled: false,
			events: ['comm.created']
		});
		const [rotated] = await db
			.select()
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, created.id));
		expect(rotated.urlEncrypted).not.toBe(stored.urlEncrypted);
		expect(decryptWebhookUrl(rotated.urlEncrypted, ENV)).toBe(rotatedUrl);
		expect(rotated.urlHint).not.toContain(TOKEN);
		expect(rotated.urlHint).not.toContain('synthetic-rotated-token-never-log-54321');

		expect(JSON.stringify(await auditRows())).not.toContain(TOKEN);
		expect(JSON.stringify(await auditRows())).not.toContain('synthetic-rotated-token');
		expect(JSON.stringify(await auditRows())).not.toContain(server.url);

		await expectConfigError(service.deleteWebhook(LIMITED, created.id), 'auth.forbidden', 403);
		await service.deleteWebhook(OWNER, created.id);
		expect(await db.select().from(discordWebhooks)).toHaveLength(0);
		const actions = (await auditRows()).map((row) => row.action);
		expect(actions).toEqual(
			expect.arrayContaining([
				'discord.webhook.create',
				'discord.webhook.update',
				'discord.webhook.delete'
			])
		);
	});

	it('sends test notifications, logs sanitized delivery attempts, and never exposes the URL', async () => {
		const logger = new MemoryDiscordLogger();
		const service = makeService({ logger });
		const webhook = await createWebhook(service);

		await expectConfigError(service.testSend(LIMITED, webhook.id), 'auth.forbidden', 403);

		const sent = await service.testSend(OWNER, webhook.id);
		expect(sent).toMatchObject({ ok: true, status: 204, errorCode: null });
		expect(server.requests()).toHaveLength(1);
		const request = server.requests()[0];
		expect(request.method).toBe('POST');
		expect(request.path).toBe(`/api/webhooks/123456789/${TOKEN}`);
		expect(request.completed).toBe(true);
		const body = JSON.parse(request.body) as { embeds: Array<{ fields: Array<{ name: string; value: string }> }> };
		const fields = Object.fromEntries(body.embeds[0].fields.map((field) => [field.name, field.value]));
		expect(fields.Event).toBe('webhook.test');
		expect(fields.Webhook).toBe('Synthetic moderation webhook');
		expect(request.body).not.toContain(TOKEN);
		expect(request.body).not.toContain(server.url);

		const deliveries = await service.listDeliveries(OWNER, { webhookId: webhook.id });
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]).toMatchObject({
			eventType: 'webhook.test',
			status: 'delivered',
			attempts: 1,
			responseStatus: 204,
			lastError: null
		});
		expect(deliveries[0].lastAttemptAt?.getTime()).toBe(clock.now().getTime());
		expect(deliveries[0].deliveredAt?.getTime()).toBe(clock.now().getTime());

		server.setMode('error400');
		const failed = await service.testSend(OWNER, webhook.id);
		expect(failed).toMatchObject({ ok: false, status: 400, errorCode: 'http_400' });
		const afterFailure = await service.getDelivery(OWNER, failed.deliveryId);
		expect(afterFailure).toMatchObject({
			status: 'dead_letter',
			attempts: 1,
			responseStatus: 400,
			lastError: 'http_400'
		});

		const serializedLogs = JSON.stringify(logger.events);
		const serializedAudit = JSON.stringify(await auditRows());
		const serializedDeliveries = JSON.stringify(await service.listDeliveries(OWNER));
		for (const leaked of [TOKEN, server.url, 'synthetic-secret-token']) {
			expect(serializedLogs).not.toContain(leaked);
			expect(serializedAudit).not.toContain(leaked);
			expect(serializedDeliveries).not.toContain(leaked);
		}
	});

	it('fails closed when the encryption key is missing or invalid without persisting plaintext', async () => {
		const missingKeyService = makeService({ env: {} });
		const missing = await expectConfigError(
			missingKeyService.createWebhook(OWNER, {
				name: 'No key',
				url: serverUrl(server),
				events: ['ban.created']
			}),
			'discord.encryption_key_missing',
			500
		);
		expect(missing.message).not.toContain(server.url);
		expect(missing.message).not.toContain(TOKEN);
		expect(await db.select().from(discordWebhooks)).toHaveLength(0);
		expect(await db.select().from(discordDeliveries)).toHaveLength(0);

		const invalidKeyService = makeService({ env: { APP_ENCRYPTION_KEY: 'not-a-32-byte-key' } });
		const invalid = await expectConfigError(
			invalidKeyService.createWebhook(OWNER, {
				name: 'Bad key',
				url: serverUrl(server),
				events: ['ban.created']
			}),
			'discord.encryption_key_invalid',
			500
		);
		expect(invalid.message).not.toContain('not-a-32-byte-key');
		expect(await db.select().from(discordWebhooks)).toHaveLength(0);

		// A row encrypted with the real key cannot be delivered by a worker
		// without the key; it dead-letters with a sanitized code and no plaintext.
		const service = makeService();
		const webhook = await createWebhook(service, { events: ['ban.created'] });
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 12,
				playerName: 'Synthetic Player',
				reason: 'Synthetic reason',
				adminDisplay: 'Synthetic Admin',
				occurredAt: clock.now(),
				dedupeKey: 'missing-key-event'
			});
		});
		const logger = new MemoryDiscordLogger();
		const keylessWorker = makeWorker(logger, { env: {} });
		const summary = await keylessWorker.tick();
		expect(summary).toMatchObject({ processed: 1, delivered: 0, retried: 0, dead: 1 });
		const [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			webhookId: webhook.id,
			status: 'dead_letter',
			attempts: 1,
			lastError: 'discord.encryption_key_missing',
			responseStatus: null
		});
		expect(server.requests()).toHaveLength(0);
		expect(JSON.stringify(delivery)).not.toContain(server.url);
		expect(JSON.stringify(delivery)).not.toContain(TOKEN);
		expect(JSON.stringify(logger.events)).not.toContain(TOKEN);
	});

	it('inserts outbox rows in the same transaction as the mutation, dedupes, rolls back, and filters events', async () => {
		const service = makeService();
		const banWebhook = await createWebhook(service, { events: ['ban.created'] });
		const commWebhook = await createWebhook(service, {
			name: 'Comms webhook',
			events: ['comm.created']
		});
		const disabledWebhook = await createWebhook(service, {
			name: 'Disabled webhook',
			enabled: false,
			events: ['ban.created']
		});

		const observer = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: APPDB,
			timezone: 'Z'
		});
		const countDeliveries = async (): Promise<number> => {
			const [rows] = await observer.query<mysql.RowDataPacket[]>(
				'SELECT COUNT(*) AS n FROM discord_deliveries'
			);
			return Number(rows[0]?.n ?? 0);
		};

		try {
			const sensitive = {
				ip: '192.0.2.77',
				email: 'private-submitter@example.test',
				passwordHash: '$2y$10$synthetic-never-embedded-hash',
				notes: 'private note never embedded',
				webhookUrl: serverUrl(server)
			};
			const event: DiscordOutboxEventInput = {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 501,
				playerName: 'Synthetic Player',
				reason: 'Synthetic reason',
				durationSeconds: 3_600,
				isPermanent: false,
				endsAt: new Date(clock.nowMs() + 3_600_000),
				adminDisplay: 'Synthetic Admin',
				deepLink: 'https://bans.synthetic.test/bans/501',
				occurredAt: clock.now(),
				dedupeKey: 'ban-501-created',
				...sensitive
			};

			await db.transaction(async (tx) => {
				await tx.insert(bans).values({
					targetType: 'steam',
					steamId: '90000000000000501',
					playerName: 'Synthetic Player',
					reason: 'Synthetic reason',
					lengthSeconds: 3_600,
					isPermanent: false,
					endsAt: new Date(clock.nowMs() + 3_600_000),
					createdAt: clock.now(),
					updatedAt: clock.now()
				});
				await enqueueDiscordEvent(tx, event);
				// Uncommitted rows are invisible to other connections.
				expect(await countDeliveries()).toBe(0);
			});

			expect(await countDeliveries()).toBe(1);
			const rows = await db.select().from(discordDeliveries);
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				webhookId: banWebhook.id,
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 501,
				status: 'pending',
				attempts: 0
			});
			const payloadJson = JSON.stringify(rows[0].payload);
			for (const value of Object.values(sensitive)) {
				expect(payloadJson).not.toContain(value);
			}
			expect(payloadJson).toContain('Synthetic Player');
			expect(payloadJson).toContain('Synthetic reason');
			expect(payloadJson).toContain('https://bans.synthetic.test/bans/501');
			expect(payloadJson).toContain('Synthetic Admin');
			expect(rows[0].webhookId).not.toBe(disabledWebhook.id);

			// Re-enqueuing the same event id is idempotent (no duplicate row).
			await db.transaction(async (tx) => {
				await enqueueDiscordEvent(tx, event);
			});
			expect(await countDeliveries()).toBe(1);

			// A new event id for the same entity creates a fresh row only for
			// webhooks subscribed to the event (comm webhook is not).
			await db.transaction(async (tx) => {
				await enqueueDiscordEvent(tx, { ...event, dedupeKey: 'ban-501-updated' });
			});
			expect(await countDeliveries()).toBe(2);

			await db.transaction(async (tx) => {
				await enqueueDiscordEvent(tx, {
					eventType: 'comm.created',
					entityType: 'comm',
					entityId: 77,
					playerName: 'Comms Player',
					reason: 'Synthetic comms reason',
					adminDisplay: 'Synthetic Admin',
					occurredAt: clock.now(),
					dedupeKey: 'comm-77-created'
				});
			});
			const afterComm = await db.select().from(discordDeliveries);
			expect(afterComm).toHaveLength(3);
			const commRows = afterComm.filter((row) => row.eventType === 'comm.created');
			expect(commRows).toHaveLength(1);
			expect(commRows[0].webhookId).toBe(commWebhook.id);

			// Unsubscribed events and disabled webhooks produce no rows.
			await db.transaction(async (tx) => {
				await enqueueDiscordEvent(tx, {
					eventType: 'submission.created',
					entityType: 'submission',
					entityId: 9,
					playerName: 'Submission Player',
					reason: 'Synthetic submission reason',
					occurredAt: clock.now(),
					dedupeKey: 'submission-9-created'
				});
			});
			expect(await countDeliveries()).toBe(3);

			// A rolled-back mutation takes its outbox row with it.
			let rolledBack = false;
			try {
				await db.transaction(async (tx) => {
					await tx.insert(bans).values({
						targetType: 'steam',
						steamId: '90000000000000502',
						playerName: 'Rollback Player',
						reason: 'Synthetic rollback reason',
						lengthSeconds: 3_600,
						isPermanent: false,
						endsAt: new Date(clock.nowMs() + 3_600_000),
						createdAt: clock.now(),
						updatedAt: clock.now()
					});
					await enqueueDiscordEvent(tx, {
						...event,
						entityId: 502,
						dedupeKey: 'ban-502-created'
					});
					throw new Error('synthetic rollback');
				});
			} catch {
				rolledBack = true;
			}
			expect(rolledBack).toBe(true);
			expect(await countDeliveries()).toBe(3);
			const rolledBackBans = await db
				.select()
				.from(bans)
				.where(eq(bans.steamId, '90000000000000502'));
			expect(rolledBackBans).toHaveLength(0);
		} finally {
			await observer.end();
		}
	});

	it('commits a moderator ban while fake Discord is down, then retries 5xx with fake-clock backoff and delivers 204', async () => {
		const service = makeService();
		const webhook = await createWebhook(service, { events: ['ban.created'] });
		server.setMode('error500');

		await db.transaction(async (tx) => {
			await tx.insert(bans).values({
				targetType: 'steam',
				steamId: '90000000000000601',
				playerName: 'Down Discord Player',
				reason: 'Synthetic downtime reason',
				lengthSeconds: 7_776_000,
				isPermanent: false,
				endsAt: new Date(clock.nowMs() + 7_776_000_000),
				createdAt: clock.now(),
				updatedAt: clock.now()
			});
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 601,
				playerName: 'Down Discord Player',
				reason: 'Synthetic downtime reason',
				durationSeconds: 7_776_000,
				endsAt: new Date(clock.nowMs() + 7_776_000_000),
				adminDisplay: 'Synthetic Admin',
				deepLink: 'https://bans.synthetic.test/bans/601',
				occurredAt: clock.now(),
				dedupeKey: 'ban-601-created'
			});
		});
		// The moderation action is durable regardless of Discord being down.
		expect(await db.select().from(bans)).toHaveLength(1);

		const logger = new MemoryDiscordLogger();
		const worker = makeWorker(logger, { retryBaseMs: 30_000 });

		const first = await worker.tick();
		expect(first).toMatchObject({ processed: 1, delivered: 0, retried: 1, dead: 0 });
		let [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'pending',
			attempts: 1,
			responseStatus: 500,
			lastError: 'http_500',
			lockedBy: null,
			lockedUntil: null
		});
		expect(delivery.lastAttemptAt?.getTime()).toBe(clock.now().getTime());
		expect(delivery.nextAttemptAt?.getTime()).toBe(clock.now().getTime() + 30_000);
		expect(delivery.webhookId).toBe(webhook.id);
		expect(server.requests()).toHaveLength(1);

		// Not due before the backoff instant.
		clock.advance(29_999);
		expect(await worker.tick()).toMatchObject({ processed: 0, retried: 0 });
		expect(server.requests()).toHaveLength(1);

		// Discord recovers; the row becomes due exactly at the backoff instant.
		server.setMode('ok');
		clock.advance(1);
		const second = await worker.tick();
		expect(second).toMatchObject({ processed: 1, delivered: 1, retried: 0, dead: 0 });
		[delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'delivered',
			attempts: 2,
			responseStatus: 204,
			lastError: null
		});
		expect(delivery.deliveredAt?.getTime()).toBe(clock.now().getTime());
		expect(delivery.lastAttemptAt?.getTime()).toBe(clock.now().getTime());
		expect(server.requests()).toHaveLength(2);

		const secondBody = JSON.parse(server.requests()[1].body) as {
			embeds: Array<{ fields: Array<{ name: string; value: string }> }>;
		};
		const fields = Object.fromEntries(
			secondBody.embeds[0].fields.map((field) => [field.name, field.value])
		);
		expect(fields).toMatchObject({
			Event: 'ban.created',
			Reason: 'Synthetic downtime reason',
			Admin: 'Synthetic Admin',
			Link: 'https://bans.synthetic.test/bans/601'
		});
		expect(fields.Player).toContain('Down Discord Player');
		expect(fields.Expires).not.toBe('Not specified');
		expect(fields.Duration).toBe('90 days');
		expect(JSON.stringify(logger.events)).not.toContain(TOKEN);
		expect(JSON.stringify(logger.events)).not.toContain(server.url);
	});

	it('respects Discord 429 Retry-After before the next attempt', async () => {
		const service = makeService();
		await createWebhook(service, { events: ['ban.created'] });
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 701,
				playerName: 'Rate Limited Player',
				reason: 'Synthetic reason',
				occurredAt: clock.now(),
				dedupeKey: 'ban-701-created'
			});
		});
		server.setMode('rate_limit');
		const logger = new MemoryDiscordLogger();
		const worker = makeWorker(logger, { retryBaseMs: 30_000 });

		const first = await worker.tick();
		expect(first).toMatchObject({ processed: 1, retried: 1 });
		let [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'pending',
			attempts: 1,
			responseStatus: 429,
			lastError: 'rate_limited'
		});
		expect(delivery.nextAttemptAt?.getTime()).toBe(clock.now().getTime() + 3_000);

		// 429 does not burn the exponential backoff: it waits exactly Retry-After.
		clock.advance(2_999);
		expect((await worker.tick()).processed).toBe(0);
		server.setMode('ok');
		clock.advance(1);
		const second = await worker.tick();
		expect(second).toMatchObject({ processed: 1, delivered: 1 });
		[delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'delivered',
			attempts: 2,
			responseStatus: 204
		});
		expect(server.requests()).toHaveLength(2);
		expect(JSON.stringify(logger.events)).not.toContain(TOKEN);
	});

	it('aborts hung requests at the configured timeout (5s default) and retries', async () => {
		expect(DEFAULT_DISCORD_TIMEOUT_MS).toBe(5_000);
		const service = makeService();
		await createWebhook(service, { events: ['ban.created'] });
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 801,
				playerName: 'Timeout Player',
				reason: 'Synthetic timeout reason',
				occurredAt: clock.now(),
				dedupeKey: 'ban-801-created'
			});
		});
		server.setMode('timeout');
		const logger = new MemoryDiscordLogger();
		const worker = makeWorker(logger, { timeoutMs: 50, retryBaseMs: 1_000 });

		const first = await worker.tick();
		expect(first).toMatchObject({ processed: 1, retried: 1 });
		let [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'pending',
			attempts: 1,
			responseStatus: null,
			lastError: 'timeout'
		});
		expect(delivery.nextAttemptAt?.getTime()).toBe(clock.now().getTime() + 1_000);
		expect(server.requests()).toHaveLength(1);
		expect(logger.events.some((event) => event.errorCode === 'timeout')).toBe(true);

		server.setMode('ok');
		clock.advance(1_000);
		const second = await worker.tick();
		expect(second).toMatchObject({ processed: 1, delivered: 1 });
		[delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({ status: 'delivered', attempts: 2, responseStatus: 204 });
		expect(JSON.stringify(logger.events)).not.toContain(TOKEN);
	});

	it('dead-letters permanent 4xx responses and replays them successfully with an audit trail', async () => {
		const logger = new MemoryDiscordLogger();
		const service = makeService({ logger });
		const webhook = await createWebhook(service, { events: ['ban.created'] });
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 901,
				playerName: 'Bad Request Player',
				reason: 'Synthetic 400 reason',
				occurredAt: clock.now(),
				dedupeKey: 'ban-901-created'
			});
		});
		server.setMode('error400');
		const worker = makeWorker(logger);

		const first = await worker.tick();
		expect(first).toMatchObject({ processed: 1, dead: 1, retried: 0 });
		let [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			webhookId: webhook.id,
			status: 'dead_letter',
			attempts: 1,
			responseStatus: 400,
			lastError: 'http_400'
		});
		expect(server.requests()).toHaveLength(1);
		expect(JSON.stringify(logger.events)).not.toContain(TOKEN);
		expect(JSON.stringify(await auditRows())).not.toContain(server.url);

		// Dead-lettered rows are not retried automatically.
		clock.advanceHours(1);
		expect(await worker.tick()).toMatchObject({ processed: 0 });

		const dead = await service.listDeliveries(OWNER, { status: 'dead_letter' });
		expect(dead).toHaveLength(1);
		await expectConfigError(service.replayDelivery(LIMITED, delivery.id), 'auth.forbidden', 403);

		const replayed = await service.replayDelivery(OWNER, delivery.id);
		expect(replayed).toMatchObject({
			status: 'pending',
			attempts: 0,
			lastError: null,
			responseStatus: null,
			deliveredAt: null
		});
		expect(replayed.nextAttemptAt?.getTime()).toBe(clock.now().getTime());
		const replayAudit = (await auditRows()).find(
			(row) => row.action === 'discord.delivery.replay'
		);
		expect(replayAudit).toBeTruthy();
		expect(JSON.stringify(replayAudit)).not.toContain(TOKEN);

		server.setMode('ok');
		const second = await worker.tick();
		expect(second).toMatchObject({ processed: 1, delivered: 1 });
		[delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'delivered',
			attempts: 1,
			responseStatus: 204,
			lastError: null
		});
		expect(server.requests()).toHaveLength(2);

		await expectConfigError(
			service.replayDelivery(OWNER, delivery.id),
			'discord.delivery_not_replayable',
			400
		);
	});

	it('dead-letters after the max attempts budget', async () => {
		const service = makeService();
		await createWebhook(service, { events: ['ban.created'] });
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 1001,
				playerName: 'Max Attempts Player',
				reason: 'Synthetic max attempts reason',
				occurredAt: clock.now(),
				dedupeKey: 'ban-1001-created'
			});
		});
		server.setMode('error500');
		const logger = new MemoryDiscordLogger();
		const worker = makeWorker(logger, { maxAttempts: 3, retryBaseMs: 1_000 });

		expect(await worker.tick()).toMatchObject({ processed: 1, retried: 1 });
		clock.advance(1_000);
		expect(await worker.tick()).toMatchObject({ processed: 1, retried: 1 });
		clock.advance(2_000);
		expect(await worker.tick()).toMatchObject({ processed: 1, dead: 1 });

		const [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'dead_letter',
			attempts: 3,
			responseStatus: 500,
			lastError: 'http_500'
		});
		expect(server.requests()).toHaveLength(3);

		clock.advanceHours(2);
		expect((await worker.tick()).processed).toBe(0);
		expect(server.requests()).toHaveLength(3);
	});

	it('recovers an expired lease after worker restart and exposes start/tick for the server', async () => {
		const service = makeService();
		await createWebhook(service, { events: ['ban.created'] });
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 1101,
				playerName: 'Recovery Player',
				reason: 'Synthetic recovery reason',
				occurredAt: clock.now(),
				dedupeKey: 'ban-1101-created'
			});
		});

		const crashedLogger = new MemoryDiscordLogger();
		const workerA = makeWorker(crashedLogger, {
			workerId: 'worker-a-crashed',
			leaseMs: 10_000
		});
		const claimed = await workerA.claimDue(clock.now());
		expect(claimed).toHaveLength(1);
		let [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			lockedBy: 'worker-a-crashed',
			lockedUntil: new Date(clock.nowMs() + 10_000)
		});

		const workerB = makeWorker(new MemoryDiscordLogger(), {
			workerId: 'worker-b-restarted',
			leaseMs: 10_000
		});
		// The lease is still live: another worker must not steal the row.
		expect(await workerB.tick()).toMatchObject({ processed: 0, recovered: 0 });
		expect(server.requests()).toHaveLength(0);

		clock.advance(10_000);
		const recovered = await workerB.tick();
		expect(recovered).toMatchObject({ processed: 1, recovered: 1, delivered: 1 });
		[delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'delivered',
			attempts: 1,
			lockedBy: null,
			lockedUntil: null
		});
		expect(server.requests()).toHaveLength(1);

		// start()/stop() drive the scheduler without real timers; runtime cache
		// returns a per-db/env singleton for the custom server entrypoint.
		const scheduler = new ManualDiscordScheduler();
		const workerC = makeWorker(new MemoryDiscordLogger(), { scheduler });
		expect(workerC.getStats()).toMatchObject({ running: false, polls: 0 });
		workerC.start();
		expect(workerC.getStats().running).toBe(true);
		expect(scheduler.tasks).toHaveLength(1);
		expect(scheduler.tasks[0].cancelled).toBe(false);
		workerC.stop();
		expect(scheduler.tasks[0].cancelled).toBe(true);
		expect(workerC.getStats().running).toBe(false);

		resetRuntimeDiscordWorkersForTests();
		const runtimeA = getRuntimeDiscordWorker({ db, clock, env: ENV });
		const runtimeB = getRuntimeDiscordWorker({ db, clock, env: ENV });
		expect(runtimeA).toBe(runtimeB);
		expect(runtimeA.getStats().running).toBe(false);
		runtimeA.stop();
		resetRuntimeDiscordWorkersForTests();
	});

	it('bounds hostile Retry-After values and still advances attempts to dead-letter', async () => {
		const service = makeService();
		await createWebhook(service, { events: ['ban.created'] });
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, {
				eventType: 'ban.created',
				entityType: 'ban',
				entityId: 1150,
				playerName: 'Hostile Retry Player',
				reason: 'Synthetic hostile retry reason',
				occurredAt: clock.now(),
				dedupeKey: 'ban-1150-created'
			});
		});
		const retryHeaders = [
			'100000000000000',
			'not-a-number',
			'-5',
			new Date(Date.now() - 60_000).toUTCString()
		];
		const retryBodies = [
			'{"retry_after":100000000000000}',
			'{"retry_after":"soon"}',
			'{"retry_after":-3}',
			'{}'
		];
		let calls = 0;
		const fetchImpl = (async () => {
			const index = Math.min(calls, retryHeaders.length - 1);
			const header = retryHeaders[index];
			const body = retryBodies[index];
			calls += 1;
			return {
				status: 429,
				headers: {
					get: (name: string) => (name.toLowerCase() === 'retry-after' ? header : null)
				},
				text: async () => body
			};
		}) as unknown as DiscordFetch;
		const logger = new MemoryDiscordLogger();
		const worker = makeWorker(logger, { fetchImpl, maxAttempts: 4, retryBaseMs: 1_000 });
		const delays = [1_000, 2_000, 4_000];
		for (let attempt = 0; attempt < 4; attempt += 1) {
			if (attempt > 0) clock.advance(delays[attempt - 1]);
			const summary = await worker.tick();
			expect(summary).toMatchObject({
				processed: 1,
				retried: attempt < 3 ? 1 : 0,
				dead: attempt === 3 ? 1 : 0
			});
			const [delivery] = await db.select().from(discordDeliveries);
			expect(delivery.attempts).toBe(attempt + 1);
			expect(delivery.lockedBy).toBeNull();
			expect(delivery.lockedUntil).toBeNull();
			if (attempt < 3) {
				expect(delivery.status).toBe('pending');
				expect(delivery.nextAttemptAt?.getTime()).toBe(clock.nowMs() + delays[attempt]);
				expect(delivery.lastError).toBe('rate_limited');
			}
		}
		const [delivery] = await db.select().from(discordDeliveries);
		expect(delivery).toMatchObject({
			status: 'dead_letter',
			attempts: 4,
			responseStatus: 429,
			lastError: 'rate_limited',
			lockedBy: null,
			lockedUntil: null
		});
		expect(calls).toBe(4);
		expect(JSON.stringify(logger.events)).not.toContain('processing_error');
		// Once dead-lettered it is not claimed again.
		clock.advanceHours(2);
		expect((await worker.tick()).processed).toBe(0);
	});

	it('redacts IPv4/IPv6, quoted emails, bcrypt, and URL/path values from display fields end-to-end', async () => {
		const service = makeService();
		await createWebhook(service, { events: ['ban.created'] });
		const bcrypt = '$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De';
		const displayWebhookUrl = serverUrl(server, 'synthetic-display-secret-token-4411');
		const extra = { playerIdentity: 'STEAM_0:0:9000001199' };
		const event = {
			eventType: 'ban.created' as const,
			entityType: 'ban',
			entityId: 1199,
			playerName: `Safe Player ::1 ::abcd "foo bar"@example.com //discord.com/api/webhooks/9/body-token-secret ${bcrypt} 192.0.2.119 Player-192.0.2.55 leaker@example.test`,
			adminDisplay: `Safe Admin ::1 [::1] 2001:db8::1 ::ffff:192.0.2.1 ${displayWebhookUrl} 198.51.100.119 Admin_198.51.100.77 192.0.2.55-host`,
			reason: 'Synthetic display reason',
			occurredAt: clock.now(),
			dedupeKey: 'ban-1199-created',
			...extra
		};
		await db.transaction(async (tx) => {
			await enqueueDiscordEvent(tx, event as DiscordOutboxEventInput);
		});
		const logger = new MemoryDiscordLogger();
		const worker = makeWorker(logger);
		expect(await worker.tick()).toMatchObject({ processed: 1, delivered: 1 });
		const [delivery] = await db.select().from(discordDeliveries);
		const request = server.requests()[0];
		const serialized =
			JSON.stringify(delivery) +
			JSON.stringify(await auditRows()) +
			request.body +
			JSON.stringify(logger.events);
		const forbiddenValues = [
			'::1',
			'::abcd',
			'[::1]',
			'2001:db8::1',
			'::ffff:192.0.2.1',
			'"foo bar"@example.com',
			'foo bar',
			'example.com',
			'example.test',
			'//discord.com/api/webhooks/9/body-token-secret',
			'body-token-secret',
			'192.0.2.119',
			'Player-192.0.2.55',
			'198.51.100.119',
			'Admin_198.51.100.77',
			'192.0.2.55-host',
			'leaker@example.test',
			bcrypt,
			'synthetic-display-secret-token-4411',
			'STEAM_0:0:9000001199'
		];
		for (const forbidden of forbiddenValues) {
			expect(serialized, forbidden).not.toContain(forbidden);
			expect(JSON.stringify(delivery.payload), forbidden).not.toContain(forbidden);
		}
		const body = JSON.parse(request.body) as {
			embeds: Array<{ fields: Array<{ name: string; value: string }> }>;
		};
		const fields = Object.fromEntries(
			body.embeds[0].fields.map((field) => [field.name, field.value])
		);
		expect(fields.Player).toContain('Safe Player');
		expect(fields.Player).toContain('[redacted]');
		expect(fields.Admin).toContain('Safe Admin');
		expect(fields.Admin).toContain('[redacted]');
	});

	it('sanitizes webhook display names before persistence, model, embed, and audit', async () => {
		const logger = new MemoryDiscordLogger();
		const service = makeService({ logger });
		const rawName =
			'Hook http://127.0.0.1:18080/api/webhooks/123/name-url-secret 198.51.100.77 name@example.com';
		const created = await service.createWebhook(OWNER, {
			name: rawName,
			url: serverUrl(server),
			events: ['ban.created']
		});
		expect(created.name).toContain('Hook');
		expect(created.name).toContain('[redacted]');
		for (const forbidden of [
			'name-url-secret',
			'198.51.100.77',
			'name@example.com',
			'127.0.0.1:18080'
		]) {
			expect(JSON.stringify(created), forbidden).not.toContain(forbidden);
		}
		const [stored] = await db
			.select()
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, created.id));
		expect(stored.name).toBe(created.name);

		const sent = await service.testSend(OWNER, created.id);
		expect(sent.ok).toBe(true);
		const refreshed = await service.getWebhook(OWNER, created.id);
		expect(JSON.stringify(refreshed)).not.toContain('name-url-secret');
		const requestBody = server.requests()[0].body;
		for (const forbidden of [
			'name-url-secret',
			'198.51.100.77',
			'name@example.com'
		]) {
			expect(requestBody, forbidden).not.toContain(forbidden);
		}

		const updated = await service.updateWebhook(OWNER, created.id, {
			name: 'Renamed https://discord.com/api/webhooks/1/update-secret 203.0.113.5 updated@example.com'
		});
		expect(updated.name).toContain('Renamed');
		expect(updated.name).not.toContain('update-secret');
		expect(updated.name).not.toContain('203.0.113.5');
		expect(updated.name).not.toContain('updated@example.com');
		await service.deleteWebhook(OWNER, created.id);

		const serializedAudit = JSON.stringify(await auditRows());
		const serializedLogs = JSON.stringify(logger.events);
		for (const forbidden of [
			'name-url-secret',
			'198.51.100.77',
			'name@example.com',
			'127.0.0.1:18080',
			'update-secret',
			'203.0.113.5',
			'updated@example.com'
		]) {
			expect(serializedAudit, forbidden).not.toContain(forbidden);
			expect(serializedLogs, forbidden).not.toContain(forbidden);
		}
	});

	it('bounds url_hint for long valid URLs and rejects over-length URLs with a typed error', async () => {
		const service = makeService();
		const longToken = `long-${'z'.repeat(200)}`;
		const longUrl = `https://discord.com/api/webhooks/123456789/${longToken}`;
		const created = await createWebhook(service, { url: longUrl });
		expect(created.urlHint).toBeTruthy();
		expect((created.urlHint ?? '').length).toBeLessThanOrEqual(MAX_URL_HINT_LENGTH);
		expect(created.urlHint).not.toContain(longToken);
		const [stored] = await db
			.select()
			.from(discordWebhooks)
			.where(eq(discordWebhooks.id, created.id));
		expect((stored.urlHint ?? '').length).toBeLessThanOrEqual(64);
		expect(decryptWebhookUrl(stored.urlEncrypted, ENV)).toBe(longUrl);

		const longUrl2 = `http://127.0.0.1:${TEST_SERVICE_PORTS.fakeWebhook}/api/webhooks/123/${'w'.repeat(200)}`;
		const updated = await service.updateWebhook(OWNER, created.id, { url: longUrl2 });
		expect((updated.urlHint ?? '').length).toBeLessThanOrEqual(MAX_URL_HINT_LENGTH);
		expect(updated.urlHint).not.toContain('w'.repeat(200));

		const prefix = 'https://discord.com/api/webhooks/1/';
		const maxUrl = prefix + 'm'.repeat(2048 - prefix.length);
		expect(maxUrl.length).toBe(2048);
		const maxCreated = await createWebhook(service, { name: 'Max URL', url: maxUrl });
		expect((maxCreated.urlHint ?? '').length).toBeLessThanOrEqual(MAX_URL_HINT_LENGTH);
		expect(maxCreated.urlHint).not.toContain('m'.repeat(50));

		const before = (await db.select().from(discordWebhooks)).length;
		const overUrl = prefix + 'n'.repeat(2049 - prefix.length);
		const error = await expectConfigError(
			service.createWebhook(OWNER, {
				name: 'Over URL',
				url: overUrl,
				events: ['ban.created']
			}),
			'discord.webhook_url_invalid',
			400
		);
		expect(error.message).not.toContain(overUrl);
		expect((await db.select().from(discordWebhooks)).length).toBe(before);
	});

	it('emits no Discord outbox rows when importing the legacy fixture', async () => {
		const root = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'root',
			password: 'test-root-password',
			multipleStatements: true
		});
		const legacyUrl = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_SERVICE_PORTS.mariadb}/${LEGACY_TEST_DB}`;
		const targetUrl = `mysql://ozf_test:ozf_test_password@127.0.0.1:${TEST_SERVICE_PORTS.mariadb}/${IMPORT_DB}`;
		try {
			// Load the synthetic legacy fixture and create a fresh migrated target.
			await root.query(readLegacyFixture());
			await root.query(`DROP DATABASE IF EXISTS \`${IMPORT_DB}\``);
			await root.query(
				`CREATE DATABASE \`${IMPORT_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
			);
			await root.query(`GRANT ALL PRIVILEGES ON \`${IMPORT_DB}\`.* TO 'ozf_test'@'%'`);
			await root.query('FLUSH PRIVILEGES');

			execFileSync(process.execPath, ['scripts/migrate.ts'], {
				cwd: webDir,
				env: { ...process.env, DATABASE_URL: targetUrl },
				encoding: 'utf8',
				timeout: 60_000
			});
			const clockForImport = new FakeClock('2026-12-19T00:00:00.000Z');
			const result = await runLegacyImport({
				legacyDatabaseUrl: legacyUrl,
				targetDatabaseUrl: targetUrl,
				clock: clockForImport
			});
			expect(result.status).toBe('complete');

			const target = await mysql.createConnection({
				host: '127.0.0.1',
				port: TEST_SERVICE_PORTS.mariadb,
				user: 'ozf_test',
				password: 'ozf_test_password',
				database: IMPORT_DB,
				timezone: 'Z'
			});
			try {
				const [webhookRows] = await target.query<mysql.RowDataPacket[]>(
					'SELECT COUNT(*) AS n FROM discord_webhooks'
				);
				const [deliveryRows] = await target.query<mysql.RowDataPacket[]>(
					'SELECT COUNT(*) AS n FROM discord_deliveries'
				);
				expect(Number(webhookRows[0]?.n ?? 0)).toBe(0);
				expect(Number(deliveryRows[0]?.n ?? 0)).toBe(0);
			} finally {
				await target.end();
			}
		} finally {
			await root.query(`DROP DATABASE IF EXISTS \`${IMPORT_DB}\``);
			await root.end();
		}
	}, 30_000);
});
