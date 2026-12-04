# Release 0.3.7: update from the TV, SubDL subtitles, own Dutch subtitle translation, scheduled recordings

Date: 2026-12-04. Previous release: `RELEASE-0.3.6.md`.
Based on `main` `7afc702` (PRs #12–#16 since `v0.3.6`) plus the version change and the release information.
The first release that 0.3.6 TVs can install themselves (update B), and the first real test of it.

## 1. Contents

**Subtitles:**
- Films and series: an extra row "Translate the full subtitle into Dutch with EliteStream (beta)" for English subtitles. The lines go through the relay to EliteStream's own translation model (English to Dutch only); only when the viewer picks the row. The finished translation is kept on the USB drive and loaded from there next time.

- A second online subtitle source, SubDL, next to OpenSubtitles: the relay searches; the TV downloads the file itself from dl.subdl.com. Strict film check by TMDB id or title and year.
- AUTO SYNC: correct the timing of an online subtitle by picking the line being spoken; ◀ ▶ steps and a reset.
- Shorter subtitle menu: results read "NL-Title (year) · SubDL", with the release name under the focused row only; the results, Sync and Subtitle look parts are closed by default and open with OK.

**Updates:**
- "Update now" (update B): the app downloads the signed package of the new version (Ed25519, public key in `src/app/update-key.ts`), checks it and starts it; on any failure the installed app starts as before.

**Recording:**
- Scheduled recordings from the TV guide, with a warning shortly before; recorded programmes are marked in the guide. The app has to be open and the TV on.
- A recording that ends early keeps the reason it is partial.

**Playlists:**
- Add a playlist by the TV's MAC address and device key on elitestreamplayer.com/add/; the playlist is sealed to the TV. Playlists not taken within 7 days are deleted on time.
- HTTP 884 fix.

**Other:**
- Update check (Settings), against the relay's release information.
- Android: no play sign over the splash film.

**Version:** app **0.3.7**; Android **0.3.7-beta.1**, versionCode **307**.

## 2. Checks before installation

- 873/873 unit tests, 7/7 build tests, typecheck, compatibility check (233 files, no findings), release check, Samsung release and Android (debug) builds.
- `config.xml` version 0.3.7; `relay/src/release.js` samsung 0.3.7, `direct: true`.
- `app.js` 1,066,619 bytes, SHA-256 `7f27655a67f8c326…` (the package the owner signs must be built from this tree).

**Rollback copy:** `screenshelf-backups/production-0.3.6-6bfeb8d`, rebuilt from tag `v0.3.6`; its `app.js` hash (`eed395d34ce9dfea…`) equals the one in `RELEASE-0.3.6.md`. Restore: copy `release/` to `dist/release`, then `npm run tv:install -- release` (an upgrade; never uninstall, never clear data).

## 3. Confirmed by the owner (2026-12-04, builds before the version change)

- The own translator on the Samsung TV, and reuse of the translation from the USB drive.
- SubDL results and downloads, names without "????", the new short names and the closed menu parts.

## 4. Before publishing (not done)

`relay/src/release.js` already says samsung 0.3.7 with `direct: true` (this branch). In order:
1. The owner signs the package in a terminal of their own: `node scripts/update.mjs sign samsung` (writes `relay/public/updates/samsung.json`; not in git).
2. The owner commits the release and tags `v0.3.7` on the merge commit.
3. Push, pull request, merge; deploy the relay (with the signed package) and the website.
4. Update test: the TV keeps 0.3.6 (the build of `main` installed there now reports 0.3.6), Settings, "Update now"; About must show 0.3.7 after the restart. Then check: playlist present, live TV plays, own translation and SubDL work.
5. GitHub release with `EliteStream-0.3.7.wgt`.
Until step 3 the update check keeps reporting 0.3.6 as the newest version.
- Android release build (signed with the production key) only when asked.

## 5. Known limits

- Own translation: English to Dutch only; at most 10,000 lines per device per day; needs the relay and the model server.
- Scheduled recordings need the app open; in standby the TV freezes the app.
