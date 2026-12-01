# Universal Subtitle Engine: implementation log

Companion to `docs/UNIVERSAL-SUBTITLE-ENGINE-AUDIT.md`. One section per phase.

## Owner decisions (2026-11-30)

1. **Budget:**
   - €0 for OpenSubtitles: no subscription;
   - the provider abstraction must allow upgrading later without architectural changes;
   - provider quotas are never bypassed.
2. **Cloudflare:**
   - planning for Workers, D1, R2 and secrets is approved;
   - nothing paid is enabled without explicit approval; free-tier capabilities are preferred.
3. **AI generation (S7):** dropped for now.
   - IPTV credentials stay exclusively on the TV and are never sent to the subtitle backend.
   - No full films are ever downloaded with viewers' credentials.
4. **Caching:** only within each provider's permissions; conservative until licensing is verified.
   Restrictions are documented per provider.
5. **Accounts:**
   - EliteStream stays anonymous: no registration or login;
   - abuse protection uses anonymous installation ids, IP rate limits, throttling and server-side
     validation;
   - no unnecessary tracking.
6. **SubDL:** stays excluded (Stage 7F decision).
7. **OpenSubtitles verification:** verify with a real authorised key before S3. Document quotas,
   authentication, download restrictions, commercial terms, and caching and redistribution rights.
   Nothing is assumed.
8. **S1:** approved.

## S1: architecture and provider abstraction (built 2026-11-30)

### Files

| File | Content |
|---|---|
| `src/subtitles/types.ts` | `Cue`, `ParseResult`, `SubtitleQuery`, `SubtitleCandidate` (language, format, forced, hearing-impaired, release, fps, hash match, downloads, internal confidence), `ProviderError` / `ProviderStatus` (availability, quota left, reset time), `SubtitleProvider` (languages, formats, status, search, download; never rejects) |
| `src/subtitles/parse.ts` | SRT and WebVTT parsers (details below); `detectFormat`; `parseSubtitle` |
| `src/subtitles/timing.ts` | `videoMs = subtitleMs × rate + offsetMs`; frame-rate correction (`rateForFps`, `suggestRate`); nudge (`nudged`, 500 ms steps, ±10 min) |
| `src/subtitles/scheduler.ts` | `buildTrack` (overlapping cues flattened into non-overlapping segments, shown together); `segmentAt` (binary search); `createCueScheduler` |
| `src/subtitles/providers.ts` | `searchAll`: parallel providers with failure, timeout and rate-limit isolation; `providerReady`; `dedupe`; confidence order |
| `tests/unit/subtitles-s1.test.mjs` | 11 tests |

**Parser details:**
- **Input tolerated:**
  - BOM, CRLF / CR line ends, missing blank lines and cue numbers glued to the previous text;
  - `,` or `.` before milliseconds, 1–3 digit milliseconds, missing hours;
  - SRT `<i>` / `<font>` tags and `{\an8}`;
  - WebVTT `NOTE` / `STYLE` / `REGION` blocks, cue settings, and voice, class and timestamp tags;
  - HTML entities.
- **Output:** plain text only; control characters are removed. Text is shown with `textContent`,
  never as HTML.
- **Limits:**
  - 2 M characters of input, 20,000 cues, 1,000 characters per cue;
  - a cue lasts at most 60 s, so a broken end time can't cover the film.
- **ASS / SSA:** reported as unsupported for now.

**Scheduler details:**
- **Input:** fed by the player's position reports (`update(positionMs, playing)`); the VOD screen
  ticks once a second.
- **Between reports:** it runs its own clock and wakes exactly at the next cue boundary (at least
  every 2 s while playing, never while paused).
- **Seeks and jitter:** a report less than 350 ms behind its clock is treated as report jitter
  (no flicker); larger jumps are seeks.
- **Output:** text via `emit`, only on change. This is the same contract as the engines'
  `{type:'subtitle', text}`, so the existing Samsung and Android renderers show it unchanged.
- **Cleanup:** `destroy()` clears the text and all timers.

**Not changed:** players, engines, VOD controller and screens. The new code is not imported by the
app yet, so the app bundle is byte-identical (`app.js` 848,260 B before and after). Wiring into the
VOD player comes with the first real subtitle source (S3), behind the track sheet.

### Tests and checks

| Check | Result |
|---|---|
| `node --test tests/unit/subtitles-s1.test.mjs` | 11/11 pass |
| `npm test` (all unit tests) | 654/654 pass (643 before + 11) |
| `npm run test:build` | 7/7 pass |
| `npx tsc --noEmit` | clean |
| `npm run compat` (ES5 / Tizen rules) | 185 files, 0 findings |
| `npm run check:release` | OK |
| `npm run build:all` | Tizen release 0.3.5 and Android APK built |

No physical TV test was done in S1. There was nothing to test on the TV, because the app does not
use the new code yet.

### Memory and performance

Measured in Node on the PC (V8). The TV's WebKit will differ; this is to be measured on the TV in
S3.

- **Size:** a 2-hour SRT with 1,800 two-line cues is 181 KB of text.
- **Speed:** parse about 23 ms; `buildTrack` 0.5 ms.
- **Memory:** cues plus track take about 1.1 MB of heap; the raw text can be dropped after parsing.
  That is under 1 % of the 150 MB work floor.
- **Lookup:** O(log n) per boundary; one timer at a time; no work while paused.

### Unresolved

- **Engine subtitles:** while an external subtitle is on, the engine's embedded subtitle must be
  off. The player already starts with subtitles off; the switch is S2/S3 work in the track sheet.
- **Timing accuracy on Tizen:** to be measured in S3. AVPlay reports the position once a second;
  the scheduler interpolates.
- **ASS / SSA:** not parsed. They are rare as downloads, but an ASS-to-text conversion could be
  added in S3 if a provider returns them.
- **OpenSubtitles facts:** still unverified (owner decision 7). Needed before S3.

### Next recommended phase

**S2: embedded subtitle detection in the shared service.**
- An embedded-track provider built from `media-probe` and `track-info` (language, forced, SDH,
  format, image vs text);
- one `SubtitleService` that lists embedded tracks first and later merges online results;
- the track sheet shows forced, SDH and format;
- no network.

In parallel, the owner creates the OpenSubtitles account and API key for the S3 verification.

## S2: shared subtitle service and embedded subtitles (built 2026-11-30)

Owner decision 9 (2026-11-30): S1 accepted, S2 approved. No deployment, no TV installation, no
commit without approval.

### What changed

| File | Change |
|---|---|
| `src/subtitles/service.ts` | **New.** `createSubtitleService`: menu rows (`options`), the current choice (`active`), `select`, the text to draw (`text`), position reports (`position`), `syncTracks`, `addExternal` / `removeExternal`, `nudge`, `reset` (new title), `destroy` |
| `src/screens/track-sheet.ts` | Subtitle rows come from the service when given: embedded first, then external; at most one check mark. `TrackRow` gains `key`; `open` / `update` take optional rows; `externalLabel` added. Without service rows, the sheet builds exactly the rows it built before |
| `src/screens/vod-player-screen.ts` | Picks, the automatic choice at title start, cue drawing and the position all go through the service. The screen exposes `subtitles()` (S3 adds external subtitles through it). The next episode resets the service; closing the player destroys it |
| `src/screens/vod-screens.ts` | Passes the app clock (`now`) to the player screen (one line) |
| `tests/unit/subtitles-s2.test.mjs` | **New.** 7 tests (below) |

Not changed: the engines (AVPlay, Media3), `vod-controller.ts`, `media-probe.ts`, `track-info.ts`,
`track-prefs.ts`, i18n strings and CSS.

### Requirements

1. **Embedded tracks first.** `options()` lists the engine's text tracks in file order, then external
   subtitles in the order added.
2. **Existing file inspection reused.** The rows are built from `VodController.tracks()`, which is the
   engine list merged with the file's own track table (`media-probe.ts` → `track-info.mergeProbe`).
   The service adds no probing of its own.
3. **Language, format, forced, hearing-impaired.**
   - Each option carries `language`, `langExact`, `format` (codec), `forced`, `hearingImpaired`,
     `image` (PGS / VobSub / DVB) and `name`, all as the file states them. Nothing is guessed.
   - The existing row labels already show them ("Dutch · Forced · SRT", "English · SDH · SRT",
     "English · Image · PGS"), and they are unchanged.
   - External rows add the release name and the provider.
4. **Existing menu.** The same Audio & subtitles sheet ([CC] button). No new screen or keys.
5. **Samsung and Android behaviour preserved.**
   - Embedded picks still call `selectTrack('text', id)` and Off calls `selectTrack('text', -1)`, as
     before.
   - Cues still come from the engine event, and row texts are identical.
   - The existing player tests (`vod-ui.test.mjs`, Stage 7E / 7F track tests) pass unchanged.
6. **External subtitles without redesign.**
   - An external subtitle is an `ExternalSubtitle {key, provider, language, format, forced,
     hearingImpaired, name, track, timing?}` handed to `addExternal`.
   - S3 only has to fetch, parse (S1) and add. The menu, exclusivity, scheduling and nudge already work.
7. **Never two subtitle sources on screen.**
   - **Picking external:** the engine's subtitles are turned off (`selectTrack('text', -1)`) and the
     engine's cue is cleared from the screen at once.
   - **While external is on:**
     - cue text from the engine is ignored;
     - if the engine turns a track back on by itself, the service switches it off again (at most 3
       times per pick, so it can never loop with the engine);
     - the menu marks only the external row, even while the engine still reports a track as on.
   - **Picking embedded or Off:** the external scheduler is destroyed (cue cleared, timers stopped)
     before the engine is told. An engine cue that arrived during the external subtitle is not drawn
     afterwards; the engine's next cue is.
   - **Next episode and closing:** the next episode drops external subtitles, and closing the player
     leaves no timers.
8. **Preferences preserved.**
   - The stored preference stays `prefs.tracks = {audio, text}`, with the same keys and meaning:
     `text` is a language code, and `''` means Off.
   - Picking an external subtitle stores its language, like an embedded pick.
   - The automatic choice at title start is unchanged (`preferredText`, now applied through the
     service).
9. **Tests:** see below.

### Tests and checks

| Check | Result |
|---|---|
| `node --test tests/unit/subtitles-s2.test.mjs` | 7/7 pass |
| `npm test` (all unit tests) | 661/661 pass (654 before + 7) |
| `npm run test:build` | 7/7 pass |
| `npx tsc --noEmit` | clean |
| `npm run compat` (ES5 / Tizen rules) | 186 files, 0 findings |
| `npm run check:release` | OK |
| `npm run build:all` | Tizen release 0.3.5 and Android APK built |

The new tests cover:
- the order and flags of the options, using a real `mergeProbe` table: forced, SDH, PGS, and an
  engine-only list;
- exclusive selection: embedded to external to embedded to Off, with cue timing on a fake clock;
- engine cues ignored, and a stale engine cue not redrawn after switching back;
- the `syncTracks` re-assert cap;
- duplicate position reports not counted as seeks; pause and seek;
- reserved keys, replace and remove, reset and destroy, with no timers left;
- the sheet rows: embedded labels identical to before S2, external row after them, one check mark,
  keys returned;
- a full player run in the real sheet with the fake engine: picks, the engine re-enabling a track,
  preferences, and no timers after close.

One defect was found by the player test and fixed before this report: picking an external subtitle
left the engine's last cue on screen until the first external cue.

No physical TV test was done (owner instruction: no TV installation yet).

### Memory and performance

- **Size:** the app bundle grew from 848,260 B to 853,334 B (+5 KB: service, scheduler and timing
  now reach the app). The parser is not in the bundle yet.
- **Embedded-only playback:** no extra timers and no extra work per cue. Per state change, one string
  comparison and one position comparison.
- **External subtitle on:** one scheduler with a single timer, as measured in S1. About 1.1 MB for a
  2-hour subtitle (PC measurement).

### Unresolved

- **AVPlay off-state flags:** whether AVPlay reports no selected text track after
  `selectTrack('text', -1)` is unverified on the TV. If not, the service switches the engine off at
  most 3 times per pick and keeps ignoring its cues, so the screen stays correct either way.
- **Picture subtitles (PGS / VobSub):** these are drawn by the engine, if at all. The service only
  marks them (`image`); nothing changed there.
- **Android Media3:** whether it re-selects a default text track after a track change is unknown.
  The re-assert handles it.
- **Preference across sources:** the preference remembers a language, not a source. If an external
  subtitle in language X was chosen, the next title picks an embedded X track when one exists, and
  stays off otherwise. Automatically fetching an external subtitle for the preferred language is an
  S3 decision.

## S3 prerequisites: OpenSubtitles (owner action needed)

Nothing below has been verified with a real key yet (owner decision 7). Items marked [U] are what
OpenSubtitles' public documentation is understood to say, and must be confirmed during the
verification run before any S3 code depends on them.

### What to create

1. **Account.** An opensubtitles.com account owned by the project (not a personal viewer account).
   Free tier only (decision 1).
2. **API key type.** An **API consumer** created under the account's profile ("API consumers" /
   "New consumer") on opensubtitles.com. This gives an **Api-Key** for the REST API
   `https://api.opensubtitles.com/api/v1`.
   - It is **not** a VIP subscription or a "VIP API" key, and needs no payment.
   - App name: `EliteStream`. The API expects a `User-Agent` naming the app and version, for example
     `EliteStream v0.3.5` [U].
   - New consumers may start in a development mode with lower limits until approved [U].
3. **Login (only if approved separately).** Downloads are counted per user or per IP, and a logged-in
   account gets a higher daily download count than anonymous use [U]. Using the project account's
   username and password for a login token is a separate owner decision, because every viewer would
   then share that one account's daily quota.

### Where the key lives

Only in the relay Worker, as an encrypted secret. Never in the TV or Android app, the repo, logs or
chat. From `relay/`:

```
npx wrangler@4 secret put OPENSUBTITLES_API_KEY
```

Wrangler prompts for the value, so it never appears in the shell history.

Only if the login option above is approved:

```
npx wrangler@4 secret put OPENSUBTITLES_USERNAME
npx wrangler@4 secret put OPENSUBTITLES_PASSWORD
```

Non-secret settings go in `relay/wrangler.toml [vars]` in the S3 change:
`OPENSUBTITLES_USER_AGENT = "EliteStream v0.3.5"`.

Existing setup that already covers S3:
- `run_worker_first = ["/v1/*"]` covers new `/v1/subs/...` routes;
- Worker secrets are free.

Optional, decided in S3 with free-tier checks:
- **Rate limiting:** the Workers Rate Limiting binding (`[[ratelimits]]`) for per-IP and
  per-install-id throttling. Free-plan availability is to be confirmed [U].
- **D1:** only for quota and abuse counters (no subtitle files). Within the free tier.
- **R2:** not needed while caching and redistribution rights are unverified (decision 4).

### Verification run (before S3 code)

With the secret set, a one-off script run from the PC (key read from the environment, never printed)
records:

| Item | How |
|---|---|
| Authentication | `GET /infos/formats` and `GET /subtitles?imdb_id=…` with `Api-Key` + `User-Agent`; status codes |
| Search quota and rate limit | response headers (rate-limit headers, `429` behaviour) on a few spaced requests |
| Download quota | `POST /download` for one file: the response's remaining / reset fields [U], anonymous vs. logged in (if approved) |
| Download link | lifetime and host of the returned link; whether the TV can fetch it (Tizen TLS, see the Wikidata finding) or the Worker must relay it |
| Commercial use | the terms page and the consumer's status; whether a free consumer may serve a distributed app |
| Caching and redistribution | the terms on storing downloaded files and serving one download to several viewers |

The results go into the audit's provider matrix as [V], and S3 is planned from them. If the terms do
not allow a free consumer in a distributed app, S3 stops and the owner decides.

### Verification results (2026-11-30, real key)

**Method:**
- The owner set the Worker secret `OPENSUBTITLES_API_KEY`; `wrangler secret list` shows it.
- A throwaway verification script ran as a `wrangler dev --remote` preview under the relay Worker's
  name, so the secret was bound. It was not deployed: production and its routes were not touched.
  The preview was stopped afterwards, and the script lives outside the repo.
- The key and the subtitle text were never printed.
- Calls made:
  - 2 API reads;
  - 1 search (The Matrix, IMDb 0133093, English);
  - **1 download** (file_id 12648616), which used 1 of the daily download quota.
- No login was used.

| Item | Result | Status |
|---|---|---|
| Authentication | `Api-Key` header + `User-Agent: EliteStream v0.3.5`: `GET /infos/formats` 200, `GET /subtitles` 200, `POST /download` 200. No login token needed for search or download. | [V] |
| Account level | response headers `x-vip: false`, `x-vip-consumer: false`, `x-vip-user: false` (free consumer) | [V] |
| Request rate limit | `ratelimit-limit: 5`, `x-ratelimit-limit-second: 5`: **5 requests per second** | [V] |
| Search | 67 English results for The Matrix (50 per page). Per result: `language`, `hearing_impaired`, `foreign_parts_only` (forced), `fps`, `ai_translated`, `machine_translated`, `from_trusted`, `download_count`, `release`, `files[].file_id`, `feature_details` | [V] |
| Search caching | search answers carry `cache-control: public, max-age=86400` and come from OpenSubtitles' Cloudflare cache | [V] |
| Download quota | `POST /download` answered `requests: 1, remaining: 99`: **100 downloads per day** with this key and no login. The response includes `reset_time` and `reset_time_utc`, and the quota renews at **23:59:59 UTC** daily. | [V] |
| Quota scope | whether the 100 are counted per key, per consumer or per requesting IP | [U]: one call cannot tell |
| Download link | `https://www.opensubtitles.com/download/<id>/subfile/<name>.srt`, served as `text/plain; charset=utf-8`. The test file was 87,593 B and valid SRT. `sub_format: srt` conversion is honoured, and output formats include srt and webvtt. | [V] |
| Link lifetime | not measured | [U] |
| TLS for the TV | api. and www.opensubtitles.com use Google Trust Services WE1 → GTS Root R4, **cross-signed by GlobalSign Root CA**. This is a different chain from the Let's Encrypt chain the TV rejects (Wikidata). An old GlobalSign root is likely trusted on Tizen 3.0. | chain [V]; TV fetch [U] until a TV test |
| Commercial use | the terms page answers 403 to automated clients (`/en/tos`), and the API docs URL answers 404 | [U]: owner to read while logged in |
| Caching and redistribution | not stated in any API response. The file link carries `cache-control: public, max-age=3155695200`, but a cache header is not a licence. | [U]: conservative rule stays (decision 4): no sharing between viewers, no R2 storage |

**Consequences for S3 (proposal, not built):**
- **Quota sharing:** with €0, all viewers together share about 100 downloads a day, if the quota is
  per key. S3 must therefore count downloads per install and per IP, stop cleanly when the quota is
  used (`remaining` / `reset_time_utc` map onto `ProviderStatus`), and never retry past it.
- **What goes through the Worker:** search and `/download` (the key stays server-side). The file
  itself can be fetched by the TV straight from the returned link if the TV accepts the GTS chain;
  otherwise the Worker relays the file without storing it.
- **Open before S3 code:** commercial-use terms and the quota scope (owner).

### Owner decisions after verification (2026-11-30)

S1 and S2 are accepted and stay uncommitted. The OpenSubtitles authentication, search and download
tests are accepted. **S3 is not to be implemented yet.** No commits, pushes, deployments or TV
installations are authorised.

10. **Key:** keep the free API consumer key.
11. **Quota:** initially accept the 100-download daily allowance.
12. **Quota scope:** until its counting mechanism is confirmed, treat the quota as **one global
    allowance** for all viewers together. This is conservative: per-key counting is assumed.
13. **Limits:** never bypass provider limits. No retries past `remaining: 0`, and no key rotation or
    extra accounts to raise the quota.
14. **Accounts:** no viewer accounts (decision 5 stands).
15. **Storage:** no persistent subtitle storage and no cross-user sharing until licensing is verified.
    Each download serves the one viewer who asked. The Worker keeps no copy in R2, D1, KV or the
    Cache API.
16. **Delivery:** HTTPS through the Worker proxy. The TV gets the subtitle file from the relay Worker
    (`pair.elitestreamplayer.com`, already trusted by the TV), not by fetching the provider's link
    itself.
17. **Credentials:** all provider credentials stay server-side, as Worker secrets only.

### Remaining uncertainties (must be resolved or explicitly accepted before S3)

| # | Question | What is known | Why it matters | How to resolve |
|---|---|---|---|---|
| U1 | **Commercial-use permission**: may a free API consumer serve a distributed app (EliteStream on Samsung / Android), and is a paid or commercial agreement required? | Nothing verified. `/en/tos` refuses automated clients (403). The responses say only `x-vip-consumer: false`. | The free key may be for non-commercial or development use only; then S3 would breach the terms. | The owner reads the terms of service and the API terms while logged in. If unclear, ask OpenSubtitles support in writing and keep the reply. |
| U2 | **API redistribution permission**: may the Worker pass a downloaded file on to a viewer's TV (proxy delivery, decision 16)? | Not stated in any API response. | Proxy delivery could count as redistribution under their terms, even for a single viewer. | Same documents as U1. Look for wording on "proxy", "redistribute", "serve to end users" and "your application's users". |
| U3 | **Caching permission**: may a subtitle file or a search answer be cached, and for how long? | Search answers carry `cache-control: public, max-age=86400`; file links carry `public, max-age=3155695200`. **Cache headers are not a licence.** | Even a short edge cache in the Worker could break the terms. | Same documents. Until then, no caching of files (decision 15). Caching search answers is also off until U3 is answered. |
| U4 | **Cross-user sharing permission**: may one download serve several viewers who ask for the same subtitle? | Not stated. | Sharing would stretch 100 downloads a day much further, but is forbidden until licensed (decision 15). | Same documents. If allowed, it needs a separate owner decision before any shared cache is built. |
| U5 | **Daily quota counting**: per API key, per consumer, per user account, or per requesting IP? | One call showed `requests: 1, remaining: 99`, reset at 23:59:59 UTC. The scope is unknown. | Per IP: each viewer would have their own allowance through the Worker's egress. Per key: 100 a day for everyone. | Documentation or OpenSubtitles support. A test from two egress addresses on the same day would also show it. Until then, one global allowance (decision 12). |
| U6 | **Download-link expiry**: how long the link from `POST /download` stays valid, and whether it may be fetched more than once. | Not measured. The link fetched once within seconds (200). | With proxy delivery the Worker fetches at once, so expiry only matters for retries after a failed transfer. A retry must not cost a second download. | Measure during S3 development with the owner's approval (each test costs quota), or take it from the documentation. |

Until U1–U4 are answered, the S3 design assumes the most restrictive reading:
- non-commercial use is not assumed to be allowed;
- one viewer per download;
- no caching of files or search answers;
- one global quota of 100 a day.

If U1 or U2 turns out not to allow a free consumer in a distributed app, S3 stops and the owner
decides (paid plan, different provider, or no online subtitles).

### Owner approval (2026-11-30): commercial use confirmed, S3 approved

- **U1 resolved by the owner:** "OpenSubtitles commercial-use authorisation is confirmed."
  - The authorisation itself is held by the owner and is not in the repository.
  - Nothing in this implementation goes beyond the conservative rules below. If the authorisation is
    narrower or wider, those rules are where to change it.
- **S3 approved** with requirements 1–12: Worker integration, credentials server-side, S1 interface,
  5 requests/s, 100 downloads a day until another quota is verified, a global counter, no bypassing,
  no storage or sharing unless the authorisation covers it, HTTPS Worker delivery, validation,
  clear quota and error handling, no duplicate downloads.
- **Also asked:** investigate the quota scope, link expiry, and the exact caching and redistribution
  permissions; integrate into the existing menu; Tizen 3.0 first.
- **Not authorised:** no commit, push, merge, deploy or TV installation.

## S3: OpenSubtitles integration (built 2026-11-30, not deployed)

### How it works

```
TV (Tizen / Android)                    relay Worker pair.elitestreamplayer.com        OpenSubtitles
  Audio & subtitles sheet                 /v1/subs/search   ──► SubsGate (1 Durable  ──► api.opensubtitles.com
  "Search online subtitles" (OK)          /v1/subs/download     Object, "global")         /subtitles, /download
  result row (OK) ─ download ─► parse ─►                          5 req/s, quota,     ──► www.opensubtitles.com
  service.addExternal + select            JSON {rows | text}      shares, link reuse        (file link)
```

- **The TV sends only:**
  - the type (movie or episode);
  - the TMDB id stated by the IPTV provider's details, or, when none, a cleaned title and year;
  - season and episode, up to 3 ISO 639-1 languages, and the anonymous installation id.
- **The TV never sends** IPTV URLs, account names or passwords.
- **The key** is a Worker secret, read only by the gate object. The TV never contacts OpenSubtitles.
- **Delivery** is HTTPS through the relay only, a host Tizen 3.0 already trusts (decision 16,
  requirement 9). The Worker fetches the file and returns it as JSON.

### Files

| File | Change |
|---|---|
| `relay/src/subs.js` | **New.** Routes `GET /v1/subs/search`, `GET /v1/subs/download`; parameter validation; `SubsGate` Durable Object (rate, quota, shares, refunds, link reuse, in-flight sharing); provider answer compaction; file validation |
| `relay/src/worker.js` | Routes `/v1/subs/*` to `subs.js`; re-exports `SubsGate` |
| `relay/wrangler.toml` | Binding `SUBS` → `SubsGate`, migration `v2` (SQLite Durable Object, free plan); vars `OPENSUBTITLES_USER_AGENT`, `OPENSUBTITLES_DAILY_LIMIT = "100"`. The key stays a secret, not in this file |
| `relay/local-relay.mjs` | `memoryNamespace` takes the object class (tests); default unchanged |
| `src/subtitles/opensubtitles.ts` | **New.** S1 `SubtitleProvider` adapter for the relay; `installId` (anonymous, KV `subs.iid`); `searchTitle`, `onlineQuery`, `confidenceOf` |
| `src/subtitles/online.ts` | **New.** Online search and pick for the player: S1 `searchAll`, S1 parser validation, `buildTrack`, `suggestRate`, S2 service add and select |
| `src/subtitles/types.ts` | `SubtitleCandidate.aiTranslated` (optional) |
| `src/screens/track-sheet.ts` | "Online subtitles" part (`onlineRows`, `candidateLabel`, `onlineProblem`); the list scrolls to keep the focused row visible |
| `src/styles/vod.css` | Sheet as a flex column; the list fills the rest and scrolls (it was `overflow: hidden` with no scrolling) |
| `src/screens/vod-player-screen.ts` | Online controller wired to the sheet; picks of `act:` rows; the next episode resets it and updates season and episode |
| `src/screens/vod-details-screen.ts` | `VodPlayerParams.subs` (public ids) for movies and episodes |
| `src/screens/home-screen.ts` | Continue watching (movies): `subs` by title and year |
| `src/screens/vod-screens.ts`, `src/app/bootstrap.ts` | The provider is created on `AI_PAIRING_URL` and passed to the player |
| `src/api/xtream/xtream-types.ts`, `src/models/content.ts`, `src/services/vod-service.ts` | `tmdbId` read from `get_vod_info` / `get_series_info` (`tmdb_id` / `tmdb`, digits only) |
| `src/i18n/languages.ts` | `iso639_1()` |
| `src/i18n/strings*.ts` | 12 `vod.subs*` strings in EN, NL, FR, ES, DE |
| `tests/unit/subtitles-s3-relay.test.mjs`, `tests/unit/subtitles-s3-tv.test.mjs` | **New.** 8 + 8 tests |

Not changed: engines (AVPlay, Media3), `vod-controller.ts`, `media-probe.ts`, the S1 parser,
scheduler and timing, and the S2 service.

### Requirements

1. **Through the existing Worker:**
   - same relay, same domain, `run_worker_first = ["/v1/*"]` already covers the routes;
   - one new Durable Object class (free plan);
   - `wrangler deploy --dry-run` bundles and lists bindings `PAIR`, `SUBS`, `ASSETS` and both vars.
2. **Credentials server-side:**
   - the key is read only in `SubsGate.headers()`;
   - tests check it never appears in answers or storage;
   - the TV code has no key and no OpenSubtitles host.
3. **S1 interface:**
   - `createOpenSubtitlesProvider` implements `SubtitleProvider` (languages, formats, status with
     quota and reset, search, download; never rejects);
   - the player uses S1 `searchAll` (timeout, failure isolation, rate-limit skip).
4. **5 requests per second:** every provider request (search, download, file) takes a slot in the
   single gate object, one every 200 ms globally. A provider 429 blocks all provider calls until its
   `Retry-After` (1 s to 1 h).
5. **100 downloads a day:**
   - the gate counts per UTC day; the limit is `OPENSUBTITLES_DAILY_LIMIT` (capped at 100);
   - the remaining value shown is the smaller of the gate's count and the provider's `remaining`;
   - a provider 406 or negative `remaining` blocks until its `reset_time_utc`.
6. **Global counter:**
   - one counter in the one gate object; counter updates run under a lock, because handlers
     interleave at every await;
   - a test runs 5 parallel downloads against a limit of 3: exactly 3 provider downloads.
7. **Never bypassing limits:**
   - a download is counted before the provider is asked;
   - the count is handed back only on a clear refusal (429, 406, 400 / 404, 401 / 403); on 5xx or no
     answer it stays counted;
   - per installation 10 and per IP 20 downloads a day; searches 60 per IP per hour;
   - the TV sends nothing while a quota or rate-limit refusal is in force, and never retries by itself.
8. **No storage or sharing:**
   - the gate stores only `d` (counters; IPs only as a salted daily hash) and `links` (download link
     per installation and file, 1 hour);
   - no subtitle text and no search answers are stored, not even in the Cache API; answers are
     `Cache-Control: no-store`;
   - a downloaded subtitle lives in TV memory for the current title only;
   - one installation's link is never used for another.
9. **HTTPS Worker delivery:**
   - the Worker fetches the file from the provider's `https` link (only `opensubtitles.com` hosts;
     any other host or plain http is refused);
   - the TV receives it from the relay;
   - the TV's requests are pinned to the relay origin, with no redirect elsewhere.
10. **Validation:**
    - Worker: size (2 M characters), HTML or binary refused, SRT or WebVTT timestamps required;
    - TV: the S1 parser must find cues before `service.addExternal`;
    - a test shows an HTML page never reaches the service.
11. **Quota and error handling:**
    - the search row reads, for example, "Daily limit for online subtitles reached · available again
      at 01:00", "Online subtitles are busy · try again in a moment", "Online subtitles are not
      available", or "No online subtitles found";
    - a failed result row says "Could not load · OK to try again" or "This subtitle file could not be
      read";
    - in 5 languages.
12. **No duplicate downloads:**
    - one search and one download at a time on the TV;
    - the same file in the same title is selected again without a request;
    - identical requests in flight share one provider call;
    - a retry after a failed transfer reuses the stored link (no second download);
    - an expired link is forgotten, and the next request counts as a new download.

**Menu:**
- The existing Audio & subtitles sheet gets an "Online subtitles" part under the subtitle rows:
  first "Search online subtitles", then up to 15 results, best first.
- Each result row shows language · forced · SDH · AI translated · release · OpenSubtitles.
- A downloaded subtitle becomes a normal subtitle row (S2), is selected, and switches the embedded
  one off.
- Its language becomes the saved preference, as with any pick.
- Titles without known public ids (for example catch-up TV) show no online part.

**Tizen 3.0:**
- ES5-compatible code (compat check: 0 findings);
- requests use the app's XHR client to a Cloudflare host the TV already trusts (the Wikidata
  lesson), with no direct OpenSubtitles TLS;
- one timer per external subtitle;
- prefixed flexbox for the sheet;
- `crypto.getRandomValues` with a fallback for the installation id.

### Investigation results (2026-11-30, real key, preview only)

**Method:**
- Two more `wrangler dev --remote` preview runs (not deployed) and 3 more downloads:
  - file 12648616 twice (one result lost to a script error on the PC side; the provider still
    counted it);
  - file 12632589 once.
- Links were tested from the PC, a different network.

| Question | Finding | Status |
|---|---|---|
| Re-download of the same file | Downloading file 12648616 again (third time today) answered `requests: 1, remaining: 99`; a **different** file then gave `requests: 2, remaining: 98`. The provider does not count a repeat of the same file again (within its day). | [V] |
| Quota per key, account or IP | Every call today left from the same Cloudflare egress address, so per key and per IP could not be told apart. The counter starts again each UTC day (`reset_time_utc` 23:59:59). With no login there is no account. | per key vs per IP: [U]. Decision 12 stands: one global allowance |
| Link reuse | The same link fetched twice in a row: 200 both times, same size. | [V] |
| Link from another network | The link the Worker received (Cloudflare egress) also worked from the PC (a home connection): 200, 87,599 B. It is not bound to the requesting IP. | [V] |
| Link lifetime | Fetched from the PC at +0, +5, +15, +30 and +60 min after `/download` (20:50:58 UTC): 200 every time, same size. Valid for **at least 60 minutes** and reusable; the upper limit was not measured. The Worker's 60-minute link reuse (`LINK_TTL_MS`) stays inside what was observed. | [V] ≥ 60 min; maximum [U] |
| Caching permission | The provider's terms page refuses automated clients (403), and no API answer states caching rights. Cache headers (`public, max-age=…`) are not a licence. | [U]: the owner's authorisation is the source. Implementation: no caching |
| Redistribution permission | Same: not readable here. The owner confirmed commercial use. Delivery is one file to the one viewer who asked, through the relay, never stored or shared. | [U]: as above |

**Effect on the design:**
- Because the provider does not re-count the same file, the Worker's own counter is stricter than
  the provider's: it counts the same file again for another installation. This errs on the safe
  side, as decision 12 asks.
- If the authorisation allows sharing between viewers, a shared cache could later stretch the
  allowance. That needs a separate owner decision (decision 15).

### Tests and checks

| Check | Result |
|---|---|
| `node --test tests/unit/subtitles-s3-relay.test.mjs` | 8/8 pass |
| `node --test tests/unit/subtitles-s3-tv.test.mjs` | 8/8 pass |
| `npm test` (all unit tests) | 677/677 pass (661 before + 16) |
| `npm run test:build` | 7/7 pass |
| `npx tsc --noEmit` | clean |
| `npm run compat` (ES5 / Tizen rules) | 188 files, 0 findings |
| `npm run check:release` | OK |
| `npm run build:all` | Tizen release 0.3.5 and Android APK built |
| `wrangler deploy --dry-run` (relay) | bundles (27.6 KiB); bindings `PAIR`, `SUBS`, `ASSETS`, 2 vars. Nothing uploaded |

The new tests cover:
- **Worker (8):**
  - validation and the exact provider query;
  - the key never in answers or storage;
  - 12 parallel searches spaced 200 ms apart;
  - one counted download, transfer failure, and a retry with no second download;
  - in-flight sharing, link expiry after 1 hour, storage free of text, IPs and key;
  - the global limit under parallel requests and the day rollover;
  - per-installation share, provider 406 block and refund, 404 refund, 5xx and network stay counted;
  - 429 blocking with no retry;
  - HTML, foreign-host and plain-http links refused; expired link; search throttle per IP.
- **TV (8):**
  - TMDB parsing, ISO 639-1 codes, the installation id;
  - title cleaning and the query;
  - the adapter end to end through the real Worker (only relay URLs, public ids, ranking,
    validated download);
  - quota and missing-key errors; an old relay (404) shown as not available;
  - the online controller: one at a time, validation before the service, no automatic retry, reset;
  - quota block until the reset time; the menu row texts;
  - a full player run in the real sheet: search, pick, the embedded track switched off, the cue
    drawn, the preference kept, no timers left.

**Defects found by the tests and fixed before this report:**
- The TV's HTTP client refused the relay URL: the installation id looks like an opaque token, so the
  request must declare its credential origin. It now does, which also pins the request to the relay.
- A relay without the subtitle routes would have shown "Could not load". A 404 now means "not
  available".

**App size:** `app.js` grew from 853,334 B (S2) to 874,903 B (+21.6 KB: parser, online controller,
adapter and strings). `app.css` is 73,061 B.

No physical TV test was done: no TV installation is authorised.

### Memory and performance

- **Bundle:** see the checks above. The parser now ships in the app (S3 is its first user).
- **TV memory:** a downloaded subtitle is parsed once; the raw text is dropped after parsing.
  - Kept: the flat track (about 1.1 MB for a 2-hour film, S1 measurement), only while the title
    plays.
  - Up to 15 result rows.
- **Worker:**
  - one Durable Object holds a small JSON state (counters, links), with day maps capped at 20,000
    entries;
  - files pass through memory once (at most 2 M characters).
- **Requests:**
  - per search: 1 TV request and 1 provider request;
  - per download: 1 TV request and 2 provider requests (`/download` and the file);
  - each provider request waits at most for its 200 ms slot.

### Unresolved

- **Not deployed:** the Worker change (new Durable Object class, migration v2) needs the owner's
  deploy approval. Until then the TV's online part answers "Online subtitles are not available"
  (404 from the live relay), and embedded and external behaviour stays as in S2.
- **No physical TV test:** not authorised yet. To verify on the TV:
  - sheet scrolling with many rows;
  - download time;
  - memory;
  - cue timing.
- **Quota scope (per key or per IP) and exact caching and redistribution terms:** open, see above.
- **Episode matching:** it relies on the IPTV provider's TMDB id for the series. Wrong or missing ids
  fall back to a title search (lower confidence). File-hash matching is not on the roadmap yet (S5 is
  the shared cache).
- **Release names:** shown as the provider states them; there is no release matching against the
  IPTV file yet (S6 ranking).

## S3 deployment and physical TV test (2026-11-30)

Owner approvals A (commit S1–S3, no push), B (Worker deployment) and C (TV installation and
physical test). Not authorised: push, merge, public release, unrelated production changes, AI
subtitle generation, persistent subtitle storage, cross-user sharing, quota circumvention.

### A. Commit

- **Branch:** `feat/subtitle-engine`, made from `origin/main` (3e898fb; same tree as the merged
  AI-09 branch).
- **Staged:** S1–S3 code, tests and the two subtitle-engine documents.
- **Excluded:**
  - the four protected files;
  - `docs/AI-05-PLAN.md` (the earlier plan, superseded by the audit);
  - the dev-only TV test suite (`src/dev/device-selftest-s3.ts` and the suite switch in
    `src/dev/device-selftest.ts`).
- **Diff check:**
  - `strings.ts` had mixed line endings; the editor had normalised 60 untouched lines, and they were
    restored so the diff shows only the 24 new lines;
  - no keys, tokens, email addresses, `.env` or temporary files.
- **Message file:** the scratchpad file `commit-msg-subtitles.txt`. The owner makes the signed
  commit; it is not pushed.

### B. Worker deployment

**Pre-deploy audit:**
- **Bindings** (dry run): `PAIR`, `SUBS` (new), `ASSETS`, vars `OPENSUBTITLES_USER_AGENT` and
  `OPENSUBTITLES_DAILY_LIMIT = "100"`.
- **Unchanged:** the custom-domain route `pair.elitestreamplayer.com`, `run_worker_first`,
  observability off. No other Cloudflare setting was touched.
- **Secrets** (`wrangler secret list`): `OPENSUBTITLES_API_KEY` present (name only; the value is
  never read).
- **New storage object:** `SubsGate`, a SQLite Durable Object, migration `v2` (free plan). One
  instance, named `global`.
- **Global counter and storage:** code review and the relay tests confirm only `d` (counters, IPs as
  a salted daily hash) and `links` (download link per installation and file, 1 hour) are stored.
  There are no subtitle texts or search results, and answers are `no-store`.
  - Durable Object storage cannot be read from outside without extra code, so this is verified by
    code and tests, not by inspecting production storage.
- **Production baseline before the deploy:**
  - `/` 200 (7,446 B);
  - `/v1/cast?name=franck dubosc` 200 (8,592 B);
  - `/v1/s/<sid>/status` 200 `{"state":"unknown"}`;
  - `/v1/nope` 404;
  - `/v1/subs/*` 404.
- **Previous version:** `a8b7d651-c699-4502-bfb4-ba835b36006d` (code `fa3e6de1`).

**Deploys:**

| Version | Result |
|---|---|
| `1ceb4a49` | Search answered `provider`. Cause: `SubsGate` called the runtime `fetch` as a method of the object (`this.fetcher(...)`), which Workers reject ("Illegal invocation"); the unit tests always injected a fake fetch. Fixed by wrapping `fetch`; a regression test now runs the gate with the global fetch and fails on the old code. |
| `0d377f37` | Fix deployed. Answers still `provider` for a few minutes: the running gate instance had not picked up the new code. |
| `85665be0` (current) | Also adds a short failure reason (`detail`: HTTP status or error type; never a URL, header or key) to `provider` / `auth` answers. Search and download work. |

**Production verification** (version `85665be0`):
- `GET /v1/subs/search?type=movie&tmdb=603&lang=en,nl&iid=…`: 200 with result rows; a bad request
  gets 400.
- `GET /v1/subs/download?file=12648616&iid=…`:
  - first call: 200, `format: srt`, 87,593 characters, `Cache-Control: no-store`;
  - the same request again: same file, and the quota stayed at 98, so the stored link was reused
    and no second download was counted;
  - `file=abc`: 400.
- **Existing routes after the deploy:** identical to the baseline (`/` 200 7,446 B, `/v1/cast`
  200 8,592 B, pairing status 200, unknown route 404).

**Rollback:**
1. **Switch off the subtitle routes only (immediate):** from `relay/`, run
   `npx wrangler@4 secret delete OPENSUBTITLES_API_KEY`. The routes then answer
   `{"error":"unavailable"}` and the TV shows "Online subtitles are not available". Everything else
   stays as it is.
2. **Back to the previous code:** `npx wrangler@4 rollback a8b7d651-c699-4502-bfb4-ba835b36006d`.
   If Cloudflare refuses the rollback because of the `v2` Durable Object migration, deploy the
   previous `relay/src/worker.js` with only a minimal exported `SubsGate` class added (the class
   must keep existing once its migration is applied).

### C. TV installation and physical test

**Device:** Samsung UE50MU6100 (Tizen 3.0), 192.168.1.19, package `SShelfDev1.ScreenShelf`.

**Installs:**
- the production release package 0.3.5 (`npm run build:all`, `tv:install release`);
- for the measurements, the dev build with the S3 TV suite (`src/dev/device-selftest-s3.ts`). It
  drives the real player and Audio & subtitles sheet with remote-key events and reports to the PC
  log receiver;
- afterwards the release package is installed again (see below).

**Method:**
- Real IPTV catalogue on the TV, real relay and OpenSubtitles.
- Measurements are taken on the TV (`Date.now()`, the engine's `timing()`, DOM state,
  `platform.memory()`).
- No stream URLs, credentials, key or subtitle text are logged.
- Runs 2, 3 and 5 are the valid ones (run 5 on 2026-11-30 after the search fix, for the switching
  round trip). The TV runs the release package 0.3.5 again after the tests.
- Not valid:
  - run 1 stopped at the search row: the suite looked for the English label and the TV runs in
    Dutch (a suite bug, fixed);
  - run 4 was stopped by the relay's search throttle (see quota handling).

| # | Priority | Result on the TV |
|---|---|---|
| 1 | Subtitle search | Menu search, from OK to result rows: **115 ms** (run 2, 1 result), **136 ms** (run 3, 12 results). Direct adapter searches on the TV: 58–448 ms (median about 150 ms). |
| 2 | Subtitle download | From OK on a result to the subtitle selected: **271 ms** (run 2) and **428 ms** (run 3). Both were served from the relay's stored link (no second quota count). 94,579 and 151,151 characters, 1,341 and 2,189 cues. Embedded subtitles off after the pick: yes (both runs). |
| 3 | Synchronisation | 60 s of playback per run, every on-screen change compared with the cue's start time, using the engine position read at that moment. Run 2: 24 changes matched, **median 16 ms, max 23 ms**. Run 3: 17 matched, **median 16 ms, max 39 ms**. AVPlay reports its position about once a second; the scheduler bridges the gaps. |
| 4 | Embedded / online switching | Film with 3 embedded subtitle tracks (French ASS forced, French ASS, English ASS) and 12 online results. Picking an online subtitle switched the engine subtitle off (runs 2, 3 and 5: `engineTextOffAfterPick` true; only one subtitle row marked). **Run 5 (round trip):** online → embedded English: engine subtitle on, online row no longer marked, **0** online cue lines on screen; embedded → online again: engine subtitle off within **68 ms**. Run 5 also repeated search 139 ms, download 311 ms and sync (17 matched, median 14 ms, max 40 ms). |
| 5 | Menu scrolling | Run 3: **19 rows**, content 1,690 px in an 884 px list. After ▼ to the last row: `scrollTop` 806, the last row fully visible, focus on it. After ▲ back: `scrollTop` 0, focus on row 0. Run 2 (4 rows): no scrolling needed, all visible. |
| 6 | Memory | Free system memory (`platform.memory().availableMB`; the TV has no live JS heap figure, probe 2): start 228 / 231 MB; playing 213 / 256; after search 196 / 239; after download 195 / 237; after 60 s with the online subtitle 254 / 255; after closing the player 269 / 271. Swings of ±30 MB follow playback buffering; there is no downward trend and no growth after closing. The lowest value seen was 195 MB, above the 150 MB work floor. The subtitle itself (S1, PC) is about 1 MB and cannot be isolated in these system figures. |
| 7 | Network failure | Unreachable host: refused at once (8–11 ms, `network`); the row reads "Laden mislukt · OK om opnieuw te proberen" (Dutch UI). Relay without the routes: 30–45 ms, `unavailable`, provider marked unavailable for the session; "Online ondertitels zijn niet beschikbaar". No automatic retries. |
| 8 | Quota | Real allowance read by the TV: 98, 97, then 96 (each new file counted once; repeats free). Controller block after a quota refusal (stub provider, so the real allowance is not used up): 1 download and 1 search sent, then nothing until the reset time; the row reads "Daily limit for online subtitles reached · available again at 00:11". **Live throttle observed:** after about 60 searches in an hour from the test runs, the relay answered `throttled` and the TV showed rate-limited, with no retry (run 4). |

**Allowance used by the TV tests:**
- 2 counted downloads: one file each for runs 1–2 and run 3;
- every repeat was served from the stored link.

**Observation (run 1):**
- While the suite was stuck before the search row (nothing was picked), it recorded 15 on-screen
  subtitle changes, 8 of which matched the online file's cues.
- From run 2 on, the suite first watches 10 s before any pick. Runs 2 and 3 saw **no** subtitle text
  before the pick: in run 3 the engine reported an embedded track as selected, but its subtitles
  stayed silent, as designed.
- The run-1 lines are therefore not explained by these runs. They could not be reproduced, and they
  are noted here rather than dropped.

### Follow-up fix: search limits and counting (2026-11-30, owner: "fix search + count")

Found on the TV: the automated runs used up the hourly search limit (60 per address), and then the
owner's own TV in the same home could not search ("try again in a moment", for about 35 minutes).

- **Search limits:**
  - 600 per address per hour (was 60), plus 120 per installation per hour, so one TV cannot block the
    others in the same home;
  - searches never use the download allowance; the global 5 requests per second is unchanged.
- **Counting:**
  - each file counts once per UTC day against the global allowance, as OpenSubtitles counts
    (verified: a repeat of the same file is not counted again);
  - each TV still downloads its own copy through the provider; nothing is stored or shared;
  - per-installation and per-address shares still apply to repeats;
  - a refused first download is handed back and the file is not marked;
  - a provider "allowance used up" answer blocks repeats too.
- **Message:** a wait longer than 90 s now says until when ("Online subtitles are busy · available
  again at 00:00", in 5 languages).
- **Checks:**
  - tests: 680/680 (3 new or updated relay tests, 1 TV test), build tests 7/7, type check and Tizen
    compatibility clean, release check OK, both builds built;
  - deployed as Worker version `cb55bff2`; search answered again for the blocked address after the
    running gate picked up the new code (about 1 minute);
  - existing routes unchanged;
  - the TV runs the release package 0.3.5 again.

### Follow-up: Dutch plus English alternatives (2026-12-01, TV only)

**Owner rule:** with the saved preference NL, search Dutch and English, list Dutch first, keep
English visible as an alternative, search no other language, and never change the saved preference
when an English subtitle is picked.

**Found:** the TV already sent one request with `nl,en`. A production search for film 603 returned
40 rows (9 Dutch, 31 English). But:
- the 15-row cap could hide every English result;
- ranking put confidence (the trusted-uploader bonus) before language;
- an online pick overwrote the saved preference;
- with another interface language, a third language was searched.

**Changed (`src/subtitles/online.ts`, `src/subtitles/opensubtitles.ts`, `src/screens/track-sheet.ts`,
`src/screens/vod-player-screen.ts`):**
- `searchLanguages`: the saved language, or the interface language when none is saved, plus `en`.
  Still one request.
- Order: language first, then confidence, then downloads. `byLanguage` applies it after the
  multi-provider sort, with a stable order on Tizen 3.0.
- `visibleCandidates`: up to 15 rows; the preferred language takes at most 10 when alternatives
  exist (`ONLINE_RESERVE` = 5); unused room goes to the other language.
- `preferenceAfterPick`: an online pick sets the preference only when none is saved.
- Duplicates (same file id) are listed once, as before.

**Unchanged:** Worker, limits, quota handling, errors; no caching or storage.

**Checks:** 681/681 unit tests (1 new, 1 updated player test), build tests 7/7, type check, Tizen
compatibility (189 files, 0 findings), release check, Tizen and Android builds. Not deployed and not
installed.

**Known limit (Worker, unchanged):** the relay passes at most 40 rows in the provider's order. A film
whose first 40 results are all one language would still show no alternative; fixing that needs a
Worker change.

## Build 2 and intelligent matching (2026-12-01)

Owner: "build 2" (exact matches, the right film, timing), then the matching specification (one best
result when the evidence is strong, a clear warning otherwise, quota protected). Worker versions
`f12feec7` (per-viewer shares 20 per installation and 40 per address per day) and `47311fa7`
(fingerprint and film details). TV: release 0.3.5 installed after each step on the owner's "install".

**Fingerprint (`src/subtitles/moviehash.ts`):**
- The OpenSubtitles movie hash is computed on the TV from the first and last 64 KB (two byte-range
  reads, using the probe's reader), only on the first online search of a title.
- Only the 16-digit hash goes to the relay, which passes it on as `moviehash`. It is never logged.
- A file without byte ranges (live or HLS) gets no fingerprint; the search runs without it after at
  most 10 s.
- The 64-bit sum uses two 32-bit halves (ES5) and is checked against a BigInt reference.

**Right film:**
- The relay returns per result the film's title, year and TMDB id (series id, season and episode for
  episodes).
- The TV drops other films: a different id, or for title searches another title or year.
- A fingerprint result for another film is dropped (collisions were seen in real data).
- Title searches are sent without the year, because OpenSubtitles' year filter drops films whose
  year it does not know ("Way of the Warrior Kid"). The year is checked on the TV instead.

**Match levels (`online.ts`), from evidence, never from a score:**
- **verified:** fingerprint match and the film agrees ("Exact match").
- **reliable:** shown as "Best match", never "exact". A full (not forced-only), not machine-translated
  subtitle with no conflicting frame rate, whose identity is one of:
  - the same TMDB id (with season and episode for series);
  - in an id search, a film OpenSubtitles has not linked to an id yet;
  - the exact same title, a year within ±1 or unknown at OpenSubtitles, and only one such film in the
    answer.
- **uncertain:** everything else.

**Ranking and display:**
- Order: language (saved language, then English), then level, then evidence. The evidence is the
  fingerprint, identity, frame rate, resolution tag versus the catalogue name, forced, SDH, AI,
  trusted uploader and downloads.
- **Single result:** the best reliable or verified result in the saved language, else in English, is
  shown alone with "Show all N subtitles".
- **Uncertain:** all results, under "The right subtitle could not be verified · choose one".
- Equivalent uploads (same language, release, flags and fps) are merged.

**Timing rows:** while an online subtitle is on, "Subtitles earlier / later · now ±x s" move it in
0.5 s steps (current title only, nothing stored).

**Quota:**
- Unchanged: one search request (saved language plus English); no download while searching; one
  download per pick (double presses share it); the global counter and per-viewer shares; no automatic
  retry; no caching or storage.
- New: when the TV already knows the allowance is used up, a pick sends nothing and the row shows the
  reset time.

**Diagnosis:** each online search logs a summary (how it searched; level, identity and flags per top
result). Public metadata only; it only leaves the TV in dev builds with the log sink.

**Real cases fixed:**
- "Last Shot" (title search mixed several films);
- "Way of the Warrior Kid" (no year at OpenSubtitles, twice);
- "The Snare" (no TMDB id from the IPTV provider).

"The Secret Agent" (2025) cannot be seeked: AVPlay gave no answer to the seek or the start-at
position, although the server answers byte ranges. Most likely the file has no seek index; there is
no app-side fix.

**Checks:** 697/697 unit tests (new: `subtitles-build2.test.mjs`, `subtitles-matching.test.mjs` with
the regression cases), build tests 7/7, tsc, Tizen compatibility (190 files, 0 findings), release
check, Tizen and Android builds.
