# Accent-insensitive search

**Date:** 2026-11-29.

**Branch:** `feat/ai-09-natural-language-search`. The baseline is `7a3af70` (live search as you type, running on the TV).

**Status:** not committed, not installed. This waits for the owner's review.

## 1. Audit findings

### Search entry points and where they compare text

| Entry point | Matching code | Before |
|---|---|---|
| Main Search: channels | `ChannelIndex.search` (`src/content/channel-index.ts`) | `toLowerCase` + `indexOf`, accent-sensitive |
| Main Search: movies and series | `VodView.search` (`src/content/vod-pages.ts`), stored name pages | stored names already lower-case; query `toLowerCase`; accent-sensitive. The optional `fold` (AI-09-C1) was used only by the planner |
| Movies, Series (section Search) | `VodView.search` via `vod-browse-screen.ts` | same as above |
| Live TV (section Search) | `ChannelIndex.search` via `live-tv-screen.ts` | same as the channels row above |
| "Find a category" (Movies, Series, Live TV) | `matchCategories` (`src/screens/find-category-sheet.ts`) | `toLowerCase` + `indexOf`, accent-sensitive |

### Other text comparisons (left unchanged on purpose)

| Comparison | Why it stays |
|---|---|
| Recent-search de-duplication (`search-screen.ts`) | Distinguishing "cafe" from "café" in the history is harmless |
| Track-sheet labels | Not search |
| Category sorting (`vod-sort.ts`) | Ordering, not matching; the request was about matching |
| The planner's own folding (`search-planner.ts`) | Already accent-insensitive; AI architecture not touched |

### Platform

- **Tizen 3.0 (WebKit 538):**
  - there is **no `String.prototype.normalize`**;
  - `toLowerCase` handles Latin capitals with accents (`É` → `é`);
  - `String.replace` with a callback is available (ES3).
  - The build targets ES5. The compat check passes: 178 files, 0 findings.
- **Unicode issues:**
  1. **Decomposed accents** (`e` + U+0301) can come from some providers. Without `normalize` the code removes combining marks U+0300–U+036F instead.
  2. **Multi-letter folds** (`ß` → `ss`, `œ` → `oe`) change the length. That is harmless here, because matching is substring-only and positions are not used.
  3. **Turkish `İ`:** it lowercases to `i` + U+0307, and the combining mark is then removed.
  4. **Non-Latin scripts** (Arabic, Cyrillic, Greek) are left unchanged.

### Shared helper

`foldAccents` in `src/content/epg-fallback.ts` already holds the Latin accent table, and the parser and planner use it.

- It belongs to the EPG matching. Extending the table there would change guide matching, which is out of scope.
- So the new helper reuses it unchanged and keeps a few extra letters locally (`ğ ĝ ĥ ĵ ŝ ŭ ẽ ĩ ũ ỳ ŷ`).

## 2. Files changed

| File | Change |
|---|---|
| `src/content/search-text.ts` (new, 31 lines) | `searchKey(s)`: lower case, combining marks removed, Latin accents folded through `foldAccents` plus a few extras. ASCII text returns right after `toLowerCase`. `hasNonAscii(s)` is a cheap pre-check. |
| `src/content/channel-index.ts` (+5/−3) | The search name table and the query go through `searchKey`. The channel-number prefix rule is unchanged. |
| `src/content/vod-pages.ts` (+12/−6) | The query goes through `searchKey`. A name page is folded only if its text has a non-ASCII character (one native regex scan), and only the names with one are folded. The optional `fold` parameter is still honoured; the planner passes it. The stored pages and format are unchanged. |
| `src/screens/find-category-sheet.ts` (+5/−3) | `matchCategories` compares `searchKey` forms. |
| `tests/unit/accent-search.test.mjs` (new, 5 tests) | See §4. |
| `tests/unit/vod-ui.test.mjs` (+28) | Movies and Series entry points, through the real screens and the fake provider. |
| `tests/unit/live-ui.test.mjs` (+37) | Live TV entry point, through the real screen and an M3U with accented channel names. |
| `tests/unit/ai09c1-search-planner.test.mjs` (+3/−2) | One assertion expected the old accent-sensitive title search. It now expects the new behaviour. |

## 3. Implementation details

- **Comparison only.** Displayed titles, stored name pages, the catalogue format and channel names are unchanged. Tests check that titles are shown as stored, for example "Amélie ✨ 🇫🇷" and "Café TV".
- **Both directions.** The query and the names are folded the same way:
  - `amelie` and `Amélie` match;
  - `café` and `Cafe Express` match;
  - `CAFE` and `Café TV` match.
- **Unchanged behaviour:**
  - prefix-first ordering (titles starting with the query come before titles that only contain it);
  - substring ("contains") matching;
  - multi-word AND;
  - the result caps;
  - the channel-number prefix;
  - cancellation while typing.
- **No catalogue preprocessing:**
  - folding happens during the existing name-page scan, one page at a time, and only for names with non-ASCII characters;
  - the channel name table was already built once on the first search; it now stores the folded form instead of the lower-case form.

## 4. Test results (PC, 2026-11-29)

| Check | Result |
|---|---|
| `npm test` | **609 / 609 pass** (7 new tests, 1 updated assertion) |
| `npm run test:build` | 7 / 7 pass |
| `npm run typecheck` | clean |
| `npm run compat` | 178 files, 0 findings |
| `npm run build:all` | release OK (`app.js` 846,306 B), release-check OK, APK `dist/android/EliteStream-0.3.5-beta.1-debug.apk` OK |

**Covered:**
- **Required examples:** `amelie` → `Amélie`, `cafe` → `Café`, `munchen` → `München`.
- **Case:** upper and lower case (`AMELIE`, `CAFE`, `AMÉLIE`).
- **Direction:** an accented query against unaccented titles (`café` → `Cafe Express`, `télé` → `TELE MAROC`).
- **Match types:** partial matches (`meli`, `unch`); exact and plain ASCII searches unchanged (`Arte`, `the long night`, `news`); the channel-number prefix.
- **Special forms:** a decomposed accent, `ß`, `ğ`, `œ`; Arabic and emoji unchanged.
- **Find a category:** `comedie` → `Comédie – Français`.

**Entry points:**

| Entry point | How it is tested | Example |
|---|---|---|
| Main Search | real `VodView` and `ChannelIndex` | `amelie`, `CAFE`, `bebe` |
| Movies | real screen | `amelie`, `AMÉLIE`, `long night` |
| Series | real screen | `bebe` → `Bébé & Co 🧸` |
| Live TV | real screen | `cafe`, `munchen`, `news` |

## 5. Performance

These are PC measurements (Node 24, desktop CPU), not TV numbers. Both trees ran the same synthetic catalogue: 108,727 movie titles (≈ 8 % with accents) and 21,991 channels (≈ 7 % accented). The script is `scratchpad/accent-bench.mjs`, run on a clone of `7a3af70` and on the working tree.

| Metric (median) | Baseline `7a3af70` | New |
|---|---|---|
| Movies: full scan, no hit (`zzqx`) | 18.88 ms | 22.15 ms (+3.3 ms) |
| Movies: prefix `mov` (stops on the first page) | 1.04 ms | 1.77 ms |
| Movies: `amelie` | 15.86 ms, **0 hits** | 1.88 ms, **40 hits** (cap reached on page 1) |
| Channels: first search (name table build, 21,991 names) | 10.24 ms | 10.35 ms |
| Channels: `tele` | 0.42 ms, **0 hits** | 0.07 ms, **200 hits** (cap) |

**TV expectation (estimate, not measured):**
- On the TV a full no-hit scan is I/O- and decode-bound, at 2.8–3.6 s (measured 2026-11-28, dev 0.3.5).
- The added in-memory work (≈ 3 ms on the PC; perhaps 30–100 ms on the TV) is ≈ 1–3 % of that. This depends on how many titles in the real catalogue contain accents.
- Live typing stays responsive: each new key still cancels the running scan before the next page.
- **A TV measurement needs an install approval.**

## 6. Remaining limitations

- **Script coverage:**
  - letters outside the shared table and the extras are not folded (for example Vietnamese tone marks beyond `ẽ ĩ ũ ỳ`, `đ` is in the table);
  - Greek and Cyrillic accents are not folded;
  - Arabic diacritics (harakat) are not removed.
- **Not normalised:** typographic punctuation (`’` vs `'`) and ligatures other than `œ æ ß`.
- **Not done on purpose:**
  - the recent-searches list still keeps "cafe" and "café" as two entries;
  - sorting is not accent-aware.
- **Live keyboard:** the docked keyboard has no accent keys. With this change none are needed to find accented titles.
- **Not measured on the TV:** the TV still runs `7a3af70` (accent-sensitive).
- **Noticed while testing, not changed:** in `live-ui`, appending entries to the shared `provider-extended.m3u` fixture made the first appended channel missing from the visible list. A small dedicated M3U was used instead. Whether this is a fixture effect (for example category or duplicate handling) or an import issue was not investigated, because it is outside this task.

## 7. Working tree

Modified or new files are only those listed in §2. The following are untouched and stay untracked:
- `docs/AI-09-C-AUDIT-REPORT.md`;
- the WhatsApp screenshot;
- `docs/EPG-CHANNEL-CENSUS.md`;
- `docs/evidence/channel-census.json`.

No commit, push, install, Cloudflare or EPG change was made.
