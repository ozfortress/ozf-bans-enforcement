#!/usr/bin/env node
// Secret/PII scan for the synthetic legacy fixture.
//
// 1. Always checks self-constraints: every email uses .test, every IPv4 uses
//    RFC 5737 TEST-NET/loopback, every $2y$ hash is the known synthetic hash,
//    every numeric SteamID uses the synthetic 900000000+ range.
// 2. When --dump <path> (or DUMP_SQL_PATH) is given, extracts sensitive values
//    from the real dump and fails if ANY of them appear in the fixture.
//    Real values are never printed; only category names and counts.
//
// Usage:
//   node tests/scripts/scan-fixture-pii.mjs --dump E:/path/to/dump.sql
//   pnpm --dir web test:pii-scan

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
	const args = { fixture: resolve(here, '../fixtures/legacy-sample.sql'), dump: process.env.DUMP_SQL_PATH ?? null };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--fixture' && argv[i + 1]) {
			args.fixture = resolve(argv[++i]);
		} else if (arg === '--dump' && argv[i + 1]) {
			args.dump = resolve(argv[++i]);
		} else if (arg === '--help' || arg === '-h') {
			console.log('Usage: scan-fixture-pii.mjs [--fixture <path>] [--dump <path>]');
			process.exit(0);
		} else {
			console.error(`unknown argument: ${arg}`);
			process.exit(2);
		}
	}
	return args;
}

const SYNTHETIC_HASH = '$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De';
// TEST-NET ranges plus the deliberate invalid-IP sentinel 999.999.999.999.
const ALLOWED_IPS = [
	/^192\.0\.2\.\d{1,3}$/,
	/^198\.51\.100\.\d{1,3}$/,
	/^203\.0\.113\.\d{1,3}$/,
	/^999\.999\.999\.999$/
];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const HASH_RE = /\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g;
const STEAM_RE = /STEAM_[0-9]:[0-9]:([0-9]+)/g;
const INSERT_BLOCK_RE = /INSERT INTO\s+\`([^\`]+)\`\s+VALUES\s*([\s\S]*?);/g;
const SQL_STRING_RE = /'((?:[^'\\]|\\.|'')*)'/g;

function unique(values) {
	return [...new Set(values)];
}

function extractSqlInsertStrings(sql) {
	const values = [];
	for (const match of sql.matchAll(INSERT_BLOCK_RE)) {
		const block = match[2];
		for (const str of block.matchAll(SQL_STRING_RE)) {
			values.push(str[1].replace(/\\'/g, "'").replace(/''/g, "'"));
		}
	}
	return values;
}

function selfCheck(fixture) {
	const failures = [];
	const emails = unique(fixture.match(EMAIL_RE) ?? []);
	for (const email of emails) {
		if (!email.toLowerCase().endsWith('.test')) failures.push({ category: 'email', value: email });
	}
	const ips = unique(fixture.match(IPV4_RE) ?? []);
	for (const ip of ips) {
		if (!ALLOWED_IPS.some((re) => re.test(ip))) failures.push({ category: 'ip', value: ip });
	}
	const hashes = unique(fixture.match(HASH_RE) ?? []);
	for (const hash of hashes) {
		if (hash !== SYNTHETIC_HASH) failures.push({ category: 'bcrypt-hash', value: '<redacted>' });
	}
	const steamIds = [];
	for (const match of fixture.matchAll(STEAM_RE)) {
		const id = match[1];
		steamIds.push(match[0]);
		if (/^\d+$/.test(id) && !id.startsWith('900000')) {
			failures.push({ category: 'steamid', value: match[0] });
		}
	}
	return {
		failures,
		summary: {
			emails: emails.length,
			ips: ips.length,
			bcryptHashes: hashes.length,
			steamIds: steamIds.length
		}
	};
}

function extractDumpSensitive(dump) {
	const emails = unique(dump.match(EMAIL_RE) ?? []);
	const ips = unique(dump.match(IPV4_RE) ?? []);
	const hashes = unique(dump.match(HASH_RE) ?? []);
	const steamIds = unique([...dump.matchAll(STEAM_RE)].map((m) => m[0].trim()));
	const insertStrings = unique(
		extractSqlInsertStrings(dump).filter((value) => {
			const trimmed = value.trim();
			if (trimmed.length < 6) return false;
			if (/^(unnamed|STEAM_ID_SERVER|CONSOLE)$/i.test(trimmed)) return false;
			// Legacy setting keys (config.*, smtp.*, ...) are schema vocabulary, not PII.
			if (/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(trimmed)) return false;
			return true;
		})
	);
	return { emails, ips, hashes, steamIds, insertStrings };
}

function compareWithDump(fixture, dump) {
	const real = extractDumpSensitive(dump);
	const selfFailures = selfCheck(fixture).failures.map((f) => ({ category: `real-${f.category}`, value: f.value }));
	const pets = [];
	const fixtureStrings = new Set(extractSqlInsertStrings(fixture));

	for (const email of real.emails) {
		if (fixture.toLowerCase().includes(email.toLowerCase())) pets.push({ category: 'real-email' });
	}
	for (const ip of real.ips) {
		if (fixture.includes(ip)) pets.push({ category: 'real-ip' });
	}
	for (const steamId of real.steamIds) {
		if (fixture.includes(steamId)) pets.push({ category: 'real-steamid' });
	}
	for (const hash of real.hashes) {
		if (fixture.includes(hash)) pets.push({ category: 'real-bcrypt-hash' });
	}
	for (const value of real.insertStrings) {
		if (fixtureStrings.has(value) || (value.length >= 8 && fixture.includes(value))) {
			pets.push({ category: 'real-data-string' });
		}
	}

	return {
		failures: [...selfFailures, ...pets],
		realValueCounts: {
			emails: real.emails.length,
			ips: real.ips.length,
			bcryptHashes: real.hashes.length,
			steamIds: real.steamIds.length,
			insertStrings: real.insertStrings.length
		}
	};
}

const args = parseArgs(process.argv.slice(2));
const fixture = readFileSync(args.fixture, 'utf8');
const self = selfCheck(fixture);
const result = {
	fixture: args.fixture,
	summary: self.summary,
	selfCheckFailures: self.failures.length,
	dumpCompared: Boolean(args.dump)
};

let failures = self.failures;
if (args.dump) {
	const dump = readFileSync(args.dump, 'utf8');
	const compared = compareWithDump(fixture, dump);
	failures = compared.failures;
	result.realValueCounts = compared.realValueCounts;
}
result.piiFailures = failures.length;

if (failures.length > 0) {
	result.ok = false;
	result.failureCategories = failures.map((f) => f.category);
	console.log(JSON.stringify(result, null, 2));
	process.exit(1);
} else {
	result.ok = true;
	console.log(JSON.stringify(result, null, 2));
}
