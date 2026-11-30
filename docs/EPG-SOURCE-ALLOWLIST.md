# EPG Source Allowlist and Permission Status (private EPG Cloud)

Date: 2026-11-28. Pages fetched today; quotes are verbatim from the URL given. [inf] = inference.
Supersedes section 4 of EPG-SOURCE-INVENTORY.md. Linked from EPG-CLOUD-TECHNICAL-SPEC.md and
EPG-IMPLEMENTATION-ROADMAP.md.

Intended use: a **private** service that (1) fetches schedules automatically once a day,
(2) stores them, (3) serves them only to the owner's own EliteStream devices.
Rule applied: a source enters the allowlist only if its terms permit all three uses.
**Private access does not create permission where terms prohibit or are silent.**

## 1. Allowlist — cleared now

| Source | Use | Evidence |
|---|---|---|
| iptv-org/database, iptv-org.github.io/api (channels.json, guides.json) | **channel directory only** (names, ids, countries, logos, site mappings) — no schedules | GitHub licence "Unlicense"; database README CC0 badge (github.com/iptv-org/database, github.com/iptv-org/api) |
| EiTB open data (Basque public broadcaster) | schedules for ETB1, ETB2 (+ "on" variants) | datasets listed with licence "Public Domain" (opendata.eitbtaldea.eus catalog API); updated 2026-11-27/28 |
| iptv-org/epg (code) | tool code may be reused | Unlicense — but the **data** it fetches is governed by each upstream site |

That is all. **No cleared source provides schedules for the user's main countries (FR, MA, NL).**

## 2. Requires written permission (terms silent)

| Source | What it would provide | Terms status | Contact channel shown |
|---|---|---|---|
| epgshare01 | NL, BE, FR, DE, UK, US, AE … XMLTV (best general source) | FAQ: "I provide free EPG for LEGAL use only!"; nothing on storage/serving | support.epgshare01.online, Ko-fi ko-fi.com/W7W0YGC4T |
| xmltvfr.fr | French channels, 10 days, rich | robots `Allow: /`, content-signal `use=reference`; code licence only (Apache/MIT unclear), nothing on data | GitHub issues racacax/XML-TV-Fr, Ko-fi |
| i.mjh.nz | Pluto/Samsung TV Plus/Plex FAST channels | no licence (default copyright) | GitHub issues matthuisman/i.mjh.nz |
| open-epg.com | many countries | robots `Disallow: /files/*`; FAQ tolerates one fetch a day; family sharing tolerated for personal account files | Telegram t.me/openepgsupport |
| SNRT (Al Aoula, Arryadia, …) | official Moroccan schedules | mentions légales: privacy + "© SNRT · Tous Droits Résérvés"; robots allows | contact@snrt.ma |
| Medi 1 TV | official schedules (3 feeds) | mentions légales: address + "Copyright Medi1TV ©" | medi1tv.com/fr/contact |
| El País TV grid | Spanish channels | aviso legal unreadable (403) | footer "Contacto" |

[inf] Aggregators (epgshare01, xmltvfr, open-epg) repackage listings from other sites; their consent
may not cover the original broadcasters' rights. Ask them what they can grant.

## 3. Prohibited — not to be used centrally

| Source | Prohibition (verbatim) | URL |
|---|---|---|
| epg.pw | "solely for their own personal use … not to … retransmit the Site, the Service or any portion thereof" | epg.pw/terms.html |
| NPO (NL) | "Het is niet toegestaan de Content op geautomatiseerde wijze te (laten) raadplegen … via scripts, spiders en of bots" (Content includes "programmagegevens") | npo.nl/overnpo/algemene-voorwaarden/algemene-voorwaarden-online |
| BBC | "No scraping, crawling, or systematic extraction of content … No creating datasets from BBC content" | bbc.co.uk/robots.txt; terms §8/§15 |
| VRT (BE) | "niet toegestaan om … VRT-content op geautomatiseerde wijze te … downloaden, verzamelen, reproduceren … tenzij met … schriftelijke toestemming" | vrt.be/nl/info/gebruiksvoorwaarden |
| Chada TV | prohibits "reproduction, rebroadcast, distribution, compilation or exploitation … for commercial or non-personal purposes without prior express written licence" | chada.ma/terms-of-use/ |
| ARD, france.tv | robots `Disallow: /` / `Disallow: */api/*` | — |
| ZDF, RTBF, 2M, M24 | access-controlled / anti-bot | — (never bypass) |

## 4. Consequence for the existing TV app (important, not changed)

The uncommitted TV build reads some of these sources **on the TV itself, for its owner**:
epgshare01 country files, the provider's guide, Medi 1 TV, SNRT and **Chada**. That is personal
use by the device owner, a different situation from a central service — but Chada's terms forbid
"compilation" for non-personal purposes and are ambiguous for strictly personal use [inf].
**Decision needed (D6):** keep or remove Chada from the TV app before it is committed.

## 5. Permission request (draft, to be sent by the owner — not sent)

> Subject: Permission to use your EPG files in a private, non-commercial cache
>
> Hello, I use your EPG files with my own IPTV player on my own TVs. I would like to fetch your
> files once a day with a small script, keep a copy, and serve that copy only to my own devices
> (no public access, no sharing, no commercial use, your source credited). Is that acceptable to
> you? If you prefer a different schedule or conditions, please tell me.

Track answers in this file (date, source, answer, conditions). Only a positive answer moves a
source into section 1.
