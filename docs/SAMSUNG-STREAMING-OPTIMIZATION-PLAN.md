# Samsung streaming: optimisation plan (proposal, nothing approved)

Date: 2026-12-03. Every step needs separate approval, its own tests, `npm run build:all` and a TV check. SB/SH numbers: `SAMSUNG-STREAMING-BUGS.md` (severity, evidence, reproduction, risk and tests per finding).

## 1. Order

| # | Step | Finding | Prio | Files | Effort | Risk |
|---|---|---|---|---|---|---|
| 1 | Controllers unsubscribe on stop; covered players restart or close | SB-01, SB-11 | P0 | live-controller, vod-controller, player-screen, vod-player-screen, (bootstrap) | small | low |
| 2 | Hidden state: film loading released, nothing starts while hidden | SB-02, SB-05, SB-10 | P1 | live-controller, vod-controller, player-screen | small | medium |
| 3 | Film: one reopen on a stalled prepare | SB-03 | P1 | vod-controller, vod-screens, config | small | medium |
| 4 | Film: start seek limit and saved position | SB-09, SH-08, SH-09 | P1 | avplay-engine, vod-player-screen | small | medium |
| 5 | Live: freeze right after the first picture | SB-04 | P1 | live-controller | small | medium |
| 6 | Error names, refused pause/resume, teardown warning | SB-06, SB-07, SB-12 | P2 | avplay-engine, engine, both controllers | small | low |
| 7 | Film recovery after one failed seek | SB-08 | P2 | vod-controller, avplay-engine | small | medium |
| 8 | TV measurements (section 3) | SH-01 to SH-12 | P1 | dev files only | TV time | none |
| 9 | Act on 8: connection rule, buffer 2/4/6 s, restore fallback, screensaver, network event | SH-01, 04–07 | P1–P2 | playlist-service, vod-screens, live-screens, tizen-platform | medium | medium |
| 10 | Optional: other live format after a failure; preview handover | SH-12 | P3 | live-controller, live-screens | medium | high |
| 11 | Recording guard: own module with tests; `used` from the resolved URL; preview refresh | SB-13 to SB-16 | P2 | bootstrap, live-screens, player-screen, live-tv-screen, live-preview | small | low |
| 12 | After TV tests: renewal limit, numbering, hidden | SH-13 to SH-16 | P1–P3 | recorder | small | medium |

Recommendation: 1 and 2 as one change, then 3–5, then 8 before anything in 9.

## 2. What must not change

One AVPlay player; 150/120 MB floors; live cache release; 2 s default until SH-04 is measured; never `setVideoStillMode`; no fixed audio delay; URLs never logged; no new dependency.

## 3. Test matrix and acceptance criteria

| # | Test on the TV | Accept |
|---|---|---|
| T1 | Reminder during film and live, Watch, 5 min, Back twice | one `live: playing` per tune; film progress unchanged; picture returns or clear message |
| T2 | Live paused 60 s after T1's path | stays paused; resumes or reconnects within 15 s |
| T3 | 50 zaps | 50 pictures or errors; p90 start ≤ 2.0 s on healthy channels; free memory within 20 MB of start and ≥ 150 MB |
| T4 | 50 film opens | 0 endless loading; every failure within 20 s |
| T5 | Film: Home during loading, playing, paused (10 s, 2 min) ×5 | 15 of 15 return at ±5 s; paused stays paused |
| T6 | Network out 10 s, 30 s, 2 min, live and film | picture back ≤ 15 s after the network, or an error with working OK |
| T7 | 20 resumes and 10 seeks in 3 films | no jump to 0 in files with an index; saved position never lower than watched |
| T8 | One steady channel 60 min, 3 channels | ≤ 1 rebuffer per 10 min; no app freeze; lip sync judged by a person at 0/15/30/60 |
| T9 | Buffer 2/4/6 s, interleaved, 3 runs × 3 channels | adopt only if median rebuffers fall ≥ 50 % in every run and p90 zap rises ≤ 0.5 s |
| T10 | Second download on/off, 10 min × 3 | drops counted per run; rule only if the difference repeats 3 of 3 |
| T11 | Live beside recording 10 min × 3 | position advances ≥ 95 % of time, 0 lost segments, free memory ≥ 150 MB |
| T13 | Recording + live, same channel, 30 min, 3 channels | one reload at the start, at most one per renewal; 0 missing; file plays |
| T14 | During a recording: zap, number, film, catch-up, reminder, preview, guide | question each time (preview and guide: logo only); Keep = 0 missing segments |
| T15 | Home 1, 5, 20 min during a recording; phone stream on the same account | result recorded; no endless reloads |
| T12 | 3 h untouched | no screensaver, no sleep (TV eco settings noted) |

Simulated before any install: the full unit suite plus one test per SB finding that fails on the present code.

## 4. Files for a later, separately approved implementation

`src/player/live-controller.ts`, `src/player/vod-controller.ts`, `src/player/avplay-engine.ts`, `src/player/engine.ts`, `src/screens/player-screen.ts`, `src/screens/vod-player-screen.ts`, `src/screens/vod-screens.ts`, `src/screens/live-screens.ts`, `src/app/config.ts`, `src/app/bootstrap.ts`; only after measurements `src/app/platform/tizen-platform.ts`, `src/app/platform/common.ts`, `src/services/playlist-service.ts`. Steps 11–12: `src/services/recorder.ts`, `src/screens/live-tv-screen.ts`, `src/screens/live-preview.ts`. `android-engine.ts` must be re-tested with step 1 (shared controllers). Tests: `playback-reliability`, `live-player`, `vod`, a new `controller-isolation` and a new `avplay-engine` test file.
