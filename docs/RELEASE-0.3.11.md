# Release 0.3.11: Smartphone layout and new start-up film

Date: 2026-12-07. Previous release: `RELEASE-0.3.10.md`.
Based on `feat/android-multi-device` `8676ed5` (16 commits after `main` `61518bc`) plus the version change, on branch `release/0.3.11`. Ships for Samsung and Android together.

## 1. Contents

- **Android phones: Smartphone layout** (multi-device P1 to P3, `docs/ANDROID-MULTI-DEVICE-AUDIT.md`):
  - device choice on first start: TV or Smartphone;
  - touch screens: Home, Live TV, Movies / Series grid and details, Search, the accounts list, account details, Add M3U / Xtream, Settings, the TV guide (a channel's schedule), Manage categories, touch controls over the players, the PIN pad and the subtitle sheet;
  - AI settings and the speed test reflowed for the phone;
  - no QR pairing on the phone and no on-screen (TV) keyboard button.
  - Android TV keeps the TV layout.
- **Phone fixes from the owner's Redmi test (2026-12-07):**
  - full-screen video no longer zoomed or dark (the video view filled ~2.75 times the screen);
  - the API key field fits the sheet.
- **New start-up film** from the "EliteStream Splash" design:
  - 16:9 film (`splash.mp4`, also the Samsung film);
  - a portrait cut for a phone held upright (`splash-portrait.mp4`, Android package only);
  - the loading bar fills completely, then the app appears.
- **Live TV:** the preview no longer restarts while the guide or the player is on top (`b4055b9`).

**Version:** app **0.3.11**; Android **0.3.11-beta.1**, versionCode **311**.

**Updating with "Update now"** (the owner's choice for this release): the button carries only `app.js` and `app.css`, on both platforms.
- **Samsung:** gets the 0.3.11 code (including the Live TV preview fix). The TV keeps the start-up film of its last full install; the new film needs `EliteStream-0.3.11.wgt`.
- **Android with an APK before 0.3.11:** stays in the TV layout. The Smartphone layout is offered only by an APK that can turn the screen (`setOrientation`, 0.3.11+; `deviceControl` in `android-platform.ts`). A phone held upright has no portrait film then, so the 16:9 film plays (fallback in `elementPlayer`, added for this release).
- **Android, the Smartphone layout:** needs the 0.3.11 APK (Android code for rotation, keyboard and video size).

The release notes say "after a fresh install of the app" for the film.

## 2. Checks before installation

- **Tests:** 931/931 unit tests, 7/7 build tests, typecheck, compatibility check (266 files, no findings).
- **Builds:**
  - release check passes (no development logging code or origins);
  - Samsung release and Android (debug) builds complete: `dist/android/EliteStream-0.3.11-beta.1-debug.apk`.
- **Version fields:**
  - `config.xml` version is 0.3.11;
  - `relay/src/release.js` lists samsung and android 0.3.11 with the same notes and `direct: true`.
- **Bundle:**
  - Samsung `app.js` 1,234,425 bytes, SHA-256 `dfe1a87df01dd9b5…`;
  - Samsung `app.css` 185,570 bytes, SHA-256 `0f7920a6e3b2bdd0…` (unchanged since 0.3.10);
  - `splash.mp4` 992,644 bytes, SHA-256 `406d3ef05cbe59a9…`;
  - Android `app.js` 1,283,994 bytes, SHA-256 `8ae04a2bc2a59122…`;
  - Android `app.css` 275,614 bytes, SHA-256 `610d5742def58da1…`;
  - `splash-portrait.mp4` 1,114,871 bytes, SHA-256 `b11bd045c49e2be2…`.

  The packages the owner signs must be built from this tree.
- **Owner checks:**
  - **Done:** on the Redmi (2201116SG) the owner checked the new start-up film, upright and turned, and reported that the loading bar reaches 100% before the app.
  - **Not yet reported:** the owner's results for the rest of the phone layout, for the full-screen video fix and for AI settings, the speed test and the key field.
  - **Not done:** the new 16:9 film (larger loading bar) and the Live TV preview fix have not been seen on the Samsung TV.
  - **Not done:** the Philips Android TV has not been tested.

**Rollback:** tag `v0.3.10`. Rebuild from it and run `npm run tv:install -- release`; this is an upgrade, so never uninstall and never clear data. Android does not install a lower versionCode over a higher one (only after an uninstall, which loses the data), so on Android a rollback is a new release (0.3.12, versionCode 312) built from `v0.3.10`.

## 3. Before publishing (not done)

1. The owner commits the release on `release/0.3.11` (`logs/commit-release-0.3.11.txt`).
2. Push, pull request to `main`, merge; the owner tags `v0.3.11` on the merge commit (`logs/tag-0.3.11.txt`).
3. In a terminal of their own, the owner signs both packages, built from this tree: `node scripts/update.mjs sign samsung android`.
4. Deploy the relay with the signed packages.
5. GitHub release with `EliteStream-0.3.11.wgt` and the APK.

## 4. Known limits

- The Android APK is debug-signed: no Android release key exists yet (`npm run android:release` needs it).
- Recordings remain Samsung only (USB recorder); there is no phone recordings screen.
- Otherwise as in `RELEASE-0.3.10.md`.
