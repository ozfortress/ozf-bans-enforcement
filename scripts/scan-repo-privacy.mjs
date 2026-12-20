#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const listed = spawnSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "buffer" });
if (listed.status !== 0) {
  console.error("privacy scan: git ls-files failed");
  process.exit(2);
}
const files = listed.stdout.toString("utf8").split("\0").filter(Boolean);
const allowedSql = new Set(["web/tests/fixtures/legacy-sample.sql"]);
const excludedPrefixes = ["web/node_modules/", "web/.svelte-kit/", "web/build/", "build/"];
const forbiddenNames = [/^dump\.sql$/i, /^\.env$/i, /^\.env\.(?!example$)/i, /\.pem$/i, /\.key$/i, /\.p12$/i, /\.pfx$/i];
const binaryExtensions = new Set([".smx", ".zip", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff", ".woff2", ".ttf", ".wasm"]);
const patterns = [
  [/139\.99\.200\.223/, "known legacy MySQL host"],
  [/-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/, "private key material"],
  [/\bPVEAPIToken=[A-Za-z0-9@!._-]+=[A-Za-z0-9+/=_-]{16,}/, "Proxmox API token"],
  [/\bAPP_ENCRYPTION_KEY\s*=\s*[A-Za-z0-9+/=_-]{32,}/, "hardcoded encryption key"],
  [/\bSESSION_SECRET\s*=\s*(?!e2e-|synthetic|test|<|\$\{)[A-Za-z0-9+/=_-]{32,}/, "hardcoded session secret"]
];
const findings = [];

for (const relative of files) {
  if (excludedPrefixes.some((prefix) => relative.startsWith(prefix))) continue;
  const base = path.basename(relative);
  if (forbiddenNames.some((pattern) => pattern.test(base))) {
    findings.push(`${relative}: forbidden tracked secret/dump filename`);
    continue;
  }
  if (/\.sql$/i.test(relative) && !allowedSql.has(relative) && !relative.startsWith("web/drizzle/")) {
    findings.push(`${relative}: tracked SQL file is not a Drizzle migration or the synthetic fixture`);
    continue;
  }
  if (binaryExtensions.has(path.extname(relative).toLowerCase())) continue;
  const full = path.join(repoRoot, relative);
  let data;
  try {
    const stat = fs.statSync(full);
    if (stat.size > 2_000_000) continue;
    data = fs.readFileSync(full);
  } catch {
    continue;
  }
  if (data.includes(0)) continue;
  const text = data.toString("utf8");
  const isTestOrDocFixture =
    relative.startsWith("web/tests/") ||
    relative === "web/docker-compose.test.yml" ||
    relative === ".env.example" ||
    relative === "web/src/lib/server/runtime/bootstrap.ts" ||
    relative === "scripts/scan-repo-privacy.mjs";
  for (const [pattern, label] of patterns) {
    if (isTestOrDocFixture && label !== "known legacy MySQL host") continue;
    if (pattern.test(text)) findings.push(`${relative}: ${label}`);
  }
  if (!isTestOrDocFixture) {
    const dbUrls = text.matchAll(/mysql:\/\/[^:\s/]+:([^@\s]+)@/g);
    for (const match of dbUrls) {
      const password = match[1] ?? "";
      if (/^(?:<.*|\$\{.*|password|pass|test|synthetic|example|redacted|secret|ci-|ozf_test|root)/i.test(password)) continue;
      findings.push(`${relative}: database URL with inline credentials`);
      break;
    }
  }
}

if (findings.length) {
  console.error("privacy scan failed:");
  for (const finding of findings) console.error(`- ${finding}`);
  process.exit(1);
}
console.log(`privacy scan passed: ${files.length} tracked files, 0 findings`);
