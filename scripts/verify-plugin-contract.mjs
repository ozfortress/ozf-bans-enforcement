#!/usr/bin/env node
// Contract verification for the ozf_bans SourceMod plugin and its v1 API payloads.
// Usage:
//   node scripts/verify-plugin-contract.mjs                  (validates all fixtures)
//   node scripts/verify-plugin-contract.mjs path/to/file.json (validates given fixture(s))
// Exits non-zero when the plugin source or any fixture breaks the frozen contract.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const fixtureDir = path.join(scriptDir, "fixtures", "plugin-contract");
const pluginPath = path.join(repoRoot, "scripting", "ozf_bans.sp");
const openApiPath = path.join(repoRoot, "web", "static", "openapi.json");
const docsPath = path.join(repoRoot, "docs", "public-api.md");

const TOP_LEVEL_KEYS = ["schemaVersion", "checkedAt", "query", "banned", "ban", "commsBanned", "comms"];
const BAN_KEYS = ["id", "playerName", "reason", "createdAt", "expiresAt", "permanent"];
const COMMS_KEYS = ["id", "type", "reason", "createdAt", "expiresAt", "permanent"];
const QUERY_KEYS = ["type", "value"];
const COMMS_TYPES = new Set(["mute", "gag", "silence", "unknown"]);
const ISO_UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const STEAM64 = /^\d{17}$/;

const errors = [];
const fail = (message) => errors.push(message);

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const sameKeys = (object, expected) => {
  const actual = Object.keys(object).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
};

function isIsoUtc(value) {
  return typeof value === "string" && ISO_UTC_MS.test(value) && !Number.isNaN(Date.parse(value));
}

function checkKeys(object, expected, label) {
  if (!isPlainObject(object)) {
    fail(`${label}: expected object`);
    return false;
  }
  const actual = Object.keys(object).sort();
  const wanted = [...expected].sort();
  if (!sameKeys(object, expected)) {
    const missing = wanted.filter((key) => !actual.includes(key));
    const extra = actual.filter((key) => !wanted.includes(key));
    if (missing.length) fail(`${label}: missing keys ${missing.join(", ")}`);
    if (extra.length) fail(`${label}: unexpected keys ${extra.join(", ")}`);
    return false;
  }
  return true;
}

function checkExpiry(object, label) {
  if (object.permanent === true) {
    if (object.expiresAt !== null) fail(`${label}: permanent entry must have expiresAt null`);
  } else if (object.permanent === false) {
    if (!isIsoUtc(object.expiresAt)) fail(`${label}: timed entry must have ISO UTC expiresAt`);
  } else {
    fail(`${label}: permanent must be a boolean`);
  }
}

function checkBan(ban, label) {
  if (!checkKeys(ban, BAN_KEYS, label)) return;
  if (!Number.isInteger(ban.id)) fail(`${label}: id must be an integer`);
  if (typeof ban.playerName !== "string") fail(`${label}: playerName must be a string`);
  if (typeof ban.reason !== "string") fail(`${label}: reason must be a string`);
  if (!isIsoUtc(ban.createdAt)) fail(`${label}: createdAt must be ISO UTC with milliseconds`);
  if (ban.expiresAt !== null && !isIsoUtc(ban.expiresAt)) fail(`${label}: expiresAt must be ISO UTC or null`);
  checkExpiry(ban, label);
}

function checkComms(items, queryType, label) {
  if (!Array.isArray(items)) {
    fail(`${label}: comms must be an array`);
    return;
  }
  if (queryType === "ip" && items.length !== 0) {
    fail(`${label}: IP queries must return an empty comms array`);
  }
  items.forEach((item, index) => {
    const itemLabel = `${label}[${index}]`;
    if (!checkKeys(item, COMMS_KEYS, itemLabel)) return;
    if (!Number.isInteger(item.id)) fail(`${itemLabel}: id must be an integer`);
    if (!COMMS_TYPES.has(item.type)) fail(`${itemLabel}: type must be one of ${[...COMMS_TYPES].join(", ")}`);
    if (typeof item.reason !== "string") fail(`${itemLabel}: reason must be a string`);
    if (!isIsoUtc(item.createdAt)) fail(`${itemLabel}: createdAt must be ISO UTC with milliseconds`);
    if (item.expiresAt !== null && !isIsoUtc(item.expiresAt)) fail(`${itemLabel}: expiresAt must be ISO UTC or null`);
    checkExpiry(item, itemLabel);
  });
}

function validateFixture(payload, label) {
  if (!checkKeys(payload, TOP_LEVEL_KEYS, label)) return;
  if (payload.schemaVersion !== 1) fail(`${label}: schemaVersion must be 1`);
  if (!isIsoUtc(payload.checkedAt)) fail(`${label}: checkedAt must be ISO UTC with milliseconds`);

  if (checkKeys(payload.query, QUERY_KEYS, `${label}.query`)) {
    if (payload.query.type !== "steamid" && payload.query.type !== "ip") {
      fail(`${label}.query: type must be steamid or ip`);
    }
    if (typeof payload.query.value !== "string" || payload.query.value.length === 0) {
      fail(`${label}.query: value must be a non-empty string`);
    } else if (payload.query.type === "steamid" && !STEAM64.test(payload.query.value)) {
      fail(`${label}.query: steamid value must be canonical Steam64`);
    }
  }

  if (typeof payload.banned !== "boolean") fail(`${label}: banned must be a boolean`);
  if (payload.banned !== (payload.ban !== null)) fail(`${label}: banned must mirror ban !== null`);
  if (payload.ban !== null) checkBan(payload.ban, `${label}.ban`);

  if (typeof payload.commsBanned !== "boolean") fail(`${label}: commsBanned must be a boolean`);
  if (Array.isArray(payload.comms) && payload.commsBanned !== (payload.comms.length > 0)) {
    fail(`${label}: commsBanned must mirror comms.length > 0`);
  }
  checkComms(payload.comms, payload.query?.type, `${label}.comms`);

  // Keys the plugin reads to decide enforcement.
  if (typeof payload.banned !== "boolean") fail(`${label}: plugin expects boolean banned`);
  if (typeof payload.commsBanned !== "boolean") fail(`${label}: plugin expects boolean commsBanned`);
}

function validateOpenApi() {
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(openApiPath, "utf8"));
  } catch (error) {
    fail(`openapi: ${error.message}`);
    return;
  }
  const responseSchema = spec?.components?.schemas?.PublicCheckResponse;
  if (!responseSchema) {
    fail("openapi: missing components.schemas.PublicCheckResponse");
    return;
  }
  const actualRequired = [...(responseSchema.required ?? [])].sort();
  const wantedRequired = [...TOP_LEVEL_KEYS].sort();
  if (actualRequired.length !== wantedRequired.length || actualRequired.some((key, i) => key !== wantedRequired[i])) {
    fail(`openapi: PublicCheckResponse.required (${actualRequired.join(", ")}) does not match frozen contract (${wantedRequired.join(", ")})`);
  }
  const properties = Object.keys(responseSchema.properties ?? {}).sort();
  if (properties.length !== wantedRequired.length || properties.some((key, i) => key !== wantedRequired[i])) {
    fail(`openapi: PublicCheckResponse.properties (${properties.join(", ")}) does not match frozen contract`);
  }
  const banRequired = [...(spec?.components?.schemas?.PublicCheckBan?.required ?? [])].sort();
  const wantedBan = [...BAN_KEYS].sort();
  if (banRequired.length !== wantedBan.length || banRequired.some((key, i) => key !== wantedBan[i])) {
    fail("openapi: PublicCheckBan.required does not match frozen contract");
  }
  const commsRequired = [...(spec?.components?.schemas?.PublicCheckComms?.required ?? [])].sort();
  const wantedComms = [...COMMS_KEYS].sort();
  if (commsRequired.length !== wantedComms.length || commsRequired.some((key, i) => key !== wantedComms[i])) {
    fail("openapi: PublicCheckComms.required does not match frozen contract");
  }
}

function validateDocsContract() {
  let markdown;
  try {
    markdown = fs.readFileSync(docsPath, "utf8");
  } catch (error) {
    fail(`docs: cannot read ${docsPath}: ${error.message}`);
    return;
  }
  const documented = new Set([...markdown.matchAll(/`([A-Za-z][A-Za-z0-9]*)`/g)].map((match) => match[1]));
  for (const key of [...TOP_LEVEL_KEYS, ...BAN_KEYS, ...COMMS_KEYS]) {
    if (!documented.has(key)) fail(`docs: public-api.md does not document key ${key}`);
  }
}

function validatePluginSource() {
  let source;
  try {
    source = fs.readFileSync(pluginPath, "utf8");
  } catch (error) {
    fail(`plugin: cannot read ${pluginPath}: ${error.message}`);
    return;
  }

  const required = [
    [/#define\s+PLUGIN_VERSION\s+"3\.0\.0"/, "PLUGIN_VERSION 3.0.0"],
    [/version\s*=\s*(?:PLUGIN_VERSION|"3\.0\.0")/, "plugin version 3.0.0"],
    [/#include\s+<ripext>/, "ripext include"],
    [/CreateConVar\(\s*"ozf_bans_warn"\s*,\s*"1"/, "ozf_bans_warn default 1"],
    [/CreateConVar\(\s*"ozf_bans_enforce"\s*,\s*"0"/, "ozf_bans_enforce default 0"],
    [/CreateConVar\(\s*"ozf_bans_enforce_comms"\s*,\s*"0"/, "ozf_bans_enforce_comms default 0"],
    [/CreateConVar\(\s*"ozf_bans_api_url"\s*,\s*"https:\/\/bans\.sterling\.rsl\.tf"/, "ozf_bans_api_url default"],
    [/CreateConVar\(\s*"ozf_bans_api_timeout"\s*,\s*"5\.0"/, "ozf_bans_api_timeout default 5.0"],
    [/"\/api\/v1\/bans\/check"/, "public check endpoint path"],
    [/AppendQueryParam\(\s*"steamid"/, "steamid query parameter"],
    [/SetHeader\(\s*"User-Agent"/, "User-Agent header"],
    [/\.GetBool\(\s*"banned"\s*\)/, "plugin reads boolean banned"],
    [/\.GetBool\(\s*"commsBanned"\s*\)/, "plugin reads boolean commsBanned"],
    [/HasKey\(\s*"banned"\s*\)/, "plugin checks banned key"],
    [/HasKey\(\s*"commsBanned"\s*\)/, "plugin checks commsBanned key"],
  ];
  for (const [pattern, description] of required) {
    if (!pattern.test(source)) fail(`plugin: missing ${description}`);
  }

  const forbidden = [
    [/#include\s+<dbi>/, "<dbi> include"],
    [/\bDatabase\b/, "Database handle/reference"],
    [/\bKeyValues\b/, "KeyValues config"],
    [/\bSQL_[A-Za-z]/, "SQL_ call"],
    [/139\.99\.200\.223/, "legacy database IP"],
    [/ozf_bans_public/, "legacy database user"],
    [/\bREGISTER\b/i, "server registration reference"],
    [/\b(?:host|user|pass|password)\s*[,=]/i, "hardcoded credential"],
  ];
  for (const [pattern, description] of forbidden) {
    if (pattern.test(source)) fail(`plugin: forbidden ${description}`);
  }

  if (/AppendQueryParam\(\s*"ip"/.test(source) || /["']ip["']\s*:/.test(source)) {
    fail("plugin: must not send client IP addresses");
  }
  if (!/\.Get\s*\(\s*OnBanCheckResponse/.test(source)) {
    fail("plugin: API request must be asynchronous via HTTPRequest.Get callback");
  }
}

function fixtureFilesFromArgs() {
  const args = process.argv.slice(2);
  if (args.length > 0) return args.map((file) => path.resolve(process.cwd(), file));
  return fs
    .readdirSync(fixtureDir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => path.join(fixtureDir, file));
}

validateOpenApi();
validateDocsContract();
validatePluginSource();

const fixtures = fixtureFilesFromArgs();
if (fixtures.length === 0) fail("fixtures: no JSON fixtures found");
for (const fixturePath of fixtures) {
  const label = path.relative(repoRoot, fixturePath) || path.basename(fixturePath);
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  } catch (error) {
    fail(`${label}: cannot parse JSON: ${error.message}`);
    continue;
  }
  validateFixture(payload, label);
}

if (errors.length > 0) {
  for (const message of errors) console.error(`FAIL: ${message}`);
  console.error(`plugin contract verification failed with ${errors.length} error(s)`);
  process.exit(1);
}

console.log(`OK: plugin contract verified (${fixtures.length} fixture(s))`);
