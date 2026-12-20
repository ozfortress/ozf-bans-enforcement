# Ozfortress Bans Design System — "Match Control"

## 0. Research Log

- Embedded references: shortlisted `dashboard.md`, `linear.app.md`, and `editorial.md`; picked `taste-skill.md` + `dashboard.md` for its data hierarchy and modular information blocks, then adapted it away from glass/cloud styling toward warm paper + ink-rail surfaces so it reads as an Ozfortress competitive operations desk rather than a generic dark SaaS dashboard.
- Dribbble: skipped — no external visual-reference browsing was run; real before captures of every production page were inspected instead (`E:/ozf_bans_enhanced/.omo/evidence/ui-art-pass-2026-12-20/before/`).
- Lazyweb: skipped — the product surface is an existing internal moderation tool with observable real screens, not a greenfield consumer product.
- StyleGallery: read `layout-skill.md`; app shell uses the `fixed-sidenav-shell` primitive on desktop and a collapsible sticky top bar on mobile.
- Imagen drafts: skipped — this is an operational interface; no generated imagery is needed.
- Typography research: bundled OFL webfonts from Google Fonts (Barlow Condensed 600/700, IBM Plex Sans latin variable, IBM Plex Mono 400/500, licenses in `web/static/fonts/`).

## 1. Atmosphere & Identity

A match-day control desk for Ozfortress staff: calm, exact, and ready to act. The page sits on warm paper in light mode and deep arena ink in dark mode, with a dark operations rail that never changes identity between themes. The signature is the **ban-ring mark** (an open ring cut by a diagonal) paired with condensed uppercase display type, small monospace identifiers, and a single ember signal colour used only for primary actions, active navigation, and the brand mark. No decorative glass, glow, gradient mesh, or invented proof.

## 2. Color

### Palette

| Role | Token | Light | Dark | Usage |
|---|---|---|---|---|
| Canvas | `--canvas` | `#f1eee5` | `#0b1117` | Page background |
| Surface | `--surface` | `#fbf9f3` | `#111922` | Cards, tables, panels |
| Surface raised | `--surface-raised` | `#ffffff` | `#16212c` | Inputs, raised controls, active rows |
| Surface muted | `--surface-muted` | `#e8e3d7` | `#1c2834` | Table heads, toggles, inset wells |
| Rail | `--rail` | `#121921` | `#0d131a` | Navigation rail in both themes |
| Rail surface | `--rail-2` | `#1a232d` | `#15202a` | Rail hover/active wash, dividers |
| Ink primary | `--ink` | `#151b22` | `#f0eee7` | Headings, body, table values |
| Ink secondary | `--ink-soft` | `#34404c` | `#c2ccd5` | Support copy, labels on panels |
| Muted | `--muted` | `#5f6b77` | `#8d9ba8` | Metadata, captions, placeholders |
| Line | `--line` | `#d5cec0` | `#263341` | Borders, row rules, dividers |
| Line strong | `--line-strong` | `#b4aa98` | `#3d4f61` | Input borders, stronger separation |
| Brand | `--brand` | `#bd3b1b` | `#ff7045` | Primary actions, links, active nav text |
| Brand hover | `--brand-hover` | `#9d2d13` | `#ff8b68` | Hover/pressed primary |
| Brand ink | `--brand-ink` | `#fffaf6` | `#190d07` | Text on brand fill |
| Brand wash | `--brand-soft` | `rgba(189,59,27,.11)` | `rgba(255,112,69,.14)` | Selected nav/row wash, owner badge |
| Support/teal | `--accent` | `#0c665c` | `#5ac8b7` | Info details, link focus accents |
| Support wash | `--accent-soft` | `#dcefeb` | `rgba(90,200,183,.13)` | Info notices, pills |
| Success | `--ok` | `#196a45` | `#6fdb9a` | Active/confirmed states |
| Success wash | `--ok-soft` | `#ddefe5` | `rgba(111,219,154,.12)` | Success alerts, active pills |
| Warning | `--warn` | `#81520a` | `#f1bd69` | Caution/expired states |
| Warning wash | `--warn-soft` | `#f6ecd4` | `rgba(241,189,105,.13)` | Warning alerts, warning pills |
| Danger | `--danger` | `#a12727` | `#ff8077` | Errors, destructive actions |
| Danger wash | `--danger-soft` | `#f8e1df` | `rgba(255,128,119,.13)` | Error alerts, removal pills |
| Focus | `--focus` | `#1a61c8` | `#82baff` | `:focus-visible` ring only |
| Row hover | `--row-hover` | `#f4f0e6` | `#16202a` | Pointer hover on table rows/nav |

### Rules

- The ember brand colour marks the one primary action, active navigation, and brand mark only. Status colours always pair with a text label and glyph/dot.
- No decorative accent edge stripes or accent outlines; state is carried by tonal washes, text colour, and an icon.
- Both modes are true tokens; the rail is always ink-dark so orientation is constant.

## 3. Typography

### Families

- Display: **Barlow Condensed** 600/700, fallback `"Arial Narrow", sans-serif` — brand wordmark, page titles, section titles, numeric emphasis.
- Body/UI: **IBM Plex Sans** 400/500/600, fallback `system-ui, -apple-system, "Segoe UI", sans-serif` — labels, forms, tables, prose.
- Mono: **IBM Plex Mono** 400/500, fallback `ui-monospace, Consolas, monospace` — IDs, SteamIDs, timestamps, codes. Third family is justified: dense immutable identifiers need tabular alignment.

### Scale

| Level | Size | Weight | Line height | Tracking | Usage |
|---|---|---|---|---|---|
| Landing display | `clamp(3.4rem, 9vw, 6rem)` | 700 | 0.92 | 0.005em | Home hero wordmark |
| Page H1 | `clamp(2.1rem, 4vw, 2.75rem)` | 700 | 1.0 | 0.015em | Page titles, uppercase |
| Section H2 | `1.55rem` (24.8px) | 600 | 1.15 | 0.01em | Panel titles |
| Sub H3 | `1.15rem` (18.4px) | 600 | 1.3 | 0 | Detail groups |
| Body | `0.9375rem` (15px), `1rem` at ≤640px | 400 | 1.55 | 0 | Form values, table cells, copy |
| Small | `0.8125rem` (13px) | 400 | 1.5 | 0 | Help text, table metadata |
| Label/overline | `0.6875rem` (11px) | 600 | 1.35 | 0.1em | Field/table labels, uppercase |
| Mono | `0.78125rem` (12.5px) | 400/500 | 1.5 | 0 | IDs, dates, keys |

Rule: headings and display never exceed `6rem`; body measure is capped at `68ch`; numbers use `font-variant-numeric: tabular-nums`.

## 4. Spacing & Layout

- Base unit 4px. Tokens: `--space-1` 4, `--space-2` 8, `--space-3` 12, `--space-4` 16, `--space-5` 20, `--space-6` 24, `--space-8` 32, `--space-10` 40, `--space-12` 48, `--space-16` 64.
- Radii: `--radius-sm` 4px, `--radius-md` 8px, `--radius-lg` 12px, `--radius-pill` 999px.
- Content max width: `1240px`; page padding desktop `36px 40px 72px`, mobile `18px 16px 48px`.
- Breakpoints: `720px` (shell collapses), `1100px` (wide grids collapse). Use intrinsic `minmax(0,1fr)` and `minmax(min(18rem,100%),1fr)` grids where possible.
- **Layout:** `fixed-sidenav-shell` — desktop grid `264px minmax(0,1fr)`, sticky rail `height:100dvh; overflow:auto`, document owns main scroll. Mobile: rail becomes a sticky top bar; its navigation/footer expand in flow under the bar when toggled; document still owns the single scroll.
- Page headers: title + short factual line + contextual actions; content grouped in panels with `--space-6` gap; filter bars use an intrinsic cluster that wraps before overflow.
- Auth/landing: single `cover`-style canvas owned by document scroll; login uses a 2-column split that collapses to one column at `860px`.

## 5. Components

### Brand mark & wordmark
- **Structure**: inline SVG ban-ring glyph inside a filled ink tile + condensed wordmark `ozfortress` and small `BANS // CONTROL` caption.
- **Variants**: rail (light on dark), auth (larger on paper/ink), favicon.
- **Motion**: none. **Accessibility**: mark `aria-hidden`, wordmark text remains real text.

### App shell
- **Structure**: `div.app-frame` → `aside.rail` (brand, nav toggle, grouped nav, viewer/theme/logout footer) + `main.page` content from pages. Desktop rail sticky; mobile header compact.
- **Navigation**: permission-computed groups (`Moderation`, `People`, `Configure`, `Oversight`); active item gets `aria-current="page"`, brand wash and a small glyph. `data-testid="menu-*"` remains on each permitted nav link.
- **States**: default, hover wash, active, focus-visible ring, collapsed/expanded on mobile.
- **Scroll**: document scroll is the only page scroller; rail scrolls independently only if viewport is shorter than its contents.

### Page header / panel / toolbar
- **Structure**: `header.page-header` with eyebrow/label, `h1`, optional subtitle and `div.page-actions`; content sections use `section.panel` with `h2.panel-title` or semantic `<section>` containing table.
- **Variants**: standard, detail header with back links, empty-panel, disclosure panel (`details` with styled `summary`).
- **Spacing**: panel padding `--space-5` desktop / `--space-4` mobile; gap between panels `--space-6`.

### Buttons
- **Variants**: `.btn-primary` (brand fill, brand-ink text), `.btn-secondary` (surface-raised + border), `.btn-ghost` (transparent, ink), `.btn-danger` (danger fill), `.btn-warning` (warning fill or bordered wash), `.btn-sm` (compact table/action rows).
- **States**: hover/active tonal change, `focus-visible` ring, disabled, stable box during `:active`. Minimum target 44px for primary forms; compact actions 36px high with 12px gap, pointer target padding.
- **Accessibility**: visible labels; icon-only controls have `aria-label` and tooltip/title.

### Form fields
- **Structure**: `label.field` wrapping label text + input/select/textarea; help/error directly under field; fieldsets with `legend.label`.
- **States**: default surface-raised, hover border-strong, focus-visible brand/focus ring, disabled muted, invalid error border; no layout shift on focus.
- **Spacing**: 8px label-to-control, 16px grid gap; form actions aligned trailing or leading per section.

### Alerts
- **Structure**: `p/div.alert.alert-error|success|warning|info` with inline icon + message; optional mono `code` inline.
- **States**: `role=alert` for errors, `role=status` for success. No accent side bar; tinted surface + text + icon.

### Data tables
- **Structure**: `div.table-wrap` (horizontal scroll owner for wide tables only) → `table.data-table` with `thead`, `tbody`, `th scope="col"`; table rules are 1px `--line`; `tbody tr:hover` row wash.
- **Density**: header labels 11px uppercase tracked; cells 13–15px; mono ID/date cells; reason column truncates with title/ellipsis; min-width allows horizontal table scroll on phones while page itself does not scroll sideways.
- **Status badges**: `.status-pill` + `.status-active|expired|removed|permanent` with a dot and text; owner badge `.badge-owner`.
- **Empty/loading**: empty state is a dedicated block with a factual sentence and next action where one exists; form actions show server-provided errors inline.

### Disclosures
- **Structure**: `details.disclosure` → `summary` (styled as a full-width button with plus/minus glyph) → panel content.
- **States**: closed/open; summary hover wash; keyboard native; focus-visible ring.

### Theme switch
- **Structure**: compact icon+text button in rail footer cycling `system → light → dark`; state persisted in `localStorage` under `ozf-theme`; inline boot script sets `data-theme` before paint.
- **Accessibility**: `aria-label="Theme: …"`; actual colour-scheme follows `system` when selected.

## 6. Motion & Interaction

| Type | Duration | Easing | Usage |
|---|---|---|---|
| Micro | 120ms | ease-out | Hover, press, focus |
| Standard | 180ms | ease-in-out | Disclosure/nav expansion tone, theme crossfade |
| Emphasis | 260ms | cubic-bezier(0.16,1,0.3,1) | Auth/page entrance only if reduced-motion off |

Rules: animate only `transform`, `opacity`, `filter`, `background-color`, `border-color`, `color`; no layout-property animation; `prefers-reduced-motion: reduce` removes transforms/transitions and keeps instant state changes. Hover/focus never changes box dimensions. No decorative looping motion.

## 7. Depth & Surfaces

Strategy: **borders + tonal layering**, with one soft card shadow for raised panels (`--shadow-card`) and no glass/blur/glow. Cards sit on `--canvas`, use `--surface` + 1px `--line`, 12px radius; inputs use `--surface-raised`; alerts use semantic wash. Rail uses `--rail` and `--rail-2` layers only.

## 8. Accessibility & System Constraints

- Target WCAG 2.2 AA: body text 4.5:1, large 3:1, control edges/icons 3:1 in both themes; focus-visible 2px ring with 2px offset in `--focus`; all forms have visible labels; status never colour-only.
- Touch targets: primary controls ≥44px; compact row actions ≥36px with padding; icons inside labels.
- Responsive: 390px captures must have no page-level horizontal scroll; wide tables scroll inside `.table-wrap`; auth and login reflow to a single column.
- No React tooling gate (SvelteKit project). No new runtime dependencies added for fonts/icons; icons are custom inline SVG.
- Browser surfaces themed via `color-scheme` and CSS custom properties; scrollbars/selection use palette tokens.

## 9. Gap Ledger (Before → Target)

| ID | Screen / state | Gap in before baseline | Principle or rule broken | Fix | Proof |
|---|---|---|---|---|---|
| G1 | Global | Default Svelte favicon, no brand mark/wordmark, typography defaults to browser/sans stack | F4, B6 | Add ban-ring mark/favicon, bundled display/body/mono faces, tokens | Before/after home/login captures |
| G2 | App header/nav | Admin is a raw bulleted link list; no persistent orientation or mobile nav | B4, A8, F3 | Permission-aware rail shell with grouped nav, active state, mobile toggle | Captures at 1440/390 |
| G3 | All pages | Flat white browser-default tables/forms/buttons; no panel hierarchy | E1, F2, B5 | Tokenized paper/ink surfaces, panels, buttons, fields, alerts | Captures both themes |
| G4 | Lists | Status is raw text; IDs/dates not aligned; reason cells clip without design | E3, C2, F8 | Status pills with dot+label, mono IDs/timestamps, truncated reason cells, table wrappers | List captures + DOM check |
| G5 | Forms | Inputs lack consistent hover/focus/error treatment and form sections are unframed | H5, E2 | Field/panel components; focus-visible ring; inline alerts beside forms | Focus/error captures |
| G6 | Auth/home | Bare centered text blocks; no clear primary action hierarchy | B1, B3, B7 | Match Control landing with one primary login action; split login card; responsive auth | Before/after captures |
| G7 | Theme | Light-only default palette; no system/dark behavior | E1, E6 | CSS token themes + persisted system/light/dark switch | Light/dark pairs at 390/1440 |
| G8 | Details | Every action is same visual weight (save/delete/unban/reapply) | B1, B2 | Primary/secondary/warning/danger button variants and grouped action panels | Detail captures |
| G9 | Mobile | Wide tables/duplicated nav links break orientation at 390 | A9, D4, A12 | Rail collapses to top bar; table wrappers own horizontal scroll; stack headers | 390 captures and overflow probe |
| G10 | Empty/error states | Empty states are bare sentences; alerts are unstyled rules | H1, C6 | `.empty-state` and icon+wash alerts retaining exact messages/test ids | Empty/error captures |


## 10. Verification & Decisions

- **Rendered evidence:** 54 fresh captures in `E:/ozf_bans_enhanced/.omo/evidence/ui-art-pass-2026-12-20/after/` covering home, login, login error, lost password, account, admin overview, bans + create-open + detail, comms + detail, reasons, settings, discord, admins, groups, audit, and owner at 1440 and 390 in light and dark, plus mobile nav open. Before set: `.../before/`.
- **Browser checks:** zero console/page errors; zero page-level horizontal overflow at 390 and 320; theme switch cycles system → light → dark → system and persists `ozf-theme`; mobile nav toggles from hidden to visible; reduced-motion sets transition/animation duration to 0.01 ms; pointer/touch target probe found no targets under 24 px (ID table links are 32 px desktop, 44 px mobile).
- **Contrast decisions:** body muted text is 5.17:1 on light surface and 6.23:1 on dark surface; brand ink on brand fill is 5.32:1 light / 6.95:1 dark; control borders were raised from 2.3:1 to 3.7:1 light and 1.9:1 to 3.55:1 dark so input and select edges meet 3:1.
- **Draft guard:** `check-draft-guard.ts` over 44 files: clean (no accent stripes, scaffold copy, emoji icons, or vanity tiles).
- **Detect lint:** source pass reports one advisory — `codex-grid-background` on `.public-frame`. Accepted: the two-axis grid is the match-control mat backdrop, applied only to public/auth pages and never behind dense admin tables; it is a deliberate identity carrier, not decoration on content surfaces. Rendered detect CLI could not launch `Bun.WebView` on this Windows host; equivalent rendered checks are covered by the Playwright matrix and probes above.
- **Gap ledger:** G1-G10 closed by the after captures and probes above; no outstanding accessibility or layout defects recorded.
- **Font licenses:** bundled OFL texts live beside the woff2 files in `web/static/fonts/` and are referenced in `THIRD-PARTY-NOTICES.md`.


## 11. Quiet Public Surfaces & API Promotion (2026-12-20 revision)

This revision supersedes the promotional landing/auth descriptions in §1 and §5.

- **Tone:** removed the oversized landing hero, slogan board, split dark auth stage, and feature-card advertising feel. Public pages use plain warm canvas, a compact shared header/footer, modest condensed page titles (`clamp(2rem, 4vw, 2.5rem)`), factual copy, and one primary action per block. Staff page titles were reduced to `clamp(1.9rem, 3.4vw, 2.35rem)`, section titles to `1.35rem`, the rail narrowed to 248px, and dashboard module tiles replaced with compact one-line workspace links.
- **Public shell:** `PublicShell.svelte` renders brand lockup, `Ban list`, `API`, and `Staff login` navigation, `<main class="site-main">`, and a quiet utility footer on `/`, `/bans`, `/api`, `/login`, `/lost-password`, and `/logout`. Public nav has a tonal active state; no marketing panel is used.
- **Public API promotion:** `/` features the `GET /api/v1/bans/check` endpoint, query selectors, and a primary `API documentation` link. `/api` is anonymous and documents the frozen v1 contract, accepted `steamid`/`ip` forms, synthetic request/response examples, rate limit and cache values from effective settings, stable errors, `/openapi.json`, and plugin use. `public.e2e.ts` asserts anonymous access and endpoint visibility.
- **Public ban list:** `/bans` renders active bans only (removed/expired excluded) with search by player name, SteamID, or reason, 25-row pagination, and columns Ban, Player, Target, Reason, Banned, Ends. `PublicBanRow` contains only an allowlisted DTO; moderator columns, admin IP, player IP, removal metadata, and stored IP data are never selected into page/hydration data. IP-target rows show `IP withheld`; IPv4/IPv6 literals embedded in player names or reasons are replaced with `[IP withheld]`; valid IP-address searches intentionally return no matches. E2E covers HTML/hydration leak checks, active-only filtering, redaction, IP search rejection, and API page promotion.
- **Evidence:** `web/tests/unit/public-bans.test.ts` covers redaction and identifier preservation; `web/tests/e2e/public.e2e.ts` covers anonymous routes, active filtering, privacy, IP search, and API docs.

| ID | Screen / state | Gap | Rule | Fix | Proof |
|---|---|---|---|---|---|
| G11 | Public discovery | No public ban list or API docs page; only JSON endpoint existed | U1, U4 | Add `/bans`, `/api`, shared PublicShell nav, home API promotion | `public.e2e.ts`; live `/bans` and `/api` 200 |
| G12 | Public privacy | Public ban data could leak admin/IP details and IP searches acted as an oracle | L2, F6 | DTO allowlist, no admin/IP columns, IP-literal redaction in text, `IP withheld` target, IP search rejection | Unit redaction tests, E2E HTML/hydration leak assertions |
| G13 | Promo tone | Oversized hero, split campaign auth stage, large dashboard promo cards | U1, U3, A1 | Compact public header/footer, plain auth cards, smaller title scale, compact workspace links | Fresh light/dark 1440/390 captures |
