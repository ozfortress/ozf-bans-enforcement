/**
 * Webhook URL encryption at rest (AES-256-GCM).
 *
 * The key comes from `APP_ENCRYPTION_KEY` (32 bytes as base64/base64url or
 * 64 hex characters). Plaintext URLs are only ever held in memory for an
 * outbound request; stored rows keep the `v1.<iv>.<tag>.<ciphertext>` envelope
 * and a masked hint. Errors and logs never include the URL, key, or ciphertext.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { ConfigError } from '../errors';

export type EncryptionEnv = Readonly<Record<string, string | undefined>>;

const ENVELOPE_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export const MAX_WEBHOOK_URL_LENGTH = 2048;
export const MAX_URL_HINT_LENGTH = 64;

/**
 * Strictly decode a 32-byte key from 64 hex characters or canonical
 * base64/base64url (optionally padded). Node's base64 decoder is lenient, so
 * syntax, padding, canonical bits, and decoded length are all checked here.
 */
function decodeStrictEncryptionKey(raw: string): Buffer | null {
	if (/^[0-9a-fA-F]{64}$/.test(raw)) {
		return Buffer.from(raw, 'hex');
	}
	const standard = /^[A-Za-z0-9+/]+={0,2}$/.test(raw);
	const urlsafe = /^[A-Za-z0-9_-]+={0,2}$/.test(raw);
	if (!standard && !urlsafe) return null;
	const unpadded = raw.replace(/=+$/, '');
	const padding = raw.slice(unpadded.length);
	if (unpadded.length === 0) return null;
	const remainder = unpadded.length % 4;
	if (remainder === 1) return null;
	const neededPadding = (4 - remainder) % 4;
	if (padding.length > 0) {
		if (raw.length % 4 !== 0) return null;
		if (padding.length !== neededPadding) return null;
	}
	const normalized = `${unpadded.replace(/-/g, '+').replace(/_/g, '/')}${'='.repeat(neededPadding)}`;
	const bytes = Buffer.from(normalized, 'base64');
	const canonical = standard ? bytes.toString('base64').replace(/=+$/, '') : bytes.toString('base64url');
	if (canonical !== unpadded) return null;
	return bytes;
}

/** Resolve and validate the 32-byte encryption key, failing closed. */
export function resolveEncryptionKey(env: EncryptionEnv = process.env): Buffer {
	const raw = env.APP_ENCRYPTION_KEY ?? '';
	if (raw === '') {
		throw new ConfigError(
			'discord.encryption_key_missing',
			'Discord webhook encryption key is not configured',
			{ status: 500 }
		);
	}
	if (/\s/.test(raw)) {
		throw new ConfigError(
			'discord.encryption_key_invalid',
			'Discord webhook encryption key must decode to 32 bytes',
			{ status: 500 }
		);
	}
	const key = decodeStrictEncryptionKey(raw);
	if (!key || key.length !== KEY_BYTES) {
		throw new ConfigError(
			'discord.encryption_key_invalid',
			'Discord webhook encryption key must decode to 32 bytes',
			{ status: 500 }
		);
	}
	return key;
}

/** True when a webhook URL is an absolute http(s) URL within a sane size. */
export function isValidWebhookUrl(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const trimmed = value.trim();
	if (trimmed === '' || trimmed.length > MAX_WEBHOOK_URL_LENGTH) return false;
	if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return false;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return false;
	}
	return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== '';
}

/** Validate a URL without echoing it in the error details or message. */
export function assertValidWebhookUrl(value: unknown): string {
	if (!isValidWebhookUrl(value)) {
		throw new ConfigError(
			'discord.webhook_url_invalid',
			'Discord webhook URL must be a valid http(s) URL',
			{ status: 400 }
		);
	}
	return value.trim();
}

/**
 * Masked hint safe to show in the admin UI or store beside ciphertext.
 * Always returns a bounded value (<= 64 chars) containing only the scheme,
 * host (possibly truncated), a masked tail, and a short hash when needed;
 * the full path/token is never included.
 */
export function maskWebhookUrl(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return '****';
	}
	const segments = parsed.pathname.split('/').filter(Boolean);
	const last = segments.length > 0 ? segments[segments.length - 1] : '';
	const suffix = last.length > 4 ? last.slice(-4) : '';
	const tail = suffix === '' ? '****' : `****${suffix}`;
	const prefix = `${parsed.protocol}//${parsed.host}`;
	const simple = `${prefix}/${tail}`;
	if (simple.length <= MAX_URL_HINT_LENGTH) return simple;
	const digest = createHash('sha256')
		.update(`${prefix}${parsed.pathname}`)
		.digest('hex')
		.slice(0, 12);
	const fixedLength = 1 + tail.length + 1 + digest.length;
	const prefixRoom = Math.max(0, MAX_URL_HINT_LENGTH - fixedLength);
	return `${prefix.slice(0, prefixRoom)}/${tail}#${digest}`.slice(0, MAX_URL_HINT_LENGTH);
}

/** Validate a masked hint before persistence; never echoes the URL. */
export function assertSafeUrlHint(hint: string): string {
	if (typeof hint !== 'string' || hint.length === 0 || hint.length > MAX_URL_HINT_LENGTH) {
		throw new ConfigError(
			'discord.webhook_url_invalid',
			'Discord webhook URL could not be stored safely',
			{ status: 400 }
		);
	}
	return hint;
}

/** Encrypt a webhook URL into the storage envelope. */
export function encryptWebhookUrl(url: string, env: EncryptionEnv = process.env): string {
	const key = resolveEncryptionKey(env);
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
	const ciphertext = Buffer.concat([cipher.update(url, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	return [
		ENVELOPE_VERSION,
		iv.toString('base64url'),
		tag.toString('base64url'),
		ciphertext.toString('base64url')
	].join('.');
}

/** Decrypt a stored webhook URL. Tampered or malformed envelopes fail closed. */
export function decryptWebhookUrl(envelope: string, env: EncryptionEnv = process.env): string {
	const key = resolveEncryptionKey(env);
	if (typeof envelope !== 'string') {
		throw new ConfigError(
			'discord.webhook_url_decrypt_failed',
			'Stored Discord webhook URL could not be decrypted',
			{ status: 500 }
		);
	}
	const parts = envelope.split('.');
	if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
		throw new ConfigError(
			'discord.webhook_url_decrypt_failed',
			'Stored Discord webhook URL could not be decrypted',
			{ status: 500 }
		);
	}
	const [, ivPart, tagPart, ciphertextPart] = parts;
	try {
		const iv = Buffer.from(ivPart, 'base64url');
		const tag = Buffer.from(tagPart, 'base64url');
		const ciphertext = Buffer.from(ciphertextPart, 'base64url');
		if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('bad envelope');
		const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
		decipher.setAuthTag(tag);
		const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
		return plaintext.toString('utf8');
	} catch {
		throw new ConfigError(
			'discord.webhook_url_decrypt_failed',
			'Stored Discord webhook URL could not be decrypted',
			{ status: 500 }
		);
	}
}
