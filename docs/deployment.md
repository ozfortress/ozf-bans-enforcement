# Deployment

The Ozfortress Bans suite is a SvelteKit monolith with a staff moderation panel, an anonymous active-ban list at `/bans`, API documentation at `/api`, and a public ban-check API for the enforcement plugin. It runs as one Node 24 container on Coolify server `sterling` in project **Sourcebans**, environment **production**.

## Runtime

- Application: `ozf-bans` (existing Coolify application UUID `dery2flpb3cl64mr8aon1xhl`, overridden in place).
- Repository/branch: `ozfortress/ozf-bans-enforcement`, `rewrite/ozf-bans-suite`.
- Build: Dockerfile at `web/Dockerfile`, base directory `/web`, exposed port `3000`.
- Database: fresh MariaDB 11 resource `ozf-bans-db` (`j2wrgpmnoybrvp95bbusaoue`).
- Cache: fresh Redis 7 resource `ozf-bans-redis` (`kiwxtgcazqlgmbof0cwnpfig`).
- Public URL: `https://bans.sterling.rsl.tf`.
- Health endpoints: `/healthz` (database plus worker state in production) and `/readyz` (database plus optional Redis status).

On boot the container runs Drizzle migrations, idempotent default settings/reason/preset seeds, the one-shot legacy dump/import when configured, the optional bootstrap-admin update, and the in-process Discord outbox worker. SIGTERM stops the worker and closes clients.

## Environment variables

Required:

| Key | Purpose |
| --- | --- |
| `DATABASE_URL` | Internal MariaDB URL from `ozf-bans-db`; secret. |
| `REDIS_URL` | Internal Redis URL from `ozf-bans-redis`; secret. |
| `ORIGIN` | `https://bans.sterling.rsl.tf` (must be HTTPS in production). |
| `PUBLIC_BASE_URL` | `https://bans.sterling.rsl.tf` for Discord deep links. |
| `SESSION_SECRET` | At least 32 characters; secret. |
| `APP_ENCRYPTION_KEY` | 32-byte key (base64/base64url or 64 hex) for Discord webhook encryption; secret. |
| `ADDRESS_HEADER` | `X-Forwarded-For` behind Coolify Traefik. |
| `XFF_DEPTH` / `TRUST_PROXY_HOPS` | `1` for the single trusted Coolify proxy. |
| `API_RATE_LIMIT_PER_MINUTE` | `600` default per client IP. |
| `API_CACHE_TTL_SECONDS` | `30` default Redis cache TTL. |

Optional secrets left as empty Coolify variables for the owner to fill if needed:

- `SMTP_PASSWORD` — SMTP is not required for the staff-only panel. Password resets are generated in Admin → Admins.
- `STEAM_API_KEY` — only for optional Steam group/friend helpers.

Secrets are imported from the dump without their values: the importer redacts and archives legacy secret settings, and the settings service reads environment overrides (`SMTP_PASSWORD`, `STEAM_API_KEY`). No secret values belong in the repository, audit log, or UI.

## One-time fixed-snapshot import

The database is a fixed snapshot taken from `dump.sql`; legacy writes are not expected before cutover. The production startup supports this without putting the dump in Git:

1. Temporarily mount `dump.sql` as Coolify file storage at `/app/import/dump.sql`.
2. Set `RUN_LEGACY_IMPORT=1` and `LEGACY_DUMP_PATH=/app/import/dump.sql`.
3. Optionally set `BOOTSTRAP_ADMIN_USERNAME=ozfortress` and `BOOTSTRAP_ADMIN_PASSWORD` to update the imported owner password once. Keep this password in the owner password manager, not in Git.
4. Deploy once. Startup migrations run, the dump loads into the clean DB, the importer maps legacy rows, then bootstrap updates the owner.
5. Confirm `/healthz`, `/readyz`, and import counts in `migration_runs`.
6. Remove `RUN_LEGACY_IMPORT`, `LEGACY_DUMP_PATH`, and `BOOTSTRAP_ADMIN_*`; delete the temporary dump file storage; redeploy/restart so the container no longer mounts the dump.

The public site exposes `/`, `/bans`, `/api`, `/openapi.json`, and the staff login/recovery pages. `/bans` lists active bans only and withholds moderator identities and every IP detail (IP-target rows show `IP withheld`, IP literals in displayed text are redacted, and IP searches return no matches). Public submissions, appeals/protests, public comments, and evidence uploads/downloads are intentionally not exposed. There is no upload volume or `UPLOAD_DIR` setting; `/admin` and `/account` require staff login and the JSON API lives under `/api/v1`.

## Verification checklist

- `https://bans.sterling.rsl.tf/healthz` returns `200` with `ok: true`, `db: "ok"`, worker `running: true`.
- `/readyz` returns `200`, `db: "ok"`, `redis: "ok"`.
- `GET /api/v1/bans/check?steamid=...` returns the documented JSON contract with `X-Cache` and rate-limit headers; invalid queries return 400; Redis outage falls back to MariaDB.
- Staff login works for the bootstrap/imported owner and redirects to the staff account page.
- `/admin/reasons`, `/admin/settings`, `/admin/discord`, `/admin/bans`, `/admin/comms` load for an owner; anonymous requests redirect to login; unauthorized staff get 403.
- Anonymous `/bans` returns 200 with active rows only, `IP withheld` for IP-target bans, no moderator identity or IP in the HTML/hydration data; `/api` renders the anonymous API documentation; `/openapi.json` returns the OpenAPI 3.1 document.
- Creating a ban from a preset and from an explicit end date works; staff changes are visible in the audit log.
- The production container runs as UID 1000 and has no dump, `.env`, or build secrets baked into the image.

## Source references

- [Deployment runbook](deployment.md)
- [Operations](operations.md)
- [Rollback](rollback.md)
- [Cutover and plugin rollout](cutover.md)
