# Release 0.3.10: sharper start-up film

Date: 2026-12-06. Previous release: `RELEASE-0.3.9.md`.
Based on `main` `78b01e0` (pull request #22) plus the version change. Ships for Samsung and Android together.

## 1. Contents

- **Start-up film:** `splash.mp4` is a sharp render of the owner's Lottie design. It is 1080p60, has the same sound as before, and is 783 KB.
- **Code:** no app code changed.
- **Details:** pull request #22 and `docs/evidence/splash-hq/`.

**Version:** app **0.3.10**; Android **0.3.10-beta.1**, versionCode **310**.

**Important:** "Update now" on the TV carries only `app.js` and `app.css`. Devices that update with the button get version 0.3.10 but keep the old film. The new film arrives only with a full install of `EliteStream-0.3.10.wgt` or the APK. The release notes say so.

## 2. Checks before installation

- **Tests:** 899/899 unit tests, 7/7 build tests, typecheck, compatibility check (238 files, no findings).
- **Builds:** release check passes; Samsung release and Android (debug) builds complete.
- **Version fields:**
  - `config.xml` version is 0.3.10;
  - `relay/src/release.js` lists samsung and android 0.3.10, with the same notes and `direct: true`.
- **Version comparison:** `compareVersions` compares numerically, so 0.3.10 counts as newer than 0.3.9.
- **Bundle:**
  - `app.js` 1,224,570 bytes, SHA-256 `917aa83ae27886a8…`;
  - `app.css` SHA-256 `0f7920a6e3b2bdd0…` (unchanged);
  - `splash.mp4` SHA-256 `5b88aeca9d44f287…`.

  The package the owner signs must be built from this tree.
- **Owner check:** the owner viewed the new film on the UE50MU6100 (build from the feature branch).

**Rollback:** tag `v0.3.9`. Rebuild from it and run `npm run tv:install -- release`; this is an upgrade, so never uninstall and never clear data.

## 3. Before publishing (not done)

1. The owner commits the release on `release/0.3.10` (`logs/commit-release-0.3.10.txt`).
2. Push, pull request, merge; the owner tags `v0.3.10` on the merge commit (`logs/tag-0.3.10.txt`).
3. In a terminal of their own, the owner signs both packages, built from this tree: `node scripts/update.mjs sign samsung android`.
4. Deploy the relay with the signed packages.
5. GitHub release with `EliteStream-0.3.10.wgt` and the APK, so that people can install the new film.

## 4. Known limits

As in `RELEASE-0.3.9.md`.
