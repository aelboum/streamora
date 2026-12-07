# Release 0.3.13: M3U links from providers without an Xtream login

Date: 2026-12-07. Previous release: `RELEASE-0.3.12.md`.
Based on `main` `b379f58` plus the fix (`logs/commit-xtream-link-fallback.txt`) and the version change, on branch `release/0.3.13`. Ships for Samsung and Android together.

## 1. Contents

- **M3U link with a login, "Add as Xtream account"** (owner's report 2026-12-07: Strong 8K on an Android projector could not be added):
  - the app now tries the Xtream login first (`PlaylistService.checkXtream`, the same `authenticate` call an Xtream import starts with);
  - accepted (Dino and other Xtream panels): added as Xtream, as before;
  - answered but not as Xtream (login refused, HTTP error, not an Xtream response; Strong 8K): the link is added as M3U, exactly as typed;
  - no answer (offline, time-out): added as Xtream, as chosen.
  - Applies to the playlist form (TV and phone) and to playlists sent from the phone.
- An account already added as Xtream that does not load is not changed: remove it and add the link again.

**Version:** app **0.3.13**; Android **0.3.13-beta.1**, versionCode **313**.

## 2. Checks before installation

- **Tests:** 943/943 unit tests, 7/7 build tests, typecheck, compatibility check (267 files, no findings).
- **Builds:** release check passes; Samsung release and Android (debug) builds complete: `dist/android/EliteStream-0.3.13-beta.1-debug.apk`.
- **Version fields:** `config.xml` version is 0.3.13; `relay/src/release.js` lists samsung and android 0.3.13 with the same notes and `direct: true`.
- **Bundle:**
  - Samsung `app.js` 1,241,296 bytes, SHA-256 `40beb869f0a46551…`; `app.css` 185,570 bytes (unchanged);
  - Android `app.js` 1,289,776 bytes, SHA-256 `35ae162ae4605001…`; `app.css` 275,614 bytes (unchanged);
  - films unchanged since 0.3.11.

  The packages the owner signs must be built from this tree.
- **Not verified with a real account:** Strong 8K (M3U) and Dino (Xtream) after the change.

## 3. Owner test after deploying

1. On the projector: "Update now" to 0.3.13.
2. Remove the Strong account that does not load (Settings → Accounts & playlists).
3. Add the Strong M3U link again and choose "Add as Xtream account": it should be added as M3U and load.
4. Add or keep a Dino account: it should still be an Xtream account with Movies and Series.

## 4. Before publishing (not done)

1. The owner commits the fix and the release on `release/0.3.13`.
2. Push, pull request to `main`, merge; tag `v0.3.13` on the merge commit (`logs/tag-0.3.13.txt`).
3. From `main`: `npm run build:all`, then `node scripts/update.mjs sign samsung android`.
4. Deploy the relay.
5. GitHub release with `EliteStream-0.3.13.wgt`.

**Rollback:** tag `v0.3.12`. On Samsung rebuild from it and run `npm run tv:install -- release` (an upgrade: never uninstall, never clear data). On Android a rollback is a new release (0.3.14) built from `v0.3.12`.

## 5. Known limits

- The Android APK is debug-signed: no Android release key exists yet.
- Otherwise as in `RELEASE-0.3.12.md`.
