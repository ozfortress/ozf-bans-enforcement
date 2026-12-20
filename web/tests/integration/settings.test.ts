import { fileURLToPath } from 'node:url';
import { asc, eq, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	SYSTEM_ACTOR,
	type Actor,
	type MutationOptions
} from '../../src/lib/server/audit';
import type { AppDatabase } from '../../src/lib/server/database';
import {
	admins,
	auditLog,
	banReasons,
	durationPresets,
	settings
} from '../../src/lib/server/db/schema';
import { ConfigError } from '../../src/lib/server/errors';
import {
	DEFAULT_BAN_REASON_LABELS,
	DEFAULT_DURATION_PRESETS
} from '../../src/lib/server/settings/defaults';
import {
	SettingsService,
	seedDefaultSettings,
	type SettingsServiceOptions
} from '../../src/lib/server/settings/service';
import {
	createBanReason,
	deleteBanReason,
	getBanReason,
	listActiveBanReasons,
	listBanReasons,
	reorderBanReasons,
	setBanReasonActive,
	updateBanReason
} from '../../src/lib/server/reasons/reasons';
import { importLegacyReasons } from '../../src/lib/server/reasons/legacy';
import { seedDefaultBanReasonsAndPresets } from '../../src/lib/server/reasons/seed';
import {
	computePresetEndsAt,
	createDurationPreset,
	deleteDurationPreset,
	getDurationPreset,
	listActiveDurationPresets,
	listDurationPresets,
	presetDurationDays,
	reorderDurationPresets,
	setDurationPresetActive,
	updateDurationPreset
} from '../../src/lib/server/reasons/presets';
import { parseLegacyCustomReasons } from '../../src/lib/server/reasons/legacy';
import { FakeClock } from '../helpers/clock';
import { SYNTHETIC_ADMIN_HASH } from '../helpers/factories';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';

const LEGACY_CUSTOM_REASONS =
	'a:8:{i:0;s:15:"3-Month OZF Ban";i:1;s:15:"6-Month OZF Ban";i:2;s:14:"1-Year OZF Ban";i:3;s:14:"2-Year OZF Ban";i:4;s:14:"3-Year OZF Ban";i:5;s:14:"4-Year OZF Ban";i:6;s:14:"5-Year OZF Ban";i:7;s:17:"Permanent OZF Ban";}';

const OWNER: Actor = { adminId: null, adminName: 'synthetic_owner', isOwner: true };
const SYNTHETIC_SMTP_PASSWORD = 'synthetic-smtp-pass-not-real';
const SYNTHETIC_STEAM_KEY = 'synthetic-steam-key-not-real';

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

describe.skipIf(!servicesEnabled)('settings, reasons, and duration presets', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	const clock = new FakeClock('2026-12-19T00:00:00.000Z');

	beforeAll(async () => {
		connection = await mysql.createConnection({
			host: '127.0.0.1',
			port: TEST_SERVICE_PORTS.mariadb,
			user: 'ozf_test',
			password: 'ozf_test_password',
			database: 'ozf_bans_test',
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
		await connection.end();
	});

	beforeEach(async () => {
		clock.set('2026-12-19T00:00:00.000Z');
		await db.delete(auditLog);
		await db.delete(banReasons);
		await db.delete(durationPresets);
		await db.delete(settings);
		await db.delete(admins).where(like(admins.username, 'synthetic_cfg_%'));
		await seedDefaultSettings(db);
		await seedDefaultBanReasonsAndPresets(db);
	});

	function service(overrides: Partial<SettingsServiceOptions> = {}) {
		return new SettingsService(db, { clock, env: {}, ...overrides });
	}

	function ownerOptions(extra: Partial<MutationOptions> = {}): MutationOptions {
		return { actor: OWNER, clock, ...extra };
	}

	async function rawSetting(key: string): Promise<string | undefined> {
		const [row] = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
		return row?.value;
	}

	async function auditRows() {
		return db.select().from(auditLog).orderBy(asc(auditLog.id));
	}

	async function insertSyntheticAdmin(username: string, capabilities: string[]) {
		const now = clock.now();
		const [result] = await db.insert(admins).values({
			username: `synthetic_cfg_${username}`,
			email: `synthetic-cfg-${username}@example.test`,
			passwordHash: SYNTHETIC_ADMIN_HASH,
			capabilities,
			isOwner: false,
			createdAt: now,
			updatedAt: now
		});
		return Number(result.insertId);
	}

	it('seeds defaults: site settings, flags, 8 legacy reasons, and 7 timed presets', async () => {
		const svc = service();
		const all = await svc.getAll();
		expect(all['site.title']).toBe('Ozfortress Bans');
		expect(all['site.timezone']).toBe('Australia/Sydney');
		expect(all['config.dateformat']).toBe('Y-m-d H:i');
		expect(all['dash.intro.title']).toBe('Ozfortress Ban List');
		expect(all['banlist.bansperpage']).toBe(100);
		expect(all['config.enablepubliccomments']).toBe(false);
		expect(all['config.enableprotest']).toBe(false);
		expect(all['config.enablesubmit']).toBe(false);
		expect(all['config.enablecomms']).toBe(true);
		expect(all['config.enablesteamlogin']).toBe(false);
		expect(all['banlist.hideplayerips']).toBe(true);
		expect(all['banlist.hideadminname']).toBe(false);
		expect(all['smtp.port']).toBe(587);
		expect(all['api.cache_ttl_seconds']).toBe(30);
		expect(all['api.rate_limit_per_minute']).toBe(600);
		expect(all['steam.api_key']).toBe('');

		const publicSettings = await svc.getPublicSettings();
		expect(publicSettings.title).toBe('Ozfortress Bans');
		expect(publicSettings.timezone).toBe('Australia/Sydney');
		expect(publicSettings.pagination).toBe(100);
		expect(publicSettings.featureFlags.publicComments).toBe(false);
		expect(publicSettings.featureFlags.protests).toBe(false);
		expect(publicSettings.featureFlags.submissions).toBe(false);
		expect(publicSettings.featureFlags.comms).toBe(true);

		const reasons = await listBanReasons(db);
		expect(reasons.map((row) => row.label)).toEqual([...DEFAULT_BAN_REASON_LABELS]);
		expect(reasons).toHaveLength(8);
		expect(reasons.every((row) => row.isActive)).toBe(true);
		expect(reasons.map((row) => row.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

		const presets = await listDurationPresets(db);
		expect(presets.map((row) => [row.name, row.label, row.lengthSeconds])).toEqual(
			DEFAULT_DURATION_PRESETS.map((preset) => [preset.name, preset.label, preset.lengthSeconds])
		);
		expect(presets).toHaveLength(7);
		expect(presets.some((row) => row.name.toLowerCase() === 'permanent')).toBe(false);
	});

	it('rejects invalid settings: timezone, email, blank title, boolean, range, unknown key', async () => {
		const svc = service();
		await expectConfigError(
			svc.update(OWNER, { 'site.timezone': 'Mars/Olympus' }),
			'validation.invalid_timezone',
			400
		);
		await expectConfigError(
			svc.update(OWNER, { 'config.mail.from_email': 'not-an-email' }),
			'validation.invalid_email',
			400
		);
		await expectConfigError(svc.update(OWNER, { 'site.title': '   ' }), 'validation.required', 400);
		await expectConfigError(
			svc.update(OWNER, { 'config.enableprotest': 'maybe' }),
			'validation.invalid_boolean',
			400
		);
		await expectConfigError(
			svc.update(OWNER, { 'banlist.bansperpage': 0 }),
			'validation.invalid_range',
			400
		);
		await expectConfigError(
			svc.update(OWNER, { 'site.nonexistent': 'x' }),
			'settings.unknown_key',
			400
		);
		// Validation failures before any write leave defaults and no audit rows.
		expect((await svc.getAll())['site.title']).toBe('Ozfortress Bans');
		expect(await auditRows()).toHaveLength(0);
	});

	it('rejects malformed settings patches with typed errors and no writes', async () => {
		const svc = service();
		const malformed: Array<[unknown, string]> = [
			[null, 'validation.invalid_input'],
			[undefined, 'validation.invalid_input'],
			[['site.title'], 'validation.invalid_input'],
			['site.title=Hijacked', 'validation.invalid_input'],
			[42, 'validation.invalid_input'],
			[{ 'site.title': { nested: 'x' } }, 'validation.invalid_type'],
			[{ 'config.enableprotest': ['true'] }, 'validation.invalid_boolean'],
			[{ 'banlist.bansperpage': { value: 10 } }, 'validation.invalid_integer'],
			[{ 'site.timezone': { zone: 'UTC' } }, 'validation.invalid_timezone']
		];
		for (const [patch, code] of malformed) {
			const error = await expectConfigError(svc.update(OWNER, patch), code, 400);
			expect(error.code).toBe(code);
		}
		expect((await svc.getAll())['site.title']).toBe('Ozfortress Bans');
		expect((await svc.getAll())['config.enableprotest']).toBe(false);
		expect((await svc.getAll())['banlist.bansperpage']).toBe(100);
		expect(await auditRows()).toHaveLength(0);
	});

	it('denies and audits unauthorized malformed settings patches without raw TypeErrors', async () => {
		const viewerId = await insertSyntheticAdmin('malformed_viewer', ['ban.view']);
		const viewer: Actor = {
			adminId: viewerId,
			adminName: 'synthetic_cfg_malformed_viewer',
			capabilities: ['ban.view']
		};
		const svc = service();
		const cases: Array<{ patch: unknown; keys: string[] }> = [
			{ patch: null, keys: [] },
			{ patch: undefined, keys: [] },
			{ patch: ['site.title'], keys: [] },
			{ patch: 'site.title=Hijacked', keys: [] },
			{ patch: { 'site.title': { nested: 'x' } }, keys: ['site.title'] }
		];
		for (const { patch } of cases) {
			await expectConfigError(svc.update(viewer, patch), 'auth.forbidden', 403);
		}
		expect((await svc.getAll())['site.title']).toBe('Ozfortress Bans');

		const audits = await auditRows();
		expect(audits).toHaveLength(cases.length);
		expect(audits.every((row) => row.action === 'settings.update.denied')).toBe(true);
		expect(audits.every((row) => row.severity === 'security')).toBe(true);
		expect(audits.every((row) => row.actorAdminId === viewerId)).toBe(true);
		for (let index = 0; index < cases.length; index += 1) {
			expect(audits[index].metadata).toMatchObject({
				keys: cases[index].keys,
				requiredCapability: 'settings.manage'
			});
		}
		// The malformed payload never reaches audit metadata or messages.
		expect(JSON.stringify(audits)).not.toContain('Hijacked');
		expect(JSON.stringify(audits)).not.toContain('nested');

		// An injected authorizer still runs before malformed-input validation.
		const events: string[] = [];
		const denied = service({
			audit: (event) => {
				events.push(event.action);
			},
			authorize: () => false
		});
		await expectConfigError(denied.update(OWNER, undefined), 'auth.forbidden', 403);
		expect(events).toEqual(['settings.update.denied']);
	});

	it('validates reason labels and duration presets (blank, duplicate, zero/negative)', async () => {
		await expectConfigError(
			createBanReason(db, { label: '   ' }, ownerOptions()),
			'validation.required',
			400
		);
		const created = await createBanReason(
			db,
			{ label: 'Cheating', description: 'Verified cheat evidence' },
			ownerOptions()
		);
		expect(created.isActive).toBe(true);
		await expectConfigError(
			createBanReason(db, { label: 'cheating' }, ownerOptions()),
			'reason.duplicate_label',
			409
		);
		// Explicit update-to-duplicate is rejected too.
		const second = await createBanReason(db, { label: 'Other' }, ownerOptions());
		await expectConfigError(
			updateBanReason(db, second.id, { label: 'cheating' }, ownerOptions()),
			'reason.duplicate_label',
			409
		);

		await expectConfigError(
			createDurationPreset(
				db,
				{ name: '0d', label: 'Zero days', lengthSeconds: 0 },
				ownerOptions()
			),
			'validation.invalid_duration',
			400
		);
		await expectConfigError(
			createDurationPreset(
				db,
				{ name: 'neg', label: 'Negative', lengthSeconds: -60 },
				ownerOptions()
			),
			'validation.invalid_duration',
			400
		);
		await expectConfigError(
			createDurationPreset(
				db,
				{ name: 'bad', label: 'Bad', lengthSeconds: 'abc' },
				ownerOptions()
			),
			'validation.invalid_duration',
			400
		);
		await expectConfigError(
			createDurationPreset(db, { name: '   ', label: 'Blank name', lengthSeconds: 60 }, ownerOptions()),
			'validation.required',
			400
		);
		await expectConfigError(
			createDurationPreset(db, { name: '14d', label: '   ', lengthSeconds: 60 }, ownerOptions()),
			'validation.required',
			400
		);

		const custom = await createDurationPreset(
			db,
			{ name: '14d', label: '14 days', lengthSeconds: 1_209_600 },
			ownerOptions()
		);
		expect(custom.lengthSeconds).toBe(1_209_600);
		await expectConfigError(
			createDurationPreset(
				db,
				{ name: '14d', label: 'Fortnight', lengthSeconds: 1_209_600 },
				ownerOptions()
			),
			'preset.duplicate_name',
			409
		);
		await expectConfigError(
			createDurationPreset(
				db,
				{ name: '14d-alt', label: '14 days', lengthSeconds: 1_209_600 },
				ownerOptions()
			),
			'preset.duplicate_label',
			409
		);
	});

	it('creates, updates, reorders, deactivates, and deletes reasons with audit rows', async () => {
		const created = await createBanReason(
			db,
			{ label: 'Cheating', description: 'Verified cheat evidence' },
			ownerOptions()
		);
		expect(created.position).toBe(9);
		expect(created.description).toBe('Verified cheat evidence');

		const updated = await updateBanReason(
			db,
			created.id,
			{ label: 'Cheating (verified)', description: 'Reviewed demo' },
			ownerOptions()
		);
		expect(updated.label).toBe('Cheating (verified)');
		expect(updated.description).toBe('Reviewed demo');

		const before = await listBanReasons(db);
		const reorderedIds = [created.id, ...before.filter((row) => row.id !== created.id).map((row) => row.id)];
		const reordered = await reorderBanReasons(db, reorderedIds, ownerOptions());
		expect(reordered.map((row) => row.id)).toEqual(reorderedIds);
		expect(reordered.map((row) => row.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

		await expectConfigError(
			reorderBanReasons(db, [created.id], ownerOptions()),
			'validation.invalid_order',
			400
		);

		const deactivated = await setBanReasonActive(db, created.id, false, ownerOptions());
		expect(deactivated.isActive).toBe(false);
		const active = await listActiveBanReasons(db);
		expect(active.map((row) => row.id)).not.toContain(created.id);
		expect((await listBanReasons(db)).map((row) => row.id)).toContain(created.id);
		expect((await getBanReason(db, created.id))?.isActive).toBe(false);

		const deleted = await deleteBanReason(db, created.id, ownerOptions());
		expect(deleted).toBeUndefined();
		expect(await getBanReason(db, created.id)).toBeNull();
		await expectConfigError(
			deleteBanReason(db, created.id, ownerOptions()),
			'reason.not_found',
			404
		);

		const audits = await auditRows();
		const actions = audits.map((row) => row.action);
		expect(actions).toEqual([
			'reason.create',
			'reason.update',
			'reason.reorder',
			'reason.deactivate',
			'reason.delete'
		]);
		expect(audits[0].entityType).toBe('ban_reason');
		expect(audits[0].entityId).toBe(created.id);
		expect(audits[0].actorName).toBe('synthetic_owner');
		expect(audits[0].severity).toBe('info');
	});

	it('creates, updates, reorders, deactivates, and deletes presets; preset maths is exact', async () => {
		const seeded = await listDurationPresets(db);
		expect(seeded.map((row) => [row.name, row.lengthSeconds])).toEqual([
			['3m', 7_776_000],
			['6m', 15_552_000],
			['1y', 31_104_000],
			['2y', 62_208_000],
			['3y', 93_312_000],
			['4y', 124_416_000],
			['5y', 155_520_000]
		]);
		for (const preset of seeded) {
			expect(presetDurationDays(preset.lengthSeconds)).toBeGreaterThan(0);
		}
		// 3m is 90 days, 1y is 360 days (30-day months, 360-day years).
		expect(seeded.find((row) => row.name === '3m')?.lengthSeconds).toBe(90 * 86_400);
		expect(seeded.find((row) => row.name === '1y')?.lengthSeconds).toBe(360 * 86_400);
		expect(
			computePresetEndsAt(7_776_000, clock.now()).toISOString()
		).toBe('2027-03-19T00:00:00.000Z');
		expect(
			computePresetEndsAt(31_104_000, clock.now()).toISOString()
		).toBe('2027-12-14T00:00:00.000Z');

		const created = await createDurationPreset(
			db,
			{ name: '14d', label: '14 days', lengthSeconds: 1_209_600 },
			ownerOptions()
		);
		expect(created.position).toBe(8);
		expect(
			computePresetEndsAt(created.lengthSeconds, clock.now()).toISOString()
		).toBe('2027-01-02T00:00:00.000Z');

		const updated = await updateDurationPreset(
			db,
			created.id,
			{ label: 'Two weeks', lengthSeconds: 1_209_601 },
			ownerOptions()
		);
		expect(updated.label).toBe('Two weeks');
		expect(updated.lengthSeconds).toBe(1_209_601);
		await expectConfigError(
			updateDurationPreset(db, created.id, { lengthSeconds: 0 }, ownerOptions()),
			'validation.invalid_duration',
			400
		);

		const idsBefore = (await listDurationPresets(db)).map((row) => row.id);
		const reorderedIds = [created.id, ...idsBefore.filter((id) => id !== created.id)];
		const reordered = await reorderDurationPresets(db, reorderedIds, ownerOptions());
		expect(reordered.map((row) => row.id)).toEqual(reorderedIds);
		expect(reordered[0].position).toBe(1);

		const deactivated = await setDurationPresetActive(db, created.id, false, ownerOptions());
		expect(deactivated.isActive).toBe(false);
		expect((await listActiveDurationPresets(db)).map((row) => row.id)).not.toContain(created.id);
		expect((await listDurationPresets(db)).map((row) => row.id)).toContain(created.id);
		expect((await getDurationPreset(db, created.id))?.isActive).toBe(false);

		await deleteDurationPreset(db, created.id, ownerOptions());
		expect(await getDurationPreset(db, created.id)).toBeNull();

		const audits = await auditRows();
		expect(audits.map((row) => row.action)).toEqual([
			'preset.create',
			'preset.update',
			'preset.reorder',
			'preset.deactivate',
			'preset.delete'
		]);
		expect(audits.every((row) => row.entityType === 'duration_preset')).toBe(true);
	});

	it('writes audit rows for settings updates and never audits secret values', async () => {
		const svc = service();
		const updated = await svc.update(OWNER, {
			'site.title': 'OZF Bans',
			'config.enableprotest': true,
			'smtp.host': 'smtp.example.test',
			'smtp.pass': SYNTHETIC_SMTP_PASSWORD
		});
		expect(updated.map((entry) => entry.key)).toEqual([
			'site.title',
			'config.enableprotest',
			'smtp.host',
			'smtp.pass'
		]);
		const entries = await svc.getAdminSettings();
		const passwordEntry = entries.find((entry) => entry.key === 'smtp.pass');
		expect(passwordEntry).toMatchObject({
			isSecret: true,
			hasValue: true,
			value: '********',
			source: 'db'
		});
		expect(JSON.stringify(entries)).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		expect(JSON.stringify(await svc.getAll())).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		expect(await svc.getSecret('smtp.pass')).toBe(SYNTHETIC_SMTP_PASSWORD);

		const audits = await auditRows();
		expect(audits.map((row) => row.action)).toEqual([
			'settings.update',
			'settings.update',
			'settings.update',
			'settings.update'
		]);
		const secretAudit = audits.find((row) => row.metadata?.key === 'smtp.pass');
		expect(secretAudit?.metadata).toEqual({ key: 'smtp.pass', redacted: true });
		expect(JSON.stringify(audits)).not.toContain(SYNTHETIC_SMTP_PASSWORD);
		// Aliases are kept in sync for legacy rows.
		expect(await rawSetting('template.title')).toBe('OZF Bans');
	});

	it('calls an injected audit callback instead of writing audit rows', async () => {
		const events: Array<{ action: string; entityId: number | null; message: string }> = [];
		const created = await createBanReason(
			db,
			{ label: 'Callback Audit' },
			ownerOptions({
				audit: (event) => {
					events.push({
						action: event.action,
						entityId: event.entityId,
						message: event.message
					});
				}
			})
		);
		expect(events).toEqual([
			{
				action: 'reason.create',
				entityId: created.id,
				message: 'Created ban reason Callback Audit'
			}
		]);
		expect(await auditRows()).toHaveLength(0);
	});

	it('denies unauthorized writes with auth.forbidden and an audited security event', async () => {
		const viewerId = await insertSyntheticAdmin('viewer', ['ban.view']);
		const viewer: Actor = {
			adminId: viewerId,
			adminName: 'synthetic_cfg_viewer',
			capabilities: ['ban.view']
		};
		const viewerOptions: MutationOptions = { actor: viewer, clock };
		const svc = service();

		await expectConfigError(
			svc.update(viewer, { 'site.title': 'Hijacked' }),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			createBanReason(db, { label: 'Unauthorized reason' }, viewerOptions),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			createDurationPreset(
				db,
				{ name: 'unauth', label: 'Unauthorized preset', lengthSeconds: 60 },
				viewerOptions
			),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			reorderBanReasons(db, [1], viewerOptions),
			'auth.forbidden',
			403
		);

		// Nothing changed.
		expect((await svc.getAll())['site.title']).toBe('Ozfortress Bans');
		expect((await listBanReasons(db)).some((row) => row.label === 'Unauthorized reason')).toBe(
			false
		);
		expect((await listDurationPresets(db)).some((row) => row.name === 'unauth')).toBe(false);

		const audits = await auditRows();
		expect(audits.length).toBeGreaterThanOrEqual(4);
		expect(audits.every((row) => row.severity === 'security')).toBe(true);
		expect(audits.every((row) => row.actorAdminId === viewerId)).toBe(true);
		expect(audits.every((row) => (row.action ?? '').endsWith('.denied'))).toBe(true);
		expect(audits.map((row) => row.action)).toEqual([
			'settings.update.denied',
			'reason.create.denied',
			'preset.create.denied',
			'reason.reorder.denied'
		]);
		expect(audits[0].metadata).toMatchObject({ requiredCapability: 'settings.manage' });

		// An injected authorizer callback can allow a caller without capabilities.
		const allowed = await createBanReason(
			db,
			{ label: 'Authorized via callback' },
			{
				actor: { adminId: viewerId, adminName: 'synthetic_cfg_viewer' },
				clock,
				authorize: (actor, capability) =>
					actor.adminId === viewerId && capability === 'settings.manage'
			}
		);
		expect(allowed.label).toBe('Authorized via callback');
	});

	it('honors feature flags for public comments, protests, submissions, comms, and Steam helpers', async () => {
		const svc = service();
		const defaults = await svc.getFeatureState();
		expect(defaults).toMatchObject({
			publicComments: false,
			protests: false,
			submissions: false,
			comms: true,
			steamLogin: false,
			steamApiKeyConfigured: false,
			steamGroupBanAvailable: false,
			smtpConfigured: false
		});
		await expectConfigError(svc.assertFeatureEnabled('protests'), 'feature.disabled', 403);
		await expectConfigError(svc.assertFeatureEnabled('publicComments'), 'feature.disabled', 403);
		await expectConfigError(svc.assertFeatureEnabled('submissions'), 'feature.disabled', 403);
		await svc.assertFeatureEnabled('comms');

		await svc.update(OWNER, {
			'config.enableprotest': true,
			'config.enablepubliccomments': '1',
			'config.enablegroupbanning': true,
			'steam.api_key': SYNTHETIC_STEAM_KEY,
			'smtp.host': 'smtp.example.test'
		});
		const enabled = await svc.getFeatureState();
		expect(enabled).toMatchObject({
			publicComments: true,
			protests: true,
			groupBanning: true,
			steamApiKeyConfigured: true,
			steamGroupBanAvailable: true,
			steamFriendBanAvailable: false,
			smtpConfigured: true
		});
		await svc.assertFeatureEnabled('protests');
		await svc.assertFeatureEnabled('publicComments');
		await svc.assertFeatureEnabled('steamGroupBan');
		await expectConfigError(svc.assertFeatureEnabled('steamFriendBan'), 'feature.disabled', 403);
		await svc.assertFeatureEnabled('smtp');

		const publicSettings = await svc.getPublicSettings();
		expect(publicSettings.featureFlags.protests).toBe(true);
		expect(publicSettings.featureFlags.publicComments).toBe(true);
		expect(JSON.stringify(publicSettings)).not.toContain(SYNTHETIC_STEAM_KEY);
	});

	it('preserves imported legacy flags and alias rows, and admin can enable previously disabled features', async () => {
		// Simulate the importer writing legacy rows verbatim: template.title,
		// config.timezone, and disabled protest/comments flags.
		await db
			.update(settings)
			.set({ value: 'OZF Bans (Legacy)' })
			.where(eq(settings.key, 'template.title'));
		await db
			.update(settings)
			.set({ value: 'Australia/Perth' })
			.where(eq(settings.key, 'config.timezone'));
		await db
			.update(settings)
			.set({ value: '1' })
			.where(eq(settings.key, 'config.enablesubmit'));

		const svc = service();
		expect((await svc.getAll())['site.title']).toBe('OZF Bans (Legacy)');
		expect((await svc.getAll())['site.timezone']).toBe('Australia/Perth');
		expect((await svc.getAll())['config.enablesubmit']).toBe(true);
		expect((await svc.getPublicSettings()).title).toBe('OZF Bans (Legacy)');
		expect((await svc.getPublicSettings()).timezone).toBe('Australia/Perth');

		// Admin saves canonical keys; both canonical and legacy alias rows update.
		await svc.update(OWNER, { 'site.title': 'OZF Bans', 'site.timezone': 'Australia/Sydney' });
		expect(await rawSetting('site.title')).toBe('OZF Bans');
		expect(await rawSetting('template.title')).toBe('OZF Bans');
		expect(await rawSetting('site.timezone')).toBe('Australia/Sydney');
		expect(await rawSetting('config.timezone')).toBe('Australia/Sydney');

		// Enabling imported-disabled features takes effect for gates.
		await expectConfigError(svc.assertFeatureEnabled('protests'), 'feature.disabled', 403);
		await svc.update(OWNER, { 'config.enableprotest': true });
		await svc.assertFeatureEnabled('protests');
	});

	it('imports legacy PHP-serialized reasons and derived presets idempotently, preserving custom rows', async () => {
		// Start without defaults to prove import creates them.
		await db.delete(banReasons);
		await db.delete(durationPresets);
		await db.delete(auditLog);

		const labels = parseLegacyCustomReasons(LEGACY_CUSTOM_REASONS);
		expect(labels).toHaveLength(8);

		const first = await importLegacyReasons(db, LEGACY_CUSTOM_REASONS, {
			actor: SYSTEM_ACTOR,
			clock
		});
		expect(first.labels).toEqual([...DEFAULT_BAN_REASON_LABELS]);
		expect(first.reasonsCreated).toBe(8);
		expect(first.presetsCreated).toBe(7);
		expect(first.reasons.map((row) => row.label)).toEqual([...DEFAULT_BAN_REASON_LABELS]);
		expect(first.reasons.every((row) => row.isActive)).toBe(true);
		expect(first.presets.map((row) => [row.name, row.lengthSeconds])).toEqual([
			['3m', 7_776_000],
			['6m', 15_552_000],
			['1y', 31_104_000],
			['2y', 62_208_000],
			['3y', 93_312_000],
			['4y', 124_416_000],
			['5y', 155_520_000]
		]);
		expect(first.presets.some((row) => row.name.toLowerCase() === 'permanent')).toBe(false);
		expect(first.reasons.find((row) => row.label === 'Permanent OZF Ban')).toBeTruthy();

		// Rerun is a no-op and writes no new audit row.
		const auditCountAfterFirst = (await auditRows()).length;
		const second = await importLegacyReasons(db, LEGACY_CUSTOM_REASONS, {
			actor: SYSTEM_ACTOR,
			clock
		});
		expect(second.reasonsCreated).toBe(0);
		expect(second.presetsCreated).toBe(0);
		expect(second.reasons).toHaveLength(8);
		expect(second.presets).toHaveLength(7);
		expect((await auditRows()).length).toBe(auditCountAfterFirst);

		// A custom reason created before an import is preserved; legacy labels append.
		await db.delete(banReasons);
		await db.delete(durationPresets);
		await db.delete(auditLog);
		const custom = await createBanReason(db, { label: 'Cheating' }, ownerOptions());
		const third = await importLegacyReasons(db, LEGACY_CUSTOM_REASONS, {
			actor: SYSTEM_ACTOR,
			clock
		});
		expect(third.reasonsCreated).toBe(8);
		expect(third.presetsCreated).toBe(7);
		const reasons = await listBanReasons(db);
		expect(reasons[0].id).toBe(custom.id);
		expect(reasons[0].label).toBe('Cheating');
		expect(reasons.slice(1).map((row) => row.label)).toEqual([...DEFAULT_BAN_REASON_LABELS]);
		expect(reasons.map((row) => row.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

		await expectConfigError(
			importLegacyReasons(db, 'not-php-serialized', { actor: SYSTEM_ACTOR, clock }),
			'validation.invalid_legacy_reasons',
			400
		);
	});

	it('applies environment overrides with precedence over database values and validates them', async () => {
		const base = service();
		await base.update(OWNER, {
			'site.title': 'Database Title',
			'api.cache_ttl_seconds': 30,
			'api.rate_limit_per_minute': 600,
			'smtp.host': 'smtp.db.example.test',
			'smtp.pass': SYNTHETIC_SMTP_PASSWORD,
			'steam.api_key': SYNTHETIC_STEAM_KEY,
			'config.enablegroupbanning': true
		});

		const env = {
			SITE_TITLE: 'Environment Title',
			SITE_TIMEZONE: 'UTC',
			SMTP_HOST: 'smtp.env.example.test',
			SMTP_PORT: '2525',
			SMTP_PASSWORD: 'env-smtp-pass-secret',
			SMTP_FROM: 'noreply@example.test',
			STEAM_API_KEY: 'env-steam-key-secret',
			API_CACHE_TTL_SECONDS: '45',
			API_RATE_LIMIT_PER_MINUTE: '120'
		};
		const overridden = service({ env });

		expect(await overridden.get('site.title')).toBe('Environment Title');
		expect(await overridden.get('site.timezone')).toBe('UTC');
		expect(await overridden.get('api.cache_ttl_seconds')).toBe(45);
		expect(await overridden.get('api.rate_limit_per_minute')).toBe(120);
		expect(await overridden.get('smtp.port')).toBe(2525);
		expect(await overridden.get('config.mail.from_email')).toBe('noreply@example.test');
		expect(await overridden.getSecret('smtp.pass')).toBe('env-smtp-pass-secret');
		expect(await overridden.getSecret('steam.api_key')).toBe('env-steam-key-secret');

		const adminEntries = await overridden.getAdminSettings();
		const titleEntry = adminEntries.find((entry) => entry.key === 'site.title');
		expect(titleEntry).toMatchObject({
			value: 'Environment Title',
			source: 'env',
			overriddenByEnv: true,
			envVar: 'SITE_TITLE'
		});
		const portEntry = adminEntries.find((entry) => entry.key === 'smtp.port');
		expect(portEntry).toMatchObject({ value: 2525, source: 'env', envVar: 'SMTP_PORT' });
		const passEntry = adminEntries.find((entry) => entry.key === 'smtp.pass');
		expect(passEntry).toMatchObject({
			isSecret: true,
			hasValue: true,
			value: '********',
			source: 'env',
			envVar: 'SMTP_PASSWORD'
		});
		expect(JSON.stringify(adminEntries)).not.toContain('env-smtp-pass-secret');
		expect(JSON.stringify(adminEntries)).not.toContain('env-steam-key-secret');

		const publicSettings = await overridden.getPublicSettings();
		expect(publicSettings.title).toBe('Environment Title');
		expect(publicSettings.timezone).toBe('UTC');

		const envState = await overridden.getFeatureState();
		expect(envState.steamApiKeyConfigured).toBe(true);
		expect(envState.steamGroupBanAvailable).toBe(true);
		expect(envState.smtpConfigured).toBe(true);

		// Writing through the service still updates the DB, but env keeps precedence.
		await overridden.update(OWNER, { 'api.cache_ttl_seconds': 99 });
		expect(await rawSetting('api.cache_ttl_seconds')).toBe('99');
		expect(await overridden.get('api.cache_ttl_seconds')).toBe(45);
		const afterUpdateEntry = (await overridden.getAdminSettings()).find(
			(entry) => entry.key === 'api.cache_ttl_seconds'
		);
		expect(afterUpdateEntry).toMatchObject({ value: 45, source: 'env' });

		// Empty env values are ignored (falls back to DB/default).
		const emptyEnv = service({ env: { SITE_TITLE: '', SMTP_HOST: '' } });
		expect(await emptyEnv.get('site.title')).toBe('Database Title');
		expect(await emptyEnv.get('smtp.host')).toBe('smtp.db.example.test');

		// Invalid env overrides fail with a safe typed error and never echo the value.
		const invalidSecretValue = 'not-a-port-secret-value';
		const invalid = service({ env: { SMTP_PORT: invalidSecretValue } });
		const error = await expectConfigError(
			Promise.resolve().then(() => invalid.get('smtp.port')),
			'settings.invalid_env_override',
			500
		);
		expect(error.message).not.toContain(invalidSecretValue);
		await expectConfigError(
			service({ env: { API_CACHE_TTL_SECONDS: 'not-a-number' } }).get('api.cache_ttl_seconds'),
			'settings.invalid_env_override',
			500
		);
		await expectConfigError(
			service({ env: { SITE_TIMEZONE: 'Bad/Zone' } }).get('site.timezone'),
			'settings.invalid_env_override',
			500
		);
	});
});
