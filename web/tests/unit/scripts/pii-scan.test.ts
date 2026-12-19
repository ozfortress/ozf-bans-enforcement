import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LEGACY_FIXTURE_PATH, TESTS_DIR } from '../../helpers/fixture';

const SCANNER = join(TESTS_DIR, 'scripts', 'scan-fixture-pii.mjs');

function runScanner(args: string[]) {
	return spawnSync(process.execPath, [SCANNER, ...args], { encoding: 'utf8' });
}

describe('fixture PII scan script', () => {
	it('passes against a dump with unrelated synthetic "real" values', () => {
		const dir = mkdtempSync(join(tmpdir(), 'ozf-pii-'));
		try {
			const dumpPath = join(dir, 'dump.sql');
			const fakeRealHash = '$2y$10$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWX';
			writeFileSync(
				dumpPath,
				"INSERT INTO `sb_admins` VALUES (1,'realadmin','STEAM_0:1:123456','" +
					fakeRealHash +
					"',1,'real.person@production.example');\n"
			);
			const result = runScanner(['--fixture', LEGACY_FIXTURE_PATH, '--dump', dumpPath]);
			expect(result.status).toBe(0);
			const parsed = JSON.parse(result.stdout) as { ok: boolean; dumpCompared: boolean };
			expect(parsed.ok).toBe(true);
			expect(parsed.dumpCompared).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('fails when the dump contains a value copied into the fixture', () => {
		const dir = mkdtempSync(join(tmpdir(), 'ozf-pii-'));
		try {
			const dumpPath = join(dir, 'dump.sql');
			writeFileSync(
				dumpPath,
				"INSERT INTO `sb_admins` VALUES (1,'realadmin','STEAM_0:0:900000001','',1,'owner@example.test');\n"
			);
			const result = runScanner(['--fixture', LEGACY_FIXTURE_PATH, '--dump', dumpPath]);
			expect(result.status).toBe(1);
			const parsed = JSON.parse(result.stdout) as { ok: boolean; failureCategories: string[] };
			expect(parsed.ok).toBe(false);
			expect(parsed.failureCategories).toEqual(
				expect.arrayContaining(['real-email', 'real-steamid'])
			);
			// Real values are never printed.
			expect(result.stdout).not.toContain('owner@example.test');
			expect(result.stdout).not.toContain('900000001');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('fails self-checks for non-.test emails or non-synthetic hashes', () => {
		const dir = mkdtempSync(join(tmpdir(), 'ozf-pii-'));
		try {
			const badFixture = join(dir, 'bad.sql');
			writeFileSync(
				badFixture,
				"INSERT INTO `sb_admins` VALUES (1,'x','STEAM_0:1:42','$2y$10$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'person@real-domain.example','198.18.0.5');\n"
			);
			const result = runScanner(['--fixture', badFixture]);
			expect(result.status).toBe(1);
			const parsed = JSON.parse(result.stdout) as { failureCategories: string[] };
			expect(parsed.failureCategories).toEqual(
				expect.arrayContaining(['email', 'ip', 'bcrypt-hash', 'steamid'])
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
