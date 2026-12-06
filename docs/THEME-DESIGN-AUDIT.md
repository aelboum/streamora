# Theme system and "EliteStream Home M3U": design audit (Phase A)

Date: 2026-12-06. Status: audit only. Nothing has been implemented, committed or pushed.
Source: the owner's brief "EliteStream — Theme System and Alternative Home Layout".

## 0. Pre-checks

- **Repository.**
  - The working branch is `fix/android-update`, already merged; `main` is at `b1caec0` (release 0.3.8 plus the Android update).
  - The only tracked change is `src/dev/device-selftest.ts`, a dev-only file that is never committed. All other untracked files are the owner's protected files and the dev suites.
  - The work will start on a new branch from `main`.
- **Backups.**
  - `sha256sum -c` gives **OK** for all three Stage 0 archive sets in `C:\Users\imran\Documents\screenshelf-backups\`: `…20261125-183600`, `…20261125-225600` and `…20261126-081137`.
  - Newer release copies sit next to them (`production-0.2.0` … `production-0.3.6`).
- **Stage reports.**
  - Stage 10, 11 and 14 date from 2026-11-25/26, on branch `stages-6.1-to-11` with staged, uncommitted work.
  - **The repository has moved on since then, as intended.** That work was committed long ago, followed by releases 0.3.0 to 0.3.8; see `docs/RELEASE-*.md`.
  - The difference is history, not unexplained drift. The screens, router, category management and settings described in those reports still exist and are the base for this work.
- **Memory floor.** `WORK_FLOOR_MB = 150` (`src/app/memory-policy.ts:12`); it stays unchanged.

## 1. Imported project

The design was read with the Claude Design MCP (`claude_design`, project `b0825867-…`) on 2026-12-06. Every file listed below was read in full. `support.js` (1,915 lines) was read in full by a sub-agent.

| File | Size | Role |
|---|---|---|
| `EliteStream Home M3U.dc.html` | 30,928 B | The screen: layout, states (loading / empty / loaded), NL+AR strings, key handling, row building |
| `ESHeroBanner.dc.html` | 7,771 B | Hero component (title, badges, meta, synopsis, cast, buttons, poster / logo art / live tile) |
| `ESMediaCard.dc.html` | 7,160 B | Three card kinds: poster 200×300, live 400×300, compact live 340×120 |
| `ESSidebar.dc.html` | 3,989 B | Left rail: 120 px collapsed, 360 px expanded on focus |
| `m3u-data.js` | 17,149 B | Demo M3U, an M3U parser, an Xtream mapper and demo metadata (EPG / TMDB-like) |
| `support.js` | 69,150 B | "dc-runtime": the design tool's preview runtime on React 18.3.1 |
| `assets/img/es-logo.png` | 159,251 B | 528×600 RGBA: mark plus "ELITE STREAM PLAYER" wordmark |
| `assets/img/es-mark.png` | 87,512 B | 310×320 RGBA: mark only |

The project also holds older design files (Home v2, Screens P1/P2, States, Design System, Handover), demo posters, channel logos and uploads. They are not part of this brief and were not used.

Visual evidence: `docs/evidence/theme-system/design-m3u-home-loaded.png`, `…-movies-row.png` and `…-sidebar-open.png`, rendered with the project's own preview.

## 2. Design breakdown

The canvas is 1920×1080, scaled to fit the window. The background is `#080C18`, with two radial glows (`#22214F` top right, `#0E2D45` bottom left). The focused item's poster is drawn as a backdrop, blurred 80 px and at 50% opacity, with a left-to-right and bottom shade over it. The text colour is `#EEF2F8`.

1. **Structure.**
   - A fixed left rail (120 px) runs the full height.
   - The content area: a hero (612 px high), then vertical rows starting at y=612.
   - Rows slide up as focus moves down: `translateY`, 0.28 s.
2. **Navigation hierarchy.** The rail has these items:
   - Search
   - a divider
   - Home, Live TV, Films, Series, Favourites & history, Profile & playlist, Settings
   - at the bottom: "Refresh M3U" ("Reload the playlist")
3. **Header and logo.**
   - The mark (64×66) sits at the top of the rail. When the rail expands, "ELITE" and "STREAM PLAYER" appear beside it.
   - The hero's top line holds the title (88/76/64 px Barlow Condensed 700, by length), the LIVE and quality badges, and the date and clock on the right ("zo. 6 dec. 13:52", 32 px).
4. **Main content.** Three rows:
   - "Nu op tv": live channels with the current programme;
   - "Trending films";
   - "Nieuwste series".

   The live row comes first when a featured live event exists; otherwise it comes last as a compact row. Each row header shows the title (36 px condensed 700), an optional pulsing LIVE badge and a count ("13 titels", "6 zenders").
5. **Posters and cards.**
   - Poster card: 200×300 image, radius 14, quality badge (FHD/4K/8K, gold for 8K), "NIEUW" gradient badge, then title (22 px) and sub-line (year · ★ rating, or S·A).
   - Without an image: a gradient tile with a type icon and the title in capitals.
   - Live card: 400×300 with a white logo plate, LIVE and "UITGELICHT" badges, "channel · group", programme (34 px condensed, 2 lines), times, "nog N min" and a red progress bar.
   - Compact live card: 340×120.
6. **Buttons.**
   - Two pill buttons in the hero, 68 px high: "Afspelen" / "Kijk live" and "Mijn lijst" / "In mijn lijst".
   - On the empty screen: "Add M3U URL", "Xtream Codes login" and "Load demo playlist".
7. **Typography.**
   - Barlow 400–700 for body text; Barlow Condensed 500–700 for titles.
   - IBM Plex Mono for small technical lines; IBM Plex Sans Arabic for RTL.
   - Material Symbols Rounded for icons.
8. **Colours.**
   - Accent `#2E9BFF`, link `#7FC1FF`, live red `#E5484D`.
   - Secondary text `#C3CAD7`, `#A9B2C3`, `#8A93A6`, `#6F7890`.
   - Surfaces `#111829`, `#141B2C`, `#1A2236`.
   - Gradient `#2E9BFF → #C04BEF / #D94BF2` for the "new" and "featured" badges and the demo button.
9. **Spacing.**
   - Content inset: 72 px left and 96 px right; hero top 44 px.
   - Card gap 24 px, row gap 36 px, row header to cards 18 px.
   - Synopsis max width 1,000 px, 3 lines.
10. **Focus.**
    - Card: scale 1.08, a 4 px white ring and a deep shadow.
    - Button: white background with dark text, scale 1.06 and a blue 4 px glow.
    - Rail item: white pill with dark text, scale 1.04.
    - The focused card's title turns white.
11. **Hover.** Mouse enter moves the focus there; click activates. This matters only for the browser preview.
12. **Animation.**
    - Transform transitions: 0.14–0.28 s.
    - Pulsing skeletons (`es-pulse`, 1.4 s) and a blinking LIVE dot (1.6 s).
    - Rail width: 0.2 s.
13. **Size.** Fixed at 1920×1080, scaled with `transform: scale()` and letterboxed. An RTL mirror is included for Arabic.
14. **Assets.** `es-logo.png` and `es-mark.png`. All posters, channel logos and demo texts are demo-only.
15. **Dependencies.**
    - Google Fonts over the network.
    - `support.js` loads React and ReactDOM 18.3.1 from unpkg, compiles the page logic with `new Function`, and posts messages to the design editor.
    - `m3u-data.js` is loaded with a dynamic `import()`.

## 3. Visual versus functional

| Design element | In the app today | Plan |
|---|---|---|
| Left rail with 9 items | `createRail` exists in the section screens; Home has none | Build the M3U rail. Search, Live TV, Films, Series, Settings and Home map to `openSection`. "Favourites & history" maps to favourites (`live-tv` start `fav`) or My List; "Profile & playlist" to the playlists screen; "Refresh M3U" to the existing playlist refresh. |
| Hero for the focused item | No hero on Home | New. Fields from stored data: name, poster, year, rating, genre (series), cast (series list). Plot, director and backdrop need a details request (see decision D1). |
| "Nu op tv" row | No live row on Home | Channels: favourites first, otherwise recently watched, otherwise the first channels of the first visible category. Current programme from `epg.nowNext()` (in memory; only when the guide is loaded). No "featured event" data exists, so "UITGELICHT" stays off (D3). |
| "Trending films" | No trending data | The provider has no trending list. Proposal: "Recently added", sorted by `added` (D2). |
| "Nieuwste series" | Series list has `added` | Sort by `added`. The "NIEUW" badge for items added in the last 7 days. |
| Continue watching | Row on Home today | Not in the design. Proposal: keep it as the first row when present, styled as poster cards with progress (D4). |
| My List | Exists (`my-list.ts`) | The hero's "Mijn lijst" button uses the existing My List. |
| Quality badge FHD/4K/8K | No field | Taken only from the title or category name ("4K", "UHD", "FHD") when present; otherwise no badge. |
| Ratings, year | Stored | Shown as in the design. |
| Clock and date | Home header has one | Same source and format, using the app's language. |
| Loading skeleton | Home shows counts at once | Shown only while the stored catalogue is read. |
| Empty state (no playlist) | Root is `diagnostics` / add playlist | "Add M3U URL" and "Xtream login" open the existing `playlist-form`. **"Load demo playlist" is dropped**: no demo content is allowed. |
| Toasts | Exist in the app | Reuse. |
| Arabic / RTL | App languages: en, nl, fr, es, de | Not in scope; no Arabic font is bundled. Documented, not built. |

## 4. Differences from the current Home

The current Home (`src/screens/home-screen.ts`, 579 lines) has:
- a header with the logo, clock and account chip;
- three large tiles (Live, Movies, Series) with poster collages, plus Settings and Add;
- an optional Continue-watching row (4 visible of at most 10);
- a bottom bar (Home / Search / Favourites / TV).

The M3U layout replaces this with a rail, a hero that follows focus, and horizontal content rows. Its focus moves between three zones: rail, hero buttons and rows. The original Home stays unchanged and remains the default.

## 5. Tizen 3 compatibility

| Concern | Design uses | Tizen 3 (WebKit 538, ES5) | Plan |
|---|---|---|---|
| Runtime | React 18 + `support.js` (`?.`, `??`, classes, `new Function`, CDN) | Will not parse or run | Not used. The screen is hand-written in the app's ES5 TypeScript DOM style, like `home-screen.ts`. |
| CSS variables | none | `var()` fails on the TV (PROBE-REPORT §115); the build rejects them | Themes are built at build time (§6). |
| Flex `gap` | everywhere | Not supported (Safari 14.1+) | Margins. |
| Logical properties (`inset`, `inset-inline-*`, `padding-inline-start`) | everywhere | Not supported | `top/left/right/bottom`, `padding-left`. |
| `filter: blur(80px)` on a 2160×900 backdrop | hero background | Very costly on this GPU and memory | Replaced: the poster is drawn small and stretched under a dark gradient, with no blur. Or a tint colour only (D5). |
| `-webkit-line-clamp` | synopsis, programme | Supported (`-webkit-box`) | Keep. |
| `text-wrap: pretty/balance` | titles | Ignored | Harmless; dropped. |
| `object-fit` | images | Supported | Keep (or background images, as the app does now). |
| Google Fonts | Barlow, Barlow Condensed, IBM Plex Mono, IBM Plex Sans Arabic, Material Symbols | No network fonts | Barlow 400–700 and Barlow Condensed 500–700 are already bundled. IBM Plex Mono is replaced with Barlow (no new font). Arabic is not needed. |
| Icons | `search, home, live_tv, movie, video_library, favorite, account_circle, settings, sync, play_arrow, add, check, link, key, play_circle` | Subset has 54 glyphs; `account_circle`, `link`, `key` and `play_circle` are missing | Regenerate the subset with those 4 glyphs (about +1 KB), using the documented procedure in `src/components/brand.ts`. |
| Many posters at once | all row items rendered | Memory | Render only the visible window of each row plus 2, as Home does now. Images load as cards enter the window. |
| Pulsing and blinking animations | skeletons, LIVE dot | Cheap opacity animations, but always running | The LIVE dot blinks only in the focused row. Skeletons appear only while loading. |
| `transform: scale()` letterbox | fit to window | The TV is 1920×1080 | Not needed. The app already lays out at 1920×1080. |

## 6. Recommended architecture

### 6.1 Visual themes (build-time, no CSS variables)

- `src/styles/tokens.ts` already feeds every `{{color.*}}` placeholder at build time. The plan:
  - make it a set of named palettes: `original` (today's values), `dark`, `light` and one distinct extra theme;
  - have the build emit, after the normal CSS, one scoped block per non-original theme. The block repeats only the colour-bearing declarations of each rule (tokens, hex and `rgba`), in the same order, prefixed with `html.ss-theme-<id>`.
- Every themed rule gains the same one-class specificity, so the order of rules inside the block (normal, then focused) is preserved. Including the colours that are still hard-coded keeps focus states correct.
- Remaining hard-coded colours (about 27 hex and 48 `rgba` values in CSS, plus about 18 in TS such as `rail.ts`, `createIcon(... '#…')` and `home-screen.ts`) move into tokens first, so each theme can change them.
- At run time the theme is a class on `<html>`: switching costs one class change, with no reload and no rebuild of screens.
- The cost is CSS size, about +25–40 KB per theme (to be measured). There is no run-time JS cost.
- `config.ui.theme` already exists (`'dark' | 'light'`, unused). It becomes `'original' | 'dark' | 'light' | '<extra>'`, default `'original'`; an invalid value falls back to `'original'`.

### 6.2 Home layout (screen choice at registration)

- `bootstrap.ts:947` registers `'home'`. A new `config.ui.homeLayout: 'original' | 'm3u'` (default `'original'`) chooses between `createHomeScreen` and a new `createHomeM3uScreen` behind the same `'home'` name. All flows that `resetTo('home')` keep working.
- Switching layout reuses the language-change pattern (`resetTo('home'); push('settings')`, bootstrap.ts:633). It needs no app restart, and the account, playlist and player state are untouched.
- The new screen uses only existing services: `vod.load/view` (stored catalogue), `progress`, `myList`, `playlists`, `epg.nowNext`, `openSection`, `vod-details` and `vod-player`, and the live player flow. It adds no new loading system.
- New files:
  - `src/screens/home-m3u-screen.ts`
  - `src/components/m3u-rail.ts`
  - `src/components/m3u-card.ts` (or similar)
  - `src/styles/home-m3u.css`
  - `assets/brand/es-logo.png` and `es-mark.png`, if they differ from the current brand PNGs; otherwise the existing `brand-assets.ts` data URIs.

### 6.3 Settings and persistence

- A new "Theme & appearance" group in `settings-screen.ts` with two rows, "Visual theme" and "Home layout", and one line explaining the difference.
- Both are stored app-wide in the existing `'config'` KV override (`saveConfigOverride`), like the language. They are not stored per account, because they are interface preferences. Changing accounts does not touch them.
- A storage error keeps the current choice in memory and never throws.
- A preview: a small static swatch per theme (CSS only). There is no live preview of the M3U Home, so the catalogue is never loaded for it.

## 7. Decisions needed from the owner before Phase B

- **D1 – Hero details.** Plot, director and backdrop are not stored. They come from one Xtream `get_vod_info` / `get_series_info` request per title.
  - **Option a:** fetch them only when the focus has rested about 0.8 s, one request at a time, cached for the session. This is what the details screen already does.
  - **Option b:** show stored fields only (title, year, rating, genre, cast for series) and no plot.
  - The brief says not to download extra catalogue data. Option a is per title on demand, not a catalogue download. Recommended: **a**.
- **D2 – "Trending films".** The provider has no trending data. Recommended: rename the row "Recently added" and sort it by date added.
- **D3 – "Featured" live event.** No source exists for it. Recommended: the live row is always the compact "Nu op tv" row, and the LIVE-first order is used only when the guide has a programme for the shown channels.
- **D4 – Continue watching.** It is not in the design but is used daily. Recommended: show it as the first row when present.
- **D5 – Blurred backdrop.** Recommended: a stretched, dimmed poster without blur, or only the poster's tint, after a memory and speed check on the TV.
- **D6 – Extra theme.** Recommended:
  - **"Midnight Gold"**: a near-black warm background, gold accent and amber focus. Clearly different from Original (navy and blue) and Dark (neutral grey and blue).
  - **Light**: a light grey background with dark text and blue focus, checked for TV contrast.
- **D7 – Icon font.** Add the 4 missing glyphs (`account_circle`, `link`, `key`, `play_circle`) to the bundled subset. The font is downloaded once at development time from Google Fonts; the result stays bundled, with no network use at run time.

## 8. Risks

- CSS size grows with each theme; this will be measured, and themes can be built per file if needed.
- The hero updates on every focus move. It is debounced (about 120 ms for text, about 0.8 s for the details request) so ▶ ▶ ▶ stays smooth.
- Posters in 3 to 4 rows plus the hero: the number in DOM is capped (visible + 2 per row) and memory is checked against the 150 MB floor on the TV.
- Physical TV verification needs the owner with the remote. Automated or simulated key events are not counted as physical verification.
