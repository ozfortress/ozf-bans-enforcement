# Rollback

## Before and after the plugin cutoff (2027-01-01)

The legacy database is kept intact and is not modified by the new suite. Keep a verified MariaDB dump of the legacy database until the owner closes the rollback window. After **2027-01-01**, v2.0.3 plugin clients have no supported enforcement path against the frozen legacy database.

## Application rollback

1. **Stop the new container** if it is serving incorrect data: scale/stop the Coolify application or set it to maintenance; the public API becomes unavailable and the plugin fails open (no kicks/mutes on uncertainty).
2. **Restore the previous app definition** using the saved pre-override values from `C:\Users\natha\.secrets\ozf-bans-coolify.json` (`legacyAppBefore`): repository `ozfortress/bans_page`, branch `main`, build pack `dockerfile`, base `/`, exposed port `8080`, health check values. The old app was already `exited:unhealthy`; do not promise it will run without its own fix.
3. **Prefer database rollback over guessing:** restore the last known-good dump into a fresh MariaDB database, point `DATABASE_URL` at it, and redeploy the suite with `RUN_LEGACY_IMPORT` disabled. The old `sourcebans` database remains available as the frozen legacy copy.
4. For the current database, take a fresh backup before any change. To restore in place, use Coolify's MariaDB import into a scratch database first, verify row counts/health with the app pointed at it, then switch the app environment and redeploy.

## Import rollback

The runtime import uses a single database transaction and records `migration_runs`. A failed import rolls back and leaves the prior schema/seed state; re-deploying with the dump still present retries only when no successful `legacy-dump`/`legacy-import` run exists. If an import completed incorrectly, restore the database from the pre-import backup; do not manually delete individual rows.

## Cutover rollback

- **Before the plugin cutoff and before `bans.rsl.tf` moves:** stop the new container, point clients back to the legacy enforcement path (v2.0.3 + legacy database) only if legacy authority is intentionally restored; the legacy database has not been changed by this deployment.
- **After cutover / after 2027-01-01:** v2.0.3 is no longer supported; rollback means restoring the new service from MariaDB/uploads backups and re-running the new build. Keep `APP_ENCRYPTION_KEY` and `SESSION_SECRET` backed up so restored configuration remains usable.
- **Discord:** deliveries are durable in `discord_deliveries`; replay dead-letter rows after a rollback instead of recreating webhooks. Webhook URLs require the original `APP_ENCRYPTION_KEY`.

## Verification after rollback

- `/healthz` and `/readyz` are healthy for the restored app.
- A known active ban check and a known non-banned check return the expected API contract.
- Staff login works and audit history is present.
- Legacy `sourcebans` MariaDB is still present and healthy before any cleanup decision.
