import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../helpers/clock';
import { ConfigError } from '../../../src/lib/server/errors';
import {
	MAX_DISCORD_RETRY_AFTER_MS,
	MAX_URL_HINT_LENGTH,
	assertSafeUrlHint,
	buildDiscordEventPayload,
	computeDiscordBackoffMs,
	decryptWebhookUrl,
	encryptWebhookUrl,
	formatDiscordDuration,
	isValidWebhookUrl,
	maskWebhookUrl,
	parseRetryAfterMs,
	planDiscordAttempt,
	resolveEncryptionKey,
	sanitizeDiscordDisplayName,
	sanitizeDiscordErrorCode,
	type DiscordHttpOutcome
} from '../../../src/lib/server/discord';

const KEY = randomBytes(32).toString('base64');
const ENV = { APP_ENCRYPTION_KEY: KEY };
const WEBHOOK_URL = 'https://discord.com/api/webhooks/123456789/synthetic-secret-token-value';

function failure(overrides: Partial<DiscordHttpOutcome> = {}): DiscordHttpOutcome {
	return { ok: false, status: 500, errorCode: 'http_500', retryAfterMs: null, ...overrides };
}

describe('Discord worker scheduling (fake clock, no real waits)', () => {
	it('computes bounded exponential backoff and advances only with the fake clock', () => {
		const clock = new FakeClock('2026-12-19T00:00:00.000Z');
		const base = 30_000;
		const max = 120_000;
		expect(computeDiscordBackoffMs(base, max, 1)).toBe(30_000);
		expect(computeDiscordBackoffMs(base, max, 2)).toBe(60_000);
		expect(computeDiscordBackoffMs(base, max, 3)).toBe(120_000);
		expect(computeDiscordBackoffMs(base, max, 8)).toBe(120_000);

		const delays: number[] = [];
		let priorAttempts = 0;
		for (let attempt = 1; attempt <= 4; attempt += 1) {
			const decision = planDiscordAttempt({
				outcome: failure({ status: 503, errorCode: 'http_503' }),
				priorAttempts,
				maxAttempts: 6,
				retryBaseMs: base,
				maxRetryDelayMs: max
			});
			expect(decision.kind).toBe('retry');
			if (decision.kind === 'retry') {
				delays.push(decision.delayMs);
				const nextAttemptAt = new Date(clock.nowMs() + decision.delayMs);
				expect(nextAttemptAt.getTime() - clock.nowMs()).toBe(decision.delayMs);
				clock.set(nextAttemptAt);
			}
			priorAttempts += 1;
		}
		expect(delays).toEqual([30_000, 60_000, 120_000, 120_000]);
		expect(clock.now().toISOString()).toBe('2026-12-19T00:05:30.000Z');
	});

	it('honors 429 Retry-After exactly and falls back to exponential backoff when invalid or too large', () => {
		const decision = planDiscordAttempt({
			outcome: failure({ status: 429, errorCode: 'rate_limited', retryAfterMs: 3_500 }),
			priorAttempts: 0,
			maxAttempts: 5,
			retryBaseMs: 30_000,
			maxRetryDelayMs: 600_000
		});
		expect(decision).toEqual({
			kind: 'retry',
			attempts: 1,
			delayMs: 3_500,
			errorCode: 'rate_limited'
		});

		const boundary = planDiscordAttempt({
			outcome: failure({
				status: 429,
				errorCode: 'rate_limited',
				retryAfterMs: MAX_DISCORD_RETRY_AFTER_MS
			}),
			priorAttempts: 0,
			maxAttempts: 5,
			retryBaseMs: 30_000,
			maxRetryDelayMs: 600_000
		});
		expect(boundary).toMatchObject({ kind: 'retry', delayMs: MAX_DISCORD_RETRY_AFTER_MS });

		for (const badValue of [
			MAX_DISCORD_RETRY_AFTER_MS + 1,
			-1,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			null
		]) {
			const fallback = planDiscordAttempt({
				outcome: failure({
					status: 429,
					errorCode: 'rate_limited',
					retryAfterMs: badValue
				}),
				priorAttempts: 0,
				maxAttempts: 5,
				retryBaseMs: 30_000,
				maxRetryDelayMs: 600_000
			});
			expect(fallback, String(badValue)).toEqual({
				kind: 'retry',
				attempts: 1,
				delayMs: 30_000,
				errorCode: 'rate_limited'
			});
		}
		// Higher attempt numbers use the same bounded exponential schedule.
		const laterFallback = planDiscordAttempt({
			outcome: failure({ status: 429, errorCode: 'rate_limited', retryAfterMs: null }),
			priorAttempts: 2,
			maxAttempts: 5,
			retryBaseMs: 30_000,
			maxRetryDelayMs: 600_000
		});
		expect(laterFallback).toEqual({
			kind: 'retry',
			attempts: 3,
			delayMs: 120_000,
			errorCode: 'rate_limited'
		});
	});

	it('dead-letters permanent 4xx immediately and transient failures at max attempts', () => {
		const permanent = planDiscordAttempt({
			outcome: failure({ status: 400, errorCode: 'http_400' }),
			priorAttempts: 0,
			maxAttempts: 5,
			retryBaseMs: 30_000,
			maxRetryDelayMs: 600_000
		});
		expect(permanent).toEqual({
			kind: 'dead_letter',
			attempts: 1,
			errorCode: 'http_400'
		});

		const exhausted = planDiscordAttempt({
			outcome: failure({ status: 500, errorCode: 'http_500' }),
			priorAttempts: 4,
			maxAttempts: 5,
			retryBaseMs: 30_000,
			maxRetryDelayMs: 600_000
		});
		expect(exhausted).toEqual({
			kind: 'dead_letter',
			attempts: 5,
			errorCode: 'http_500'
		});

		const timeout = planDiscordAttempt({
			outcome: { ok: false, status: null, errorCode: 'timeout', retryAfterMs: null },
			priorAttempts: 0,
			maxAttempts: 5,
			retryBaseMs: 30_000,
			maxRetryDelayMs: 600_000
		});
		expect(timeout).toEqual({
			kind: 'retry',
			attempts: 1,
			delayMs: 30_000,
			errorCode: 'timeout'
		});

		const delivered = planDiscordAttempt({
			outcome: { ok: true, status: 204, errorCode: null, retryAfterMs: null },
			priorAttempts: 1,
			maxAttempts: 5,
			retryBaseMs: 30_000,
			maxRetryDelayMs: 600_000
		});
		expect(delivered).toEqual({ kind: 'delivered', attempts: 2, errorCode: null });
	});

	it('parses Retry-After seconds within bounds and rejects hostile values', () => {
		expect(parseRetryAfterMs('3')).toBe(3_000);
		expect(parseRetryAfterMs(1.5)).toBe(1_500);
		expect(parseRetryAfterMs('0')).toBe(0);
		expect(parseRetryAfterMs(String(MAX_DISCORD_RETRY_AFTER_MS / 1000))).toBe(
			MAX_DISCORD_RETRY_AFTER_MS
		);
		expect(parseRetryAfterMs(String(MAX_DISCORD_RETRY_AFTER_MS / 1000 + 1))).toBeNull();
		expect(parseRetryAfterMs('100000000000000')).toBeNull();
		expect(parseRetryAfterMs('1e100')).toBeNull();
		expect(parseRetryAfterMs('soon')).toBeNull();
		expect(parseRetryAfterMs('not-a-delay')).toBeNull();
		expect(parseRetryAfterMs('-5')).toBeNull();
		expect(parseRetryAfterMs(-5)).toBeNull();
		expect(parseRetryAfterMs('')).toBeNull();
		expect(parseRetryAfterMs(new Date(Date.now() - 60_000).toUTCString())).toBeNull();
		expect(parseRetryAfterMs(new Date(Date.now() + 60_000).toUTCString())).toBeGreaterThan(0);
		expect(sanitizeDiscordErrorCode('http_500')).toBe('http_500');
		expect(sanitizeDiscordErrorCode('timeout')).toBe('timeout');
		expect(sanitizeDiscordErrorCode(WEBHOOK_URL)).toBeNull();
		expect(sanitizeDiscordErrorCode('https://discord.com/api/webhooks/1/token')).toBeNull();
		expect(sanitizeDiscordErrorCode('failed at /api/webhooks/1/token')).toBeNull();
	});
});

describe('Discord embed payload redaction', () => {
	it('includes only allowlisted moderation fields and never sensitive values', () => {
		const sensitive = {
			ip: '192.0.2.55',
			email: 'private-player@example.test',
			passwordHash: '$2y$10$synthetic-hash-never-embed',
			notes: 'private moderator note never embed',
			webhookUrl: WEBHOOK_URL,
			smtpPassword: 'synthetic-smtp-secret'
		};
		const input = {
			eventType: 'ban.created' as const,
			entityType: 'ban',
			entityId: 42,
			playerName: 'Synthetic Player',
			reason: 'Synthetic reason',
			durationSeconds: 7_776_000,
			isPermanent: false,
			endsAt: '2027-03-19T00:00:00.000Z',
			adminDisplay: 'Synthetic Admin',
			deepLink: 'https://bans.synthetic.test/bans/42',
			occurredAt: '2026-12-19T00:00:00.000Z',
			publicBaseUrl: 'https://bans.synthetic.test',
			...sensitive
		};
		const payload = buildDiscordEventPayload(input);
		const serialized = JSON.stringify(payload);
		for (const value of Object.values(sensitive)) {
			expect(serialized).not.toContain(value);
		}
		expect(serialized).not.toContain('192.0.2.55');
		expect(serialized).not.toContain('example.test');
		expect(serialized).not.toContain('$2y$');
		expect(payload.allowed_mentions).toEqual({ parse: [] });
		const embed = payload.embeds[0];
		const fields = Object.fromEntries(embed.fields.map((field) => [field.name, field.value]));
		expect(fields.Event).toBe('ban.created');
		expect(fields.Player).toBe('Synthetic Player');
		expect(fields.Reason).toBe('Synthetic reason');
		expect(fields.Duration).toBe('90 days');
		expect(fields.Expires).toBe('2027-03-19T00:00:00.000Z');
		expect(fields.Admin).toBe('Synthetic Admin');
		expect(fields.Link).toBe('https://bans.synthetic.test/bans/42');
		expect(embed.timestamp).toBe('2026-12-19T00:00:00.000Z');
	});

	it('drops raw playerIdentity and redacts sensitive shapes in player/admin display fields', () => {
		const bcrypt = '$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De';
		const extra = {
			playerIdentity: '192.0.2.88',
			steamIdentity: 'STEAM_0:0:900000088'
		};
		const payload = buildDiscordEventPayload({
			eventType: 'ban.created',
			entityType: 'ban',
			entityId: 88,
			playerName: `Safe Player 192.0.2.44 player@example.test ${bcrypt}`,
			adminDisplay: `Safe Admin https://discord.com/api/webhooks/9/synthetic-token 203.0.113.9`,
			reason: 'Synthetic reason',
			...extra
		});
		const serialized = JSON.stringify(payload);
		for (const forbidden of [
			'192.0.2.88',
			'192.0.2.44',
			'player@example.test',
			bcrypt,
			'https://discord.com/api/webhooks/9/synthetic-token',
			'203.0.113.9',
			'STEAM_0:0:900000088'
		]) {
			expect(serialized).not.toContain(forbidden);
		}
		const fields = Object.fromEntries(
			payload.embeds[0].fields.map((field) => [field.name, field.value])
		);
		expect(fields.Player).toContain('Safe Player');
		expect(fields.Player).toContain('[redacted]');
		expect(fields.Admin).toContain('Safe Admin');
		expect(fields.Admin).toContain('[redacted]');
		expect(sanitizeDiscordDisplayName('192.0.2.44')).not.toContain('192.0.2.44');
		expect(sanitizeDiscordDisplayName('Player-192.0.2.55')).toBe('[redacted]');
		expect(sanitizeDiscordDisplayName('Admin_198.51.100.77')).toBe('[redacted]');
		expect(sanitizeDiscordDisplayName('192.0.2.55-host')).toBe('[redacted]');
		expect(sanitizeDiscordDisplayName('SafePlayer-192.0.2.55-Name')).toBe(
			'[redacted]'
		);
		expect(sanitizeDiscordDisplayName('Sk-0123456789abcdef0123456789abcdef-Name')).toBe(
			'[redacted]'
		);
		expect(sanitizeDiscordDisplayName('player@example.test')).not.toContain('example.test');
		expect(sanitizeDiscordDisplayName(bcrypt)).not.toContain('$2y$');
		expect(sanitizeDiscordDisplayName('Safe Player')).toBe('Safe Player');
	});

	it('uses allowlist tokenization to redact IPv6, quoted emails, URLs, paths, hashes, and IPs', () => {
		const bcrypt = '$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De';
		const sensitiveValues = [
			'::1',
			'::abcd',
			'[::1]',
			'2001:db8::1',
			'::ffff:192.0.2.1',
			'"foo bar"@example.com',
			'<quoted@example.com>',
			'player@example.test',
			'//discord.com/api/webhooks/1/body-token-secret',
			'http://127.0.0.1:18080/api/webhooks/1/tok',
			'https://discord.com/api/webhooks/1/tok',
			'mailto:admin@example.com',
			'/api/webhooks/9/body-token-secret',
			'198.51.100.77',
			'Player-192.0.2.55',
			'Admin_198.51.100.77',
			'192.0.2.55-host',
			bcrypt
		];
		for (const sensitive of sensitiveValues) {
			const cleaned = sanitizeDiscordDisplayName(`Safe Player ${sensitive} Name`);
			expect(cleaned, sensitive).not.toContain(sensitive);
			expect(cleaned, sensitive).toContain('Safe Player');
			expect(cleaned, sensitive).toContain('Name');
			expect(cleaned, sensitive).not.toContain('example.com');
		}
		expect(sanitizeDiscordDisplayName('::1')).toBe('[redacted]');
		expect(sanitizeDiscordDisplayName('::abcd')).toBe('[redacted]');
		expect(sanitizeDiscordDisplayName('"foo bar"@example.com')).toBe(
			'[redacted] [redacted]'
		);
		expect(sanitizeDiscordDisplayName('//discord.com/api/webhooks/1/tok')).toBe(
			'[redacted]'
		);
		for (const safe of [
			'Synthetic Player',
			'ozfortress Admin',
			'名字',
			'Player_1',
			"O'Brien",
			'xX_Pro-Xx',
			'Emoji 🎮 Player'
		]) {
			expect(sanitizeDiscordDisplayName(safe), safe).toBe(safe);
		}
	});

	it('bounds masked URL hints to 64 characters without leaking paths or tokens', () => {
		const longToken = `secret-${'a'.repeat(160)}`;
		const longUrl = `https://discord.com/api/webhooks/123456789/${longToken}`;
		const hint = maskWebhookUrl(longUrl);
		expect(hint.length).toBeLessThanOrEqual(MAX_URL_HINT_LENGTH);
		expect(hint).not.toContain(longToken);
		expect(hint).not.toContain('api/webhooks');
		expect(hint).toContain('discord.com');

		const longHostUrl = `https://${'a'.repeat(120)}.example.test/api/webhooks/1/token-tail-9876`;
		const longHostHint = maskWebhookUrl(longHostUrl);
		expect(longHostHint.length).toBeLessThanOrEqual(MAX_URL_HINT_LENGTH);
		expect(longHostHint).not.toContain('a'.repeat(120));
		expect(longHostHint).toContain('****9876');

		expect(maskWebhookUrl('https://discord.com/api/webhooks/1/abcd').length).toBeLessThanOrEqual(
			MAX_URL_HINT_LENGTH
		);
		expect(maskWebhookUrl('not a url')).toBe('****');

		let caught: unknown;
		try {
			assertSafeUrlHint('x'.repeat(MAX_URL_HINT_LENGTH + 1));
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(ConfigError);
		expect((caught as ConfigError).code).toBe('discord.webhook_url_invalid');
		expect(assertSafeUrlHint('x'.repeat(MAX_URL_HINT_LENGTH)).length).toBe(
			MAX_URL_HINT_LENGTH
		);
	});

	it('marks permanent punishments and derives a deep link when omitted', () => {
		const payload = buildDiscordEventPayload({
			eventType: 'ban.expired',
			entityType: 'ban',
			entityId: 7,
			playerName: 'Permanent Player',
			reason: 'Permanent reason',
			isPermanent: true,
			adminDisplay: 'Admin Two',
			publicBaseUrl: 'https://bans.synthetic.test/'
		});
		const fields = Object.fromEntries(
			payload.embeds[0].fields.map((field) => [field.name, field.value])
		);
		expect(fields.Duration).toBe('Permanent');
		expect(fields.Expires).toBe('Never');
		expect(fields.Link).toBe('https://bans.synthetic.test/bans/7');
		expect(formatDiscordDuration(7_200)).toBe('2 hours');
	});
});

describe('Discord webhook URL encryption at rest', () => {
	it('accepts strict base64, base64url, and 64-hex keys and rejects malformed keys', () => {
		const keyBytes = randomBytes(32);
		const base64 = keyBytes.toString('base64');
		const base64Url = keyBytes.toString('base64url');
		const hex = keyBytes.toString('hex');
		expect(base64).toHaveLength(44);
		expect(base64Url).toHaveLength(43);
		expect(hex).toHaveLength(64);
		for (const value of [base64, base64Url, hex]) {
			const resolved = resolveEncryptionKey({ APP_ENCRYPTION_KEY: value });
			expect(resolved.equals(keyBytes)).toBe(true);
			const envelope = encryptWebhookUrl(WEBHOOK_URL, { APP_ENCRYPTION_KEY: value });
			expect(decryptWebhookUrl(envelope, { APP_ENCRYPTION_KEY: value })).toBe(WEBHOOK_URL);
		}

		const invalidKeys = [
			'A'.repeat(43) + '!',
			base64.slice(0, 10) + ' ' + base64.slice(10),
			' ' + base64,
			base64 + '\n',
			base64.slice(0, 43) + '==',
			base64.slice(0, 20) + '=' + base64.slice(21),
			'A'.repeat(42) + 'B',
			randomBytes(31).toString('base64'),
			randomBytes(33).toString('base64'),
			'0'.repeat(64) + '0',
			'0'.repeat(64).slice(0, 63) + 'g',
			'   '
		];
		for (const value of invalidKeys) {
			let caught: unknown;
			try {
				resolveEncryptionKey({ APP_ENCRYPTION_KEY: value });
			} catch (error) {
				caught = error;
			}
			expect(caught, JSON.stringify(value)).toBeInstanceOf(ConfigError);
			expect((caught as ConfigError).code).toBe('discord.encryption_key_invalid');
			if (value.trim() !== '') {
				expect(String((caught as ConfigError).message)).not.toContain(value.trim());
			}
		}

		for (const env of [{}, { APP_ENCRYPTION_KEY: '' }]) {
			let caught: unknown;
			try {
				resolveEncryptionKey(env);
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(ConfigError);
			expect((caught as ConfigError).code).toBe('discord.encryption_key_missing');
		}
		// Padded base64url is also canonical and accepted.
		expect(
			resolveEncryptionKey({ APP_ENCRYPTION_KEY: base64Url + '=' }).equals(keyBytes)
		).toBe(true);
	});

	it('round-trips AES-256-GCM ciphertext without storing the plaintext URL', () => {
		const envelope = encryptWebhookUrl(WEBHOOK_URL, ENV);
		expect(envelope.startsWith('v1.')).toBe(true);
		expect(envelope).not.toContain(WEBHOOK_URL);
		expect(envelope).not.toContain('synthetic-secret-token-value');
		expect(decryptWebhookUrl(envelope, ENV)).toBe(WEBHOOK_URL);

		// Random IV means the same URL encrypts differently each time.
		expect(encryptWebhookUrl(WEBHOOK_URL, ENV)).not.toBe(envelope);

		const hint = maskWebhookUrl(WEBHOOK_URL);
		expect(hint).not.toContain('synthetic-secret-token-value');
		expect(hint).toContain('discord.com');
		expect(hint.endsWith('****alue')).toBe(true);

		expect(isValidWebhookUrl(WEBHOOK_URL)).toBe(true);
		expect(isValidWebhookUrl('http://127.0.0.1:18080/api/webhooks/1/synthetic')).toBe(true);
		expect(isValidWebhookUrl('ftp://example.test/hook')).toBe(false);
		expect(isValidWebhookUrl('not a url')).toBe(false);
	});

	it('fails closed when the key is missing, invalid, or ciphertext is tampered', () => {
		const missing = (() => {
			try {
				encryptWebhookUrl(WEBHOOK_URL, {});
				return null;
			} catch (error) {
				return error;
			}
		})();
		expect(missing).toBeInstanceOf(ConfigError);
		expect((missing as ConfigError).code).toBe('discord.encryption_key_missing');
		expect(String((missing as ConfigError).message)).not.toContain(WEBHOOK_URL);
		expect(JSON.stringify((missing as ConfigError).details ?? {})).not.toContain(WEBHOOK_URL);

		let invalid: unknown;
		try {
			encryptWebhookUrl(WEBHOOK_URL, { APP_ENCRYPTION_KEY: 'too-short' });
		} catch (error) {
			invalid = error;
		}
		expect(invalid).toBeInstanceOf(ConfigError);
		expect((invalid as ConfigError).code).toBe('discord.encryption_key_invalid');
		expect(String((invalid as ConfigError).message)).not.toContain('too-short');

		const envelope = encryptWebhookUrl(WEBHOOK_URL, ENV);
		const parts = envelope.split('.');
		const tampered = [parts[0], parts[1], parts[2], `${parts[3]}AAAA`].join('.');
		let decryptError: unknown;
		try {
			decryptWebhookUrl(tampered, ENV);
		} catch (error) {
			decryptError = error;
		}
		expect(decryptError).toBeInstanceOf(ConfigError);
		expect((decryptError as ConfigError).code).toBe('discord.webhook_url_decrypt_failed');
		expect(String((decryptError as ConfigError).message)).not.toContain(WEBHOOK_URL);

		// A different key also fails closed.
		let wrongKeyError: unknown;
		try {
			decryptWebhookUrl(envelope, { APP_ENCRYPTION_KEY: randomBytes(32).toString('hex') });
		} catch (error) {
			wrongKeyError = error;
		}
		expect(wrongKeyError).toBeInstanceOf(ConfigError);
		expect((wrongKeyError as ConfigError).code).toBe('discord.webhook_url_decrypt_failed');
	});
});
