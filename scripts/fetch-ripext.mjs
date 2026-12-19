#!/usr/bin/env node
// Fetch the pinned sm-ripext include headers into the ignored build temp dir.
//
// sm-ripext is GPL-3.0. Its headers are build-time inputs only: they are never
// committed to this repository and never included in the release archive.
// The upstream commit, file list, and SHA-256 digests below are the pin. If any
// downloaded file does not match its digest, the fetch fails.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

export const RIPEXT_REPO = "ErikMinekus/sm-ripext";
export const RIPEXT_TAG = "1.3.2";
export const RIPEXT_COMMIT = "a607852767015fe358537092eba9f3611fb20b3f";
export const RIPEXT_FILES = [
	{
		path: "pawn/scripting/include/ripext.inc",
		sha256: "c56bf37fa29406fdcbcb1c4853372414fa1bd03154438dd1398c7d30a7fca895",
	},
	{
		path: "pawn/scripting/include/ripext/http.inc",
		sha256: "b8781dff9aec7aa94b3d55300e976f38ee1171ed9079c462715cfc69f0147a05",
	},
	{
		path: "pawn/scripting/include/ripext/json.inc",
		sha256: "8f0ba021a115a965aa03b0676b99b0417dda6a9a3355029b7576ef8a6fcb0559",
	},
];

const INCLUDE_PREFIX = "pawn/scripting/include/";
const DEFAULT_RAW_BASE = "https://raw.githubusercontent.com";
export const DEFAULT_INCLUDE_DIR = path.join(repoRoot, "build", "plugin", "ripext", "include");
export const DEFAULT_MANIFEST = path.join(repoRoot, "build", "plugin", "ripext", "manifest.json");

function sha256(buffer) {
	return crypto.createHash("sha256").update(buffer).digest("hex");
}

function relativeIncludePath(upstreamPath) {
	const index = upstreamPath.indexOf(INCLUDE_PREFIX);
	if (index === -1) {
		throw new Error(`ripext include path is outside ${INCLUDE_PREFIX}: ${upstreamPath}`);
	}
	return upstreamPath.slice(index + INCLUDE_PREFIX.length);
}

function cachedHeadersAreValid(includeDir, manifestPath, commit) {
	try {
		const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
		if (manifest.commit !== commit || manifest.repo !== RIPEXT_REPO) return false;
		for (const file of RIPEXT_FILES) {
			const localPath = path.join(includeDir, relativeIncludePath(file.path));
			if (!fs.existsSync(localPath)) return false;
			if (sha256(fs.readFileSync(localPath)) !== file.sha256) return false;
		}
		return true;
	} catch {
		return false;
	}
}

function writeFileAtomic(targetPath, data) {
	fs.mkdirSync(path.dirname(targetPath), { recursive: true });
	const tempPath = `${targetPath}.tmp-${process.pid}`;
	fs.writeFileSync(tempPath, data);
	fs.renameSync(tempPath, targetPath);
}

export async function fetchRipext(options = {}) {
	const commit = options.commit ?? RIPEXT_COMMIT;
	const includeDir = options.includeDir ?? DEFAULT_INCLUDE_DIR;
	const manifestPath = options.manifestPath ?? DEFAULT_MANIFEST;
	const rawBase = (options.rawBase ?? process.env.RIPEXT_RAW_BASE ?? DEFAULT_RAW_BASE).replace(/\/+$/, "");
	const offline = options.offline === true;
	const force = options.force === true;

	if (!/^[0-9a-f]{40}$/.test(commit)) {
		throw new Error(`sm-ripext pin must be a full 40-character lowercase commit SHA, got: ${commit}`);
	}

	if (!force && cachedHeadersAreValid(includeDir, manifestPath, commit)) {
		return {
			includeDir,
			manifestPath,
			commit,
			tag: RIPEXT_TAG,
			cached: true,
			files: RIPEXT_FILES.map((file) => relativeIncludePath(file.path)),
		};
	}

	if (offline) {
		throw new Error(
			`sm-ripext headers are missing or do not match the pinned commit ${commit} under ${includeDir}, ` +
				"and --offline was requested; run the fetch step with network access first",
		);
	}

	const downloads = [];
	for (const file of RIPEXT_FILES) {
		const url = `${rawBase}/${RIPEXT_REPO}/${commit}/${file.path}`;
		let response;
		try {
			response = await fetch(url, {
				headers: { "User-Agent": "ozf-bans-enforcement-build" },
				signal: AbortSignal.timeout(30_000),
			});
		} catch (error) {
			const cause = error.cause?.code || error.cause?.message;
			throw new Error(
				`failed to fetch pinned sm-ripext ${RIPEXT_TAG} (${commit}) header ${file.path} from ${url}: ` +
					`${error.message}${cause ? ` (${cause})` : ""}`,
			);
		}
		if (!response.ok) {
			await response.arrayBuffer().catch(() => {});
			throw new Error(
				`pinned sm-ripext ${RIPEXT_TAG} (${commit}) header ${file.path} returned HTTP ${response.status} from ${url}; ` +
					"check network access and that the pinned commit exists upstream",
			);
		}
		const bytes = Buffer.from(await response.arrayBuffer());
		const actual = sha256(bytes);
		if (actual !== file.sha256) {
			throw new Error(
				`sm-ripext header ${file.path} at pinned commit ${commit} failed SHA-256 verification ` +
					`(expected ${file.sha256}, got ${actual})`,
			);
		}
		downloads.push({ file, bytes, localPath: path.join(includeDir, relativeIncludePath(file.path)) });
	}

	for (const download of downloads) {
		writeFileAtomic(download.localPath, download.bytes);
	}

	const manifest = {
		repo: RIPEXT_REPO,
		tag: RIPEXT_TAG,
		commit,
		license: "GPL-3.0-only",
		note: "Build-time headers fetched into an ignored temp directory; not committed and not packaged.",
		files: RIPEXT_FILES.map((file) => ({
			path: file.path,
			local: relativeIncludePath(file.path),
			sha256: file.sha256,
		})),
	};
	writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

	return {
		includeDir,
		manifestPath,
		commit,
		tag: RIPEXT_TAG,
		cached: false,
		files: RIPEXT_FILES.map((file) => relativeIncludePath(file.path)),
	};
}

function parseArgs(argv) {
	const options = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--force") {
			options.force = true;
		} else if (arg === "--offline") {
			options.offline = true;
		} else if (arg === "--commit") {
			options.commit = argv[++i];
		} else if (arg === "--out") {
			options.includeDir = path.resolve(argv[++i]);
		} else if (arg === "--manifest") {
			options.manifestPath = path.resolve(argv[++i]);
		} else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: node scripts/fetch-ripext.mjs [--force] [--offline] [--out <include-dir>] [--manifest <file>] [--commit <sha>]",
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
	const result = await fetchRipext(options);
	const state = result.cached ? "cached" : "fetched";
	console.log(
		`${state}: sm-ripext ${result.tag} (${result.commit}) headers in ${path.relative(repoRoot, result.includeDir) || "."}`,
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(`ERROR: ${error.message}`);
		process.exitCode = 1;
	});
}
