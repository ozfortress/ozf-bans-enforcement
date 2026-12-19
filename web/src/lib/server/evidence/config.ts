import { isAbsolute, relative, resolve, sep } from 'node:path';
import { ConfigError } from '../errors';

export const DEFAULT_UPLOAD_DIR = '/app/data/uploads';
export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const DEFAULT_TEMP_GRACE_MS = 60 * 60 * 1000;

export interface UploadConfig {
	/** Absolute private storage root (never a public static directory). */
	root: string;
	/** Maximum accepted file size in bytes (default 50 MB). */
	maxBytes: number;
	/** Age after which abandoned `.tmp-*` staging files may be cleaned. */
	tempGraceMs: number;
}

export interface UploadConfigOverrides {
	root?: string;
	maxBytes?: number;
	tempGraceMs?: number;
}

type UploadEnv = Readonly<Record<string, string | undefined>>;

function parseNonNegativeInteger(raw: string | undefined): number | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const value = Number(trimmed);
	if (!Number.isSafeInteger(value) || value < 0) return null;
	return value;
}

function parsePositiveInteger(raw: string | undefined): number | null {
	const value = parseNonNegativeInteger(raw);
	if (value === null || value <= 0) return null;
	return value;
}

function isWithin(parent: string, candidate: string): boolean {
	const rel = relative(parent, candidate);
	return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Refuse a storage root inside the SvelteKit `static/` tree (or anywhere the
 * build copies verbatim into the public web root). Uploads must only live in
 * private storage served through an authorized route.
 */
export function assertNotPublicStaticRoot(root: string): void {
	const resolvedRoot = resolve(root);
	const candidates = [
		resolve(process.cwd(), 'static'),
		resolve(process.cwd(), 'web', 'static')
	];
	const segments = resolvedRoot.split(/[\\/]+/).map((segment) => segment.toLowerCase());
	for (const staticDir of candidates) {
		if (isWithin(staticDir, resolvedRoot)) {
			throw new ConfigError(
				'upload.insecure_root',
				'Upload directory must not be inside the public static directory',
				{ status: 500, details: { root: resolvedRoot } }
			);
		}
	}
	// Belt-and-braces for absolute paths that clearly identify a public tree.
	const normalized = resolvedRoot.split(sep).join('/').toLowerCase();
	if (
		segments.includes('static') ||
		normalized === '/app/static' ||
		normalized.startsWith('/app/static/') ||
		normalized.includes('/web/static/')
	) {
		throw new ConfigError(
			'upload.insecure_root',
			'Upload directory must not be inside the public static directory',
			{ status: 500, details: { root: resolvedRoot } }
		);
	}
}

export function resolveUploadConfig(
	env: UploadEnv = process.env,
	overrides: UploadConfigOverrides = {}
): UploadConfig {
	const configuredRoot =
		overrides.root ??
		(typeof env.UPLOAD_DIR === 'string' && env.UPLOAD_DIR.trim().length > 0
			? env.UPLOAD_DIR.trim()
			: DEFAULT_UPLOAD_DIR);
	const root = resolve(configuredRoot);
	assertNotPublicStaticRoot(root);

	const envMax = parsePositiveInteger(env.UPLOAD_MAX_BYTES);
	const maxBytes = overrides.maxBytes ?? envMax ?? DEFAULT_MAX_UPLOAD_BYTES;
	if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
		throw new ConfigError('upload.invalid_max_bytes', 'Maximum upload size must be a positive integer', {
			status: 500
		});
	}

	const envTemp = parseNonNegativeInteger(env.UPLOAD_TEMP_GRACE_MS);
	const tempGraceMs =
		overrides.tempGraceMs ?? (envTemp === null ? DEFAULT_TEMP_GRACE_MS : envTemp);
	if (!Number.isSafeInteger(tempGraceMs) || tempGraceMs < 0) {
		throw new ConfigError('upload.invalid_temp_grace', 'Upload temp grace must be a non-negative integer', {
			status: 500
		});
	}
	return { root, maxBytes, tempGraceMs };
}
