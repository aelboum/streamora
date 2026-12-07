# Release 0.3.12: start-up film through "Update now"

Date: 2026-12-07. Previous release: `RELEASE-0.3.11.md`.
Based on `feat/film-update` `175565d` (1 commit after `main` `bec78c5`) plus the version change, on branch `release/0.3.12`. Ships for Samsung and Android together.

## 1. Contents

- **Start-up film through "Update now"** (`175565d`, `src/services/film-update.ts`):
  - the build writes each film's SHA-512 into `app.js`, which is signed with the update;
  - `node scripts/update.mjs sign` also writes the films of the signed builds to `relay/public/films/<id>.json`; the relay serves them at `GET /v1/film/<id>`;
  - an app that runs as a stored update downloads the films it expects one minute after the start (never while recording), checks the hash and keeps them: Samsung as a binary file in `wgt-private`, Android as base64 text in the app files (no new Android code);
  - from the next start the splash plays the stored film; anything missing, wrong or unplayable means the installed film. A stored film that does not play is never tried or downloaded again.
- The signed update package and the loader work as before. `boot.js` grew by 211 bytes (module code reached through `android-platform.ts`); it is only replaced by a full install.

**Version:** app **0.3.12**; Android **0.3.12-beta.1**, versionCode **312**.

**What a device gets from "Update now":**
- **Samsung on 0.3.11 (installed or by button):** the 0.3.12 code. After the first start it downloads `splash.mp4` (992,644 bytes); from the following start the new film plays, also on a TV whose installation still has the old film.
- **Android:** the 0.3.12 code; it downloads `splash.mp4` and `splash-portrait.mp4` (1,114,871 bytes). The Smartphone layout still needs the 0.3.11+ APK.
- Downloads happen only in an app that runs as a stored update. A full install (`.wgt` / APK) already has the film and downloads nothing.

## 2. Checks before installation

- **Tests:** 941/941 unit tests, 7/7 build tests, typecheck, compatibility check (267 files, no findings).
- **Builds:** release check passes; Samsung release and Android (debug) builds complete: `dist/android/EliteStream-0.3.12-beta.1-debug.apk`.
- **Version fields:** `config.xml` version is 0.3.12; `relay/src/release.js` lists samsung and android 0.3.12 with the same notes and `direct: true`.
- **Bundle:**
  - Samsung `app.js` 1,240,398 bytes, SHA-256 `78dad83fde5e0786…`; `app.css` 185,570 bytes (unchanged); `boot.js` 42,306 bytes;
  - Android `app.js` 1,288,880 bytes, SHA-256 `c9700512c5e02b86…`; `app.css` 275,614 bytes (unchanged);
  - films unchanged since 0.3.11: `splash.mp4` `406d3ef05cbe59a9…`, `splash-portrait.mp4` `b11bd045c49e2be2…` (SHA-256).

  The packages the owner signs must be built from this tree.
- **Not verified on a device** (each falls back to the installed film):
  - Samsung: writing the film into `wgt-private` with `writeBase64`, and AVPlay playing it from there;
  - Android: a `blob:` film in the WebView.

## 3. Owner test after deploying

1. On the Samsung TV (0.3.11): Settings → "Update now" → 0.3.12. The app restarts.
2. Leave the app open for at least one minute (the film downloads in the background).
3. Close and start the app again: the new start-up film should play.
4. The same on the Redmi (upright: the portrait film).

## 4. Before publishing (not done)

1. The owner commits the release on `release/0.3.12` (`logs/commit-release-0.3.12.txt`).
2. Push, pull request to `main`, merge; the owner tags `v0.3.12` on the merge commit (`logs/tag-0.3.12.txt`).
3. From `main`: `npm run build:all`, then in a terminal of their own `node scripts/update.mjs sign samsung android` (writes `relay/public/updates/` and `relay/public/films/`).
4. Deploy the relay (uploads the packages and the films).
5. GitHub release with `EliteStream-0.3.12.wgt`.

**Rollback:** tag `v0.3.11`. On Samsung rebuild from it and run `npm run tv:install -- release` (an upgrade: never uninstall, never clear data). On Android a rollback is a new release (0.3.13, versionCode 313) built from `v0.3.11`. A stored film does no harm to an older app: it is only played by a build that expects its hash.

## 5. Known limits

- The Android APK is debug-signed: no Android release key exists yet.
- Otherwise as in `RELEASE-0.3.11.md`.
