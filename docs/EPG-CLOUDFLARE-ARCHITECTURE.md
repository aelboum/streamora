# EPG Cloud Architecture (EliteStream EPG Cloud, Phase 1 proposal)

Date: 2026-11-28. Linked from EPG-CLOUD-FEASIBILITY-REPORT.md. Proposal only; nothing built or
deployed. [V] = verified in official Cloudflare documentation this session; [I] = inference;
[U] = not verified this session, must be checked before Phase 3.

## 1. The deciding constraint

Cloudflare Workers Free gives **10 ms CPU per invocation, for HTTP requests and for Cron
Triggers alike** [V] (developers.cloudflare.com/workers/platform/limits/). Workflows steps also get
10 ms on Free [V]. Parsing a 2–60 MB XMLTV file needs hundreds of milliseconds to seconds of CPU
[I], and 128 MB per isolate [V] cannot hold a 60 MB string plus parsed data [I].

**Therefore: collection and parsing cannot run inside Cloudflare on the Free plan.** Cloudflare is
used for what it does well at €0: storage, CDN delivery and a tiny API.

## 2. Recommended architecture (€0)

```
 Sources (epgshare01, xmltvfr.fr, official MA sites, …)
        │  once a day, allowlisted URLs only
        ▼
 COLLECTOR + PARSER + MATCHER + VALIDATOR
   GitHub Actions scheduled workflow (Node, streaming XML parser)      [U] quota
   (fallback: the user's PC as a Windows scheduled task)
        │  writes only after validation passed
        ▼
 Cloudflare R2 bucket "epg" (public, custom domain epg.elitestreamplayer.com)  [V] free egress
   /v1/manifest.json              build id, date, per-file hashes, source status
   /v1/directory/<cc>.json        guide channels of a country: id, names, aliases, logo, tz
   /v1/ch/<guideId>.json          one channel, 5–7 days, compact rows
   /v1/xmltv/<cc>.xml.gz          optional standard XMLTV per country
        │  CDN-cached (cache hits do not reach R2) [I]
        ▼
 EliteStream app (Samsung first)
   matches its own playlist locally against /directory/<cc>.json,
   downloads only /ch/<id>.json for the channels it shows
```

Why this shape:
- **Privacy:** the user's playlist (and its credentials) never leaves the TV. The service only
  publishes a directory of guide channels; matching to the playlist happens on the device.
- **TV memory:** the TV never parses large XML again. It reads small JSON files one at a time
  (the per-channel approach already proven on the TV: 582 requests in about 6.5 s, no memory stop).
- **No Worker in the hot path:** a public R2 bucket on a custom domain serves files without
  Worker invocations, so the 100,000 requests/day Worker limit [V] does not apply to guide
  downloads [I]. A Worker is optional (manifest, health, admin) and stays within 10 ms per request.

## 3. Components and free limits

| Component | Use | Free limit | Fit |
|---|---|---|---|
| GitHub Actions | daily collection/parsing | [U] public repo: free; private repo: 2,000 min/month on GitHub Free | a daily 10–20 min job ≈ 300–600 min/month: fits [I] |
| R2 | file storage + delivery | 10 GB-month, 1 M Class A, 10 M Class B ops/month, **egress free** [V]; enabling R2 requires a subscription checkout (card requirement not stated) [V] | fits; see cost doc for counts |
| Cloudflare CDN | caching R2 files | included [I] | fits |
| Workers (optional) | manifest/health/admin API | 100k req/day, 10 ms CPU [V] | fits for small JSON |
| Cron Triggers | not used for parsing | 5 per account [V] | not needed |
| D1 | not needed in v1 (directory lives in the Git repo as JSON) | 5 M rows read/day, 100k written/day [V] | optional later |
| KV | not needed (1,000 writes/day [V] too low for per-channel files) | — | avoid |
| Workers AI | optional enrichment | 10,000 neurons/day, hard stop on Free [V] | see AI doc |

## 4. Channel matching engine (central part + device part)

Central (in the collector, deterministic first):
1. Build the **guide directory**: every guide channel from every source, with id, display names,
   country (from id ending / source file), language, logo, timezone.
2. Merge the same channel across sources (same normalised name + country) into one **guide
   channel** with a stable id, ordered sources (best first) and provenance per programme.
3. Alias table (repo file, reviewed): spelling variants (e.g. "Al Oula" → "Al Aoula",
   "F3 Alpes" → "France 3 Alpes"), regional editions, closed channels.
4. Time-shift derivation: "+1/+2/+6H" channels are derived from the base schedule only when the
   offset is explicit in the name.

On the device (already largely in EliteStream today):
- Exact tvg-id → confidence 1.0
- tvg-id read as a name, same country → 0.9
- Exact normalised name (quality marks and country tags removed), same country → 0.85
- Alias table hit → 0.8
- Fuzzy (token overlap) → **suggestion only, never assigned automatically** (< 0.8)
- Manual mapping by the user → 1.0, stored on the device and never overwritten.
- Quality duplicates (SD/HD/FHD/UHD) of one channel share its guide.

Confidence threshold for automatic assignment: 0.8. Below it nothing is shown (no guess).

## 5. Formats

| File | Contents | Size estimate [I] |
|---|---|---|
| `/v1/ch/<id>.json` | `{"id","tz","from","to","p":[[startMin,durMin,"title","desc","cat","rating"],…]}` 5–7 days | 5–20 KB gz per channel |
| `/v1/directory/<cc>.json` | guide channels of a country with names/aliases | 20–150 KB gz per country |
| `/v1/xmltv/<cc>.xml.gz` | standard XMLTV for third-party players | 1–10 MB gz per country |
| `/v1/manifest.json` | build id, file hashes, source health | < 50 KB |

Recommendation: **per-channel files + per-country directories**, not one large global file
(a global XMLTV of tens of MB is exactly what the TV cannot parse). `global.xml`/`global.json` from
the brief are dropped; per-country XMLTV covers third-party use.

## 6. Reliability

- A build is published only if every file validates (times ascending, no overlaps beyond 1 min,
  timezone sanity: programme starts cluster on round local hours, coverage ≥ 70 % of the previous
  build per source). Otherwise the last good build stays live (files are written to
  `/v1/builds/<id>/` and the manifest is switched last).
- Each programme row keeps its source; the manifest lists per-source status and age.
- Fallback order per channel (best first), e.g. FR: xmltvfr.fr → epgshare01 FR1.
- Timezones: XMLTV carries offsets; official MA sites use Africa/Casablanca (UTC+1, UTC+0 in
  Ramadan — must be modelled); Dutch channels Europe/Amsterdam.

## 7. Self-healing scrapers (official-site parsers)

1. Daily run validates each parser's output against the previous days (count, time spread).
2. On failure: the run keeps the last good data for that source, opens a GitHub issue with the
   page's structural diff (tag/class histogram), and marks the source "degraded" in the manifest.
3. Optional: an AI step (local model or Workers AI) proposes a parser patch as a pull request.
4. Automated tests (saved sample pages) must pass; **a human merges**. Nothing AI-written is
   executed or deployed without review.

## 7b. Enabled channels only (updated after the user's clarification)

EliteStream loads only the categories the user enabled (measured: 8 of 370 categories, 582 of
21,991 channels). The EPG flow follows that:

1. The service builds guides for all guide channels of its sources (independent of any user).
2. The TV matches **only its enabled channels** against the directory of the countries those
   channels belong to (countries detected on the TV from the enabled channels; measured today:
   FR, MA, NL, AR).
3. The TV downloads `/v1/ch/<id>.json` **only for matched enabled channels** (today at most 582
   files, typically fewer: one guide file serves all SD/HD/FHD/UHD copies of a channel).
4. Hiding a category drops its guide files from the TV at once (already implemented on the TV
   for the current guide); enabling one fetches the missing files on the next refresh.
5. The TV sends nothing about the user: no playlist, no category list, no channel list; the
   requests are plain downloads of public files, the same for every user.

Consequence for the service: its load does not grow with the size of users' playlists, only with
the number of enabled channels per installation (CDN-cached, identical files for everyone).

## 7c. Dynamic selection (requirement: the selection changes; 582 is only the start)

The central service is **selection-independent**: its directory covers every guide channel of
every source (aiming at everything that could match any of the 21,991 playlist channels), and it
publishes a file per guide channel. Which files a TV downloads is decided on the TV only.

On the TV the "active EPG selection" = the enabled channels (from Manage categories). It is
re-evaluated whenever the selection changes and at every refresh:

| Event | TV behaviour |
|---|---|
| Category/channel enabled | 1. load the newly enabled channels from the stored full list (no provider download needed; the full list is already on the TV — change F); 2. add them to the local channel index; 3. match them against the directory (download the directory of a newly appearing country if needed); 4. download their `/v1/ch/<id>.json`; 5. cache them; 6. include them in later refreshes |
| Category/channel disabled | 1. stop refreshing them; 2. remove them from the active selection (not loaded, not shown); 3. keep their cached guide files for a grace period (proposal: 48 h, or until the file's data ends) so re-enabling is instant; then delete |
| Daily refresh | refresh only files of the active selection whose data ends within 2 days or whose manifest hash changed; skip unchanged files |
| Playlist update | new channels in enabled categories join the selection automatically; channels that disappeared leave it |

Note: the current TV implementation (change F, uncommitted) drops the guide data of hidden
channels **immediately**. Under this requirement Phase 6 changes that to the grace period above.

Local matching table: `channelId → guideId (+ confidence, source of the match)`, stored on the
TV, recomputed only for channels that are new in the selection or when the directory version
changes; manual mappings are never overwritten.

Scale limits on the TV (Samsung UE50MU6100, measured: 221 MB free app storage, 160–380 MB free
memory): one guide file is about 5–20 KB gzipped (estimate). Up to roughly 2,000 matched channels
can be kept with full 5–7 days (≈ 40 MB, estimate). For very large selections (up to all 21,991
channels) the TV keeps **today + tomorrow** for all of them and the full week only for favourites
and recently watched channels, and fetches further days on demand when the guide grid is scrolled.
Quality duplicates (SD/HD/FHD/UHD of one channel) share one file, which reduces the count a lot.

## 8. TV integration (Phase 6, later, needs approval)

EliteStream gains one more guide source type, "EliteStream EPG": download
`/v1/directory/<cc>.json` for the playlist's countries, match locally, then fetch
`/v1/ch/<id>.json` for the shown channels (6 at a time, as the per-channel provider guide does
today), cache them in the existing catalogue store, refresh daily. Existing provider and free
guides stay as fallbacks.
