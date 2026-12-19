#!/usr/bin/env node
// Workflow trigger and permission checks for the plugin CI workflows.
//
// Verifies .github/workflows/plugin-ci.yml triggers on push and pull_request
// with the five plugin path globs, uses read-only permissions, uploads the
// plugin archive artifact, and contains no release/deploy action. Also verifies
// .github/workflows/build.yml stays tag-only for v* releases and reuses the
// shared plugin package script. Runs negative mutation probes against the same
// checker so dropping a path glob, adding write permissions, or adding a
// release action cannot pass silently.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const PLUGIN_CI_PATH = path.join(repoRoot, ".github", "workflows", "plugin-ci.yml");
const BUILD_PATH = path.join(repoRoot, ".github", "workflows", "build.yml");

const REQUIRED_PATHS = [
	"scripting/**",
	"translations/**",
	".github/workflows/plugin-ci.yml",
	"scripts/fetch-ripext.*",
	"scripts/verify-plugin*",
];

function stripQuotes(value) {
	const trimmed = value.trim();
	if (
		(trimmed.startsWith("'") && trimmed.endsWith("'")) ||
		(trimmed.startsWith('"') && trimmed.endsWith('"'))
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

function isIgnorable(line) {
	const trimmed = line.trim();
	return trimmed === "" || trimmed.startsWith("#");
}

function indentOf(line) {
	return line.length - line.trimStart().length;
}

function parseFlowList(value) {
	const trimmed = value.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
	return trimmed
		.slice(1, -1)
		.split(",")
		.map((item) => stripQuotes(item))
		.filter(Boolean);
}

function topLevelBlocks(text) {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const blocks = new Map();
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		if (isIgnorable(line) || indentOf(line) !== 0) continue;
		const match = line.match(/^([A-Za-z0-9_-]+):(.*)$/);
		if (!match) continue;
		let end = index + 1;
		while (end < lines.length) {
			if (!isIgnorable(lines[end]) && indentOf(lines[end]) === 0) break;
			end += 1;
		}
		blocks.set(match[1], { start: index, end, inline: match[2].trim(), lines: lines.slice(index, end) });
	}
	return { lines, blocks };
}

function parseListAt(lines, startIndex, endIndex, key, parentIndent) {
	const collected = [];
	let sawKey = false;
	let listIndent = -1;
	for (let i = startIndex; i < endIndex; i += 1) {
		const line = lines[i];
		if (isIgnorable(line)) continue;
		const indent = indentOf(line);
		if (indent <= parentIndent) break;
		const trimmed = line.trim();
		if (!sawKey) {
			const keyMatch = trimmed.match(new RegExp(`^${key}:\\s*(.*)$`));
			if (!keyMatch) continue;
			sawKey = true;
			const inlineValue = keyMatch[1].trim();
			if (inlineValue) {
				const flow = parseFlowList(inlineValue);
				if (flow) return { present: true, items: flow };
				return { present: true, items: [stripQuotes(inlineValue)] };
			}
			listIndent = indent;
			continue;
		}
		if (indent > listIndent && trimmed.startsWith("- ")) {
			collected.push(stripQuotes(trimmed.slice(2)));
		} else if (indent <= listIndent && !trimmed.startsWith("#")) {
			break;
		}
	}
	return { present: sawKey, items: collected };
}

function parseOnBlock(text) {
	const { lines, blocks } = topLevelBlocks(text);
	const onBlock = blocks.get("on");
	if (!onBlock) return { present: false, triggers: {}, raw: "" };
	const blockLines = lines.slice(onBlock.start + 1, onBlock.end);
	const nonEmpty = blockLines.filter((line) => !isIgnorable(line));
	const triggerIndent = nonEmpty.length > 0 ? Math.min(...nonEmpty.map(indentOf)) : 2;
	const triggers = {};
	for (let index = onBlock.start + 1; index < onBlock.end; index += 1) {
		const line = lines[index];
		if (isIgnorable(line) || indentOf(line) !== triggerIndent) continue;
		const match = line.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
		if (!match) continue;
		const name = match[1];
		let end = index + 1;
		while (end < onBlock.end) {
			if (!isIgnorable(lines[end]) && indentOf(lines[end]) <= triggerIndent) break;
			end += 1;
		}
		const event = { name, inline: match[2].trim(), start: index, end };
		event.paths = parseListAt(lines, index + 1, end, "paths", triggerIndent);
		event.tags = parseListAt(lines, index + 1, end, "tags", triggerIndent);
		event.branches = parseListAt(lines, index + 1, end, "branches", triggerIndent);
		triggers[name] = event;
		index = end - 1;
	}
	return { present: true, triggers, raw: onBlock.lines.join("\n") };
}

function parsePermissions(text) {
	const { blocks } = topLevelBlocks(text);
	const top = blocks.get("permissions");
	const result = { hasTopLevel: Boolean(top), entries: {}, inline: top?.inline ?? "", writeGrantFound: false };
	if (top) {
		if (top.inline) {
			result.inline = top.inline;
		} else {
			for (const line of top.lines.slice(1)) {
				if (isIgnorable(line)) continue;
				const match = line.trim().match(/^([A-Za-z0-9_-]+):\s*(.+)$/);
				if (match) result.entries[match[1]] = stripQuotes(match[2]);
			}
		}
	}
	// Catch any permissions grant anywhere in the workflow (top-level or job-level).
	const nonComment = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.filter((line) => !line.trim().startsWith("#"));
	for (const line of nonComment) {
		if (/:\s*write\b/.test(line) || /\bwrite-all\b/.test(line)) result.writeGrantFound = true;
	}
	return result;
}

function workflowUses(text) {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const uses = [];
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		if (line.trim().startsWith("#")) continue;
		const match = line.match(/^\s*(?:-\s+)?uses:\s*(.+)$/);
		if (match) uses.push({ line: index, value: stripQuotes(match[1]), indent: indentOf(line) });
	}
	return { lines, uses };
}

function artifactUploadStep(lines, uses) {
	const upload = uses.find((entry) => entry.value.startsWith("actions/upload-artifact@"));
	if (!upload) return null;
	let end = lines.length;
	for (let index = upload.line + 1; index < lines.length; index += 1) {
		const line = lines[index];
		if (isIgnorable(line)) continue;
		if (indentOf(line) <= upload.indent && /^\s*-\s+/.test(line)) {
			end = index;
			break;
		}
	}
	return { line: upload.line, block: lines.slice(upload.line, end).join("\n") };
}

const FORBIDDEN_USES = /(?:action-gh-release|create-release|upload-release|release-action|deploy|publish|docker\/build-push|ssh-action|coolify)/i;
const FORBIDDEN_RUN = /\b(?:gh\s+release|npm\s+publish|pnpm\s+publish|docker\s+push|coolify|deploy)\b/i;

export function globToRegExp(pattern) {
	let source = "^";
	for (let i = 0; i < pattern.length; i += 1) {
		const char = pattern[i];
		if (char === "*") {
			if (pattern[i + 1] === "*") {
				source += ".*";
				i += 1;
				if (pattern[i + 1] === "/") {
					source += "(?:.*/)?";
					i += 1;
				}
			} else {
				source += "[^/]*";
			}
		} else if (char === "?") {
			source += "[^/]";
		} else {
			source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
		}
	}
	source += "$";
	return new RegExp(source);
}

export function pathMatchesGlobs(globs, filePath) {
	const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
	let matched = false;
	for (const rawGlob of globs) {
		const negated = rawGlob.startsWith("!");
		const glob = negated ? rawGlob.slice(1) : rawGlob;
		if (globToRegExp(glob).test(normalized)) matched = !negated;
	}
	return matched;
}

export function changedFilesMatch(globs, changedFiles) {
	return changedFiles.some((file) => pathMatchesGlobs(globs, file));
}

export function verifyPluginCi(text) {
	const errors = [];
	const on = parseOnBlock(text);
	if (!on.present) errors.push("plugin-ci.yml is missing the on: trigger block");

	for (const trigger of ["push", "pull_request"]) {
		const event = on.triggers[trigger];
		if (!event) {
			errors.push(`plugin-ci.yml is missing the ${trigger} trigger`);
			continue;
		}
		if (!event.paths.present) {
			errors.push(`plugin-ci.yml ${trigger} trigger has no paths: filter`);
			continue;
		}
		for (const required of REQUIRED_PATHS) {
			if (!event.paths.items.includes(required)) {
				errors.push(`plugin-ci.yml ${trigger} paths is missing ${required}`);
			}
		}
	}

	const permissions = parsePermissions(text);
	if (!permissions.hasTopLevel) {
		errors.push("plugin-ci.yml is missing top-level permissions");
	} else if (permissions.inline) {
		if (permissions.inline !== "read-all") {
			errors.push(`plugin-ci.yml top-level permissions must be contents: read, got ${permissions.inline}`);
		}
		errors.push("plugin-ci.yml must set permissions: contents: read explicitly");
	} else {
		if (permissions.entries.contents !== "read") {
			errors.push(`plugin-ci.yml permissions.contents must be read, got ${permissions.entries.contents ?? "(missing)"}`);
		}
		for (const [key, value] of Object.entries(permissions.entries)) {
			if (value !== "read") errors.push(`plugin-ci.yml permission ${key} must be read, got ${value}`);
		}
	}
	if (permissions.writeGrantFound) {
		errors.push("plugin-ci.yml grants write permissions; plugin CI must be read-only");
	}

	const { lines, uses } = workflowUses(text);
	for (const entry of uses) {
		if (FORBIDDEN_USES.test(entry.value)) {
			errors.push(`plugin-ci.yml contains forbidden release/deploy action: ${entry.value}`);
		}
	}
	lines.forEach((line, index) => {
		if (line.trim().startsWith("#")) return;
		if (/^\s*(?:-\s+)?uses:/.test(line)) return;
		if (FORBIDDEN_RUN.test(line)) {
			errors.push(`plugin-ci.yml contains forbidden release/deploy command on line ${index + 1}: ${line.trim()}`);
		}
	});

	const artifact = artifactUploadStep(lines, uses);
	if (!artifact) {
		errors.push("plugin-ci.yml is missing an actions/upload-artifact step");
	} else {
		if (!/path:\s*\S*build\/ozf_bans\.zip/.test(artifact.block)) {
			errors.push("plugin-ci.yml artifact upload path must point at build/ozf_bans.zip");
		}
		if (!/if-no-files-found:\s*error/.test(artifact.block)) {
			errors.push("plugin-ci.yml artifact upload must set if-no-files-found: error");
		}
	}

	if (on.triggers.push?.paths.present) {
		const pushPaths = on.triggers.push.paths.items;
		for (const changed of [
			"scripting/ozf_bans.sp",
			"translations/ozf_bans.phrases.txt",
			".github/workflows/plugin-ci.yml",
			"scripts/fetch-ripext.mjs",
			"scripts/verify-plugin-package.mjs",
		]) {
			if (!changedFilesMatch(pushPaths, [changed])) {
				errors.push(`plugin-ci.yml push paths do not match ${changed}`);
			}
		}
		for (const changed of ["web/package.json", "web/src/routes/+page.svelte", "docs/plugin-migration.md"]) {
			if (changedFilesMatch(pushPaths, [changed])) {
				errors.push(`plugin-ci.yml push paths must not match web/docs-only change ${changed}`);
			}
		}
	}
	if (on.triggers.pull_request?.paths.present) {
		const prPaths = on.triggers.pull_request.paths.items;
		if (!changedFilesMatch(prPaths, ["scripting/ozf_bans.sp"])) {
			errors.push("plugin-ci.yml pull_request paths do not match scripting/ozf_bans.sp");
		}
		if (changedFilesMatch(prPaths, ["web/package.json"])) {
			errors.push("plugin-ci.yml pull_request paths must not match web/package.json");
		}
	}

	return { errors, on, permissions, artifact };
}

export function verifyBuildWorkflow(text) {
	const errors = [];
	const on = parseOnBlock(text);
	if (!on.present) {
		errors.push("build.yml is missing the on: trigger block");
	} else {
		if (!on.triggers.push) errors.push("build.yml must trigger on push tags");
		if (on.triggers.pull_request) errors.push("build.yml must not trigger on pull_request");
		if (on.triggers.workflow_dispatch) errors.push("build.yml must not be manually/otherwise dispatchable");
		if (on.triggers.schedule) errors.push("build.yml must not run on a schedule");
		const push = on.triggers.push;
		if (push) {
			if (!push.tags.present || !push.tags.items.includes("v*")) {
				errors.push("build.yml push trigger must be restricted to v* tags");
			}
			if (push.branches.present && push.branches.items.length > 0) {
				errors.push("build.yml must not trigger on branches");
			}
			if (push.paths.present) errors.push("build.yml tag trigger must not use paths filters");
		}
	}

	const nonCommentLines = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.filter((line) => !line.trim().startsWith("#"));
	const activeText = nonCommentLines.join("\n");
	if (!/node\s+scripts\/verify-plugin-package\.mjs/.test(activeText)) {
		errors.push("build.yml must reuse scripts/verify-plugin-package.mjs");
	}
	if (!/node\s+scripts\/verify-plugin-contract\.mjs/.test(activeText)) {
		errors.push("build.yml must run scripts/verify-plugin-contract.mjs");
	}
	if (/139\.99\.200\.223|ozf_bans_public|databases\.cfg|\bmysql\b|\bDB_PASSWORD\b/i.test(activeText)) {
		errors.push("build.yml must not reference MySQL credentials or databases.cfg");
	}
	if (!/uses:\s*softprops\/action-gh-release@/.test(activeText)) {
		errors.push("build.yml should publish the tag release with softprops/action-gh-release");
	}
	if (!/\.\/build\/ozf_bans\.zip/.test(activeText)) {
		errors.push("build.yml release must upload ./build/ozf_bans.zip");
	}

	return { errors, on };
}

function assertNegativeProbe(name, mutatedText, checker, expectedPattern) {
	const result = checker(mutatedText);
	if (result.errors.length === 0) {
		throw new Error(`negative probe "${name}" unexpectedly passed`);
	}
	if (!result.errors.some((message) => expectedPattern.test(message))) {
		throw new Error(
			`negative probe "${name}" failed for the wrong reason: ${result.errors.join("; ")}`,
		);
	}
	console.log(`PASS negative probe: ${name} -> ${result.errors[0]}`);
}

function runSelfTests(pluginCiText, buildText) {
	const pluginProbes = [
		{
			name: "plugin-ci drops scripting/** path glob",
			mutate: (text) => text.replace(/^[ \t]*-[ \t]*['"]?scripting\/\*\*['"]?[ \t]*\n/m, ""),
			expected: /scripting\/\*\*/,
			checker: verifyPluginCi,
		},
		{
			name: "plugin-ci gains contents: write permission",
			mutate: (text) => text.replace("contents: read", "contents: write"),
			expected: /write permission|read-only/,
			checker: verifyPluginCi,
		},
		{
			name: "plugin-ci adds a release action",
			mutate: (text) =>
				text.replace(
					/(^[ \t]*-[ \t]*name:[ \t]*Upload plugin archive artifact)/m,
					"      - name: Publish release\n        uses: softprops/action-gh-release@v2\n$1",
				),
			expected: /forbidden release\/deploy action/,
			checker: verifyPluginCi,
		},
		{
			name: "plugin-ci removes artifact upload",
			mutate: (text) => text.replace(/actions\/upload-artifact@[^\s]+/g, "actions/cache@v4"),
			expected: /upload-artifact/,
			checker: verifyPluginCi,
		},
		{
			name: "plugin-ci drops pull_request trigger",
			mutate: (text) => text.replace(/^([ \t]*)pull_request:/m, "$1workflow_dispatch:"),
			expected: /pull_request trigger/,
			checker: verifyPluginCi,
		},
		{
			name: "plugin-ci changes scripting/** to docs/** in paths",
			mutate: (text) => text.replace(/-[ \t]*['"]?scripting\/\*\*['"]?/g, "- 'docs/**'"),
			expected: /scripting\/\*\*|match scripting\/ozf_bans\.sp/,
			checker: verifyPluginCi,
		},
	];

	for (const probe of pluginProbes) {
		const mutated = probe.mutate(pluginCiText);
		if (mutated === pluginCiText) throw new Error(`negative probe "${probe.name}" mutation did not change the workflow`);
		assertNegativeProbe(probe.name, mutated, probe.checker, probe.expected);
	}

	const buildProbes = [
		{
			name: "build.yml adds pull_request trigger",
			mutate: (text) => text.replace(/^on:\n/m, "on:\n  pull_request:\n    branches: [main]\n"),
			expected: /must not trigger on pull_request/,
			checker: verifyBuildWorkflow,
		},
		{
			name: "build.yml replaces v* tag with branch trigger",
			mutate: (text) => text.replace(/-[ \t]*['"]?v\*['"]?/, "- 'main'"),
			expected: /v\* tags/,
			checker: verifyBuildWorkflow,
		},
		{
			name: "build.yml stops using shared package script",
			mutate: (text) => text.replace(/node scripts\/verify-plugin-package\.mjs/g, "node scripts/other.mjs"),
			expected: /verify-plugin-package\.mjs/,
			checker: verifyBuildWorkflow,
		},
	];
	for (const probe of buildProbes) {
		const mutated = probe.mutate(buildText);
		if (mutated === buildText) throw new Error(`negative probe "${probe.name}" mutation did not change the workflow`);
		assertNegativeProbe(probe.name, mutated, probe.checker, probe.expected);
	}
}

function main() {
	const pluginCiText = fs.readFileSync(PLUGIN_CI_PATH, "utf8");
	const buildText = fs.readFileSync(BUILD_PATH, "utf8");

	const pluginResult = verifyPluginCi(pluginCiText);
	const buildResult = verifyBuildWorkflow(buildText);
	const errors = [...pluginResult.errors, ...buildResult.errors];
	if (errors.length > 0) {
		for (const message of errors) console.error(`FAIL: ${message}`);
		console.error(`plugin CI workflow verification failed with ${errors.length} error(s)`);
		process.exit(1);
	}

	const pushPaths = pluginResult.on.triggers.push.paths.items;
	const pullPaths = pluginResult.on.triggers.pull_request.paths.items;
	for (const [label, paths] of [
		["push", pushPaths],
		["pull_request", pullPaths],
	]) {
		if (!changedFilesMatch(paths, ["scripting/ozf_bans.sp"])) {
			throw new Error(`${label} paths unexpectedly did not match scripting/ozf_bans.sp`);
		}
		if (changedFilesMatch(paths, ["web/package.json"])) {
			throw new Error(`${label} paths unexpectedly matched web/package.json`);
		}
	}

	runSelfTests(pluginCiText, buildText);

	console.log("OK: plugin-ci.yml triggers on push and pull_request with required paths:");
	for (const required of REQUIRED_PATHS) console.log(`  - ${required}`);
	console.log(
		`OK: plugin-ci.yml permissions read-only (${Object.entries(pluginResult.permissions.entries)
			.map(([key, value]) => `${key}: ${value}`)
			.join(", ")}), artifact upload build/ozf_bans.zip, no release/deploy action`,
	);
	console.log("OK: plugin-ci.yml path lists match scripting/ozf_bans.sp and do not match web/package.json");
	console.log("OK: build.yml stays tag-only on v* tags and reuses the shared plugin scripts");
	console.log("OK: negative mutation probes all failed the checker as expected");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL: ${error.message}`);
		process.exitCode = 1;
	}
}
