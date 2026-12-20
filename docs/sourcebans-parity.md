# Sourcebans++ parity matrix

Baseline: imported `sbpp/sourcebans-pp` at commit `ffe76e49a19508150a4eb6585d638f38c6825c33` (short `ffe76e49`). The imported tree is a read-only behaviour reference. No Sourcebans++ PHP source, templates, images, or other assets are copied into this repository.

Coverage is checked by `node scripts/check-docs.mjs` (or `pnpm check:docs` at the repository root) against `docs/coverage-index.json`. Counts in this baseline: 11 public pages, 31 admin pages, 6 supporting endpoints, 69 API actions, 43 settings keys, and 32 permission flags.

## Disposition legend

| Disposition | Meaning |
| --- | --- |
| implement | Reimplemented in the SvelteKit suite, with the stated replacement or gating where behaviour changes. |
| archive-only | Legacy data or configuration can be archived, but the feature itself isn't rebuilt. |
| excluded per user | Confirmed out of scope on 2026-12-19 and not present in the new suite. |

## Scope boundary

**2026-12-20 deployment scope (updated):** this delivery is a staff moderation panel with a public ban-check API, anonymous API documentation at `/api`, and an anonymous active-ban list at `/bans`. The public ban list withholds moderator identities and every IP detail by design. Public comms browse, public submissions, appeals/protests, public comments, and required SMTP features remain dropped by the owner. Rows below retain the broader parity analysis; where a row says `implement` for one of those dropped public areas, the deployment scope above controls. The root, `/bans`, and `/api` are public; `/account` and every `/admin` screen require staff login.

Excluded per user: multi-mod administration (`sb_mods`, mod icons), RCON console and RCON-backed player commands, map previews and map image uploads, server registration, server list and status, server groups, server admin mapping, kickit, blockit, all server querying, and evidence/demo uploads, storage, download, and removal. The enforcement plugin subscribes to the public API without registration, so no server inventory exists in the new suite.

Replaced: the multi-theme directory picker (`config.theme`, the settings Themes section, `system.sel_theme`, `system.apply_theme`) becomes a responsive light/dark toggle plus configurable branding (site title and logo). Imported theme value is archived and not used to load a theme directory.

Disabled by import: public comments (`config.enablepubliccomments` = 0), protests (`config.enableprotest` = 0), Steam group banning (`config.enablegroupbanning` = 0), and Steam friend banning (`config.enablefriendsbanning` = 0) stay off after import until an admin turns them on. GeoIP lookup is disabled (`banlist.nocountryfetch` = 1); only the imported `country` value on a ban is displayed.

## Public pages

| Page | Route | Feature summary | Disposition | Notes |
| --- | --- | --- | --- | --- |
| page.404.php | Unknown admin category and not-found routes | Not-found page inside the panel chrome | implement | Generic 404 without admin chrome leakage. |
| page.admin.php | `?p=admin` landing | Admin landing cards derived from the caller's permissions | implement | Cards render only for included admin areas. Server and mod cards are dropped. |
| page.banlist.php | `?p=banlist` | Public ban list with search, advanced search, state and server filters, pagination, detail drawer, and legacy unban/delete links | implement | Replaced by `/bans`: active bans only, search by player name, SteamID, or reason, pagination, and no detail drawer or legacy actions. Moderator identities and IP details are always withheld; IP-target rows show `IP withheld`, free text has IP literals redacted, and IP searches return no matches. Server filter is dropped. |
| page.commslist.php | `?p=commslist` | Public comms list with type and state filters, search, pagination, detail drawer, and legacy unmute/ungag/delete links | implement | Mute, gag, and silence labels are preserved. RCON calls behind legacy unmute/ungag are dropped; lifting a block is an audited app action. |
| page.home.php | `?p=home` | Public dashboard with intro text, ban and comms counts, and recent server banlog tiles | implement | Shows ban, comms, admin, and recent activity stats from the new schema. No server tiles and no server queries. |
| page.login.php | `?p=login` | Password login with remember-me and lockout, plus Steam OpenID login | implement | Password login verifies imported bcrypt `$2y$` hashes. Steam OpenID is optional and controlled by `config.enablesteamlogin`. Lockout counters and expiry match the baseline behaviour. |
| page.lostpassword.php | `?p=lostpassword` | Lost-password request form and recovery link delivery | implement | Uses SMTP when configured. Responses are generic so account existence isn't disclosed. Tokens are single-use and expire. |
| page.protest.php | `?p=protest` | Public ban appeal form, gated by `config.enableprotest` | implement | Imported flag is 0, so the page stays disabled until an admin enables it. Notifies involved admins when enabled. |
| page.servers.php | `?p=servers` | Public server list with live A2S host and player data | excluded per user | Server registration, status, and querying are out of scope. |
| page.submit.php | `?p=submit` | Public ban report form, gated by `config.enablesubmit` | implement | Imported flag is 1. Supports SteamID or IP evidence and admin email notification; public submissions are dropped by the 2026-12-20 deployment scope. |
| page.youraccount.php | `?p=account` | Account page with email, password, granted web permissions, and server password state | implement | Email and password changes and permission display are kept. Server admin password fields are dropped because SourceMod admin passwords aren't carried over. |

## Supporting endpoints

These are the panel-root PHP entry points that sit outside the page router and API dispatcher in the baseline.

| Endpoint | Disposition | Notes |
| --- | --- | --- |
| api.php | implement | JSON envelope and CSRF-protected dispatch are replaced by SvelteKit JSON routes with the same access outcomes. The public machine contract is frozen in `docs/public-api.md`. |
| export.php | implement | Owner-only full export bundle. Scope is listed under Export scope below. Streaming ZIP download stays; the S3 presigned PUT path is not carried over. |
| exportbans.php | implement | `type=steam` emits `banned_user.cfg` with active Steam bans, and `type=ip` emits `banned_ip.cfg` with active IP bans. Access requires owner or `config.exportpublic` = 1. Only active rows are emitted, with no reasons, names, or admin data. |
| getdemo.php | excluded per user | Evidence/demo uploads and downloads are out of scope; no stored demo files or download route exists. |
| health.php | implement | Plain-text health check backed by a database probe. No exception text or credentials are echoed. |
| index.php | implement | Front controller routing is replaced by SvelteKit routes. Unknown routes return the 404 page. |

The baseline installer (`web/install/`) and updater (`web/updater/`) are not reimplemented. Deployment runs migrations through the new migrator, and legacy upgrade scripts stay in the imported reference only.

## Admin pages

| Page | Route | Feature summary | Disposition | Notes |
| --- | --- | --- | --- | --- |
| admin.admins.php | `?p=admin&c=admins` | Admin list with advanced search, add admin section, and overrides section | implement | Admin list, search, add, and edit flows are kept. The embedded overrides section is not rendered. Server filter criteria are dropped. |
| admin.admins.search.php | Admin advanced search partial | Builds the admin search form and server list data for legacy themes | implement | Admin search by name, SteamID, email, web group, and flag is kept. Server and server group criteria are dropped. |
| admin.audit.php | `?p=admin&c=audit` | Owner-only audit log with severity chips, search, and pagination | implement | Kept as owner-only with severity, text search, and pagination. Messages are redacted per `docs/privacy.md`. |
| admin.bans.php | `?p=admin&c=bans` | Sections for add ban, protests queue, submissions queue, banned file import, and group ban | implement | All sections are kept. Group ban stays behind `config.enablegroupbanning` and a configured Steam API key. Import accepts `banned_user.cfg` and `banned_ip.cfg` lines with per-line error reporting. |
| admin.bans.search.php | Ban advanced search partial | Builds ban search filters and admin and server lists | implement | Search text, admin, state, and date filters are kept. Server filter is dropped. |
| admin.blockit.php | `?p=admin&c=servers&o=blockit` iframe | Server block command iframe backed by RCON | excluded per user | Server tooling and RCON are out of scope. |
| admin.comms.php | `?p=admin&c=comms` | Add comm block form for mute, gag, and silence | implement | Mute, gag, and silence types are kept, with duration presets, an explicit end date, and player history. |
| admin.comms.search.php | Comms advanced search partial | Builds comms search filters and admin and server lists | implement | Search text, admin, type, state, and date filters are kept. Server filter is dropped. |
| admin.edit.admindetails.php | `?p=admin&c=admins&o=editdetails` | Edit admin username, email, password, and web group | implement | Kept. Server group and server password fields are dropped. |
| admin.edit.admingroup.php | `?p=admin&c=admins&o=editgroup` | Change the web group assigned to an admin | implement | Kept for web admin groups. SourceMod server group assignment is dropped. |
| admin.edit.adminperms.php | `?p=admin&c=admins&o=editpermissions` | Edit direct web permission flags for an admin | implement | Kept using the capability mapping in this document. Server and mod flags are absent. |
| admin.edit.adminservers.php | `?p=admin&c=admins&o=editservers` | Assign server and server group access to an admin | excluded per user | Server group admin mapping is out of scope. |
| admin.edit.ban.php | `?p=admin&c=bans&o=edit` | Edit ban details, reason, length, end date, and lift or delete actions | implement | Kept with explicit end-date input, timezone preview, duration presets, and audited edits. Legacy inline comment and note actions are kept. |
| admin.edit.comms.php | `?p=admin&c=comms&o=edit` | Edit comm block details and lift or delete actions | implement | Kept with the same end-date and preset handling as bans. RCON commands are dropped. |
| admin.edit.group.php | `?p=admin&c=groups&o=edit` | Edit a web admin group and its permission flags | implement | Kept for web groups. Server group edit types are excluded with the server group system. |
| admin.edit.mod.php | `?p=admin&c=mods&o=edit` | Edit a game mod record and icon | excluded per user | Multi-mod administration is out of scope. |
| admin.edit.server.php | `?p=admin&c=servers&o=edit` | Edit a registered server, RCON secret, and map image | excluded per user | Server registration, RCON, and map previews are out of scope. |
| admin.email.php | `?p=admin&c=bans&o=email` | Email the submitter of a report or protest from the panel | implement | Sends through configured SMTP with template selection and audited sender identity. No IP or secret is placed in the mail. |
| admin.export.php | `?p=admin&c=export` | Owner-only full data export page with bundle preflight | implement | Keeps owner-only access, preflight counts, ZIP download, and audited attempts. Export scope is listed below. |
| admin.groups.php | `?p=admin&c=groups` | Web admin group list and add group sections | implement | Kept for web groups. Server groups are not shown. |
| admin.kickit.php | `?p=admin&c=servers&o=kickit` iframe | Kick a player through RCON status output | excluded per user | RCON and server querying are out of scope. |
| admin.log.search.php | Audit search partial | Builds the admin list filter for log search | implement | Kept as the admin filter on the audit page. |
| admin.mods.php | `?p=admin&c=mods` | Game mod list and add mod sections | excluded per user | Multi-mod administration is out of scope. |
| admin.overrides.php | `?p=admin&c=admins` overrides tab | SourceMod command and group override editor | archive-only | Legacy overrides are archived from `sb_overrides` and `sb_srvgroups_overrides`. The new suite doesn't sync SourceMod admin overrides, so no editor is built. |
| admin.rcon.php | `?p=admin&c=servers&o=rcon` | RCON console for a registered server | excluded per user | RCON is out of scope. |
| admin.servers.php | `?p=admin&c=servers` | Server list, add, and edit sections | excluded per user | Server registration and management are out of scope. |
| admin.settings.php | `?p=admin&c=settings` | Settings, features, logs, and themes sections | implement | Settings and features are kept with typed validation. Logs keeps audit viewing and owner-only truncation with audit. Themes is replaced by light/dark mode and branding controls. |
| admin.srvadmins.php | `?p=admin&c=servers&o=admincheck` | List SourceMod admins assigned to a server | excluded per user | Server admin mapping and server queries are out of scope. |
| admin.uploaddemo.php | Panel-root upload endpoint | Upload demo evidence for a ban or submission | excluded per user | Evidence/demo uploads are out of scope; no upload form, storage, or download endpoint exists. |
| admin.uploadicon.php | Panel-root upload endpoint | Upload a game mod icon | excluded per user | Multi-mod icons are out of scope. |
| admin.uploadmapimg.php | Panel-root upload endpoint | Upload a map preview image | excluded per user | Map previews are out of scope. |

## API actions

All 69 actions registered in `web/api/handlers/_register.php` are listed. Access shows the baseline dispatcher gate; the new suite enforces the mapped capabilities server-side.

| Action | Access in baseline | Disposition | Replacement or note |
| --- | --- | --- | --- |
| auth.login | Public | implement | Password login with lockout and remember-me. Steam OpenID is handled on the login route. |
| auth.lost_password | Public | implement | Generic response and single-use expiring token sent by SMTP when configured. |
| bans.detail | Public | implement | Public ban detail with IP and admin-name hiding honoured for anonymous callers. Comments only when enabled or caller is admin. |
| bans.player_history | Public | implement | Player history across bans and comms with the same hide settings applied. |
| comms.player_history | Public | implement | Comms history with the same hide settings applied. |
| comms.detail | Public | implement | Public comms block detail with the same field gating as ban detail. |
| account.check_password | Authenticated, own account | implement | Checks the caller's current password for re-authentication. |
| account.change_password | Authenticated, own or admin edit | implement | Validates minimum length, rehashes with bcrypt, and revokes other sessions. |
| account.check_srv_password | Authenticated, own account | excluded per user | SourceMod server admin passwords aren't carried over. |
| account.change_srv_password | Authenticated, own account | excluded per user | SourceMod server admin passwords aren't carried over. |
| account.change_email | Authenticated, own or admin edit | implement | Requires current password and audits the change without logging the address. |
| admins.add | OWNER or ADD_ADMINS | implement | Creates an admin with hashed password, group, and capabilities. |
| admins.remove | OWNER or DELETE_ADMINS | implement | Removes or deactivates an admin after protection checks. |
| admins.edit_perms | OWNER or EDIT_ADMINS | implement | Updates group, immunity, and mapped capabilities. |
| admins.generate_password | Authenticated admin | implement | Generates a random temporary password for the add form without storing it in logs. |
| bans.add | OWNER or ADD_BAN | implement | Creates a ban from SteamID or IP with reason, preset or explicit end date, and audit and webhook outbox rows. |
| bans.setup_ban | Authenticated admin | implement | Prefills the ban form from a submission, including linked demo metadata. |
| bans.prepare_reban | Authenticated admin | implement | Prefills the ban form from an existing ban for reapply. |
| bans.paste | OWNER or ADD_BAN | excluded per user | Baseline reads RCON `status` to identify a player. RCON is dropped. Manual paste and reapply cover the workflow. |
| bans.add_comment | Authenticated; comments flag gates public view | implement | Adds a comment when the caller may manage the parent record. Public comments stay disabled after import. |
| bans.edit_comment | Authenticated; own comment or owner | implement | Keeps edit timestamp and editor identity. |
| bans.remove_comment | OWNER | implement | Soft-deletes the comment and records the actor in the audit log. |
| bans.remove_demo | Authenticated; uploader or ban editor | excluded per user | Evidence/demo uploads and removal are out of scope; legacy demo metadata has no stored files. |
| bans.group_ban | OWNER or ADD_BAN, gated by enablegroupbanning | implement | Steam group ban helper behind the imported disabled flag and a configured Steam API key. Creates permanent bans with the group URL in the reason. |
| bans.ban_member_of_group | OWNER or ADD_BAN, gated by enablegroupbanning | implement | Fetches group members through Steam and creates bans for members not already banned, batching results and reporting counts. |
| bans.ban_friends | OWNER or ADD_BAN, gated by enablefriendsbanning | implement | Steam friend ban helper behind the imported disabled flag and a configured Steam API key. Private profiles return a clear error. |
| bans.get_groups | OWNER or ADD_BAN, gated by enablegroupbanning | implement | Lists a Steam user's groups when the helper flag is enabled. |
| bans.kick_player | OWNER or ADD_BAN | excluded per user | RCON kick is out of scope. |
| bans.send_message | Authenticated admin | excluded per user | Private message delivery used RCON. RCON is out of scope. |
| bans.view_community | Authenticated admin | excluded per user | Profile lookup used RCON player status. RCON is out of scope. |
| bans.search | Authenticated admin | implement | Admin palette search over player name, SteamID, and IP with a minimum query length and a hard result cap. |
| bans.unban | OWNER, UNBAN, UNBAN_OWN_BANS, or UNBAN_GROUP_BANS | implement | Lifts a ban, requires a reason, and enforces own and group scope for non-owner callers. |
| blockit.load_servers | OWNER or ADD_BAN | excluded per user | Blockit is out of scope with the server tooling. |
| blockit.block_player | OWNER or ADD_BAN | excluded per user | Blockit is out of scope with the server tooling. |
| comms.add | OWNER or ADD_BAN | implement | Creates a mute, gag, or silence block with preset or explicit end date. |
| comms.prepare_reblock | Authenticated admin | implement | Prefills the block form from an existing comm row. |
| comms.paste | OWNER or ADD_BAN | excluded per user | Baseline reads RCON `status`. RCON is dropped. |
| comms.prepare_block_from_ban | Authenticated admin | implement | Prefills a comm block form from a ban record. |
| comms.unblock | OWNER, UNBAN, UNBAN_OWN_BANS, or UNBAN_GROUP_BANS | implement | Lifts a mute, gag, or silence block with a required reason and scope checks. No RCON command is sent. |
| comms.delete | OWNER or DELETE_BAN | implement | Soft-deletes the block and audits the actor. |
| groups.add | OWNER or ADD_GROUP | implement | Creates a web admin group with capability flags. |
| groups.remove | OWNER or DELETE_GROUPS | implement | Removes an unused group after protecting membership and audit records. |
| groups.edit | OWNER or EDIT_GROUPS | implement | Updates group name and mapped capability flags. |
| kickit.load_servers | OWNER or ADD_BAN | excluded per user | Kickit is out of scope with the server tooling. |
| kickit.kick_player | OWNER or ADD_BAN | excluded per user | Kickit is out of scope with the server tooling. |
| mods.add | OWNER or ADD_MODS | excluded per user | Multi-mod administration is out of scope. |
| mods.remove | OWNER or DELETE_MODS | excluded per user | Multi-mod administration is out of scope. |
| notes.list | Admin | implement | Lists private player notes for a SteamID. Never exposed on public endpoints. |
| notes.add | Admin | implement | Adds a private note attributed to the acting admin. |
| notes.delete | Admin | implement | Deletes a private note and records the actor in the audit log. |
| protests.remove | OWNER or BAN_PROTESTS | implement | Archives or deletes a protest and linked comments with an audit entry. |
| servers.add | OWNER or ADD_SERVER | excluded per user | Server registration is out of scope. |
| servers.remove | OWNER or DELETE_SERVERS | excluded per user | Server management is out of scope. |
| servers.setup_edit | OWNER or EDIT_SERVERS | excluded per user | Server management is out of scope. |
| servers.refresh | Public | excluded per user | Server querying is out of scope. |
| servers.host_players | Public | excluded per user | Server querying is out of scope. |
| servers.host_property | Public | excluded per user | Server querying is out of scope. |
| servers.host_players_list | Public | excluded per user | Server querying is out of scope. |
| servers.players | Public | excluded per user | Server querying is out of scope. |
| servers.send_rcon | SourceMod root and RCON flags | excluded per user | RCON is out of scope. |
| submissions.remove | OWNER or BAN_SUBMISSIONS | implement | Archives or deletes a submission and linked comments and demo metadata with an audit entry. |
| system.rehash_admins | OWNER, EDIT_ADMINS, EDIT_GROUPS, or ADD_ADMINS | archive-only | SourceMod admin cache rehash isn't needed because no admin data is pushed to game servers. |
| system.send_mail | OWNER, BAN_PROTESTS, or BAN_SUBMISSIONS | implement | Sends a notification or reply through configured SMTP with no secrets in logs. |
| system.check_version | Public | archive-only | Upstream Sourcebans++ release check isn't carried over. The suite reports its own build metadata. |
| system.sel_theme | OWNER or WEB_SETTINGS | implement | Replaced by light/dark mode selection. No theme directory picker. |
| system.apply_theme | OWNER or WEB_SETTINGS | implement | Replaced by saving light/dark and branding settings. |
| system.clear_cache | OWNER or WEB_SETTINGS | implement | Clears cached settings, stats, and public API entries. |
| system.preview_intro_text | OWNER or WEB_SETTINGS | implement | Server-side Markdown preview for dashboard display text with HTML sanitized. |
| system.test_email | OWNER or WEB_SETTINGS | implement | Sends a test email through the configured SMTP settings and reports the result without echoing credentials. |

## Settings keys

The dump carries 35 `sb_settings` rows. The imported baseline also reads 7 install-default keys that aren't in the dump, plus `config.timezone` in code, for 43 documented keys. `config.timezone` isn't in the dump; the suite defaults to `Australia/Sydney`.

| Setting key | Source | Disposition | Handling |
| --- | --- | --- | --- |
| config.theme | Dump | implement | Replaced by responsive light/dark mode. Imported theme name is archived and no theme directory is loaded. |
| config.version | Dump | archive-only | Legacy Sourcebans++ schema version. Recorded in legacy settings archive only. |
| smtp.pass | Dump | implement | SMTP password. Stored encrypted or supplied by environment. Never displayed, exported, or logged. Dump value is blank and is not carried as plaintext. |
| config.exportpublic | Dump | implement | When 1, allows public download of `banned_user.cfg` and `banned_ip.cfg` active identity lists. Imported value is 1. |
| config.enablekickit | Dump | excluded per user | Kickit feature switch is dropped with kickit. |
| config.enablegroupbanning | Dump | implement | Gates Steam group ban helpers. Imported value is 0, so the helpers stay disabled. |
| config.enablefriendsbanning | Dump | implement | Gates Steam friend ban helpers. Imported value is 0, so the helpers stay disabled. |
| config.enableadminrehashing | Dump | archive-only | Legacy SourceMod admin cache rehash switch. No admin push exists in the new suite. |
| config.enablepubliccomments | Dump | implement | Gates public comment viewing and posting. Imported value is 0, so comments stay disabled until enabled. |
| config.enablesteamlogin | Dump | implement | Enables Steam OpenID login. Imported value is 1. |
| template.title | Dump | implement | Site title used in branding and page titles. |
| template.logo | Dump | implement | Branding logo path. Uploaded logo is validated and served from app storage. |
| config.password.minlength | Dump | implement | Minimum password length for new and changed passwords. Imported value is 7. |
| config.debug | Dump | implement | Debug flag. Always off in production responses and never includes secrets or stack traces to visitors. |
| config.dateformat | Dump | implement | Display date format, applied in the site timezone. |
| dash.intro.title | Dump | implement | Dashboard intro heading. |
| banlist.bansperpage | Dump | implement | Rows per page for public and admin lists, clamped to a safe range. Imported value is 100. |
| banlist.hideadminname | Dump | implement | Retained and configurable in staff settings; the public `/bans` list and public API always omit moderator identity regardless of this legacy flag. Imported value is 0. |
| banlist.hideplayerips | Dump | implement | Retained and configurable in staff settings; `/bans` and the public API never expose IP details regardless of this legacy flag. Imported value is 1. |
| banlist.nocountryfetch | Dump | implement | Disables live GeoIP lookup. Imported value is 1, so only the imported country value is displayed. |
| dash.intro.text | Dump | implement | Dashboard intro body stored as Markdown and rendered with sanitized HTML. |
| dash.lognopopup | Dump | archive-only | Legacy dashboard popup suppression. The new dashboard has no popups, so the preference isn't carried. |
| config.enableprotest | Dump | implement | Gates public protests. Imported value is 0, so the page and workflow stay disabled until enabled. |
| config.enablecomms | Dump | implement | Gates the comms list and comms blocks. Imported value is 1. |
| config.enablesubmit | Dump | implement | Gates public submissions. Imported value is 1. |
| protest.emailonlyinvolved | Dump | implement | Restricts protest notifications to involved admins when 1. Imported value is 0. |
| bans.customreasons | Dump | implement | Eight legacy reason labels seed `ban_reasons` and `duration_presets`. Mapping is in `docs/data-migration.md`. |
| auth.maxlife | Dump | implement | Session lifetime in minutes for normal login. Imported value is 1440. |
| auth.maxlife.remember | Dump | implement | Session lifetime in minutes for remember-me login. Imported value is 10080. |
| auth.maxlife.steam | Dump | implement | Session lifetime in minutes for Steam OpenID login. Imported value is 10080. |
| config.defaultpage | Dump | implement | Default landing page. Values 0, 1, 3, and 4 map directly. Legacy value 2 (servers) maps to home and is reported as an import anomaly. |
| smtp.host | Dump | implement | SMTP host. Empty means mail-dependent features show a clear disabled state. |
| smtp.user | Dump | implement | SMTP username. Never logged or exported. |
| smtp.port | Dump | implement | SMTP port. |
| smtp.verify_peer | Dump | implement | TLS peer verification switch. Defaults to secure verification when unset. |
| config.enablenormallogin | Baseline default | implement | Enables password login. Imported baseline default is 1. |
| config.mail.from_email | Baseline default | implement | From address for outgoing mail. Validated before save. |
| config.mail.from_name | Baseline default | implement | From display name for outgoing mail. |
| telemetry.enabled | Baseline default | archive-only | Sourcebans++ telemetry isn't carried over. Stored in legacy settings archive only. |
| telemetry.last_ping | Baseline default | archive-only | Legacy telemetry timestamp. Archived only. |
| telemetry.instance_id | Baseline default | archive-only | Legacy telemetry identifier. Archived redacted and never exported. |
| telemetry.endpoint | Baseline default | archive-only | Legacy telemetry endpoint. Archived only. |
| config.timezone | Code read | implement | Site timezone for display and end-date entry. Defaults to `Australia/Sydney` and is used to convert explicit end dates to UTC. |

## Permission flags

The 32 baseline flags from `web/configs/permissions/web.json`. Negative or unsigned values come from 32-bit masks; owner bit `0x1000000`, `gid = -1`, `aid = 0` CONSOLE skip, and unknown bits are handled by the importer and auth mapping as recorded in `docs/data-migration.md`.

| Legacy flag | Disposition | New capability or note |
| --- | --- | --- |
| ADMIN_LIST_ADMINS | implement | admin.view |
| ADMIN_ADD_ADMINS | implement | admin.create |
| ADMIN_EDIT_ADMINS | implement | admin.edit |
| ADMIN_DELETE_ADMINS | implement | admin.delete |
| ADMIN_LIST_SERVERS | excluded per user | Server listing is out of scope. |
| ADMIN_ADD_SERVER | excluded per user | Server registration is out of scope. |
| ADMIN_EDIT_SERVERS | excluded per user | Server management is out of scope. |
| ADMIN_DELETE_SERVERS | excluded per user | Server management is out of scope. |
| ADMIN_ADD_BAN | implement | ban.create, comm.create, ban.import, and player helpers |
| ADMIN_EDIT_OWN_BANS | implement | ban.edit.own |
| ADMIN_EDIT_GROUP_BANS | implement | ban.edit.group |
| ADMIN_EDIT_ALL_BANS | implement | ban.edit.all |
| ADMIN_BAN_PROTESTS | implement | protest.manage |
| ADMIN_BAN_SUBMISSIONS | implement | submission.manage |
| ADMIN_DELETE_BAN | implement | ban.delete |
| ADMIN_UNBAN | implement | ban.unban.any |
| ADMIN_BAN_IMPORT | implement | ban.import |
| ADMIN_UNBAN_OWN_BANS | implement | ban.unban.own |
| ADMIN_UNBAN_GROUP_BANS | implement | ban.unban.group |
| ADMIN_LIST_GROUPS | implement | group.view |
| ADMIN_ADD_GROUP | implement | group.create |
| ADMIN_EDIT_GROUPS | implement | group.edit |
| ADMIN_DELETE_GROUPS | implement | group.delete |
| ADMIN_WEB_SETTINGS | implement | settings.manage |
| ADMIN_LIST_MODS | excluded per user | Multi-mod administration is out of scope. |
| ADMIN_ADD_MODS | excluded per user | Multi-mod administration is out of scope. |
| ADMIN_EDIT_MODS | excluded per user | Multi-mod administration is out of scope. |
| ADMIN_DELETE_MODS | excluded per user | Multi-mod administration is out of scope. |
| ADMIN_NOTIFY_SUB | implement | notify.submissions |
| ADMIN_NOTIFY_PROTEST | implement | notify.protests |
| ADMIN_OWNER | implement | Owner grants every included capability. |
| ALL_WEB | implement | Effective union of every included web capability. Excluded server and mod bits are ignored and reported as anomalies on import. |

## Feature behaviour notes

### SMTP, account, and recovery

Password login, Steam OpenID, logout, lost-password recovery, email change, password change, and admin email replies are implemented. SMTP settings come from settings or environment, with blank host showing a clear disabled state. Mail failures are logged without recipient content, SMTP credentials, or tokens. Password hashes are never exported, shown in the admin UI, or logged. Legacy SourceMod server passwords and server login flags are dropped with the server admin system.

### Demos

Evidence and demo uploads, storage, downloads, and removal are excluded per user. There is no upload surface, download endpoint, or upload volume. Legacy `sb_demos` rows import as metadata only without files, and `sb_demos` file names are never copied into storage.

### Steam group and friend helpers

Group and friend ban helpers are implemented behind `config.enablegroupbanning` and `config.enablefriendsbanning`, both imported as 0. They also need a configured Steam Web API key. Helper failures don't block normal ban actions and return clear errors for private profiles or missing keys. Group and friend bans are created as ordinary permanent bans with the same reason prefix the baseline uses, inside audited transactions.

### GeoIP

Live GeoIP lookup is disabled and `banlist.nocountryfetch` stays 1 after import. The ban list and detail views show only the country stored on the imported ban row. No external IP geolocation service is called. New bans leave country empty unless an admin sets it later.

### Export scope

The owner-only full export bundle keeps the baseline JSONL plus manifest shape: one JSON object per line, schema and row counts in the manifest, Unix-second timestamps, Steam64 as decimal strings, and demo metadata only without files. Entities included: admins, admin group membership, bans, comms, comments, groups, protests, submissions, demos metadata, settings, audit log, and archive tables for legacy excluded data. Never included: password hashes, reset and validation tokens, login attempts and lockout state, server admin passwords, server RCON passwords, IP addresses, email addresses, private player notes, SMTP passwords, telemetry instance identifiers, session tokens, webhook URLs, encryption keys, Steam API keys, legacy database URLs, or environment secrets. Server rows are absent from export scope. Public `banned_user.cfg` and `banned_ip.cfg` downloads are limited to active SteamID or IP lists and are enabled only when `config.exportpublic` is 1.
