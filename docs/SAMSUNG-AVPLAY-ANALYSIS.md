# Samsung AVPlay analysis (Tizen 3.0, UE50MU6100)

Date: 2026-12-03. Audit only. Evidence tags and SB/SH numbers as in `SAMSUNG-STREAMING-BUGS.md`.
Documentation: Samsung AVPlay reference, read on this date. Its later part was available only as an extract, and it gives **no version per method** (except `setVideoStillMode`); availability on Tizen 3.0 must therefore come from the TV.

## 1. Lifecycle in the app

```
screen -> controller.start -> engine.stop -> teardown: stop, close
       -> resolve URL (async) -> engine.load: teardown, session++, open, setListener,
          setDisplayRect, setBufferingParam, [USER_AGENT], prepareAsync
       -> prepared -> [seekTo start, 5 s limit] -> play, subtitles silent, promise resolved
       -> oncurrentplaytime > 0 -> 'playing' (once per load)
stop    -> session++, teardown          Home (live) -> stop, reopen on return
destroy -> session++, teardown          Home (film) -> suspend / restore
```

## 2. State management

- **Good:** the session number is checked in every callback; stop/close are safe in any state; load clears seek state; seeks are serialised.
- **Engine state `st` is not AVPlay's state:** it stays `opening` until the first position, `playing` is set without `getState()`, and a refused pause changes nothing (SB-07).
- **Order:** `load` runs `teardown()` before `session++`. A callback fired synchronously inside `stop()` would still count as current. Controllers call `stop()` first, so no effect today [CODE].
- **Promise:** `load` never settles when `stop()` comes first [SIM]. Harmless now; nothing awaits it.
- **Double failure:** `fail` does not raise the generation. Two failure reports for one open could count two attempts. The engine's settled/session guards make this unlikely; not reproduced.

## 3. Races

| Race | Handled | Remark |
|---|---|---|
| Late prepare of an old channel | yes | session |
| Late URL of an old channel | yes | generation |
| Burst of zaps | yes | 250 ms debounce, first zap immediate |
| Overlapping seeks | yes | queue, 10 s limit |
| Two controllers, one engine | **no** | SB-01 |
| Hidden during loading (film) | **no** | SB-02 |
| Event while hidden | **no** | SB-05 |
| Position before `play()` | **no** | SH-08 |
| Start seek given up, answer later | **partly** | SH-09 |
| Pause during a seek | **no** | SB-07 |

## 4. Unneeded restarts

- **Recording (revision 2):** reloads while recording came from the provider closing the older connection, not from AVPlay (SH-01). With the shared session one reload remains by design when a recording starts, and one per session renewal; SB-14 can add one more.
- Live after Home always reopens (intended: live edge).
- Stall reopen: once per open, needed on this TV.
- Slow-channel reopen: once per tune, only after 3 rebuffers in 30 s.
- `engine.stop()` followed by `load()` runs `teardown` twice for each tune; the second finds state NONE. Cost not measured, expected small.
- Preview to full screen closes and opens the same stream again (about 1 s). Moving the rectangle instead would avoid it, but needs a controller handover: larger change, not proposed before SB-01.

## 5. API table

| Call | Used | Finding |
|---|---|---|
| `open/prepareAsync/play/stop/close` | yes | works on the TV |
| `setBufferingParam` | 2 s (6 s slow) | [DOC] minimum 4 s, IDLE only; 2 s accepted on the TV; SH-04 |
| `setTimeoutForBuffering` | no | [DOC] default 20 s: same as `BUFFER_STUCK_MS`, so both may act together; measure before use |
| `setStreamingProperty` | USER_AGENT only | effect on this TV unverified |
| `seekTo` | yes | other calls refused during it [DOC] |
| `suspend/restore` | film | valid READY/PLAYING/PAUSED [DOC]; return state undocumented; SH-05 |
| `restoreAsync` | no | version unknown; do not assume it exists |
| `setVideoStillMode` | **never** | [DOC] since 4.0; the viewer saw the app close with it. Fits a missing API on Tizen 3.0, not proven |
| `getCurrentStreamInfo/getTotalTrackInfo` | yes | first 32 tracks; no audio clock |
| `setSelectTrack`, `setSilentSubtitle` | yes | works; may throw during a seek |
| `setSpeed`, `setDisplayMethod` | no | not needed |

`avplay` is called only in `avplay-engine.ts` and `compat-check` enforces this. No ES2015 library extras are used.

## 6. Audio, video, decoder

The app sets no timestamps and receives no audio clock. It cannot detect lost or late sound (SH-02, SH-03). Hardware decides codec support; unsupported files are reported badly (SB-06). AVPlay reports "mpeg" for both AAC and MPEG audio.

## 7. HLS and MPEG-TS

Live format comes from the playlist (`liveFormat`); there is no fallback to the other format after a failure. HLS segments of the measured provider are 10 s. AVPlay does not expose segment errors. A fallback is an option (plan item 10), not a defect.
