# EliteStream EPG Cloud — Phase 1 Feasibility Report

Date: 2026-11-28. Phase 1 (audit only): no production code, no deployment, no TV install, no
commit, no change to Cloudflare. Evidence sources: the Samsung TV's dev logs (measured), official
Cloudflare/AI provider documentation and live HTTP checks of EPG sources (verified this session),
and estimates (marked).

Detailed documents:
- [EPG-SOURCE-INVENTORY.md](EPG-SOURCE-INVENTORY.md) — every source checked, per country
- [EPG-COVERAGE-ANALYSIS.md](EPG-COVERAGE-ANALYSIS.md) — measured coverage, estimates, Phase 1b
- [EPG-CLOUDFLARE-ARCHITECTURE.md](EPG-CLOUDFLARE-ARCHITECTURE.md) — proposed design
- [EPG-AI-STRATEGY.md](EPG-AI-STRATEGY.md) — free AI options and their use
- [EPG-COST-ANALYSIS.md](EPG-COST-ANALYSIS.md) — quotas and usage
- [EPG-SECURITY-REVIEW.md](EPG-SECURITY-REVIEW.md) — security, legal, privacy

## Answers (Phase 1 §15)

**1. Total channels analysed.** 21,991 Live TV channels and 375 categories (measured on the TV).
Per-channel names were analysed only for a 582-channel subset (FR 463, MA 66, NL 46, AR 4, EU 3),
because the full list exists only on the TV and fetching it on the PC needs the playlist address
(contains the password). Phase 1b proposes a safe way to analyse all of them.

**2. Countries identified.** Measured on the full list (above the app's 2 % threshold): US, UK,
FR, DE, ES, IT; in the subset also NL, MA, AR (Arabic). The total number of countries in the
playlist is not known yet (Phase 1b).

**3. Channels with existing free EPG.** Measured: 2,499 of 21,991 (11.4 %) with six free country
guides on the TV; 151 of 582 (26 %) on the subset with provider + official MA + NL/FR/AE guides.

**4. Channels with potentially accessible official schedules.** Verified: 11 Moroccan channels
(Medi 1 TV ×3, SNRT ×7, Chada) — already read by the TV app. NPO (NL), BBC iBL (UK), VRT (BE) and
El País (ES) have undocumented endpoints; ARD and france.tv are excluded by robots.txt; ZDF, RTBF,
2M, M24 are not accessible.

**5. Channels without identified EPG sources.** Subset: 431 of 582 today. Of these, most are
provider-made 24/7/VOD channels (Netflix/PLAY/series loops), event slots (Ligue 1 matches),
time-shifted copies, quality duplicates and separators; a smaller group of real channels is
missing from the free guides used (NRJ 12, Chérie 25, BET, MBC 5, M24). Full-list figure: Phase 1b.

**6. Estimated achievable coverage (ESTIMATE).** Real broadcast channels of the priority
countries: 80–90 %. All 21,991 channels: about 35–50 %, because a large share are channels for
which no schedule exists anywhere.

**7. AI providers (free tiers).** Cloudflare Workers AI: 10,000 neurons/day, hard stop on Free
(usable, ≈ 3,000 short calls/day). Local Ollama/llama.cpp: unlimited, recommended for batch
matching. Groq free: usable fallback (limits to confirm). Gemini free: not for anything EU users
receive (terms require the paid service for EEA users). Mistral, Hugging Face: no free API.
OpenRouter free: 50 requests/day.

**8. Cloudflare feasibility.** Storage and delivery: yes, at €0 (R2 10 GB, free egress, CDN).
Collection and parsing: **no** — Workers Free has 10 ms CPU per request and per Cron run, too
little to parse XMLTV files of 2–60 MB. Parsing must run elsewhere for free (GitHub Actions
scheduled job, or the user's PC).

**9. Estimated monthly cost.** €0 under the stated assumptions. Possible future costs: R2
activation may need a payment method; very many installations without cache hits; private
GitHub Actions beyond the free minutes. See the cost document.

**10. Recommended architecture.** Daily GitHub Actions job (collect from allowlisted sources →
stream-parse → merge per channel → validate) → per-channel JSON + per-country directories +
optional per-country XMLTV in R2 behind `epg.elitestreamplayer.com` → the TV matches its own
playlist locally against the directory and downloads only the channels it shows. The playlist
never leaves the TV.

**11. Technical risks.** Source fragility (one-person projects, site redesigns; Spain's
epgshare01 file is stale today); official parsers break on redesign (self-healing with review);
Moroccan time changes during Ramadan; R2 activation requirements; GitHub Actions quota/policy;
matching errors (mitigated by confidence threshold and no guessing); the full channel list is not
yet analysed.

**12. Legal restrictions.** No source grants an explicit redistribution licence; epg.pw forbids
retransmission; open-epg robots forbid automated downloads; ARD/france.tv robots forbid their API
paths; EU database rights may apply to compiled schedules. A central service republishing
schedules to all installations needs a legal decision first (options in the security review).

**13. Recommended implementation sequence.**
1. Phase 1b (approval): channel census of all 21,991 channels with a local script the user runs
   (no credentials stored or sent) → real per-country counts and coverage.
2. Legal decision: private service vs. public, and which sources may be republished.
3. Phase 3: collector/parser/matcher/validator as a separate repository, run locally first,
   output files checked by hand.
4. Phase 4: alias review queue, Workers AI categorisation (budgeted), local-model matching help.
5. Phase 5: R2 staging bucket on a separate hostname, after approval.
6. Phase 6: EliteStream integration as an additional guide source, Samsung first, existing guides
   kept as fallback.

## Update after the user's clarification (enabled categories)

- Four populations measured on the TV: playlist 21,991 channels / 370 categories; enabled
  categories 8; enabled channels 582; loaded and displayed 582 (hidden channels are not loaded).
- Coverage that matters to the user: 151 of 582 enabled channels (26 %) today.
- TV storage cannot be read from the PC (sdb on this TV supports push only, no shell), so the
  census must run on the TV itself: a dev-build-only census sent to the user's own PC over the
  home network, without any playlist address, credentials or stream ids (Coverage analysis §5).
- Architecture: the TV matches and downloads guides only for its enabled channels and sends no
  user data (Architecture §7b).

## Update: dynamic selection

- 582 enabled channels is the initial selection, not a maximum. The central directory and guides
  aim at every channel the sources cover (up to all 21,991 playlist channels).
- When the user enables categories/channels, the TV loads them from its stored full list, matches
  them locally, downloads their guide files, caches them and includes them in later refreshes.
- When the user disables them, the TV stops refreshing them, removes them from the active
  selection and keeps their cached guide for a grace period (proposal 48 h) before deleting it.
  (The current uncommitted TV change drops it immediately; Phase 6 would adjust that.)
- Very large selections: full week for up to about 2,000 matched channels (estimate); beyond that
  today + tomorrow for all and the full week for favourites/recent, further days on demand.
- Credentials and playlist address stay on the TV in every case. Details: Architecture §7c.

## Update: census (Phase 1b, measured)

21,991 channels / 370 categories / 109 country or region tags; 8 categories and 582 channels
enabled; 18,391 unique channels after removing tags and quality marks. Deterministic name matching
against 15 public guide files finds 2,326 unique channels (12.6 %), 2,835 (15.5 %) with a proposed
extra tag cleanup; 467 tvg-ids match exactly. Coverage estimate for all channels revised to about
20–35 %. Details: EPG-COVERAGE-ANALYSIS.md §0b and EPG-CHANNEL-CENSUS.md.

## Verified vs. estimated

Verified: Cloudflare and AI free-tier limits (official docs), source availability, sizes and
channel counts (live requests), TV measurements (logs). Estimated: overall coverage, duplicate
shares, file sizes and request volumes of the future service, GitHub Actions quota (to verify).

## Status of related uncommitted TV-app work

The EliteStream TV app already contains (uncommitted, dev-tested on the Samsung TV) the
device-side pieces this service would build on: per-channel provider guide, official Moroccan
schedules, hidden categories not loaded, country-aware matching with alias table. No further TV
changes were made in Phase 1.
