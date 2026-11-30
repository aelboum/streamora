# AI-09-D — Natural-language search with AI ("Ask AI")

Date: 2026-11-29. Branch `feat/ai-09-natural-language-search`, on top of `d04ab35`. Not committed, not installed.

## 1. Owner decisions

| Decision | Choice |
|---|---|
| Trigger | An explicit **"Ask AI"** key on the docked keyboard. The AI is never called while typing. |
| Scope | **Main Search only.** Movies, Series and Live TV keep their fast live title search. |
| AI-suggested titles | Allowed (for people, franchise and "like X" questions) and **matched locally**. Only titles that exist in the catalogue are shown. |
| TV | Gemini is set up on the TV (AI on, consent given, key paired from the phone). |

## 2. Design

```
typed request ──"Ask AI"──► AI 'search' task (Gemini, JSON mode)
                              sent: the request + UI language + fixed instructions
                              not sent: catalogue, titles, playlists, accounts, credentials
             ◄── JSON SearchIntent ── validateIntent (closed value lists; URLs, long tokens and
                                       unknown fields dropped; the user's own text kept as query)
local:  titles → one pass over the name pages (searchMany), up to 2 catalogue matches per title
        filters → planner (runRequest): category facets, words, year, rating, sort
        → "Results from AI" row first; the ordinary title rows below are unchanged
```

**Failure handling:** every failure falls back to the ordinary search and shows a short note. The search is never blocked. This covers:
- AI off, no consent, no key, no route;
- quota, timeout (**8 s**), a network or service error, an answer that is not JSON.

**Cache:** the AI manager's cache, namespace `nl-search`, **30 days**, keyed by the normalised request and language. A repeated request sends nothing.

**Limits:** the usual AI usage limits apply (8 per minute, 200 per day, 1 at a time, the provider's daily budget).

**Cancelling:** a new query, a typed key or leaving the screen drops the pending AI answer (late answers are ignored).

**Adult content:** excluded, as in the rest of Search (adult categories and titles).

**Guide questions** ("what is on tonight"): the note "use the TV guide".

## 3. Files

| File | Change |
|---|---|
| `src/content/ai-search.ts` (new) | `aiSearchSystem`, `aiSearchRequest`, `parseAiSearchAnswer` and `askAiSearch`. `askAiSearch` adds the timeout, the cache options and fallback codes. It never rejects. |
| `src/content/vod-pages.ts` | `VodView.searchMany(queries, maxEach)`: several titles in one name-page pass, with the same accent folding and prefix-first order. Nothing stored changes. |
| `src/screens/search-screen.ts` | The "Ask AI" flow (`askAi`, `showAi`, `dropAi`). AI row first, with per-card art. A 3-row window with ▲/▼ hints (up to 4 rows). An AI note line. New dependencies: `ai`, `lang`, `now`. |
| `src/components/search-keyboard.ts` | An optional wide "Ask AI" key on an eighth row. ▼ from the row above lands on it. |
| `src/ai/tasks.ts` | `search`: `implemented: true`, so it uses the automatic route like the guide tasks. |
| `src/app/bootstrap.ts` | Passes `ai: ctx.ai`, `lang: uiLanguage(t)` and `now` to Search. |
| `src/styles/shell.css` | The "Ask AI" key, the row hints and the AI note. |
| `src/i18n/strings*.ts` | 13 keys × 5 languages (`search.kb.ai`, `search.row.ai`, `search.ai.*`, `search.moreAbove`, `search.moreBelow`). |
| `tests/unit/ai09d-search.test.mjs` (new, 9 tests) | See §4. |
| `tests/unit/ai-foundation.test.mjs` | Implemented tasks are now EPG + search. The `no-route` example now uses `subtitle.translate`, which is still not implemented. |
| `tests/unit/ai09b-search-intent.test.mjs` | The guard now checks that the local parser stays out of the app, and that the `search` task is implemented. |

## 4. Verification (PC)

| Check | Result |
|---|---|
| `npm test` | **618 / 618** |
| `npm run test:build` | 7 / 7 |
| typecheck | clean |
| compat | 179 files, 0 findings |
| `npm run build:all` | release OK (`app.js` 866,614 B), release-check OK, APK OK |

The new tests cover:
- **The request:** it holds only the typed text and the UI language, and the fixed instructions pass the privacy guard.
- **Parsing the answer:**
  - valid JSON and JSON in code fences;
  - text that is not JSON;
  - unknown fields, URLs in titles, an injected query;
  - an invalid type.
- **askAiSearch:**
  - the cache namespace and TTL;
  - error codes passed on;
  - a thrown or rejected call;
  - an empty request;
  - the 8 s timeout and the cached flag.
- **The full AI stack with a fake Gemini:**
  - off by default ("disabled");
  - with consent and a key, the search task runs on the automatic route in JSON mode;
  - no key or account data in the request body;
  - a repeat request comes from the cache.
- **The screen:**
  - the "Ask AI" key exists only with an AI engine;
  - typing never calls the AI;
  - "omar sy" (AI titles: Intouchables, Lupin, a non-existent title) shows only the catalogue matches;
  - genre + country + year + newest goes through the planner;
  - fallback notes for disabled, quota, an unreadable answer, a person without titles, a guide question and an empty request;
  - a late answer after the query changed is ignored;
  - opening an AI result saves the request as a recent search.

## 5. Not verified yet (TV)

- **The real Gemini model:**
  - JSON-mode output quality;
  - its answers in the five languages;
  - free-tier latency from the TV.
  This needs an install and uses the owner's free-tier quota.
- **Memory and time on the TV:** an AI request plus the title-match pass plus the planner pass.
- **How useful the answers are** with this provider's categories: genre coverage is partial (see `docs/AI-09-C1-IMPLEMENTATION-REPORT.md` §2). The suggested titles help for people and franchise questions.

## 6. Limitations

- Genre filters can only use the categories this provider names by genre (French and Dutch sections). Suggested titles and title words do not depend on categories.
- Channels: an AI `live` answer searches channel names by its words; there are no channel category filters.
- Programmes (guide questions) are not answered by the AI search.
- The AI's knowledge of titles is limited to well-known titles; matching is by title words. Provider spellings that differ a lot (for example translated titles) may not match.
- The local parser (AI-09-B) stays unused by the app.

## 7. Follow-up after the TV tests (2026-11-29)

Every item below was tested on the TV by the owner. The result was "all works".

| Owner finding | Fix |
|---|---|
| "the ai answer matches nothing" | Lenient title queries (`titleQueries`): articles, punctuation and accents ignored, and the main title is tried without its subtitle. The AI's instructions say not to use genre or "film" words as title words. If title words block a category search, it is retried once without them. A new line, **"AI understood: …"**, shows how the AI read the request. |
| Voice command | Tizen 3.0 (2017) has no voice API for apps. **Ask AI with an empty box opens the TV keyboard**, whose microphone key dictates the request; Done asks the AI. The TV's dictation only takes **English**. The instructions tell the AI that requests may be misheard speech ("film avic omarsi" means "films avec Omar Sy"). |
| "latest movies" found nothing | A request that is only "newest" uses the provider's **"new" categories**, verified against the real names: NEW ADDED [EN], RÉCEMMENT AJOUTER [FR], NUEVO 2024/2026 [ES], افلام جديدة, and SRS - NEW ADDED [EN]. The candidate limit is shared between these categories. The lists store no "added" date, so newest means newest year. |
| "dutch movies with moroccan actors" ignored the actors | For people or content the filters cannot express, the AI also suggests well-known titles. |
| other, unrelated movies mixed in | When suggested titles are found, the AI row shows **only those titles**. A strict check applies (`titleStartsWith`): the catalogue title must start with the suggested title, with one short tag allowed in front. If none is found, the filter results are shown with the note "showing the closest results". |
| "it should also look in cast for actor names" | **Cast check:** for named people, up to 16 suggested titles are checked against their details' cast (3 requests at a time, cached per session). They are marked "✓ name", removed when the known cast lacks the person, and kept when the cast is unknown. **Series cast:** the series list's cast is kept in new cast pages (`cat.<pl>.series.<gen>-c<k>.json`, index field `cp`, optional). Named people find series by cast. This takes effect after the next series list update; no forced re-download. Movies have no cast in their list. |

**Storage change (approved, option 2):**
- New optional page kind `c`. The file name pattern is now `[inc]`.
- `VodIndexPayload.cp` is optional, so old indexes stay valid.
- `XtreamSeries.cast` is new.
- Movie pages are unchanged.

**Verification (PC):**
- 630 / 630 unit tests, 7 / 7 build tests;
- typecheck, compat (179 files, 0 findings), release check, APK.

The TV runs this build (installed 21:58 UTC).
