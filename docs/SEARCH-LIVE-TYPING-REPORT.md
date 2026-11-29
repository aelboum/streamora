# Live search typing (search as you type)

Date: 2026-11-29. Branch `feat/ai-09-natural-language-search`, on top of `97fba7b`.

## 1. Owner decisions

- **Local natural-language rows dropped.** The AI-09-C1 "Matches for your request" and guide rows were "not perfect". Natural-language search will be built with AI (AI-09-D).
  - The rows are taken out of the Search screen.
  - The planner (`src/content/search-planner.ts`), its tests, the `VodView.search` fold option and the parser fix stay, so the AI search can reuse them.
- **Search as you type,** like modern streaming apps: results appear and narrow while typing (A, then AC, then Action), without pressing Done.
- **App keyboard beside the results,** not the Samsung keyboard. It is fully under the app's control, and the Samsung keyboard remains available.
- **Everywhere:** the main Search screen and the Search entries inside Movies, Series and Live TV.

## 2. What changed

| File | Change |
|---|---|
| `src/components/search-keyboard.ts` (new) | 6-column key grid: a–z, 0–9, Space, Delete, Clear, `'`, `-`, "TV keyboard". It reports edge hits so the screen decides where the focus goes next. |
| `src/screens/search-screen.ts` | Query box and docked keyboard on the left, results on the right (4 cards per row, was 5). Behaviour: see §3. |
| `src/screens/live-keyboard-overlay.ts` (new) | The same keyboard as a side panel over the category column of Movies, Series and Live TV. `onChange` runs after the typing pause, `onDone` on ▶, `openTv` for the Samsung keyboard. Back closes it and keeps the results. |
| `src/screens/vod-browse-screen.ts`, `live-tv-screen.ts` | `openSearch` uses the panel when `openLiveText` is given; otherwise the text keyboard on Done, as before. The search body is shared as `runSearch(q, focusResults)`. |
| `src/screens/vod-screens.ts`, `live-screens.ts`, `src/app/bootstrap.ts` | Register the `live-keyboard` overlay and pass `openLiveText` and the timers. Android (touch) keeps the text keyboard. |
| `src/styles/shell.css` | Search two-column layout (184 + 504 + 32 + 1,104 px = 1,824 px, inside the 96 px safe area) and the panel style. |
| `src/i18n/strings*.ts` | `search.kb.tv`, `search.kb.hint` in en, nl, fr, de, es; the C1 row strings removed. |
| Tests | `tests/unit/search-live.test.mjs` (6 tests); a Movies live-search test in `vod-ui.test.mjs`; the Search helper in `vod-ui` goes to the query box first. The C1 screen tests were removed; the 13 planner tests stay. |

Not changed: catalogue storage and format, the name-page search itself, playback, playlists, EPG.

## 3. Behaviour

- **Typing:**
  - each key shows in the box at once;
  - the search runs **300 ms** after the last key (`TYPE_PAUSE_MS` / `LIVE_TYPE_PAUSE_MS`);
  - a newer key restarts the pause and cancels the running name-page scan, so the TV never queues scans.
- **While a search runs:**
  - the previous results stay on screen until the new ones arrive, so there is no blank flash;
  - movie titles starting with the typed text come first, as before.
- **Focus:**
  - the focus stays on the keyboard while typing;
  - ▶ at the keyboard's right edge moves to the results;
  - ◀ at its left edge opens the menu (main Search);
  - ▲ from the top row goes to the query box (main Search);
  - Back returns from the results to the keyboard (main Search) or closes the panel (sections);
  - the remote's number keys type digits.
- **Recent searches:**
  - a typed query is saved only when one of its results is opened, so "ac" never ends up in the list;
  - Done from the Samsung keyboard and chips are saved as before.
- **Samsung keyboard:** available from the query box (OK) and the "TV keyboard" key, unchanged.

## 4. Verification

**PC:**
- 602 / 602 unit tests;
- build tests 7 / 7;
- typecheck clean;
- compatibility check: 177 files, 0 findings;
- release build and release check OK;
- Android APK built.

**TV (UE50MU6100, release build, installed 2026-11-29 18:41 UTC):** owner check "all works" for:
- the main Search screen;
- Search inside Movies, Series and Live TV;
- live narrowing while typing.

No timings were taken (release builds send no logs).

## 5. Limitations

- **Accents:** search is still accent-sensitive ("amelie" does not find "Amélie"). Folding the ordinary search is a separate decision; the fold option exists in `VodView.search`.
- **Rare words:** a word that matches no title still means a full name-page scan (≈ 3 s measured earlier). During typing it is cancelled by the next key; the last scan shows "Searching…" until it ends.
- **Cards:** 4 per row on the main Search screen (was 5).
- **Android:** touch devices keep the text keyboard in the sections. The main Search screen's docked keyboard is built for the remote.
- **History:** the AI-09-C1 commit `97fba7b` stays in history; this change removes its rows from the UI.
