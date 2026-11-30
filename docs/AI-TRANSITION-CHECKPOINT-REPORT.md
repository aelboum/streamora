# AI transition checkpoint: repository audit and commit plan

Date: 2026-11-29
Repository: `C:\Users\imran\Documents\screenshelf`
Status: **Audit and verification done. Nothing staged or committed. Waiting for owner approval.**

Legend: **[O]** observed / measured, **[C]** from code, **[A]** assumption.

## 1. Repository status [O]

- Branch `feat/ai-02-phone-pairing-0.3.5`, HEAD `6ff13c0` ("fix(android): touch taps, system keyboard
  with paste, import Close, details layout").
- Nothing staged.
- Pending: 40 modified tracked files + 41 untracked files = 81 (plus this report).
- Remote `origin` (GitHub) not contacted.
- Compared with the C8-C0 backup (restored in a scratch clone, byte compare):
  - **exactly 7 tracked files** differ, and all 7 are C8-C2 / C8-C3 / C8-C4 changes recorded in the C8
    change records: `src/app/bootstrap.ts`, `src/screens/settings-screen.ts`, `src/i18n/strings.ts`,
    `strings-de.ts`, `strings-es.ts`, `strings-fr.ts`, `src/content/epg-index.ts`;
  - **14 untracked files** are new since the backup: the 12 C8 files and the 2 personal files below.
- Everything else is byte-identical to the C8-C0 backup, which is the source of the 0.3.5 build that ran
  on the TV before C8-C2.

## 2. Categories

Several files contain more than one category (tagged in code comments: EPG-2, EPG-3, AI-08 and the
lettered UI changes A–K). The table names the main category; "mixed" marks files with hunks of several
categories.

| Category | Files |
|---|---|
| **1. EPG C8-C2 / C8-C3 (new files)** | `src/api/epg-cloud-client.ts`, `src/services/epg-activation.ts`, `src/screens/epg-activate-screen.ts`, `src/services/epg-cloud-sync.ts`, `src/content/epg-fallback.ts`, `src/content/epg-shift.ts`, `scripts/epg-coverage-eval.mjs`, `tests/unit/c8c2-epg-activation.test.mjs`, `tests/unit/c8c3-epg-matching.test.mjs`, `tests/unit/c8c3-epg-cloud-sync.test.mjs`, `tests/unit/c8c3-activate-download.test.mjs` |
| **1. EPG C8-C2 / C8-C3 (hunks in shared files)** | `src/app/bootstrap.ts` (wiring), `src/screens/settings-screen.ts` (switch), `src/i18n/strings*.ts` (36 keys × 5 languages), `src/content/epg-index.ts` (fallback + time-shift) |
| **2. France Info C8-C4** | `tests/unit/c8c4-france-info.test.mjs`; hunk in `src/content/epg-index.ts` (`NO_NAME_GUIDE`, build version 5) |
| **3. AI-08 and other AI** | `src/screens/ai-info-overlay.ts`, `tests/unit/ai-info.test.mjs`, `src/ai/ai-manager.ts`, `src/ai/tasks.ts`, `tests/unit/ai-foundation.test.mjs`, `docs/AI-08-PLAN.md`; AI-08 hunks in `bootstrap.ts`, `live-screens.ts`, `live-tv-screen.ts`, `tv-guide-screen.ts`, `live.css`, `shell.css`, `strings*.ts` (mixed) |
| **4. UI / usability (A–K)** | `src/content/category-prefs.ts`, `src/screens/category-manager.ts`, `src/styles/vod.css` (G hide/show all); `src/screens/text-entry-overlay.ts` (touch hints); `src/screens/search-screen.ts` (K search from the guide); `src/app/platform/{platform,browser-platform,tizen-platform,android-platform}.ts`, `src/types/tizen.d.ts` (B TV language, storage info); `src/app/memory-policy.ts` (A Samsung guide floor); `src/content/catalogue-codec.ts`, `src/storage/catalogue-store.ts`, `src/services/playlist-service.ts` (F hidden-category cache, mixed with EPG-2/3); `src/screens/live-tv-screen.ts`, `src/screens/player-screen.ts`, `src/components/age-badge.ts`, `src/models/content.ts` (rating badge, I/J; mixed); tests `stage14-categories`, `f-hidden-categories`, `cp1-platform-contract`, `live-ui`, `playlist-service` |
| **5. Other / earlier EPG (EPG-2, EPG-3, census, pre-C8)** | `src/services/epg-service.ts` (mixed EPG-2/3, F, H, I), `src/content/epg-index.ts` (pre-C8 part, mixed with F), `src/content/xmltv-parser.ts`, `src/content/guide-countries.ts`, `src/content/official-guides.ts`, `src/screens/programme-overlay.ts`, `src/services/reminders.ts`, `src/api/xtream/xtream-client.ts` (catch-up URL builder, not called yet), `src/dev/dev-hooks.ts`, `src/dev/channel-census.ts`, `scripts/census-report.mjs`, tests `epg`, `epg-sources`, `census`, `guide-programme`; docs `EPG-*.md` (12), `docs/SAMSUNG-BUILD-REPORT-0.3.5.md` |
| **Excluded (personal, never commit)** | `WhatsApp Image 2026-11-28 at 15.17.01.png` (personal screenshot); `docs/evidence/channel-census.json` (the owner's subscription census: 21,991 channel names, categories); **recommended also**: `docs/EPG-CHANNEL-CENSUS.md` (generated from that census: category and channel names of the private subscription) |

Dependencies [C]:
- **C8 depends on the pre-C8 tree.** C8 code imports pre-C8 modules (`epg-index`, `guide-countries`,
  `kv-store`, components); `bootstrap.ts` imports the C8 modules.
- **The pre-C8 tree is self-contained.** It is the C8-C0 backup state; verified below.
- **The categories inside the pre-C8 tree cannot be separated by file.**
  - `epg-service.ts` contains EPG-2/3 together with F / H / I;
  - `bootstrap.ts`, `live-tv-screen.ts`, `playlist-service.ts` and `strings*.ts` each mix AI-08, UI and
    EPG hunks;
  - splitting them by hunk would create commits that do not build.
- **C8 separates cleanly from the pre-C8 tree.** Its changes are recorded exactly (pre / post copies +
  patches in the C8 records). The 7 shared files therefore have a known pre-C8 version that is
  identical to the backup.

## 3. Verification [O]

Current combined working tree:

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm run compat` (Tizen 3.0 syntax) | 172 files, 0 findings |
| `npm test` | **568 / 568**, 0 skipped |
| `npm run test:build` | 7 / 7 |
| `npm run build:all` (Samsung release build + `check:release` + Android APK) | OK; `release-check: OK (no development logging code or origins)`; `dist/release/app.js` 840,139 B; `dist/android/EliteStream-0.3.5-beta.1-debug.apk` 5,466,217 B |
| Samsung package `npm run tv:package -- release` (signed, not installed) | OK → `build/pkg/release/EliteStream.wgt` |

Pre-C8 tree alone (the proposed commit 1), restored from the C8-C0 backup in a scratch clone (repository
`node_modules` linked, then the link removed):

| Check | Result |
|---|---|
| typecheck | clean |
| compat | 166 files, 0 findings |
| unit tests | **533 / 533** |
| release build | OK, `app.js` 800,305 B (same size as the saved 0.3.5 rollback build) |

One aborted first run in the scratch clone, without `node_modules`, failed for missing packages; that
was an environment issue, not a code failure. No existing failures; no code was changed for this
checkpoint.

Playback:
- No diff in `src/player/*`.
- `src/screens/player-screen.ts` changes are the now/next banner and the age-rating badge only (no
  engine, tune or load calls changed) [C].
- `buildXtreamTimeshiftUrl` (catch-up) is new and has no callers.
- Live and movie playback were checked on the TV with the C8-C2 and C8-C3 builds (owner, earlier
  phases).

Secrets scan:
- Scanned: all diffs and new files (590 KB, personal files excluded).
- Patterns: Gemini `AIza…`, `AQ.` keys, `sk-`, `AKIA`, GitHub `ghp_`, Slack `xoxb-`, PEM keys,
  43-character device keys, e-mail / owner names, real `username=` / `password=` values.
- Result: **no hit** except test fixtures (`demo_pass_9f3k`, `'K'.repeat(43)`, `*.example`).
- Hosts: only public guide sources, the EliteStream service hosts, Google's AI API host and test
  placeholders.
- Ignored paths (`logs/`, `dist/`, `build/`, `node_modules/`, `android/local.properties`) stay ignored.

## 4. Proposed commits

Separation **by topic** (AI/UI vs EPG) inside the pre-C8 work is **unsafe** (mixed files, §2).
Separation **by phase** is safe: each commit is an exact, already verified state.

### Commit 1: pre-C8 working state (0.3.5 tree)

Exact content: the C8-C0 backup state (HEAD + `tracked-changes.patch` + the 27 backup files), **minus**
`docs/EPG-CHANNEL-CENSUS.md` if the owner agrees to keep it private.

- 40 modified: `src/ai/ai-manager.ts`, `src/ai/tasks.ts`, `src/api/xtream/xtream-client.ts`,
  `src/app/bootstrap.ts`, `src/app/memory-policy.ts`, `src/app/platform/android-platform.ts`,
  `src/app/platform/browser-platform.ts`, `src/app/platform/platform.ts`,
  `src/app/platform/tizen-platform.ts`, `src/content/catalogue-codec.ts`, `src/content/category-prefs.ts`,
  `src/content/epg-index.ts`, `src/content/xmltv-parser.ts`, `src/dev/dev-hooks.ts`,
  `src/i18n/strings.ts`, `strings-de.ts`, `strings-es.ts`, `strings-fr.ts`, `src/models/content.ts`,
  `src/screens/category-manager.ts`, `live-screens.ts`, `live-tv-screen.ts`, `player-screen.ts`,
  `search-screen.ts`, `settings-screen.ts`, `text-entry-overlay.ts`, `tv-guide-screen.ts`,
  `src/services/epg-service.ts`, `src/services/playlist-service.ts`, `src/storage/catalogue-store.ts`,
  `src/styles/live.css`, `shell.css`, `vod.css`, `src/types/tizen.d.ts`, `tests/unit/ai-foundation`,
  `cp1-platform-contract`, `epg`, `live-ui`, `playlist-service`, `stage14-categories` (`.test.mjs`).
- 26 new (27 with the census report): `docs/AI-08-PLAN.md`, 11 × `docs/EPG-*.md` (all except
  `EPG-CHANNEL-CENSUS.md`), `docs/SAMSUNG-BUILD-REPORT-0.3.5.md`, `scripts/census-report.mjs`,
  `src/components/age-badge.ts`, `src/content/guide-countries.ts`, `src/content/official-guides.ts`,
  `src/dev/channel-census.ts`, `src/screens/ai-info-overlay.ts`, `src/screens/programme-overlay.ts`,
  `src/services/reminders.ts`, `tests/unit/ai-info`, `census`, `epg-sources`, `f-hidden-categories`,
  `guide-programme` (`.test.mjs`).
- Seven of these files exist in the working tree in their **C8 version**. Commit 1 must take their
  **pre-C8 version**. Safe method without touching the working tree:
  1. Use a temporary git index (`GIT_INDEX_FILE`): `read-tree HEAD`.
  2. `apply --cached` the backup patch.
  3. Add the backup's untracked files with `hash-object` / `update-index`.
  4. `write-tree`, then `commit-tree`, then move the branch to the new commit.
  5. The working tree and the real index stay as they are; afterwards `git status` shows only the C8
     changes as pending.

Message:
```
checkpoint: AI-08 programme info, UI changes A-K and EPG-2/EPG-3 (0.3.5 tree)

State that ran on the Samsung UE50MU6100 as 0.3.5 before the C8 EPG-service work:
AI-08 AI programme information; hidden-category cache (F), hide/show all
categories (G), touch hints, search from the TV guide (K), TV language and
storage info (B), Samsung guide floor (A), age-rating badge; EPG-2 free
guides per country, EPG-3 Xtream guide from M3U, programme overlay and
reminders, official Moroccan guides, channel census tooling.
Mixed files (epg-service, bootstrap, live-tv-screen, strings) are kept whole.
typecheck clean, compat 0 findings, unit tests 533/533, release build OK.
```

### Commit 2: C8-C2 … C8-C4, EliteStream EPG service client, coverage matching, France Info

- 7 modified (C8 versions): `src/app/bootstrap.ts`, `src/screens/settings-screen.ts`,
  `src/i18n/strings.ts`, `strings-de.ts`, `strings-es.ts`, `strings-fr.ts`, `src/content/epg-index.ts`.
- 12 new: `src/api/epg-cloud-client.ts`, `src/services/epg-activation.ts`,
  `src/screens/epg-activate-screen.ts`, `src/services/epg-cloud-sync.ts`, `src/content/epg-fallback.ts`,
  `src/content/epg-shift.ts`, `scripts/epg-coverage-eval.mjs`, `tests/unit/c8c2-epg-activation.test.mjs`,
  `tests/unit/c8c3-epg-matching.test.mjs`, `tests/unit/c8c3-epg-cloud-sync.test.mjs`,
  `tests/unit/c8c3-activate-download.test.mjs`, `tests/unit/c8c4-france-info.test.mjs`.
- Optionally + `docs/AI-TRANSITION-CHECKPOINT-REPORT.md` (this report).

Message:
```
feat(epg): EliteStream guide service activation, coverage matching, France Info fix (C8-C2..C8-C4)

- C8-C2: XHR client for the staging EPG service, device-code activation,
  device key only in tizen.keymanager, Settings switch (off by default,
  Samsung only), "Activate this TV" screen
- C8-C3: guide download + cache (validated, ETag/304, one-write publish,
  last known-good kept; test button only, not connected to the guide);
  fallback matching (folded accents, reviewed rewrites, time-shifted copies)
  for channels without a match: TV coverage 142 -> 184 of 582, no existing
  match changed
- C8-C4: the radio row "FR - France Info" no longer takes the TV schedule
- guide build version 5 (stored guides rebuild once)
typecheck clean, compat 0 findings, unit tests 568/568, build tests 7/7,
build:all OK.
```

### Never committed

`WhatsApp Image 2026-11-28 at 15.17.01.png`, `docs/evidence/channel-census.json` and (recommended)
`docs/EPG-CHANNEL-CENSUS.md` stay untracked. Option: add them to `.gitignore` in a later, separately
approved change.

### Fallback: one checkpoint commit

If the owner prefers not to use the temporary-index method, use one commit of 78 files (the 81 pending
minus the two personal files and the census report), plus this report, with both messages combined. It
loses only the intermediate history point; content and tests are the same.

## 5. Risks

1. **Plumbing step for commit 1** (temporary index). It does not touch the working tree. If anything
   fails, nothing is committed, and the C8-C0 backup and the C8 records allow full recovery. Before
   moving the branch, verify that commit 1's tree contains exactly the restored backup state, and that
   `git diff <commit1>` against the working tree shows only the 19 C8 files.
2. **`docs/EPG-CHANNEL-CENSUS.md`** describes the private subscription (category and channel names).
   Committing it would put that into the repository history (and onto GitHub on a later push). Owner
   decision.
3. **Mixed files** mean `git blame` / revert work per phase, not per feature (AI-08 vs UI vs EPG-2/3).
4. **Branch name.** The branch is still `feat/ai-02-phone-pairing-0.3.5` while it now holds AI-08, UI and
   EPG work. A rename or a new branch for AI work is worth considering (no change made).
5. **Separate repository.** `C:\Users\imran\Documents\elitestream-epg` has no commits at all (every file
   untracked), including the C8 reports. It is outside this checkpoint.

## 6. Backup records intact [O]

| Record | Check |
|---|---|
| `screenshelf-backups/C8-C0-2026-11-29` | 5 / 5 checksums OK; restore byte-identical (67 files) |
| `screenshelf-backups/C8-C2-record` | pre 6 / 6, post + patch OK, rollback 0.3.5 build OK |
| `screenshelf-backups/C8-C3-record` | pre 9 / 9, post + patch OK, rollback C8-C2 build OK |
| `screenshelf-backups/C8-C4-record` | pre 1 / 1, post + patch OK |

None of them was modified.

## 7. Untouched

- No source code changed; nothing staged or committed; no push or merge.
- No TV build, install or access. The TV still runs the C8-C3 build, which does not include the
  France Info fix.
- No Cloudflare / staging / production change.
- No EPG matching or source work.
- PC-side builds only (`dist/`, `build/`, ignored).

## 8. Recommended next AI phase

Stages declared in `src/ai/tasks.ts`, all prepared but not implemented, except AI-08:
- AI-09 search (`search`, text);
- AI-05 subtitle translation;
- AI-03 subtitle generation (needs audio transcription);
- AI-04 live speech;
- AI-06 audio translation;
- AI-07 TTS / dubbing.

**Recommendation: AI-09, natural-language search**, first on Samsung.
- **Builds on what exists.** It needs only text generation, like AI-08, which is already working
  end-to-end: provider settings, keys via phone QR, the privacy guard, routing and the cache.
- **Fits the TV.** It works within the Tizen 3.0 limits (no audio pipeline, no extra memory for media
  processing).
- **Uses only local data.** It turns a typed request ("French comedy films from the 90s", "football
  tonight") into a structured local query over the existing VOD catalogue and TV guide. No catalogue or
  playlist data needs to leave the TV beyond the user's own query text, which passes through the
  privacy guard.
- **Clear test path.** The existing search screen (K) and guide data give a known baseline and a clear
  regression scope.

Audio stages (AI-03 / 04 / 06 / 07) need a feasibility probe on the UE50MU6100 first (AVPlay audio access,
CPU, memory). Suggest that as a separate read-only probe after AI-09.

Before AI-09 starts:
1. Owner approves and performs the commit plan (§4).
2. A short AI-09 plan (scope, provider, privacy, Samsung test plan) for approval, in the same way as
   AI-08.

STOP: waiting for approval before staging or committing.
