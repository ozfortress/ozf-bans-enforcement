#!/usr/bin/env node
// Verify ozf_bans v3.0.0 end to end:
//   1. contract fixtures (verify-plugin-contract.mjs)
//   2. fetch + compile with SourceMod 1.12 spcomp and pinned sm-ripext headers
//   3. package + validate the release archive
//   4. boot a pinned Linux TF2/SourceMod 1.12 container with rip.ext and the
//      compiled plugin, then assert via RCON and logs that ozf_bans loaded with
//      zero errors and exposes the five expected convars with their defaults.
//
// The container image is pinned by digest and the rip.ext Linux binary release
// is pinned by SHA-256. Nothing is downloaded into the repository; build
// inputs and smoke logs live under the ignored build/plugin directory.
//
// Negative probes (for CI/evidence): --negative missing-ripext and
// --negative corrupt-smx expect the plugin to fail to load and exit 0 only
// when the exact runtime failure is observed.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OUTPUT_PATH, repoRoot } from "./verify-plugin-compile.mjs";
import { ARCHIVE_PATH, readZip, validateArchiveEntries } from "./verify-plugin-package.mjs";
import { verifyPluginCi } from "./verify-plugin-ci-triggers.mjs";

const SMOKE_DIR = path.join(repoRoot, "build", "plugin", "smoke");
const ARTIFACT_DIR = path.join(SMOKE_DIR, "artifacts");
const RIPEXT_ZIP_PATH = path.join(SMOKE_DIR, "sm-ripext-1.3.2-linux.zip");
const RIPEXT_EXTRACT_DIR = path.join(SMOKE_DIR, "ripext");
const RIPEXT_LINUX_URL = "https://github.com/ErikMinekus/sm-ripext/releases/download/1.3.2/sm-ripext-1.3.2-linux.zip";
const RIPEXT_LINUX_SHA256 = "c3afa6173b2d5210110e139b00cfb03f04c5615f44840d83be46aa60fc497624";
const RIPEXT_ARCHIVE_FILES = [
	"addons/sourcemod/extensions/rip.ext.so",
	"addons/sourcemod/extensions/x64/rip.ext.so",
	"addons/sourcemod/configs/ripext/ca-bundle.crt",
];

// ghcr.io/melkortf/tf2-sourcemod:latest pinned by index digest; the image ships
// Team Fortress 2 dedicated server (AppID 232250) and SourceMod 1.12.0.7236.
export const DEFAULT_IMAGE =
	"ghcr.io/melkortf/tf2-sourcemod@sha256:1c238c932c7271b9d97fddfe6d26c9921c0566ce5ddb4fe52c2e6505dfd87905";
const EXPECTED_SOURCEMOD_VERSION = /SourceMod Version:\s*1\.12\./;
const EXPECTED_RIPEXT = /REST in Pawn\s*\(1\.3\.2\)/;
const PLUGIN_LIST_ENTRY = /^\s*(\d+)\s+"ozfortress Bans Enforcement"\s*\(3\.0\.0\)\s+by\s+ozfortress\s*$/m;
const PLUGIN_FILENAME = "ozf_bans.smx";
const PLUGIN_VERSION = "3.0.0";
const EXPECTED_CONVARS = new Map([
	["ozf_bans_warn", "1"],
	["ozf_bans_enforce", "0"],
	["ozf_bans_enforce_comms", "0"],
	["ozf_bans_api_url", "https://bans.sterling.rsl.tf"],
	["ozf_bans_api_timeout", "5.0"],
]);
const CONTAINER_PATHS = {
	extension: "/home/tf2/server/tf/addons/sourcemod/extensions/rip.ext.so",
	extension64: "/home/tf2/server/tf/addons/sourcemod/extensions/x64/rip.ext.so",
	plugin: "/home/tf2/server/tf/addons/sourcemod/plugins/ozf_bans.smx",
	translation: "/home/tf2/server/tf/addons/sourcemod/translations/ozf_bans.phrases.txt",
};

const ERROR_PATTERNS = [
	/\[SM\] Exception reported/i,
	/Failed to load plugin[^\n]*ozf_bans/i,
	/Error while loading plugin[^\n]*ozf_bans/i,
	/Unable to load plugin[^\n]*ozf_bans/i,
	/Failed to load translation[^\n]*ozf_bans/i,
	/ozf_bans\.smx[^\n]*(?:error|fail|invalid)/i,
	/ozf_bans[^\n]*(?:error|fail)[^\n]*/i,
	/(?:error|fail)[^\n]*ozf_bans/i,
];

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(buffer) {
	return crypto.createHash("sha256").update(buffer).digest("hex");
}

function writeArtifact(name, content) {
	fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
	const target = path.join(ARTIFACT_DIR, name);
	fs.writeFileSync(target, content.endsWith("\n") ? content : `${content}\n`);
	return target;
}

function runNode(args) {
	const result = spawnSync(process.execPath, args, {
		cwd: repoRoot,
		encoding: "utf8",
		env: process.env,
		maxBuffer: 32 * 1024 * 1024,
	});
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	if (result.error) throw new Error(`failed to run node ${args.join(" ")}: ${result.error.message}`);
	return { status: result.status, output };
}

function runNodeChecked(label, artifactName, args) {
	const result = runNode(args);
	writeArtifact(artifactName, outputBlock(label, result.output));
	console.log(outputBlock(label, result.output).trim());
	if (result.status !== 0) {
		throw new Error(`${label} failed with exit code ${result.status}`);
	}
	return result.output;
}

function outputBlock(label, output) {
	return `$ ${label}\n${output.trim()}\n`;
}

function runDocker(args, options = {}) {
	const result = spawnSync("docker", args, {
		encoding: "utf8",
		env: { ...process.env, MSYS_NO_PATHCONV: "1" },
		maxBuffer: 64 * 1024 * 1024,
		timeout: options.timeoutMs ?? 120_000,
	});
	if (result.error) {
		throw new Error(`failed to run docker ${args[0]}: ${result.error.message}`);
	}
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
	if (result.status !== 0 && !options.allowFailure) {
		throw new Error(`docker ${args[0]} failed (exit ${result.status}): ${output.trim()}`);
	}
	return { status: result.status, output };
}

function verifyContractFixtures() {
	const output = runNodeChecked("node scripts/verify-plugin-contract.mjs", "contract.log", [
		"scripts/verify-plugin-contract.mjs",
	]);
	if (!/OK: plugin contract verified \(\d+ fixture\(s\)\)/.test(output)) {
		throw new Error("contract verification did not report the expected OK line");
	}
	return output.trim().split("\n").pop();
}

function verifyPluginCiWiring() {
	const workflowPath = path.join(repoRoot, ".github", "workflows", "plugin-ci.yml");
	const text = fs.readFileSync(workflowPath, "utf8");
	const result = verifyPluginCi(text);
	if (result.errors.length > 0) {
		throw new Error(`plugin-ci.yml is invalid: ${result.errors.join("; ")}`);
	}
	if (!/node\s+scripts\/verify-plugin-smoke\.mjs/.test(text)) {
		throw new Error("plugin-ci.yml does not invoke node scripts/verify-plugin-smoke.mjs");
	}
	if (!/^  smoke:\s*$/m.test(text)) {
		throw new Error("plugin-ci.yml is missing the smoke job");
	}
	for (const trigger of ["push", "pull_request"]) {
		const paths = result.on.triggers[trigger]?.paths?.items ?? [];
		if (!paths.includes("scripts/verify-plugin*")) {
			throw new Error(`plugin-ci.yml ${trigger} paths are missing scripts/verify-plugin*`);
		}
	}
	return "plugin-ci.yml invokes scripts/verify-plugin-smoke.mjs on push and pull_request";
}

function compileAndPackage(options) {
	const compileArgs = ["scripts/verify-plugin-compile.mjs"];
	if (options.offline) compileArgs.push("--offline");
	if (options.forceFetch) compileArgs.push("--force-fetch");
	if (options.spcomp) compileArgs.push("--spcomp", options.spcomp);
	if (options.sourceModInclude) compileArgs.push("--sourcemod-include", options.sourceModInclude);
	runNodeChecked(`node ${compileArgs.join(" ")}`, "compile.log", compileArgs);
	if (!fs.existsSync(OUTPUT_PATH)) throw new Error(`compiled plugin missing: ${OUTPUT_PATH}`);
	const compiled = fs.readFileSync(OUTPUT_PATH);
	if (compiled.length === 0 || !compiled.subarray(0, 4).equals(Buffer.from([0x46, 0x46, 0x50, 0x53]))) {
		throw new Error(`compiled plugin at ${OUTPUT_PATH} is not a SourcePawn .smx`);
	}

	const packageOutput = runNodeChecked("node scripts/verify-plugin-package.mjs --package-only", "package.log", [
		"scripts/verify-plugin-package.mjs",
		"--package-only",
	]);
	if (!fs.existsSync(ARCHIVE_PATH)) throw new Error(`release archive missing: ${ARCHIVE_PATH}`);
	const entries = readZip(fs.readFileSync(ARCHIVE_PATH));
	validateArchiveEntries(entries);
	const archivedSmx = entries.get("plugins/ozf_bans.smx");
	if (!archivedSmx || !archivedSmx.equals(compiled)) {
		throw new Error("archive plugins/ozf_bans.smx does not match the freshly compiled plugin");
	}
	const listing = [...entries.keys()]
		.sort()
		.map((name) => `  ${name} (${entries.get(name).length} bytes)`)
		.join("\n");
	const summary = `OK: archive ${path.relative(repoRoot, ARCHIVE_PATH)} validated (${entries.size} entries)\n${listing}`;
	writeArtifact("archive-listing.txt", `${summary}\n${packageOutput}`);
	console.log(summary);
	return { compiled, entries, listing };
}

async function fetchRipextBinary(options) {
	fs.mkdirSync(SMOKE_DIR, { recursive: true });
	const validCached = () => {
		try {
			return fs.existsSync(RIPEXT_ZIP_PATH) && sha256(fs.readFileSync(RIPEXT_ZIP_PATH)) === RIPEXT_LINUX_SHA256;
		} catch {
			return false;
		}
	};
	let cached = false;
	if (!options.forceFetch && validCached()) {
		cached = true;
	} else {
		if (options.offline) {
			throw new Error(
				`sm-ripext Linux release is missing or does not match ${RIPEXT_LINUX_SHA256} at ${RIPEXT_ZIP_PATH} ` +
					"and --offline was requested; run once with network access first",
			);
		}
		let response;
		try {
			response = await fetch(RIPEXT_LINUX_URL, {
				headers: { "User-Agent": "ozf-bans-enforcement-smoke" },
				signal: AbortSignal.timeout(60_000),
			});
		} catch (error) {
			throw new Error(`failed to download sm-ripext 1.3.2 Linux release from ${RIPEXT_LINUX_URL}: ${error.message}`);
		}
		if (!response.ok) {
			await response.arrayBuffer().catch(() => {});
			throw new Error(`sm-ripext 1.3.2 Linux release returned HTTP ${response.status} from ${RIPEXT_LINUX_URL}`);
		}
		const bytes = Buffer.from(await response.arrayBuffer());
		const actual = sha256(bytes);
		if (actual !== RIPEXT_LINUX_SHA256) {
			throw new Error(
				`sm-ripext 1.3.2 Linux release failed SHA-256 verification (expected ${RIPEXT_LINUX_SHA256}, got ${actual})`,
			);
		}
		fs.writeFileSync(`${RIPEXT_ZIP_PATH}.tmp-${process.pid}`, bytes);
		fs.renameSync(`${RIPEXT_ZIP_PATH}.tmp-${process.pid}`, RIPEXT_ZIP_PATH);
	}

	const zipEntries = readZip(fs.readFileSync(RIPEXT_ZIP_PATH));
	const extracted = {};
	for (const archivePath of RIPEXT_ARCHIVE_FILES) {
		const data = zipEntries.get(archivePath);
		if (!data || data.length === 0) throw new Error(`sm-ripext release is missing ${archivePath}`);
		const localPath = path.join(RIPEXT_EXTRACT_DIR, archivePath);
		fs.mkdirSync(path.dirname(localPath), { recursive: true });
		fs.writeFileSync(localPath, data);
		extracted[archivePath] = { localPath, bytes: data.length, sha256: sha256(data) };
	}
	const summary =
		`${cached ? "cached" : "fetched"}: sm-ripext 1.3.2 Linux binary release (${RIPEXT_LINUX_SHA256}) ` +
		`with rip.ext.so (${extracted["addons/sourcemod/extensions/rip.ext.so"].bytes} bytes) ` +
		`and x64/rip.ext.so (${extracted["addons/sourcemod/extensions/x64/rip.ext.so"].bytes} bytes)`;
	writeArtifact("ripext-binary.txt", summary);
	console.log(summary);
	return extracted;
}

function rconPacket(id, type, body) {
	const payload = Buffer.from(body, "utf8");
	const packet = Buffer.alloc(14 + payload.length);
	packet.writeInt32LE(10 + payload.length, 0);
	packet.writeInt32LE(id, 4);
	packet.writeInt32LE(type, 8);
	payload.copy(packet, 12);
	packet.writeInt16LE(0, 12 + payload.length);
	return packet;
}

function rconCommand({ host = "127.0.0.1", port, password, command, timeoutMs = 10_000 }) {
	return new Promise((resolve, reject) => {
		const socket = net.createConnection({ host, port });
		let buffer = Buffer.alloc(0);
		let authenticated = false;
		let output = "";
		let settled = false;
		let timer;

		const finish = (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			socket.destroy();
			if (error) reject(error);
			else resolve(output);
		};
		const armTimeout = (ms, idle = false) => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (idle) finish(null);
				else finish(new Error(`RCON response timeout after ${ms}ms`));
			}, ms);
		};
		armTimeout(timeoutMs);

		socket.on("connect", () => {
			socket.write(rconPacket(1, 3, password));
		});
		socket.on("data", (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			while (buffer.length >= 4) {
				const size = buffer.readInt32LE(0);
				if (size < 10) {
					finish(new Error(`invalid RCON packet size ${size}`));
					return;
				}
				if (buffer.length < 4 + size) break;
				const packet = buffer.subarray(0, 4 + size);
				buffer = buffer.subarray(4 + size);
				const id = packet.readInt32LE(4);
				const type = packet.readInt32LE(8);
				const body = packet.subarray(12, 4 + size - 2).toString("utf8");
				if (!authenticated) {
					if (id === -1) {
						finish(new Error("RCON authentication failed"));
						return;
					}
					authenticated = true;
					socket.write(rconPacket(2, 2, command));
					armTimeout(timeoutMs);
					continue;
				}
				if (type === 0) {
					output += body;
					armTimeout(500, true);
				}
			}
		});
		socket.on("error", (error) => finish(error));
		socket.on("close", () => {
			if (!settled) {
				if (authenticated) finish(null);
				else finish(new Error("RCON connection closed before authentication"));
			}
		});
	});
}

function containerIsRunning(name) {
	const result = runDocker(["inspect", "--format", "{{.State.Running}}", name], { allowFailure: true, timeoutMs: 20_000 });
	return result.status === 0 && result.output.trim() === "true";
}

async function waitForRcon({ port, password, containerName, timeoutMs }) {
	const deadline = Date.now() + timeoutMs;
	let lastError = null;
	while (Date.now() < deadline) {
		try {
			const version = await rconCommand({ port, password, command: "sm version", timeoutMs: 5_000 });
			if (/SourceMod Version:/.test(version)) return version;
		} catch (error) {
			lastError = error;
		}
		if (!containerIsRunning(containerName)) {
			const state = runDocker(
				["inspect", "--format", "{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.State.Error}}", containerName],
				{ allowFailure: true, timeoutMs: 20_000 }
			).output.trim();
			const logs = runDocker(["logs", "--tail", "80", containerName], {
				allowFailure: true,
				timeoutMs: 20_000
			}).output.trim();
			throw new Error(`server container exited before RCON became ready (state=${state}):\n${logs.slice(-1600)}`);
		}
		await sleep(1_500);
	}
	throw new Error(`timed out waiting for SourceMod RCON after ${timeoutMs}ms (${lastError?.message ?? "no response"})`);
}

function parseConvars(findOutput) {
	const values = new Map();
	for (const match of findOutput.matchAll(/^"([^"]+)"\s*=\s*"([^"]*)"/gm)) {
		const [, name, value] = match;
		if (name.startsWith("ozf_bans")) values.set(name, value);
	}
	return values;
}

function findErrorLines(text) {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const hits = [];
	for (const line of lines) {
		if (ERROR_PATTERNS.some((pattern) => pattern.test(line))) hits.push(line.trim());
	}
	return [...new Set(hits)];
}

function describeConvars(convars) {
	return [...convars.entries()].map(([name, value]) => `${name}=${value}`).join(", ");
}

async function runContainerSmoke(options) {
	const image = options.image;
	const containerName = `ozf-smoke-${process.pid}-${Date.now()}`;
	const rconPassword = crypto.randomBytes(12).toString("hex");
	const waitMs = options.waitSeconds * 1000;
	const negative = options.negative;
	let containerCreated = false;

	console.log(`IMAGE: ${image}`);
	console.log(`CONTAINER: ${containerName}`);

	try {
		const versionCheck = runDocker(["version", "--format", "{{.Server.Version}}"], { allowFailure: true, timeoutMs: 30_000 });
		if (versionCheck.status !== 0) {
			throw new Error(
				`Docker is unavailable; cannot run the pinned TF2/SourceMod smoke container: ${versionCheck.output.trim()}`,
			);
		}
		console.log(`DOCKER SERVER: ${versionCheck.output.trim()}`);

		const serverCommand = [
			"sed -i 's/\"DisableAutoUpdate\"[[:space:]]*\"no\"/\"DisableAutoUpdate\" \"yes\"/' /home/tf2/server/tf/addons/sourcemod/configs/core.cfg",
			[
				"exec /home/tf2/server/srcds_run -game tf -ip 0.0.0.0 -port 27015 +clientport 27016 -steamport 27018 +tv_port 27020",
				`+rcon_password ${rconPassword}`,
				"+sv_pure 1 +map cp_badlands +maxplayers 2 -norestart -insecure",
			].join(" "),
		].join(" && ");

		const create = runDocker(
			[
				"create",
				"--name",
				containerName,
				"--platform",
				"linux/amd64",
				"--security-opt",
				"seccomp=unconfined",
				"-p",
				"127.0.0.1::27015",
				"--shm-size=1g",
				"--entrypoint",
				"/bin/bash",
				image,
				"-lc",
				serverCommand,
			],
			{ timeoutMs: 600_000 },
		);
		containerCreated = true;
		console.log(`CONTAINER ID: ${create.output.trim().slice(0, 12)}`);

		const ripext = await fetchRipextBinary(options);
		if (negative !== "missing-ripext") {
			runDocker(["cp", ripext["addons/sourcemod/extensions/rip.ext.so"].localPath, `${containerName}:${CONTAINER_PATHS.extension}`]);
			runDocker(["cp", ripext["addons/sourcemod/extensions/x64/rip.ext.so"].localPath, `${containerName}:${CONTAINER_PATHS.extension64}`]);
			const caBundleDir = path.join(RIPEXT_EXTRACT_DIR, "addons", "sourcemod", "configs", "ripext");
			runDocker(["cp", caBundleDir, `${containerName}:/home/tf2/server/tf/addons/sourcemod/configs/`]);
			console.log("INSTALLED: rip.ext.so (x86), x64/rip.ext.so, ripext ca-bundle.crt");
		} else {
			console.log("NEGATIVE PROBE: rip.ext intentionally omitted");
		}

		if (negative === "corrupt-smx") {
			const corruptPath = path.join(SMOKE_DIR, "corrupt-smx-probe.smx");
			fs.writeFileSync(corruptPath, Buffer.from("corrupt-smx-failure-probe\n".repeat(32)));
			runDocker(["cp", corruptPath, `${containerName}:${CONTAINER_PATHS.plugin}`]);
			console.log("NEGATIVE PROBE: corrupt ozf_bans.smx intentionally copied");
		} else {
			runDocker(["cp", OUTPUT_PATH, `${containerName}:${CONTAINER_PATHS.plugin}`]);
			console.log(`INSTALLED: ${PLUGIN_FILENAME} (${fs.statSync(OUTPUT_PATH).size} bytes)`);
		}
		runDocker(["cp", path.join(repoRoot, "translations", "ozf_bans.phrases.txt"), `${containerName}:${CONTAINER_PATHS.translation}`]);

		runDocker(["start", containerName], { timeoutMs: 120_000 });
		const portOutput = runDocker(["port", containerName, "27015/tcp"]).output;
		const portMatch = portOutput.match(/127\.0\.0\.1:(\d+)/);
		if (!portMatch) throw new Error(`unable to determine published RCON port from: ${portOutput.trim()}`);
		const rconPort = Number(portMatch[1]);
		console.log(`RCON: 127.0.0.1:${rconPort} (container 27015/tcp) -> TF2 + SourceMod booting`);

		const versionOutput = await waitForRcon({ port: rconPort, password: rconPassword, containerName, timeoutMs: waitMs });

		const rcon = async (command) => rconCommand({ port: rconPort, password: rconPassword, command, timeoutMs: 15_000 });
		const [extsList, pluginsList, findOutput] = await Promise.all([
			rcon("sm exts list"),
			rcon("sm plugins list"),
			rcon("find ozf_bans"),
		]);
		const pluginMatch = pluginsList.match(PLUGIN_LIST_ENTRY);
		const pluginId = pluginMatch ? pluginMatch[1] : null;
		const pluginInfo = pluginId ? await rcon(`sm plugins info ${pluginId}`) : "";
		const smLogs = runDocker(
			["exec", containerName, "sh", "-c", "cat /home/tf2/server/tf/addons/sourcemod/logs/*.log 2>/dev/null || true"],
			{ allowFailure: true, timeoutMs: 30_000 },
		).output;
		const consoleLog = runDocker(["logs", containerName], { allowFailure: true, timeoutMs: 30_000 }).output;

		writeArtifact("server-console.log", consoleLog);
		writeArtifact("sourcemod-logs.log", smLogs);
		writeArtifact("rcon-version.txt", versionOutput);
		writeArtifact("rcon-extensions.txt", extsList);
		writeArtifact("rcon-plugins.txt", pluginsList);
		writeArtifact("rcon-plugin-info.txt", pluginInfo);
		writeArtifact("rcon-convars.txt", findOutput);

		const convars = parseConvars(findOutput);
		const smVersionLine = versionOutput.split("\n").find((line) => /SourceMod Version:/.test(line))?.trim() ?? "(missing)";
		const extensionLine = extsList
			.split("\n")
			.find((line) => /REST in Pawn|rip\.ext/i.test(line))
			?.trim() ?? "(missing)";
		const pluginLine = pluginMatch?.[0]?.trim() ?? "(missing)";
		const consoleErrors = findErrorLines(consoleLog);
		const smLogErrors = findErrorLines(smLogs);
		const allErrors = [...new Set([...consoleErrors, ...smLogErrors])];

		console.log(`SOURCEMOD: ${smVersionLine}`);
		console.log(`EXTENSION: ${extensionLine}`);
		console.log(`PLUGIN: ${pluginLine}`);
		console.log(`PLUGIN INFO: ${pluginInfo.trim().replace(/\s*\n\s*/g, " | ")}`);
		console.log(`CONVARS: ${describeConvars(convars) || "(none)"}`);
		console.log(`LOG ERRORS: ${allErrors.length === 0 ? "0" : `${allErrors.length}`}`);
		for (const line of allErrors.slice(0, 20)) console.log(`  LOG ERROR: ${line}`);

		if (negative) {
			const expected = {
				"missing-ripext": /rip\.ext|Required extension|native[^\n]*not found|Failed to load plugin|Error while loading plugin/i,
				"corrupt-smx": /Failed to load plugin[^\n]*ozf_bans|Error while loading plugin[^\n]*ozf_bans|ozf_bans\.smx[^\n]*(?:error|fail|invalid|not a valid)|Unable to load plugin[^\n]*ozf_bans/i,
			}[negative];
			const failureLines = allErrors.filter((line) => expected.test(line));
			if (pluginMatch) {
				throw new Error(`negative probe "${negative}" unexpectedly loaded the plugin: ${pluginMatch[0].trim()}`);
			}
			if (failureLines.length === 0) {
				throw new Error(
					`negative probe "${negative}" did not produce the expected runtime error; observed: ${allErrors.join(" | ") || "(none)"}`,
				);
			}
			if (negative === "missing-ripext" && EXPECTED_RIPEXT.test(extsList)) {
				throw new Error("negative probe missing-ripext still reported the REST in Pawn extension");
			}
			const summary = `OK: negative probe "${negative}" failed to load ozf_bans as expected: ${failureLines[0]}`;
			console.log(summary);
			writeArtifact("summary.txt", summary);
			return { negative, failureLines };
		}

		const failures = [];
		if (!EXPECTED_SOURCEMOD_VERSION.test(versionOutput)) {
			failures.push(`SourceMod 1.12 was not reported: ${smVersionLine}`);
		}
		if (!EXPECTED_RIPEXT.test(extsList)) {
			failures.push("rip.ext (REST in Pawn 1.3.2) extension is not loaded");
		}
		if (!pluginMatch) {
			failures.push("ozf_bans 3.0.0 is not present in sm plugins list");
		} else {
			if (!/Status:\s*running/i.test(pluginInfo)) failures.push("sm plugins info does not report Status: running");
			if (!new RegExp(`Filename:\\s*${PLUGIN_FILENAME.replace(".", "\\.")}`).test(pluginInfo)) {
				failures.push("sm plugins info does not report Filename: ozf_bans.smx");
			}
			if (!new RegExp(`Version:\\s*${PLUGIN_VERSION.replace(/\./g, "\\.")}`).test(pluginInfo)) {
				failures.push(`sm plugins info does not report Version: ${PLUGIN_VERSION}`);
			}
		}
		for (const [name, expectedValue] of EXPECTED_CONVARS) {
			if (!convars.has(name)) failures.push(`missing convar ${name}`);
			else if (convars.get(name) !== expectedValue) {
				failures.push(`convar ${name} default is "${convars.get(name)}", expected "${expectedValue}"`);
			}
		}
		for (const name of convars.keys()) {
			if (!EXPECTED_CONVARS.has(name)) failures.push(`unexpected ozf_bans convar ${name}`);
		}
		for (const line of allErrors) failures.push(`runtime log error: ${line}`);
		if (failures.length > 0) {
			writeArtifact("failure.txt", failures.join("\n"));
			throw new Error(`SourceMod smoke assertions failed:\n  - ${failures.join("\n  - ")}`);
		}

		const summary = [
			`OK: plugin smoke passed`,
			`  sourcemod: ${smVersionLine}`,
			`  extension: ${extensionLine}`,
			`  plugin: ${pluginLine}`,
			`  plugin status: running (${PLUGIN_FILENAME} ${PLUGIN_VERSION})`,
			`  convars: ${describeConvars(convars)}`,
			`  runtime log errors: 0`,
			`  logs: ${path.relative(repoRoot, ARTIFACT_DIR)}`,
		].join("\n");
		console.log(summary);
		writeArtifact("summary.txt", summary);
		return { negative: null };
	} finally {
		if (containerCreated && !options.keepContainer) {
			const cleanup = runDocker(["rm", "-f", containerName], { allowFailure: true, timeoutMs: 60_000 });
			if (cleanup.status === 0) console.log(`CLEANUP: removed container ${containerName}`);
			else console.log(`CLEANUP WARNING: failed to remove container ${containerName}: ${cleanup.output.trim()}`);
		} else if (containerCreated) {
			console.log(`CLEANUP: kept container ${containerName} (--keep-container)`);
		}
	}
}

function parseArgs(argv) {
	const options = {
		offline: false,
		forceFetch: false,
		image: process.env.OZF_SMOKE_IMAGE || DEFAULT_IMAGE,
		waitSeconds: 240,
		negative: null,
		keepContainer: false,
		spcomp: undefined,
		sourceModInclude: undefined,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--offline") options.offline = true;
		else if (arg === "--force-fetch") options.forceFetch = true;
		else if (arg === "--keep-container") options.keepContainer = true;
		else if (arg === "--image") options.image = argv[++i];
		else if (arg === "--wait-seconds") options.waitSeconds = Number(argv[++i]);
		else if (arg === "--spcomp") options.spcomp = argv[++i];
		else if (arg === "--sourcemod-include") options.sourceModInclude = argv[++i];
		else if (arg === "--negative") options.negative = argv[++i];
		else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: node scripts/verify-plugin-smoke.mjs [--offline] [--force-fetch] [--image <ref>] " +
					"[--wait-seconds <n>] [--spcomp <path>] [--sourcemod-include <dir>] " +
					"[--negative missing-ripext|corrupt-smx] [--keep-container]",
			);
			process.exit(0);
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}
	if (options.negative && !["missing-ripext", "corrupt-smx"].includes(options.negative)) {
		throw new Error(`unknown --negative probe: ${options.negative}`);
	}
	if (!Number.isFinite(options.waitSeconds) || options.waitSeconds <= 0) {
		throw new Error(`invalid --wait-seconds value: ${options.waitSeconds}`);
	}
	return options;
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

	console.log("== contract fixture verification ==");
	verifyContractFixtures();

	console.log("== plugin CI workflow wiring ==");
	const ciResult = verifyPluginCiWiring();
	console.log(`OK: ${ciResult}`);

	console.log("== compile with SourceMod 1.12 and pinned sm-ripext headers ==");
	compileAndPackage(options);

	console.log("== SourceMod runtime smoke ==");
	await runContainerSmoke(options);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(`ERROR: ${error.message}`);
		process.exitCode = 1;
	});
}
