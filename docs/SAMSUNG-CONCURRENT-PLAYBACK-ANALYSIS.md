# Samsung concurrent playback analysis (S8, UE50MU6100, Tizen 3.0)

Date: 2026-12-03. Audit only. Evidence tags as in `SAMSUNG-RECORDING-AUDIT.md`. [DOC] pages were fetched and partly truncated; the seamless-playback guide returned no text.

## 1. What Samsung documents

| Question | Documented | Verdict for this TV |
|---|---|---|
| AVPlay records to a file | no such method in the method list read (the last about 1,300 characters of the page were not read) | no documented way |
| Recording (PVR) for web apps | no entry in the product API list read | none found; TVWindow and tvchannel pages on another host not checked |
| Several AVPlay objects | `avplaystore.getPlayer()`, since 2.3: "can be used for parallel pre-buffering. Up to 4 player instances can exist simultaneously" | existence may be possible; **playing together is not promised** |
| Quota | QUOTA_EXCEEDED_ERR on memory or more than 4 | untested |
| `video` element with AVPlay | "cannot play content simultaneously" | no |
| Video mixer | `USE_VIDEOMIXER` "on B2B product only" | not for this TV |
| Multiview | `IN_APP_MULTIVIEW` "since Tizen version 7.0" | not on 3.0 |
| Number of decoders, 2017 models | not stated | unknown |
| Hidden app | "JavaScript execution is paused" | no background recording by documented means |
| Background support | FAQ summary: attribute must stay `disable` | do not change |

## 2. Is a second AVPlay needed? No

A recording needs bytes, not pictures. The app downloads HLS segments by XHR, so it uses no decoder. A second AVPlay would not help: it has no file output. Decoder limits therefore do **not** decide this feature; connection count, bandwidth, JS time and USB speed do.

A second AVPlay would matter only for picture-in-picture or faster zaps. The app never uses `avplaystore` [CODE]; the one-player rule stays.

## 3. Measured concurrency [TV, one run each]

| Case | Result |
|---|---|
| HLS recording, 12 zaps of ~29 s, 30 min | 182 segments, 0 lost; zap 0.95–1.6 s; free memory at the zaps 279–299 MB, lowest in the run 235 MB |
| TS watched + recording, same / other channel | watched stream ended ~24 s after the start; recording complete |
| TS watched + downloads, no USB | ended ~20 s after the start |
| TS watched + USB writing, no downloads | no drop |
| HLS watched + recording, two sessions | stood still after ~30 s |
| HLS watched + recording, one shared session | 0 standstill in 129 s, twice; 0 missing |
| Two plain TS streams | the recording ended when the second opened |
| Account | max 1; active never above 1 |

The USB-only run shows that writing alone is not the cause. The zap run shows the TV can do both for 29 s at a time; longer is unproven because the account ends it. An account with 2 connections is the only clean test.

## 4. Resources

| Resource | Known | Unknown |
|---|---|---|
| Decoder | one used | whether a second could play |
| RAM | 235 MB lowest while recording; floors 150/120 MB; one 10 s segment in memory (about 3 MB at 2.5 Mbit/s) plus base64 strings | decoder memory; hours of use |
| CPU / JS | 26 % of time writing; 0.23 s blocks; about 1.7 s pause every 12 min (SH-11) | effect with a second live stream over 30 min |
| Network | sum of both bitrates | Wi-Fi limit; provider limit per address |
| USB | about 9 Mbit/s write | reading a recording at the same time |

## 5. Can one account become two sessions?

No. The provider counts streams on its side. Sharing works only for the same channel on the same session address. Alternating quickly between two channels, or extra proxies or addresses, would be a way around the subscription and is not proposed.

## 6. Verdict

- Two AVPlay players playing at once: **not documented, not tested, not needed.**
- Background recording inside the app, over other screens: **works** [TV].
- Recording while the app is hidden or the TV is in standby: **standby: frozen after a short while [TV]; hidden: documented as paused, untested.**
- Record one channel and watch another: **1 connection: no. 2 or more: plausible, must be tested.**

Sources: [AVPlay](https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplay-api.html), [AVPlayStore](https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplaystore-api.html), [Multimedia FAQ](https://developer.samsung.com/smarttv/develop/faq/multimedia.html), [Other features FAQ](https://developer.samsung.com/smarttv/develop/faq/other-features.html), [Multitasking](https://developer.samsung.com/smarttv/develop/guides/fundamentals/multitasking.html), [2017 video specifications](https://developer.samsung.com/smarttv/develop/specifications/media-specifications/2017-tv-video-specifications.html), [API overview](https://developer.samsung.com/smarttv/develop/api-references/overview.html), [Filesystem](https://developer.samsung.com/smarttv/develop/api-references/tizen-web-device-api-references/filesystem-api.html).
