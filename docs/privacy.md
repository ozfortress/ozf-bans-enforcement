# Privacy and exposure matrix

This document names every sensitive field in the suite, where it can be stored, and where it can leave the system. It covers public pages, the public API, the admin UI, Discord webhooks, admin exports, logs and audit entries, backups, and email. Retention notes sit next to each field.

The matrix is checked by `node scripts/check-docs.mjs` against `docs/coverage-index.json`. Every sensitive field and every destination in the index must appear with a non-empty cell.

## Principles

- The public ban list exposes active bans only: player name (with IP literals redacted), canonical SteamID for Steam-target bans, reason (with IP literals redacted), dates, expiry, and state. It never exposes moderator identity, IP-target values, stored IP metadata, or removal details.
- IP addresses, emails, password hashes, private notes, reset tokens, server passwords, webhook URLs, SMTP passwords, and API keys never appear on public pages, the public API, Discord payloads, exports, or logs.
- The public check API returns only the frozen contract in `docs/public-api.md`. Extra fields aren't added for convenience.
- Legacy `dump.sql` and legacy database access stay outside the repository and outside test fixtures.
- Discord webhook URLs are encrypted at rest with AES-256-GCM and are write-only in the admin UI. Delivery logs show status and timestamps, never the URL.
- Backups carry the full database, so they inherit the highest access controls and encryption of the database storage layer.

## Exposure matrix

Cells state whether a field can appear in that destination. "Never" means no code path writes it there.

| Field | Public pages | Public API | Admin UI | Discord webhooks | Admin export | Logs and audit | Backups | Email | Retention |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SteamID / authid | Yes, on the active public ban list for Steam-target bans | Yes, canonical query and ban or comms records | Yes | Yes, player identity in embed | Yes, decimal string | Yes, admin action messages | Yes | Staff notification context only | With ban or comms history until deleted; admin identity until account removal |
| Player name | Yes, on the active public ban list with IP literals redacted | Yes, when a ban or comms record matches | Yes | Yes | Yes | Yes, audit action messages | Yes | Staff notification context only | With the ban or comms record until deleted or renamed |
| Ban IP | Never | Never | Yes, for admins with ban permission | Never | Never, omitted | Never | Yes, full database | Never | With the ban row until deleted; hidden from public surfaces by default |
| Admin IP | Never | Never | Yes, for admins with ban edit permission | Never | Never, omitted | Never | Yes, full database | Never | With the ban or comms row until deleted |
| Submitter IP | Never | Never | Yes, for submission managers | Never | Never, omitted | Never | Yes, full database | Never | With the submission until deleted or archived then deleted |
| Protest IP | Never | Never | Yes, for protest managers | Never | Never, omitted | Never | Yes, full database | Never | With the protest until deleted or archived then deleted |
| Country | Never | No, outside the check contract | Yes | No | Yes | No | Yes | No | With the ban row until deleted |
| Reason and removal reason | Active ban reason only, with IP literals redacted | Yes, active reason only | Yes | Yes, reason and expiry | Yes | Yes, admin action messages | Yes | Staff notification context | With the ban or comms row until deleted; removal reason kept in history |
| Admin username and aid | Never | No, check contract omits admin identity | Yes | Acting admin display name only | Yes, display fields only | Yes, actor on every audit row | Yes | Staff notification context only | While the admin account exists; audit references remain after removal |
| Admin email | Never | Never | Yes, own account and admin editors | Never | Never, omitted | Never | Yes, full database | Yes, only as recipient or From address | Until email changed or account removed |
| Password hash | Never | Never | Never | Never | Never | Never | Yes, full database | Never | While account exists; rehashed on password change; never recoverable or exported |
| Reset and validation tokens | Never | Never, generic response only | Never | Never | Never | Never | Temporary row while valid | Yes, one-time link to account address | Single use and short expiry; deleted on use or expiry |
| Session cookie | Browser cookie only over HTTPS | Auth cookie only for admin actions | Session-backed | Never | Never | Never | Session rows only, hashed token | Never | Expires at auth.maxlife, auth.maxlife.remember, or auth.maxlife.steam; revoked on logout and password change |
| Server admin password | Never | Never | Never | Never | Never | Never | Not present in new database; legacy backups follow legacy controls | Never | Not migrated; dropped during import |
| Server RCON password | Never | Never | Never | Never | Never | Never | Not present in new database; legacy backups follow legacy controls | Never | Not migrated; stripped before archiving |
| Player notes | Never | Never | Yes, admins only | Never | Never, private notes omitted | Audit event for add or delete, body never logged | Yes, full database | Never | Until an admin deletes the note; delete event stays in audit |
| Comments | Never | Never | Yes | Never | Yes, comment text and author display | Audit event without body | Yes | Never | With parent record until deleted; edits keep editor and time |
| Submission email | Never | Never | Yes, submission managers | Never | Never, omitted | Never | Yes, full database | Staff notification and reply recipient | Until submission deletion or a verified removal request |
| Protest email | Never | Never | Yes, protest managers | Never | Never, omitted | Never | Yes, full database | Staff notification and reply recipient | Until protest deletion or a verified removal request |
| Demo filenames (legacy metadata only) | Never | Never | Admin-only legacy metadata | Never | Yes, metadata only, no files | Never | Yes, full database metadata only | Never | Imported metadata kept with the parent record until deleted; no files are stored |
| Audit log message | Never | Never | Owner-only audit page | Never | Yes, with protected fields redacted | Yes, append-only | Yes | Never | Kept as moderation history; no admin delete path |
| SMTP host and user | Never | Never | Settings page, admin only, masked | Never | Never, omitted | Never | Yes, encrypted setting or environment | Never | Until settings change |
| SMTP password | Never | Never | Write-only, never rendered | Never | Never, omitted | Never | Encrypted setting or environment secret | Never | Until settings change; rotate after suspected exposure |
| Mail from address | Never | Never | Settings page, admin only | Never | Never, omitted | Never | Yes | Yes, From header visible to recipients | Until settings change |
| Mail outbox recipient and body | Never | Never | Never | Never, only used as SMTP envelope/body | Never, omitted | Never | Yes, while pending or retrying in full database; terminal rows are redacted | Yes, pending and retry mail delivery only | Pending/retry rows keep recipient and body until delivered or dead-lettered; terminal rows clear recipient, subject, and body immediately and are purged after 30 days by default |
| Discord webhook URL | Never | Never | Write-only, masked, settings permission | Delivery target only, never inside payload | Never, omitted | Never | Yes, encrypted at rest | Never | Until webhook deleted; ciphertext in database backup |
| Webhook encryption key | Never | Never | Never | Never | Never | Never | Environment secret, not part of database dumps | Never | Deployment lifetime; rotate with re-encryption runbook |
| Steam API key | Never | Never | Write-only, masked, settings permission | Never, only used in outbound Steam requests | Never, omitted | Never | Environment secret or encrypted setting | Never | Deployment lifetime; rotate in Steam and settings |
| Legacy database URL | Never | Never | Never | Never | Never | Never | Deployment environment secret | Never | Deployment lifetime; removed after import cutover |
| Telemetry identifiers | Never | Never | Never | Never | Never, omitted | Never | Not imported into new database; legacy archive redacted | Never | Archived redacted only or discarded |
| Login attempts and lockout state | Never | Generic failure only | Own account lockout notice | Never | Never, omitted | Failed login event without password | Yes, full database | Lockout notice only | Reset on successful login or password reset |

## Destination rules

### Public pages

The public site exposes `/`, `/bans`, `/api`, and the staff login and recovery pages. `/bans` lists active bans only; expired, removed, and deleted rows are excluded. Columns are ban id, redacted player name, canonical SteamID for Steam-target bans, `IP withheld` for IP-target bans, redacted reason, created time, and expiry. Moderator identities and stored IP columns are never selected into page data. IP literals and IPv6 forms embedded in player names or reasons are replaced with `[IP withheld]`, and an IP-address search returns no matches instead of acting as an IP oracle. Notes, emails, hashes, tokens, comments, removal metadata, and webhook data never render.

### Public API

`GET /api/v1/bans/check` returns only `schemaVersion`, `checkedAt`, canonical `query`, `banned`, `ban`, `commsBanned`, and `comms`. It never returns stored IP metadata, admin identity, admin email, notes, comments, or private settings. The anonymous `/api` page documents this contract, rate limits, cache headers, and `/openapi.json`; it renders no private settings. Rate limiting uses the trusted client IP in memory and Redis keys, never in responses or logs.

### Admin UI

Authenticated admins see fields their capability allows. Settings pages show SMTP and webhook secrets as write-only inputs and never echo stored values. Audit pages are owner-only. Password hashes are never rendered. Server password fields are absent.

### Discord webhooks

Payloads include event name, player identity, reason, duration or expiry, acting admin display name, and a deep link. They exclude IP addresses, emails, password hashes, tokens, notes, webhook URLs, SMTP secrets, and full audit messages. Delivery logs store attempts, status codes, timestamps, and a bounded error summary with URLs and secrets stripped.

### Admin export

Owner-only bundle. Included entities and fields follow the export scope in `docs/sourcebans-parity.md`. Protected fields are omitted by explicit allowlist projection rather than dynamic column exclusion: password hashes, reset and validation tokens, login attempts and lockout state, server admin passwords, RCON passwords, IP addresses, emails, private notes, webhook URLs, encryption keys, SMTP passwords, Steam API keys, and legacy database URLs. Export attempts and terminal outcomes are audited without writing bundle contents to logs.

### Logs and audit

Application logs and audit entries never contain passwords, tokens, session cookies, webhook URLs, SMTP passwords, encryption keys, legacy database URLs, or full IP addresses. Audit rows record actor, action, target type, target id, and a short message. Player names and SteamIDs may appear because they're public enforcement identifiers. Error logging redacts connection strings and mail recipients.

### Backups

Coolify database backups hold the full data set, including sensitive columns and encrypted secrets. They inherit encrypted storage and restricted operator access. Restores follow the same access model as production. Database dumps are never committed to git or placed in the public repository. Legacy backups stay under the untouched legacy environment.

### Email

Outgoing mail covers lost-password links, staff notifications for submissions and protests, admin replies, test mail, and lockout notices. User-facing mail contains only the one-time link or reply content. Staff notifications carry target context and no IP, hash, token, or secret. Mail failures log the event type and status code without recipient addresses or message bodies. Submission and protest notifications are persisted in the `mail_outbox` job table with a claim/lease worker so pending work survives restarts; transaction callers insert the row on their transaction handle so it is invisible to the polling worker until commit. Once a row is delivered or dead-lettered its recipient, subject, and body are redacted in place, and an admin-triggered cleanup removes terminal rows older than the retention window (default 30 days). Never log outbox recipient or body fields.

### Uploads

Evidence and demo uploads, storage, and downloads are not supported. No upload volume is mounted and no upload or download route exists. Legacy demo filenames are imported as metadata only without file contents.

## Retention and removal requests

Moderation records stay until an admin deletes them, because ban and comms history is the enforcement record. Deleting a ban or comms soft-deletes it with an audit trail, and private notes can be removed independently. Legacy demo metadata follows its parent record until deleted. Admin accounts keep email and password hash until email change, password change, or account removal. Audit entries remain append-only and are never deleted by admins. Submitted contact emails and submission IPs stay only with their submission or protest until deleted or a verified removal request is handled by an owner.

Secret rotation covers SMTP password, Discord webhook URLs, Steam API key, legacy database URL, and the webhook encryption key. Rotating the encryption key re-encrypts webhook rows in one transaction. Removing the legacy database URL after cutover closes the import path.

## Checked guarantees

The doc check verifies that every sensitive field row and every destination column is present and non-empty, and that the docs contain no email addresses, IPv4 literals, bcrypt hashes, Steam64 literals, Discord webhook URLs, or em and en dashes. CI secret scanning and export redaction tests add runtime proof on top of this document.
