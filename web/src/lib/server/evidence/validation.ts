import { extname } from 'node:path';
import { ConfigError } from '../errors';

/**
 * Allowlisted demo/evidence uploads.
 *
 * Only `.dem`, `.zip`, `.gz`, and `.bz2` are accepted, and the supplied MIME
 * type must belong to the same allowlist (plus generic
 * `application/octet-stream`, which browsers send for `.dem` files). HTML,
 * SVG, scripts, and executables are rejected by construction: neither their
 * extension nor their MIME type appears below.
 */
export const ALLOWED_UPLOAD_EXTENSIONS = ['.dem', '.zip', '.gz', '.bz2'] as const;
export type AllowedUploadExtension = (typeof ALLOWED_UPLOAD_EXTENSIONS)[number];

export const UPLOAD_MIME_ALLOWLIST: Readonly<Record<AllowedUploadExtension, readonly string[]>> = {
	'.dem': [
		'application/octet-stream',
		'application/x-demo',
		'application/dem',
		'application/vnd.source-demo',
		'application/x-source-demo'
	],
	'.zip': [
		'application/octet-stream',
		'application/zip',
		'application/x-zip',
		'application/x-zip-compressed'
	],
	'.gz': ['application/octet-stream', 'application/gzip', 'application/x-gzip'],
	'.bz2': [
		'application/octet-stream',
		'application/x-bzip2',
		'application/bzip2',
		'application/x-bzip'
	]
};

/** Extensions that must never appear anywhere in an uploaded filename. */
const DANGEROUS_EXTENSIONS = new Set([
	'exe',
	'com',
	'bat',
	'cmd',
	'msi',
	'msp',
	'scr',
	'pif',
	'cpl',
	'dll',
	'sys',
	'ps1',
	'psm1',
	'vbs',
	'vbe',
	'wsf',
	'wsh',
	'hta',
	'js',
	'mjs',
	'cjs',
	'jse',
	'html',
	'htm',
	'xhtml',
	'shtml',
	'svg',
	'xml',
	'php',
	'phtml',
	'phar',
	'asp',
	'aspx',
	'jsp',
	'jspx',
	'cgi',
	'pl',
	'py',
	'rb',
	'sh',
	'bash',
	'zsh',
	'elf',
	'bin',
	'jar',
	'apk',
	'lnk',
	'reg',
	'docm',
	'xlsm',
	'pptm'
]);

export interface ValidatedUploadMetadata {
	originalFilename: string;
	extension: AllowedUploadExtension;
	contentType: string;
}

function invalidFilename(reason: string): ConfigError {
	return new ConfigError('upload.filename_invalid', 'Upload filename is not allowed', {
		status: 400,
		details: { reason }
	});
}

/**
 * Validate a client-supplied original filename as display metadata. The name
 * is never used on disk; it is rejected when it could be confused with a path
 * or smuggle an executable/HTML double extension.
 */
export function sanitizeOriginalFilename(raw: unknown): string {
	if (typeof raw !== 'string') throw invalidFilename('missing');
	const trimmed = raw.trim();
	if (trimmed.length === 0) throw invalidFilename('empty');
	if (trimmed.length > 255) throw invalidFilename('too_long');
	if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw invalidFilename('control_characters');
	if (trimmed.includes('/') || trimmed.includes('\\')) throw invalidFilename('path_separator');
	if (trimmed.includes('..')) throw invalidFilename('traversal');
	if (trimmed === '.' || trimmed.endsWith('.')) throw invalidFilename('dot_name');
	if (/^[.\s]+$/.test(trimmed)) throw invalidFilename('dot_name');
	const firstDot = trimmed.indexOf('.');
	if (firstDot <= 0) throw invalidFilename('missing_extension');
	const stem = trimmed.slice(0, firstDot);
	if (stem.length === 0) throw invalidFilename('dot_name');
	const segments = trimmed.split('.');
	// Every segment after the first is an extension-like token. Reject any
	// dangerous token even when it is not the final extension (double
	// extension such as `demo.exe.dem` or `page.html.zip`).
	for (let index = 1; index < segments.length - 1; index += 1) {
		const segment = segments[index].toLowerCase();
		if (segment.length === 0) throw invalidFilename('empty_segment');
		if (DANGEROUS_EXTENSIONS.has(segment)) {
			throw new ConfigError('upload.double_extension', 'Upload filename has a disallowed extension', {
				status: 400,
				details: { extension: `.${segment}` }
			});
		}
	}
	return trimmed;
}

export function normalizeContentType(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new ConfigError('upload.mime_required', 'Upload content type is required', {
			status: 400
		});
	}
	const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
	if (!base || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(base)) {
		throw new ConfigError('upload.mime_required', 'Upload content type is required', {
			status: 400
		});
	}
	return base;
}

export function validateUploadMetadata(
	filename: unknown,
	contentType: unknown
): ValidatedUploadMetadata {
	const originalFilename = sanitizeOriginalFilename(filename);
	const ext = extname(originalFilename).toLowerCase();
	if (!(ALLOWED_UPLOAD_EXTENSIONS as readonly string[]).includes(ext)) {
		throw new ConfigError('upload.extension_not_allowed', 'Upload file extension is not allowed', {
			status: 400,
			details: { extension: ext || null }
		});
	}
	const extension = ext as AllowedUploadExtension;
	const normalizedMime = normalizeContentType(contentType);
	const allowedMimes = UPLOAD_MIME_ALLOWLIST[extension];
	if (!allowedMimes.includes(normalizedMime)) {
		throw new ConfigError('upload.mime_not_allowed', 'Upload content type is not allowed', {
			status: 400,
			details: { contentType: normalizedMime, extension }
		});
	}
	return { originalFilename, extension, contentType: normalizedMime };
}

/** True when a filename passes the upload filename policy (used in routes). */
export function isAllowedUploadFilename(raw: unknown): boolean {
	try {
		validateUploadMetadata(raw, 'application/octet-stream');
		return true;
	} catch {
		return false;
	}
}
