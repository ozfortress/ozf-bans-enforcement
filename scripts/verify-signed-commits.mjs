#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "..");
const range = process.argv[2] || process.env.SIGNED_COMMIT_RANGE || "origin/main..HEAD";
const keyPath = path.join(repoRoot, "scripts", "keys", "clanker-signing-key.asc");
const gpgProgram =
  process.env.GPG_PROGRAM || (process.platform === "win32" ? "gpg.exe" : "gpg");
const home = mkdtempSync(path.join(tmpdir(), "ozf-signed-commits-"));

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, GNUPGHOME: home, ...(options.env ?? {}) },
    maxBuffer: 16 * 1024 * 1024
  });
}

try {
  const imported = run(gpgProgram, ["--batch", "--import", keyPath]);
  if (imported.status !== 0) {
    console.error(`signed-commit verification could not import ${keyPath}: ${(imported.stderr || "").trim()}`);
    process.exit(2);
  }
  const listed = run("git", ["log", "--no-merges", "--format=%H", range]);
  if (listed.status !== 0) {
    console.error(`signed-commit verification failed to read ${range}: ${(listed.stderr || "").trim()}`);
    process.exit(2);
  }
  const commits = listed.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const bad = [];
  for (const sha of commits) {
    const verified = run("git", ["-c", `gpg.program=${gpgProgram}`, "verify-commit", sha]);
    if (verified.status !== 0) bad.push({ sha, output: `${verified.stdout || ""}${verified.stderr || ""}`.trim() });
  }
  if (bad.length) {
    console.error(`signed-commit verification failed: ${bad.length} unsigned or untrusted commit(s) in ${range}`);
    for (const row of bad) {
      const reason = row.output.split(/\r?\n/).filter(Boolean).slice(-2).join(" | ");
      console.error(`- ${row.sha.slice(0, 12)} ${reason}`);
    }
    process.exit(1);
  }
  console.log(`signed-commit verification passed: ${commits.length} commit(s) verified with the Clanker public key in ${range}`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
