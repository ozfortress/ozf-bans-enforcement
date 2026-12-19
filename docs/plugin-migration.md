# Plugin v2 to v3 migration and hard cutoff

This guide is for server operators running `ozf_bans` on SourceMod. It covers
why the old v2.0.3 plugin has to be replaced, how to install v3.0.0, how to
check that it loaded, what happens when the API can't be reached, and how to
roll back. A short announcement you can share with server owners lives in
[docs/plugin-v3-release-announcement.md](plugin-v3-release-announcement.md).

> **Hard cutoff date: owner-set field, not set yet.**
> `CUTOFF_DATE_OWNER_SET: YYYY-MM-DD` is a placeholder. The ozfortress owners
> must replace it with the agreed date before this guide or the announcement
> is published. No production date is assumed in this repository.

## Why v2.0.3 runs out of date

Version 2.0.3 connects straight to the legacy SourceBans++ MySQL database and
polls it for bans and comms. The new ban suite keeps its own database. After
cutover, moderators write new bans, comms, and removals to the new suite, and
the legacy database stops receiving new moderation writes. It stays intact as
a rollback source, but its contents freeze.

That means a v2.0.3 server still polling the legacy database sees an old
snapshot. New bans don't reach it, new comms don't reach it, and unbans or
removals made in the new suite don't reach it either. The server looks fine
until it enforces the wrong things, or fails to enforce the right ones.
Version 2.x is not compatible with the v3 API, and v3 is not compatible with
the v2 MySQL configuration.

There is no automatic upgrade. The plugin doesn't update itself, and there's
no remote push that replaces a server's files. Every server owner has to
download v3.0.0, install `rip.ext`, copy the files, set the API URL, and check
the result.

There is also no server registration and no fleet enumeration. The plugin
never registers a server with ozfortress, and there is no server list or
status page that shows which communities are still on v2. Nobody can see or
silently downgrade or remove an old client for you. Old clients are not
dropped behind the scenes: they keep running, and they keep polling the
frozen legacy database, until an operator replaces them or the owner-set
cutoff ends support. Use your own server inventory and this checklist to make
sure every enforcement server is accounted for.

## What v3.0.0 needs

- **SourceMod 1.12** or newer on the game server.
- **`rip.ext`** from [sm-ripext](https://github.com/ErikMinekus/sm-ripext),
  installed in `tf/addons/sourcemod/extensions/`. The release archive doesn't
  bundle the extension; install it separately and confirm it loads.
- **The v3.0.0 release archive** (`ozf_bans.zip`), containing
  `plugins/ozf_bans.smx`, `translations/ozf_bans.phrases.txt`,
  `scripting/ozf_bans.sp`, `README.md`, `THIRD-PARTY-NOTICES.md`, and
  `LICENSE.MD`.
- **Outbound HTTPS access** from the game server to the public ban-check API.
  The default base URL is `https://bans.sterling.rsl.tf`.
- **No database credentials.** The plugin has no MySQL connection, doesn't
  read `databases.cfg`, and never needs a database host, user, or password.
  There's no server registration step and nothing to enrol in a web panel.

## Convar reference

| Convar | Default | What it does |
| --- | --- | --- |
| `ozf_bans_api_url` | `https://bans.sterling.rsl.tf` | Base URL of the public ban-check API. The plugin calls `GET <url>/api/v1/bans/check?steamid=<Steam2>`. Trailing slashes are stripped. |
| `ozf_bans_api_timeout` | `5.0` | Timeout in seconds for API connect and request operations. Valid range is `1.0` to `60.0`. |
| `ozf_bans_warn` | `1` | Warns players in chat when a ban or comms block applies. |
| `ozf_bans_enforce` | `0` | Kicks players with an active ban, whether they were already on the server or just joined. |
| `ozf_bans_enforce_comms` | `0` | Mutes and gags players with an active comms block. Setting this from `1` to `0` unmutes and ungags everyone on the server. |

Changing `ozf_bans_enforce` or `ozf_bans_enforce_comms` from `0` to `1`
re-checks connected players immediately. Changing `ozf_bans_api_url`
re-triggers checks when enforcement is enabled. The API request sends only the
joining player's SteamID. It never sends client IP addresses, server
identifiers, or registration data. The response contract is documented in
[docs/public-api.md](public-api.md).

## Install and verify

1. **Save the old files first.** Copy the existing v2.0.3 `ozf_bans.smx` and
   your current plugin config to a backup folder outside the `addons` tree.
   That backup is your rollback path while the legacy database is still
   authoritative.
2. **Install SourceMod 1.12 and `rip.ext`.** Put `rip.ext` in
   `tf/addons/sourcemod/extensions/` and make sure it's enabled. Run
   `sm exts list` and confirm `rip.ext` appears as loaded.
3. **Copy the v3.0.0 files.** Place `plugins/ozf_bans.smx` in
   `tf/addons/sourcemod/plugins/` and `translations/ozf_bans.phrases.txt` in
   `tf/addons/sourcemod/translations/`. Don't reuse a v2 `.smx` file.
4. **Load the plugin.** Restart the server or run `sm plugins load ozf_bans`.
   Check `sm plugins list` for `ozf_bans` version `3.0.0` in the running state.
5. **Set the convars in `server.cfg`.** Keep your existing enforcement
   preferences and point the plugin at the production API:

   ```cfg
   ozf_bans_api_url "https://bans.sterling.rsl.tf"
   ozf_bans_api_timeout "5.0"
   ozf_bans_warn "1"
   ozf_bans_enforce "1"
   ozf_bans_enforce_comms "0"
   ```

   Set `ozf_bans_enforce` and `ozf_bans_enforce_comms` to the values your
   community uses. There's no database block to add.
6. **Confirm the settings on the live server.** Run these in the server
   console and compare the output:

   ```text
   sm plugins list
   sm exts list
   sm_cvar ozf_bans_api_url
   sm_cvar ozf_bans_api_timeout
   sm_cvar ozf_bans_warn
   sm_cvar ozf_bans_enforce
   sm_cvar ozf_bans_enforce_comms
   ```

   `sm plugins list` should show `ozf_bans` running at v3.0.0. `sm exts list`
   should show `rip.ext` loaded. Each `sm_cvar` command should return the value
   you configured or the documented default.
7. **Test a known no-match player.** Join with an account that has no active
   ban or comms block. Nothing should happen: no kick, mute, gag, or warning.
   If the server log shows repeated throttled API errors, check outbound
   network access to the API URL before moving on.

## Fail-open behavior and no database access

The plugin sends one asynchronous request per client and SteamID, with
duplicate checks deduplicated for the same connection. It never blocks the
server frame waiting on a response.

v3.0.0 **fails open**. If the API times out, is unreachable, returns HTTP 429
or any 5xx or non-200 status, or sends malformed or unexpected JSON, the
plugin takes no enforcement action. Nobody gets kicked, muted, or gagged on
uncertainty, and the server log gets a throttled error message. A valid
response with `banned: false` and no active comms also does nothing.

The plugin doesn't use DBI, doesn't contain SQL, and doesn't connect to any
MySQL database. There are no database credentials in the source, the archive,
or the server config for this plugin. If the API is down, enforcement pauses
instead of falling back to the stale legacy database. Keep that tradeoff in
mind when you schedule maintenance or network changes.

## Hard cutoff checklist

The hard cutoff is the owner-set date in the placeholder at the top of this
guide. Before publication, the ozfortress owners replace
`CUTOFF_DATE_OWNER_SET: YYYY-MM-DD` with the confirmed date and communicate
it through the release channels. Until then, treat the date as unknown, not
as today.

At cutoff:

- v2.0.3 is out of support. It continues to poll the frozen legacy database
  and returns stale enforcement data.
- Every enforcement server should already be running v3.0.0, with `rip.ext`
  loaded and the convars verified.
- There is no registration handshake or count of upgraded servers. Server
  owners should confirm each server themselves against the checklist above.

## Rollback

Pick the rollback path that matches the situation and the point on the
timeline.

- **Stop enforcement immediately.** If v3 is causing bad kicks or mutes, set
  `ozf_bans_enforce 0` and `ozf_bans_enforce_comms 0`, then `sm plugins reload
  ozf_bans` or reload the map. You can also unload the plugin with
  `sm plugins unload ozf_bans`. This stops enforcement on that server without
  touching the API or any database.
- **Return to v2 before the hard cutoff.** While the legacy database is still
  authoritative and v2 is still supported, stop the server, restore the
  v2.0.3 `ozf_bans.smx` and the config backup you saved during installation,
  remove `rip.ext` only if nothing else uses it, and restart or reload the
  map. Your server's existing legacy database configuration applies again.
  This guide doesn't include or request database credentials.
- **After cutover, v2 isn't a working rollback.** Restoring v2.0.3 only
  reconnects the server to the frozen legacy snapshot. New bans and comms
  won't appear there, so v2 enforcement drifts out of date. Rolling the
  service back to legacy authority is a coordinated ozfortress decision,
  covered by the deployment rollback runbook, not something a single server
  operator can do from the game server. If you hit a suspected v3 defect
  after cutover, stop enforcement as above and report it.

## Where to report issues

Report bugs, install problems, and documentation gaps at
https://github.com/ozfortress/ozf-bans-enforcement/issues.

Include the plugin version from `sm plugins list`, the SourceMod version, the
configured `ozf_bans_api_url` (the URL isn't a secret), the exact `sm exts
list` output around `rip.ext`, and the relevant throttled server log lines.
Never attach database credentials, personal data, or full player identities
to an issue.
