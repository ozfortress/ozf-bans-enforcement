# ozf-bans web

SvelteKit + TypeScript web application for the ozfortress bans suite.

- Adapter: `@sveltejs/adapter-node`
- Styling: Tailwind CSS v4 (`@tailwindcss/vite`)
- Database: Drizzle ORM with `mysql2` (MariaDB 11)
- Validation: Zod
- Tests: Vitest (unit) and Playwright (E2E)

## Commands

Run from `web/` (or with `pnpm --dir web <script>`):

```sh
pnpm install
pnpm dev
pnpm check
pnpm test:unit
pnpm test:e2e
pnpm build
```

## Database

Generate a migration after editing `src/lib/server/db/schema.ts`, then apply migrations and idempotent seeds (settings, ban reasons, duration presets):

```sh
pnpm db:generate
DATABASE_URL=mysql://user:pass@host:3306/ozf_bans pnpm db:migrate
```

`db:migrate` takes a MariaDB advisory lock, applies only pending Drizzle SQL from `drizzle/`, and re-running it is a no-op. Against the test stack (`docker compose -f docker-compose.test.yml up -d --wait`):

```sh
DATABASE_URL=mysql://ozf_test:ozf_test_password@127.0.0.1:13306/ozf_bans_test pnpm db:migrate
TEST_SERVICES=1 pnpm test:integration -- db
```

Node 24 LTS is pinned in the repository `.nvmrc`; pnpm is pinned via `packageManager` in `package.json`.

## Legacy import

The idempotent Sourcebans++ importer lives in `src/lib/server/importer/` and is
exposed as the callable `runLegacyImport()` for startup wiring, with a CLI
entrypoint at `scripts/import-legacy.ts`:

```sh
# Dry-run: maps/validates everything in a rolled-back transaction
LEGACY_DATABASE_URL=mysql://readonly:pass@host:3306/sourcebans \
DATABASE_URL=mysql://user:pass@host:3306/ozf_bans \
pnpm --dir web import:legacy --dry-run

# Real import (no-op once a completed migration_runs marker exists)
LEGACY_DATABASE_URL=mysql://readonly:pass@host:3306/sourcebans \
DATABASE_URL=mysql://user:pass@host:3306/ozf_bans \
pnpm --dir web verify:legacy-import
```

Against the test stack, `--source sourcebans_legacy` selects the legacy
database and `--target <url>` overrides `DATABASE_URL`. The command prints one
JSON reconciliation report with source counts, imported counts, archive
counts, legacy-to-new ID maps, and anomaly entries. It never prints row values,
emails, hashes, IPs, tokens, or database URLs, and it never queues Discord
webhooks.

## Mail

`src/lib/server/mail/` implements SMTP mail through `nodemailer`. Settings
come from the `smtp.*` / `config.mail.*` settings with the
`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, and
`SMTP_FROM_NAME` environment overrides. A non-empty host enables mail; when it
is blank, the lost-password page shows a clear disabled state, test email
returns `mail.smtp_not_configured`, and staff notifications are skipped with an
audit row.

- Lost-password requests always return the same generic message. When SMTP is
  configured, a single-use expiring link is sent through the T6 `AuthMailer`
  hook and the lost-password page still accepts a valid reset token.
- `MailService.sendTestEmail()` sends the admin test message (requires
  `settings.manage`; `sendTestEmail` actions are audited without recipient
  addresses or credentials).
- `notifySubmissionCreated()` notifies active admins who are owners, hold
  `submission.manage`, or hold `notify.submissions`. `notifyProtestCreated()`
  notifies admins holding both `protest.manage` and `notify.protests`, and
  respects `protest.emailonlyinvolved` strictly (an unknown, inactive, invalid,
  or unqualified involved admin receives nothing; no broadcast fallback).
  Call these after the creating transaction commits, or inside the transaction
  with `{ transaction: tx }` so the outbox row stays uncommitted until commit.
- Notifications are stored durably in `mail_outbox` (Drizzle migration 0002).
  The default scheduler is a polling worker: it claims due rows with a lease
  (`FOR UPDATE SKIP LOCKED`), delivers outside the claim transaction, retries
  with clock-driven exponential backoff, dead-letters after max attempts, and
  recovers pending or lease-expired rows after a restart. Terminal rows clear
  recipient/subject/body immediately; `cleanupOutbox(retentionDays)` purges
  redacted terminal rows after the retention window (default 30 days).
- Logs are structured and redacted: event, mail kind, attempt counts, and
  allowlisted SMTP error tokens only. Recipients, tokens, bodies, credentials,
  and raw SMTP responses are never logged.

