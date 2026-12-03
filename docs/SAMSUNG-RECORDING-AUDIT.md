# Samsung recording audit (S8, UE50MU6100, Tizen 3.0)

Date: 2026-12-03. Audit only: no code, TV, recording, playlist or service was changed; no new TV run. Companions: `SAMSUNG-CONCURRENT-PLAYBACK-ANALYSIS.md`, `SAMSUNG-RECORDING-ARCHITECTURE-RECOMMENDATION.md`, `SAMSUNG-STREAMING-*.md`.

**Evidence:** [TV] development log of the UE50MU6100 (2026-12-02/03) · [CODE] read · [DOC] Samsung page read on this date · [HYP] assumption, not verified. TV runs are one run each on one account and few channels unless stated.

## 1. Answer

- **The TV can download and write one channel while it plays others.** In a 30 min run with 12 zaps of about 29 s the recording lost 0 of 182 segments [TV].
- **The tested account cannot.** It allows 1 connection. The recording goes on, but the watched stream ends about 20–24 s after the recorder starts beside it (TS), or stands still after about 30 s (HLS) [TV]. The 12 zaps were too short to show this.
- So uninterrupted recording **and** lasting zapping is blocked by the subscription, not by a proven TV limit. With 2 or more connections it is plausible but **untested**.

## 2. Version

One version: zapping, film and catch-up ask first ("Keep recording" / "Stop recording"). A variant that paused the recording while another channel played and filled the gap from catch-up was tried on the TV and removed on the owner's decision (2026-12-03).

TV run of that variant (development build, one run): gap of 27 s, filling failed completely; about 8 s until the picture returned; the other channel was watched for 21 s at most, which is shorter than the 20–24 s cut, so it proves nothing. 30 of 582 channels have catch-up.

## 3. Implementation

`player-screen.record` -> `recorder.start` -> USB check -> HLS address -> media list -> file -> loop: list, new segments (XHR, whole segment in memory), append to one `.ts`. Recorder lives in the app, not in a screen. Base64 writes of 262,143 bytes; a stream is opened and closed per segment; new part before 4 GB; maximum 4 h; stops on write error, three low-memory readings, 90 s without data. Session address shared with the player on one-connection accounts. Xtream channels only; adult channels, encrypted or non-TS segments refused.

## 4. Interruption and recovery

| Event | Behaviour | Evidence |
|---|---|---|
| Failed segment | one retry, then counted missing | [CODE] tests |
| List fails 3 times, or 30 s no data | new session; live reloads once | [CODE] tests, not on TV |
| 90 s no data | ends, file kept | [CODE] tests |
| Stick pulled or full | ends, file kept; at most one piece lost by design | [CODE]; pull not tested on TV |
| Home / source change | JS is paused when hidden [DOC]; `background-support` is `disable` in config.xml; no lifecycle handling in the recorder | Home untested |
| Standby | continues briefly, then the app is frozen; on waking the recording ends with `connection`; the file is kept | [TV] twice, standby confirmed by the owner; no hidden event in the log |
| Crash, power loss | finished segments expected to remain | [HYP] |
| Low memory | ends after 3 readings | [CODE] |
| Provider restarts numbering | continues at the live edge | [CODE] |

## 5. Storage and writing

- Writes: 4.1–5.5 Mbit/s with btoa, about 9 Mbit/s with the table encoder; 0.23 s blocking per piece; 26 % of the time at 2.54 Mbit/s [TV]. One 1 MB write took up to 2.6 s: keep 256 KB pieces.
- A channel of 6–8 Mbit/s would need most of that budget: likely unusable [HYP], measure first.
- 551 MB per 30 min at 2.54 Mbit/s. Free space cannot be read. FAT32 limit 4 GB handled by parts [CODE], not tested at that size.
- [DOC] gives no USB write or file size limit. The filesystem page names an `externalstorage` privilege; the app has `filesystem.read/write` and works [TV].
- AVPlay plays the file [TV]; a file that is still growing stops at its size at opening.

## 6. Findings

Severity/priority as in `SAMSUNG-STREAMING-BUGS.md`. All implementation needs approval.

**RC-01 One connection blocks the objective (High, P0).** Where: provider; `bootstrap.ts` `single`. Evidence [TV] section 1. Reproduce: record, watch another channel 60 s. Solution: two connections, or architecture A. Risk: none. Tests: T1–T3 below.

**RC-02, RC-03, RC-04** concerned the removed variant and are closed.

**RC-05 Recorder has no lifecycle handling (Medium, P1).** Where: `recorder.ts`, `bootstrap.ts`. After hidden time the session may be dead and the gap is found only from sequence numbers. Evidence [CODE]+[DOC]; effect untested (SH-16). Solution: after measurement, stop or renew on return with a clear message. Risk: ending a recording that would have survived. Tests: hidden/visible.

**RC-06 High-bitrate channels may exceed the write speed (Medium, P1).** Where: `tizen-record-drive.ts` `append`. Evidence: [TV] speeds above, [HYP] for such channels. Reproduce: record a 6–8 Mbit/s channel 10 min. Solution: warn or stop when falling behind. Risk: false warnings. Tests: slow fake drive.

**RC-07 Recording start uses its own request before the shared session (Low, P3).** One reload at the start by design. Evidence [TV]/[CODE]. Solution: none proposed. Risk: -. Tests: one load only.

## 7. Physical tests required

| # | Test | Accept |
|---|---|---|
| T1 | Record + same channel, 30 min, 3 channels | one reload, 0 missing, file plays |
| T2 | Account with 2+ connections: record A, zap 30 times for 2 min | 0 missing, every picture within 2.5 s, no drop, free memory ≥ 150 MB |
| T3 | Same, B watched 30 min | 0 missing, ≤ 1 rebuffer per 10 min |
| T4 | Record 6–8 Mbit/s | not behind by more than 2 segments |
| T5 | Home 1/5/20 min; standby; Picture Off | result recorded |
| T6 | Network out 10 s / 2 min; stick pulled; stick full | file before the event plays |
| T7 | 4 GB part change | both parts play, 0 missing |
| T8 | Play an older USB recording while recording | 0 missing, no freeze |
