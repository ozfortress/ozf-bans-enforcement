#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const range = process.argv[2] || process.env.SIGNED_COMMIT_RANGE || "origin/main..HEAD";
const result = spawnSync(
  "git",
  ["log", "--no-merges", "--format=%H%x09%G?%x09%GS", range],
  { cwd: repoRoot, encoding: "utf8" }
);
if (result.status !== 0) {
  console.error(`signed-commit verification failed to read ${range}: ${result.stderr.trim()}`);
  process.exit(2);
}
const rows = result.stdout
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    const [sha, status, signer] = line.split("\t");
    return { sha, status, signer };
  });
const bad = rows.filter((row) => row.status !== "G");
if (bad.length) {
  console.error(`signed-commit verification failed: ${bad.length} unsigned or untrusted commit(s) in ${range}`);
  for (const row of bad) console.error(`- ${row.sha.slice(0, 12)} status=${row.status}`);
  process.exit(1);
}
console.log(`signed-commit verification passed: ${rows.length} signed commit(s) in ${range}`);
