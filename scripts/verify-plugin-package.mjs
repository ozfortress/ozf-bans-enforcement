#!/usr/bin/env node
// Build, package, and validate the ozf_bans release archive.
//
// Default: fetch pinned sm-ripext headers, compile with SourceMod 1.12 spcomp,
// package build/ozf_bans.zip, then validate the archive contents.
// --package-only: package an already compiled build/plugin/ozf_bans.smx.
// --validate-archive <path>: validate an existing archive without packaging.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { compilePlugin, repoRoot, BUILD_DIR, OUTPUT_PATH } from "./verify-plugin-compile.mjs";

export const ARCHIVE_PATH = path.join(repoRoot, "build", "ozf_bans.zip");

export const ARCHIVE_FILES = [
	{ archivePath: "plugins/ozf_bans.smx", sourcePath: OUTPUT_PATH, binary: true },
	{ archivePath: "translations/ozf_bans.phrases.txt", sourcePath: path.join(repoRoot, "translations", "ozf_bans.phrases.txt") },
	{ archivePath: "scripting/ozf_bans.sp", sourcePath: path.join(repoRoot, "scripting", "ozf_bans.sp") },
	{ archivePath: "README.md", sourcePath: path.join(repoRoot, "README.md") },
	{ archivePath: "THIRD-PARTY-NOTICES.md", sourcePath: path.join(repoRoot, "THIRD-PARTY-NOTICES.md") },
	{ archivePath: "LICENSE.MD", sourcePath: path.join(repoRoot, "LICENSE.MD") },
];

const ALLOWED_ARCHIVE_PATHS = new Set(ARCHIVE_FILES.map((entry) => entry.archivePath));
const SMX_MAGIC = Buffer.from([0x46, 0x46, 0x50, 0x53]);
const DOS_DATE = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));
const DOS_TIME_ZERO = 0;
const DOS_DATE_VALUE = ((DOS_DATE.getUTCFullYear() - 1980) << 9) | ((DOS_DATE.getUTCMonth() + 1) << 5) | DOS_DATE.getUTCDate();

const README_REQUIRED = ["rip.ext", "ozf_bans_api_url", "ozf_bans_api_timeout", "fail-open", "cutoff", "registration", "v3.0.0"];
const NOTICES_REQUIRED = ["sm-ripext", "GPL", "rip.ext"];

const FORBIDDEN_CONTENT = [
	[/\bozf_bans_public\b/, "legacy database user"],
	[/139\.99\.200\.223/, "legacy database host"],
	[/\b(?:mysql|mariadb|postgres(?:ql)?):\/\/[^\s:@]+:[^\s@]+@/i, "database URL containing credentials"],
	[/\bDB_(?:PASSWORD|PASS|USER|HOST)\s*=/i, "database credential assignment"],
	[/^\s*(?:mysql_)?(?:pass|password)\s*[:=]\s*\S+/im, "password assignment"],
	[/[\w.+-]+@[\w-]+\.[A-Za-z]{2,}/, "email address / PII"],
];

function dosDateTime(date) {
	const year = date.getUTCFullYear();
	const time = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2);
	const day = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
	return { time, day };
}

function crc32(buffer) {
	return zlib.crc32(buffer) >>> 0;
}

export function writeZip(entries) {
	const sorted = [...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const localParts = [];
	const centralParts = [];
	let offset = 0;
	const { time, day } = dosDateTime(DOS_DATE);

	for (const [name, data] of sorted) {
		const nameBytes = Buffer.from(name, "utf8");
		const deflated = zlib.deflateRawSync(data, { level: 9 });
		const useDeflate = deflated.length < data.length;
		const payload = useDeflate ? deflated : data;
		const method = useDeflate ? 8 : 0;
		const checksum = crc32(data);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt16LE(time || DOS_TIME_ZERO, 10);
		local.writeUInt16LE(day || DOS_DATE_VALUE, 12);
		local.writeUInt32LE(checksum, 14);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		local.writeUInt16LE(0, 28);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(0x031e, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt16LE(time || DOS_TIME_ZERO, 12);
		central.writeUInt16LE(day || DOS_DATE_VALUE, 14);
		central.writeUInt32LE(checksum, 16);
		central.writeUInt32LE(payload.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(nameBytes.length, 28);
		central.writeUInt16LE(0, 30);
		central.writeUInt16LE(0, 32);
		central.writeUInt16LE(0, 34);
		central.writeUInt16LE(0, 36);
		central.writeUInt32LE(0, 38);
		central.writeUInt32LE(offset, 42);

		localParts.push(local, nameBytes, payload);
		centralParts.push(central, nameBytes);
		offset += local.length + nameBytes.length + payload.length;
	}

	const centralDirectory = Buffer.concat(centralParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(sorted.length, 8);
	eocd.writeUInt16LE(sorted.length, 10);
	eocd.writeUInt32LE(centralDirectory.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat([...localParts, centralDirectory, eocd]);
}

export function readZip(buffer) {
	let eocd = -1;
	const minEocd = Math.max(0, buffer.length - 22 - 0xffff);
	for (let i = buffer.length - 22; i >= minEocd; i -= 1) {
		if (buffer.readUInt32LE(i) === 0x06054b50) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) throw new Error("not a ZIP archive: end of central directory not found");

	const entryCount = buffer.readUInt16LE(eocd + 10);
	const centralOffset = buffer.readUInt32LE(eocd + 16);
	const entries = new Map();
	let position = centralOffset;

	for (let index = 0; index < entryCount; index += 1) {
		if (buffer.readUInt32LE(position) !== 0x02014b50) {
			throw new Error(`corrupt ZIP archive: missing central directory entry at offset ${position}`);
		}
		const flags = buffer.readUInt16LE(position + 8);
		const method = buffer.readUInt16LE(position + 10);
		const checksum = buffer.readUInt32LE(position + 16);
		const compressedSize = buffer.readUInt32LE(position + 20);
		const uncompressedSize = buffer.readUInt32LE(position + 24);
		const nameLength = buffer.readUInt16LE(position + 28);
		const extraLength = buffer.readUInt16LE(position + 30);
		const commentLength = buffer.readUInt16LE(position + 32);
		const localOffset = buffer.readUInt32LE(position + 42);
		const name = buffer.subarray(position + 46, position + 46 + nameLength).toString(flags & 0x0800 ? "utf8" : "latin1");

		if (buffer.readUInt32LE(localOffset) !== 0x04034b50) {
			throw new Error(`corrupt ZIP archive: missing local header for ${name}`);
		}
		const localNameLength = buffer.readUInt16LE(localOffset + 26);
		const localExtraLength = buffer.readUInt16LE(localOffset + 28);
		const dataStart = localOffset + 30 + localNameLength + localExtraLength;
		const compressed = buffer.subarray(dataStart, dataStart + compressedSize);

		let data;
		if (method === 0) data = Buffer.from(compressed);
		else if (method === 8) data = zlib.inflateRawSync(compressed);
		else throw new Error(`unsupported ZIP compression method ${method} for ${name}`);

		if (data.length !== uncompressedSize) {
			throw new Error(`corrupt ZIP archive: size mismatch for ${name}`);
		}
		if (crc32(data) !== checksum) {
			throw new Error(`corrupt ZIP archive: CRC mismatch for ${name}`);
		}
		entries.set(name, data);
		position += 46 + nameLength + extraLength + commentLength;
	}

	return entries;
}

function readFileForArchive(entry) {
	if (!fs.existsSync(entry.sourcePath)) {
		throw new Error(`required packaging input is missing: ${path.relative(repoRoot, entry.sourcePath)}`);
	}
	const data = fs.readFileSync(entry.sourcePath);
	if (data.length === 0) {
		throw new Error(`required packaging input is empty: ${path.relative(repoRoot, entry.sourcePath)}`);
	}
	return data;
}

export function validateArchiveEntries(entries) {
	const errors = [];
	for (const entry of ARCHIVE_FILES) {
		if (!entries.has(entry.archivePath)) {
			errors.push(`missing required archive entry: ${entry.archivePath}`);
		}
	}
	for (const name of entries.keys()) {
		if (!ALLOWED_ARCHIVE_PATHS.has(name)) {
			errors.push(`unexpected archive entry: ${name}`);
		}
		if (name.startsWith("/") || name.includes("..") || name.includes("\\")) {
			errors.push(`unsafe archive entry path: ${name}`);
		}
		if (/(^|\/)(databases\.cfg|dump\.sql|\.env[^/]*)$/i.test(name)) {
			errors.push(`forbidden archive entry: ${name}`);
		}
	}

	const smx = entries.get("plugins/ozf_bans.smx");
	if (smx) {
		if (smx.length === 0) errors.push("plugins/ozf_bans.smx is empty");
		else if (!smx.subarray(0, 4).equals(SMX_MAGIC)) {
			errors.push("plugins/ozf_bans.smx does not have the SourcePawn .smx header");
		}
	}

	const readme = entries.get("README.md");
	if (readme) {
		const text = readme.toString("utf8");
		for (const token of README_REQUIRED) {
			if (!text.includes(token)) errors.push(`README.md is missing required notice: ${token}`);
		}
	}

	const notices = entries.get("THIRD-PARTY-NOTICES.md");
	if (notices) {
		const text = notices.toString("utf8");
		for (const token of NOTICES_REQUIRED) {
			if (!text.includes(token)) errors.push(`THIRD-PARTY-NOTICES.md is missing required notice: ${token}`);
		}
	}

	const translation = entries.get("translations/ozf_bans.phrases.txt");
	if (translation && translation.length === 0) errors.push("translations/ozf_bans.phrases.txt is empty");

	for (const [name, data] of entries) {
		const text = data.toString("latin1");
		for (const [pattern, label] of FORBIDDEN_CONTENT) {
			if (pattern.test(text)) errors.push(`archive entry ${name} contains forbidden ${label}`);
		}
	}

	if (errors.length > 0) {
		throw new Error(`plugin archive validation failed:\n  - ${errors.join("\n  - ")}`);
	}
}

function archivePaths() {
	return [...ALLOWED_ARCHIVE_PATHS].sort().join(", ");
}

export function packagePlugin(options = {}) {
	const archivePath = options.archivePath ? path.resolve(options.archivePath) : ARCHIVE_PATH;
	const entries = new Map();
	for (const entry of ARCHIVE_FILES) {
		entries.set(entry.archivePath, readFileForArchive(entry));
	}

	const zipBytes = writeZip(entries);
	fs.mkdirSync(path.dirname(archivePath), { recursive: true });
	const tempPath = `${archivePath}.tmp-${process.pid}`;
	fs.writeFileSync(tempPath, zipBytes);

	try {
		const reopened = readZip(fs.readFileSync(tempPath));
		validateArchiveEntries(reopened);
	} catch (error) {
		fs.rmSync(tempPath, { force: true });
		throw error;
	}
	fs.renameSync(tempPath, archivePath);

	const listing = [...entries.keys()].sort().map((name) => `  ${name} (${entries.get(name).length} bytes)`);
	return { archivePath, entries: [...entries.keys()].sort(), bytes: zipBytes.length, listing };
}

function parseArgs(argv) {
	const options = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--package-only") {
			options.packageOnly = true;
		} else if (arg === "--offline") {
			options.offline = true;
		} else if (arg === "--spcomp") {
			options.spcomp = argv[++i];
		} else if (arg === "--sourcemod-include") {
			options.sourceModInclude = argv[++i];
		} else if (arg === "--validate-archive") {
			options.validateArchive = argv[++i];
		} else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: node scripts/verify-plugin-package.mjs [--package-only] [--offline] [--spcomp <path>] [--sourcemod-include <dir>] [--validate-archive <path>]",
			);
			process.exit(0);
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}
	return options;
}

async function main() {
	const options = parseArgs(process.argv.slice(2));

	if (options.validateArchive) {
		const archivePath = path.resolve(options.validateArchive);
		if (!fs.existsSync(archivePath)) throw new Error(`archive not found: ${archivePath}`);
		const entries = readZip(fs.readFileSync(archivePath));
		validateArchiveEntries(entries);
		console.log(`OK: plugin archive validated (${entries.size} entries): ${archivePath}`);
		console.log(`  entries: ${[...entries.keys()].sort().join(", ")}`);
		console.log(`  allowed: ${archivePaths()}`);
		return;
	}

	if (!options.packageOnly) {
		await compilePlugin(options);
	}

	if (!fs.existsSync(OUTPUT_PATH)) {
		throw new Error(
			`compiled plugin is missing: ${path.relative(repoRoot, OUTPUT_PATH)}; run scripts/verify-plugin-compile.mjs first`,
		);
	}

	const result = packagePlugin({ archivePath: options.archivePath });
	console.log(`OK: packaged ${path.relative(repoRoot, result.archivePath)} (${result.bytes} bytes)`);
	for (const line of result.listing) console.log(line);
	console.log(`OK: plugin archive validated (${result.entries.length} entries)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(`ERROR: ${error.message}`);
		process.exitCode = 1;
	});
}
