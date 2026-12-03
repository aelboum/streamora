# Samsung streaming audit (UE50MU6100, Tizen 3.0)

Date: 2026-12-03. Audit only. Follows `STREAMING-QUALITY-AUDIT.md` (2026-12-02). Companion documents: `SAMSUNG-AVPLAY-ANALYSIS.md`, `SAMSUNG-STREAMING-BENCHMARKS.md`, `SAMSUNG-STREAMING-BUGS.md`, `SAMSUNG-STREAMING-OPTIMIZATION-PLAN.md`.

## 1. Executive summary

- **Revision 2 (same day):** the shared recording session was built and installed after the first version; its code and the recording measurements are included here. No defect of the first version has been fixed.
- 16 confirmed findings (one of them, SB-16, is a test gap), 16 suspicions that need a person at the TV. "Confirmed" means shown by code, simulation or TV log; only SB-01, SB-03 and SB-09 have TV log evidence of any kind.
- **Most important:** a stopped player keeps reacting to the next one (SB-01). A TV log of 28 November shows the double reaction; simulation shows it can stop a paused channel or restart a film over live TV. The known path is a reminder answered with Watch, so it explains **rare** faults, not everyday buffering.
- Film playback is less protected than live: no reopen on a stalled prepare, loading continues while hidden, a slow start seek begins at 0.
- **Lost and late sound stay unexplained.** The app has no signal for either.
- The measured slow channel is delivered at 68–78 % of real time. No client change makes it smooth.
- Zap time is about 1.0 s, of which 0.54 s is fixed in AVPlay: little is left to gain.
- No improvement is proven until tested on the TV.

## 2. Architecture

Screens (player, preview, guide video, film player, recording player) each own a controller (`live-controller`, `vod-controller`); all share one engine (`avplay-engine`). `playlist-service.resolvePlayback` builds the URL. `media-probe`, subtitles and the uncommitted recorder open extra HTTP connections. Networking, demuxing, synchronisation and decoding belong to AVPlay.

With one allowed connection, a recorded channel is played from the recorder's own session address (`recorder.session`, `live-screens.sourceOf`, `player-screen.follow`); other streams ask first (`router.setPushGuard`).

## 3. Confirmed defects

SB-01 P0; SB-02, SB-03, SB-04, SB-09 P1; SB-05, SB-06, SB-07, SB-08, SB-11, SB-16 P2; SB-10, SB-12, SB-13, SB-14, SB-15 P3.

## 4. Suspected, physical validation needed

SH-01 connection limit, SH-02 sound loss, SH-03 sound delay, SH-04 buffer below the documented minimum, SH-05 restore, SH-06 screensaver, SH-07 network event, SH-08/09 start seek, SH-10 live beside recording, SH-11 1.7 s pause, SH-12 HLS against TS, SH-13 session lifetime, SH-14 second device, SH-15 numbering, SH-16 recording while hidden. SH-01 is shown for recording, SH-10 is explained by it.

## 5. Performance bottlenecks

AVPlay's fixed 0.54 s; 10–11 s until a dead channel fails; film start p90 up to 7.4 s (network/container); USB writes blocking about 0.23 s each while recording; slow delivery by the provider.

## 6. AVPlay lifecycle

Sound for a single controller: sessions, generations, serialised seeks. Weak with more than one controller, when hidden, and where AVPlay refuses a call. See `SAMSUNG-AVPLAY-ANALYSIS.md`.

## 7. Audio / video

No app code touches timing; no audio clock is available. Remedies today: OK-OK (reload). Black screen: one confirmed app cause (SB-11); the earlier guide cause is fixed.

## 8. Buffering and network

Watchdogs: 15 s open, 3 s prepare stall (live), 20 s buffering, 12 s freeze (live), 30 s (film), retries 2/5/10 s (live), 2/5 s (film). Gaps: SB-03, SB-04, SB-08. `setTimeoutForBuffering` (documented default 20 s) equals the app's 20 s limit; their interaction is untested. No format fallback.

## 9. Memory and CPU

Existing protections are intact and must stay. Free memory is often 135–270 MB; the app stopped responding at about 120 MB once. Larger buffers cost memory outside the JS heap that the app cannot see. No leak was found by reading; SB-01 keeps a covered player and its channel index alive. The prompt's 1.3 GB total was not verified.

## 10. Roadmap, 11. Test matrix, 12. Files

`SAMSUNG-STREAMING-OPTIMIZATION-PLAN.md` sections 1, 3 and 4.

## Method and limits

Read: engine, controllers, player/preview/guide/film/recording screens, router, lifecycle, Tizen platform, config, recorder; tests only where needed. Analysed: 9 days of development logs. Simulated: 9 controller and 5 engine scenarios with the real modules and a fake clock/AVPlay; scripts stayed outside the repository. Not audited: Android, the relay Worker, EPG and AI code, guide and search rendering. Recorder code was read, not tested further. Sources: [Samsung AVPlay reference](https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplay-api.html), [using AVPlay](https://developer.samsung.com/smarttv/develop/guides/multimedia/media-playback/using-avplay.html).
