import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';

/**
 * Small server-side crypto helpers for auth. Deterministic hashing uses
 * SHA-256; session/reset/CSRF tokens are random 256-bit values. Passwords use
 * bcryptjs, which verifies legacy PHP `$2y$` hashes as well as `$2b$`/`$2a$`.
 */

export const BCRYPT_ROUNDS = 10;

let dummyHashPromise: Promise<string> | null = null;

export function randomToken(bytes = 32): string {
	if (!Number.isInteger(bytes) || bytes < 16) {
		throw new RangeError('randomToken requires at least 16 bytes');
	}
	return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
	return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacSha256Hex(secret: string, value: string): string {
	return createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

export function constantTimeEqual(a: string, b: string): boolean {
	if (typeof a !== 'string' || typeof b !== 'string') return false;
	const bufferA = Buffer.from(a, 'utf8');
	const bufferB = Buffer.from(b, 'utf8');
	if (bufferA.length !== bufferB.length) return false;
	return timingSafeEqual(bufferA, bufferB);
}

export function isBcryptHash(hash: string): boolean {
	return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash);
}

export async function hashPassword(password: string, rounds = BCRYPT_ROUNDS): Promise<string> {
	if (typeof password !== 'string' || password.length === 0) {
		throw new TypeError('password must be a non-empty string');
	}
	return bcrypt.hash(password, rounds);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
	if (typeof password !== 'string' || password.length === 0) return false;
	if (typeof hash !== 'string' || !isBcryptHash(hash)) return false;
	try {
		return await bcrypt.compare(password, hash);
	} catch {
		return false;
	}
}

/**
 * Constant-work fallback for unknown usernames so a missing account does not
 * skip bcrypt entirely. The dummy hash is generated once per process.
 */
export async function verifyDummyPassword(password: string): Promise<false> {
	if (!dummyHashPromise) {
		dummyHashPromise = bcrypt.hash(randomToken(24), BCRYPT_ROUNDS);
	}
	await bcrypt.compare(typeof password === 'string' ? password : '', await dummyHashPromise);
	return false;
}
