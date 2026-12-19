#!/usr/bin/env node
// Validates the plugin v2 to v3 migration and operator communication docs.
// Exports validatePluginDocs so scripts/check-docs.mjs can run the same checks.
// Running this file directly also runs negative probes against in-memory copies.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

export const CUTOFF_PLACEHOLDER = "CUTOFF_DATE_OWNER_SET";

const CONVARS = [
  "ozf_bans_api_url",
  "ozf_bans_api_timeout",
  "ozf_bans_warn",
  "ozf_bans_enforce",
  "ozf_bans_enforce_comms",
];

function hasPattern(text, pattern) {
  return pattern.test(text);
}

function checkRequired(errors, docName, text, label, pattern) {
  if (!hasPattern(text, pattern)) {
    errors.push(`${docName}: missing required ${label} (${pattern})`);
  }
}

function checkConvars(errors, docName, text) {
  for (const convar of CONVARS) {
    if (!text.includes(convar)) {
      errors.push(`${docName}: missing v3 convar ${convar}`);
    }
  }
}

function checkCutoff(errors, docName, text) {
  checkRequired(errors, docName, text, "hard cutoff topic", /hard cutoff/i);
  checkRequired(errors, docName, text, "owner-set date field", /owner-set/i);
  checkRequired(errors, docName, text, "cutoff date placeholder", new RegExp(CUTOFF_PLACEHOLDER));
  checkRequired(errors, docName, text, "placeholder wording", /\bplaceholder\b/i);
  checkRequired(errors, docName, text, "date format placeholder", /YYYY-MM-DD/);
}

function checkNoRegistration(errors, docName, text) {
  checkRequired(
    errors,
    docName,
    text,
    "no-registration statement",
    /no server registration|no registration|doesn't register|does not register/i,
  );
  checkRequired(errors, docName, text, "no fleet enumeration statement", /fleet/i);
}

function checkUnsupportedClaims(errors, docName, text) {
  const lines = text.split(/\r?\n/);
  const automaticUpgrade = /\bautomatic(?:ally)?\s+upgrad|\bauto-?upgrad|\bupgrades?\s+itself\b|\bself-?updat/i;
  const negation = /\b(no|not|never|doesn't|don't|isn't|won't|cannot)\b/i;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (automaticUpgrade.test(line) && !negation.test(line)) {
      errors.push(
        `${docName}:${i + 1}: unsupported automatic-upgrade claim (must state there is no automatic upgrade)`,
      );
    }
  }

  const instruction = /\b(enter|provide|set|configure|add|supply|type|put|paste|save|include|use|need|needs)\b/i;
  const databaseTerm = /\b(mysql|database|databases\.cfg|sql)\b/i;
  const credentialTerm = /\b(password|passwd|credentials?|username|user)\b/i;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (instruction.test(line) && databaseTerm.test(line) && credentialTerm.test(line) && !negation.test(line)) {
      errors.push(`${docName}:${i + 1}: database-credential instruction found`);
    }
  }
}

export function validatePluginDocs({ migration = "", announcement = "", readme = "" }) {
  const errors = [];
  const migrationName = "plugin-migration.md";
  const announcementName = "plugin-v3-release-announcement.md";

  for (const [docName, text] of [
    [migrationName, migration],
    [announcementName, announcement],
  ]) {
    checkCutoff(errors, docName, text);
    checkRequired(errors, docName, text, "rip.ext requirement", /rip\.ext/);
    checkConvars(errors, docName, text);
    checkNoRegistration(errors, docName, text);
    checkRequired(errors, docName, text, "fail-open behavior", /fail-open|fails open/i);
    checkRequired(errors, docName, text, "rollback instructions", /rollback/i);
    checkRequired(errors, docName, text, "legacy v2.0.3 stale warning", /v2\.0\.3/);
    checkRequired(errors, docName, text, "legacy database staleness", /legacy database/i);
    checkRequired(errors, docName, text, "reporting location", /github\.com\/ozfortress\/ozf-bans-enforcement\/issues/);
    checkUnsupportedClaims(errors, docName, text);
  }

  checkRequired(errors, migrationName, migration, "SourceMod 1.12 requirement", /SourceMod 1\.12/);
  checkRequired(errors, migrationName, migration, "v3.0.0 version", /v3\.0\.0|3\.0\.0/);
  checkRequired(errors, migrationName, migration, "no database credentials statement", /no database credentials/i);
  checkRequired(errors, migrationName, migration, "MySQL removal statement", /MySQL/i);
  checkRequired(errors, migrationName, migration, "databases.cfg statement", /databases\.cfg/i);
  checkRequired(errors, migrationName, migration, "rollback section heading", /^## Rollback\s*$/m);

  checkRequired(
    errors,
    "README.md",
    readme,
    "link to docs/plugin-migration.md",
    /\[[^\]]*plugin-migration\.md[^\]]*\]\(docs\/plugin-migration\.md\)/,
  );
  checkRequired(
    errors,
    "README.md",
    readme,
    "link to docs/plugin-v3-release-announcement.md",
    /\[[^\]]*plugin-v3-release-announcement\.md[^\]]*\]\(docs\/plugin-v3-release-announcement\.md\)/,
  );

  return errors;
}

function readText(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
}

function loadDocs(repoRoot) {
  const docsDir = path.join(repoRoot, "docs");
  return {
    migration: readText(path.join(docsDir, "plugin-migration.md")),
    announcement: readText(path.join(docsDir, "plugin-v3-release-announcement.md")),
    readme: readText(path.join(repoRoot, "README.md")),
  };
}

function runNegativeProbes(docs) {
  const probes = [
    [
      "automatic-upgrade claim",
      `${docs.migration}\nThe plugin automatically upgrades itself to v3.0.0.\n`,
    ],
    [
      "database-credential instruction",
      `${docs.migration}\nEnter your MySQL password in databases.cfg before loading the plugin.\n`,
    ],
    [
      "missing owner-set date placeholder",
      docs.migration.replaceAll(CUTOFF_PLACEHOLDER, "2027-01-01"),
    ],
  ];

  const failures = [];
  for (const [label, mutated] of probes) {
    const probeDocs = { ...docs, migration: mutated };
    const errors = validatePluginDocs(probeDocs);
    if (errors.length === 0) {
      failures.push(`negative probe failed to reject: ${label}`);
    } else {
      console.log(`negative probe rejected: ${label} (${errors[0]})`);
    }
  }
  return failures;
}

function main() {
  const docs = loadDocs(REPO_ROOT);
  const errors = validatePluginDocs(docs);
  if (errors.length) {
    console.error(`plugin migration docs check failed with ${errors.length} error(s):`);
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }

  const probeFailures = runNegativeProbes(docs);
  if (probeFailures.length) {
    console.error(`plugin migration docs check failed with ${probeFailures.length} probe error(s):`);
    for (const error of probeFailures) console.error(`- ${error}`);
    process.exit(1);
  }

  console.log("plugin migration docs check passed");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
