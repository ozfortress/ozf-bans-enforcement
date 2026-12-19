# Web test infrastructure (T2)

Everything in this directory is synthetic test infrastructure for the ozfortress bans suite.
No real dump data, PII, production hashes, or secrets belong here.

## Services

`web/docker-compose.test.yml` starts four loopback-only services:

| Service | Image | Host port(s) | Health endpoint |
| --- | --- | --- | --- |
| MariaDB 11 | `mariadb:11` | `127.0.0.1:13306` | `mariadb-admin ping` |
| Redis 7 | `redis:7-alpine` | `127.0.0.1:16379` | `redis-cli ping` |
| Mailpit | `axllent/mailpit:latest` | `127.0.0.1:18025` (SMTP), `127.0.0.1:18026` (HTTP) | `/api/v1/info` |
| Fake Discord/webhook server | `node:24-alpine` running `tests/servers/fake-discord-server.ts` | `127.0.0.1:18080` | `GET /__health` |

Credentials are test-only: root password `test-root-password`, app user `ozf_test` / `ozf_test_password`.
Databases created on first start: `sourcebans_legacy` (fixture) and `ozf_bans_test` (clean schema tests).

```sh
# From repository root
docker compose -f web/docker-compose.test.yml up -d --wait
pnpm --dir web test:fixture:load
pnpm --dir web test:unit
docker compose -f web/docker-compose.test.yml down -v --remove-orphans
```

### Loading the legacy fixture with the `mariadb` client

```sh
docker compose -f web/docker-compose.test.yml exec -T mariadb \
  mariadb -uroot -ptest-root-password < web/tests/fixtures/legacy-sample.sql
```

`web/tests/fixtures/legacy-sample.sql` creates/uses `sourcebans_legacy`, drops and recreates the
legacy `sb_*` tables, and inserts synthetic rows covering the T2 quirks: trailing SteamID spaces,
a generated test-only `$2y$` bcrypt hash (plaintext `synthetic-test-password-only`), owner and
negative flags, `gid=-1`, permanent/expired/future/unbanned/deleted bans and comms, duplicate active
records, HTML entities, invalid IDs/IPs, null/blank fields, and nonempty comments/notes/settings.

## Fake webhook server

`tests/servers/fake-discord-server.ts` is both a standalone HTTP server (used by Compose) and an
importable helper (`createFakeWebhookServer`) for in-process Vitest tests.

- Webhook sink: any `POST` path, including `/api/webhooks/*` (Discord) and `/slack/*`.
- Control: `GET /__health`, `GET /__control/state`, `GET /__control/requests`,
  `POST /__control/mode` with JSON `{ "mode": "..." }` (or `?mode=...`), `POST /__control/reset`.
- Fault modes: `ok` (204), `error400`, `error500`, `rate_limit` (429 + `Retry-After`),
  `malformed` (200 with truncated JSON), `timeout` (holds the socket open until the client
  aborts or the server resets/closes; tests must never wait in real time).

## Helpers (reuse in later tasks)

- `helpers/clock.ts`: `Clock`, `FakeClock`, `systemClock`.
- `helpers/http.ts`: `HttpClient`, `FakeHttpClient` (queued responses and immediate fault injection),
  `HttpFaultError`, `createFetchHttpClient`.
- `helpers/redis.ts`: `RedisLike`, `MemoryRedisClient` (Clock-driven TTLs), `UnavailableRedisClient`.
- `helpers/factories.ts`: synthetic admin/ban/comms factories with reserved identities.
- `helpers/fixture.ts`: fixture path, DB names, service ports/URLs, `readLegacyFixture()`.

## PII scan

```sh
node web/tests/scripts/scan-fixture-pii.mjs --dump E:/path/to/dump.sql
```

Always enforces `.test` emails, TEST-NET/loopback IPs, the single synthetic bcrypt hash, and the
`900000000+` SteamID range. With `--dump`, it extracts real emails/IPs/SteamIDs/hashes/insert strings
from the dump and fails if any appear in the fixture (real values are never printed).
