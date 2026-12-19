#!/usr/bin/env node
// Documentation coverage checker for the ozf-bans-suite planning docs.
// Usage: node scripts/check-docs.mjs [--docs-dir <path>]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePluginDocs } from "./check-plugin-migration.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  if (!value) {
    console.error(`missing value for ${flag}`);
    process.exit(2);
  }
  return value;
}

const docsDir = argValue("--docs-dir")
  ? path.resolve(process.cwd(), argValue("--docs-dir"))
  : path.join(repoRoot, "docs");

const errors = [];
const fail = (message) => errors.push(message);
const stripCode = (value) => String(value ?? "").replace(/`/g, "").trim();
const norm = (value) => stripCode(value).toLowerCase();

function readRequired(fileName) {
  const filePath = path.join(docsDir, fileName);
  if (!fs.existsSync(filePath)) {
    fail(`missing file: ${fileName}`);
    return "";
  }
  return fs.readFileSync(filePath, "utf8");
}

const indexText = readRequired("coverage-index.json");
let index = null;
try {
  index = JSON.parse(indexText || "{}");
} catch (error) {
  fail(`invalid coverage-index.json: ${error.message}`);
}

const parity = readRequired("sourcebans-parity.md");
const migration = readRequired("data-migration.md");
const privacy = readRequired("privacy.md");
const pluginMigration = readRequired("plugin-migration.md");
const pluginAnnouncement = readRequired("plugin-v3-release-announcement.md");
const readmePath = path.join(repoRoot, "README.md");
const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, "utf8") : "";

function splitRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function isSeparator(line) {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function parseMarkdown(markdown, docName) {
  const lines = markdown.split(/\r?\n/);
  const tables = [];
  const headings = [];
  const headingStack = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      while (headingStack.length && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
      headings.push(text);
      continue;
    }
    if (!line.trim().startsWith("|")) continue;
    if (i + 1 >= lines.length || !isSeparator(lines[i + 1])) continue;

    const headerLine = line;
    const headers = splitRow(headerLine).map((cell) => cell.trim());
    const rows = [];
    let j = i + 2;
    for (; j < lines.length; j += 1) {
      const rowLine = lines[j];
      if (!rowLine.trim().startsWith("|")) break;
      const cells = splitRow(rowLine);
      if (cells.length !== headers.length) {
        fail(`${docName}: table row has ${cells.length} cells but header has ${headers.length}: ${rowLine.slice(0, 90)}`);
      }
      rows.push(cells);
    }
    tables.push({
      heading: headingStack.length ? headingStack[headingStack.length - 1].text : "",
      headingPath: headingStack.map((h) => h.text),
      headers,
      rows,
    });
    i = j - 1;
  }
  return { tables, headings };
}

const parsed = {
  parity: parseMarkdown(parity, "sourcebans-parity.md"),
  migration: parseMarkdown(migration, "data-migration.md"),
  privacy: parseMarkdown(privacy, "privacy.md"),
};

const parityAllowed = new Set(["implement", "archive-only", "excluded per user"]);
const migrationAllowed = new Set(["import", "archive-only", "skip"]);

function tableInHeading(doc, docName, headingPattern) {
  const matches = doc.tables.filter((table) =>
    table.headingPath.some((heading) => headingPattern.test(heading)),
  );
  if (matches.length === 0) {
    fail(`${docName}: no table under heading matching ${headingPattern}`);
    return null;
  }
  return matches[0];
}

function dispositionColumn(table) {
  return table.headers.findIndex((header) => /disposition/i.test(stripCode(header)));
}

function validateDispositions(table, docName, allowed) {
  const col = dispositionColumn(table);
  if (col === -1) {
    fail(`${docName}: table under "${table.heading}" has no Disposition column`);
    return;
  }
  for (const row of table.rows) {
    const disposition = norm(row[col]);
    if (!disposition) {
      fail(`${docName}: blank disposition under "${table.heading}" for "${stripCode(row[0])}"`);
    } else if (!allowed.has(disposition)) {
      fail(`${docName}: invalid disposition "${disposition}" under "${table.heading}" for "${stripCode(row[0])}"`);
    }
  }
}

function checkCoverage(table, docName, items, label, allowed) {
  if (!table) return 0;
  validateDispositions(table, docName, allowed);
  const seen = new Set();
  for (const row of table.rows) {
    const key = stripCode(row[0]);
    if (seen.has(key)) fail(`${docName}: duplicate ${label} row: ${key}`);
    seen.add(key);
    if (row.some((cell) => stripCode(cell) === "")) {
      fail(`${docName}: empty cell for ${label} row: ${key}`);
    }
  }
  for (const item of items) {
    if (!seen.has(item)) fail(`${docName}: missing ${label} row: ${item}`);
  }
  for (const key of seen) {
    if (!items.includes(key)) fail(`${docName}: unexpected ${label} row: ${key}`);
  }
  return seen.size;
}

const counts = {
  publicPages: 0,
  adminPages: 0,
  supportingEndpoints: 0,
  apiActions: 0,
  settingsKeys: 0,
  permissionFlags: 0,
  dumpTables: 0,
  schemaOnlyTables: 0,
  customReasons: 0,
  privacyFields: 0,
  privacyDestinations: 0,
};

if (index && index.counts) {
  for (const key of Object.keys(counts)) {
    if (typeof index.counts[key] === "number" && Array.isArray(index[key]) && index.counts[key] !== index[key].length) {
      fail(`coverage-index.json: counts.${key} is ${index.counts[key]} but list has ${index[key].length}`);
    }
  }
}

// ---------- parity doc ----------
const paritySections = [
  ["Public pages", "publicPages", /^Public pages$/i],
  ["Admin pages", "adminPages", /^Admin pages$/i],
  ["Supporting endpoints", "supportingEndpoints", /^Supporting endpoints$/i],
  ["API actions", "apiActions", /^API actions$/i],
  ["Settings keys", "settingsKeys", /^Settings keys$/i],
  ["Permission flags", "permissionFlags", /^Permission flags$/i],
];

for (const [label, key, pattern] of paritySections) {
  const table = tableInHeading(parsed.parity, "sourcebans-parity.md", pattern);
  if (!table) continue;
  counts[key] = checkCoverage(table, "sourcebans-parity.md", index[key], label, parityAllowed);
}

for (const table of parsed.parity.tables) {
  if (dispositionColumn(table) !== -1 && !paritySections.some(([label]) => table.heading === label)) {
    validateDispositions(table, "sourcebans-parity.md", parityAllowed);
  }
}

for (const phrase of [
  "ffe76e49",
  "Excluded per user",
  "Replaced",
  "Disabled by import",
  "SMTP, account, and recovery",
  "Demos",
  "Steam group and friend helpers",
  "GeoIP",
  "Export scope",
]) {
  if (!parity.toLowerCase().includes(phrase.toLowerCase())) {
    fail(`sourcebans-parity.md: missing required topic "${phrase}"`);
  }
}

// ---------- migration doc ----------
const tableDispositions = tableInHeading(parsed.migration, "data-migration.md", /^Table dispositions$/i);
if (tableDispositions) {
  validateDispositions(tableDispositions, "data-migration.md", migrationAllowed);
  const seen = new Set();
  for (const row of tableDispositions.rows) {
    const key = stripCode(row[0]);
    seen.add(key);
    if (row.some((cell) => stripCode(cell) === "")) {
      fail(`data-migration.md: empty cell for table row: ${key}`);
    }
  }
  for (const table of index.dumpTables || []) {
    if (!seen.has(table)) fail(`data-migration.md: missing dump table row: ${table}`);
  }
  for (const table of index.schemaOnlyTables || []) {
    if (!seen.has(table)) fail(`data-migration.md: missing schema-only table row: ${table}`);
  }
  counts.dumpTables = (index.dumpTables || []).filter((table) => seen.has(table)).length;
  counts.schemaOnlyTables = (index.schemaOnlyTables || []).filter((table) => seen.has(table)).length;
}

if (counts.dumpTables !== 19) {
  fail(`coverage-index.json: expected 19 actual dump tables, found ${counts.dumpTables}`);
}
if (!migration.includes("19 `CREATE TABLE`")) {
  fail("data-migration.md: actual count must state that dump.sql contains 19 `CREATE TABLE` statements");
}
if (!migration.includes("sb_notes")) {
  fail("data-migration.md: must account for schema-only table sb_notes");
}

for (const [label, pattern] of [
  ["Source precedence", /^Source precedence$/i],
  ["ID mapping", /^ID mapping$/i],
  ["Anomaly rules", /^Anomaly rules$/i],
  ["Reason and duration mapping", /^Reason and duration mapping$/i],
  ["Import order and rerun semantics", /^Import order and rerun semantics$/i],
  ["Write-aware rollback", /^Write-aware rollback$/i],
]) {
  if (!parsed.migration.headings.some((heading) => pattern.test(heading))) {
    fail(`data-migration.md: missing heading "${label}"`);
  }
}

const idTable = tableInHeading(parsed.migration, "data-migration.md", /^ID mapping$/i);
if (idTable) {
  if (idTable.rows.length < 10) fail("data-migration.md: ID mapping table has too few rows");
  for (const row of idTable.rows) {
    if (row.some((cell) => stripCode(cell) === "")) {
      fail(`data-migration.md: empty cell in ID mapping row: ${stripCode(row[0])}`);
    }
  }
}

const anomalyTable = tableInHeading(parsed.migration, "data-migration.md", /^Anomaly rules$/i);
if (anomalyTable) {
  if (anomalyTable.rows.length < 10) fail("data-migration.md: anomaly rules table has too few rows");
  for (const row of anomalyTable.rows) {
    if (row.some((cell) => stripCode(cell) === "")) {
      fail(`data-migration.md: empty cell in anomaly rule row: ${stripCode(row[0])}`);
    }
  }
}

const reasonTable = tableInHeading(parsed.migration, "data-migration.md", /^Reason and duration mapping$/i);
if (reasonTable) {
  const seen = new Set();
  for (const row of reasonTable.rows) {
    const key = stripCode(row[0]);
    seen.add(key);
    if (row.length < 5 || row.some((cell) => stripCode(cell) === "")) {
      fail(`data-migration.md: incomplete reason mapping row: ${key}`);
    }
  }
  for (const reason of index.customReasons || []) {
    if (!seen.has(reason)) fail(`data-migration.md: missing custom reason mapping row: ${reason}`);
  }
  for (const key of seen) {
    if (!(index.customReasons || []).includes(key)) fail(`data-migration.md: unexpected custom reason row: ${key}`);
  }
  counts.customReasons = (index.customReasons || []).filter((reason) => seen.has(reason)).length;
  if (counts.customReasons !== 8) fail(`data-migration.md: expected 8 custom reasons, found ${counts.customReasons}`);
  if (!migration.includes("bans.customreasons")) fail("data-migration.md: must name bans.customreasons");
}

if (!/live legacy database is authoritative/i.test(migration)) {
  fail("data-migration.md: must state that the live legacy database is authoritative at cutover");
}
if (!/dump\.sql.*dev(elopment)? baseline/i.test(migration)) {
  fail("data-migration.md: must state that dump.sql is the development baseline");
}

// ---------- privacy doc ----------
const matrix = parsed.privacy.tables.find((table) => {
  const headers = table.headers.map(norm);
  return (
    headers.includes("retention") &&
    (index.privacyDestinations || []).every((destination) => headers.includes(destination.toLowerCase()))
  );
});

if (!matrix) {
  fail("privacy.md: no exposure matrix with all destinations and a Retention column");
} else {
  const headerMap = new Map();
  matrix.headers.forEach((header, i) => headerMap.set(norm(header), i));
  const fieldCol = matrix.headers.findIndex((header) => /^field$/i.test(stripCode(header)));
  if (fieldCol === -1) fail("privacy.md: exposure matrix has no Field column");
  const seen = new Set();
  for (const row of matrix.rows) {
    const field = stripCode(row[fieldCol]);
    seen.add(field);
    if (!field) fail("privacy.md: exposure matrix row with empty field");
    for (const [name, col] of headerMap.entries()) {
      if (stripCode(row[col]) === "") {
        fail(`privacy.md: empty "${name}" cell for field "${field}"`);
      }
    }
  }
  const fields = index.privacyFields || [];
  for (const field of fields) {
    if (!seen.has(field)) fail(`privacy.md: missing field row: ${field}`);
  }
  for (const field of seen) {
    if (!fields.includes(field)) fail(`privacy.md: unexpected field row: ${field}`);
  }
  counts.privacyFields = fields.filter((field) => seen.has(field)).length;
  counts.privacyDestinations = (index.privacyDestinations || []).filter((destination) =>
    headerMap.has(destination.toLowerCase()),
  ).length;
  const retentionCol = headerMap.get("retention");
  for (const row of matrix.rows) {
    if (stripCode(row[retentionCol]) === "") {
      fail(`privacy.md: empty retention cell for field "${stripCode(row[fieldCol])}"`);
    }
  }
}

for (const heading of ["Principles", "Exposure matrix", "Destination rules", "Retention and removal requests"]) {
  if (!parsed.privacy.headings.some((text) => text.toLowerCase() === heading.toLowerCase())) {
    fail(`privacy.md: missing heading "${heading}"`);
  }
}

for (const topic of [
  "public pages",
  "public api",
  "discord",
  "admin export",
  "logs",
  "backups",
  "email",
  "mail outbox",
  "notes",
  "ip addresses",
  "password hash",
  "webhook url",
  "smtp password",
  "retention",
]) {
  if (!privacy.toLowerCase().includes(topic)) {
    fail(`privacy.md: missing required topic "${topic}"`);
  }
}

// ---------- plugin migration and operator communication ----------
for (const error of validatePluginDocs({
  migration: pluginMigration,
  announcement: pluginAnnouncement,
  readme,
})) {
  fail(error);
}

// ---------- secret and PII scan ----------
const forbiddenPatterns = [
  ["email address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["IPv4 literal", /\b(?:\d{1,3}\.){3}\d{1,3}\b/],
  ["bcrypt hash", /\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/],
  ["Steam64 literal", /\b7656\d{13}\b/],
  ["Discord webhook URL", /discord(?:app)?\.com\/api\/webhooks\/\d+/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["em or en dash", /[\u2013\u2014]/],
];

let scanHits = 0;
for (const [docName, text] of [
  ["sourcebans-parity.md", parity],
  ["data-migration.md", migration],
  ["privacy.md", privacy],
  ["plugin-migration.md", pluginMigration],
  ["plugin-v3-release-announcement.md", pluginAnnouncement],
  ["coverage-index.json", indexText],
]) {
  for (const [label, pattern] of forbiddenPatterns) {
    const globalPattern = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let match;
    while ((match = globalPattern.exec(text)) !== null) {
      scanHits += 1;
      const lineNo = text.slice(0, match.index).split(/\r?\n/).length;
      fail(`${docName}:${lineNo}: forbidden ${label} pattern matched`);
    }
  }
}

// ---------- report ----------
if (errors.length) {
  console.error(`docs check failed with ${errors.length} error(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

const baseline = index.baseline?.shortCommit || index.baseline?.commit || "unknown";
console.log(`docs check: baseline ${baseline}`);
console.log(
  `parity: publicPages ${counts.publicPages}/${index.publicPages.length}, ` +
    `adminPages ${counts.adminPages}/${index.adminPages.length}, ` +
    `supportingEndpoints ${counts.supportingEndpoints}/${index.supportingEndpoints.length}, ` +
    `apiActions ${counts.apiActions}/${index.apiActions.length}, ` +
    `settingsKeys ${counts.settingsKeys}/${index.settingsKeys.length}, ` +
    `permissionFlags ${counts.permissionFlags}/${index.permissionFlags.length}`,
);
console.log(
  `data-migration: dumpTables ${counts.dumpTables}/19 actual, ` +
    `schemaOnlyTables ${counts.schemaOnlyTables}/${index.schemaOnlyTables.length}, ` +
    `customReasons ${counts.customReasons}/8`,
);
console.log(
  `privacy: fields ${counts.privacyFields}/${index.privacyFields.length}, ` +
    `destinations ${counts.privacyDestinations}/${index.privacyDestinations.length}`,
);
console.log(`secret/PII scan: ${scanHits} matches`);
console.log("docs check passed");
