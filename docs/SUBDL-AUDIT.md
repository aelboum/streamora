# SubDL as a second subtitle source: audit

Date: 2026-12-04. Status: audit only. Nothing is built, deployed or committed.

This reverses the earlier owner decision "SubDL stays excluded" (2026-11-30, Stage 7E/7F) at the owner's request ("ik wil subdl.com ook toevoegen"). It builds on the SubDL section of `docs/STAGE-7F-AUDIT.md`.

## Sources used

- **SubDL API page (v1), pasted by the owner from a browser on 2026-12-04** [DOC]. `subdl.com/api-doc` answers HTTP 403 to automated fetches.
- **The working SubDL client in the separate `Documents\123movies` project** [CODE, read only]: `scripts/lib/subdl.mjs`, `scripts/relay.mjs` and `docs/TEST-REPORT.md`. The key file `subdl.key` was **not** opened.
- **Not read:** the SubDL **Terms** page and the new **API v2 developer docs**.

## Facts from the API page [DOC]

**Search**
- `GET https://api.subdl.com/api/v1/subtitles`. The key goes in `api_key` in the query string, and at least one of `film_name`, `file_name`, `sd_id`, `imdb_id` or `tmdb_id` is required.
- Further filters:
  - `type` (`movie` / `tv`), `season_number`, `episode_number`, `year`;
  - `languages`, with codes such as `EN,FR`;
  - `subs_per_page` (default 10, max 30), `hi`, `full_season`;
  - `unpack=1` (single files inside packs), `client` (`custom_integration`).
- `prefer_followed`: "Leave it out for apps whose key serves many people". So use by an app that serves many viewers is an expected case.

**Response**
- `results[]`: the matched film or show, with `imdb_id`, `tmdb_id`, `type`, `name`, `sd_id` and `year`.
- `subtitles[]`: "for the first movie/TV show in results". Each row has `release_name`, `name`, `url` (`/subtitle/<n_id>-<id>.zip`), `season`, `episode`, `fps`, `hi` and `full_season`.
- With `unpack=1`, rows also get `unpack_files[]`, each with `language`, `format`, `size`, `md5` and `url`.
- Errors come back as `{status: false, error}`.
- The film identity can therefore be checked against our TMDB id and year (matching levels as for OpenSubtitles).

**Download**
- The download link is `https://dl.subdl.com` followed by the row's `url`, and gives a ZIP.
- With `unpack=1`, `https://dl.subdl.com/subtitle/{n_id}/{file_n_id}` gives a single raw subtitle file.
- **Anonymous downloads need no key.** The limit is "300 downloads per day per IP".
- Key-authenticated downloads are for paid users only and use the account quota.

**Limits**
- Free key: **2,000 requests per day**. Rate limiting is "account-wide".
- Pro: 30,000 requests a day and 2,000 key-authenticated downloads a day. Pro also has autocomplete, `/search` and AI translation (paid; not needed, the app has its own).

**Also on the page**
- Account status: `GET /api/v1/me?api_key=…`.
- API v2 exists ("cleaner endpoints").

## Consequences for EliteStream

1. **Search must go through the relay** (key as Worker secret `SUBDL_API_KEY`). Like OpenSubtitles, it is shared by all viewers through the existing gate.
   - 2,000 a day is the global cap.
   - Per-install and per-IP shares of that cap, e.g. 60 per install and 120 per IP a day, are an owner decision.
   - Search by `tmdb_id` when the provider states it, otherwise `film_name` plus `year`.
   - Use `type`, `languages` (upper case), `subs_per_page=30`, `unpack=1` and `client=custom_integration`.
2. **Download options**
   - **(a) Through the relay.** The Worker fetches the file and returns plain SRT. It is simple for the TV, but all viewers would share Cloudflare's outgoing addresses, and the "300 per IP" rule then behaves unpredictably.
   - **(b) Directly from the TV.** The download is anonymous and needs no key, so each household gets its own 300 a day.
     - The TV then needs plain HTTPS to `dl.subdl.com`. Tizen 3.0 may not trust its certificate chain (see the earlier Let's Encrypt issue), so this must be measured.
     - The TV also needs `unpack=1` raw files, or ZIP unpacking on the TV. `src/content/gzip.ts` already inflates raw deflate.
   - **Recommendation:** (b) when the TV can reach `dl.subdl.com`, otherwise (a).
3. **No key ever reaches the TV.** Search answers are rebuilt by the Worker, and download links carry no key on the free tier.
4. **Matching:** `results[]` carries `tmdb_id`, `imdb_id` and `year`. Results are accepted only when they agree, else they are marked "uncertain", as for OpenSubtitles.

## Still unknown

1. **Terms:** commercial use, apps, caching, storing on the viewer's USB, attribution. The owner must read the Terms page.
2. **Requests per second.** Only daily figures are given.
3. Whether `api.subdl.com` and `dl.subdl.com` answer requests from a Cloudflare Worker, and whether the TV can open `dl.subdl.com` over HTTPS.
4. Whether `unpack=1` file URLs also work for single-film (non-pack) subtitles.
5. Coverage on this catalogue, compared with OpenSubtitles: 20/64 films with Dutch, about 31% ±11%, sample of 2026-12-04.

## Fit in EliteStream [CODE]

- **TV:** `src/subtitles/providers.ts` already merges several providers (`searchAll`, `dedupe`, ranking).
  - A new `src/subtitles/subdl.ts` would implement `SubtitleProvider`, labelled "SubDL".
  - Matching levels, AUTO SYNC, AI translation, remembering the choice per film and USB storage apply to it unchanged.
- **Relay:** a new route next to `relay/src/subs.js` (`/v1/subs/subdl/search`, and `/download` for option a), using the existing gate.
- No new dependencies. No IPTV data leaves the TV: only the TMDB id or a cleaned title, the year and the languages.

## Proposed next steps (each needs the owner's word)

1. The owner reads the SubDL Terms and creates a free API key, stored in `C:\Users\imran\subdl-test.key` (used only through an environment variable, never printed).
2. **Measure (no deploy):**
   - From the PC, the same 64-film sample as the OpenSubtitles run, with `languages=NL`.
   - Check whether `results[]` carries ids and years.
   - Download one subtitle as a ZIP and as an `unpack` raw file.
   - With a dev build on the TV, a single HTTPS request to `dl.subdl.com` (certificate check).
   - Through a Worker preview (`wrangler dev --remote`), check access from Cloudflare.
3. **Build:** the relay route plus the TV provider, with tests. Then deploy the relay (owner approval) and install on the TV.

## Measurement 1 (2026-12-04, from the PC, owner's free key)

Not yet done: the Worker preview (access from Cloudflare) and the HTTPS test on the TV. Both need the owner's word (the TV test needs "install").

**Key and API**
- `GET /api/v1/me` answered HTTP 200 `{status: true}`. The key works.
- No HTTP 429 in about 80 requests, sent 1.5 s apart.
- Rows carry `lang: "dutch"` and `language: "NL"`, `url`, `fps`, `hi` and `full_season`.
- `results[0]` carries `name`, `year`, `tmdb_id` and `imdb_id`. 34 of 64 searches returned a film with an id.

**Download, no key needed**
- ZIP: HTTP 200, 28 KB `application/zip`, which unpacked to an SRT with 934 cues.
- `unpack=1` also works for a single film. The raw file came back as HTTP 200 `application/octet-stream` with 1,370 cues, so no ZIP is needed.

**Coverage: same 64 films, Dutch, searched by title and year**

| | Films with Dutch |
|---|---|
| OpenSubtitles | 20 (31%) |
| SubDL | 11 (17%), of which 4 were missed by OpenSubtitles |
| Either source | 24 (38%) |

- SubDL resolves foreign titles to the film: "El fundador" became "The Founder", and "Plan de Escape 3" became "Escape Plan: The Extractors". That is where its 4 extra films came from.
- OpenSubtitles title searches missed those 4. A TMDB-id search, which the app uses when the provider states an id, would likely find them there too.
- SubDL returned a different film for 2 titles: "On the Edge" (2022 gave the 2006 film) and "The Paper Boy" (2011 gave the 2015 film). Its year check is loose, so the relay must enforce the year (±1).
- Per-film results: `logs/subdl-steekproef.csv` (gitignored).

## Measurement 2: from Cloudflare (2026-12-04, remote preview, not deployed)

- **Setup:** a throwaway Worker `subdl-probe-preview` ran with `wrangler dev --remote`.
  - The key came from a local `.dev.vars`, deleted afterwards.
  - The live relay and its secrets were not touched.
- **Search:** `tmdb_id=329`, `languages=NL`, `unpack=1` answered HTTP 200 in about 40 ms with JSON. It found "Jurassic Park 1993" with 5 Dutch rows, and no Cloudflare challenge (`cf-mitigated` absent).
- **Download:** the raw `unpack` file from `dl.subdl.com` answered HTTP 200 in about 70–90 ms. It was 90 KB `application/octet-stream` with 1,159 cues, again with no challenge.
- **Runtime:** `DecompressionStream('deflate-raw')` is available in the Worker runtime, so ZIPs can be unpacked there if ever needed.
- **Conclusion:** the relay can serve SubDL search and download.
- **Still open:** the Terms, and whether the TV itself can open `dl.subdl.com` over HTTPS (download option b).

## Terms of Service (pasted by the owner, version of 2026-09-06)

Quoted:
- "You may use the SUBDL API in commercial apps, websites, and services with an active paid plan, subject to that plan's API allowances and these terms. **A free API key must not be used as a shared key to power a commercial service for its users.**"
- "Alternatively, your app may let each user bring their own API key, including in a commercial app. Direct users to create or sign in to their own SUBDL account and obtain their API key, then enter it in your app. … do not pool keys, share them between users, or use them to bypass limits. Protect users' keys and do not ask for their SUBDL passwords."
- "Follow published API documentation, rate limits, authentication rules, and caching rules."
- There is no rule on storing a downloaded subtitle on the viewer's device. The viewer is "responsible for how you use any subtitle file".

**Consequence:** the plan above (one free key as a relay secret, shared by all viewers) is **not allowed** for EliteStream, which the owner confirmed is commercial. The allowed routes are:

- **A. A paid SubDL plan** for one shared key on the relay. This costs money (price not seen) and so breaks the €0 budget without the owner's approval.
- **B. Bring your own key.** Each viewer creates a free SubDL account and enters their own key in Settings, the same pattern as the viewer's own Gemini key, including phone pairing for typing it.
  - The key stays on the TV (key store) and is used only for that viewer, never pooled.
  - If the TV cannot reach `api.subdl.com` over HTTPS (Tizen 3.0 certificate trust), requests go through the relay as a pass-through. The relay forwards the viewer's key in that one request and never stores or logs it.
  - Downloads are anonymous (300 per day per IP), so each household downloads with its own address.
- **C. Personal use only:** the owner's free key in the owner's own app, not shipped to other viewers. This is allowed, but is not a product feature.

**Recommendation:** B. It costs €0, is explicitly allowed for commercial apps, and gives each viewer their own 2,000 searches a day. The cost is one extra setup step for the viewer. Without a key, SubDL simply does not appear, and OpenSubtitles works as before.

The test key `C:\Users\imran\subdl-test.key` is the owner's own free key, used for this measurement only (personal use). It is not placed on the relay.

## Decision and build (2026-12-04)

Owner: "bouw het in de relay voor nu niemand anders gebruikt het later neem ik een abo". So SubDL is built **the same way as OpenSubtitles**, through the relay (route A in shape):
- The owner uses it alone for now, and takes a paid SubDL plan before other viewers get this build. Until then, the free key is used only by the owner.
- The earlier route-C build (the viewer's own key on the TV) was removed again before release. There is no key entry in Settings.

**Relay** (`relay/src/subdl.js`, routes in `relay/src/subs.js`; not deployed):
- `GET /v1/subs/subdl/search` and `/v1/subs/subdl/download`, through the same gate (`SubsGate`, 5 requests per second in total).
- The key is the Worker secret `SUBDL_API_KEY`. Without it, the routes answer `unavailable` and the TV skips SubDL.
- The answer is rebuilt from known fields only, with no key and no other links. The file is decoded to text in the Worker: UTF-8, UTF-16, or Windows-1252 as the fallback.
- **Limits** per UTC day:
  - 1,800 searches;
  - 250 downloads in total and 40 per installation;
  - 120 searches per installation per hour.

  A SubDL 429 or limit answer stops calls until the time SubDL gives.
- Downloads are anonymous on the free plan. With a paid plan, set `SUBDL_KEYED_DOWNLOAD = "1"`.

**TV:** `src/subtitles/subdl.ts` asks the relay, in the same way as OpenSubtitles (shared `createRelayCaller`). The film check is strict: by TMDB id, or by title with year ±1. A translated title is accepted only with the very same year.

**Live check (local run of the relay code, no deploy, owner's key):**

| Search | Result |
|---|---|
| Jurassic Park (by TMDB id) | 28 results, Dutch first, 1,159 cues, accents correct |
| "El fundador" (title) | The Founder 2016, marked "unknown" |
| "On the Edge" 2022 | Refused: SubDL's film was the 2006 one |
| Game of Thrones S1E3 | Correct episode file |

**Still to do (each needs the owner's word):**
1. Put the key on the live relay: `wrangler secret put SUBDL_API_KEY`.
2. Deploy the relay.
3. Install on the TV.

## Live relay and download route (2026-12-04, evening)

- **Relay deployed** (version `188eeb6e`), after `origin/main` was merged in first so that the own translator (migration v4) stayed live. SubDL search through the live relay works.
- **Download through the relay failed.** `dl.subdl.com` answered the Worker with HTTP 429 until midnight UTC on the first try. The anonymous limit of 300 per IP is shared with every other Worker on Cloudflare's outgoing address.
- **Owner: "tv downloaden".** The TV now fetches the file itself from `dl.subdl.com`, with no key, so each household has its own 300 a day. Search stays on the relay, with the key.
  - The relay route `/v1/subs/subdl/download` stays, for a paid plan (`SUBDL_KEYED_DOWNLOAD = "1"`).
- **Checked from the PC**, using the TV code against the live relay plus direct download:
  - Jurassic Park: 1,159 cues, accents correct;
  - Game of Thrones S1E3: 482 cues.
- **Still to do:** the TV test, to confirm the TV trusts the `dl.subdl.com` certificate.
