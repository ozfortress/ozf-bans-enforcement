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
