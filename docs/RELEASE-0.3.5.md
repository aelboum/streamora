# Release 0.3.5 — AI, search, TV guide, subtitles and AI translation

Date: 2026-12-01. Previous release: `RELEASE-0.3.4.md`.
`main` at `a594cd9`: 22 commits since `v0.3.4`, merged through PRs #3–#6.

## 1. Contents

**AI (your own key, nothing paid):**
- Several AI providers.
- An AI key or an Xtream login can be entered with the phone, via a QR code and the Cloudflare relay (`pair.elitestreamplayer.com`).
- Natural-language search: local first, "Ask AI" with cast checks, and actor search without AI.

**Search:**
- Live results as you type, with a docked keyboard.
- Accent-insensitive everywhere ("amelie" finds "Amélie").
- Request-aware search.

**TV guide:**
- Guide activation, caching and channel matching.
- A live TV guide grid.

**Subtitles (OpenSubtitles through the relay; the key stays on the server):**
- Online search in the saved language plus English, with exact matches by file fingerprint, right-film checks and one best result.
- The chosen subtitle is remembered per title ("Last chosen").
- A downloaded subtitle is kept on the USB stick (`EliteStream/Subtitles/o-*.json`) and loaded from there next time, with no download and no quota (owner decision 2026-12-01).
- An episode resumed from Continue watching gets its series: online search works and the next episode is offered.

**AI translation of a whole subtitle (AI-05):**
- The viewer starts it from the subtitle menu, using their own Gemini key: 3.5 Flash-Lite, with 3.1 Flash-Lite only for a batch that got a 503.
- It works on online subtitles and on text subtitles embedded in MKV/MP4. Embedded subtitles are translated while they are still being read.
- Every answer is checked; bad lines are never accepted.
- The translation is kept on the USB stick and reused on a second viewing. The `.srt` carries the film title, and without a stick the app asks first.

**Player:**
- An Episodes button for series.
- Subtitle look (size, colour, background, position) in the Audio & subtitles panel, shown live.
- Accented track names show correctly.
- Files without a seek index are recognised at once.

**Other:**
- Playlists via phone QR, an account page in Settings, and the interface in FR/ES/DE.
- Android touch fixes.
- The EliteStream website and the phone pairing page.

**Version:**
- app **0.3.5**;
- Android **0.3.5-beta.1**, versionCode **305**.

## 2. Pre-install

**Checks:** 732/732 unit tests, 7/7 build tests, typecheck, compatibility check (197 files, no findings), release check and `npm run build:all` (Samsung and Android) all OK.

**Build:**
- built from `main` `a594cd9`; `config.xml` version 0.3.5;
- `app.js` SHA-256 `993b7f77e8fd7b4c…`;
- no development self-test code in the bundle.

**Rollback copy:** `screenshelf-backups/production-0.3.4-6f0decc`.
- The 0.3.4 build from tag `v0.3.4`.
- Checksums verified again on 2026-12-01: 5/5 files, 17/17 fonts.
- **Restore:** copy `release/` to `dist/release`, then run `npm run tv:install -- release` (an upgrade; never uninstall, never clear data).

## 3. Installation

- `npm run tv:install -- release`: an upgrade, "Tizen application is successfully installed"; **no uninstall and no data clearing**.
- The TV reports **app_title EliteStream, app_version 0.3.5, installed 2026-12-01 22:52:20** (`vd_applist`).

## 4. Physical checks (by the user on the TV)

The 0.3.5 features were tried during development on this TV. These checks are still to be reported for this installation:

| # | Check | Result |
|---|---|---|
| P1 | The playlist is still present; live TV plays; About shows 0.3.5 | open |
| P2 | An episode from Continue watching: the online subtitle part and "Last chosen" are there | open |
| P3 | "Last chosen" loads from the USB stick without a download | open |
| P4 | Translating an embedded subtitle starts while the track is still being read | open |

**Android:** the 0.3.5-beta.1 debug APK builds. It has not been installed on the Philips (Android testing is deferred).
