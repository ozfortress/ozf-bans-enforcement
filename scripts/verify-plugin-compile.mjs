#!/usr/bin/env node
// Compile scripting/ozf_bans.sp with SourceMod 1.12's spcomp and the pinned
// sm-ripext include headers fetched into build/plugin/ripext by fetch-ripext.
//
// The compiler is taken from --spcomp, $SPCOMP, or PATH (setup-sp puts it on
// PATH in CI). SourceMod includes are taken from --sourcemod-include,
// $SOURCEMOD_INCLUDE, or the include directory next to the compiler.
// The compiled plugin is written to build/plugin/ozf_bans.smx.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchRipext, DEFAULT_INCLUDE_DIR, DEFAULT_MANIFEST } from "./fetch-ripext.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(scriptDir, "..");

export const SOURCE_PATH = path.join(repoRoot, "scripting", "ozf_bans.sp");
export const BUILD_DIR = path.join(repoRoot, "build", "plugin");
export const OUTPUT_PATH = path.join(BUILD_DIR, "ozf_bans.smx");
const SMX_MAGIC = Buffer.from([0x46, 0x46, 0x50, 0x53]); // little-endian 0x53504646 ("FFPS")

function isFile(filePath) {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function executableNames() {
	return process.platform === "win32" ? ["spcomp.exe", "spcomp64.exe", "spcomp"] : ["spcomp"];
}

function findOnPath(names) {
	const pathEntries = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
	for (const entry of pathEntries) {
		for (const name of names) {
			const candidate = path.join(entry, name);
			if (isFile(candidate)) return candidate;
		}
	}
	return null;
}

export function resolveSpcomp(explicitPath) {
	if (explicitPath) {
		const resolved = path.resolve(explicitPath);
		if (!isFile(resolved)) throw new Error(`spcomp not found at --spcomp path: ${resolved}`);
		return resolved;
	}
	if (process.env.SPCOMP) {
		const resolved = path.resolve(process.env.SPCOMP);
		if (!isFile(resolved)) throw new Error(`spcomp not found at $SPCOMP path: ${resolved}`);
		return resolved;
	}
	const found = findOnPath(executableNames());
	if (!found) {
		throw new Error(
			"spcomp not found. Install the SourceMod 1.12 compiler (CI uses rumblefrog/setup-sp) " +
				"or set $SPCOMP to the spcomp executable.",
		);
	}
	return found;
}

function resolveSourceModInclude(explicitDir, spcompPath) {
	const candidates = [];
	if (explicitDir) candidates.push(path.resolve(explicitDir));
	if (process.env.SOURCEMOD_INCLUDE) candidates.push(path.resolve(process.env.SOURCEMOD_INCLUDE));
	if (process.env.SM_INCLUDE_DIR) candidates.push(path.resolve(process.env.SM_INCLUDE_DIR));
	candidates.push(path.join(path.dirname(spcompPath), "include"));

	const pathEntries = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
	for (const entry of pathEntries) candidates.push(path.join(entry, "include"));

	const seen = new Set();
	for (const candidate of candidates) {
		if (seen.has(candidate)) continue;
		seen.add(candidate);
		if (isFile(path.join(candidate, "sourcemod.inc"))) return candidate;
	}
	return null;
}

export async function compilePlugin(options = {}) {
	const spcomp = resolveSpcomp(options.spcomp);
	const sourceModInclude = resolveSourceModInclude(options.sourceModInclude, spcomp);
	if (!isFile(SOURCE_PATH)) {
		throw new Error(`plugin source not found: ${SOURCE_PATH}`);
	}

	const ripext = await fetchRipext({
		includeDir: options.ripextIncludeDir ?? DEFAULT_INCLUDE_DIR,
		manifestPath: options.ripextManifestPath ?? DEFAULT_MANIFEST,
		offline: options.offline === true,
		force: options.forceFetch === true,
	});

	fs.mkdirSync(BUILD_DIR, { recursive: true });
	fs.rmSync(OUTPUT_PATH, { force: true });

	const args = [];
	if (sourceModInclude) args.push(`-i${sourceModInclude}`);
	args.push(`-i${ripext.includeDir}`);
	args.push(SOURCE_PATH);
	args.push("-o", OUTPUT_PATH);

	const result = spawnSync(spcomp, args, {
		cwd: repoRoot,
		encoding: "utf8",
		env: process.env,
	});
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
	if (output) console.log(output);
	if (result.error) {
		throw new Error(`failed to run spcomp (${spcomp}): ${result.error.message}`);
	}
	if (result.status !== 0) {
		throw new Error(`spcomp exited with code ${result.status}; plugin did not compile`);
	}
	if (!isFile(OUTPUT_PATH)) {
		throw new Error(`spcomp reported success but did not produce ${OUTPUT_PATH}`);
	}
	const binary = fs.readFileSync(OUTPUT_PATH);
	if (binary.length === 0) throw new Error(`compiled plugin is empty: ${OUTPUT_PATH}`);
	if (!binary.subarray(0, 4).equals(SMX_MAGIC)) {
		throw new Error(`compiled plugin does not start with the SourcePawn .smx header: ${OUTPUT_PATH}`);
	}

	return {
		spcomp,
		sourceModInclude,
		ripextInclude: ripext.includeDir,
		outputPath: OUTPUT_PATH,
		bytes: binary.length,
	};
}

function parseArgs(argv) {
	const options = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--offline") {
			options.offline = true;
		} else if (arg === "--force-fetch") {
			options.forceFetch = true;
		} else if (arg === "--spcomp") {
			options.spcomp = argv[++i];
		} else if (arg === "--sourcemod-include") {
			options.sourceModInclude = argv[++i];
		} else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: node scripts/verify-plugin-compile.mjs [--offline] [--force-fetch] [--spcomp <path>] [--sourcemod-include <dir>]",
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
	const result = await compilePlugin(options);
	console.log(
		`OK: compiled ${path.relative(repoRoot, result.outputPath)} (${result.bytes} bytes) ` +
			`with ${result.spcomp} and sm-ripext headers from ${path.relative(repoRoot, result.ripextInclude)}`,
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(`ERROR: ${error.message}`);
		process.exitCode = 1;
	});
}
