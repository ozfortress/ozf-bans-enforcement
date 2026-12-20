# Cutover and plugin rollout

## Current state

- The new suite (staff panel, public `/bans` active list, and `/api` documentation/endpoint) occupies the existing Coolify app at `https://bans.sterling.rsl.tf` in the `Sourcebans` project on `sterling`.
- `bans.rsl.tf` still points at the legacy box. **Do not move `bans.rsl.tf` until the owner approves the cutover.**
- The legacy database `sourcebans` remains running and healthy as a frozen backup; its legacy application record was overridden in place, so do not treat it as a live rollback target without the saved pre-override config.
- The legacy v2.0.3 plugin still polls MySQL. New v3 plugin builds target the public API and do not use MySQL.

## Plugin cutoff: 2027-01-01 (1 January 2027)

1. Build and publish the v3.0.0 release archive from the tagged workflow (`v*` tag). The archive contains `plugins/ozf_bans.smx`, translations, source, README, notices, and license; it contains no database credentials or `databases.cfg`.
2. Distribute the release archive and [plugin-migration.md](plugin-migration.md) to every enforcement server owner before 2027-01-01.
3. Each operator installs SourceMod 1.12 + `rip.ext`, copies `ozf_bans.smx` and translations, sets `ozf_bans_api_url` (default `https://bans.sterling.rsl.tf`), and verifies the five convars with `sm_cvars`.
4. The plugin checks `GET <url>/api/v1/bans/check?steamid=<Steam2>` asynchronously, deduplicates per client/auth, fails open on timeout/429/5xx/malformed JSON, and never needs server registration or a database password.
5. After 2027-01-01, v2.0.3 is out of support and stays stale against the frozen legacy database.

## Moving `bans.rsl.tf` later

1. Confirm the new app is healthy at `bans.sterling.rsl.tf`, the fixed dump import reconciled, and staff have logged in and verified active/expired bans, comms, reasons/presets, and Discord outbox.
2. Add `bans.rsl.tf` to the Coolify app domains (and DNS/traefik as appropriate), wait for TLS issuance, and verify `/healthz`, `/readyz`, and a public API check.
3. Update `ORIGIN` and `PUBLIC_BASE_URL` to `https://bans.rsl.tf` if that becomes the canonical domain, then redeploy; keep `bans.sterling.rsl.tf` as an alias or redirect until plugin operators finish migrating.
4. Keep the old box and legacy database intact until the owner signs off; retire them only through an explicit decision.

## Rollback at cutover

Follow [rollback.md](rollback.md). A failed cutover before any new-data writes can return the FQDN to the legacy box; after writes, restore the new service from its MariaDB backups rather than pointing v3 clients at the legacy database.
