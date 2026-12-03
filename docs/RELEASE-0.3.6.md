# Release 0.3.6 — recording, splash film, ratings and steadier playback

Date: 2026-12-03. Previous release: `RELEASE-0.3.5.md`.
Based on `main` `5b63400` (PRs #7–#10 since `v0.3.5`) plus the version change.

## 1. Contents

**Recording (Samsung, USB drive):**
- The red key records the live channel; Settings has a recordings list with playback and delete. One recording at a time.
- On a one-connection account the watched channel follows the recording's stream. Another channel, a film or catch-up asks first.

**Live TV and guide:**
- The preview opens sooner after a single move; scrolling waits 350 ms.
- A bell on programmes with a reminder; TV guide time correction per playlist.
- Stuck buffering and frozen pictures reconnect; a channel that keeps rebuffering reopens once with a larger buffer.
- Opens on the last group and channel.
- The picture is visible when watching from the TV guide.

**Films and series:**
- Age ratings and genre icons.
- A dropped connection, a stall or an early end reopens at the position with the same tracks.
- A film covered by another screen resumes at its position.

**Other:**
- Splash film at start, with a fade to the app; any key skips it. The owner states that its music may be used commercially.
- Speed test on the diagnostics screen; subtitle improvements.
- Android: decoder fallback, radio channels start, falling behind the live window reconnects.

**Version:** app **0.3.6**; Android **0.3.6-beta.1**, versionCode **306**.

## 2. Checks before installation

- 800/800 unit tests (file timeout 120 s; the default is 20 s), 7/7 build tests, typecheck, compatibility check (217 files, no findings), release check, Samsung and Android builds.
- `config.xml` version 0.3.6; privileges and CSP unchanged since 0.3.5.
- `app.js` 1,009,570 bytes, SHA-256 `eed395d34ce9dfea…`; no development self-test code in the bundle.

**Rollback copy:** `screenshelf-backups/production-0.3.5-a594cd9`, rebuilt from tag `v0.3.5`; its `app.js` hash equals the one in `RELEASE-0.3.5.md`. Restore: copy `release/` to `dist/release`, then `npm run tv:install -- release` (an upgrade; never uninstall, never clear data).

## 3. Confirmed by the owner (2026-12-03, builds before the version change)

- 30 minutes of recording while watching, both answers to the recording question, ten previews in a row.
- The splash film on Android.

## 4. Installation

- `npm run tv:install -- release`: an upgrade, "Tizen application is successfully installed"; no uninstall and no data clearing.
- The TV reports app_title EliteStream, app_version 0.3.6, installed 2026-12-03 15:34:04 (`vd_applist`); the app was launched.

Checks of this installation by the owner:

| # | Check | Result |
|---|---|---|
| P1 | The playlist is still present; live TV plays; About shows 0.3.6 | open |
| P2 | The splash film plays and fades to Home; a channel opens right after it | open |
| P3 | A short recording starts, stops and plays back | open |

## 5. Known limits

- In standby the TV freezes the app and the recording ends; the file is kept.
- Reminders appear only while the app is open.
