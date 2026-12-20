# ozfortress ban enforcement

This SourceMod plugin for Team Fortress 2 is intended for server providers partnering with ozfortress to offer supported servers for ozfortress competitions.

> **v3 transition and hard cutoff:** Version **3.0.0** replaces the legacy MySQL
> connection with the public ban-check API. Version 2.x builds poll the legacy
> database directly and stop receiving new bans and comms at the hard cutoff
> when legacy database writes end. There is no dual-write path, no automatic
> upgrade, and v3.0.0 is **not compatible** with the v2 MySQL configuration.
> Install v3.0.0 on every enforcement server before the cutoff on **2027-01-01
> (1 January 2027)**. The cutoff date, operator checklist, verification steps,
> and rollback notes are published in
> [docs/plugin-migration.md](docs/plugin-migration.md). A shareable summary
> sits in
> [docs/plugin-v3-release-announcement.md](docs/plugin-v3-release-announcement.md).

## Requirements

- **SourceMod 1.12** or newer.
- **`rip.ext`** (the SourceMod extension built by
  [sm-ripext](https://github.com/ErikMinekus/sm-ripext)) installed in
  `tf/addons/sourcemod/extensions/`. The plugin is compiled against
  sm-ripext 1.3.2 headers; `rip.ext` itself is not bundled in this repository
  or release archive.
- Network access from the game server to the ozfortress public ban-check API
  (`https://bans.sterling.rsl.tf` by default).
- **No registration, no server enrolment, and no MySQL:** the plugin does not
  connect to a database, needs no database credentials, needs no
  `databases.cfg` entry, and does not register the server with ozfortress.
  There is no server list or fleet tracking; the plugin works on any TF2
  server that can reach the API.

## Installation

1. Obtain a v3.0.0 release archive (`ozf_bans.zip`). The archive contains
   `plugins/ozf_bans.smx`, `translations/ozf_bans.phrases.txt`,
   `scripting/ozf_bans.sp`, `README.md`, `THIRD-PARTY-NOTICES.md`, and
   `LICENSE.MD`.
2. Install `rip.ext` for SourceMod 1.12 in
   `tf/addons/sourcemod/extensions/` (and make sure the extension is enabled
   in `tf/addons/sourcemod/extensions/`; verify with `sm exts list`).
3. Copy `plugins/ozf_bans.smx` to `tf/addons/sourcemod/plugins/` and
   `translations/ozf_bans.phrases.txt` to
   `tf/addons/sourcemod/translations/`.
4. Load the plugin with `sm plugins load ozf_bans` or restart the server, then
   verify `sm plugins list` shows `ozf_bans` running and `sm exts list` shows
   `rip.ext` loaded.
5. Configure the convars below in `server.cfg` (or another config executed on
   the server) and reload the map if you change them at runtime. No database
   configuration is required.

## Convars

| Convar | Default | Description |
| --- | --- | --- |
| `ozf_bans_warn` | `1` | Warn players in chat when a banned user joins. We do not warn the whole server for comms bans, only the player concerned. |
| `ozf_bans_enforce` | `0` | Kick players who are currently banned from ozfortress competitions, whether they are already in the server or joining. |
| `ozf_bans_enforce_comms` | `0` | Mute/gag players who are currently comms banned from ozfortress competitions, whether they are already in the server or joining. Setting this from `1` to `0` unmutes/ungags all players in the server. |
| `ozf_bans_api_url` | `https://bans.sterling.rsl.tf` | Base URL of the ozfortress public ban-check API. The plugin requests `GET <url>/api/v1/bans/check?steamid=<Steam2>`. Trailing slashes are stripped. |
| `ozf_bans_api_timeout` | `5.0` | Timeout in seconds for API connect and request operations. Valid range: `1.0` to `60.0`. |

Changing `ozf_bans_enforce` or `ozf_bans_enforce_comms` from `0` to `1`
re-triggers checks for all connected players, so enabling enforcement
mid-game immediately checks and enforces on players already in the server.
Changing `ozf_bans_api_url` re-triggers checks when enforcement is enabled.

## How the plugin checks players

On client authorization/join (when enforcement or comms enforcement is
enabled), the plugin makes one asynchronous request per client/SteamID and
deduplicates repeated checks for the same connection:

- `GET <ozf_bans_api_url>/api/v1/bans/check?steamid=<Steam2>` with
  `User-Agent: ozf-bans-enforcement/3.0.0` and `Accept: application/json`.
- Only the joining player's SteamID query parameter is sent; the plugin does
  not send client IP addresses, registration data, or server identifiers.
- If `banned` is true and `ozf_bans_enforce` is enabled, the existing kick and
  chat warning behavior is applied.
- If `commsBanned` is true and `ozf_bans_enforce_comms` is enabled, the
  existing mute + gag and comms warning behavior is preserved.

### Fail-open behavior

The plugin **fails open**: timeouts, network errors, HTTP 429, HTTP 5xx, any
non-200 status, malformed JSON, or an unexpected response contract result in
no enforcement action (no kick, mute, or gag) and a throttled server log
message. A valid response with `banned: false` does nothing. Fail-open means
an API outage never turns into erroneous kicks or mutes.

## v3.0.0 release notes

- Replaced the legacy SourceMod DBI/MySQL connection and database polling with
  the public ban-check API (`/api/v1/bans/check`); removed all database
  credentials and SQL from the plugin.
- Added `ozf_bans_api_url` (default `https://bans.sterling.rsl.tf`) and
  `ozf_bans_api_timeout` (default `5.0` seconds).
- Preserved `ozf_bans_warn`, `ozf_bans_enforce`, `ozf_bans_enforce_comms`
  defaults and behavior, plus the existing translations.
- Asynchronous, deduplicated checks with fail-open handling for
  timeout/429/5xx/invalid JSON.
- Requires SourceMod 1.12 and `rip.ext`; no server registration, no MySQL, and
  no `databases.cfg` entry are needed.
- Builds pin sm-ripext 1.3.2 (`a607852767015fe358537092eba9f3611fb20b3f`) and
  fetch its GPL-3.0 include headers into an ignored temporary build directory;
  the headers are not vendored and not included in the release archive. See
  [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- v3.0.0 is not compatible with the v2 MySQL configuration; upgrade servers
  before the hard cutoff described in
  [docs/plugin-migration.md](docs/plugin-migration.md). A short operator
  announcement for release channels is in
  [docs/plugin-v3-release-announcement.md](docs/plugin-v3-release-announcement.md).

## Building from source

The release archive is produced by the same scripts used by CI:

```sh
pnpm fetch:ripext            # fetch pinned sm-ripext headers into build/plugin/ripext
pnpm verify:plugin-contract  # verify plugin source against the frozen API contract
pnpm verify:plugin-compile   # compile with SourceMod 1.12 spcomp
pnpm verify:plugin-package   # fetch + compile + zip + validate archive contents
pnpm verify:plugin-smoke     # contract + compile + archive + TF2/SourceMod 1.12 load smoke (Docker)
pnpm test:ci-triggers        # verify plugin-ci.yml triggers and build.yml tag-only release rules
```

`pnpm verify:plugin-compile` needs `spcomp` from SourceMod 1.12 on `PATH` or
in `SPCOMP` (CI uses `rumblefrog/setup-sp`). The scripts are dependency-free
Node.js scripts and run on Windows and Linux. `pnpm verify:plugin-package`
writes `build/ozf_bans.zip` and rejects archives missing the plugin,
translations, source, README, notices, or license, as well as archives
containing database credentials, `databases.cfg`, or unexpected files.
`pnpm verify:plugin-smoke` needs Docker plus the same SourceMod 1.12
`spcomp`. It boots the digest-pinned `ghcr.io/melkortf/tf2-sourcemod`
container, installs the SHA-256-pinned sm-ripext 1.3.2 `rip.ext.so`, copies
`ozf_bans.smx` and its translations, and asserts through RCON and logs that
the plugin loads with zero errors and the five convars have their documented
defaults. Smoke logs and the fetched binary live under the ignored
`build/plugin/smoke/` directory.

GitHub Actions:

- `.github/workflows/plugin-ci.yml` runs on `push` and `pull_request` for
  plugin-relevant paths (`scripting/**`, `translations/**`,
  `.github/workflows/plugin-ci.yml`, `scripts/fetch-ripext.*`,
  `scripts/verify-plugin*`), compiles with SourceMod 1.12, validates the
  contract and package, runs the SourceMod load smoke, and uploads the plugin
  archive as an artifact with read-only permissions and no release or deploy
  action.
- `.github/workflows/build.yml` runs only on `v*` tag pushes to package and
  publish the release archive. Branch and pull-request runs never publish.

## License and third-party notices

The plugin source and release documentation remain under the license in
[LICENSE.MD](LICENSE.MD). Build-time and runtime third-party dependencies are
listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
