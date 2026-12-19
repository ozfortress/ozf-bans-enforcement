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
