# Universal Subtitle Engine: repository audit

Date: 2026-11-30. Branch `feat/ai-09-natural-language-search` (= `main` after PR #2).
**Scope:** read-only audit. No production code was changed.
**Supersedes** `docs/AI-05-PLAN.md` (rev 2) for subtitle sourcing; that plan stays as history.

Evidence tags:
- **[V]** verified in this repository or by a live request today;
- **[D]** from earlier stage reports in `docs/`;
- **[U]** unverified. External facts that could not be confirmed today. The OpenSubtitles
  documentation pages could not be fetched (404 or 403, or rendered by JavaScript). Every [U] must
  be confirmed before code depends on it.

---

## 1. Current subtitle architecture

### 1.1 Playback engines

| Platform | Engine | Status | Subtitles today |
|---|---|---|---|
| Samsung Tizen 3.0 (UE50MU6100) | AVPlay, `src/player/avplay-engine.ts` | Shipping, physically tested [D] | **Embedded only.** AVPlay lists text tracks and sends each cue as text plus duration (`onsubtitlechange`, line 310). The app draws the cue itself. AVPlay's own rendering is silenced (`setSilentSubtitle`). [V] |
| Android TV / Philips Android | Media3 ExoPlayer, `android/.../PlayerBridge.java` + `src/player/android-engine.ts` | Built; CP2 physical tests [D] | **Embedded only.** `onCues` joins the cue text and sends it to the web app (lines 186–198). The native `SubtitleView` is hidden (line 77). Text tracks start disabled (line 245). [V] |
| LG webOS | none | **Not started.** CP3; the TV model is unknown [V] (`docs/CP-R0-READINESS-REPORT.md`) | — |
| Philips Titan OS | none | **Gated** (CP5). Static HTTPS hosting only, no server side. The HTTPS-to-HTTP question is unresolved [V] | — |

**The key reusable fact:** on both working platforms the web app draws subtitles itself from one
event, `{type:'subtitle', text}` (`src/player/engine.ts:18`). An external subtitle only needs a
timed-cue scheduler that follows the playback position and sends the same event. No player change
is needed.

### 1.2 Track detection and metadata

- **`src/player/media-probe.ts`:**
  - reads MP4 `moov` / `stbl` and MKV headers over HTTP Range (approved in Stage 7E) [V];
  - returns codec (`tx3g`, `srt`, `ass`, `pgs`, `webvtt` …), language, name, forced and SDH flags
    (MKV `FlagHearingImpaired`) [V].
- **`src/player/track-info.ts`:**
  - merges probe data with AVPlay's track list (`mergeProbe`, `alignHidden`, `alignTrackLimit`);
  - AVPlay lists only the first 32 tracks (`AVPLAY_TRACK_LIMIT`) [V].
- **`src/screens/track-sheet.ts`:** the audio and subtitle side sheet in the VOD player [V].
- **`src/services/track-prefs.ts`:** remembers the preferred audio and subtitle language per profile
  [V].
- **Not present:** an SRT or WebVTT parser, external-subtitle loading, a timing offset, or a
  subtitle search [V].

### 1.3 Known platform behaviour [D]

- AVPlay never reports subtitle languages; the probe supplies them.
- After a track switch, the previous track's cues keep arriving for about 4 s.
- Image subtitles (PGS, VobSub) are listed but carry no text.
- Provider library:
  - 92 % MP4; about 27 % of movies have embedded subtitles; most have none;
  - one sampled movie has 18 subtitle languages;
  - `tmdb_id` is in `get_vod_info` for 57 of 60 sampled movies.
- **The app does not store TMDB ids** [V]: there is no `tmdb` field in `src/api/xtream` or
  `src/models`. IMDb and TVDB ids are absent. Series TMDB ids are unknown.

## 2. Backend, storage, AI and tests

### 2.1 Backend ("SaaS-OS")

There is **no SaaS-OS, user account system or application backend** in this repository [V]. The
approved R0 decision was "no backend / telemetry" [D]. Server-side code today is three Cloudflare
deployments:

| Component | What | State |
|---|---|---|
| `relay/` Worker `elitestream-pair` on `pair.elitestreamplayer.com` | Phone pairing: Durable Object with SQLite, one mailbox per session, end-to-end encrypted envelopes. **`GET /v1/cast`** Wikidata proxy, edge-cached (2026-11-30). | Deployed [V] |
| `website/` Worker `elitestream-site` | Static site | Deployed [D] |
| EPG cloud (R2 bucket `epg`, `epg-staging…`) | Planned static guide files on R2 behind CDN | **Not live**: the staging manifest returned 404 today [V] |

**Consequences:**
- There is no user authentication or identity to authorise against. The pairing sessions are
  anonymous.
- Anyone can call a public Worker route. Quota protection must therefore rely on validation, rate
  limits and caching, not on user identity.

### 2.2 Storage

- **TV:**
  - key-value store (`src/storage/kv-store.ts`; names must be lowercase);
  - file store (`src/app/platform/tizen-file-store.ts`; the Android build uses IndexedDB through
    `idb-file-store.ts`);
  - catalogue pages (`catalogue-store.ts`);
  - secrets via the key manager (`secret-store.ts`, `tizen-key-store.ts`) [V].
- **Server:** Durable Object SQLite (relay), Cloudflare edge cache (`/v1/cast`). D1 and R2 are
  documented as options in `docs/EPG-CLOUDFLARE-ARCHITECTURE.md` [D]. There is no PostgreSQL
  anywhere.

### 2.3 AI abstraction

- **Interfaces:**
  - `src/ai/types.ts`: capabilities include `text.generate`, `text.json`, `audio.transcribe`,
    `audio.translate` and `speech.synthesize`;
  - `AiProviderAdapter`, provider registry, `usage-manager.ts` (daily request and token budgets per
    provider), `ai-cache.ts` [V].
- **Implemented providers:** Gemini (viewer's own key) and the gateway provider [V].
- **Tasks:** `subtitle.translate` (AI-05) and `subtitle.generate` (AI-03, requires
  `audio.transcribe`) are declared but not implemented (`src/ai/tasks.ts`) [V].
- **Rule:** the AI keys belong to the viewer and stay on the TV. Translation can reuse this as it
  is, so Gemini is not hard-coded.

### 2.4 Samsung constraints

- **Memory:**
  - `src/app/memory-policy.ts`: 150 MB work floor, 200 MB guide floor (120 MB on Tizen) [V];
  - the TV often runs at 130–200 MB free [D].
- **TLS:** the TV fails on the new Let's Encrypt chains (ISRG Root YE/X2/X1). This was seen with
  query.wikidata.org, and **dl.opensubtitles.org uses the same chain** [V]. Every external source
  must therefore go through the Worker (Cloudflare certificates work on the TV) [V].
- **Hardware:** ES5, WebKit 538, ARMv7, no background execution when hidden [D].

### 2.5 Tests and CI

- **Test files:** 66 unit test files (`node --test`, 643 tests passing today) and build tests
  (`test:build`) [V].
- **Checks:** `compat` (ES5 check), `check:release`, `typecheck` [V].
- **CI:** none; there is no `.github/` folder [V]. Tests run locally before every build by habit.

## 3. Reusable components

| Need | Reuse |
|---|---|
| Show external subtitles | the `subtitle` event plus the existing renderer (Tizen and Android) |
| Embedded detection, forced and SDH flags, formats | `media-probe.ts`, `track-info.ts` |
| Track UI and preferences | `track-sheet.ts`, `track-prefs.ts`, `i18n/languages.ts` (language names in the UI language) |
| HTTP with timeouts, host allow-lists and size caps | `src/api/http-client.ts`, `retry.ts` |
| Movie hash (size + first/last 64 KB) | `xhrRangeFetch` in `media-probe.ts` |
| Translation | `ai-engine` / `ai-manager`, `usage-manager`, `ai-cache` |
| Server proxy pattern (fixed queries, validation, edge cache) | `relay/src/worker.js` `/v1/cast` |
| Server storage | Cloudflare D1 (index) and R2 (files): same account, already planned for EPG |

## 4. Recommended target architecture

```
TV app (Tizen / Android; webOS and Titan later)
  SubtitleService (shared TS)
    embedded tracks (probe + engine)        local, no network
    online search    → GET  /v2/subs/search
    download (SRT)   → GET  /v2/subs/file/<id>
    translate        → viewer's AI key (existing AI layer), cached on the device
    cue scheduler    → existing {type:'subtitle'} renderer; offset / frame-rate fix
        │ HTTPS (Cloudflare certificate, works on Tizen 3.0)
Cloudflare Worker "subs" (or a route in the relay Worker)
  validation · rate limit per IP · edge cache
  ProviderAdapter[]  (search / meta / download / health / rateLimit / languages / formats)
    OpenSubtitles  (server-side key + account; quota per account) [U]
    SubDL          (server-side key) [U]
    others only with a documented API
  D1  subtitle index: ids, languages, flags, hashes, provider refs, licence
  R2  subtitle files by SHA-256 (deduplicated, size-capped, TTL by licence)
Optional, isolated: generation service (Whisper / Workers AI) — see §7 and §9
```

**Why Cloudflare and not PostgreSQL:** D1 is SQLite with indexes and is already in the same
account. R2 has no egress cost. The specification asks to use existing infrastructure, and this is
the existing infrastructure. A PostgreSQL server would be the first always-on server to run and pay
for.

**Draft index schema (D1):**
- `work`: `tmdb_id`, `imdb_id`, `tvdb_id`, `kind`, titles (original and alternatives).
- `subtitle`: `id`, `work_id`, `season`, `episode`, `lang`, `format`, `forced`, `hi`,
  `release_name`, `fps`, `moviehash`, `provider`, `provider_ref`, `sha256`, `bytes`, `licence`,
  `fetched_at`, `expires_at`.
- `provider_state`: quota remaining, reset time, health, last error.

Indexes: `(tmdb_id, season, episode, lang)` and `(moviehash)`.

**Ranking (internal confidence 0–100):**
- moviehash match: 95;
- same id + episode + release name close to the file name: 80;
- same id + episode: 60;
- title + year only: 30, never shown as "exact".

A downloaded subtitle starts with a confidence and is corrected by the frame-rate check and the
manual nudge.

## 5. Provider comparison

| Provider | API | Auth | Free tier / quota | Commercial / redistribution | moviehash | Ids | State today |
|---|---|---|---|---|---|---|---|
| OpenSubtitles.com | REST `api.opensubtitles.com/api/v1` | API key per app; download needs a user login token [U] | small daily download quota per **user account**; higher for VIP [U] | commercial apps need an agreement; storing and redistributing their files outside their terms is not allowed [U] | yes [U] | TMDB, IMDb, season and episode [U] | API answers (`/infos/formats` returns 200, formats include srt and webvtt) [V] |
| opensubtitles.org (legacy website) | HTML website, not an API | — | captcha and VIP prompts | scraping is not allowed by the spec | — | — | Cloudflare-fronted; Let's Encrypt YE chain [V]. **Excluded** |
| SubDL | REST, free API key [U] | key [U] | not documented to me [U] | unknown [U] | no [U] | TMDB / IMDb [U] | Owner rejected it in Stage 7F (D4) [D] |
| Podnapisi | no documented public API found [U] | — | — | — | — | — | Excluded until a documented API is confirmed |
| Addic7ed, YIFY Subtitles | none (website only) | — | — | scraping not allowed | — | — | Excluded |
| Self-generated (Whisper) | own | — | compute cost | ours, but made from copyrighted audio: legal review needed | — | — | see §7 |

**Hard conclusion:** "no user keys and no daily limits" is only possible with a **commercial or VIP
agreement** with at least one provider, plus a shared cache within that provider's terms. The free
tiers are per account [U]. A single shared free account would run out within a few viewers a day.

## 6. Infrastructure requirements

- **Cloudflare:**
  - Worker route(s);
  - D1 database;
  - R2 bucket (needs the R2 subscription checkout [D]);
  - secrets for provider keys;
  - optionally the Workers Paid plan for higher CPU and limits.
- **Provider accounts:** OpenSubtitles consumer API key plus a VIP or commercial plan for volume
  [U]; optional SubDL key.
- **Generation (optional):** either Cloudflare Workers AI Whisper (no own GPU) [U], or a GPU
  machine or container with faster-whisper or WhisperX and ffmpeg. Workers cannot run ffmpeg.
- **TV:** no new dependency. It adds an SRT/WebVTT parser (small) and the cue scheduler.

## 7. Estimated operating costs

These are orders of magnitude; [U] prices must be re-checked on the vendor pages before any
decision.

| Item | Estimate |
|---|---|
| Subtitle storage | SRT ≈ 60–100 KB, about 30 KB gzipped. 100,000 files ≈ 3 GB: inside the R2 free 10 GB [D] |
| D1 | inside free limits (5 M row reads a day [D]) at small scale |
| Workers | free tier at small scale; Workers Paid about $5 a month when needed [U] |
| OpenSubtitles VIP or commercial plan | **unknown, needs a quote** [U] |
| Whisper on Workers AI | priced per audio minute [U]. A 2-hour film is 120 minutes of audio. Re-check the price |
| Whisper on a rented GPU | a 2-hour film takes a few minutes on a mid-range GPU [U]. Billed per hour while running |
| Audio transfer for generation | the server must fetch the full film (1.5–4 GB) from the IPTV provider for each generated title |

## 8. Samsung Tizen compatibility assessment

| Requirement | Assessment |
|---|---|
| No local AI processing | Fits. Translation is a remote text request (as AI-08 and AI-09 already do); generation is server-side only. |
| Minimal requests | One search call when the track sheet opens or auto-subtitles is on, plus one download. The movie hash needs 2 Range reads of 64 KB. |
| Small files | SRT about 100 KB; parsed cues for a 2-hour film are about 1,500 objects. Must be measured against the 150 MB floor. Cues are held for the current title only. |
| Rendering | Existing renderer. No AVPlay external-subtitle API is needed. Not using AVPlay's `setExternalSubtitlePath` avoids file writes. |
| Non-blocking UI | Searching runs in the background; playback never waits. |
| TLS | All external sources go through the Worker (verified pattern). |
| Duplicates | Cache by `subtitle id` on the device for the session; R2 deduplicates by SHA-256 on the server. |
| Device storage | Translated cues stored per title, capped, evicted oldest first. |

**Verdict:** feasible on the UE50MU6100 with the existing renderer. Still needs a physical test:
memory during a long film with a 1,500-cue file, and cue timing accuracy against the AVPlay
position (AVPlay reports position about once a second; the scheduler needs interpolation).

## 9. Security and legal

- **Keys:** provider keys only as Worker secrets. Nothing is sent to TVs. The Worker builds every
  upstream request itself; it is not an open proxy (same pattern as `/v1/cast`).
- **No identity:**
  - abuse control is per-IP rate limiting, strict parameter validation, size caps and caching;
  - real "user authentication" needs a user system that does not exist; that is a product decision.
- **Files:**
  - accept only SRT, WebVTT, ASS and SSA;
  - size cap of about 1 MB;
  - charset detection, then UTF-8;
  - zip extraction only in the Worker, with entry count, size and path checks (no `..`, no
    absolute paths), no nested archives.
  - The TV receives plain text and inserts it with `textContent` only, never as HTML.
- **Cache poisoning:** cache keys are derived only from validated provider ids. Content is stored by
  SHA-256 and never overwritten under the same key. Provider-returned metadata is validated.
- **Legal:**
  - subtitles are copyrighted works;
  - a self-hosted index may keep **metadata**; storing or redistributing files is allowed only
    within each provider's terms or with a licence;
  - generated subtitles of films the viewer streams from an IPTV provider raise the same question;
  - legal review is needed before S4 and S7 store content for re-use across users.
- **Generation and credentials:** server-side transcription needs the server to fetch the film. That
  means sending the viewer's IPTV URL and credentials off the TV. This conflicts with the approved
  decision "credentials only on the TV" [D]. It needs an explicit decision.

## 10. Implementation roadmap

The phases are the specification's S1–S10, reordered by value and dependency.

1. **S1:** provider interface (TS on the TV, JS on the Worker), cue model, SRT and WebVTT parser,
   cue scheduler with offset and frame-rate factor. Unit tests only.
2. **S2:** embedded detection. This mostly exists; it is wired into the shared `SubtitleService`
   and the sheet shows forced, SDH and format.
3. **S3:** OpenSubtitles adapter in the Worker (search, download, quota state), TMDB id kept from
   `get_vod_info`, movie hash on the TV. Needs keys, an account decision and a deploy approval.
4. **S5:** shared cache (R2 by SHA-256, D1 metadata, TTL by licence, storage cap, cleanup).
5. **S6:** ranking and confidence, language preference, auto-select, remember choice, refresh,
   manual nudge.
6. **S8:** AI translation through the existing AI layer: batches, timing kept, cached on the device.
7. **S4:** self-hosted index (metadata first; content only where licensed).
8. **S7:** generation service. Only after the audio and credentials decision and a legal review.
   Isolated from search.
9. **S9:** Android parity, then webOS (CP3), then Titan (CP5, gated).
10. **S10:** performance, security and release audit; physical TV tests.

## 11. Risks and open questions

1. **Provider agreement and budget:** "no limits for users" needs a paid OpenSubtitles plan or
   agreement. Quote unknown.
2. **Cloudflare plan:** OK to enable R2 and D1 (and Workers Paid if needed) on the account?
3. **Generation (S7):** accept the server fetching films with the viewer's provider credentials?
   Or restrict generation to what the TV can upload (no audio access on Tizen 3.0 yet [D]), or drop
   S7?
4. **Legal:** may cached provider files be re-used across users? Do generated subtitles go into a
   shared index?
5. **User authentication:** create EliteStream accounts, or accept anonymous use with IP rate
   limits?
6. **SubDL:** reconsider as a second source (it was rejected in Stage 7F)?
7. **[U] API facts:** quotas, the login requirement for downloads, commercial terms and the hash
   algorithm must be confirmed against the live API and terms with a real key before S3.
8. **Platforms:** webOS model unknown; Titan blocked by the HTTPS-to-HTTP question.
9. **Tizen timing:** AVPlay position granularity versus cue accuracy, measured on the TV during S1
   and S3.
