# Release announcement: ozf_bans v3.0.0 and the v2 hard cutoff

This note is ready to share with TF2 server operators once the ozfortress
owners fill in the cutoff date. The full guide is in
[docs/plugin-migration.md](plugin-migration.md).

> **Hard cutoff date: owner-set field, not set yet.**
> `CUTOFF_DATE_OWNER_SET: YYYY-MM-DD` is a placeholder for the ozfortress
> owners. Replace it with the agreed date before publishing this announcement.

## What's changing

The ozf_bans plugin is moving to version 3.0.0. The old v2.0.3 plugin polls
the legacy SourceBans++ MySQL database directly. After the new ban suite takes
over, that legacy database stops receiving new bans, comms, and removals. A
v2.0.3 server keeps polling a frozen snapshot, so it goes stale right away:
new bans don't reach it, and unbans or comms removals made in the new suite
don't reach it either.

The plugin has no server registration and there is no fleet list or server
directory. Nobody can see which servers are still on v2, auto-update them, or
remove an old client remotely. Old v2 servers are not silently dropped. They
keep running against the stale legacy data until you replace them. Please
check every enforcement server you run.

## What to do

1. **Upgrade to v3.0.0 before the hard cutoff date.** There's no automatic
   upgrade. You have to install it yourself.
2. Install **SourceMod 1.12** and **`rip.ext`**, and confirm `sm exts list`
   shows `rip.ext` loaded.
3. Install the v3.0.0 release archive (`ozf_bans.smx` and the translation
   file), then load the plugin.
4. Set your API settings in `server.cfg`:

   ```cfg
   ozf_bans_api_url "https://bans.sterling.rsl.tf"
   ozf_bans_api_timeout "5.0"
   ozf_bans_warn "1"
   ozf_bans_enforce "1"
   ozf_bans_enforce_comms "0"
   ```

5. Verify with `sm plugins list` (shows `ozf_bans` v3.0.0 running), `sm exts
   list` (shows `rip.ext` loaded), and `sm_cvar ozf_bans_api_url` (shows your
   configured URL).

There are no database credentials to set, no `databases.cfg` entry to add,
and no server registration step. v3 talks only to the public ban-check API
over HTTPS and sends only the checked player's SteamID.

## Good to know

- **Fail-open:** if the API times out or returns an error, the plugin doesn't
  kick, mute, or gag anyone. It logs a throttled error instead. There's no
  database fallback.
- **No MySQL:** v3 removes the database dependency completely and doesn't
  read the legacy database.
- **Rollback:** you can stop enforcement at any time by setting
  `ozf_bans_enforce 0` and `ozf_bans_enforce_comms 0`. See the rollback section
  of the migration guide for the before-cutoff and after-cutover details.
- **Hard cutoff date:** the ozfortress owners set the date and replace the
  placeholder above before publication. After that date v2.0.3 is out of
  support and stays stale.

Read the full install, verification, fail-open, and rollback instructions in
[docs/plugin-migration.md](plugin-migration.md). Report problems at
https://github.com/ozfortress/ozf-bans-enforcement/issues.
