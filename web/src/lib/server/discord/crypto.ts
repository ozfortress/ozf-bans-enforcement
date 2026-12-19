/**
 * Webhook URL encryption at rest (AES-256-GCM).
 *
 * The key comes from `APP_ENCRYPTION_KEY` (32 bytes as base64/base64url or
 * 64 hex characters). Plaintext URLs are only ever held in memory for an
 * outbound request; stored rows keep the `v1.<iv>.<tag>.<ciphertext>` envelope
 * and a masked hint. Errors and logs never include the URL, key, or ciphertext.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ConfigError } from '../errors';

export type EncryptionEnv = Readonly<Record<string, string | undefined>>;

const ENVELOPE_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export const MAX_WEBHOOK_URL_LENGTH = 2048;

/** Resolve and validate the 32-byte encryption key, failing closed. */
export function resolveEncryptionKey(env: EncryptionEnv = process.env): Buffer {
	const raw = (env.APP_ENCRYPTION_KEY ?? '').trim();
	if (raw === '') {
		throw new ConfigError(
			'discord.encryption_key_missing',
			'Discord webhook encryption key is not configured',
			{ status: 500 }
		);
	}
	let key: Buffer;
	if (/^[0-9a-fA-F]{64}$/.test(raw)) {
		key = Buffer.from(raw, 'hex');
	} else {
		const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
		key = Buffer.from(normalized, 'base64');
	}
	if (key.length !== KEY_BYTES) {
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

/** Masked hint safe to show in the admin UI or store beside ciphertext. */
export function maskWebhookUrl(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return '****';
	}
	const segments = parsed.pathname.split('/').filter(Boolean);
	const last = segments.pop() ?? '';
	const suffix = last.length > 4 ? last.slice(-4) : '';
	const maskedLast = suffix === '' ? '****' : `****${suffix}`;
	const path = segments.length > 0 ? `/${segments.join('/')}/${maskedLast}` : `/${maskedLast}`;
	return `${parsed.protocol}//${parsed.host}${path}`;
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
