# AI-09 — Natural-language search: audit and feasibility (Phase A, read-only)

Date: 2026-11-29
Branch `feat/ai-09-natural-language-search`, commit `fe8a907`.
Status: **Read-only audit. No code, configuration, dependency or API change. Waiting for approval.**

Legend: **[V]** verified in code / repo docs, **[M]** measured earlier on the UE50MU6100 (repo docs),
**[E]** estimate, **[A]** assumption that needs verification.

## Executive summary

Natural-language search is feasible on the UE50MU6100 **if the AI only translates the question into a
small, validated search intent, and the app does all searching locally** over the indexes it already
has.

The AI stack built in AI-02 and AI-08 is reusable as is: a `search` task is already declared for AI-09
with JSON output, and the router, privacy guard, usage limits, cache and Gemini adapter all exist.

Three facts shape the design:
1. **Movie list entries carry only** name, category, year, rating and date added. Genre is in the list
   for series only; cast and plot exist only in per-title details, which are fetched from the provider
   one title at a time [V]. So "Tom Cruise" or "Moroccan comedy" cannot be filtered from local fields
   alone. The usable local signals are provider **category names** (they carry country and genre:
   "|FR| COMEDIE", "MAROC …"), titles, year and rating.
2. **Full scans are slow on the TV:**
   - a title scan over all 108,521 movies takes about 3 s (260–330 ms per name page, 11 pages) [M];
   - filtering every movie by year would need all 109 item pages, about 20–30 s [M].
   Year and rating filters must therefore run on a **narrowed candidate set** (categories and/or title
   hits), or on a small year/rating index added later.
3. **AI is off by default** and needs the user's own key and consent [V]. A **local rule-based parser**
   for common patterns (type, year, genre and country words in 5 languages) makes the feature useful
   without AI; AI adds understanding of free phrasing and "known titles" suggestions.

For people and titles the AI can contribute knowledge without inventing catalogue entries. For "films
with Tom Cruise" it proposes a short list of title names, and the app shows only those **found in the
local catalogue**.

## 1. Existing AI architecture [V]

| Part | File | What it does |
|---|---|---|
| Task router / manager | `src/ai/ai-manager.ts` (399 lines) | `runTask(task, request, {cache, ttlMs})`: master switch, task capability, **privacy guard** (`privacyViolation`: URLs, e-mails, API keys, `AQ.` tokens, `password=`-style text, tokens ≥ 40 chars → refused, nothing sent), prompt size cap, route primary → fallback, consent per data group, credentials, model list and choice, cache, usage slot, retries. Never throws; returns `{ok, text, provider, model, usage, cached, fallback}` or `{ok:false, code}`. Logs codes / figures only |
| Tasks | `src/ai/tasks.ts` | **`search`** declared: `requires: 'text.generate'`, `json: true`, `implemented: false`, `stage: 'AI-09'` |
| Types | `src/ai/types.ts` | `AiTextRequest {system, prompt, maxOutputTokens, temperature, json}` |
| Gemini adapter | `src/ai/gemini-provider.ts` | `generateContent`, `responseMimeType: application/json` when `json`; capabilities from the model list; data group `google`; key on the device (personal / development use, `distributionSafe: false`) |
| Gateway adapter | `src/ai/gateway-provider.ts` | EliteStream AI service client; `AI_GATEWAY_URL = ''`: no service deployed, shown as not available |
| Limits | `src/ai/ai-config.ts` | 8 requests / min and 200 / day (all providers), 1 in flight, 30 s timeout, 400 k response cap, 2 retries, prompt ≤ 60,000 chars, quota cooldown 60 s |
| Usage | `src/ai/usage-manager.ts` | daily counters, per-provider budgets, quota pauses (KV) |
| Cache | `src/ai/ai-cache.ts` | `ai-cache.json`, ≤ 2,000 entries / 1.5 M chars, default TTL 7 days, key = hash(provider, model, namespace, task, request) |
| Settings / consent | `src/ai/ai-settings.ts`, `screens/ai-settings-screen.ts` | everything off by default; consent per data-processing party; per-task routes; budgets |
| Key entry | `src/ai/pairing/*`, `screens/ai-phone-pair-screen.ts` | API key from the phone (QR, end-to-end encrypted) into `tizen.keymanager` |
| HTTP | `src/api/ai-http-client.ts` | https allow-list, header-only keys, size cap, own timeout |

## 2. Reusable AI-08 components [V]

- **Request pattern.** `aiInfoRequest()` (`screens/ai-info-overlay.ts:76`) builds `{task, req}` with a
  system rule text, a short prompt, `maxOutputTokens: 512`, `temperature: 0.3`. It also chooses the
  reply language from the UI language (`uiLanguage(t)`). AI-09 needs the same shape with `json: true`.
- **Overlay states.** "Thinking", answer with provider / model, "not set up", errors with "Try again",
  late answers dropped. Reuse the state handling and texts, not the overlay itself (results belong in
  the search screen).
- **Everything below the task.** Cache namespace + TTL per feature, the "AI guess" labelling
  convention, privacy guard, usage and routing. **No new provider code, keys or configuration are
  needed.**

## 3. Catalogue and search architecture [V, M]

| Data | Structure | Size on the TV | Searchable today |
|---|---|---|---|
| Movies | paged `VodView` (`content/vod-pages.ts`): index + item pages (1,000 rows `[id, name, imgPfx, imgRest, year, rating10, ext, genre, flags]`) + name pages (10,000 lower-case names); ≤ 8 item pages in memory (LRU) | 108,521 [M] → 109 item pages, 11 name pages | `search(query, max, onProgress)`: word-contains over name pages, one page at a time, cancellable; prefix hits first |
| Series | same, section `series`; `genre` filled from the list | ~25,000 (owner figure) | same |
| Categories | in the index: category list with position runs (`byCategory(id)` → `ListRef`) | a few hundred | not searched today |
| Live channels | `LiveCatalogue` in memory; `content/channel-index.ts` | 582 visible, 21,991 total | `channel-index` search: 26 ms for "first 3 chars" over 21,986 channels [M] |
| TV guide | `EpgPayload` of the active playlist in memory; `nowNext`, `programmesBetween` (`content/epg-index.ts`) | 184 channels with a guide | not searched by title today |
| Details | `MediaDetails` (plot, genre, director, cast, …) per title, fetched from the provider | not stored for the catalogue | no |

Existing search screen (`screens/search-screen.ts`, Stage 7B.2):
- **Layout:** query box, then result rows Channels / Movies / Series, plus recent-search chips.
- **Rules:** results appear only from lists that were opened once (nothing is downloaded); adult
  entries are left out.
- **Entry points:** `createSearchScreen(d, nav, initialQuery)` already supports starting a search (K:
  "Search in Movies & Series" from the TV guide).

Measured costs on the TV [M] (`COMPREHENSIVE-FUNCTIONAL-AUDIT.md`, `STAGE-11-MOVIES-SERIES-REPORT.md`):

| Operation | Cost |
|---|---|
| Movie search, common prefix, 2,000-hit cap | 281–337 ms |
| Movie search, rare word / no hit (full 11-page scan) | 2,851–3,677 ms |
| All movies by year (all 109 item pages) | ≈ 20–30 s, which is why sorting is limited to categories of ≤ 5,000 |
| Live channel search | 26 ms |

Input and language: Samsung IME preferred, app keyboard as fallback (`text-entry-overlay.ts`). 5 UI
languages (en, nl, fr, es, de) with a completeness test (`i18n-languages.test.mjs`).

## 4. Recommended natural-language search design

```
query ──► [local parser] ──┐
   │                       ├─► intent ─► validate ─► local query planner ─► rank ─► search-screen rows
   └──► [AI: runTask('search', json)] ──┘   (schema)    (categories ∩ titles ∩ year/rating, guide)
                 (optional, only the query text is sent)
```

1. **Query** typed in the search screen; a new "Ask" mode / chip, not a new screen.
2. **Local parser first** (no network). It handles years ("2023", "after 2020", "90s"), type words
   (film / movie / série / serie / Film …), genre words and country / language words from a fixed,
   multilingual vocabulary. Matching titles keep working as today.
3. **AI (when on, consented and configured).** `runTask('search', {system, prompt: query, json: true,
   maxOutputTokens ≈ 300, temperature 0})`.
   - The system text fixes the schema and the allowed vocabularies.
   - Only the query text and the UI language are sent.
   - Cached per normalised query + language (namespace `nl-search`, TTL 30 days).
4. **Intent schema** (validated field by field; unknown fields dropped; any failure → parser result or
   plain title search):
   - `type`: movie | series | live | guide | any;
   - `genres[]` ≤ 3 and `countries[]` ≤ 3 (ISO 3166 codes) from fixed lists;
   - `yearFrom` / `yearTo` (1900 … next year);
   - `minRating` (0–10);
   - `words[]` ≤ 5 (title words);
   - `titles[]` ≤ 10 known titles (only for people / franchise questions);
   - `timeframe`: now | tonight | tomorrow (guide only);
   - `sort`: relevance | newest | year | rating.
   - Strings ≤ 60 chars, no URLs (privacy guard on the output as well).
5. **Local query planner** (pure TypeScript, platform-independent, cancellable):
   - Categories: genre / country map to the provider's category names through the same kind of
     keyword table as `guide-countries.ts` (category tags "|FR|", "MA", and genre words in 5 languages);
     the candidate set is the union of their position runs (`byCategory`).
   - Titles / words: one shared pass over the name pages (≤ 11 pages, ~3 s worst case, progressive
     results), intersected with the categories when both are given.
   - `titles[]` from the AI: matched against the catalogue in the same pass. **Only titles that exist
     locally are shown**; nothing is invented.
   - Year / rating: applied **only to the candidates**, reading their item pages with `ensure`. Cap: if
     the candidate set would need more than ~8–10 item pages, the app shows the first results and
     offers "narrow down" instead of reading the whole catalogue. Option for phase C: a compact
     per-position year / rating facet written when a list is refreshed (≈ 2 bytes per title, about
     220 KB for 108 k movies), which makes year filters over the whole catalogue a single small read.
   - Live / guide: channel names via `channel-index`; "what's on tonight" from the in-memory guide
     (`programmesBetween`) for channels with a guide, optionally filtered by words or genre in the
     programme title. Only channels with guide data can answer, and the result says so.
   - Ranking: title prefix > title contains > category match; then the requested sort; at most ~50
     shown per row.
6. **Fallback.** AI off, no key, quota, timeout or malformed JSON leads to the local parser result,
   then to today's title search. The user is told quietly ("Searched without AI") and never blocked.

## 5. Samsung memory and performance analysis

| Step | Memory | Time [M / E] |
|---|---|---|
| Local parser | negligible | < 5 ms [E] |
| AI request | one request / response of < 2 KB | network + model: ≈ 1–3 s [A, to measure on the TV] |
| Category candidates | position runs only (no item copies) | < 10 ms [E] |
| Title pass | one name page (~10,000 names) at a time | 0.3 s (prefix) … 3.4 s (full scan) [M] |
| Year / rating on candidates | ≤ 8 item pages in the existing LRU | ≈ 200–300 ms per page [E from 20–30 s / 109 pages] |
| Guide "tonight" | existing payload in memory | < 50 ms for 184 channels [E] |
| Results | ≤ 50 cards per row (existing row component) | as today |

Rules:
- **No full catalogue copy.** The engine holds positions and pages from the existing view and cache.
- **Cancellation.** Every new query or Back cancels the previous one (`SearchJob.cancel`, AI request
  `abort` / late answers dropped, as in AI-08).
- **Progressive results** (`onProgress`) keep the UI responsive. This also fixes audit finding F-1
  (results only after the full scan).
- **Response handling.** Prompt ≤ 1 KB (query ≤ 200 chars); response capped (≈ 2 KB, `maxOutputTokens`
  ≈ 300). `JSON.parse` in try/catch, then schema validation; malformed → fallback (§4.6).
- **No local model**: only the existing text API through `runTask`.
- **Unmeasured** [A]: Gemini round-trip time from the TV, and the item-page read time for year filters
  in large categories. To be measured in phase E.

## 6. Privacy and security assessment

- **Only the user's query text** (and the UI language) reaches the AI provider.
  - Stays local: catalogue entries, categories, titles, stream URLs, credentials and playlist data.
  - The AI never sees what the catalogue contains; it only proposes an intent and, for people / franchise
    questions, well-known title names, which are then checked locally.
- **Accidental exposure:**
  - The existing privacy guard refuses queries with URLs, e-mails, keys, `user=`/`password=`-style text
    and long tokens before anything is sent [V].
  - [A] A user could still type personal words (for example a provider or account name); this is their
    own text, sent only after consent.
  - The consent text for the `google` data group applies. [A] Gemini's free tier may use prompts to
    improve Google products: the consent screen must say so.
- **Output validation:** strict schema, fixed vocabularies, length caps, the privacy guard also on the
  output. [A] Prompt injection through the query can only change the intent within the schema; it cannot
  reach other data or actions.
- **Timeouts / errors:** 30 s request timeout (consider ≈ 8 s for interactive search, as a task-specific
  limit), retries only for transient errors, quota pause after 429, everything mapped to a fallback.
- **Rate limits:** the existing 8 / min, 200 / day and 1 in flight per TV, plus provider budgets.
  - Typing does not send requests: the AI is called only when the user submits.
  - Cached answers do not count against the limits.
- **No new credentials or keys.** The user's existing provider key and route are used; the `search` task
  gets its own route like the AI-08 tasks.

## 7. Multi-platform compatibility

| Platform | State today | Impact |
|---|---|---|
| Samsung Tizen 3.0 | primary; AI-08 dev-tested on the TV; keys in `tizen.keymanager` | engine and UI as designed; ES5-safe code (compat check); IME text entry |
| Android TV / Philips | same web app in the Android shell; IME + touch hints (`touch` flag) | same engine; touch-friendly chip / "Ask" button; key storage per the Android platform's KeyStore |
| LG webOS | not implemented | engine is pure TS (no platform calls); needs the webOS platform adapter (keys, files, input) first |
| Titan | not implemented | same as webOS |

The query planner and parser must only use `VodView`, `ChannelIndex` and `EpgPayload` interfaces: no
`tizen.*`, no DOM. UI differences are input only (remote vs touch; voice input is not part of AI-09).

## 8. Cost and usage estimates [E]

Per AI search:
- input ≈ 350 tokens (system text with schema and vocabularies) + ≈ 20–40 (query);
- output ≈ 80–150 tokens (intent) or ≈ 250–300 (with `titles[]`);
- so ≈ 0.5 k tokens; with cache hits for repeated queries fewer.

Assumed use: 5–20 AI searches per user per day.

| Users | AI searches / day | Tokens / day | Per-TV local limit |
|---:|---:|---:|---|
| 1 | 5–20 | 2.5–10 k | 200 / day, 8 / min |
| 10 | 50–200 | 25–100 k | per TV |
| 50 | 250–1,000 | 125–500 k | per TV |
| 100 | 500–2,000 | 250 k–1 M | per TV |

Free-tier suitability:
- **Direct Gemini (current, implemented).** Each user uses **their own key**, so the free-tier quota is
  per user and nothing is shared: 1, 10, 50 or 100 users cost EliteStream nothing. One user's 20
  searches / day is far below any plausible daily request limit, but this needs verification (below).
- **Shared EliteStream gateway (not deployed).** All users would share one quota or budget. At 50–100
  users, 250–2,000 requests / day may exceed a free tier and would need paid capacity. **Not
  recommended for AI-09**, and no paid service is introduced.
- **To verify before phase D** (in Google AI Studio for the chosen model; providers change these
  without notice):
  - model id (e.g. a current "Flash" model) and whether it supports JSON output;
  - free-tier requests per minute / per day and tokens per minute;
  - free-tier data-use terms (training / human review), for the consent text;
  - regional availability (users in NL / FR / MA).

## 9. Implementation roadmap (each phase needs approval)

Adjusted from the proposal: the engine works without AI first, so the feature is useful with AI off
and the AI part is small.

| Phase | Content | TV needed |
|---|---|---|
| **AI-09-B** | Search-intent schema, validation and the **local rule-based parser** (5 languages, years, types, genres, countries); unit tests with many phrasings; no UI | no |
| **AI-09-C** | Local query planner over `VodView` / `ChannelIndex` / `EpgPayload`: category vocabulary mapping, shared title pass, candidate-only year / rating, guide "tonight", ranking, cancellation, progressive results; performance tests with a 108 k synthetic catalogue; decision on the compact year / rating facet | no |
| **AI-09-D** | `runTask('search')` (implemented: true), prompt + schema text, output validation, cache; "Ask" mode in the search screen, fallback messages, strings in 5 languages | no (fake provider) |
| **AI-09-E** | Samsung: latency (local paths and Gemini round trip), memory, responsiveness, real catalogue; read-only check of the provider's **VOD category names** (needed for the genre / country vocabulary) | yes |
| **AI-09-F** | Android TV / Philips check; notes for webOS / Titan adapters | Android device |

## 10. Risks and unresolved questions

1. **VOD category names are unknown on the PC.** The census covered live categories only. Genre and
   country filtering depends on how the provider names movie / series categories.
   - Needs a read-only look on the TV in phase E (category names only, kept local), or the owner's
     description.
2. **Movie genre and cast are not in the lists.**
   - Genre comes only from category names.
   - Cast comes only from AI title suggestions, checked locally. Accuracy depends on the AI's knowledge
     and on how titles are written in the catalogue (language, year in the name, "4K" tags). Needs
     normalisation like the EPG matching (accents, tags).
3. **Year coverage.** It is unknown how many items have a `year` from the provider [A]. Year-only
   filters may miss items without one.
4. **Full-scan latency.** A rare-word title pass takes about 3 s on the TV [M]. Progressive results
   hide most of it; the facet index (phase C decision) removes the 20–30 s year case.
5. **Gemini from the TV is not yet live-verified** (AI-02 report: live test outstanding; AI-08
   dev-tested).
   - Round-trip time and JSON mode must be measured in phase E.
   - [A] Tizen 3.0 sends no CORS preflight for packaged apps (C8-C1 probe), so transport should work.
6. **Free-tier limits and terms** must be checked for the chosen model (§8).
7. **Series "latest episodes".** Episode lists come from per-series details (network per series).
   "Latest episodes of Breaking Bad" means: find the series locally, then open its details. Fine for
   one series, not for "all new episodes".
8. **"What is on tonight"** works only for the 184 of 582 channels that have a guide, and only from the
   guide in memory.
9. **Adult content.** The existing search excludes adult entries; the planner must keep that rule and
   the PIN lock.
10. **AI is off by default** and needs a key and consent. Most value must come from the local parser
    and engine.

## Repository state and files

- Branch `feat/ai-09-natural-language-search`, HEAD `fe8a907`.
- Working tree: only the 3 excluded personal files untracked (WhatsApp screenshot,
  `docs/evidence/channel-census.json`, `docs/EPG-CHANNEL-CENSUS.md`), plus this report.

Files inspected (read only):
- **AI:** `src/ai/ai-manager.ts`, `tasks.ts`, `types.ts`, `ai-config.ts`, `gemini-provider.ts`,
  `gateway-provider.ts`, `usage-manager.ts`, `ai-cache.ts`, `ai-settings.ts`, `ai-engine.ts`,
  `provider-registry.ts`; `src/screens/ai-info-overlay.ts`, `ai-settings-screen.ts`.
- **Catalogue and search:** `src/screens/search-screen.ts`, `text-entry-overlay.ts`;
  `src/content/vod-pages.ts`, `channel-index.ts`, `epg-index.ts`; `src/models/content.ts`;
  `src/services/vod-service.ts`; `src/i18n/languages.ts`; `src/app/bootstrap.ts`.
- **Docs:** `docs/AI-02-MULTI-PROVIDER-REPORT.md`, `docs/AI-08-PLAN.md`,
  `docs/COMPREHENSIVE-FUNCTIONAL-AUDIT.md`, `docs/STAGE-11-MOVIES-SERIES-REPORT.md`,
  `docs/SAMSUNG-BUILD-REPORT-0.3.5.md`.

Confirmation:
- No implementation change: no source, configuration or dependency change.
- No AI API call, no key.
- No build or install, no Cloudflare access, no EPG change.
- No commit, push or merge.
- The only new file is this report.

STOP: waiting for approval before AI-09-B.
