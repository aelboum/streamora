# Samsung streaming: defects and suspected defects

Date: 2026-12-03. Audit only: no source, playback behaviour, TV or service was changed.
Code read: working tree of `feat/recording` on top of `f1fd09a` (recording is uncommitted). Line numbers refer to that tree.
**Revision 2 (same day):** re-checked after the shared recording session was built and after the recording measurements on the TV. `src/player/` is identical to `f1fd09a`, so SB-01 to SB-12 stand; SB-13 to SB-16 and SH-13 to SH-16 are new; SH-01, SH-10 and SH-12 have new evidence. Revision 2 is by reading; no new simulation was run.
**Revision 3 (same day):** the hold and catch-up filling (former SB-17 and SB-18) were built, tried on the TV and removed on the owner's decision; zapping asks again. SB-01, SB-02, SB-05, SB-10 and SB-11 are fixed in code (`controller-isolation.test.mjs`), not confirmed on the TV.

**Evidence:** [TV] log from the UE50MU6100 · [SIM] run in this audit against the real modules with a fake clock/engine (scripts outside the repository) · [CODE] read · [DOC] Samsung AVPlay reference · [HYP] hypothesis. Nobody looked at a TV for this audit.

**Severity** = effect on the viewer. **Priority** = order of work (P0 first).

## A. Confirmed defects

### SB-01 A stopped player still reacts to the next player (High, P0)
- **Where:** `live-controller.ts` `start` 352, `stop` 461, `onEngine` 292; `vod-controller.ts` `start` 296, `stop` 389, `onEngine` 199; `player-screen.ts` `onHide` 377; `vod-player-screen.ts` `onHide` 938, `tick` 839; path: `bootstrap.ts` `checkReminders` (Watch does `router.push('live-tv')`).
- **Explanation:** all controllers share one engine. `stop()` does not unsubscribe, only `destroy()` does. `onEngine` takes `my = gen` when the event arrives, so its generation check cannot reject another player's events. The router keeps a hidden player alive when a screen is pushed over it. Pushing from a reminder does exactly that.
- **Evidence:** [TV] 2026-11-28: reminder due; live TV opened; then two `live: playing` lines 1 ms apart, one with `startupMs` 4,406,251 (an old tune) and one with 996. That proves the double reaction, not its consequences. [SIM] S1: the stale controller becomes `playing` without a channel and, while the visible channel is paused, calls `engine.stop()` after its 12 s freeze check. [SIM] S2: one live drop makes a stopped film reload itself: `load:film`, then the live reload. [CODE] the hidden film screen keeps its 1 s tick and may save progress with the other title's position.
- **Reproduce:** set a reminder, play a film, choose Watch when it is due, let live TV play; pause live for 15 s, or interrupt the network.
- **Solution:** unsubscribe in `stop()` and subscribe in `start()`; ignore engine events while idle; stop the film screen's tick while hidden.
- **Risk:** low; suspend/restore and `playNext` must stay subscribed.
- **Regression tests:** S1 and S2 as unit tests; preview to player to preview; film next episode; live and film suspend/restore.

### SB-02 A film hidden while it loads keeps loading and can time out (Medium, P1)
- **Where:** `vod-controller.ts` `suspend` 401, `start` 311–328, `restore` 408.
- **Explanation:** the 15 s watchdog keeps running and a late `resolve` still calls `engine.load`. AVPlay accepts `suspend` only in READY, PLAYING or PAUSED [DOC]; the refusal is swallowed (`avplay-engine.ts` 477).
- **Evidence:** [SIM] S3: `load` after `suspend`; phase `error` after 15 s hidden; restore does not recover.
- **Reproduce:** open a film, press Home within a second, wait 20 s, return.
- **Solution:** while loading, treat hidden as release (stop, remember the position) and reopen on visible, as live does.
- **Risk:** medium: an extra reopen; resume position must be kept.
- **Tests:** hidden before resolve, during prepare, during a reconnect wait, while paused.

### SB-03 A stalled prepare is retried for live TV but not for films (Medium, P1)
- **Where:** `vod-controller.ts` `start` 310–325; compare `live-controller.ts` `open` 372–390.
- **Explanation:** AVPlay sometimes never answers `prepareAsync` although data arrives. Live reopens after 3 s. A film waits 15 s and ends in an error; `reconnect` 163 refuses before a first picture.
- **Evidence:** [TV] 5 of 76 live opens of synthetic TS before the fix, 0 of 65 after (`STAGE-5.1-REPORT.md`). [TV] one film error at 15,100 ms (2026-11-25; cause not shown). [SIM] S6: one load, then `timeout`. How often it hits films is **unknown**.
- **Reproduce:** fake engine: buffering 0 and 100, no prepare answer. On the TV: 50 film opens.
- **Solution:** one reopen, armed by the first buffering report; a longer wait than live, based on measurement (film start p90 is 2.9–7.4 s).
- **Risk:** medium: a slow but healthy film could be reopened; limit to once.
- **Tests:** once only; never without data; never after a picture; start position kept.

### SB-04 A picture that freezes at once is never noticed (Medium, P1)
- **Where:** `live-controller.ts` `poll` 227–251, `restartPoll` 253, `moved`.
- **Explanation:** the freeze check needs a position change between two 3 s polls. A stream that stops in the first 3 s without a report never sets `moved`.
- **Evidence:** [SIM] S5: still `playing` after 120 s.
- **Reproduce:** LAN server that sends about 1 s of TS and then keeps the socket open.
- **Solution:** count the engine's first position report as movement when the position is above zero, with a longer limit (for example 20 s).
- **Risk:** medium: a source whose position stands still while it plays would reconnect.
- **Tests:** frozen at once; position always 0; radio; paused.

### SB-05 Playback can start while the app is hidden (Medium, P2)
- **Where:** `player-screen.ts` 364–367 (`online` has no visibility check), number entry `onCommit`; `live-controller.ts` `start` 344 and `restore` 481.
- **Explanation:** `start` does not look at `suspended`. An online event, or a number typed just before Home (2 s timer), tunes while hidden; `restore` then tunes again.
- **Evidence:** [SIM] S4: load while hidden, second load on restore. Whether the TV runs timers and fires `online` while hidden is [HYP].
- **Solution:** while suspended, `start` only remembers the channel.
- **Risk:** low. **Tests:** online while hidden, number entry then hidden, restore loads once.

### SB-06 Error names are mapped incorrectly (Medium, P2)
- **Where:** `avplay-engine.ts` `errorCode` 101–110.
- **Explanation / evidence:** [SIM] `PLAYER_ERROR_NOT_SUPPORTED_FILE`, `INVALID_URI`, `NO_SUCH_FILE`, `SEEK_FAILED` and prepare's `NotSupportedError` all become `unknown`. [DOC] lists these names (read through an extract). Effects: the viewer gets a vague message; a live channel retries up to three times after a picture; a failed seek can end the film instead of reporting `seek-failed`.
- **Reproduce:** fake AVPlay, `onerror(name)`.
- **Solution:** explicit table; `SEEK_FAILED` becomes `seek-failed`; NOT_SUPPORTED becomes `format`.
- **Risk:** low; check which names this TV really sends. **Tests:** one row per name.

### SB-07 A refused pause or resume is shown as done (Low, P2)
- **Where:** `avplay-engine.ts` `pause` / `resume` 399–404; `togglePause` in `live-controller.ts` 446 and `vod-controller.ts` 376.
- **Explanation:** exceptions are swallowed; controllers set their phase regardless. [DOC] AVPlay refuses calls during an asynchronous operation such as a seek.
- **Evidence:** [SIM] pause refused: AVPlay stays PLAYING. Controllers set `paused` unconditionally [CODE]. A refused live resume is repaired by a reconnect after 12 s [SIM S12].
- **Solution:** return success or failure, or read `getState()`.
- **Risk:** low. **Tests:** pause during a seek; resume refused.

### SB-08 One failed seek switches off film recovery (Medium, P2)
- **Where:** `vod-controller.ts` `seek-failed` 231–236, `reconnect` 163; `avplay-engine.ts` `seekBroken`.
- **Explanation:** `seekable` is false for the rest of the title, and `reconnect` requires it. Deliberate for files without a seek index, but it also covers a single slow answer.
- **Evidence:** [SIM] S11: a connection error then ends playback.
- **Solution:** separate "no seek index" (permanent) from "one seek failed"; after a drop allow one reopen at the last position.
- **Risk:** medium: the reopen may begin at 0; see SB-09. **Tests:** both kinds; position kept.

### SB-09 A slow start seek restarts the film at the beginning (Medium, P1)
- **Where:** `avplay-engine.ts` `load` 365–389 (5 s limit); `vod-controller.ts` `reconnect`; `vod-player-screen.ts` `save` 724.
- **Explanation:** after 5 s playback starts at 0. Seeks that succeed are nearly as slow as the limit. After an automatic reopen the viewer is thrown back to the start, and the periodic save may write the low position over the stored one.
- **Evidence:** [TV] seeks answered at p90 3.1–3.9 s, slowest 5.0 s; 12 `start-at timeout` lines on 24 and 28 November and 1 December (files without a seek index are among the possible causes). Loss of the saved place is [CODE], not seen: `progress.ts` `save` 92–118 replaces the entry, and below `MIN_RESUME_MS` it deletes it.
- **Solution:** measure, then raise the limit (for example 8 s) within the 15 s watchdog; do not save a lower position for a short time after a failed start.
- **Risk:** a file without an index waits longer. **Tests:** answer at 4.9 s, 6 s, never; saved position unchanged.

### SB-10 Time in the background counts as watching (Low, P3)
- **Where:** `live-controller.ts` `summary` 187–196, `suspend` 471.
- **Evidence:** [SIM] S10: 1 s of watching plus hidden time cleared the "slow channel" mark. Paused time counts as well [CODE]. Diagnostics are distorted too.
- **Solution:** end the summary in `suspend`; subtract pauses. **Risk:** low. **Tests:** hidden, paused, real 10 minutes.

### SB-11 Returning to a covered player shows nothing (Medium, P2)
- **Where:** `player-screen.ts` `onShow` 376, `onHide` 377; `vod-player-screen.ts` 937–938.
- **Explanation:** hiding stops playback, showing only makes the page transparent. After a reminder and Back the player is idle: black, no message; in a film OK does nothing (phase `idle`) [CODE].
- **Reproduce:** path of SB-01, then Back twice.
- **Solution:** tune again / reopen at the position, or close the covered player before the push.
- **Risk:** low. **Tests:** push over the player and pop, live and film.

### SB-12 Failing teardown is invisible in release (Low, P3)
- **Where:** `avplay-engine.ts` `teardown` 214–228, `suspend` 477.
- **Explanation:** `stopThrew` / `closeThrew` are debug lines only; a refused suspend leaves no trace. In the analysed logs no close failure appears [TV], so this is a diagnosis gap, not an observed fault.
- **Solution:** one warning with the state name. **Risk:** none. **Tests:** throwing fake.

### SB-13 The recording guard opens when the recording is stopping (Low, P3)
- **Where:** `bootstrap.ts` `link.busy` (counts only `starting` and `recording`), `link.ask`; `recorder.ts` `stop`.
- **Explanation:** "Stop and continue" opens the new stream at once, while a USB write may still be finishing. The download is aborted first, so two streams overlap only for as long as the provider keeps the old one registered.
- **Evidence:** [CODE]. No failure seen. **Reproduce:** record, CH+, stop; watch for a refused first open.
- **Solution:** wait for `idle` (at most about 2 s) before continuing, only if the TV shows refusals.
- **Risk:** slower switch. **Tests:** run() called once, after idle or the limit.

### SB-14 An extra reload after a pause during a recording (Low, P3)
- **Where:** `player-screen.ts` `follow`, `used`.
- **Explanation:** `used` records what the screen intended, not what the controller opened. A session renewed while paused is skipped; if the controller then reconnects by itself it already uses the new session, yet the next recorder report reloads once more.
- **Evidence:** [CODE]. **Reproduce:** fake recorder, pause, new session, automatic reconnect, resume.
- **Solution:** set `used` where the URL is resolved (`live-screens.ts` `sourceOf`).
- **Risk:** low. **Tests:** pause + renewal + reconnect gives one load.

### SB-15 The preview stays dark after "Keep recording" or after a recording ends (Low, P3)
- **Where:** `live-tv-screen.ts` `play` 434 (`preview.stop()` before the refused push); `live-preview.ts` `show` (`blocked` is evaluated only there).
- **Explanation:** nothing calls `show` again until the focus moves. 
- **Evidence:** [CODE]. **Reproduce:** record, Back, OK on another channel, Keep recording.
- **Solution:** after a refused push, and when the recorder becomes idle, refresh the preview.
- **Risk:** low. **Tests:** both cases.

### SB-16 The connection guard has no automated test (Medium, P2)
- **Where:** `bootstrap.ts` `single`, `link.busy`, `router.setPushGuard`, `recBusy`.
- **Explanation:** the tests use fakes for the link. The limit lookup (account record, then last status, 0 or unknown = one), the film guard and the speed test rule run only in the app. A panel that reports 0 for "unlimited" is treated as one connection.
- **Evidence:** [CODE] `tests/unit/recorder.test.mjs`. This is a test gap, not an observed fault.
- **Reproduce:** not applicable. **Solution:** move the rule to its own module and test it.
- **Risk:** none for playback. **Tests:** 1, 2, 0, unknown; film, catch-up, recorded channel, other playlist.

## B. Suspected: needs a person at the TV

| ID | Suspicion | Basis | Sev / Prio | Check | Possible solution and its risk | Regression |
|---|---|---|---|---|---|---|
| SH-01 | A second provider connection causes drops | **Mechanism shown for recording** [TV 2026-12-03, one run each, one channel]: account limit 1; live TS beside separately fetched HLS ended after about 24 s, downloads alone (no USB writing) after about 20 s, USB writing alone caused no drop. For film track tables and subtitles still [HYP]: 8 drops while a test read films beside live | High / P0 | Same film or channel 10 min with and without the second download, 3 times | No extra reads on one-connection accounts; costs language names | probe off/on |
| SH-02 | Sound disappears, picture goes on | Viewer report; track and player state unchanged around 4 marks [TV]; CH+ CH− helps | High / P1 | Note channel, time, codec; OK-OK | Manual reload exists; automatic detection has no known signal | reload key |
| SH-03 | Sound late or drifting | No app code sets timing [CODE] | Medium / P2 | Phone video of lip sync at 0/15/30/60 min | None in the app known; do not add a delay | – |
| SH-04 | 2 s buffer below the documented minimum | [DOC] extract: at least 4 s; the TV accepted 2 s and zapping became faster [TV]. What AVPlay really uses is unknown | Medium / P2 | 2/4/6 s, interleaved, 3 runs, 3 channels | 4 s: slower zap (cost to measure) | buffer option |
| SH-05 | `restore()` after Home fails or ignores pause | Return state not documented [DOC] | High / P1 | Home 10 s/2 min/10 min, playing and paused | Reopen at position if restore fails; loses a few seconds | suspend/restore |
| SH-06 | Screensaver or sleep during long playback | No screensaver call in `src` [CODE] | Medium / P2 | 3 h untouched, also paused | Standard AppCommon call if needed; must be undone on stop | lifecycle |
| SH-07 | TV network event does not arrive | Only `window.online/offline` is used (`common.ts` `listenNetwork`) | Medium / P2 | Cable out 10 s / 2 min | Platform network listener after API check | online retry |
| SH-08 | Position arrives before `play()` during a start seek | [SIM] the engine then reports `playing` while AVPlay is READY, which cancels the watchdog; whether this TV reports it is unknown | Medium / P2 | Dev trace | Ignore positions until `play()`; low risk | start-at |
| SH-09 | Late seek answer moves the film after the 5 s give-up | [CODE] late callback is ignored, the seek itself is not | Low / P3 | Slow seek on TV | With SB-09 | start-at |
| SH-10 | Live stands still beside a recording | **Explained by SH-01**; a shared session had no standstill in 129 s, live first and recording first [TV, dev probe]. The release code with it is installed but **not yet tested by a person** | High / P1 | 30 min live beside recording, 3 channels | Shared session (built, uncommitted) | recorder, player |
| SH-11 | About 1.7 s JS pause every 12 min | Seen during the 30 min recording [TV] | Low / P3 | Trace with timers off | Find owner first | – |
| SH-12 | HLS is steadier than TS | One channel, 2.5 min: 1 against 25 rebuffers [TV]; still 41 s of standstill. HLS alone and TS alone: no standstill in 140 s on another channel [TV 2026-12-03] | Medium / P2 | Repeat on 5 channels | Per-channel format; zap time and codecs may differ | resolve format |
| SH-13 | The session address expires or changes during a long recording | Stable for about 2 min only [TV]; renewal exists and is unit tested | High / P1 | 60 min recording; count "record: new session" lines | Already renewed after 3 list failures or 30 s without data; each renewal reloads live once | renewal test |
| SH-14 | Another device on the same account and the recorder take the connection from each other | Renewal asks for a new session after 30 s without data, with no limit on the number [CODE] | Medium / P2 | Record, then start a stream on a phone | Stop after a few renewals with a clear message; may end a recording that would have recovered | renewal limit |
| SH-15 | After a renewal the list counts from another number; the missing count is then wrong | `recorder.ts` `turn` assumes the same numbering when numbers rise [CODE] | Low / P3 | Compare missing count and file after a renewal | Reset numbering after a renewal; may repeat or lose one piece | renewal, numbering |
| SH-16 | Recording stops while the app is hidden | The recorder has no lifecycle handling; standby: the app was frozen for 8 min and 94 s (owner confirmed standby) without a hidden event; the recordings ended with `connection` on waking, the files were kept [TV 2026-12-03]; Home is untested | Medium / P1 | Home 1, 5, 20 min during a recording | Show the result honestly, or stop on hidden | lifecycle |
