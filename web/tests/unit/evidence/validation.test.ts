import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError } from '../../../src/lib/server/errors';
import {
	DEFAULT_MAX_UPLOAD_BYTES,
	DEFAULT_UPLOAD_DIR,
	assertNotPublicStaticRoot,
	resolveUploadConfig
} from '../../../src/lib/server/evidence/config';
import {
	ALLOWED_UPLOAD_EXTENSIONS,
	UPLOAD_MIME_ALLOWLIST,
	sanitizeOriginalFilename,
	validateUploadMetadata
} from '../../../src/lib/server/evidence/validation';
import {
	assertSafeStorageKey,
	commitStagedUpload,
	deleteStoredFile,
	generateStorageKey,
	openStoredFileStream,
	resolveStoredPath,
	statStoredFile,
	writeStreamToStaging
} from '../../../src/lib/server/evidence/storage';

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

function expectConfigErrorSync(fn: () => unknown, code: string) {
	let caught: unknown;
	try {
		fn();
	} catch (error) {
		caught = error;
	}
	expect(caught, `expected ConfigError ${code}`).toBeInstanceOf(ConfigError);
	expect((caught as ConfigError).code).toBe(code);
	return caught as ConfigError;
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks);
}

describe('upload validation', () => {
	it('accepts only the allowlisted extensions and MIME pairs', () => {
		expect(ALLOWED_UPLOAD_EXTENSIONS).toEqual(['.dem', '.zip', '.gz', '.bz2']);
		expect(validateUploadMetadata('match.dem', 'application/octet-stream')).toEqual({
			originalFilename: 'match.dem',
			extension: '.dem',
			contentType: 'application/octet-stream'
		});
		expect(validateUploadMetadata('match.DEM', 'application/x-demo; charset=binary')).toEqual({
			originalFilename: 'match.DEM',
			extension: '.dem',
			contentType: 'application/x-demo'
		});
		expect(validateUploadMetadata('evidence.zip', 'application/zip').extension).toBe('.zip');
		expect(validateUploadMetadata('archive.tar.gz', 'application/gzip').extension).toBe('.gz');
		expect(validateUploadMetadata('logs.bz2', 'application/x-bzip2').extension).toBe('.bz2');
		expect(UPLOAD_MIME_ALLOWLIST['.zip']).toContain('application/x-zip-compressed');
	});

	it('rejects HTML, SVG, executable and mismatched MIME or extension', () => {
		expectConfigErrorSync(
			() => validateUploadMetadata('match.dem', 'text/html'),
			'upload.mime_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('match.dem', 'image/svg+xml'),
			'upload.mime_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('match.zip', 'application/x-msdownload'),
			'upload.mime_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('match.dem', 'application/zip'),
			'upload.mime_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('page.html', 'text/html'),
			'upload.extension_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('image.svg', 'image/svg+xml'),
			'upload.extension_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('malware.exe', 'application/octet-stream'),
			'upload.extension_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('script.php', 'application/octet-stream'),
			'upload.extension_not_allowed'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('match.dem', ''),
			'upload.mime_required'
		);
		expectConfigErrorSync(
			() => validateUploadMetadata('match.dem', 'not a mime type'),
			'upload.mime_required'
		);
	});

	it('rejects traversal, path separators, and dangerous double extensions', () => {
		for (const name of [
			'../escape.dem',
			'..\\escape.dem',
			'sub/dir/match.dem',
			'..match.dem',
			'bad\u0000.dem',
			'.dem',
			'match.dem.',
			''
		]) {
			expectConfigErrorSync(
				() => sanitizeOriginalFilename(name),
				'upload.filename_invalid'
			);
		}
		for (const [name, mime] of [
			['match.exe.dem', 'application/octet-stream'],
			['page.html.zip', 'application/zip'],
			['image.svg.gz', 'application/gzip'],
			['script.js.bz2', 'application/x-bzip2'],
			['nested.hta.tar.dem', 'application/octet-stream']
		] as const) {
			expectConfigErrorSync(
				() => validateUploadMetadata(name, mime),
				'upload.double_extension'
			);
		}
		// A dot inside an ordinary name is not an extension token problem.
		expect(validateUploadMetadata('match.2026-12-19.dem', 'application/octet-stream').extension).toBe(
			'.dem'
		);
	});
});

describe('upload config', () => {
	it('defaults to /app/data/uploads and 50 MB, with env/override support', () => {
		const defaults = resolveUploadConfig({});
		expect(defaults.root).toBe(resolve(DEFAULT_UPLOAD_DIR));
		expect(defaults.maxBytes).toBe(50 * 1024 * 1024);
		expect(DEFAULT_MAX_UPLOAD_BYTES).toBe(50 * 1024 * 1024);

		const configured = resolveUploadConfig(
			{ UPLOAD_DIR: './data/custom', UPLOAD_MAX_BYTES: '2048', UPLOAD_TEMP_GRACE_MS: '0' },
			{ root: join(tmpdir(), 'ozf-upload-unit-config') }
		);
		expect(configured.maxBytes).toBe(2048);
		expect(configured.tempGraceMs).toBe(0);

		const envRoot = join(tmpdir(), 'ozf-upload-env-root');
		const fromEnv = resolveUploadConfig({ UPLOAD_DIR: envRoot });
		expect(fromEnv.root).toBe(resolve(envRoot));
	});

	it('rejects an upload root inside public static or under /app/static', () => {
		expectConfigErrorSync(
			() =>
				resolveUploadConfig({
					UPLOAD_DIR: resolve(process.cwd(), 'static', 'uploads')
				}),
			'upload.insecure_root'
		);
		expectConfigErrorSync(
			() => assertNotPublicStaticRoot('/app/static/uploads'),
			'upload.insecure_root'
		);
		expectConfigErrorSync(
			() => assertNotPublicStaticRoot('/srv/app/web/static/demos'),
			'upload.insecure_root'
		);
	});
});

describe('upload storage primitives', () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'ozf-upload-storage-'));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it('generates random storage keys and rejects unsafe keys/paths', () => {
		const keyA = generateStorageKey('.dem');
		const keyB = generateStorageKey('.dem');
		expect(keyA).toMatch(/^[a-f0-9]{32}\.dem$/);
		expect(keyB).not.toBe(keyA);
		expect(generateStorageKey('.ZIP')).toMatch(/^[a-f0-9]{32}\.zip$/);
		expectConfigErrorSync(() => generateStorageKey('exe'), 'upload.storage_key_failed');

		for (const bad of ['../x.dem', 'a/b.dem', 'a\\b.dem', '..', '.hidden', '', 'x'.repeat(200)]) {
			expectConfigErrorSync(() => assertSafeStorageKey(bad), 'upload.unsafe_path');
		}
		expectConfigErrorSync(
			() => resolveStoredPath(root, '../outside.dem'),
			'upload.unsafe_path'
		);
		expect(resolveStoredPath(root, keyA)).toBe(join(resolve(root), keyA));
	});

	it('streams to a staging file, hashes bytes, and enforces the byte limit while streaming', async () => {
		const bytes = randomBytes(4096);
		const staged = await writeStreamToStaging(
			root,
			new ReadableStream({
				start(controller) {
					controller.enqueue(bytes.subarray(0, 1024));
					controller.enqueue(bytes.subarray(1024));
					controller.close();
				}
			}),
			10_000
		);
		expect(staged.sizeBytes).toBe(4096);
		expect(staged.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
		expect(await readFile(staged.tempPath)).toEqual(bytes);
		if (process.platform !== 'win32') {
			expect((await lstat(staged.tempPath)).mode & 0o077).toBe(0);
		}

		const key = generateStorageKey('.dem');
		const finalPath = await commitStagedUpload(root, staged.tempPath, key);
		expect(finalPath).toBe(join(resolve(root), key));
		expect(await readFile(finalPath)).toEqual(bytes);

		// Streaming rejection removes the staging file and leaves no partial file.
		let chunks = 0;
		async function* oversized() {
			for (let i = 0; i < 4; i += 1) {
				chunks += 1;
				yield Buffer.alloc(1024, i);
			}
		}
		await expectConfigError(
			writeStreamToStaging(root, oversized(), 2500),
			'upload.too_large',
			413
		);
		expect(chunks).toBeGreaterThanOrEqual(3);
		expect((await readdir(root)).filter((name) => name.startsWith('.tmp-'))).toEqual([]);

		await expectConfigError(
			writeStreamToStaging(
				root,
				new ReadableStream({ start(controller) { controller.close(); } }),
				1024
			),
			'upload.empty'
		);
		expect((await readdir(root)).filter((name) => name.startsWith('.tmp-'))).toEqual([]);
	});

	it('serves regular stored files and rejects symlinked or traversing paths', async () => {
		const bytes = Buffer.from('synthetic-demo-bytes');
		const staged = await writeStreamToStaging(
			root,
			Readable.from([bytes]),
			1024
		);
		const key = generateStorageKey('.dem');
		const finalPath = await commitStagedUpload(root, staged.tempPath, key);

		const info = await statStoredFile(root, key);
		expect(info?.sizeBytes).toBe(bytes.length);
		expect(await streamToBuffer(openStoredFileStream(finalPath))).toEqual(bytes);

		const outside = join(tmpdir(), `ozf-outside-${randomBytes(4).toString('hex')}.txt`);
		writeFileSync(outside, 'outside-secret');
		const linkKey = generateStorageKey('.dem');
		symlinkSync(outside, join(root, linkKey), 'file');
		await expectConfigError(statStoredFile(root, linkKey), 'upload.unsafe_path', 400);
		await expectConfigError(deleteStoredFile(root, linkKey), 'upload.unsafe_path', 400);
		expect(await readFile(outside, 'utf8')).toBe('outside-secret');

		const rootLink = join(tmpdir(), `ozf-root-link-${randomBytes(4).toString('hex')}`);
		symlinkSync(root, rootLink, 'junction');
		try {
			await expectConfigError(
				writeStreamToStaging(rootLink, Readable.from([Buffer.from('x')]), 100),
				'upload.unsafe_root',
				500
			);
		} finally {
			rmSync(rootLink, { recursive: true, force: true });
			rmSync(outside, { force: true });
		}
	});

	it('deleteStoredFile removes only regular files inside the root', async () => {
		const staged = await writeStreamToStaging(root, Readable.from([Buffer.from('x')]), 10);
		const key = generateStorageKey('.zip');
		await commitStagedUpload(root, staged.tempPath, key);
		expect(await deleteStoredFile(root, key)).toBe(true);
		expect(existsSync(join(root, key))).toBe(false);
		expect(await deleteStoredFile(root, key)).toBe(false);
	});
});
