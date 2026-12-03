# Samsung recording: architecture recommendation (S8)

Date: 2026-12-03. Proposal only, nothing approved. Evidence: `SAMSUNG-RECORDING-AUDIT.md`, `SAMSUNG-CONCURRENT-PLAYBACK-ANALYSIS.md`. Rankings for C are estimates: nothing of C has been built or measured.

## 1. The three architectures

**A. Single session.** Player and recorder share one session of one channel. Other channels ask first. Built and installed; about 2 minutes proven in a development build.

**B. Dual session.** AVPlay plays channel 2, the recorder downloads channel 1 by XHR. Not two AVPlay players. Code path exists for accounts with 2 or more connections; never tested on such an account. A variant for one connection that took turns (hold) was tried and removed.

**C. Outside the TV.** C1: small program on a device at home. C2: a VPS. The device records; the TV plays. **C does not add a connection:** with one connection, zapping during a recording fails in the same way.

## 2. Objective met?

| | 1 connection | 2+ connections |
|---|---|---|
| A | recording yes, lasting zapping no | same; not needed |
| B | no (provider) | plausible, **test T2/T3** |
| C | no (provider) | plausible, unmeasured |

## 3. Ranking (1 = best)

| | Feasibility | Recording reliability | TV resources | Complexity | Overall |
|---|---|---|---|---|---|
| A | 1 (built) | 2 (TV on, app open) | 2 | 1 | **1 for one connection** |
| B | 2 (needs 2 connections) | 3 (TV on, two streams, USB) | 3 | 2 | **1 for two or more, after T2/T3** |
| C | 3 (new system) | 1 (estimate; standby and schedules) | 1 | 3 | 3; separate project |

C2 (VPS) ranks below C1: the login leaves the TV, the provider sees a second address, recurring cost, the TV does not trust Let's Encrypt, and storing broadcasts for customers carries legal risk that needs legal advice. It conflicts with the €0 budget and the rule that credentials stay on the TV. C1 keeps the login at home, but needs an always-on device, pairing, login storage, scheduling and playback.

## 4. Recommendation

1. **Keep A** as the rule for one connection: ask before switching; never lose recording time silently.
2. The hold variant is closed (removed 2026-12-03).
3. **Test B on a 2-connection account** (T2, T3). If it passes, true zapping needs no new architecture.
4. **Measure catch-up download** as an addition: zap freely, fetch the programme later. Only channels with an archive; one connection while downloading; speed unknown.
5. C1 only if standby or scheduled recording is wanted.

## 5. Future files (separate approval)

A/B: `services/recorder.ts`, `screens/player-screen.ts`, `app/bootstrap.ts`, `screens/live-screens.ts`, `screens/live-preview.ts`, `app/platform/tizen-record-drive.ts`, strings. Catch-up: `services/playlist-service.ts`, `screens/tv-guide-screen.ts`, recorder. C: new repository parts; not designed.

## 6. Risks and regression tests

| Choice | Risk | Tests |
|---|---|---|
| A | session expires; one reload per renewal | renewal, follow once, guard 1/2/0/unknown |
| B | JS pauses and USB writes beside a second stream; wrong limit reported by the panel | two connections: no guard; memory floor; 30 zaps |
| Catch-up | provider format and speed | resume, duplicate, not while watching |
| C1 | security of the login and of the home service | pairing, authentication, no URL in logs |

Must not change: one AVPlay player, memory floors, no `setVideoStillMode`, `background-support` stays `disable`, URLs and credentials never logged, no way around the connection limit.
