# EPG Coverage Analysis (EliteStream EPG Cloud, Phase 1)

Date: 2026-11-28. Linked from EPG-CLOUD-FEASIBILITY-REPORT.md.
**Measured** = taken from the Samsung TV's own dev logs (dev sink, scratchpad `sink.log`).
**Estimate** = reasoning, not measured. No playlist address or credential was read or stored.

## 0. Four channel populations (updated 2026-11-28 after the user's clarification)

EliteStream loads only the categories the user has enabled (Manage categories; hidden categories
are not loaded since change F). The analysis therefore separates four populations:

| # | Population | Measured value | Source |
|---|---|---|---|
| 1 | All channels in the IPTV playlist | **21,991** in 375 categories (370 with channels) | TV log `live view made {"of":21991}`, manager log `categories:370` |
| 2 | Enabled categories | **8** (362 of 370 hidden) | TV log `live view made {"hidden":362}` |
| 3 | Enabled channels in those categories | **582** (2.6 % of the playlist) | TV log `live view made {"channels":582}` |
| 4 | Channels retrieved and displayed by EliteStream | **582** (all enabled channels are loaded and listed; hidden ones are not loaded at all) | TV log `live tv ready {"channels":582}` |

Coverage that matters for the user is measured on population 3/4. Today: **151 of 582 (26 %)**
have a guide. Population 1 matters only for a general-purpose service.

**A TV fetches guides only for population 3** (enabled channels). Nothing about populations 1–2
needs to leave the TV.

**The selection is dynamic.** 582 is the current, initial selection, not a limit: the user can
enable more categories at any time, up to all 21,991 channels. Therefore:
- the **central** directory and guides are built for every channel the sources cover, aiming at
  population 1 (all 21,991), independent of any one user's selection;
- coverage is reported for both: population 1 (what the service can offer) and population 3
  (what this user sees now). Both figures change when the selection changes;
- the census (section 5) records counts for all categories, so coverage for any future selection
  can be estimated without asking the user again.

## 0b. Census results (Phase 1b, measured 2026-11-28) — supersedes the estimates in section 4

Full report: [EPG-CHANNEL-CENSUS.md](EPG-CHANNEL-CENSUS.md); data: `docs/evidence/channel-census.json`
(names, categories, counts; no addresses, credentials or stream ids; adult names omitted).

| Measure | Value |
|---|---|
| Channels / categories | 21,991 / 370 |
| Enabled categories / channels / displayed | 8 / 582 / 582 |
| With tvg-id | 5,479 (24.9 %) |
| With provider catch-up | 389 (1.8 %) |
| Countries / region tags identified | 109 (some tags are regions, e.g. "AF" = Africa, "AS" = Asia, "EU", "NA"; the language column is only indicative) |
| Category separators | 494 (2.2 %) |
| Names with quality marks (SD/HD/FHD/UHD…) | 9,109 (41.4 %) |
| Likely event / PPV slots | 1,514 (6.9 %) |
| Likely provider 24/7 / VOD | 444 (2.0 %) |
| Time-shifted copies | 149 (0.7 %) |
| Unique channels (tags and quality marks removed, per country) | 18,391 (duplicate rows 12.5 %) |

Matching against 15 public guide files (epgshare01 NL1, BE2, FR1, DE1, UK1, US2, ES1, IT1, PL1,
PT1, TR1, AE1, SA2, BEIN1 and xmltvfr.fr TNT), deterministic name matching only:

| | Value |
|---|---|
| tvg-id found exactly in these guides | 467 channels |
| Unique channels matched by name (app's normalisation today) | 2,326 of 18,391 (12.6 %) |
| … with the proposed extra tag cleanup ("USA - ", 3–5 letter tags, trailing call signs) | 2,835 of 18,268 (15.5 %) |
| Per country (name match, cleanup) | PT 74 %, BE 49 %, PL 43 %, NL 33 %, TR 30 %, FR 27 %, MA 27 %, IT 24 %, DE 22 %, ES 20 %, CA 13 %, UK 12 %, AR 7 %, US 4.5 % |

Findings:
- **"USA - " names are not cleaned today** (the app strips only 2-letter " - " tags): 1,742 channels.
  Fix candidate for Phase 3/6 (production code, not changed in Phase 1).
- US is low because most US channels are local affiliates (call signs), which are in
  epgshare01 US_LOCALS1 (57 MB, not compared) and not in US2.
- Name-only matching is a lower bound: the provider's per-channel guide (103 of 582 enabled
  channels today), reviewed aliases, regional naming ("France 3 Alpes") and fuzzy suggestions add to it.

**Updated coverage estimate (replaces section 4):**
- All 21,991 channels: **about 20–35 %** achievable with free guides + provider guide + reviewed
  aliases (measured lower bound 15.5 % by name alone; earlier 35–50 % estimate was too optimistic).
- Enabled selection today (582): 26 % measured; realistic target 35–45 % (many enabled FR channels
  are 24/7, Netflix/Pluto and event channels without any schedule).
- Real broadcast channels of NL/BE/FR/DE/ES/UK: name-only 12–49 % per country today; with provider
  guide, aliases and regional mapping an estimated 50–75 % (to be measured in Phase 3).

## 1. What could and could not be analysed

| Item | Status |
|---|---|
| Total Live TV channels | **Measured: 21,991** (Live TV ready log) — the brief says about 21,986 |
| Live categories | **Measured: 375** |
| Channels with a tvg-id | **Measured: 5,479** (self-test `withEpgKey=5479`) |
| Channel names / categories of all 21,991 | **Not available on the PC.** The list exists only on the TV (decoded from the provider, stored in the TV's app storage). The PC has no copy, and getting one from the provider needs the playlist address, which contains the password and must not be requested. |
| Countries of all channels | Only partly: the app's country detection logged the countries that pass its threshold (see 2). |

**Consequence:** a per-channel analysis of all 21,991 channels is **not** possible in Phase 1
without either (a) a dev-only, anonymised export from the TV (names, tvg-ids, category names; no
URLs, no credentials) through the existing dev log sink, which is a TV app change needing approval,
or (b) a local analysis script the user runs themselves with `! node …` so the playlist address
never leaves their terminal and only names/categories are written. Both are proposed as Phase 1b.

## 2. Measured coverage runs (Samsung TV, same playlist)

| Run | Channels considered | Guides used | Channels with a guide |
|---|---|---|---|
| Before hiding, provider export first | 21,991 | provider xmltv.php (failed for memory) + US,UK,FR,DE,ES,IT | 673 |
| Best full-list run (EPG-2) | 21,991 | US,UK,FR,DE,ES,IT free guides | **2,499 (11.4 %)** |
| Full list, low memory | 21,991 | same | 0–1,073 (downloads stopped below the memory floor) |
| 116 visible (NL 46, MA 66, AR 4) | 116 | provider per-channel + NL, FR, AE | 35 (30 %) |
| 582 visible (FR 463, MA 66, NL 46, AR 4, EU 3) | 582 | provider per-channel + official MA + NL, FR, AE | **151 (26 %)** |

Provider (Xtream panel) per-channel guide: **103 of 582** channels had programme data
(measured: `epg per-channel withData=103`). The panel's full XMLTV export cannot be processed on
the TV at all (measured: free memory fell from 242 MB to 96 MB after 3 MB of it).

Country detection over all 21,991 channels (measured, top countries above the 2 % threshold):
US, UK, FR, DE, ES, IT. NL (46+ channels) is below that threshold.

## 3. Why channels have no guide (measured on the 582-channel subset)

From the TV's "epg no guide" log (first 150 of 431 names):

| Group | Examples | Can any guide cover it? |
|---|---|---|
| Provider-made 24/7 or VOD channels | Netflix Action/Comedy…, "PLAY AKTIE/DRAMA/HORROR…", series loops (The Witcher, Lupin) | **No** — no broadcaster schedule exists |
| Event / pay-per-view slots | "LIGUE1+ (Samedi Match 1)", "Canal Multiplex" | Only as event placeholders, not reliably |
| Time-shifted copies | "+1", "+6H", "-4" | Possible by shifting the base schedule (not done today, deliberately) |
| Quality duplicates | FHD / UHD / SD / "LOW QUALITY" variants of the same channel | Yes, same schedule as the main channel |
| Real channels missing from the free guides used | NRJ 12, Chérie 25, BET (FR); MBC 5; M24 | Partly: xmltvfr.fr likely has the French ones; MBC 5 / M24: no free source found |
| Category separators | "##### MA - MOROCCO #####" | Not channels |
| Closed channels | C8 (FR, closed 2025), HBO NL | No |

## 4. Coverage estimate for the whole playlist (ESTIMATE)

Assumptions (not measured, to be replaced by Phase 1b data):
- Large IPTV lists typically contain 25–40 % quality duplicates (same channel in SD/HD/FHD/UHD),
  10–25 % provider-made 24/7/VOD channels, 5–15 % event slots and time-shifted copies, and
  separators.
- epgshare01 + xmltvfr.fr + official MA sources cover the broadcast channels of the priority
  countries well (inventory: 159–792 channels per country file).

| Scenario | Estimated coverage of 21,991 |
|---|---|
| Today's TV-side approach, all categories visible | 11–15 % (measured 11.4 %) |
| Central service: free XMLTV + official MA, exact/alias matching, duplicates mapped to their main channel | 30–45 % |
| + time-shift derivation (+1, +2, +6H from the base schedule) | 35–50 % |
| + reviewed fuzzy/AI-assisted matching | 40–55 % |
| Upper bound (all real broadcast channels in the priority countries) | unknown until Phase 1b; channels without any broadcaster schedule can never be covered |

**Estimated achievable coverage of real broadcast channels in the priority countries: 80–90 %.**
**Estimated achievable coverage of all 21,991 channels: about 35–50 %.** Both are estimates.

## 5. Phase 1b proposal (needs approval)

**Investigated first (read-only, 2026-11-28):**
- TV logs: give populations 1–4 as counts (section 0), guide coverage per run, and the names of
  enabled channels without a guide (first 150). They do **not** contain category names or the
  names of hidden channels.
- TV application storage: the full channel list ('live'), the enabled-channel file ('livev'), the
  category preferences and the stored guide exist on the TV. **They cannot be read from the PC:**
  the TV's sdb reports `filesync_support:push` (files can be pushed, not pulled) and
  `intershell_support:disabled` (verified with `sdb capability`).
- The playlist address and credentials are in the TV's secure key store; they are not needed for
  a census and must not be read.

**Proposed local-only method (no playlist address, no password, nothing to the internet):**
a **dev-build-only "channel census"** that runs on the TV, reads the data the app already has
(full list, enabled categories, enabled channels, stored guide), computes the census and sends it
only to the existing dev log sink on the user's own PC on the home network (192.168.1.180:8097,
already used for every test). The PC saves it as `docs/evidence/channel-census.json`.

Census content (no stream addresses, no server, no user name, no password, no stream ids):
- per category: name, enabled yes/no, channel count, channels with tvg-id, detected country;
- totals for populations 1–4;
- per enabled channel: name, tvg-id, category, country, quality mark (SD/HD/FHD/UHD),
  time-shift mark (+1, +6H…), has a guide now (and from which source), catch-up yes/no;
- for hidden categories only counts (and channel names only if the user wants that too).

Safety: dev build only (the release check already strips dev-only code and the sink address);
started by hand from Diagnostics; one run; read-only on the TV. It needs one "install dev" and
then a reinstall of the normal build. Code change is limited to `src/dev/` (not production code).

With that data the per-country counts, duplicate rate and a real coverage figure per source can
be measured for the enabled channels (and, as counts, for the whole playlist).
