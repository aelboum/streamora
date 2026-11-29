# AI-09-C1 — Request row, guide row, accent folding, filters, actor note

Date: 2026-11-29. Branch `feat/ai-09-natural-language-search`, base `a79429f`. This follows `docs/AI-09-C-AUDIT-REPORT.md` §10 (AI-09-C1).

Committed locally only (signed commit `feat(ai): add local natural-language catalogue search`, see §9). Nothing has been pushed, merged, released or deployed. The C1 build has **not** been installed on the TV; the TV stays on the C8-C3 release build.

## 1. Summary

| # | Feature (plan rank) | State |
|---|---|---|
| 1 | "Matches for your request" row, only for queries with filters (`hasFilters`) | done, PC-tested |
| 2 | Local guide row for now / tonight / tomorrow, with "N of M channels have a guide" and "guide runs until HH:MM" | done, PC-tested |
| 3 | Accent-insensitive matching, **in the request row only** | done, PC-tested |
| 4 | Year / rating filters (and newest / rating sort) on category or title candidates | done, PC-tested |
| 5 | Actor note ("Searching by actor needs AI …") and the ordinary title search on the typed query | done, PC-tested |

The existing title rows (Channels / Movies / Series) keep exactly the same code path, inputs, limits and order. The new rows are added **after** them.

## 2. Category names — how they were verified

**Method (Option C, approved):**
- A temporary dev build was built from a throwaway clone of `a79429f` in the session scratchpad; the repository was not touched.
- Its only start-up action: read the stored movie and series indexes through `VodService.load` and post category names and counts to the PC dev sink. The device self-tests and channel census were removed from that build.
- Adult category names were masked as `ADULT`. No titles, streams, URLs, credentials or ids were sent.

**Timeline:**
- **16:12:28 UTC:** temporary build installed over `SShelfDev1.ScreenShelf` (app data kept).
- **16:13:06 UTC:** both lists had arrived, and the C8-C3 release build was reinstalled.
  - It was built from a clone of `fe8a907` plus the C8-C3 `epg-index.ts` record copy; release-check OK; `app.js` 840,072 B.
  - The TV's app list shows only `EliteStream` (`SShelfDev1.ScreenShelf`).
  - The temporary build was on the TV for about 40 s.
- **Not checked on the TV after the restore:** playback, and whether the playlists still open.

**Result:**
- **Movies:** 108,727 titles in 143 categories (1 adult).
- **Series:** 25,528 titles in 97 categories (no adult).
- Full list in the appendix. It is kept local: this report is untracked, and committing it would put the provider's category names in git history.

**What the names show** (risks §9.1/9.2 of the audit):
- Categories are mostly **language sections** ("[FR]", "[DE]", "[NL]", "[ES]", Arabic "أفلام …"), platforms ("NETFLIX", "DISNEY+", "PRIME+"), periods ("2024-2026", "1990-2023") and "NEW ADDED".
- Genre categories exist only in some sections:
  - FR: COMEDIE, CRIME-THRILLER, SCIENCE-FICTION, DRAME, ACTION, ROMANCE, HORREUR, ANIME, DOCUMENTAIRE;
  - NL: ACTIE, GRIEZELFILMS, DRAMA-FILMS, KOMEDIE, FANTASIE-FILMS, DOCUMENTAIRE;
  - DE: HORROR/THRILLER, KINDER, DOKUS;
  - EN: ACTION, DOCUMENTARY, KIDS, SPORT;
  - series FR: ACTION, COMEDIE, CRIME/MYSTERE, GUERRE/POLITIQUE, SCIENCE-FICTION, DRAME, MANGA, DOCUMENTAIRES;
  - plus kids and family categories in several languages.
- So "comedy" covers the FR and NL comedy categories only (about 840 movies). Comedies in "NEW ADDED [EN]" or "NETFLIX" are not found, because the stored list has no movie genre. The row says what it applied; it never claims more.

**Mapping used (only words that occur in the names above):**

| Facet | Source in the name | Values reached |
|---|---|---|
| genre | whole words: comedie komedie · crime · thriller · mystere · drame drama · action actie · romance · horreur horror griezelfilms · anime animazione manga crtani crtane · documentaire(s) documentary documental dokus dokumentalne · kids kinder enfants ninos detsa bornefilm barnefilmer lasten krakkabio bajki · familia familijne · fantasie · guerre · sport · "science"+"fiction"; Arabic stems كرتون مانجا وثائقي اطفال/أطفال أغاني | action animation comedy crime documentary drama family fantasy horror kids music mystery romance scifi sport thriller war (17 of 21) |
| country | bracket tags [FR] [DE] [ES] [IT] [NL] [TR]; words french germany spain italy netherland turkey turkish india; Arabic مغربي تونسي جزائري مصري هندية تركي | DE DZ EG ES FR IN IT MA NL TN TR (11 of 14) |
| language | tags [EN] [AR]; word english; Arabic عربي | ar en (2 of 3) |

**Not mapped, because no category name supports them:**
- **Genres:** adventure, history, western, news. A request for one of these says "No category matches this request".
- **Countries:** GB, US, BE.
- **Languages:** hi. "هندية" / "INDIA" are mapped to the country IN only.

**Deliberately not used:**
- Two-letter words outside brackets ("LOUIS DE FUNES" is not DE).
- Platform, period and "NEW ADDED" categories as a genre.
- The `[AL] [GR] [PL] [RU] …` tags: not in the parser's country list.
- The series `genre` text: its values were not verified.
- **Coverage:** 164 of 240 categories carry at least one facet (165 before the HDCAM correction).

**Caveats on the mapping:**
- A tag like "[FR]" marks a French-language section (dubbed films included), so "French films" means "films in the French section".
- Country values are **language sections, not production countries**: "[ES]" holds LATINO (Latin-American) films, "GERMANY 1990-2023 [DE]" holds German-dubbed international films, "TURKISH SERIES [GR]" is Turkish series for Greek viewers. The row applies the provider's sections and claims nothing more.
- **Correction after the follow-up review:** "HDCAM عربية/أفلام أجنبية" (foreign films with Arabic subtitles) is **no longer** counted as Arabic; "عربي" is ignored when the name also says "أجنبي" (foreign). Every other mapping was re-checked against all 240 names (facet dump, §8.3) and kept.
- **Coverage is partial by design:**
  - 17 of 21 genres, 11 of 14 countries and 2 of 3 languages reach at least one category;
  - 164 of 240 categories carry a facet;
  - nothing here is a complete genre, country or language index.

## 3. Changes

| File | Change |
|---|---|
| `src/content/search-planner.ts` (new, 311 lines) | Pure planner, no DOM / platform / network imports.<br>Functions: `categoryFacets`, `pickCategories`, `titleMatches`, `yearOk`, `ratingOk`, `runRequest`, `sortHits`, `needsNameSearch`, `guideWindow`, `guideRequest`.<br>Caps: 5,000 candidates and 40 results per section; 40 guide results. |
| `src/content/vod-pages.ts` (+12/−4) | `VodView.search` gets an optional 4th parameter `fold`. Without it (every existing call) the scan is unchanged: one extra `fold ?` test per name page, and the inner loop is identical. With it, names containing non-ASCII characters are folded before matching. **Stored data and format unchanged.** |
| `src/screens/search-screen.ts` (+183/−16) | After the unchanged title rows:<br>- the parser runs (guarded by try/catch); `hasFilters` gates `startRequest` and `startGuide`;<br>- the request row and the guide row are added;<br>- `MAX_ROWS = 5` (was 3); the card's `art` kind is used for mixed rows.<br>Notes:<br>- always shown: actor, unapplied filter, candidate cap, guide coverage;<br>- shown only when the title rows are empty too: no category, nothing matched, narrow down, live type.<br>New deps (optional): `guide { api, ready() }`, `now()`. |
| `src/app/bootstrap.ts` (+5/−1) | Passes `guide`. `ready()` is true only when the EPG status is `ready` for the active playlist. Search never loads the guide. |
| `src/i18n/strings*.ts` | 21 keys × 5 languages (en, nl, fr, de, es): 16 from the first pass plus 5 for partial checks; `search.req.capped` reworded with `{checked}` / `{total}`. |
| `tests/unit/ai09c1-search-planner.test.mjs` (new, 21 tests) | See §5 and §8. |
| `src/content/search-parser.ts` (+6/−1, follow-up) | Guide-question verbs and TV words added as filler (dropped only next to a timeframe or another strong word), §8.1. |
| `tests/unit/ai09b-search-intent.test.mjs` | The AI-09-B guard "no module imports the parser" now excludes `search-screen.ts` (the intended C1 consumer); the other 5 files are still guarded. |

**Not changed:** playback, playlists, EPG code and data, catalogue writer, stored formats, the AI manager and the `search` AI task (still `implemented: false`). The C2 facet index was not built.

## 4. Behaviour

**Flow:**
- `run(q)` starts the title rows exactly as before.
- It then parses `q`. If the intent has filters:
  - **Sections:** type `movie` searches movies, `series` searches series, `any` searches both. `live` and `guide` get no request row; `live` shows "Filters apply to movies and series; channels are found by name" when nothing else was found.
  - **Candidates:**
    - with category filters: the positions of the matching categories (contiguous runs, no reads); then one item page at a time through the view's own caches (8 pages and the hot items, no extra memory) for title words (folded), year and rating;
    - title words only: `view.search(words, 5000, –, foldAccents)`. It **waits until the title rows' name-page passes have ended**, so there is never a second parallel pass;
    - only year / rating / sort: not run (whole catalogue, C2). The row says it needs a genre, country or title word too.
  - **Category choice:** all category filters together first. If no category satisfies them, the single most specific one (country, then language, then genre), and the row says "Not applied (no matching category): genre."
  - **Unknown values:** an unknown year or rating never counts as a match.
  - **Order:** `newest` sorts by year, newest first; `rating` puts the best first; otherwise provider order.
  - **Excluded:** adult categories and adult items, in both new rows. Details still open through `vod-details` (PIN rules unchanged).
- **Guide:** only when `guide.ready()`, otherwise "Open Live TV once to load the guide."
  - `now` uses `nowNext`;
  - `tonight` uses `programmes` from max(now, 18:00) to midnight;
  - `tomorrow` uses `programmes` for the next day.
  - Titles are filtered by the intent words (folded), on the visible, non-adult channels.
  - A card plays its channel; zapping covers the channels in the row.
- **Actors:** a note plus the ordinary title rows on the query as typed. No "films with X" row, no credits.

## 5. Tests and builds (PC, 2026-11-29)

| Check | Result |
|---|---|
| `npm test` | **603 / 603 pass** after the follow-up (21 C1 tests; AI-09-B 14; Stage 9 and 10 search tests unchanged and passing) |
| `npm run typecheck` | clean |
| `npm run compat` | 175 files, 0 findings |
| `npm run build:all` | release OK (`app.js` 874,791 B after the follow-up; 840,072 B at C8-C3), release-check OK, APK `dist/android/EliteStream-0.3.5-beta.1-debug.apk` OK |
| `npm run build:dev` | OK |
| `npm run test:build` | **7 / 7 pass** |

**C1 tests cover:**
- facets on 27 real category names, including accents, Arabic, false "DE" and platform names;
- category choice and its fallback;
- accents ("amelie" finds "Amélie" but not "Amelia"; "telenovelas" finds "TÉLÉNOVELAS");
- unknown year or rating;
- year, rating and sort;
- candidate and result caps; cancellation between pages; adult exclusion;
- the guide now / tonight / tomorrow windows, coverage and "guide ends early";
- **five languages:** the same comedy + FR + 2020 request in en, nl, fr, de and es gives the same result, and so does "tonight" in each;
- **screen:**
  - a title-only query produces exactly the same rows and the same `search('jackson', 40)` call with 3 arguments;
  - "amelie" is still accent-sensitive in the title rows;
  - collisions ("Action Jackson", "Comedy Central", "Live Free or Die Hard") keep their title rows;
  - empty results, unmatched filters and the narrowing notes;
  - actor fallback; guide missing / loaded / empty;
- a real stored list (`createVodPageWriter` + `createVodView`): title search unchanged, request folding, stored index unchanged;
- planner purity.

**Fixed during verification:**
- The parser turns plain "news" into a genre, so the Stage 9 test saw an extra "No category matches" note on an ordinary search. Such notes now appear only when the title rows found nothing as well.
- The first fold version tested every name inside the title loop (+4 % on PC). Folding now happens once per page, and only on the request path.

## 6. Performance

**TV measurements (real, this phase):** none for C1. The C1 build was not installed (no approval). The only TV action was the category census (§2).

**TV baselines that still apply** (measured earlier, unchanged code paths):

| Measurement | Value |
|---|---|
| Title search, prefix | 281–337 ms |
| Title search, full scan | 2.85–3.68 s |
| 4,951-title category `sortKeys` | 0.56–0.62 s |
| Search low point | 135–153 MB free |

**PC estimates** (Node 24, desktop CPU; not TV numbers; scratch benchmark):

| Path | PC | TV expectation (estimate) |
|---|---|---|
| Title-row name matching, 108,727 names (in memory) | 2.11 ms. The shipped loop is the original plus one `fold ?` test per page | within noise; I/O dominated, target ±10 % expected to hold |
| Request name matching with folding (≈ 8 % accented names) | 13.2 ms | +10–30 % of a full scan for word-only requests, run **after** the title rows |
| Parse + category choice, movies + series | 1.2 ms | < 50 ms |
| `runRequest`, 5,000 category candidates (no I/O) | 2.5 ms | dominated by ≈ 5–6 item-page reads ≈ the measured 0.56–0.62 s for 4,951 titles, so within the ≤ 1 s target |
| Memory | no extra pages: uses the view's own 8-page LRU and hot-item caps; folding copies one 10,000-name page at a time (≈ 0.5 MB) only for word-only requests | ≤ 10 MB below the low point expected; **unmeasured** |

**Open TV check (AI-09-E, needs an install approval):**
- request-row time;
- title-row times against the baseline;
- the free-memory low point during Search;
- that playback is unaffected.

## 7. Limitations

1. **Genre coverage depends on the provider's categories.**
   - "comedy" finds the FR/NL comedy sections only; most of the catalogue (NEW ADDED, NETFLIX, LATINO, INDIA, …) carries no genre.
   - Fixing this needs data (C2 facet index from the series `genre` text / AI titles), not more keywords.
2. **Five categories exceed 5,000 titles** (9,444 / 8,958 / 5,715 / 5,705 / 5,591). Only the first 5,000 candidates are checked (cap not raised, Samsung budget). Partial checks are now always labelled and never shown as complete (§8.2).
3. **Whole-catalogue year / rating filters** ("movies 2020") are not run; they need the C2 facet index.
4. **Ordinary search stays accent-sensitive** (audit decision §9.3, default kept). Only the request row folds.
   - A plain "amelie" has no filters, so it gets no request row; "amelie films" does.
5. **Live channels:** no category filters (live category names were not part of this census), only name search as before.
6. **Guide:**
   - only channels with guide data (C8-C3: 184 of 582);
   - "tomorrow" is limited by the guide window (the row says "runs until HH:MM");
   - programme titles in the source's language;
   - the guide is never loaded by Search.
7. **Parser gaps seen in testing (AI-09-B, not changed here):**
   - ~~Spanish "que ponen mañana" keeps "ponen" as a title word~~: fixed in the follow-up (§8.1);
   - a future year ("english movies 2030") is dropped by the parser, so the request runs without a year;
   - a title such as "Playing with Fire films" loses "playing" from the request words (filler next to a type word); the title rows still search the query as typed;
   - Arabic queries ("أفلام مغربية") are not parsed into filters, because the parser vocabularies are en/nl/fr/de/es;
   - plain "news" / "action" / "comedy" count as genre requests (an extra row; their notes are suppressed when titles were found).
8. **Actors** need AI (AI-09-D); without it, only the note and the title rows.
9. **Session scratchpad:** cleaned up (§10).

## 8. Follow-up (2026-11-29, second pass)

### 8.1 Spanish guide query

- **Cause:** "que ponen mañana" was parsed as `guide` + `tomorrow` correctly, but "ponen" stayed as a title word. The guide row then required "ponen" in programme titles and found nothing.
- **Same gap in the other languages:** "what's on" / "playing" / "showing", "komt" / "draait", "passe", "kommt", "echan", and "tele" in "en la tele" / "à la télé".
- **Fix:** these verbs and TV words were added to the parser's filler list (`search-parser.ts`). Filler is removed only next to a strong word (timeframe, type, genre …), so a plain title search keeps them ("passe partout", "ponen").
- **Regression test:** 20 phrasings across en, nl, fr, de and es, each expecting type `guide`, the right timeframe and no title words. Plus plain-title checks, and a guide-row test for "que ponen mañana".

### 8.2 Large categories

The five categories over 5,000 titles (verified names):

| Category | Titles |
|---|---|
| `VOD - NEW ADDED [EN]` | 9,444 |
| `VOD - INDIA` | 8,958 |
| `VOD - LEKTOR / DUBBING / NAPISY [PL]` | 5,715 |
| `VOD - أفلام أجنبية` | 5,705 |
| `VOD - GERMANY 1990-2023 [DE]` | 5,591 |

- **Who can hit them:** the first, second and fifth are reached by "English", "Indian" and "German" requests. The PL and foreign-films categories have no facet.
- **The cap was kept at 5,000:** raising it adds item-page reads on the TV, and the ≤ 1 s budget is measured at about 5,000 titles.

Partial results are now explicit:

- `runRequest` reports four counts:
  - `total`: titles in the matching categories, or −1 when unknown (title-word search);
  - `examined`: titles actually checked;
  - `unread`: titles whose page could not be read; these are not checked and never count as "no match";
  - `matched`: matches found before the cut to 40.
- **Row label:** "Matches for your request (partial check) · N" when capped or when pages were unreadable. "40+" when more matches exist than are shown.
- **Notes:**
  - "Partial check: X of Y titles in the matching categories were checked; the rest was not.";
  - for title-word search: "only the first 5,000 titles containing these words were checked";
  - "N titles could not be read …";
  - "Showing the first 40 matches.".
- **No matches:** "No matches for your request." appears **only after a complete check**. After a partial one: "No matches among the titles checked. Not everything was checked, so there may still be matches."
- **Ordinary search:** unchanged (same tests as before).

### 8.3 Category mapping review

- All 240 names were run through `categoryFacets` and every hit was read by hand. One correction (HDCAM, §2); everything else was kept. No mapping was added.
- Coverage is stated as partial (§2). Country values are provider language sections.

## 9. Current TV baseline (no install, TV stays on the C8-C3 release build)

**Sources:**
- the existing dev-sink logs (`logs/dev-sink/*.jsonl`, sender 192.168.1.19, UE50MU6100, Tizen 3.0; all **dev** builds);
- the stage reports.

Release builds send no logs, so **no timing exists for the current C8-C3 release build itself**. The newest figures are from dev 0.3.5 (2026-11-28). The rows marked ✓ were re-checked in the log by hand for this report.

### 9.1 Available (measured on the TV)

| Area | Newest measurement | Date / build | Source |
|---|---|---|---|
| Movies opening | Browse ready: load 9–15 ms, render 8–10 ms (n = 8); index load 133–282 ms (108,727 titles); first titles on screen 273 ms (n = 1) | 2026-11-28, dev 0.3.5 | `logs/dev-sink/2026-11-28.jsonl` (`vod browse ready`, `vod: index loaded`) |
| Series opening | load 1–7 ms, render 2–8 ms (n = 8); index 80–403 ms | 2026-11-25, dev 0.2.0 | `logs/dev-sink/2026-11-25.jsonl` |
| Live TV playback start | ✓ `live: playing` startupMs median 1,065 ms over 436 valid entries (player and list preview; one invalid outlier excluded). 18 `connection` failures and 1 reconnect that day | 2026-11-28, dev 0.3.5 | `logs/dev-sink/2026-11-28.jsonl` |
| Live TV list opening | cached 12–131 ms; uncached median 185 ms (582 visible channels) | 2026-11-28, dev 0.3.5 | same (`live tv ready`) |
| Zap (physical remote) | key to first position 1.13 s median (51 zaps) | 2026-11-25, dev | `docs/ZAP-SPEED-REPORT.md` |
| Ordinary search, movies, no hit (full scan) | ✓ 2,836–3,586 ms (n = 8); live channel search 23–26 ms; Search screen opens in 11 ms | 2026-11-28, dev 0.3.5 | same (`selftest PASS Settings and Search screens`) |
| Ordinary search, common prefix (2,000 cap) | 281–337 ms | 2026-11-24, dev | `docs/STAGE-6.1-REPORT.md`, `docs/COMPREHENSIVE-FUNCTIONAL-AUDIT.md` |
| Ordinary search, series (2,000 hits) | 835–1,027 ms | 2026-11-24, dev | `docs/STAGE-6.1-REPORT.md` |
| Free memory during Search | low point 135 MB; samples 146–248 MB | 2026-11-25, dev (Stage 9) | `docs/STAGE-9-PERFORMANCE-REPORT.md` |
| Free memory, other | ✓ low 88 MB during a guide download (download stopped by its floor); 164–361 MB after self-tests | 2026-11-28, dev 0.3.5 | same log |
| Free memory, owner reading | 239 MB of 1,295 MB after the guide rebuild | 2026-11-29, C8-C3 release | `elitestream-epg/docs/C8-C3-EPG-DATA-AND-COVERAGE-REPORT.md` |
| Playback works (owner observed) | live TV and movies play | 2026-11-29, C8-C2 / C8-C3 release | C8-C2 / C8-C3 reports |

### 9.2 Not available

- Any timing on the **C8-C3 release build**.
- Clean **idle** memory on 0.3.5.
- Memory **during Search** on 0.3.5.
- Common-prefix and series search after 2026-11-24.
- Series opening on 0.3.5.
- Time to first / all results per query on any build.

### 9.3 Manual procedure (current C8-C3 release build; owner with remote and stopwatch / phone camera)

Release builds have no log sink, so these are manual readings. Repeat each step three times and note every value.

1. **Idle memory.**
   - Cold start EliteStream and wait 60 s on Home without touching the remote.
   - Open the screen that shows free memory (the same place as the C8-C3 reading "free memory X of 1295") and note the MB.
   - Go back to Home, wait 60 s and read it again.
2. **Movies opening.**
   - From Home, open Movies.
   - Time it from OK until the first row of posters is visible (a phone video at 30 fps is enough).
   - Back, then repeat. Note the first open and the repeat separately.
3. **Series opening.** The same as step 2 for Series.
4. **Live TV playback.**
   - Open Live TV and pick a channel known to work.
   - Time OK until the picture moves, for 3 channels.
   - Zap up / down 5 times and note any failure or black screen.
5. **Ordinary search.**
   - Open Search and type a common prefix ("the"): time until the first Movies cards appear and until "Searching…" disappears.
   - Repeat with a word that finds nothing ("zqxw"): time until "Nothing found".
   - Note which rows appeared.
6. **Memory during Search.** Directly after step 5's second query, open the free-memory reading and note the MB.
7. Write down the date, time and any errors shown.

**Comparison with C1:** these numbers are the baseline for the C1 acceptance check, which needs a separate install approval:
- title search within 10 % of it;
- request row ≤ 1 s;
- free memory not more than 10 MB below it.

## 10. Checkpoint and still open

- **Local signed commit** `feat(ai): add local natural-language catalogue search`.
  - Included: the C1 code, its tests, this report, and the AI-09-B guard change.
  - Not included: `docs/AI-09-C-AUDIT-REPORT.md`; the 3 excluded personal files (WhatsApp screenshot, `docs/EPG-CHANNEL-CENSUS.md`, `docs/evidence/channel-census.json`), which are untouched.
  - The appendix of this report lists the provider's category names. They stay local while the commit is not pushed.
- **Scratch clones:** both census clones (`a79429f`, `fe8a907`, no remotes) were deleted from the session scratchpad after their `node_modules` links (to the repo's `node_modules`) were removed with `rmdir`. The repo's `node_modules` is intact.
- **Still needs approval:**
  - installing C1 on the TV and the AI-09-E measurements;
  - push / merge / release;
  - AI-09-C2.

## Appendix — verified category names (movie / series, with title counts)

### movie
`VOD - NEW ADDED [EN]` (9444) · `VOD - RÉCEMMENT AJOUTER [FR]` (4758) · `VOD - COMEDIE [FR]` (178) · `VOD - CRIME-THRILLER [FR]` (133) · `VOD - SCIENCE-FICTION [FR]` (81) · `VOD - DRAME [FR]` (136) · `VOD - ACTION [FR]` (270) · `VOD - ROMANCE [FR]` (91) · `VOD - DISNEY+ [FR]` (103) · `VOD - HORREUR [FR]` (95) · `VOD - ANIME [FR]` (251) · `VOD - PRIME+ [FR]` (95) · `VOD - DOCUMENTAIRE [FR]` (294) · `VOD - NETFLIX [FR]` (259) · `VOD - OTHERS [FR]` (2038) · `VOD - FRENCH 4K` (74) · `VOD - FILMOGRAPHIE LOUIS DE FUNES [FR]` (58) · `VOD - APPLE TV [FR]` (13) · `VOD - DOCUMENTARY [EN]` (615) · `VOD - أفلام أجنبية` (5705) · `VOD - مسرحيات عربية` (76) · `VOD - أفلام أجنبية 2025/2026` (2627) · `VOD - أفلام آسيوية` (338) · `VOD - أفلام تونسية` (136) · `VOD - أفلام وثائقية` (36) · `VOD - أفلام اطفال` (471) · `VOD - افلام جديدة` (370) · `VOD - HDCAM عربية/أفلام أجنبية` (126) · `VOD - أفلام هندية` (1914) · `VOD - أفلام عربية` (345) · `VOD - أفلام مانجا` (106) · `VOD - 4k أفلام أجنبي` (85) · `VOD - أفلام عربية كلاسيكية` (126) · `VOD - أفلام تركية` (211) · `VOD - أفلام إيرانية` (28) · `VOD - أفلام نيتفليكس` (339) · `VOD - ENGLISH SUB [EN]` (136) · `VOD - أفلام عادل إمام` (63) · `VOD - أفلام مغربية` (218) · `VOD - IRAN [IR]` (93) · `VOD - أفلام فرجة` (74) · `VOD - أفلام كرتون زمان` (6) · `VOD - أفلام جيمس بوند` (26) · `VOD - أفلام أمازيغية` (28) · `VOD - أفلام جيتلي` (39) · `القرآن الكريم - THE HOLY QUR'AN` (114) · `VOD - AFRICAN [AF]` (912) · `VOD - أغاني طرب كلاسيك` (76) · `VOD - TOP 500 IMDB` (216) · `VOD - SHAHID-VIP [AR]` (31) · `VOD - OTHERS [EN]` (3569) · `VOD - CHRISTMAS MOVIES [EN]` (93) · `VOD - ACTION [EN]` (313) · `VOD - ENGLISH 4K` (391) · `VOD - SPORT [EN]` (525) · `VOD - KIDS [EN]` (110) · `VOD - PORTUGAL [PT]` (1121) · `VOD - GERMANY 4K [DE]` (238) · `VOD - GERMANY KINDER [DE]` (387) · `VOD - GERMANY HORROR/THRILLER [DE]` (364) · `VOD - GERMANY 2024-2026 [DE]` (2189) · `VOD - NETFLIX PRODUKTION [DE]` (247) · `VOD - GERMANY 1990-2023 [DE]` (5591) · `VOD - GERMANY ANIME` (27) · `VOD - GERMANY 1980 & ÄLTER [DE]` (557) · `VOD - GERMANY DOKUS` (39) · `VOD - HORROR/THRILLER [IT]` (50) · `VOD - APPLE TV [DE]` (6) · `VOD - GERMANY NETFLIX` (5) · `VOD - TOP 100 IMDB [DE]` (100) · `VOD - COLLECTION [DE]` (468) · `VOD - DC/MARVEL [DE]` (73) · `VOD - BIOSCOOP 2023/2024 [NL]` (815) · `VOD - NETFLIX [MULTISUB]` (2458) · `VOD - NETFLIX KIDS [MULTISUB]` (153) · `VOD - NETFLIX ASIA [MULTISUB]` (114) · `VOD - NETFLIX HEVC [MULTISUB]` (103) · `VOD - INDIA` (8958) · `VOD - PUNJABI` (264) · `VOD - PAKISTAN` (15) · `VOD - APPLE+ [MULTISUB]` (21) · `VOD - APPLE+ KIDS` (8) · `VOD - DISNEY+ [MULTISUB]` (68) · `VOD - DISNEY+ KIDS` (10) · `VOD - NUEVO 2024/2026 [ES]` (898) · `VOD - SPAIN [ES]` (2699) · `VOD - LATINO [ES]` (4951) · `VOD - PELICULAS 2020/2023 [ES]` (500) · `VOD - NIÑOS y FAMILIA [ES]` (230) · `VOD - SAGA [ES]` (350) · `VOD - NETFLIX [ES]` (256) · `VOD - PRIME+ [ES]` (169) · `VOD - ALBANIA [AL]` (2277) · `VOD - FILM 2025/2026 [IT]` (90) · `VOD - FILM 1990/2024 [IT]` (44) · `VOD - ANIMAZIONE [IT]` (22) · `VOD - FILM 1940/1980 [IT]` (13) · `VOD - ITALY 4K [IT]` (32) · `VOD - ITALY [IT]` (119) · `VOD - GREECE [GR]` (2659) · `VOD - ROMANIA [RO]` (297) · `VOD - SCANDINAVIA MULTISUB [MU]` (254) · `VOD - SOMALIA` (709) · `VOD - LEKTOR / DUBBING / NAPISY [PL]` (5715) · `VOD - BAJKI [PL]` (793) · `VOD - WALKI PPV [PL]` (78) · `VOD - POLSKIE FILMY [PL]` (572) · `VOD - DOKUMENTALNE [PL]` (529) · `VOD - FAMILIJNE [PL]` (142) · `VOD - NA ŚWIĄTECZNIE [PL]` (42) · `VOD - TEATR [PL]` (51) · `VOD - BULGARIA FILM [BG]` (1794) · `VOD - BULGARIA DETSA [BG]` (110) · `VOD - DOMACI FILMOVI [EXYU]` (292) · `VOD - FILMOVI [EXYU]` (3393) · `VOD - FILMOVI CRTANI [EXYU]` (59) · `VOD - TURKEY [TR]` (123) · `VOD - HUNGARIA [HU]` (1472) · `VOD - RUSSIA [RU]` (2346) · `VOD - ACTIE [NL]` (794) · `VOD - VIDEOLAND [NL]` (442) · `VOD - BIOSCOOP KIDS [NL]` (296) · `VOD - GRIEZELFILMS [NL]` (684) · `VOD - NETFLIX [NL]` (323) · `VOD - DOCUMENTAIRE [NL]` (205) · `VOD - NETHERLAND [NL]` (1292) · `VOD - DISNEY+ [NL]` (223) · `VOD - AMAZON PRIME [NL]` (140) · `VOD - DRAMA-FILMS [NL]` (1321) · `VOD - KOMEDIE [NL]` (660) · `VOD - APPLE TV+ [NL]` (34) · `VOD - HBO MAX [NL]` (72) · `VOD - FANTASIE-FILMS [NL]` (278) · `ADULT` (2213) · `VOD - BØRNEFILM [DK]` (1192) · `VOD - DANMARK [DK]` (877) · `VOD - DANMARK 1900-2000 [DK]` (11) · `VOD - BARNEFILMER [NO]` (3) · `VOD - NORWAY [NO]` (8) · `VOD - LASTEN ELOKUVIA [FI]` (4) · `VOD - FINLAND [FI]` (2) · `VOD - ICELAND [IS]` (45) · `VOD - KRAKKABÍÓ [IS]` (21)
### series
`SRS - SPAIN [ES]` (299) · `SRS - MOVISTAR+ [ES]` (111) · `SRS - NETFLIX [ES]` (305) · `SRS - PRIME+ [ES]` (130) · `SRS - DISNEY+ [ES]` (123) · `SRS - HBO [ES]` (117) · `SRS - APPLE [ES]` (58) · `SRS - DOCUMENTAL [ES]` (137) · `SRS - PORTUGAL [PT]` (98) · `SRS - NETFLIX [MULTISUB]` (1445) · `SRS - NETFLIX KIDS` (257) · `SRS - SERIES 2026 [FR]` (329) · `SRS - NETFLIX [FR]` (1101) · `SRS - NETFLIX KIDS [FR]` (260) · `SRS - PRIME+ [FR]` (422) · `SRS - DISNEY+ SERIES [FR]` (278) · `SRS - DISNEY+ KIDS [FR]` (76) · `SRS - HULU [FR]` (47) · `SRS - MAX [FR]` (125) · `SRS - APPLE TV [FR]` (152) · `SRS - PARAMOUNT+ [FR]` (107) · `SRS - CANAL+/TF1 [FR]` (243) · `SRS - ACTION [FR]` (69) · `SRS - COMEDIE [FR]` (179) · `SRS - CRIME/MYSTERE [FR]` (250) · `SRS - GUERRE/POLITIQUE [FR]` (17) · `SRS - SCIENCE-FICTION [FR]` (133) · `SRS - ENFANTS [FR]` (109) · `SRS - MANGA [FR]` (239) · `SRS - REALITY [FR]` (49) · `SRS - DRAME [FR]` (182) · `SRS - DOCUMENTAIRES [FR]` (165) · `SRS - QUEBEC SERIES [QC]` (183) · `SRS - APPLE+ [MULTISUB]` (93) · `SRS - APPLE+ KIDS` (11) · `SRS - DISNEY+ [MULTISUB]` (149) · `SRS - DISNEY+ KIDS` (40) · `SRS - LATINO [ES]` (202) · `SRS - NEW ADDED [EN]` (4002) · `SRS - TURKISH SERIES SUB [EN]` (87) · `SRS - HULU [EN]` (36) · `SRS - KIDS [EN]` (185) · `SRS - REALITY SHOWS [EN]` (241) · `SRS - DOCUMENTARY [EN]` (209) · `SRS - NETHERLAND [NL]` (525) · `SRS - GERMANY 4K [DE]` (22) · `SRS - KINDER SERIEN [DE]` (24) · `SRS - GERMANY [DE]` (1504) · `SRS - ITALY 4K [IT]` (27) · `SRS - ITALY [IT]` (117) · `SRS - POLISH` (637) · `SRS - POLISH KIDS` (150) · `SRS - POLSKIE SERIALE / PROGRAMY` (373) · `SRS - GREECE [GR]` (239) · `SRS - DANMARK [DK]` (5) · `SRS - TURKISH SERIES [GR]` (23) · `SRS - SERIJE [EXYU]` (164) · `SRS - STRANE SERIJE [EXYU]` (979) · `SRS - CRTANE SERIJE [EXYU]` (6) · `SRS - ALBANIAN SERIES [ALB]` (279) · `SRS - TURKISH ALBANIAN SUB [ALB]` (10) · `SRS - BULGARIA SERIES [BG]` (138) · `SRS - RUSSIA [RU]` (300) · `SRS - INDIA` (556) · `SRS - IRAN [IR]` (30) · `SRS - HUNGARIA SOROZAT` (71) · `SRS - PAKISTAN` (378) · `SRS - AFRICA [AF]` (97) · `SRS - SOMALIA TURKISH SERIES [SO]` (19) · `4k مسلسلات تركية` (7) · `2026 برامج رمضان` (13) · `2026 رمضانك سوري لبناني` (22) · `2026 رمضانك تونسي جزائري` (47) · `2026 رمضانك مصري` (46) · `2026 رمضانك مغربي` (15) · `2026 رمضانك عراقي خليجي` (96) · `رمضان أطفال 2026` (22) · `يعرض الأن عربي` (374) · `يعرض الأن تركي` (299) · `TABII | تابي` (11) · `مسلسلات سورية لبنانية` (215) · `مسلسلات مصريه` (346) · `مسلسلات مغربية` (155) · `مسلسلات أطفال` (102) · `مسلسلات خليجيه` (241) · `مسلسلات عراقيه` (55) · `مسلسلات تونسية` (61) · `مسلسلات جزائرية` (64) · `مسلسلات أجنبيه` (2571) · `مسلسلات آسيوية` (149) · `مسلسلات أسيوية مدبلجة` (9) · `مسلسلات مانجا` (273) · `مسلسلات دينية` (26) · `مسلسلات تركيه مترجم` (157) · `مسلسلات تركيه مدبلج` (250) · `برامج منوعه` (73) · `مسلسلات وثائقية` (106)
