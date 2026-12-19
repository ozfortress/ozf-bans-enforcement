import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../src/lib/server/audit';
import type { AppDatabase } from '../../src/lib/server/database';
import { admins, auditLog, demos, submissions } from '../../src/lib/server/db/schema';
import { ConfigError } from '../../src/lib/server/errors';
import {
	DEFAULT_MAX_UPLOAD_BYTES,
	UploadService,
	generateStorageKey,
	type UploadByteSource
} from '../../src/lib/server/evidence';
import { FakeClock } from '../helpers/clock';
import { SYNTHETIC_ADMIN_HASH } from '../helpers/factories';
import { TEST_SERVICE_PORTS } from '../helpers/fixture';

const servicesEnabled = process.env.TEST_SERVICES === '1';
const WEB_DIR = fileURLToPath(new URL('../..', import.meta.url));
const STATIC_DIR = resolve(WEB_DIR, 'static');
const CONTENT_SENTINEL = 'SYNTHETIC_UPLOAD_CONTENT_MARKER_NOT_FOR_LOGS';

const FIXED_NOW = new Date('2026-12-19T00:00:00.000Z');

type AccountKey = 'owner' | 'uploader' | 'other' | 'moderator' | 'submissionManager' | 'inactive';

const ACCOUNT_DEFS: Record<
	AccountKey,
	{ username: string; capabilities: string[]; isOwner: boolean; isActive: boolean }
> = {
	owner: { username: 'it_upload_owner', capabilities: [], isOwner: true, isActive: true },
	uploader: { username: 'it_upload_uploader', capabilities: ['ban.create'], isOwner: false, isActive: true },
	other: { username: 'it_upload_other', capabilities: ['ban.create'], isOwner: false, isActive: true },
	moderator: { username: 'it_upload_moderator', capabilities: ['ban.edit.all'], isOwner: false, isActive: true },
	submissionManager: {
		username: 'it_upload_submission_manager',
		capabilities: ['submission.manage'],
		isOwner: false,
		isActive: true
	},
	inactive: { username: 'it_upload_inactive', capabilities: ['ban.create'], isOwner: false, isActive: false }
};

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
	return error;
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks);
}

function bytesStream(bytes: Buffer | Uint8Array): ReadableStream<Uint8Array> {
	const copy = Buffer.from(bytes);
	return new ReadableStream({
		start(controller) {
			const mid = Math.max(1, Math.floor(copy.length / 2));
			controller.enqueue(new Uint8Array(copy.subarray(0, mid)));
			if (mid < copy.length) controller.enqueue(new Uint8Array(copy.subarray(mid)));
			controller.close();
		}
	});
}

async function* oversizedStream(totalBytes: number, chunkSize = 1024 * 1024) {
	const chunk = Buffer.alloc(chunkSize, 0x5a);
	let remaining = totalBytes;
	while (remaining > 0) {
		const size = Math.min(chunkSize, remaining);
		yield size === chunkSize ? chunk : chunk.subarray(0, size);
		remaining -= size;
	}
}

function sha256(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

describe.skipIf(!servicesEnabled)('demo evidence uploads', () => {
	let connection: mysql.Connection;
	let db: AppDatabase;
	let root: string;
	let ids: Record<AccountKey, number>;
	const clock = new FakeClock(FIXED_NOW);
	const createdSubmissionIds: number[] = [];

	const actor = (key: AccountKey): Actor => {
		const def = ACCOUNT_DEFS[key];
		return {
			adminId: ids[key],
			adminName: def.username,
			capabilities: def.capabilities,
			isOwner: def.isOwner
		};
	};

	const service = (config: { maxBytes?: number; tempGraceMs?: number; root?: string } = {}) =>
		new UploadService(db, {
			env: {},
			config: { root: config.root ?? root, ...config },
			clock
		});

	const demoCountForUploader = async (): Promise<number> => {
		const rows = await db
			.select({ id: demos.id })
			.from(demos)
			.where(eq(demos.uploadedBy, ids.uploader));
		return rows.length;
	};

	const makeDemoBytes = (size = 2048) => {
		const bytes = Buffer.alloc(size);
		for (let index = 0; index < size; index += 1) bytes[index] = index % 251;
		Buffer.from(CONTENT_SENTINEL).copy(bytes, 16);
		return bytes;
	};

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

		const usernames = Object.values(ACCOUNT_DEFS).map((def) => def.username);
		const existing = await db
			.select({ id: admins.id })
			.from(admins)
			.where(inArray(admins.username, usernames));
		if (existing.length > 0) {
			const existingIds = existing.map((row) => row.id);
			await db.delete(demos).where(inArray(demos.uploadedBy, existingIds));
			await db.delete(auditLog).where(inArray(auditLog.actorAdminId, existingIds));
			await db.delete(admins).where(inArray(admins.id, existingIds));
		}

		const inserted: Partial<Record<AccountKey, number>> = {};
		for (const [key, def] of Object.entries(ACCOUNT_DEFS) as Array<[AccountKey, (typeof ACCOUNT_DEFS)[AccountKey]]>) {
			const [result] = await db.insert(admins).values({
				username: def.username,
				email: `${def.username}@example.test`,
				passwordHash: SYNTHETIC_ADMIN_HASH,
				capabilities: def.capabilities,
				isOwner: def.isOwner,
				isActive: def.isActive,
				createdAt: FIXED_NOW,
				updatedAt: FIXED_NOW
			});
			inserted[key] = Number(result.insertId);
		}
		ids = inserted as Record<AccountKey, number>;
		root = mkdtempSync(join(tmpdir(), 'ozf-upload-int-'));
	});

	afterAll(async () => {
		if (ids) {
			const adminIds = Object.values(ids);
			await db.delete(auditLog).where(eq(auditLog.entityType, 'demo'));
			await db.delete(demos).where(inArray(demos.uploadedBy, adminIds));
			await db.delete(admins).where(inArray(admins.id, adminIds));
		}
		if (createdSubmissionIds.length > 0) {
			await db.delete(submissions).where(inArray(submissions.id, createdSubmissionIds));
		}
		if (connection) await connection.end();
		if (root) rmSync(root, { recursive: true, force: true });
	});

	beforeEach(async () => {
		rmSync(root, { recursive: true, force: true });
		mkdirSync(root, { recursive: true });
		if (ids) {
			await db.delete(auditLog).where(eq(auditLog.entityType, 'demo'));
			await db.delete(demos).where(inArray(demos.uploadedBy, Object.values(ids)));
		}
	});

	afterEach(async () => {
		if (createdSubmissionIds.length > 0) {
			await db.delete(submissions).where(inArray(submissions.id, createdSubmissionIds));
			createdSubmissionIds.length = 0;
		}
	});

	it('uploads, downloads exact bytes with SHA-256, audits, and denies unauthorized access', async () => {
		const bytes = makeDemoBytes(4096);
		const beforeStatic = readdirSync(STATIC_DIR).sort();

		const uploaded = await service().uploadEvidence({
			actor: actor('uploader'),
			filename: 'synthetic-match.dem',
			contentType: 'application/octet-stream',
			stream: bytesStream(bytes)
		});

		expect(uploaded.id).toBeGreaterThan(0);
		expect(uploaded.storedFilename).toMatch(/^[a-f0-9]{32}\.dem$/);
		expect(uploaded.originalFilename).toBe('synthetic-match.dem');
		expect(uploaded.contentType).toBe('application/octet-stream');
		expect(uploaded.sizeBytes).toBe(bytes.length);
		expect(uploaded.sha256).toBe(sha256(bytes));
		expect(uploaded.uploadedBy).toBe(ids.uploader);
		expect(uploaded.removedAt).toBeNull();
		expect(uploaded.demoType).toBeNull();

		const storedPath = join(root, uploaded.storedFilename);
		expect(existsSync(storedPath)).toBe(true);
		expect(readFileSync(storedPath)).toEqual(bytes);
		expect(existsSync(join(STATIC_DIR, uploaded.storedFilename))).toBe(false);
		expect(readdirSync(STATIC_DIR).sort()).toEqual(beforeStatic);

		// Uploader and owner both download exact bytes; moderator with edit-all may too.
		for (const key of ['uploader', 'owner', 'moderator'] as const) {
			const download = await service().downloadEvidence({
				actor: actor(key),
				demoId: uploaded.id
			});
			expect(download.sizeBytes).toBe(bytes.length);
			expect(download.sha256).toBe(sha256(bytes));
			expect(download.contentType).toBe('application/octet-stream');
			expect(download.originalFilename).toBe('synthetic-match.dem');
			expect(await streamToBuffer(download.stream)).toEqual(bytes);
		}

		// Another admin with only ban.create is not an uploader or parent viewer.
		await expectConfigError(
			service().downloadEvidence({ actor: actor('other'), demoId: uploaded.id }),
			'auth.forbidden',
			403
		);
		await expectConfigError(
			service().downloadEvidence({ actor: { adminId: null }, demoId: uploaded.id }),
			'auth.unauthorized',
			401
		);
		const inactiveActor = actor('inactive');
		await expectConfigError(
			service().downloadEvidence({ actor: inactiveActor, demoId: uploaded.id }),
			'auth.unauthorized',
			401
		);

		const audits = await db
			.select()
			.from(auditLog)
			.where(and(eq(auditLog.entityType, 'demo'), eq(auditLog.entityId, uploaded.id)));
		const uploadedAudit = audits.find((row) => row.action === 'demo.uploaded');
		expect(uploadedAudit).toBeTruthy();
		expect(uploadedAudit?.actorAdminId).toBe(ids.uploader);
		expect(uploadedAudit?.metadata).toMatchObject({
			demoId: uploaded.id,
			sizeBytes: bytes.length,
			sha256: sha256(bytes),
			contentType: 'application/octet-stream',
			extension: '.dem'
		});
		const deniedAudit = audits.find((row) => row.action === 'demo.download.denied');
		expect(deniedAudit).toBeTruthy();
		expect(deniedAudit?.actorAdminId).toBe(ids.other);
		// Never log upload contents.
		expect(JSON.stringify(audits)).not.toContain(CONTENT_SENTINEL);
	});

	it('removes evidence with audit and uploader ownership checks', async () => {
		const bytes = makeDemoBytes(1024);
		const uploaded = await service().uploadEvidence({
			actor: actor('uploader'),
			filename: 'synthetic-remove.dem',
			contentType: 'application/x-demo',
			stream: bytesStream(bytes)
		});
		const storedPath = join(root, uploaded.storedFilename);

		// A non-uploader without moderation capability cannot remove it.
		await expectConfigError(
			service().removeEvidence({ actor: actor('other'), demoId: uploaded.id }),
			'auth.forbidden',
			403
		);
		expect(existsSync(storedPath)).toBe(true);
		const [stillPresent] = await db.select().from(demos).where(eq(demos.id, uploaded.id));
		expect(stillPresent.removedAt).toBeNull();

		const removed = await service().removeEvidence({
			actor: actor('uploader'),
			demoId: uploaded.id,
			reason: 'Synthetic cleanup'
		});
		expect(removed.demo.removedAt).toBeInstanceOf(Date);
		expect(removed.demo.removedBy).toBe(ids.uploader);
		expect(removed.demo.removalReason).toBe('Synthetic cleanup');
		expect(removed.fileDeleted).toBe(true);
		expect(existsSync(storedPath)).toBe(false);

		const removalAudit = await db
			.select()
			.from(auditLog)
			.where(
				and(
					eq(auditLog.entityType, 'demo'),
					eq(auditLog.entityId, uploaded.id),
					eq(auditLog.action, 'demo.removed')
				)
			);
		expect(removalAudit).toHaveLength(1);
		expect(removalAudit[0].actorAdminId).toBe(ids.uploader);
		expect(removalAudit[0].metadata).toMatchObject({
			demoId: uploaded.id,
			reason: 'Synthetic cleanup'
		});

		// Download after removal is a typed gone response; repeat removal is idempotent.
		await expectConfigError(
			service().downloadEvidence({ actor: actor('owner'), demoId: uploaded.id }),
			'upload.removed',
			410
		);
		const second = await service().removeEvidence({ actor: actor('owner'), demoId: uploaded.id });
		expect(second.fileDeleted).toBe(false);
		const auditsAfterSecond = await db
			.select()
			.from(auditLog)
			.where(
				and(
					eq(auditLog.entityType, 'demo'),
					eq(auditLog.entityId, uploaded.id),
					eq(auditLog.action, 'demo.removed')
				)
			);
		expect(auditsAfterSecond).toHaveLength(1);

		// Moderators with ban.edit.all may remove another admin's evidence.
		const secondUpload = await service().uploadEvidence({
			actor: actor('uploader'),
			filename: 'synthetic-moderated.zip',
			contentType: 'application/zip',
			stream: bytesStream(makeDemoBytes(512))
		});
		const moderated = await service().removeEvidence({
			actor: actor('moderator'),
			demoId: secondUpload.id
		});
		expect(moderated.fileDeleted).toBe(true);
		expect(moderated.demo.removedBy).toBe(ids.moderator);
	});

	it('rejects a 50MB+1 stream with no persisted file or row', async () => {
		const before = await demoCountForUploader();
		expect(DEFAULT_MAX_UPLOAD_BYTES).toBe(50 * 1024 * 1024);
		const total = DEFAULT_MAX_UPLOAD_BYTES + 1;
		await expectConfigError(
			service().uploadEvidence({
				actor: actor('uploader'),
				filename: 'synthetic-too-big.dem',
				contentType: 'application/octet-stream',
				stream: oversizedStream(total) as UploadByteSource
			}),
			'upload.too_large',
			413
		);
		expect(await demoCountForUploader()).toBe(before);
		expect(await readdir(root)).toEqual([]);
		const uploadedAudits = await db
			.select()
			.from(auditLog)
			.where(and(eq(auditLog.entityType, 'demo'), eq(auditLog.action, 'demo.uploaded')));
		expect(uploadedAudits).toHaveLength(0);
	});

	it('rejects declared oversize without reading the stream and honors configurable limits', async () => {
		let pulled = 0;
		const trap: UploadByteSource = {
			[Symbol.asyncIterator]() {
				return {
					next() {
						pulled += 1;
						return Promise.resolve({ done: true, value: undefined });
					}
				};
			}
		} as UploadByteSource;
		await expectConfigError(
			service().uploadEvidence({
				actor: actor('uploader'),
				filename: 'synthetic-declared-big.dem',
				contentType: 'application/octet-stream',
				stream: trap,
				declaredSize: DEFAULT_MAX_UPLOAD_BYTES + 1
			}),
			'upload.too_large',
			413
		);
		expect(pulled).toBe(0);

		const smallLimit = service({ maxBytes: 1024 });
		await expectConfigError(
			smallLimit.uploadEvidence({
				actor: actor('uploader'),
				filename: 'synthetic-over-limit.dem',
				contentType: 'application/octet-stream',
				stream: bytesStream(Buffer.alloc(1025, 1))
			}),
			'upload.too_large',
			413
		);
		expect(await readdir(root)).toEqual([]);
		const accepted = await smallLimit.uploadEvidence({
			actor: actor('uploader'),
			filename: 'synthetic-at-limit.dem',
			contentType: 'application/octet-stream',
			stream: bytesStream(Buffer.alloc(1024, 1))
		});
		expect(accepted.sizeBytes).toBe(1024);
	});

	it('rejects wrong MIME, disallowed extensions, double extensions and traversal before storing', async () => {
		const attempts = [
			{ filename: 'synthetic-match.dem', contentType: 'text/html', code: 'upload.mime_not_allowed' },
			{ filename: 'synthetic-match.dem', contentType: 'image/svg+xml', code: 'upload.mime_not_allowed' },
			{ filename: 'synthetic-match.zip', contentType: 'application/x-msdownload', code: 'upload.mime_not_allowed' },
			{ filename: 'synthetic-page.html', contentType: 'text/html', code: 'upload.extension_not_allowed' },
			{ filename: 'synthetic-image.svg', contentType: 'image/svg+xml', code: 'upload.extension_not_allowed' },
			{ filename: 'synthetic-tool.exe', contentType: 'application/x-msdownload', code: 'upload.extension_not_allowed' },
			{ filename: 'synthetic-script.php', contentType: 'application/octet-stream', code: 'upload.extension_not_allowed' },
			{ filename: 'synthetic-script.exe.dem', contentType: 'application/octet-stream', code: 'upload.double_extension' },
			{ filename: 'synthetic-page.html.zip', contentType: 'application/zip', code: 'upload.double_extension' },
			{ filename: 'synthetic-image.svg.gz', contentType: 'application/gzip', code: 'upload.double_extension' },
			{ filename: '../../synthetic-escape.dem', contentType: 'application/octet-stream', code: 'upload.filename_invalid' },
			{ filename: '..\\synthetic-escape.dem', contentType: 'application/octet-stream', code: 'upload.filename_invalid' }
		] as const;
		for (const attempt of attempts) {
			await expectConfigError(
				service().uploadEvidence({
					actor: actor('uploader'),
					filename: attempt.filename,
					contentType: attempt.contentType,
					stream: bytesStream(makeDemoBytes(64))
				}),
				attempt.code,
				400
			);
		}
		expect(await readdir(root)).toEqual([]);
		expect(await demoCountForUploader()).toBe(0);
	});

	it('rejects symlinked stored files for download and removal without touching the target', async () => {
		const outsideFile = join(tmpdir(), `ozf-upload-outside-${Date.now()}.txt`);
		writeFileSync(outsideFile, 'outside synthetic target');
		const linkKey = generateStorageKey('.dem');
		symlinkSync(outsideFile, join(root, linkKey), 'file');

		const [inserted] = await db.insert(demos).values({
			legacyKey: null,
			banId: null,
			submissionId: null,
			demoType: null,
			storedFilename: linkKey,
			originalFilename: 'synthetic-linked.dem',
			contentType: 'application/octet-stream',
			sizeBytes: 24,
			sha256: null,
			uploadedBy: ids.uploader,
			removedAt: null,
			removedBy: null,
			removalReason: null,
			createdAt: FIXED_NOW,
			updatedAt: FIXED_NOW
		});

		try {
			await expectConfigError(
				service().downloadEvidence({ actor: actor('owner'), demoId: Number(inserted.insertId) }),
				'upload.unsafe_path',
				400
			);
			await expectConfigError(
				service().removeEvidence({ actor: actor('owner'), demoId: Number(inserted.insertId) }),
				'upload.unsafe_path',
				400
			);
			expect(readFileSync(outsideFile, 'utf8')).toBe('outside synthetic target');
			const [row] = await db.select().from(demos).where(eq(demos.id, Number(inserted.insertId)));
			expect(row.removedAt).toBeNull();
		} finally {
			rmSync(outsideFile, { force: true });
		}
	});

	it('cleans orphaned files while preserving referenced uploads, fresh staging files, and symlink targets', async () => {
		const kept = await service().uploadEvidence({
			actor: actor('uploader'),
			filename: 'synthetic-kept.dem',
			contentType: 'application/octet-stream',
			stream: bytesStream(makeDemoBytes(256))
		});
		const removedRow = await service().uploadEvidence({
			actor: actor('uploader'),
			filename: 'synthetic-removed-row.zip',
			contentType: 'application/zip',
			stream: bytesStream(makeDemoBytes(256))
		});
		// Simulate a crash after soft-removal: the row is removed but the file remains.
		await db
			.update(demos)
			.set({ removedAt: FIXED_NOW, removedBy: ids.uploader })
			.where(eq(demos.id, removedRow.id));

		const orphanKey = generateStorageKey('.gz');
		const staleTemp = '.tmp-stale-synthetic';
		const freshTemp = '.tmp-fresh-synthetic';
		const linkKey = generateStorageKey('.bz2');
		const linkedDir = mkdtempSync(join(tmpdir(), 'ozf-upload-link-dir-'));

		writeFileSync(join(root, orphanKey), 'orphan');
		writeFileSync(join(root, staleTemp), 'stale temp');
		writeFileSync(join(root, freshTemp), 'fresh temp');
		mkdirSync(join(root, 'nested-dir'));
		symlinkSync(linkedDir, join(root, linkKey), 'junction');

		const oldTime = new Date('2026-12-19T00:00:00.000Z');
		const futureNow = new Date('2030-01-01T00:00:00.000Z');
		for (const name of [
			kept.storedFilename,
			removedRow.storedFilename,
			orphanKey,
			staleTemp
		]) {
			utimesSync(join(root, name), oldTime, oldTime);
		}
		utimesSync(join(root, freshTemp), futureNow, futureNow);

		const dry = await service().cleanupOrphanFiles({
			now: futureNow,
			minimumAgeMs: 0,
			tempGraceMs: 60 * 60 * 1000,
			dryRun: true
		});
		expect(dry.removed.sort()).toEqual([orphanKey, removedRow.storedFilename, staleTemp, linkKey].sort());
		expect(existsSync(join(root, orphanKey))).toBe(true);

		const result = await service().cleanupOrphanFiles({
			now: futureNow,
			minimumAgeMs: 0,
			tempGraceMs: 60 * 60 * 1000
		});
		expect(result.failures).toEqual([]);
		expect(result.removed.sort()).toEqual([orphanKey, removedRow.storedFilename, staleTemp, linkKey].sort());
		expect(result.skipped).toEqual(
			expect.arrayContaining([kept.storedFilename, freshTemp, 'nested-dir'])
		);
		expect(existsSync(join(root, kept.storedFilename))).toBe(true);
		expect(existsSync(join(root, freshTemp))).toBe(true);
		expect(existsSync(join(root, orphanKey))).toBe(false);
		expect(existsSync(join(root, staleTemp))).toBe(false);
		expect(existsSync(join(root, removedRow.storedFilename))).toBe(false);
		// The symlink itself is removed; the outside directory it pointed at is untouched.
		expect(existsSync(join(root, linkKey))).toBe(false);
		expect(existsSync(linkedDir)).toBe(true);
		rmSync(linkedDir, { recursive: true, force: true });

		const repeat = await service().cleanupOrphanFiles({
			now: futureNow,
			minimumAgeMs: 0,
			tempGraceMs: 60 * 60 * 1000
		});
		expect(repeat.removed).toEqual([]);
	});

	it('enforces parent capability, parent existence, and rejects ambiguous parents', async () => {
		const [submission] = await db.insert(submissions).values({
			legacyId: null,
			steamId: null,
			playerIp: null,
			playerName: 'Synthetic Upload Player',
			submitterName: 'Synthetic Submitter',
			submitterEmail: 'synthetic-submitter@example.test',
			submitterIp: null,
			reason: 'Synthetic evidence upload test',
			source: null,
			status: 'open',
			createdAt: FIXED_NOW,
			updatedAt: FIXED_NOW
		});
		const submissionId = Number(submission.insertId);
		createdSubmissionIds.push(submissionId);

		await expectConfigError(
			service().uploadEvidence({
				actor: actor('uploader'),
				filename: 'synthetic-submission.dem',
				contentType: 'application/octet-stream',
				stream: bytesStream(makeDemoBytes(128)),
				submissionId
			}),
			'auth.forbidden',
			403
		);

		const uploaded = await service().uploadEvidence({
			actor: actor('submissionManager'),
			filename: 'synthetic-submission.dem',
			contentType: 'application/octet-stream',
			stream: bytesStream(makeDemoBytes(128)),
			submissionId
		});
		expect(uploaded.submissionId).toBe(submissionId);
		expect(uploaded.demoType).toBe('S');
		expect(uploaded.banId).toBeNull();

		// Uploader for the submission cannot be removed by an unrelated ban-only admin.
		await expectConfigError(
			service().removeEvidence({ actor: actor('uploader'), demoId: uploaded.id }),
			'auth.forbidden',
			403
		);

		await expectConfigError(
			service().uploadEvidence({
				actor: actor('uploader'),
				filename: 'synthetic-ambiguous.dem',
				contentType: 'application/octet-stream',
				stream: bytesStream(makeDemoBytes(64)),
				banId: 1,
				submissionId
			}),
			'upload.invalid_parent',
			400
		);
		await expectConfigError(
			service().uploadEvidence({
				actor: actor('uploader'),
				filename: 'synthetic-missing-parent.dem',
				contentType: 'application/octet-stream',
				stream: bytesStream(makeDemoBytes(64)),
				banId: 2_000_000_000
			}),
			'upload.parent_not_found',
			404
		);
		await expectConfigError(
			service().uploadEvidence({
				actor: actor('moderator'),
				filename: 'synthetic-no-create.dem',
				contentType: 'application/octet-stream',
				stream: bytesStream(makeDemoBytes(64))
			}),
			'auth.forbidden',
			403
		);
		expect(await readdir(root)).toHaveLength(1);
	});

	it('rejects an upload root that is a symlink or inside public static', async () => {
		const realRoot = mkdtempSync(join(tmpdir(), 'ozf-upload-real-'));
		const linkedRoot = join(tmpdir(), `ozf-upload-rootlink-${Date.now()}`);
		symlinkSync(realRoot, linkedRoot, 'junction');
		try {
			await expectConfigError(
				service({ root: linkedRoot }).uploadEvidence({
					actor: actor('uploader'),
					filename: 'synthetic-rootlink.dem',
					contentType: 'application/octet-stream',
					stream: bytesStream(makeDemoBytes(64))
				}),
				'upload.unsafe_root',
				500
			);
		} finally {
			rmSync(linkedRoot, { recursive: true, force: true });
			rmSync(realRoot, { recursive: true, force: true });
		}

		let insecureError: unknown;
		try {
			new UploadService(db, {
				env: { UPLOAD_DIR: resolve(STATIC_DIR, 'uploads') },
				clock
			});
		} catch (error) {
			insecureError = error;
		}
		expect(insecureError).toBeInstanceOf(ConfigError);
		expect((insecureError as ConfigError).code).toBe('upload.insecure_root');
		expect(existsSync(join(STATIC_DIR, 'uploads'))).toBe(false);
	});
});
