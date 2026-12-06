# Theme system and "EliteStream Home M3U": implementation report

Date: 2026-12-06. Branch: `feat/theme-system` (from `main` at `b1caec0`, release 0.3.8).
Source: the owner's brief "EliteStream — Theme System and Alternative Home Layout"; the audit is `docs/THEME-DESIGN-AUDIT.md`. The owner approved the audit's decisions D1–D7 with "go with recommendations".

**Status:**
- Phases B–H are implemented and tested automatically.
- Phase I: the owner tested this branch's build on the TV with the remote on 2026-12-06 and approved it ("its ok i like it"); see §13.
- Nothing is committed, pushed, released or deployed.

## 1. Initial repository and backup verification

- **Repository.**
  - The repository was checked before any work started (see audit §0).
  - `main` was at `b1caec0` (release 0.3.8 plus the Android update). The local `main` was stale at first; it was brought up to date with `git fetch` + `git merge --ff-only origin/main` before the branch was created.
  - The only tracked change at the start was the dev-only file `src/dev/device-selftest.ts`, which is never committed.
  - The owner's protected files were not touched: the WhatsApp image, `docs/EPG-CHANNEL-CENSUS.md`, `docs/evidence/channel-census.json`, `docs/AI-09-C-AUDIT-REPORT.md`, `lv_0_….mp4` and `src/dev/device-*.ts`.
- **Backups.** `sha256sum -c` gives OK for all three Stage 0 archive sets in `screenshelf-backups/`.
- **Memory floor.** `WORK_FLOOR_MB = 150` is unchanged.

## 2. Claude Design import results

- **What was read.** The project "EliteStream Home M3U" was read through the Claude Design MCP. Read in full: the screen, the hero, the card and sidebar components, `m3u-data.js`, `support.js`, and the two logo images.
- **What was not copied.**
  - The design's React preview runtime is not part of the app: Tizen 3 runs ES5 without a framework.
  - Its demo data (the M3U parser, demo channels and metadata) was not copied.
  - The screen was rebuilt with the app's own DOM helper, router, services and stylesheet.
- **Assets.** `es-logo.png` (528×600) and `es-mark.png` (310×320) are kept unchanged in `assets/brand/design/`.
- **Renders.** Three renders of the design are the reference: `docs/evidence/theme-system/design-m3u-home-*.png`.

## 3. Design audit findings

The full audit is in `docs/THEME-DESIGN-AUDIT.md`. The decisions it raised, all approved:

| # | Decision |
|---|---|
| D1 | Hero plot, director and cast come from the existing details request, after the focus rests 0.8 s, one title at a time, cached per session. |
| D2 | "Trending films" becomes "Recently added films": the app has no trend data. |
| D3 | No "featured" live event (no such data). The compact "On TV now" row is used. It comes first, with LIVE, only while the guide has programmes for its channels. |
| D4 | Continue watching is the first row. |
| D5 | The backdrop is the poster, dimmed and **not** blurred: an 80 px blur is too heavy for Tizen 3. |
| D6 | Four themes: Original, Dark, Light, Midnight Gold (id `gold`). |
| D7 | The icon subset was regenerated with `account_circle`, `link`, `key`, `play_circle` (58 glyphs, 9,484 B). |

## 4. Theme architecture

The visual theme and the Home layout are **separate settings**. A theme changes colours only; a layout changes the structure of Home only. Both live in the config override, next to the language:
- `ui.theme` is `original | dark | light | gold`, default `original`;
- `ui.homeLayout` is `original | m3u`, default `original`.

- **Build time** (`scripts/build.mjs`, `src/styles/themes.ts`):
  - For each non-original theme, every rule of the base stylesheet that has colour declarations is copied, with only those declarations. Each copy is scoped under one class: `.ss-theme-<id> …`, or `html.ss-theme-<id>…` for selectors that start with `html`.
  - Every copy gets the same +1 class specificity, so the original cascade order still holds. Playback rules that rely on `transparent` keep working.
  - Colours are transformed per theme in HSL. Neutral and saturated colours are handled separately; dark shadows stay dark in Light.
  - Rules with a solid background and text contrast below 3:1 get white or near-black text.
  - Keyframe steps are skipped.
- **Run time:**
  - The theme is one class on `<html>` (`applyThemeClass`).
  - The few inline colours set from code go through `themeColor()` (icons, poster fallbacks, the M3U Home ground).
  - Changing the theme stores it, swaps the class, and rebuilds Home + Settings the same way a language change does. There is no restart, and focus returns to the chosen row.
- **Layout:** the `'home'` screen factory builds the original Home or the M3U Home from the current setting. Every flow that returns to `'home'` keeps working with either layout.
- **Kept unchanged in every theme:** subtitles and the splash. In Light, the video overlays also keep their colours (player bar, banner, next episode, tracks, number entry, recording badge, video guide, info panels), so they stay readable over video.

## 5. Implemented visual themes

| Theme | Character | Evidence |
|---|---|---|
| Original EliteStream | The existing look, byte-for-byte (no rules added) | `m3u-home-original.png`, `original-home-original.png` |
| Dark | Neutral near-black: the blue tint is removed from greys | `m3u-home-dark.png` |
| Light | Light grounds, dark text; video overlays and subtitles kept | `m3u-films-light.png`, `original-home-light.png`, `settings-switched-to-light.png` |
| Midnight Gold | Warm dark ground; blue/violet accents become gold | `m3u-home-gold.png`, `original-home-gold.png`, `settings-appearance-gold.png` |

`app.css` grows from about 82 KB to 185,570 B: the base rules plus 3 × about 318 scoped colour rules. It is parsed once at start.

## 6. EliteStream Home M3U implementation

`src/screens/home-m3u-screen.ts` (new), styles in `src/styles/home-m3u.css` (new).

- **Rail.** Collapsed at 120 px; opens to 360 px with labels on ◀ or Back. Items:
  - Search
  - Home, Live TV, Films, Series
  - Favourites & history, Profile & playlist, Settings
  - Refresh playlist (at the bottom)

  Items that can't be used are dimmed and skipped, for example without a playlist.
- **Hero** (612 px): the focused title.
  - Top line: title with design sizes 88/76/64 by length, LIVE and quality badges, date and clock.
  - Eyebrow or source line, meta and genre chips.
  - Programme progress (live only, when the guide has the programme).
  - Synopsis (3 lines), cast and director or creators.
  - Two buttons, and a poster or channel-logo tile on the right.
- **Rows**, in this order:
  1. Continue watching
  2. On TV now (first, with LIVE, while the guide has programmes)
  3. Recently added films
  4. Newest series
  5. My List
  6. On TV now (last, when the guide has no programmes)

  Rows slide up as the focus moves down, as in the design.
- **States:**
  - Loading: skeleton and mark.
  - Empty, with no playlist: logo, text, "Add M3U URL" and "Xtream Codes login". Both open the existing Add form, and only when playlist storage is ready.
  - Loaded, and "no rows yet".
- **Remote:**
  - ◀▶▲▼ move.
  - OK opens: films and series open Details; a live card opens the channel in Live TV; Continue resumes.
  - Info opens Details.
  - In the hero, OK runs the focused button.
  - Back from the content opens the rail; Back on the rail asks whether to leave the app (existing dialog).

## 7. Assets integrated

- `scripts/m3u-assets.mjs` (`npm run m3u-assets`) scales the two design PNGs with ffmpeg: the mark to 128×132, the logo to 264×300.
- It writes them as data URIs to `src/components/m3u-assets.ts` (about 118 KB in `app.js`).
- Data URIs are needed because an update package carries only `app.js` and `app.css`.
- Icons come from the bundled Material Symbols subset, extended per D7. Nothing is loaded from the network for the design.

## 8. Functional integration

Everything on the M3U Home is real data that the app already holds. **Nothing is hardcoded and nothing is downloaded for Home.**

| Element | Source |
|---|---|
| Continue watching | `progress.list` (parental-filtered); OK resumes through `resumeEntry` (moved unchanged out of `home-screen.ts`, shared by both layouts) |
| Recently added films / Newest series | The stored catalogue: the provider's "new" categories (`newestCategoryIds`), else the first titles. At most 40 positions are read. The lists appear only once they are stored, i.e. after Films / Series were opened once, as on the original Home. |
| On TV now | `playlists.loadLive` (the shared live cache): favourites, recently watched, then the first non-adult categories, up to 20. Programmes come only from the guide already in memory (`epg.nowNext`). Left out below the 150 MB working floor. |
| My List | `myList.list` (films + series, newest first); the hero button toggles it, with a toast |
| Favourite (live) | `lists.toggleFavourite` |
| Plot / cast / director | `vod.movieDetails` / `seriesDetails` after 0.8 s rest (D1), session-cached |
| Play (film) | `vod-player` at the saved position, through the parental gate |
| Episodes (series) | `vod-details` |
| Rail | `openSection` (Search, Live TV, Films, Series, Settings), Live TV favourites, `playlist-details` (profile), `playlist-details` with `autoRefresh` (refresh) |

Adult titles and channels are left out while the parental lock is on.

## 9. Settings and persistence

- **Settings group.** A new "Theme & appearance" group under Language has:
  - an explanation row ("A visual theme changes colours only. A Home layout changes how the Home screen is arranged.");
  - four theme rows, each with a fixed colour swatch (no screen or catalogue is loaded for the preview);
  - two layout rows.
- **Language.** The strings are in EN, NL, FR, ES and DE.
- **Persistence and fallback:**
  - The values are stored in the config override, and every other stored setting is kept.
  - Missing or invalid values fall back to `original`: the config check reports them and the run-time code normalises them again.
  - Existing installs have no stored value, so they start in Original + Original.
  - A storage failure never stops the change for the session and never throws (tested with a throwing store).
  - The theme is app-wide: switching accounts keeps it.

## 10. Tizen 3 compatibility

- **ES5 and CSS gates.** `npm run compat` (238 files, 0 findings) and the build's ES5 gate pass.
- **CSS.** The generated theme CSS passes the existing Tizen CSS gate: no custom properties, no `gap`, no grid, no `@import`, no remote URLs.
- **Animations.** The M3U Home uses `translateY` with `-webkit-` prefixes and prefixed keyframes for the skeleton.
- **Images.** Posters and logos are CSS backgrounds from `http(s)` URLs only; anything else is refused (`safeUrl`).
- **Sorting.** `Array.sort` is not stable on old WebKit, so ties keep the provider's order explicitly.
- **Android.** The new focusable classes were added to Android's tap targets, so taps work on phones.

## 11. Memory measurements

- **Browser harness, not the TV.** File: `docs/evidence/theme-system/browser-dom-budget.json`.
  - The M3U Home keeps about 240 DOM nodes and at most 11 image backgrounds.
  - While navigating all rows and 15 cards to the right there are at most 9 cards in rows, and the same after going back.
- **Design rules for memory:**
  - Cards exist only in the visible window of a row (7 posters or 4 live cards, plus one).
  - Only the focused row and its two neighbours keep cards and their decoded posters.
  - The live row is not built below the 150 MB working floor.
  - Detail requests wait for the focus to rest.
  - Timers stop on hide and destroy (tested).
- **TV measurement is still open.** Free memory against the 150 MB floor must be measured on the UE50MU6100 during the physical test (§13).

## 12. Automated test results

- **New tests:** `tests/unit/theme-system.test.mjs`, 24 tests. They cover:
  - the themes module: ids and fallback, colour mapping, class handling, selector scoping, generated CSS (colour-only, order, keyframes, contrast, CSS gate, size budget, Light keeps the video banner);
  - the Settings swatches;
  - real start-up: defaults, the Settings rows, a theme applied at once with focus kept and stored for the next start, an invalid stored value falling back, a storage failure, the layout switching both ways with the theme kept;
  - the M3U Home with fake services: helpers, the empty state including the first-start storage check, real rows and data paths, the live row order and memory pressure, remote navigation and every opening flow (resume, Details, player, live channel, My List, favourites), the details request timing, the parental filter, the rail and Back, timer cleanup.
- **Updated tests:**
  - `config.test.mjs`: the default theme is now `original`.
  - `android-touch.test.mjs` passes after the new tap targets were added.
- **Results:**
  - `npm run check`: typecheck OK, compat 0 findings, **899/899 unit tests**, **7/7 build tests**.
  - `npm run build:all`: release build OK, `check:release` OK, Android debug APK built.

## 13. Physical TV test results

- **Install.** On 2026-12-06 the build of this branch was installed on the UE50MU6100 (192.168.1.19) with `npm run tv:install -- release`; the install completed. The owner was given the test steps:
  - Settings → Theme & appearance: each theme and both layouts;
  - the M3U Home rows, rail, Back and opening items;
  - a restart.
- **Owner's verdict** after testing with the remote: "its ok i like it". No problems were reported.
- **Not recorded.** The owner did not report per-item results, and no free-memory reading was taken on the TV during the test (§11).

## 14. Differences from the original Claude Design

| Design | Implementation | Why |
|---|---|---|
| Backdrop blurred 80 px | Dimmed, unblurred poster | D5: Tizen 3 performance |
| "Trending films" | "Recently added films" | D2: no trend data |
| Featured live card 400×300 with "UITGELICHT" | Compact "On TV now" row only | D3: no featured-event data |
| "Load demo playlist" button | Left out | No demo content in the app |
| Demo M3U parser, TMDB-like metadata | The app's own services | Real data only |
| NEW badge on recent titles | Shown only when the provider's "added" date is known | The stored catalogue pages keep no date (`vod-pages.ts`), so in practice the badge rarely appears; it is never guessed |
| NL and AR strings, IBM Plex fonts | The app's i18n (EN/NL/FR/ES/DE) and bundled fonts | No Arabic UI in the app; no extra font download |
| Live row from a featured list | Favourites, recent, then first categories | What the app knows about the user's channels |
| — | My List row added | Uses the existing My List |
| "Refresh M3U" | "Refresh playlist" (opens the playlist page and refreshes) | Works for M3U and Xtream through the existing flow |

## 15. Known limitations

- No free-memory reading was taken on the TV (§11, §13).
- **Films and Series rows.** They appear only after the film and series lists have been stored once: the user opened Films / Series, or a refresh stored them. Home never downloads them.
- **Live programmes.** These show only when the guide is already in memory. Otherwise the live row has no LIVE badge and sits last (D3).
- **Light theme.** It is generated from the original colours; some rarely seen screens may need small manual touches after the TV review.
- **Older installs.** A `ui.theme` value of `dark` or `light` could only come from a manually edited config (the app never offered it). Such an install would now show that theme.

## 16. Release restoration

The TV now runs this branch's build (version 0.3.8, unreleased code), because the owner kept it after testing. Nothing was published. To go back to the published 0.3.8, build `main` and install it with `npm run tv:install -- release`.

## 17. Git status

Branch `feat/theme-system`, nothing committed.

- **Modified:**
  - `package.json`, `scripts/build.mjs`, `src/app/bootstrap.ts`, `src/app/config.ts`, `src/app/platform/android-platform.ts`;
  - `src/components/brand.ts`, `src/fonts/MaterialSymbolsRounded-subset.woff2`;
  - `src/i18n/strings*.ts` (4 files), `src/screens/home-screen.ts`, `src/screens/settings-screen.ts`;
  - `tests/unit/config.test.mjs`.
- **New:**
  - `assets/brand/design/`, `scripts/m3u-assets.mjs`, `src/components/m3u-assets.ts`;
  - `src/screens/home-m3u-screen.ts`, `src/screens/resume-entry.ts`;
  - `src/styles/home-m3u.css`, `src/styles/themes.ts`;
  - `tests/unit/theme-system.test.mjs`;
  - `docs/THEME-DESIGN-AUDIT.md`, this report, `docs/evidence/theme-system/`.
- **Not part of this work:**
  - `src/dev/device-selftest.ts` and the other `src/dev/device-*.ts` files (dev only, never committed);
  - the owner's protected files.
