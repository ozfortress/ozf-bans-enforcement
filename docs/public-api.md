# Public ban-check API v1

The public check endpoint is the machine contract for enforcement and other
read-only consumers. Version 1 is frozen: the response keys below are the
complete payload and no extra fields are added for convenience. No API keys or
registration are required.

- Endpoint: `GET /api/v1/bans/check`
- OpenAPI 3.1 document: [`web/static/openapi.json`](../web/static/openapi.json),
  served at `/openapi.json`
- Media type: `application/json; charset=utf-8`
- Caching and rate limiting are operational layers outside this payload; they
  do not change the JSON schema described here.

## Request

Provide exactly one identity selector as a query parameter:

| Parameter | Required | Accepted forms | Canonical value |
| --- | --- | --- | --- |
| `steamid` | one of `steamid` or `ip` | Steam2 (`STEAM_0:Y:Z` or `STEAM_1:Y:Z`), Steam3 (`[U:1:N]` or `U:1:N`), or Steam64 (17 decimal digits) | Steam64 decimal string |
| `ip` | one of `steamid` or `ip` | IPv4 dotted-quad without leading zeros, or IPv6 (compressed, expanded, or embedded IPv4) | Dotted-quad IPv4 or lowercase RFC 5952 compressed IPv6 |

Leading and trailing whitespace is trimmed before validation. Both Steam2
universe digits are accepted and normalized to the canonical Steam64 account
identity. Other query parameters are ignored.

Invalid, ambiguous, or missing input returns HTTP 400 with a stable error code.
An empty selector value is a validation error, and supplying both selectors or
repeating a selector is ambiguous. Input is parsed and canonicalized before any
database lookup; raw input is never interpolated into SQL.

## Success response (200)

The top-level object has exactly these keys:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | integer, always `1` | Contract version. |
| `checkedAt` | ISO 8601 UTC string with milliseconds | Single request instant used for active evaluation. |
| `query` | object | Canonicalized request identity: `type` is `steamid` or `ip`, `value` is the canonical Steam64 or canonical IP. |
| `banned` | boolean | True when `ban` is non-null. |
| `ban` | object or null | Highest-precedence active ban, or `null` when none. |
| `commsBanned` | boolean | True when `comms` is non-empty. |
| `comms` | array | All active comms for the canonical SteamID; empty for IP queries or when none are active. |

`ban` has exactly these keys:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | integer | Ban row identifier. |
| `playerName` | string | Player name recorded on the ban. |
| `reason` | string | Ban reason text. |
| `createdAt` | ISO 8601 UTC string with milliseconds | When the ban was created. |
| `expiresAt` | ISO 8601 UTC string or null | Expiry instant for timed bans; `null` for permanent bans. |
| `permanent` | boolean | True for permanent bans. |

Each `comms` item has exactly these keys:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | integer | Comms row identifier. |
| `type` | string, one of `mute`, `gag`, `silence`, `unknown` | Comms block type. |
| `reason` | string | Comms reason text. |
| `createdAt` | ISO 8601 UTC string with milliseconds | When the comm was created. |
| `expiresAt` | ISO 8601 UTC string or null | Expiry instant for timed comms; `null` for permanent comms. |
| `permanent` | boolean | True for permanent comms. |

### Selection rules

- Active rows satisfy `removed_at IS NULL` and
  `(is_permanent = 1 OR ends_at > now)`. The boundary is strict:
  `ends_at == now` is inactive.
- `now` is the single instant reported as `checkedAt`; expiry is evaluated on
  every request with no stale-state semantics in the payload.
- A `steamid` query matches active rows where `target_type = 'steam'` and the
  canonical Steam64 equals `steam_id`.
- An `ip` query matches active rows where `target_type = 'ip'` and the
  canonical IP equals `player_ip`. Steam-target bans are not matched by IP,
  and comms (which are SteamID-scoped) are always empty for an IP query.
- Ban precedence is `is_permanent DESC, created_at DESC, id DESC`; the first
  active row in that order is returned. Removed, expired, unbanned, deleted,
  and absent rows produce `banned: false` and `ban: null`.
- Every active comm for a SteamID is returned, ordered by the same precedence
  `is_permanent DESC, created_at DESC, id DESC`. Expired, unbanned, and
  deleted comms are excluded.

## Error response

All error responses use one envelope with exactly `error.code` and
`error.message`:

```json
{
  "error": {
    "code": "ambiguous_query",
    "message": "Exactly one of steamid or ip is required"
  }
}
```

Stable error codes:

| HTTP | `error.code` | Cause |
| --- | --- | --- |
| 400 | `query_required` | Neither `steamid` nor `ip` was supplied. |
| 400 | `ambiguous_query` | Both selectors were supplied or a selector was repeated. |
| 400 | `identity_required` | `steamid` was supplied with a blank value. |
| 400 | `invalid_steam_id` | `steamid` was malformed or outside the Steam64 account range. |
| 400 | `ip_required` | `ip` was supplied with a blank value. |
| 400 | `invalid_ip` | `ip` was not a valid IPv4 or IPv6 literal. |
| 500 | `internal_error` | Unexpected server failure; no database or input detail is returned. |

## Privacy and exposure

The endpoint returns only the fields listed above. It never returns admin
identity or email, stored ban IP metadata, admin IP, source labels, country,
private notes, comments, password hashes, tokens, or settings. The `query`
object echoes only the canonicalized identity the caller submitted. Input is
validated by the shared identity domain rules before parameterized Drizzle
queries run.

## Examples

Permanent ban with an active comms item:

```json
{
  "schemaVersion": 1,
  "checkedAt": "2026-12-19T00:00:00.000Z",
  "query": { "type": "steamid", "value": "76561198860265728" },
  "banned": true,
  "ban": {
    "id": 42,
    "playerName": "Synthetic Player",
    "reason": "Permanent OZF Ban",
    "createdAt": "2026-12-01T00:00:00.000Z",
    "expiresAt": null,
    "permanent": true
  },
  "commsBanned": true,
  "comms": [
    {
      "id": 7,
      "type": "mute",
      "reason": "Synthetic comms reason",
      "createdAt": "2026-12-10T00:00:00.000Z",
      "expiresAt": "2027-01-10T00:00:00.000Z",
      "permanent": false
    }
  ]
}
```

Timed IP ban:

```json
{
  "schemaVersion": 1,
  "checkedAt": "2026-12-19T00:00:00.000Z",
  "query": { "type": "ip", "value": "192.0.2.10" },
  "banned": true,
  "ban": {
    "id": 43,
    "playerName": "Synthetic Player",
    "reason": "Synthetic timed reason",
    "createdAt": "2026-12-15T00:00:00.000Z",
    "expiresAt": "2027-03-15T00:00:00.000Z",
    "permanent": false
  },
  "commsBanned": false,
  "comms": []
}
```

No match:

```json
{
  "schemaVersion": 1,
  "checkedAt": "2026-12-19T00:00:00.000Z",
  "query": { "type": "steamid", "value": "76561198860265729" },
  "banned": false,
  "ban": null,
  "commsBanned": false,
  "comms": []
}
```
