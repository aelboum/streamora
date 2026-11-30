# AI-09-B — Intent schema, validation and five-language local parser: report

Date: 2026-11-29
Branch `feat/ai-09-natural-language-search`, based on `fe8a907`.
Status: **Done and verified locally. Not committed. STOP before AI-09-C.**

Legend: **[V]** verified (code / tests), **[M]** measured, **[E]** estimate, **[A]** assumption.

## 1. Files changed and why

All new; **no existing file was modified** [V].

| File | Lines | Purpose |
|---|---:|---|
| `src/content/search-intent.ts` | 165 | The typed `SearchIntent`, closed value sets, limits, `validateIntent()` (the only way into the type: also the gate for AI answers in AI-09-D), `emptyIntent`, `cleanQuery`, `hasFilters` |
| `src/content/search-parser.ts` | 367 | `parseSearchQuery(query, {now, lang?})`: deterministic local parser for en / nl / fr / es / de |
| `tests/unit/ai09b-search-intent.test.mjs` | 200 | 14 tests (about 80 query cases) |
| `docs/AI-09-B-IMPLEMENTATION-REPORT.md` | — | this report |

Reused:
- `foldAccents` from `src/content/epg-fallback.ts` (accent folding with a table, Tizen 3.0 has no
  `String.normalize`);
- the `Lang` type from `src/i18n/strings.ts`;
- the privacy-guard patterns of `ai-manager.ts`, mirrored for the output side of the intent.

No new dependency. No new AI abstraction: the existing `search` task in `src/ai/tasks.ts` (AI-09,
`implemented: false`) is untouched until AI-09-D.

Placement: `src/content/` like the other pure, platform-independent logic (`epg-index`, `vod-pages`). No
DOM, no `tizen.*`, no storage, no network.

## 2. Final intent schema [V]

```ts
interface SearchIntent {
  v: 1;
  source: 'local' | 'ai';
  type: 'movie' | 'series' | 'live' | 'guide' | 'any';
  genres: IntentGenre[];        // ≤ 3 of 21: action adventure animation comedy crime documentary drama
                                //   family fantasy history horror kids music mystery romance scifi sport
                                //   thriller war western news
  countries: string[];          // ≤ 3, ISO 3166-1 alpha-2 of: MA FR NL BE DE ES IT GB US TR IN EG DZ TN
  languages: string[];          // ≤ 2 of: ar en hi (languages that are not just a nationality word)
  yearFrom: number | null;      // inclusive, 1900 … next year
  yearTo: number | null;        // inclusive; from > to → both dropped (no guessing)
  minRating: number | null;     // 0–10, one decimal
  words: string[];              // ≤ 6 title words, lower case, accents folded, ≤ 40 chars each
  people: string[];             // ≤ 3 names as typed ("with Tom Cruise"), ≤ 60 chars; not searchable locally
  titles: string[];             // ≤ 10, AI only (AI-09-D); the parser never fills it
  timeframe: 'now' | 'tonight' | 'tomorrow' | null;
  sort: 'relevance' | 'newest' | 'year' | 'rating';
  query: string;                // the cleaned query (≤ 200 chars), for the fallback title search
}
```

`validateIntent(raw, source, now)`:
- **Rejects as a whole:** non-objects, arrays, strings, an unknown `type`.
- **Otherwise drops each invalid field** and reports it in `dropped`:
  - values outside the closed sets, out-of-range numbers, contradictory year ranges;
  - strings that are too long or contain URLs, e-mail addresses, long tokens, `< > { } \`;
  - duplicates;
  - **every unknown field**, such as "instructions" or "url".
- The result has exactly the schema's keys; prototype pollution through `__proto__` is tested.

## 3. Languages and examples [V]

The app's languages, from code: `export type Lang = 'en' | 'nl' | 'fr' | 'es' | 'de'`
(`src/i18n/strings.ts`; same set as `UiLanguage` and `config.ui.language`). All five vocabularies are
always active, so mixed-language queries work; `lang` is accepted for later tie-breaks.

| Language | Query | Intent (non-default fields) |
|---|---|---|
| en | Find action films from 2023. | movie · action · 2023–2023 |
| en | Show me Moroccan comedy films. | movie · comedy · MA |
| en | Find science-fiction films with Tom Cruise. | movie · scifi · people ["Tom Cruise"] |
| en | Show me the latest episodes of Breaking Bad. | series · words [breaking, bad] · sort newest |
| en | Find crime series released after 2020. | series · crime · from 2021 |
| en | What is on tonight? | guide · tonight |
| nl | Franse komedies na 2020 | comedy · FR · from 2021 |
| nl | actiefilms uit de jaren 90 | movie · action · 1990–1999 |
| nl | marokkaanse films met Saïd Taghmaoui | movie · MA · people ["Saïd Taghmaoui"] |
| nl | wat is er vanavond op tv | guide · tonight |
| fr | films d'action des années 90 | movie · action · 1990–1999 |
| fr | séries policières depuis 2018 | series · crime · from 2018 |
| fr | films note supérieure à 7 | movie · rating ≥ 7 |
| fr | qu'est-ce qu'il y a ce soir | guide · tonight |
| es | películas de terror españolas entre 2010 y 2015 | movie · horror · ES · 2010–2015 |
| es | ciencia ficción antes de 2000 | scifi · to 1999 |
| es | películas con Antonio Banderas | movie · people ["Antonio Banderas"] |
| de | Krimiserien ab 2020 | series · crime · from 2020 |
| de | Kriegsfilme vor 2000 | movie · war · to 1999 |
| de | deutsche Komödien aus den 90er Jahren | comedy · DE · 1990–1999 |
| de | beste Thriller 8+ | thriller · rating ≥ 8 · sort rating |
| mixed | films marocains with Tom Cruise | movie · MA · people ["Tom Cruise"] |
| title | Die Hard / New Girl / The Witcher / Apollo 13 | words only (title search) |

## 4. Supported patterns and known limitations

Supported [V]:
- **Content type:** film / movie / película / Film …; series / serie / reeks / Staffel / episodes /
  aflevering …; channels / zenders / chaînes / canales / Sender / live …; TV guide words and times.
- **Compounds:** "actiefilms", "misdaadseries", "Krimiserien", "Kriegsfilme" (with the German linking
  "s"), "horrorfilm", "Liebesfilme".
- **Two-word phrases:** science fiction, ciencia ficción, dessins animés, ce soir, esta noche, heute
  abend, op tv, im Fernsehen, tv show, top rated, this year / dit jaar / cette année / este año /
  dieses Jahr, last year …
- **Years:**
  - exact ("2023", "from 2023");
  - after (+1: "after / na / après / después / nach");
  - since ("since / sinds / vanaf / depuis / desde / seit / ab");
  - before (−1: "before / voor / avant / antes (de) / vor");
  - between X and Y ("tussen / entre / zwischen … en / et / y / und"), two bare years → range;
  - decades: 90s, 1990s, '90s, 90er, jaren 90, années 90, años 80;
  - this year / last year.
- **Rating:** "rated above 7.5", "rating 8", "note supérieure à 7" (rating word up to 3 words before),
  "8+", "7/10".
- **Sorting:** newest / latest / nieuwste / derniers / últimos / neueste; best / top / beste / meilleurs
  / mejores. Weak: never on its own.
- **People:** "with / starring / met / avec / con / mit" + up to 3 name words, kept as typed. Never
  searched in local lists (they have no cast). Phase C / D resolve people only through titles that
  exist locally.
- **Quoted titles** ("…", “…”, «…») kept as title words.
- **Title searches.** Filler words are removed only when the query has a real search word. A query
  without one ("Die Hard", "New Girl", "The Witcher") stays a title search, word for word, and `query`
  always keeps the original text for the fallback.

Known limitations:
1. **Genre or type words inside a title** ("Action Jackson", "Live Free or Die Hard") are read as
   filters. Phase C must also run a plain title search with `query` (designed in the audit), so the
   title is still found.
2. **Free words after "with" are taken as a name** ("con subtítulos" → people ["subtítulos"]). Harmless
   (people never filter locally), but shown as context; Phase D's AI can correct it.
3. **The vocabulary is fixed** (about 740 entries incl. filler words, 21 genres, 14 countries, 3
   languages). Words outside it become title words. Extending it is a data change.
4. **No spelling tolerance** ("comdey") and no stemming beyond the listed forms.
5. **"tomorrow"** in Dutch and German is "morgen"; "Morgen" as part of a title in a query with other
   search words would be read as a time.
6. **Title words are accent-folded** ("amelie"). Phase C must compare against folded catalogue names
   (the name pages store lower-case names with accents).
7. **Countries** come from nationality words: "French films" means films from France; the original
   language is not inferred.

## 5. Test results [M]

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm run compat` (Tizen 3.0 syntax) | 174 files, 0 findings |
| New tests `ai09b-search-intent.test.mjs` | **14 / 14** (about 80 query cases) |
| Full unit suite `npm test` | **582 / 582** (568 + 14) |
| `npm run test:build` | 7 / 7 |
| `npm run build:all` (Samsung release build, release check, Android APK) | OK; `release-check: OK`; release `app.js` **840,139 B, byte size unchanged**: the parser is not imported by the app yet |

What the tests cover:
- **Languages:** all five, plus mixed-language queries; title-only queries; quoted titles.
- **Year forms:** exact, after, since, before, between, decades, this / last year; out-of-range and
  contradictory years.
- **Malformed and hostile input:** `undefined`, numbers, objects, control characters, emoji, markup,
  5,000-word input, 200 words, URLs and "ignore previous instructions …".
- **Validation:** an AI-style payload with extra fields, unknown values, over-long lists and unsafe
  strings; prototype pollution; rating rounding.
- **Determinism and purity:** same input → same output, no state between calls.
- **Cost:** 2,000 parses in well under a second (54 ms on the PC).
- **Existing search unchanged:** `search-screen.ts`, `vod-pages.ts`, `channel-index.ts`, `bootstrap.ts`,
  `tasks.ts` and `ai-manager.ts` do not import the parser or the intent, and the AI `search` task is
  still `implemented: false`.

Failures during development (all fixed in the new code, no test weakened):
- trailing full stops kept on words ("Cruise.");
- the feminine plural "policières" was missing;
- the "est-ce" filler was missing;
- "année" / "año" was read as a decade;
- the rating word three words back ("note supérieure à 7") was not seen;
- "antes de 2000" lost its "before" because of the "de" in between;
- "pour" and "Jahren" were missing.

## 6. Performance on the Samsung TV [E, from design]

- **One pass, bounded.** At most 30 tokens; query capped at 200 characters; output lists capped. All
  lookups are object-key lookups in tables built once when the module loads.
- **Regular expressions:** simple, anchored, no nested quantifiers (no catastrophic backtracking); the
  longest input is 200 characters.
- **Memory:** a few kilobytes for the tables; per query only the token array and the intent (< 2 KB).
- **No catalogue access.** No full-catalogue scan, no storage reads or writes.
- [E] On the PC, 2,000 parses take 54 ms (≈ 0.03 ms each). The Samsung's CPU is much slower; a
  50–100× factor still gives a few milliseconds per query, negligible next to the 0.3–3 s catalogue
  title pass [M from earlier stages]. To be measured in AI-09-E.

## 7. Confirmations

- No network calls: the parser and validation have no I/O.
- No Gemini or other AI API calls; no API keys or credentials.
- No UI change; no existing file changed; no change to playback, playlists, EPG or the existing
  search.
- No Cloudflare / staging / production change; nothing installed on the TV; no release or deployment.
- No commit, push or merge.
- The excluded personal files (WhatsApp screenshot, `docs/evidence/channel-census.json`,
  `docs/EPG-CHANNEL-CENSUS.md`) were not touched and stay untracked.

Working tree: the 3 excluded files, `docs/AI-09-AUDIT-REPORT.md` (Phase A), and the 4 new AI-09-B
files (2 source, 1 test, this report). All untracked.

## 8. Open points for a decision

1. **Vocabulary scope.** 21 genres, 14 countries (chosen for this provider's content: FR, MA, NL …), 3
   languages. Add more (for example PT, PL, Arabic-language countries, Kurdish)? It is a data change, but
   each addition costs a little matching precision.
2. **People without AI.** With AI off, "films with Tom Cruise" can only show nothing or a hint. Proposal
   for Phase C: show "Search by actor needs AI" plus a plain title search of the name.
3. **Commit timing.** AI-09-A (audit) and AI-09-B are ready for a local commit on this branch when you
   approve.

STOP: AI-09-C not started.
