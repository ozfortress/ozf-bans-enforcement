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

Node 24 LTS is pinned in the repository `.nvmrc`; pnpm is pinned via `packageManager` in `package.json`.
