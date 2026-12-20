# Operations

## Health and logs

- `GET /healthz` checks MariaDB and, when `RUN_STARTUP_RUNTIME=1`, that the Discord worker is running. In production it returns `503` if the database or worker is unhealthy.
- `GET /readyz` checks MariaDB and reports optional Redis status (`ok`, `unavailable`, or `not_configured`). Redis outage does not take the app down; API calls fall back to MariaDB and the in-memory limiter.
- Startup logs emit structured JSON events (`runtime.migrations_ready`, `runtime.legacy_dump_imported`, `runtime.legacy_import_complete`, `runtime.bootstrap_admin_updated`, `runtime.legacy_admin_repair`, `runtime.started`). They never include database URLs, secrets, dump rows, or PII.
- The one-time `legacy-admin-repair` startup step reconciles admins missing from an earlier import where legacy blank emails were treated as duplicates. It assigns deterministic `legacy-admin-<aid>@imported.invalid` placeholders and records a migration-run marker so it never repeats or resurrects intentionally deleted admins.
- The one-time `legacy-admin-group-repair` startup step re-imports Sourcebans++ web groups (`sb_groups.type != 3`; `type=1` is a web group, `type=3` is a server group) and links existing legacy admins to their group memberships. It records its own marker and never repeats.
- Coolify application logs contain no secret values because environment variables are marked hidden/shown-once and runtime logs contain only event/status fields.

## Staff workflows

- **Bans and comms:** `/admin/bans` and `/admin/comms` list/filter/create records. Detail pages support edit, permanent/preset/custom/explicit end-date duration, unban/remove, soft-delete, reapply, staff comments, private player notes, and player history.
- **Reasons and duration presets:** `/admin/reasons` creates, edits, activates/deactivates, and deletes configurable labels and duration presets. The ban form reads active reasons/presets from the database; no options are hardcoded in the client.
- **Settings:** `/admin/settings` edits site title, timezone, display, login/comms flags, and API cache/rate-limit settings. Imported aliases (`template.title`, `config.timezone`) remain synchronized.
- **Discord:** `/admin/discord` manages encrypted webhook URLs, subscribed events, test sends, delivery history, and replay of failed/dead-letter rows. URLs are encrypted with `APP_ENCRYPTION_KEY`; only masked hints appear in the UI. Webhook delivery errors never block a moderator transaction.
- **Admins:** `/admin/admins` supports creation, temporary password generation, one-time reset links, session revocation, active toggle, and delete. No SMTP is required; temporary passwords and reset links are shown once.
- **Evidence uploads:** Not supported. There is no `/admin/evidence` route, upload/download API, or upload volume.
- **Audit:** `/admin/audit` is owner-only and records mutations and denied attempts. Secrets and password hashes are never written to audit metadata.

## Public API

`GET /api/v1/bans/check?steamid=<Steam2|Steam3|Steam64>` or `?ip=<IPv4|IPv6>` is the only public JSON endpoint; the public site also serves the anonymous `/bans` active-ban list and human-readable `/api` documentation. Review `docs/public-api.md` and `web/static/openapi.json` for the frozen contract. Rate limiting is per trusted client IP (600/min default) with `X-Cache`, `X-RateLimit-*`, JSON 429, and `Retry-After`. Redis keys use the `ozf:api:v1:check:*` prefix and are invalidated on moderation mutations.

## Backups and routine checks

- Schedule MariaDB backups on `ozf-bans-db` in Coolify; copy them off-server to S3-compatible storage when available.
- Test restore into a scratch database before relying on a backup. Redis is cache only; losing it is safe.
- Keep `APP_ENCRYPTION_KEY` backed up securely outside Coolify: losing it makes existing Discord webhook URLs undecryptable and requires re-entering those URLs.
- Never rotate `SESSION_SECRET` without expecting all staff sessions to be revoked.

## Legacy resources

The previous `sourcebans` MariaDB remains running and untouched as the rollback snapshot until cutover is fully accepted. The legacy application record has been reused for the new app; do not delete the legacy database. Once cutover is complete, retain a MariaDB backup and decommission legacy resources only through an explicit owner decision.
