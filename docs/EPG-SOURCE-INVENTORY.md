# EPG Source Inventory (EliteStream EPG Cloud, Phase 1)

Checked 2026-11-28. VERIFIED = a live HTTP response was obtained this session (file sizes and
channel counts come from the real files, streamed through gunzip). UNVERIFIED = not confirmed.
No accounts were used, no protection was bypassed. Linked from EPG-CLOUD-FEASIBILITY-REPORT.md.

## 1. General sources

| Source | URL pattern | Status | Format / freshness | Coverage | Quality | Terms / robots | Stability |
|---|---|---|---|---|---|---|---|
| epgshare01 | `https://epgshare01.online/epgshare01/epg_ripper_<CODE>.xml.gz` (about 100 files) | VERIFIED | XMLTV gz, rebuilt daily (all files Last-Modified 28 Nov 17:38 GMT), about 4–5 days ahead | per country + `ALL_SOURCES1` (206 MB gz) | mostly good descriptions and categories | FAQ: "free EPG for LEGAL use only"; no formal ToS; robots.txt has no Disallow; built with WebGrab+Plus; donations | good (one-person project) |
| open-epg.com | `https://www.open-epg.com/files/<country>.xml(.gz)` → `/app/download.php` | VERIFIED | XMLTV, "2 days", "update once a day around 20:00 CET" | 119 country files | descriptions yes, no categories | **20 downloads per file per day**; robots.txt `Disallow: /files/*` | medium |
| epg.pw | `https://epg.pw/xmltv/epg_<CC>.xml(.gz)` | VERIFIED | XMLTV, daily | no NL, BE, ES, MA files | descriptions, no categories | **ToS: personal, non-commercial use only; no retransmission** | medium |
| xmltvfr.fr | `https://xmltvfr.fr/xmltv/xmltv{,_fr,_tnt}.xml.gz` | VERIFIED | XMLTV, daily, about 10 days ahead | 401 French-language channels | very rich (descriptions, categories) | open-source generator (racacax/XML-TV-Fr); robots content-signals only | good |
| i.mjh.nz | `https://i.mjh.nz/{PlutoTV,SamsungTVPlus,Plex,Roku,PBS}/<cc>.xml.gz` | VERIFIED | XMLTV from FAST platforms | Pluto/Samsung TV Plus us/gb/de/fr/es, Plex, Roku, PBS | FAST channels only | GitHub-hosted, donations | good |
| iptv-org/epg | github.com/iptv-org/epg | VERIFIED | **grabber tool, no hosted guides** (`iptv-org.github.io/epg/` 404) | 254 site grabbers | per site | each site's own ToS; Unlicense code | active |
| Dead hosts | xmltv.se (spam), xmltv.ch (503), Rytec dyndns (offline), xmltv.co.uk (520) | VERIFIED dead | — | — | — | — | — |
| Schedules Direct | — | not checked | — | — | — | paid | not free |

## 2. Per country

### Morocco (MA)
| Source | Status | Detail |
|---|---|---|
| Official: Medi 1 TV | VERIFIED (JSON behind the site) | `idara.medi1tv.ma/rss/medi1tv/detail-grille2.aspx?lg=ar&type={arabic,maghreb,afrique}&date=DD/MM/YYYY`; current week only; start times only. **Already read by the EliteStream TV app (O-app, uncommitted).** On the TV: 28 / 9 / 17 programmes. |
| Official: SNRT | VERIFIED (HTML) | `www.snrt.ma/fr/node/{1208,4069,4070,4071,4072,4073,4075}`: Al Aoula, Laayoune, Arryadia, Arrabiaa, Al Maghribia, Assadissa, Tamazight; about 9 days; start times only. Arryadia stale since September 2026; Tamazight starts 30 Nov. robots allows these pages. Already read by the TV app. |
| Official: Chada TV | VERIFIED (HTML weekly template) | `chada.ma/tv/grille/`; no dates; `Crawl-delay: 10`. |
| Official: 2M, M24 | blocked | Cloudflare / WAF challenge: **not readable, not to be bypassed**. |
| epgshare01 (FR1, AE1, BE2, NL1) | VERIFIED | 2M.Maroc.fr (157 programmes), 2M.Monde.ae (142), 2M.nl (152), Al.Aoula.International.be (132); Al.Aoula.fr, Arryadia.fr, Medi1TV.fr (28 each). |
| open-epg morocco | VERIFIED | 10 entries = 5 SNRT channels twice; weak. |
| epg.pw FR, xmltvfr.fr | VERIFIED | include 2M Maroc (epg.pw also Al Aoula, Medi1TV, Télé Maroc). |
| iptv-org grabbers | VERIFIED repo | snrt.ma (11), chada.ma (broken URL), elcinema.com (104, Arabic region). |

### Netherlands (NL)
| Source | Status | Size | Channels | Quality |
|---|---|---|---|---|
| epgshare01 NL1 | VERIFIED | 1.98 MB gz | 159 | 23.4k programmes, 97 % descriptions, categories, **Kijkwijzer ratings (about 4,500)** |
| open-epg netherlands | VERIFIED | 376 KB gz | 292 | 67 % descriptions, no categories |
| NPO (official, undocumented) | VERIFIED | `npo.nl/start/api/domain/guide-channels`, `.../guide-channel?guid=…&date=DD-MM-YYYY` | NPO channels | public, no key, undocumented |
| iptv-org grabbers | VERIFIED | — | ziggogo.tv 160, webtv.delta.nl 247, tvgids.nl 115 | per site ToS |

### Belgium (BE)
| Source | Status | Size | Channels | Quality |
|---|---|---|---|---|
| epgshare01 BE2 | VERIFIED | 7.9 MB gz | 601 | 75.7k programmes, 96 % descriptions, categories |
| open-epg belgium | VERIFIED | 1.65 MB gz | 280 | 99 % descriptions |
| VRT GraphQL | partial | `vrt.be/vrtnu-api/graphql/public/v1` | — | not documented as an EPG API |
| RTBF | not usable | 403 | — | — |

### France (FR)
| Source | Status | Size | Channels | Quality |
|---|---|---|---|---|
| epgshare01 FR1 | VERIFIED | 3.4 MB gz | 574 | 49k programmes, 54 % descriptions, categories |
| xmltvfr.fr `_fr` | VERIFIED | 9.5 MB gz | 401 | best depth (about 10 days), rich |
| open-epg france | VERIFIED | 1.93 MB gz | 591 | 72 % descriptions |
| France Télévisions | VERIFIED but robots `Disallow: */api/*` | — | — | **excluded** |

Observation from the TV logs: NRJ 12, Chérie 25 and BET are **not** in epgshare01 FR1; xmltvfr.fr
(TNT file) is the likely source for them (to be confirmed in Phase 3).

### Spain (ES)
| Source | Status | Size | Channels | Quality |
|---|---|---|---|---|
| epgshare01 ES1 | VERIFIED, **stale** (data ends today) | 2.6 MB gz | 256 | no categories |
| open-epg spain | VERIFIED | 1.36 MB gz | 594 | 100 % descriptions |
| El País grid (JSON, undocumented) | VERIFIED | `programacion-tv.elpais.com/data/canales.json` + daily files | 195 | static JSON |
| RTVE | no linear EPG API found | — | — | — |

### Germany (DE)
| Source | Status | Size | Channels | Quality |
|---|---|---|---|---|
| epgshare01 DE1 | VERIFIED | 4.2 MB gz | 266 | 80 % descriptions, categories |
| open-epg germany | VERIFIED | 2.67 MB gz | 659 | 53 % descriptions |
| epg.pw DE | VERIFIED | 1.74 MB gz | 250 | personal-use ToS: excluded centrally |
| ARD | VERIFIED but robots `Disallow: /` | — | — | **excluded** |
| ZDF | 403 (token) | — | — | **excluded** |

### United Kingdom (UK)
| Source | Status | Size | Channels | Quality |
|---|---|---|---|---|
| epgshare01 UK1 | VERIFIED | 2.98 MB gz | 487 | 98 % descriptions, categories |
| open-epg unitedkingdom | VERIFIED | 1.26 MB gz | 566 | 99 % descriptions |
| BBC | old schedules JSON 404; iBL JSON responds (undocumented) | — | — | unofficial |

### United States (US)
| Source | Status | Size | Channels | Quality |
|---|---|---|---|---|
| epgshare01 US2 | VERIFIED | 6.8 MB gz | 792 | 92 % descriptions, categories |
| epgshare01 US_SPORTS1 / US_LOCALS1 | VERIFIED | 0.9 MB / 56.9 MB gz | 297 / not counted | locals file very large |
| open-epg unitedstates1–11 | VERIFIED | e.g. US1 448 KB | 153–2,178 per file | descriptions, no categories |
| i.mjh.nz Pluto/Samsung/Plex/Roku/PBS | VERIFIED | — | e.g. Pluto US 459 | FAST channels |

## 3. Arabic region (relevant to the user's MA/AR channels)
epgshare01 AE1 (912 channels, 2.6 MB gz), SA2 (31), BEIN1 (80, no descriptions), ALJAZEERA1.
MBC 5 is in no free guide found.

## 4. Usability for a central (redistributing) service

| Source | Fetch centrally? | Redistribute to all installs? |
|---|---|---|
| epgshare01 | yes (once a day per file) | **no explicit licence**; "legal use" only — legal review needed |
| xmltvfr.fr | yes | open-source generator; data still belongs to broadcasters — review |
| open-epg.com | **no** (robots `Disallow: /files/*`, 20/day) | no |
| epg.pw | no | **no (ToS forbids)** |
| i.mjh.nz | yes | review |
| Official MA sites (Medi 1, SNRT) | yes, politely, once a day | public schedules; no terms found — review |
| ARD, france.tv | **no** (robots) | no |
| NPO, BBC iBL, VRT, El País | undocumented internal endpoints | review; treat as last resort |
| iptv-org grabbers (Ziggo, Telenet, Sky, Orange, …) | each bound by that site's ToS | mostly no |

Conclusion: **no source grants an explicit redistribution licence.** The user's own TV fetching
public files for personal use (today's model) is a different legal position from a central
service republishing them to every installation. See EPG-SECURITY-REVIEW.md (legal section).
