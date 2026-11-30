# EPG Security and Legal Review (EliteStream EPG Cloud, Phase 1)

Date: 2026-11-28. Linked from EPG-CLOUD-FEASIBILITY-REPORT.md.

## 1. Security design

| Requirement | Design |
|---|---|
| HTTPS only | R2 custom domain with Cloudflare Universal SSL; the app accepts only `https://epg.elitestreamplayer.com/v1/…` (strict host policy, as the app's official-site reader already does) |
| No credentials in the TV app | the public guide files need no key; nothing secret ships in the app |
| No user data to the service | the playlist, its address and credentials never leave the TV; matching happens on the device; requests carry no account id |
| No arbitrary URL fetching / SSRF | the collector fetches only an allowlist of source URLs from a reviewed config file in the repo; no endpoint accepts a URL |
| Input validation | parsers cap sizes (bytes, programmes, string lengths), reject malformed times; the app validates every JSON file (shape, limits) before use |
| Admin separate from public | administration = Git repository (pull requests, reviews, Actions secrets); public = read-only static files; optional Worker only serves manifest/health |
| Rate limiting | static files behind the CDN; if a Worker is added, Cloudflare rate-limiting rules on its routes |
| No AI-generated code executed | AI parser proposals are pull requests; tests + human merge required |
| Integrity | manifest lists a hash per file; the app ignores files whose hash does not match the manifest |
| Secrets | only the R2 write token, stored as a GitHub Actions secret, scoped to the one bucket; never logged |

## 2. Legal and terms restrictions (important)

1. **No source found grants an explicit redistribution licence.** Programme schedules belong to the
   broadcasters or their data suppliers. Republishing them from a central service to every
   EliteStream installation is a different legal position from one TV fetching public files for
   its owner's personal use (today's model).
2. **epg.pw**: ToS "solely for own personal use and not for any commercial purpose", no
   retransmission → **excluded** from the central service.
3. **open-epg.com**: robots.txt `Disallow: /files/*`, 20 downloads per file per day → excluded
   from automated central collection.
4. **ARD** (robots `Disallow: /`) and **france.tv** (robots `Disallow: */api/*`) → excluded.
5. **2M, M24**: anti-bot protection → excluded; bypassing protections is not allowed.
6. **epgshare01**: "free EPG for LEGAL use only", no formal ToS; redistribution not addressed.
7. **Official Moroccan sites (Medi 1, SNRT, Chada)**: public schedules, no terms found; collect
   politely (once a day, Chada's 10 s crawl delay).
8. **Undocumented internal APIs** (NPO, BBC iBL, VRT, El País): technically reachable, but not
   offered for reuse; last resort only, after a terms check.
9. **Database rights (EU)**: a compiled schedule database can be protected under the EU Database
   Directive; systematic extraction and redistribution of substantial parts may need permission.
   This needs a legal opinion before a public launch. (General legal knowledge, not legal advice.)

**Recommendation:** before Phase 5 (staging), decide between
(a) a **private service** for the user's own installations only (closest to today's personal use),
or (b) a public service with only sources whose terms clearly allow redistribution (few or none
found), or (c) keeping collection on the device (today's model) and using the cloud only for the
**directory and matching tables** (no schedules), which carry far less legal risk.

## 2b. Private-service option (investigated further, 2026-11-28; nothing implemented or published)

Goal: the central service serves guides **only to the user's own EliteStream installations**,
not to the public. General legal knowledge, not legal advice.

What "private" changes:
- No public offering: files are not world-readable, not indexed, not linked, and are fetched
  only by devices the user registered. That is much closer to the personal-use situation of
  today (each TV fetching public guide files for its owner) than a public EPG service.
- It does not by itself create permission to copy: the sources' terms still apply. A private
  service is acceptable only for sources that (a) allow automated fetching (robots.txt, ToS) and
  (b) do not forbid reuse/retransmission. On today's evidence: epgshare01 and xmltvfr.fr ("legal
  use", no reuse ban found), official Moroccan pages (no terms found) — to be confirmed; epg.pw and
  open-epg are excluded (ToS / robots); ARD and france.tv excluded (robots).
- EU database right: protects against extraction/re-utilisation of substantial parts of a
  database. Private use within one household is the lowest-risk form; it is still re-utilisation
  if shared beyond the household. Keep it to the user's own devices.

Access control without keys in the app (meets "no API keys embedded in the TV application"):
- Files in a **private** R2 bucket (no public access, no custom-domain public bucket).
- A small Worker on `epg.elitestreamplayer.com` checks a **per-device token** and streams the file
  from R2 (an auth check and a pass-through stay well within 10 ms CPU [I]).
- The token is not in the app: it is issued once per device by a pairing step the user starts
  (the app already has a phone-pairing design, AI-02), stored in the TV's secure key store,
  revocable per device. Without a token the Worker answers 404.
- Rate limit per token; no logging of anything but token id, file and status.

Verification gate before any data is published (also for private use):
1. Record for every source: ToS URL/text, robots.txt, explicit statement on reuse (if none,
   ask the maintainer). Proposed: a short e-mail to the epgshare01 and xmltvfr.fr maintainers asking
   whether serving their files to one person's own devices from a private cache is acceptable.
2. Only sources with a positive or non-prohibitive answer enter the collector's allowlist.
3. Until then, nothing is uploaded; the TV keeps fetching public files itself (today's model).

## 3. Privacy (GDPR)
No personal data is needed: no accounts, no device ids, no playlist data. CDN access logs are
Cloudflare's; the service itself stores no request logs.
