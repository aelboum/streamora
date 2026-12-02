# Streaming quality and reliability: audit and first improvements

Date: 2026-12-02. Branch `feat/ratings-genres-epg-time`, uncommitted. Not installed on a TV.
Evidence: **[TV]** logs from the UE50MU6100, **[SIM]** unit tests with a fake engine, **[CODE]** read in the code, **[HYP]** hypothesis, **[NT]** not tested.

## 1. Executive summary

- The app had no supervision after the first picture: buffering that never ended, or a picture that froze without an error, was never noticed (live and films). Confirmed [CODE]; fixed [SIM].
- The reconnect counter was reset by every first picture, so a stream that failed right after starting reconnected for ever. Confirmed [CODE]; the TV log of 2026-12-01 shows 8 drops, each logged as "attempt 1" [TV]. Fixed [SIM].
- Those 8 drops came about every 26–33 s, while a development test read films from the same provider next to live TV. A connection limit of the account is a plausible cause but is **not proven** [HYP].
- A film whose connection broke stopped with an error, or counted as *watched* when the server simply closed it. Fixed for titles that can be seeked [SIM].
- Lost sound and drifting sound (symptoms 1–3) arise below the app: it neither decodes nor sets timestamps, and the AVPlay interface used here reports no audio clock. **No root cause was found**; a TV measurement is needed (section 6, item 4).
- webOS and Titan have no playback engine in this repository, so there is nothing to audit or fix.
- Nothing here proves better streaming on a TV. Physical tests are still required.

## 2. Playback architecture

```
player-screen / live-preview / tv-guide -> LiveController --+
vod-player-screen ------------------------> VodController --+--> PlaybackEngine
                                                            +-- avplay-engine  (Tizen, one AVPlay player)
                                                            +-- android-engine -> PlayerBridge.java (Media3 1.3.1)
PlaylistService.resolvePlayback -> URL (never logged)
media-probe / subtitle reader   -> extra HTTP range requests to the provider (films)
```

DNS, TLS, HTTP, HLS, TS demuxing, PTS/DTS, synchronisation and decoding are done by AVPlay or Media3. The app controls open and close, buffer size, track choice, watchdogs and reconnects.

## 3. Platforms

| Platform | State | Findings |
|---|---|---|
| Samsung Tizen 3.0 | AVPlay; live buffer 2 s for PLAY and RESUME; films use the default | 1 s unstable, 2 s stable, default costs about 6.4 s of zap time [TV]. `prepareAsync` never answers in 6–15 % of opens on the test streams; the app reopens once [TV]. The `onerror` type did not reach release logs; failures of `restore()` were hidden [CODE]. `restore()` after Home is unverified [NT] |
| Android TV | Media3; LoadControl 15–50 s; start and resume as requested | Radio has no video frame, so it was stopped after 15 s [CODE]. No decoder fallback. Falling behind the live window was "unknown". No audio focus handling. Most playback on a device is [NT] |
| LG webOS, Titan OS | No engine | Not implemented |

## 4. Symptoms and evidence

| # | Symptom | Finding | Status |
|---|---|---|---|
| 1 | Picture freezes, returns without sound | The freeze was not detected [CODE]. The missing sound is below the app [HYP: timestamp jump, or the audio decoder not restarted] | Freeze handled [SIM]; sound **open** |
| 2, 3 | Sound late or drifting | No app code touches timing. Candidates: source timestamps, AVPlay after a stall, decoding load [HYP] | **Open**; no arbitrary delay added |
| 4 | Endless loading | No limit on buffering after the picture; a missed "buffering complete" left the text on screen [CODE] | Fixed [SIM] |
| 5 | Starts and stops repeatedly | Counter reset [CODE, TV]; small resume buffer [HYP]; second provider connection [HYP, correlation in one session] | Counter fixed [SIM]; rest open |
| 6 | Recovers incorrectly | A reconnect had no prepare-stall reopen and showed "playing" before a picture [CODE] | Fixed [SIM] |
| 7 | Only some streams | Codec, server or connection limit; HEVC, AC-3 and HLS of real providers are little measured | Open |

Network evidence in the logs [TV]: one debug session (2026-11-26) contains 4 rebuffers of 0.09–0.68 s. Other sessions did not record rebuffers, so their real frequency is unknown. Film opens on 2026-11-28 failed after about 0.6 s with "connection"; the cause is unknown. Segment times, packet loss and DNS were not measured; AVPlay does not report them to the app.

## 5. Changes made (low risk, existing architecture)

| Change | File | Priority | Risk |
|---|---|---|---|
| Live: buffering for 20 s after the picture = reconnect | live-controller | P0 | A very slow stream reconnects instead of waiting |
| Live: position still for 12 s = reconnect; only if it moved before, never while paused | live-controller | P0 | An engine whose position stands still while it plays |
| Live: a missed "buffering complete" is seen from the moving position | live-controller | P0 | Low |
| Live: attempts count from 1 again only after 10 s of playback | live-controller | P1 | A stream dying within 10 s ends in an error after 3 tries (OK = retry) |
| Live: stall reopen on reconnects too; "Reconnecting" until the picture | live-controller | P1 | Low |
| Network returns: a channel that failed on it restarts | player-screen | P0 | Depends on the TV network event [NT] |
| Film: connection error, 30 s stall or early end reopens at the position (2 tries, after 2 and 5 s); tracks selected again; no second probe | vod-controller | P0/P1 | Wrong duration in a file: one extra reopen per position |
| Excluded: catch-up, titles that cannot seek, format errors | vod-controller | – | As before |
| Error name and restore failure in the release log; one line per channel (seconds, rebuffers, drops) | avplay-engine, live-controller | P4 | No URLs |
| Android: decoder fallback, radio start, live window = connection | PlayerBridge.java | P0/P1 | Compiled only [NT] |

Memory: a few numbers and one 3 s timer while live TV plays. No buffer was enlarged. One limit: the film check needs the player screen, whose one-second tick drives it.

## 6. Proposals that need approval

1. **Connection limit:** measure it, then skip the film track-table and subtitle reading on accounts with one connection. Cost: no early language names there.
2. **Adaptive resume buffer** (Tizen): 4 s, only on a reopen after repeated rebuffering. Cost: a slower reopen. Measure first.
3. **Reload key:** OK on the current channel in the list reopens it, as a manual remedy for lost or late sound. Cost: a double OK reloads. Today: CH+ and CH−.
4. **Sound measurement:** a development build that records stream information and AVPlay events around a moment when sound disappears.
5. **Android:** audio focus, MPEG-TS keyframe flags. Needs a device.
6. A second stall within one tune, and pausing live TV for long. Needs measurements.

## 7. Test plan

Simulated, done: 11 tests in `tests/unit/playback-reliability.test.mjs` (stuck buffering, silent freeze, missed event, reconnect loop, stalled reconnect, summary, film reopen, limits, early end, pause and hidden).

Simulated, to build (LAN server on the PC with ffmpeg): slow delivery, cut connection, packet loss, segment delay, HLS discontinuity, timestamp jump, audio codec change.

On the TV (nobody has done these for this build):

- A. One steady channel for 60 minutes: picture, sound and lip sync at 0, 15, 30, 45, 60 minutes.
- B. Network unplugged for 10 s, 30 s and 2 min, during live TV and during a film: what returns, and after how long.
- C. Film: 20 pauses, 10 seeks, Home and back; chosen audio and subtitles still right.
- D. 50 zaps; free memory before and after.
- E. A channel that loses sound: which one, when, and whether CH+ and CH− brings it back.
- F. Android: a radio channel and an HEVC channel.

Regression: a paused live channel stays paused; the real end of a film still marks it watched and an episode still offers the next one.

## 8. UE50MU6100 recommendations

Keep the 2 s live buffer (measured). Do not raise it in general: free memory was as low as 135 MB in an earlier run. Keep the single AVPlay player and the 150 MB work floor. Until the connection limit is measured, run no second provider download next to live TV.

## 9. Roadmap

1. Install, tests A–E. 2. Measure the connection limit and the lost sound. 3. Proposals 1–4 as the evidence says. 4. LAN fault server. 5. Android device. 6. webOS and Titan once their engines exist.

## 10. Verification

- Typecheck and compat check: no findings. `build:all`: Tizen release and Android APK built.
- Unit tests: 766 of 766 with `--test-concurrency=3`. The default parallel run failed 2–3 tests: `subtitle-memory` and `subtitles-matching` wait a fixed 40 ms (both pass one at a time), and once an event-loop time limit in `playlist-ui`. They do not use the changed code; the failures look like timing under load, and the suite remains sensitive to it.
- The first version broke an existing test (next-episode prompt after a normal end); the position check was corrected.

## 11. Addendum (2026-12-02): TV measurements and follow-up changes

Measured on the UE50MU6100 with a development build (read-only observer, then one channel with five settings, 2.5 minutes each, one after another):

| Setting | Rebuffers | Total still | First after | Start |
|---|---|---|---|---|
| 2 s | 25 | 52 s | 54 s | 1.6 s |
| 6 s | 6 | 33 s | 31 s | 1.1 s |
| AVPlay default | 2 | 45 s | 61 s | 1.0 s |
| HLS | 1 | 41 s | 108 s | 1.5 s |
| 2 s again (control) | 61 | 59 s | 13 s | 1.0 s |

- This channel advanced at 68-78 % of real time in every setting; three other channels played without a rebuffer for 61-157 s in the same evening. A slow source or route for this channel is likely, not proven. No buffer size makes it smooth.
- Between two rebuffers at 2 s there was often only 0.6-1.5 s of playback.
- Audio track and player state did not change around four viewer marks. Lost sound stays unexplained; the viewer reports that CH+ and CH- bring it back.
- A zap takes about 0.95 s: first data 0.2-0.25 s, prepared at about 0.4 s, first position about 0.5 s later. Buffering itself takes 0.02-0.07 s.

Built after it: a channel with 3 rebuffers in 30 s is reopened once with 6 s and remembered for 7 days per playlist (`src/content/slow-channels.ts`); still slow = a message. OK on the playing channel in the list reopens it. Live TV opens on the last group and channel (`src/content/live-place.ts`). Quick zaps wait 250 ms instead of 400 ms.

Tried and removed: `setVideoStillMode` (keep the last picture while zapping). The viewer reported that zapping closed the whole app; that is the only evidence, no crash log was read. Also removed on request: hiding "Loading" for the first 1.2 s.

Not tested on the TV by a person at the time of writing: network loss, film recovery, 60 minutes of one channel, and the effect of the 6 s buffer in normal use.
