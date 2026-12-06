# Release 0.3.9: visual themes and the EliteStream Home M3U layout

Date: 2026-12-06. Previous release: `RELEASE-0.3.8.md`.
Based on `main` `09fdabd` (pull request #20) plus the version change. Ships for Samsung and Android together.

## 1. Contents

- **Settings → Theme & appearance** holds two separate choices. Both apply at once without a restart and are kept after a restart.
  - **Visual theme** (colours only): Original, Dark, Light, Midnight Gold.
  - **Home layout:** Original, or the new **EliteStream Home M3U**:
    - a left rail;
    - a hero with the focused title;
    - rows for Continue watching, On TV now, Recently added films, Newest series and My List.
- **Existing installs** keep the original look and layout until the user chooses otherwise.
- **Details:** `docs/THEME-SYSTEM-IMPLEMENTATION-REPORT.md`. Screenshots: `docs/evidence/theme-system/`.

**Version:** app **0.3.9**; Android **0.3.9-beta.1**, versionCode **309**.

## 2. Checks before installation

- **Tests:** 899/899 unit tests, 7/7 build tests, typecheck, compatibility check (238 files, no findings).
- **Builds:** release check passes; Samsung release and Android (debug) builds complete.
- **Version fields:**
  - `config.xml` version is 0.3.9;
  - `relay/src/release.js` lists samsung **and** android 0.3.9, with the same notes and `direct: true`.
- **Bundle:**
  - `app.js` 1,224,569 bytes, SHA-256 `db3c8d4e7113702c…`;
  - `app.css` 185,570 bytes, SHA-256 `0f7920a6e3b2bdd0…`.

  The package the owner signs must be built from this tree.
- **Owner test:** the owner tested the same code (from the feature branch) on the UE50MU6100 with the remote and approved it. No free-memory reading was taken on the TV.

**Rollback:** tag `v0.3.8`. Rebuild from it and run `npm run tv:install -- release`; this is an upgrade, so never uninstall and never clear data. Users who don't like the new look can choose Original in Settings without any rollback.

## 3. Before publishing (not done)

1. The owner commits the release on `release/0.3.9` (`logs/commit-release-0.3.9.txt`).
2. Push, pull request, merge; the owner tags `v0.3.9` on the merge commit (`logs/tag-0.3.9.txt`).
3. In a terminal of their own, the owner signs both packages, built from this tree: `node scripts/update.mjs sign samsung android`. This writes `relay/public/updates/samsung.json` and `android.json`, which are not in git.
4. Deploy the relay with the signed packages.
5. Update test:
   - a TV on 0.3.8 offers "Update now";
   - About shows 0.3.9 after the restart;
   - Settings has Theme & appearance;
   - the playlist is still there and live TV plays.
6. GitHub release with `EliteStream-0.3.9.wgt` and the APK.

Until step 4 the update check keeps reporting 0.3.8 as the newest version.

## 4. Known limits

- The films and series rows on the new Home appear only after Films / Series has been opened once.
- The NEW badge appears only when the provider's "added" date is known, which is rare.
- On TV now shows programmes only when the guide is already loaded.
- Otherwise as in `RELEASE-0.3.8.md`.
