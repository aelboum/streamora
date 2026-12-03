# Samsung streaming: benchmarks

Date: 2026-12-03. Computed from existing development logs (`logs/dev-sink`, not in git). No new TV run was made for the audit; section 4 also quotes the owner-approved recording measurements of the same day. The days used different builds, channels and settings: **compare rows with care**; the 23–24 November runs include the old 2 s + synthetic LAN streams and deliberate failures.

## 1. Start times (ms, from the open or tune)

| Day | Live start n / p50 / p90 / max | Prepared p50 / p90 | First data p50 | Prepared to first position p50 |
|---|---|---|---|---|
| 11-23 | 113 / 3,954 / 4,162 / 10,898 | 3,415 / 3,526 | 3,191 | 544 |
| 11-24 | 72 / 3,861 / 4,675 / 10,272 | 3,346 / 3,485 | 3,129 | 543 |
| 11-25 | 190 / 1,067 / 1,418 / 7,309 | 480 / 770 | 259 | 533 |
| 11-26 | 24 / 1,141 / 2,516 / 4,949 | 681 / 1,846 | 435 | 535 |
| 11-28 | 437 / 1,065 / 1,318 / invalid (SB-01) | – | – | – |
| 12-01 | 31 / 1,415 / 1,827 / 5,238 | – | – | – |
| 12-02 | 27 / 1,000 / 1,752 / 2,475 | 444 / 940 | 225 | 537 |

The 0.53–0.55 s between prepared and the first position is constant on every day. It is AVPlay's, not the app's: the app cannot shorten it, only hide it. The 11-28 maximum is a measuring fault caused by SB-01.

| Day | Film start n / p50 / p90 / max | Seek answered n / p50 / p90 / max |
|---|---|---|
| 11-24 | 33 / 1,976 / 6,409 / 8,125 | 42 / 922 / 3,086 / 3,919 |
| 11-25 | 30 / 2,281 / 5,218 / 9,956 | 33 / 3,224 / 3,872 / 4,075 |
| 11-26 | 8 / 1,293 / 2,860 / 2,860 | 4 / 644 / 1,814 / 1,814 |
| 11-28 | 27 / 2,181 / 6,276 / 6,461 | 21 / 1,036 / 3,843 / 5,028 |
| 11-30 | 11 / 1,669 / 3,198 / 4,198 | – |
| 12-01 | 8 / 2,143 / 7,423 / 7,423 | 5 / 565 / 595 / 595 |

## 2. Failures

- Dead live channels: `PLAYER_ERROR_CONNECTION_FAILED` after p50 10.8 s (n = 37) and 10.2 s (n = 26).
- 11-28: 27 film failures `connection` after about 0.6 s (p50 609 ms); cause unknown.
- 11-30: 3 film failures `format` after about 1.3 s.
- Seeks without an answer: 30 (11-24), 1 (11-26), 6 (11-28), 1 (12-01). Start-at timeouts: 6, 4 and 2 (11-24, 11-28, 12-01).
- Live "prepare stalled; reopening": 25 (11-23), 6 (11-24), 1 (11-26).
- `close` never threw in the analysed teardown lines; `stop` neither. The lines exist only in debug builds.
- "Data but never prepared" cannot be counted from the logs: opens abandoned by zapping look the same.

## 3. Buffer test of one slow channel (2026-12-02, 2.5 min each, one run each)

| Setting | Rebuffers | Standing still | Start |
|---|---|---|---|
| 2 s | 25 | 52 s | 1.6 s |
| 6 s | 6 | 33 s | 1.1 s |
| AVPlay default | 2 | 45 s | 1.0 s |
| HLS | 1 | 41 s | 1.5 s |
| 2 s again | 61 | 59 s | 1.0 s |

The control differs by a factor of 2.4 from the first run, so a factor below about 2.5 proves nothing here. The channel advanced at 68–78 % of real time in every setting: no buffer makes it smooth.

Longest watch in a log: 549 s with 6 rebuffers (288 ms in total) and 2 drops. There is **no measurement longer than 10 minutes of undisturbed live viewing**.

## 4. Recording beside playback (2026-12-03, TV)

30 min: 182 segments, 0 lost, 551 MB, 2.54 Mbit/s; write share 26 % of the time; about 0.23 s blocking per piece; lowest free memory 235 MB; 12 zaps at 1.0–1.6 s. Version now on the TV opens and closes the file for every append: **not** measured for 30 min.

### Cause of the reloads while recording (2026-12-03, TV, dev probe, one run each, one channel)

| Case | Result |
|---|---|
| TS alone, HLS alone | no standstill in 140 s |
| TS + recording (same or other channel) | stream ended after about 24 s |
| TS + downloads without USB writing | stream ended after about 20 s |
| TS + USB writing without downloads | no drop |
| HLS + recording, separate sessions | stood still after about 30 s |
| HLS + recording, shared session, live first / recording first | 0 standstill in 129 s, 0 missing segments, both |

Account limit 1 connection. Not proven: longer than about 2 minutes, other channels or providers. Live over the shared session starts about 30 s behind.

## 5. Memory and CPU

- Free memory on the TV: 135–271 MB in Stage 9; lowest value in the 12-02 log 124 MB (several fields share the name, so treat as approximate); the app stopped responding at about 120 MB (Stage 7E).
- Floors: work 150 MB, guide 120 MB (`memory-policy.ts`).
- AVPlay decoder memory is outside the JS heap: not measured. CPU load of the decoder: not measurable from the app.
- Playback itself costs one 3 s timer (live) or one 1 s timer (film).

## 6. Not measured

Lip sync, audio loss rate, real HEVC/AC-3 channels, packet loss, DNS/TLS time, 60 min stability, effect of 6 s in normal use, restore after Home, network loss.
