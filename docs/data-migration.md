# Data migration and legacy table dispositions

This document defines the one-time import from the legacy Sourcebans++ database into the clean suite schema. The legacy tables keep the `sb_` prefix and the new schema never reuses them.

## Actual table count

The plan text refers to 21 `sb_*` tables. The imported `dump.sql` actually contains 19 `CREATE TABLE` statements, and the Sourcebans++ baseline schema (`web/install/includes/sql/struc.sql` at commit `ffe76e49`) defines 20 tables: the same 19 plus `sb_notes`. The `sb_notes` table ships through the baseline updater path and is absent from this dump.

This document lists all 19 tables found in the dump, plus `sb_notes` as the one schema-only table that can exist in a live legacy database. That makes 20 known legacy tables in total. The count of 19 matches the dump and is asserted by `node scripts/check-docs.mjs` against `docs/coverage-index.json`. No real row values from the dump are copied into this repository, its tests, or its evidence.

## Source precedence

The live legacy database is authoritative at cutover. The `dump.sql` file is a development baseline only and can be stale or incomplete. If the dump and the live database disagree, import the live database.

Rules that follow from that precedence:

- Run a dry-run against the live source and compare source counts and anomaly totals with the last dump run before cutover.
- Never commit `dump.sql` or any copy of it. Tests use synthetic fixtures.
- The legacy database and legacy app stay untouched through cutover. No importer step deletes, updates, or truncates a legacy table.
- The importer reads through a dedicated read-only user. Connection details come from `LEGACY_DATABASE_URL` and are never logged.
- The importer runs under an advisory lock and records each run in `migration_runs`. A second run without force is a no-op after checking the completed run marker.
- Imports emit no Discord webhook rows. Imported bans, comms, submissions, and protests must not notify channels as if they were new actions.

## Table dispositions

Disposition values: `import` maps rows into active clean tables, `archive-only` copies a redacted row image into `legacy_archive` or `legacy_settings_archive` without activating the feature, and `skip` means nothing is copied.

| Legacy table | Rows in dump | Disposition | Target in clean schema | Mapping notes |
| --- | --- | --- | --- | --- |
| sb_admins | 11 | import | admins, admin_group_members | Skip aid 0 CONSOLE. Trim whitespace from authids, canonicalize SteamID, preserve bcrypt `$2y$` password hash, email, immunity, group, and mapped capabilities. Drop `srv_group`, `srv_flags`, and plaintext `srv_password`; they aren't copied into the new database. Login attempts and lockout start fresh. |
| sb_admins_servers_groups | 9 | archive-only | legacy_archive | Server and server-group admin mapping is excluded. Archive the raw join keys for audit continuity. |
| sb_banlog | 0 | archive-only | legacy_archive | Per-server enforcement events depend on the server system. Archive rows only. Dashboard stats come from bans and comms instead. |
| sb_bans | 129 | import | bans | Map type 0 Steam and 1 IP, identity, name, reason, timestamps, admin, source server label, removed metadata, and unban reason. Decode HTML entities in name and reason. Permanent rows set `is_permanent = 1` and `ends_at = NULL`. Active bans stay active. |
| sb_comments | 1 | import | comments | Map parent type B ban, C comm, S submission, P protest through the ID map. Decode entities in text. Preserve edit actor and edit time when present. |
| sb_comms | 80 | import | comms | Map type 1 mute, 2 gag, 3 silence. Same permanent, expiry, removal, and identity rules as bans. |
| sb_demos | 0 | import | demos | Import metadata only: dem type, parent id, stored filename, original filename. If a legacy file is present on the shared storage mount it's copied with a new random key and SHA-256. Missing files are recorded as anomalies and the metadata row keeps its display name with no downloadable file. |
| sb_groups | 3 | import | admin_groups, admin_group_members | Import web groups (`type = 0`) and their mapped capability masks. Any non-zero group type goes to legacy_archive because server groups are excluded. `gid = -1` marks owner and isn't a group row. |
| sb_log | 485 | import | audit_log | Import type mapped to severity, title, message, actor aid, and timestamp. Drop the SQL `query`, `function`, and `host` columns; archive a redacted image only if the row fails mapping. |
| sb_login_tokens | 0 | skip | none | Session and JWT token records are never migrated. Users sign in again after cutover. |
| sb_mods | 23 | archive-only | legacy_archive | Multi-mod administration is excluded. Archive names and folders for reference; icons aren't copied. |
| sb_overrides | 0 | archive-only | legacy_archive | SourceMod overrides are excluded. Archive raw rows. |
| sb_protests | 0 | import | protests | Resolve the target ban through the ID map. Keep contact email and protest IP for staff workflow only, hidden from public pages and API. Archive state and archived-by map to admin ids. |
| sb_servers | 20 | archive-only | legacy_archive | Server registration is excluded. Archive sid, ip, port, modid, and enabled only. The `rcon` column is stripped before archiving and never copied into the new database. |
| sb_servers_groups | 20 | archive-only | legacy_archive | Server groups are excluded. Archive join rows. |
| sb_settings | 35 | import | settings, legacy_settings_archive | Known keys in `docs/sourcebans-parity.md` import to typed settings. Unknown keys go to legacy_settings_archive by key name with values redacted when they match secret patterns. `smtp.pass` and `telemetry.instance_id` values are never copied as plaintext; secret values are re-entered through encrypted settings or environment variables. |
| sb_srvgroups | 0 | archive-only | legacy_archive | SourceMod admin groups are excluded. Archive raw rows. |
| sb_srvgroups_overrides | 0 | archive-only | legacy_archive | SourceMod group overrides are excluded. Archive raw rows. |
| sb_submissions | 0 | import | submissions | Map SteamID, name, submitter name and email, reason, IP, server label as display metadata only, archive state, and archived-by admin. Demo link resolves through the demos map. |
| sb_notes | Absent from dump | import | player_notes | Present in the Sourcebans++ schema and live databases. Import only when the table exists. Map SteamID, body, timestamp, and author aid through the admin map. |

Total known legacy tables: 19 in the dump plus 1 schema-only table (`sb_notes`) = 20.

## ID mapping

Every imported row keeps its legacy identifier on the new row so reruns are idempotent and historical links can be traced.

| Legacy key | New location | Rule |
| --- | --- | --- |
| sb_admins.aid | admins.legacy_id | Unique. Skip 0 and any duplicate aid. `gid = -1` or the owner bit grants the owner role on the admin row. |
| sb_groups.gid | admin_groups.legacy_id | Unique. Only web groups import. |
| sb_bans.bid | bans.legacy_id | Unique. New id is generated in ascending legacy bid order. |
| sb_comms.bid | comms.legacy_id | Unique in its own table. A comm and a ban can share the same legacy number; they never collide because ids are scoped per table. |
| sb_comments.cid | comments.legacy_id | Unique. Parent reference uses the `(type, legacy id)` pair to find the new foreign key. |
| sb_protests.pid | protests.legacy_id | Unique. Target ban resolves through bans.legacy_id. |
| sb_submissions.subid | submissions.legacy_id | Unique. Linked demo resolves through the demos key map. |
| sb_demos composite `(demtype, demid)` | demos.legacy_key | Stored as a unique composite string such as `B:123`. |
| sb_log.lid | audit_log.legacy_id | Unique. Imported rows are marked as legacy in the audit metadata. |
| sb_notes.nid | player_notes.legacy_id | Unique when the table exists in the source. |
| sb_settings.setting | settings.key | Settings key by name. Original row ids go to legacy_settings_archive. |
| Archive rows | legacy_archive `(source_table, legacy_pk)` | Unique composite. Redacted JSON row image plus import timestamp. |

Cross references resolve only through these maps: `aid` and `RemovedBy` against admins, `archivedby` against admins, and comments, protests, submissions, and demos against their parent records. An unresolved reference becomes a null foreign key plus an anomaly entry, never a guessed match.

## Anomaly rules

The importer never silently coerces a malformed row. Each anomaly lands in the reconciliation report with table name, legacy key, rule code, and a redacted description. No row values are written to logs.

| Condition | Rule | Reconciliation entry |
| --- | --- | --- |
| Aid 0 or username CONSOLE | Skip the row. | skipped_console |
| Duplicate aid, or admin authid matching another admin after trim | Import the first row in aid order and quarantine later rows. | duplicate_admin_identity |
| Trailing or leading whitespace in authid | Trim, then parse Steam2, Steam3, or Steam64. | normalized_whitespace |
| Unparseable or blank SteamID on a ban or comm | Keep the row with null canonical Steam64 and flag it for manual review. Invalid rows stay inactive until reviewed. | invalid_identity |
| Invalid IP address on an IP ban | Import with null normalized IP and flag the row. Never pass raw text into lookup queries. | invalid_ip |
| `type` outside 0 and 1 on bans | Map to Steam only when authid is valid, otherwise flag. | unknown_ban_type |
| Comms `type` outside 1, 2, and 3 | Store as unknown type and flag. | unknown_comms_type |
| More than one active ban for the same identity | Import all rows, sort deterministically, and report the conflicts. Active resolution uses permanent first, then newest created, then highest id. | duplicate_active_ban |
| `length = 0` and `ends = created` | Treat as permanent. Set `is_permanent = 1`, `ends_at = NULL`, `length_seconds = NULL`. | permanent_sentinel |
| `length > 0` with missing or non-future `ends`, or `ends` inconsistent with `length` | Derive `ends_at` from `created + length` when `ends` is missing, and keep the stored `ends` when both are valid. Record the mismatch. | length_ends_mismatch |
| Timestamp before 2000 or far in the future | Import the row and flag the date for review. | suspicious_timestamp |
| Removal type U or D | Set `removed_at` from `RemovedOn`, `removal_kind` to unbanned or deleted, and `removed_by` from the admin map. | none when consistent |
| Removal type E or NULL | Leave `removed_at` NULL. Expiry comes from `ends_at`; an expired row is inactive because `ends_at <= now`. | none |
| `RemovedBy` or `RemovedOn` present with unknown or missing `RemoveType` | Flag and treat as unbanned with the recorded timestamp. | removal_metadata_mismatch |
| Removal type outside U, D, E | Import as not removed and flag. | unknown_remove_type |
| HTML entities in name or reason | Decode entities once during import. | normalized_entities |
| Unresolved parent or actor foreign key | Set the reference to null and flag the row. | orphan_reference |
| Permission mask with unknown bits | Preserve only mapped capabilities. Record unknown bits, including mod and server bits. | unknown_permission_bits |
| `gid = -1` or owner bit set | Grant owner capability and record the source. | owner_derived |
| `config.defaultpage = 2` (servers) | Map to home because the server list is excluded. | defaultpage_remapped |
| `sb_notes` absent from source | Import zero rows without error. Absence is normal for this dump. | none |
| Legacy demo row with missing file | Keep metadata and mark the download unavailable. | missing_demo_file |
| Secret setting value encountered | Do not copy plaintext. Require re-entry through encrypted settings or environment. | secret_redacted |
| `sb_servers.rcon` present | Strip before archiving, never copy. | rcon_stripped |

## Reason and duration mapping

`bans.customreasons` holds 8 PHP-serialized labels in the dump. They seed `ban_reasons` as active labels in the same order, and each timed label seeds a `duration_presets` row. Durations use 30-day months and 360-day years, matching the plan defaults.

| Legacy reason label | ban_reasons label | Preset name | Duration | length_seconds |
| --- | --- | --- | --- | --- |
| 3-Month OZF Ban | 3-Month OZF Ban | 3m | 90 days | 7776000 |
| 6-Month OZF Ban | 6-Month OZF Ban | 6m | 180 days | 15552000 |
| 1-Year OZF Ban | 1-Year OZF Ban | 1y | 360 days | 31104000 |
| 2-Year OZF Ban | 2-Year OZF Ban | 2y | 720 days | 62208000 |
| 3-Year OZF Ban | 3-Year OZF Ban | 3y | 1080 days | 93312000 |
| 4-Year OZF Ban | 4-Year OZF Ban | 4y | 1440 days | 124416000 |
| 5-Year OZF Ban | 5-Year OZF Ban | 5y | 1800 days | 155520000 |
| Permanent OZF Ban | Permanent OZF Ban | permanent | Permanent mode | null |

Permanent isn't a `duration_presets` seconds row. It sets the permanent mode on the ban form (`is_permanent = 1`, `ends_at = NULL`). Existing bans keep their stored reason text and length. The reason id is linked by matching label when the reason text matches exactly.

## Import order and rerun semantics

1. Acquire the importer advisory lock and create a `migration_runs` row in `running` state.
2. Import admins and groups, then group membership, so actor references exist.
3. Import bans and comms, then comments, protests, submissions, notes, and demos in parent-first order.
4. Import known settings and archive unknown keys and secret values.
5. Archive excluded tables into `legacy_archive` and record skipped tables.
6. Build the reconciliation report, store it on the `migration_runs` row, and mark the run `complete` only when totals match or every difference has an anomaly entry.

Any SQL failure rolls back the whole run in one transaction and records a `failed` run row. Rerunning after a successful run is a no-op unless an operator sets a force flag. Rerunning after failure resumes from an empty target state, not a partial one. The importer is deterministic: ascending legacy primary keys, stable ordering for composites, and identical outputs for identical inputs.

## Write-aware rollback

Before the new app accepts production writes, rollback is a hostname switch back to the untouched legacy app and database. The new database and its imported data stay in place for inspection and a later retry. This window is write-lossless for users because no new writes exist.

After the new app accepts production writes, a hostname switch alone would lose those writes. Rollback in that window has two allowed paths:

- Export new and changed records from the new database, apply them to the legacy schema with a reviewed script, then switch the hostname back. This is a manual, rehearsed operation, not an automatic sync.
- Keep the new app live and fix forward. The legacy app remains available for read-only comparison.

The runbook must state which window applies before any hostname change. Backups of the new database are restored with the tested restore procedure, and the legacy database is never modified or deleted by this plan.
