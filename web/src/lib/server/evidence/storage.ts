import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, lstatSync, type Dirent } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { ConfigError } from '../errors';
import { DEFAULT_TEMP_GRACE_MS } from './config';

export type UploadByteSource =
	| ReadableStream<Uint8Array>
	| AsyncIterable<Uint8Array | string | Buffer>
	| NodeJS.ReadableStream;

const STORAGE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TEMP_PREFIX = '.tmp-';
const UPLOAD_KEY_BYTES = 16;

function storageError(code: string, message: string, cause?: unknown): ConfigError {
	return new ConfigError(code, message, { status: 500, ...(cause === undefined ? {} : { cause }) });
}

function unsafePath(message = 'Upload path is not safe to serve'): ConfigError {
	return new ConfigError('upload.unsafe_path', message, { status: 400 });
}

/** Validate a server-generated or database-stored filename key. */
export function assertSafeStorageKey(key: unknown): string {
	if (typeof key !== 'string' || key.length === 0 || key.length > 128) {
		throw unsafePath('Upload storage key is invalid');
	}
	if (!STORAGE_KEY_PATTERN.test(key) || key.includes('..') || key.endsWith('.')) {
		throw unsafePath('Upload storage key is invalid');
	}
	if (key.includes('/') || key.includes('\\') || key.includes('\u0000')) {
		throw unsafePath('Upload storage key is invalid');
	}
	return key;
}

/** Resolve a storage key strictly inside the configured upload root. */
export function resolveStoredPath(root: string, key: string): string {
	const safeKey = assertSafeStorageKey(key);
	const resolvedRoot = resolve(root);
	const candidate = resolve(resolvedRoot, safeKey);
	const rel = relative(resolvedRoot, candidate);
	if (
		rel === '' ||
		rel.startsWith('..') ||
		isAbsolute(rel) ||
		rel.includes(sep) ||
		dirname(candidate) !== resolvedRoot
	) {
		throw unsafePath('Upload path escapes the upload directory');
	}
	return candidate;
}

/** Ensure the upload root exists, is a directory, and is not a symlink. */
export async function ensureUploadRoot(root: string): Promise<string> {
	const resolvedRoot = resolve(root);
	await mkdir(resolvedRoot, { recursive: true });
	const stats = await lstat(resolvedRoot);
	if (stats.isSymbolicLink()) {
		throw storageError('upload.unsafe_root', 'Upload root must not be a symlink');
	}
	if (!stats.isDirectory()) {
		throw storageError('upload.unsafe_root', 'Upload root is not a directory');
	}
	return resolvedRoot;
}

export function generateStorageKey(extension: string): string {
	const normalized = extension.toLowerCase();
	if (!/^\.[a-z0-9]{1,8}$/.test(normalized)) {
		throw storageError('upload.storage_key_failed', 'Cannot generate storage key for extension');
	}
	return `${randomBytes(UPLOAD_KEY_BYTES).toString('hex')}${normalized}`;
}

export interface StagedUpload {
	tempPath: string;
	sizeBytes: number;
	sha256: string;
}

function toAsyncIterable(source: UploadByteSource): AsyncIterable<unknown> {
	const candidate = source as unknown as {
		[Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
	};
	if (typeof candidate?.[Symbol.asyncIterator] === 'function') {
		return source as AsyncIterable<unknown>;
	}
	if (source instanceof Readable) {
		return source as AsyncIterable<unknown>;
	}
	throw new ConfigError('upload.read_failed', 'Upload body is not readable', { status: 400 });
}

function cancelSource(source: UploadByteSource): void {
	const candidate = source as unknown as {
		cancel?: () => Promise<void> | void;
		destroy?: () => void;
	};
	try {
		if (typeof candidate.cancel === 'function') {
			void Promise.resolve(candidate.cancel()).catch(() => undefined);
		} else if (typeof candidate.destroy === 'function') {
			candidate.destroy();
		}
	} catch {
		// Best effort only; the caller still receives the typed failure.
	}
}

async function writeAll(
	handle: Awaited<ReturnType<typeof open>>,
	buffer: Buffer
): Promise<void> {
	let offset = 0;
	while (offset < buffer.length) {
		const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
		if (!Number.isFinite(bytesWritten) || bytesWritten <= 0) {
			throw storageError('upload.storage_failed', 'Could not write upload to storage');
		}
		offset += bytesWritten;
	}
}

async function discardFile(path: string): Promise<void> {
	try {
		await unlink(path);
	} catch {
		// Nothing else to do; staging files are also removed by orphan cleanup.
	}
}

/**
 * Stream an upload into an exclusive temporary file inside the upload root,
 * enforcing the byte limit while hashing. The caller commits the staging file
 * under a random key only after validation succeeds.
 */
export async function writeStreamToStaging(
	root: string,
	source: UploadByteSource,
	maxBytes: number
): Promise<StagedUpload> {
	const resolvedRoot = await ensureUploadRoot(root);
	if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
		throw storageError('upload.invalid_max_bytes', 'Maximum upload size must be positive');
	}
	const tempPath = join(resolvedRoot, `${TEMP_PREFIX}${randomBytes(12).toString('hex')}`);
	let handle: Awaited<ReturnType<typeof open>> | null = null;
	let created = false;
	try {
		handle = await open(tempPath, 'wx', 0o600);
		created = true;
		const hash = createHash('sha256');
		let total = 0;
		for await (const chunk of toAsyncIterable(source)) {
			let buffer: Buffer;
			if (typeof chunk === 'string') {
				buffer = Buffer.from(chunk, 'utf8');
			} else if (chunk instanceof Uint8Array) {
				buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
			} else {
				throw new ConfigError('upload.read_failed', 'Upload stream produced invalid data', {
					status: 400
				});
			}
			total += buffer.length;
			if (total > maxBytes) {
				cancelSource(source);
				throw new ConfigError('upload.too_large', 'Upload exceeds the maximum allowed size', {
					status: 413,
					details: { maxBytes }
				});
			}
			if (buffer.length > 0) {
				hash.update(buffer);
				await writeAll(handle, buffer);
			}
		}
		if (total === 0) {
			throw new ConfigError('upload.empty', 'Upload file is empty', { status: 400 });
		}
		await handle.close();
		handle = null;
		return { tempPath, sizeBytes: total, sha256: hash.digest('hex') };
	} catch (error) {
		if (handle) {
			try {
				await handle.close();
			} catch {
				// ignore
			}
		}
		if (created) await discardFile(tempPath);
		if (error instanceof ConfigError) throw error;
		throw new ConfigError('upload.storage_failed', 'Could not store upload', {
			status: 500,
			cause: error
		});
	}
}

export async function discardStagedUpload(tempPath: string): Promise<void> {
	await discardFile(tempPath);
}

/** Atomically move a validated staging file to its random final key. */
export async function commitStagedUpload(
	root: string,
	tempPath: string,
	key: string
): Promise<string> {
	const resolvedRoot = await ensureUploadRoot(root);
	const destPath = resolveStoredPath(resolvedRoot, key);
	const tempResolved = resolve(tempPath);
	if (dirname(tempResolved) !== resolvedRoot) {
		throw unsafePath('Staging file is outside the upload root');
	}
	try {
		await lstat(destPath);
		throw storageError('upload.storage_conflict', 'Storage key already exists');
	} catch (error) {
		if (error instanceof ConfigError) throw error;
		if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
	}
	try {
		await rename(tempResolved, destPath);
	} catch (error) {
		await discardFile(tempResolved);
		throw storageError('upload.storage_failed', 'Could not finalize upload', error);
	}
	// Never follow or leave a symlink behind for a stored upload.
	const finalized = await lstat(destPath);
	if (finalized.isSymbolicLink() || !finalized.isFile()) {
		await unlink(destPath).catch(() => undefined);
		throw storageError('upload.storage_failed', 'Stored upload is not a regular file');
	}
	return destPath;
}

export interface StoredFileInfo {
	path: string;
	sizeBytes: number;
}

/**
 * Stat a stored upload after rejecting traversal, symlinks, and non-regular
 * files. Returns null only when the regular file does not exist.
 */
export async function statStoredFile(root: string, key: string): Promise<StoredFileInfo | null> {
	const resolvedRoot = await ensureUploadRoot(root);
	const path = resolveStoredPath(resolvedRoot, key);
	let stats;
	try {
		stats = await lstat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
		throw error;
	}
	if (stats.isSymbolicLink()) {
		throw unsafePath('Stored upload must not be a symlink');
	}
	if (!stats.isFile()) {
		throw unsafePath('Stored upload is not a regular file');
	}
	return { path, sizeBytes: stats.size };
}

export function openStoredFileStream(path: string): Readable {
	return createReadStream(path);
}

export async function deleteStoredFile(root: string, key: string): Promise<boolean> {
	const resolvedRoot = await ensureUploadRoot(root);
	const path = resolveStoredPath(resolvedRoot, key);
	let stats;
	try {
		stats = await lstat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
		throw error;
	}
	if (stats.isSymbolicLink()) {
		throw unsafePath('Stored upload must not be a symlink');
	}
	if (!stats.isFile()) {
		throw unsafePath('Stored upload is not a regular file');
	}
	await unlink(path);
	return true;
}

/** Synchronous mirror used by orphan cleanup on cold scans. */
export function statEntryNoFollow(path: string): ReturnType<typeof lstatSync> | null {
	try {
		return lstatSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
		throw error;
	}
}

export interface OrphanScanEntry {
	name: string;
	isSymlink: boolean;
	isFile: boolean;
	mtimeMs: number;
}

export async function listUploadDirectory(root: string): Promise<OrphanScanEntry[]> {
	let entries: Dirent[];
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
		throw error;
	}
	const result: OrphanScanEntry[] = [];
	for (const entry of entries) {
		const fullPath = join(root, entry.name);
		const stats = await lstat(fullPath);
		if (stats.isSymbolicLink()) {
			result.push({ name: entry.name, isSymlink: true, isFile: false, mtimeMs: stats.mtimeMs });
		} else if (stats.isFile()) {
			result.push({ name: entry.name, isSymlink: false, isFile: true, mtimeMs: stats.mtimeMs });
		} else if (stats.isDirectory()) {
			result.push({ name: entry.name, isSymlink: false, isFile: false, mtimeMs: stats.mtimeMs });
		}
	}
	return result;
}

export function isTempUploadName(name: string): boolean {
	return name.startsWith(TEMP_PREFIX);
}

export { DEFAULT_TEMP_GRACE_MS };
