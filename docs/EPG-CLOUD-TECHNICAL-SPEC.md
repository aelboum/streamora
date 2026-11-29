# EliteStream EPG Cloud — Technical Specification (private service, v1 draft)

Date: 2026-11-28. Status: **design only — nothing implemented or deployed.**
Builds on the seven Phase 1 reports and the census (21,991 channels, 370 categories, 582 enabled,
151 with a guide). Supersedes the proposal sections of EPG-CLOUDFLARE-ARCHITECTURE.md.
Companion documents: EPG-SOURCE-ALLOWLIST.md (which sources may be used),
EPG-FREE-TIER-VERIFICATION.md (platform limits), EPG-IMPLEMENTATION-ROADMAP.md (phases, risks).

## 1. Final architecture

```
        ┌─────────────────────── GitHub (private repository "elitestream-epg") ───────────────────────┐
        │  config/sources.json   allowlist (only CLEARED sources, see allowlist doc)                    │
        │  config/aliases.json   reviewed name variants, regional editions, closed channels             │
        │  config/overrides.json manual channel ↔ guide mappings (permanent)                            │
        │  src/                  collector, parsers, matcher, validator, generator (Node, no AI needed) │
        │  .github/workflows/daily.yml  scheduled once a day                                            │
        └───────────────┬───────────────────────────────────────────────────────────────────────────────┘
                        │ daily job: fetch → parse → merge → validate → generate → upload changed files
                        ▼
        Cloudflare R2 bucket "elitestream-epg" (PRIVATE, no public access)
          v1/index.json · v1/countries/<cc>/directory.json · v1/countries/<cc>/manifest.json
          v1/g/<guideId>/<hash>.json (content-addressed guide files) · v1/state/* (build state)
                        │ R2 binding
                        ▼
        Cloudflare Worker on epg.elitestreamplayer.com  (auth check + pass-through, ETag/304)
                        │ HTTPS, per-device token
                        ▼
        EliteStream TV (Samsung first): local matching, downloads only enabled channels' guides
```

**Platform update after verification (EPG-FREE-TIER-VERIFICATION.md):** GitHub's Actions terms
list "any other activity unrelated to the production, testing, deployment, or publication of the
software project" (GitHub-hosted runners) among prohibited uses, so the daily job runs **on the
owner's PC** (Windows Task Scheduler, or a self-hosted runner on that PC); the Git repository holds
code and config only. Storage/delivery: **Worker static assets** (up to 20,000 files, deployed by
the PC job) with `run_worker_first` and the token check — **no R2 needed** (R2 activation needs a
checkout whose card requirement is not stated); R2 is the fallback. Paths below stay the same.

Why: Workers Free has 10 ms CPU per request and per Cron run, so parsing happens outside
Cloudflare; Cloudflare only stores and serves. The bucket is private; the Worker serves files to
registered devices only. The playlist, its address and credentials never leave the TV.
(Platform choices are confirmed or adjusted in EPG-FREE-TIER-VERIFICATION.md.)

## 2. Identifiers

- **Guide channel id** (`gid`): stable, lower case, `<cc>.<slug>`, e.g. `nl.npo-1`,
  `ma.al-aoula`, `fr.france-3-alpes`. Assigned once in the directory, never reused.
- **Source channel ref**: `<sourceId>:<sourceChannelId>`, e.g. `epgshare01-nl:NPO.1.nl`.
- **Build id**: `YYYYMMDD-HHMM` UTC of the daily run.
- **Content hash**: first 16 hex chars of SHA-256 of the file body.

## 3. Data structures (all JSON, UTF-8, gzip on the wire)

### 3.1 `v1/index.json` (small, about 2 KB)
```json
{ "v": 1, "build": "20261129-0315", "generatedAt": 1764386100000,
  "countries": { "nl": { "manifest": "3f1c…", "directory": "9a0b…", "channels": 159 },
                 "ma": { "manifest": "77de…", "directory": "1e2f…", "channels": 18 } },
  "aliases": "c4d5…", "minClient": 1 }
```

### 3.2 `v1/countries/<cc>/directory.json` — guide channels of one country (20–150 KB gz)
```json
{ "v": 1, "cc": "nl", "build": "20261129-0315",
  "channels": [
    { "gid": "nl.npo-1", "names": ["NPO 1", "NPO1", "Nederland 1"], "ids": ["NPO.1.nl", "npo1.nl"],
      "tz": "Europe/Amsterdam", "lang": "nl", "logo": "https://…", "days": 5,
      "quality": { "desc": 0.97, "cat": true, "rating": "kijkwijzer" },
      "shiftOf": null, "closed": false }
  ] }
```
`names` = display names (all sources + reviewed aliases); `ids` = source channel ids (tvg-id
candidates for exact matching); `shiftOf` = `{ "gid": "uk.itv-1", "min": 60 }` for derived +1
channels; `closed` = channel no longer broadcasts (never matched).

### 3.3 `v1/countries/<cc>/manifest.json` — current file per guide channel (≈ 30 bytes × channels)
```json
{ "v": 1, "build": "20261129-0315",
  "files": { "nl.npo-1": ["5e0a9c1b2d3e4f50", 1764633600000], "nl.rtl-4": ["…", 1764633600000] } }
```
`[hash, dataEndsAt]`. The TV compares with its cache and downloads only changed files.

### 3.4 `v1/g/<gid>/<hash>.json` — one channel's guide (5–20 KB gz, at most 7 days, cap 128 KB)
```json
{ "v": 1, "gid": "nl.npo-1", "tz": "Europe/Amsterdam", "from": 1764374400000, "to": 1764979200000,
  "src": ["epgshare01-nl"],
  "p": [ [29406240, 30, "NOS Journaal", "Het laatste nieuws.", "news", "AL", 0],
         [29406270, 25, "Tijd voor MAX", "", "", "", 0] ] }
```
Row = `[startMin (UTC minutes since epoch), durMin, title, desc, category, rating, flags]`
(flags: 1 = live, 2 = premiere/new, 4 = repeat). Title ≤ 200 chars, desc ≤ 1,000 chars.
This mirrors the row format the TV already stores internally (EpgRow), so the client needs no
XML parser for cloud guides.

### 3.5 `v1/aliases.json` — reviewed matching aids (from `config/aliases.json`)
```json
{ "v": 1, "variants": [["^tnt(.+)$", "$1"], ["^aloula(?:inter)?$", "alaoula"]],
  "tags": "^[\\[(|]?[A-Z]{2,5}[\\])|]?\\s*[-:|]\\s*", "quality": ["uhd","fhd","hd","sd","4k","lq","hevc"] }
```

### 3.6 Build state (private, only for the job): `v1/state/last-build.json`, `v1/state/source-stats.json`
Per source: last successful fetch, channels, programmes, first/last programme time — used by the
validator to reject a source that suddenly shrinks.

## 4. API between EliteStream and the EPG Cloud (read-only, HTTPS)

Base: `https://epg.elitestreamplayer.com/v1/` — all requests carry
`Authorization: Device <token>`; responses carry `ETag`; the TV sends `If-None-Match` → `304`.

| Method & path | Returns | Cache |
|---|---|---|
| `GET /v1/index.json` | index (3.1) | 10 min |
| `GET /v1/countries/<cc>/directory.json?h=<hash>` | directory (3.2) | immutable per hash |
| `GET /v1/countries/<cc>/manifest.json` | manifest (3.3) | 10 min |
| `GET /v1/g/<gid>/<hash>.json` | guide file (3.4) | immutable (content-addressed) |
| `GET /v1/aliases.json?h=<hash>` | aliases (3.5) | immutable per hash |
| `GET /v1/health` | `{ "ok": true, "build": "…", "age": seconds }` | none |

Errors: `401` (missing/unknown token), `403` (revoked), `404` (unknown file), `429` (per-token rate
limit, e.g. 2,000 requests/hour), `503` (no valid build yet). No endpoint accepts a URL or any
playlist data; there is no upload endpoint for clients.

Device tokens (private access): 32 random bytes, base64url; the Worker stores only SHA-256 hashes
(Worker secret or a small KV list, ≤ 20 devices). Issued by the owner (decision D3 in the
roadmap), stored on the TV in the secure key store, revocable per device. No key is embedded in
the app package.

## 5. Daily update workflow (about 03:15 UTC)

1. **Checkout** config (allowlist, aliases, overrides) and code.
2. **Fetch** each allowlisted source with `If-Modified-Since`/`ETag`, a descriptive User-Agent with
   a contact address, one request at a time, honouring robots.txt and crawl delays (Chada 10 s).
   Skip unchanged sources.
3. **Parse** streaming (XMLTV SAX parser; official-site parsers for Medi 1 / SNRT / Chada as in the
   TV app), convert every time to UTC using the source's offset or the broadcaster's zone
   (Africa/Casablanca including Ramadan rules, Europe/Amsterdam …).
4. **Validate per source**: programmes ascending, no overlaps > 1 min, durations 1 min–12 h, at least
   70 % of the previous day's channel count and programme count, data reaching ≥ 24 h ahead, sane
   local start-hour distribution (timezone check). A failing source keeps its last good data and is
   marked degraded.
5. **Merge** into guide channels: directory entry → ordered source refs (best first); per time slot
   the best source wins; record provenance; derive `shiftOf` channels.
6. **Generate** directories, manifests, guide files; compute hashes.
7. **Upload** only new hashes to R2 (S3 API, token from a secret, scoped to this bucket); then
   write manifests, then `index.json` last (atomic switch). Delete guide objects no manifest
   references for 3 builds.
8. **Report**: job summary (per source status, channels, programmes, directory coverage); on
   failure or degraded sources open/update a GitHub issue. A build that fails validation as a whole
   is never published.

## 6. EliteStream TV client (Phase 6, needs approval; outline)

1. On refresh: `GET index.json`; countries = countries of the **enabled** channels (detected on the
   TV, e.g. FR, MA, NL, AR today).
2. For each country: directory (only when its hash changed) → local matching of enabled channels:
   manual override 1.0 → exact tvg-id in `ids` 1.0 → name in `names` (same country) 0.85 → alias 0.8
   → below 0.8 nothing (no guess). Quality copies share one guide; `+1/+6H` channels use `shiftOf`.
3. Manifest per country → download `g/<gid>/<hash>.json` only for matched enabled channels whose
   hash changed (6 parallel; the per-channel approach already proven on this TV).
4. Store in the existing catalogue store; the guide index is built from these files (no XML).
5. Newly enabled channels: matched and fetched on the next refresh or right after the category
   manager closes. Disabled channels: no refresh, removed from the active selection, files kept
   48 h, then deleted.
6. Fallbacks stay: provider per-channel guide, then the existing on-TV sources, when the cloud is
   unreachable or a channel is not in the directory.
7. The TV sends only the token and file paths; never playlist data, names or credentials.
