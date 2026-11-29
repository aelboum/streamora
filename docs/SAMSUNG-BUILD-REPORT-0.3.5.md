# Samsung build report — EliteStream 0.3.5 (release)

Date: 2026-11-28. Target: Samsung UE50MU6100 (2017, Tizen 3.0, ARMv7, Mali-450, 1920 × 1080).
Package built and validated only; **not installed**, nothing deployed or committed.

## 1. Versions

| Item | Value |
|---|---|
| Last tagged release | v0.3.4 |
| Last commit | 6ff13c0 (fix(android): touch taps, system keyboard…) |
| This build | **0.3.5**, from the working tree: 40 tracked files changed (+1,569 / −164) and 24 new files, **all uncommitted** |
| Currently on the TV | the 0.3.5 **dev** build (same application id), installed for the census |

Contents beyond v0.3.4 (all dev-tested on this TV): TV guide — AI info, reminders and catch-up,
Kijkwijzer badges, more guide sources (free country guides, provider per-channel guide, official
Moroccan sites), country-aware matching and alias table; hidden categories not loaded (F), Hide
all / Show all (G); storage line in Diagnostics; Android fixes from the last commit.

## 2. Build

| Step | Result |
|---|---|
| `npm run typecheck` | OK |
| `npm run compat` (Tizen 3.0 / WebKit 538 rules) | OK, 166 files, 0 findings |
| `npm test` | 533 / 533 pass |
| `npm run test:build` | 7 / 7 pass |
| `npm run build:release` | OK: app.js 800,305 B, app.css 69,348 B, icon 87,051 B |
| `npm run check:release` | OK: no development logging code, dev-sink address or census code |
| `npm run tv:package -- release` | OK, signed with profile `probe-tizen` |

## 3. Package

| Item | Value |
|---|---|
| File | `dist/samsung/EliteStream-0.3.5-release.wgt` (stable copy) and `build/pkg/release/EliteStream.wgt` (overwritten by the next packaging) |
| Size | 688,174 bytes (24 entries, 1,256,621 bytes unpacked) |
| SHA-256 | `ed010ab9d8e8410cac8cb6d7e6c62c626dfb41cb80b1f0dceb2ce3e1ec6e92a6` |
| Application id | `SShelfDev1.ScreenShelf`, package `SShelfDev1` (unchanged) |
| Widget id / version | `https://screenshelf.invalid/SShelfDev1` / `0.3.5` |
| Required Tizen version | 3.0; profile `tv-samsung`; feature screen.size.normal.1080.1920 |
| Privileges | internet, tv.inputdevice, filesystem.read, filesystem.write, keymanager (unchanged) |
| Network access | `<access origin="*">`; CSP unchanged |
| CPU architecture | not applicable: pure web application (HTML/JS/CSS), no native code — runs on ARMv7 |

## 4. Integrity and signing

- Both signatures present: `author-signature.xml` (23 references) and `signature1.xml`
  (distributor, 24 references). Every file digest (SHA-512) was recomputed and matches: 22/22 and
  23/23, 0 mismatches. Packaged files are byte-identical to `dist/release`.
- Author certificate: `CN=ScreenShelfProbe`, issued by Tizen Developers CA, valid
  2026-11-22 → **2027-01-01**. Its CA is also valid only until 2027-01-01.
- Distributor certificate: Tizen Public Distributor Signer (Tizen SDK test distributor),
  **expired 2022-10-27**. The TV in developer mode has accepted it for every install so far.

## 5. Application data handling (upgrade from the installed build)

Same application id and same author certificate ⇒ installing is an **upgrade**: playlists,
settings, logins (key store) and stored catalogues are kept. Data format changes since v0.3.4 are
additive only:
- new catalogue file `livev` (visible channels), made from the full list; the full list is never
  rewritten;
- guide file gains optional fields (`map`, `gv`, `vh`); older guides are rebuilt once
  automatically;
- new settings keys `epg.free-guides`, `epg.reminders`; category preferences unchanged.
No migration deletes or rewrites existing data.

## 6. Installation (only after approval)

Upgrade install, never uninstall:
1. `npm run tv:install -- release` (packages again from `dist/release` and installs on the connected
   TV), or install the stable copy with the Tizen CLI:
   `tizen install -s 192.168.1.19:26101 --name EliteStream-0.3.5-release.wgt -- dist/samsung`
2. Restart: `sdb -s 192.168.1.19:26101 shell 0 was_kill SShelfDev1.ScreenShelf`, then
   `npm run tv:run -- release`.
3. On first Live TV visit the guide is rebuilt once (takes about 40 s).

## 7. Known issues

1. **Author certificate expires 2027-01-01 (in 34 days).** After that, new packages cannot be signed
   with it. Tizen only upgrades an app signed with the same author certificate; a new certificate
   would require uninstalling (losing playlists and settings). Action needed before the end of the
   year: create a long-lived author certificate (Samsung Certificate Manager / new Tizen author
   certificate) and plan the switch, e.g. export settings first.
2. Distributor certificate is the SDK test certificate (expired 2022): fine on this developer-mode
   TV, not valid for other TVs or the Samsung store.
3. The build is from uncommitted work; version is still 0.3.5 (no tag). Commit/tag on request.
4. Guide limits: Moroccan official times assume UTC+1 (off by one hour during Ramadan); Arryadia's
   official schedule is stale; "USA - " names are not tag-stripped (census finding); official
   Moroccan sites untested on Android (possible CORS).
5. Catch-up only where the provider marks it (389 of 21,991 channels).
