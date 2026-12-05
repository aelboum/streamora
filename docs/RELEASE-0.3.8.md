# Release 0.3.8: splash fix, second update-from-the-TV test

Date: 2026-12-06. Previous release: `RELEASE-0.3.7.md`.
Based on `main` `c969d1e` (`v0.3.7`) plus the splash fix and the version change.
A small release: its main purpose is a second real test of "Update now" (update B), from 0.3.7 to 0.3.8.

## 1. Contents

- Splash: the title of a focused card (for example in Continue watching) no longer shows through the
  start-up film. `#ss-root` gets `opacity: 0` next to `visibility: hidden` while the film plays, because a
  child with its own `visibility: visible` overrides the parent's `visibility: hidden`.

**Version:** app **0.3.8**; Android **0.3.8-beta.1**, versionCode **308**.

## 2. Checks before installation

- 874/874 unit tests, 7/7 build tests, typecheck, compatibility check (234 files, no findings), release check,
  Samsung release and Android (debug) builds.
- `config.xml` version 0.3.8; `relay/src/release.js` samsung 0.3.8, `direct: true`.
- `app.js` 1,066,619 bytes, SHA-256 `9c8bb6a96028a844…` (the package the owner signs must be built from this tree).

**Rollback:** tag `v0.3.7`; rebuild from it and `npm run tv:install -- release` (an upgrade; never uninstall,
never clear data). TVs that took the update fall back to the installed app if the package fails its check.

## 3. Before publishing (not done)

1. The owner commits the splash fix and the release, and tags `v0.3.8` on the merge commit.
2. The owner signs the package in a terminal of their own: `node scripts/update.mjs sign samsung` (writes
   `relay/public/updates/samsung.json`; not in git), built from this tree.
3. Push, pull request, merge; deploy the relay (with the signed package).
4. Update test: the TV reports 0.3.7; Settings, "Update now"; About must show 0.3.8 after the restart. Then
   check: no title over the start-up film, playlist present, live TV plays.
5. GitHub release with `EliteStream-0.3.8.wgt`.
Until step 3 the update check keeps reporting 0.3.7 as the newest version.
- Android release build (signed with the production key) only when asked.

## 4. Known limits

As in `RELEASE-0.3.7.md`.
