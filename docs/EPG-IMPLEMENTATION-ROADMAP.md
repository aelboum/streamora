# EliteStream EPG Cloud — Implementation Roadmap, Risks and Decisions

Date: 2026-11-28. Status: **planning complete; nothing implemented or deployed.**
Supersedes the implementation sequence in EPG-CLOUD-FEASIBILITY-REPORT.md (§13).
Inputs: the seven Phase 1 reports, the census, EPG-SOURCE-ALLOWLIST.md,
EPG-FREE-TIER-VERIFICATION.md, EPG-CLOUD-TECHNICAL-SPEC.md.

## 1. Readiness

| Area | Status |
|---|---|
| Architecture, data structures, API, daily workflow | **Ready** (technical spec) |
| Platform at €0 | **Ready**: collector on the owner's PC; Cloudflare Worker static assets + token check; no R2 |
| Channel directory source | **Ready**: iptv-org database (CC0/Unlicense) + census (local only) |
| Schedule sources for FR / MA / NL / BE / UK / DE / ES / US | **Blocked**: no source is cleared; written permission needed (allowlist §2). Only EiTB (Basque, public domain) is cleared |
| Development environment | ready (Node 24, wrangler installed, Cloudflare account, domain) |

## 2. Phases (small, testable; each needs explicit approval to start)

| # | Phase | Output | Exit test | Network / deploy |
|---|---|---|---|---|
| P0 | **Decisions and permission requests** | answers to D1–D7; owner sends permission mails (draft in allowlist §5) | answers recorded in the allowlist | none by me |
| P1 | **Engine skeleton (offline)** — new private repo `elitestream-epg` (separate from the app) | data types, XMLTV SAX parser, UTC/timezone handling, validator, file generator; fixtures only | unit tests on fixtures; generated files match the spec schemas | none |
| P2 | **Channel directory** from iptv-org database | `directory/<cc>.json` per country, stable `gid`s, aliases file | schema tests; spot checks for NL/FR/MA | download of the public CC0 database only |
| P3 | **Matching evaluation (offline)** against the census | per-country match rate with confidence scores, review list of uncertain matches, "USA - " tag fix, quality-copy grouping, `+1` derivation | coverage report vs census (no schedules needed) | none |
| P4 | **First cleared schedule source**: EiTB (and each source that gets permission, one at a time) | parser + validator rules per source | 7 days of local runs without validation failures | fetches of cleared sources only |
| P5 | **Private delivery, local**: Worker with static assets, token check, ETag/304, rate limit | Worker code, `wrangler dev` (local, no deploy) | integration tests: 401/403/404/304/429; CPU per request well under 10 ms | none |
| P6 | **Staging deploy** (approval): `epg-staging.elitestreamplayer.com`, test token | deployed Worker, assets from P4 | requests from the PC; logs; limits observed | **deploy** (approval) |
| P7 | **Daily job on the PC** (approval): Task Scheduler, logs, failure report | scheduled build + deploy | 7 consecutive daily builds, last-good kept on failure | daily deploy |
| P8 | **TV client in a dev build** (approval): cloud source, local matching, enabled-only downloads, 48 h retention, newly enabled channels, fallbacks | dev build | Samsung test: guide for enabled channels, enable/disable behaviour, memory | **TV install** (approval) |
| P9 | **Optional AI help** (approval): local model proposes aliases for unmatched channels → review list | suggestions only | precision on a hand-checked sample; nothing auto-applied | none |
| P10 | **Production switch** (approval): production hostname, release build of the app | — | — | deploy + TV install |

## 3. Decisions needed

| # | Decision | Options / recommendation |
|---|---|---|
| D1 | Where the daily job runs | **owner's PC (recommended)**, self-hosted runner on the PC, or GitHub-hosted runners (terms risk) |
| D2 | Storage | **Worker static assets (recommended)** or R2 (checkout, possible card) |
| D3 | Device registration | **owner-generated token entered once via phone QR (recommended)**, or Cloudflare Access service tokens |
| D4 | Which permission requests to send | recommended first: epgshare01, xmltvfr.fr, SNRT, Medi 1 TV; later i.mjh.nz, open-epg |
| D5 | What to do while permissions are pending | **keep today's on-TV fetching for personal use (recommended)**; build P1–P3 and P5 meanwhile |
| D6 | Chada in the uncommitted TV app (its terms forbid compilation without a licence) | remove before commit (recommended) or keep for strictly personal use |
| D7 | Repository visibility | private (recommended; the job does not run on GitHub-hosted runners, so no minutes are needed) |

## 4. Unresolved risks

| Risk | Impact | Mitigation |
|---|---|---|
| No permission granted by the main aggregators | the cloud has no schedules for FR/NL/MA | TV keeps personal-use fetching; cloud serves directory + matching tables only |
| Aggregator permission may not cover broadcasters' rights / EU database right | legal exposure | private use only, credit sources, ask what they can grant, stop on request |
| PC must be on for the daily job | stale guides | job catches up on next start; TV falls back to its own sources; manifest shows build age |
| Source changes or outages (one-person projects; ES1 stale today) | gaps | validator keeps last good data; per-source health in the build report |
| Official-site parsers break on redesign | gaps for Moroccan channels | saved-page tests, failure report, human-reviewed fixes |
| Ramadan time shift in Morocco | schedules 1 h off | model Africa/Casablanca rules per year in the parser config |
| Worker request limit (100k/day) | only relevant beyond about 100 TVs | per-token rate limits; country bundles if needed |
| Matching errors | wrong schedule shown | confidence threshold 0.8, no guessing, manual overrides, review list |
| Author certificate of the TV app expires 2027-01-01 | app updates blocked / uninstall needed | separate task (see SAMSUNG-BUILD-REPORT-0.3.5.md) — before any TV-client work |
| Uncommitted TV work | loss of work | commit on request |

## 5. Approval needed before development begins

1. Answers to D1–D7.
2. "Go P1" (offline engine skeleton in a new private repository; no network sources, no deploy).
3. Separately, as permissions arrive: approval per source to move it into the allowlist.
