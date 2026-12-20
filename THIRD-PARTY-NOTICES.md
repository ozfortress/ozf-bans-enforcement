# Third-party notices

This repository's plugin (`scripting/ozf_bans.sp`, compiled
`plugins/ozf_bans.smx`, translations, and documentation) is licensed under
Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International;
see [LICENSE.MD](LICENSE.MD). The third-party components below are not
relicensed by this project.

## Bundled web fonts

- Barlow Condensed (weights 600 and 700), IBM Plex Sans, and IBM Plex Mono are bundled under `web/static/fonts/` for the staff web interface. They are distributed under the SIL Open Font License 1.1; the license texts are included alongside the font files as `OFL-BarlowCondensed.txt`, `OFL-IBMPlexSans.txt`, and `OFL-IBMPlexMono.txt`.
- Sources: <https://fonts.google.com/specimen/Barlow+Condensed>, <https://fonts.google.com/specimen/IBM+Plex+Sans>, and <https://fonts.google.com/specimen/IBM+Plex+Mono>.

## Build-time dependencies (not bundled)

### sm-ripext (REST in Pawn)

- Source: <https://github.com/ErikMinekus/sm-ripext>
- Pin: tag `1.3.2`, commit `a607852767015fe358537092eba9f3611fb20b3f`
- License: GNU General Public License v3.0 (GPL-3.0; see the upstream `COPYING` file)
- Usage: the build fetches only the include headers `ripext.inc`,
  `ripext/http.inc`, and `ripext/json.inc` into the ignored build directory
  `build/plugin/ripext` to compile `ozf_bans.sp` against the pinned API. The
  headers are not committed to this repository and are not included in the
  release archive. The complete corresponding source for sm-ripext at the
  pinned commit is available from the upstream repository.

### SourceMod and SourcePawn compiler

- Source: <https://github.com/alliedmodders/sourcemod> (SourceMod 1.12 branch)
- License: GNU General Public License v3.0 (GPL-3.0)
- Usage: `spcomp` and the SourceMod include headers are used at build time
  and are not bundled in the release archive. CI installs SourceMod 1.12 via
  `rumblefrog/setup-sp`; local builds use a SourceMod 1.12 compiler.

## Runtime dependency (installed separately by the server operator)

### rip.ext (SourceMod extension from sm-ripext)

- Source: <https://github.com/ErikMinekus/sm-ripext>
- License: GNU General Public License v3.0 (GPL-3.0)
- Usage: `rip.ext` provides the HTTP and JSON natives used by the plugin at
  runtime. It must be installed in `addons/sourcemod/extensions/` on the game
  server. It is not included in this repository or in the release archive.

## Release archive

The release archive (`ozf_bans.zip`) contains only project files:
`plugins/ozf_bans.smx`, `translations/ozf_bans.phrases.txt`,
`scripting/ozf_bans.sp`, `README.md`, `THIRD-PARTY-NOTICES.md`, and
`LICENSE.MD`. It contains no sm-ripext headers, no SourceMod compiler files,
no `rip.ext` binary, no database configuration, and no credentials.
