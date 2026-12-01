# AI-05 plan: AI translation of subtitles, stored on USB (Samsung TV first)

Date: 2026-12-01. **Status:** rev 5. Steps 1–5 are done (measurements and USB results in §3a). Step 6 is
**built and unit-tested** on branch `feat/ai05-translate`. It is not committed. The release build is
installed on the TV for test P3.

Rev 5 adds §8, a plan for translating **embedded** subtitles (the owner's request of 2026-12-01).
P0 was measured on the TV; P1–P3 are built and unit-tested (section 8.7), but not yet on the TV.

Rev 3 proposed translating from the playback position, keeping the translation in memory only.
The owner decided otherwise (2026-12-01); rev 4 follows those decisions.

## 0. Owner decisions (2026-12-01)

| # | Decision |
|---|---|
| D1 | OpenSubtitles permission for translations (derivative subtitles) is confirmed by the owner. |
| D2 | The whole selected subtitle file is translated, not only the part being watched. |
| D3 | The viewer starts a translation explicitly; never automatic. |
| D4 | The target language is the saved subtitle preference, NL by default. |
| D5 | Completed translations are stored on a USB drive connected to the TV, in `USB/EliteStream/Subtitles/`. |
| D6 | An existing translation is reused when the source subtitle is identical (same content hash and target language). |
| D7 | The viewer's own Gemini key is used, through the existing phone pairing / key setup. |
| D8 | No cloud storage of translated subtitle text (no Cloudflare, no remote cache). |
| D9 | Without a USB drive there is no persistent reuse: the app says so and does not write large files to internal storage. |
| D10 | Gemini quotas are respected: no automatic paid model, no billing, no extra keys or projects to get around a quota. |
| D11 | Model (2026-12-01, "b"): Gemini 3.5 Flash-Lite first; on 503 "high demand" the batch goes to Gemini 3.1 Flash-Lite (both free). Never on a 429, and never to a paid model. |

## 1. Goal

Any online subtitle on screen (usually English) can be translated as a whole into the viewer's
language. Timing and cue order stay exactly as the source. The translated file is kept on USB and
reused next time without AI requests.

## 2. Facts

| Fact | Status | Source |
|---|---|---|
| A downloaded subtitle is parsed into cues (start, end, text); the full list is on the TV. Embedded (in-file) subtitles reach the app one line at a time and cannot be translated as a file. | [V] | `src/subtitles/parse.ts`, `engine.ts` |
| 2-hour subtitles measured on the TV: 1,341 and 2,189 cues (94,579 and 151,151 characters). | [V] | S3 TV runs |
| The AI layer uses the viewer's own Gemini key (AI-02 phone pairing). App limits for all AI features together: 8 requests/min, 200/day, 1 at a time, 30 s timeout, prompts ≤ 60,000 characters, answers ≤ 400,000. | [V] | `ai-config.ts` `AI_LIMITS` |
| The app already has the privileges `filesystem.read` and `filesystem.write` (config template). | [V] | `tizen/config.template.xml` |
| `tizen.filesystem` with `wgt-private` (resolve, createFile, openStream 'w'/'r', moveTo, deleteFile, listFiles) works on this TV. | [V] | Stage 3 / probe 2, `tizen-file-store.ts` |
| USB access on Tizen 3.0: `tizen.filesystem.listStorages()` lists external storages (type EXTERNAL, label e.g. `removable_sda1`, state MOUNTED / UNMOUNTED / REMOVED); `addStorageStateChangeListener` reports insert and remove; `resolve(label, …, 'rw')` gives a writable directory. | [U] | Tizen 3.0 Web API (desk knowledge; not tested on this TV) |
| Free space: `tizen.systeminfo.getPropertyValue('STORAGE')` lists storage units (including USB host storage) with available capacity. | [U] | Tizen Web API (desk) |
| `WebCrypto.subtle` is missing on Tizen 3.0, so content hashing needs a JavaScript hash; tweetnacl (already a dependency for pairing) has SHA-512 (`nacl.hash`). | [V] crypto.subtle missing; [D] nacl.hash | `pair-crypto.ts` |
| Gemini limits (RPM, TPM, RPD) depend on the model and the Google project, and are shown in AI Studio. | [U] | to be read by the owner (step 2) |
| Gemini limits apply **per project, not per key**; RPM, TPM (input tokens) and RPD are separate, and exceeding any one gives an error. RPD resets at midnight Pacific time (09:00 NL in winter). Google no longer publishes a free-tier table; the project's own limits are at aistudio.google.com/rate-limit. | [D] | aistudio.google.com/docs/rate-limits, read 2026-12-01 |
| Whether a 429 carries a retry delay is not documented on that page; step 3 records the real answer. | [U] | same |
| Tizen 3.0 has only the old File API (resolve / createDirectory / createFile / openStream 'r' 'w' 'a' 'rw' / moveTo(overwrite) / deleteFile / listFiles); the FileHandle API is Tizen 5.0+. That is the same API the app already uses on `wgt-private`. | [D] | Samsung Filesystem API reference (Since / Deprecated tags) |
| External storage may need the privilege `http://tizen.org/privilege/externalstorage` in addition to `filesystem.read` / `filesystem.write` (both public). The app does not declare it now. The probe runs first without it; if the TV refuses, adding it is a config change for the owner to approve. | [D] | same reference |

## 3. Workflow (owner's order)

1. **Plan update and audit:** this document.
2. **Gemini check:**
   - which model the app uses (its model list comes from the key);
   - the project's real RPM / TPM / RPD for that model, read in AI Studio (Rate limits) by the owner;
   - other use of the same project (AI-08, AI-09, anything else) counts too.
3. **Test-key measurement** (PC, owner's authorised test key; never printed or stored in the repo):
   - translate one real 2,189-cue subtitle (from the S3 run) in batches of 120;
   - record per request: latency, input / output tokens (`usageMetadata`), answer size and validation
     result;
   - judge quality on a sample of 50 lines;
   - this costs about 19 requests on the test key's project.
4. **USB feasibility on the TV** (dev probe build, installed only after the owner's "install" for it):
   - detection and mounted state (`listStorages`, state listener);
   - privileges (are `filesystem.read` / `write` enough for external storage?);
   - path resolution and creating `EliteStream/Subtitles/`;
   - writing, closing and reading back a file of about 150 KB, and timing it;
   - `moveTo` on the USB file system (safe finalisation);
   - free space (`systeminfo` STORAGE);
   - the drive pulled out during a write (with the owner standing by);
   - write errors (full or read-only drive).
5. **Report:** measured performance, request count per film, quota effect, USB results.
6. **Implementation** within this scope (§4), after the report.

## 3a. Measured (step 2 and 3, 2026-12-01)

**Project limits (AI Studio, read by the owner), Gemini 3.5 Flash-Lite:** 15 RPM, 250K TPM, 500 RPD
(28 used that day). Gemini 3.1 Flash-Lite: also 15 RPM, 250K TPM, 500 RPD (12 used that day).
The limits are counted per model, so a fallback model is only for 503 "high demand", never for
a 429: switching model after a quota answer would get around the quota.

**Test-key run (PC, owner's key):**
- **Source:** "Inception" (2010), English, 1,594 cues and 61,525 text characters (1 OpenSubtitles
  download). Target Dutch, batches of 120 cues, paced at 8 requests per minute.
- **Gemini 3.5 Flash-Lite** (the app's first choice) answered **503 UNAVAILABLE "high demand"** for
  every 120-cue batch in two runs. A 20-cue request worked (200, 1.5 s).
- **Gemini 3.1 Flash-Lite** translated the whole file:
  - 15 requests: 14 batches plus 1 retry after a 503. All 1,594 cues passed validation on the first
    valid answer: no missing, extra, reordered or empty cues.
  - **Tokens:** 36,788 input and 45,336 output in total (no thinking tokens). Per batch at most
    2,940 input and about 3,500 output.
  - **Latency:** median 12.1 s, minimum 3.6 s, maximum **88.6 s**. **4 of 15 requests took longer
    than 30 s** (61, 78, 87 and 89 s). Total about 7 minutes.
  - **Quality:** 50 sample pairs were read. The Dutch is natural and correct, names are kept
    (Cobb, Saito, Mal, Fischer) and dialogue dashes are kept. In one cue a source line break was
    merged.
- **Request count per film:** about 1 per 120 cues, so 12–19 for a 1,400–2,200-cue film, plus
  occasional retries.

**USB on the UE50MU6100 (step 4, three dev-build runs, 2026-12-01):**
- **Works:**
  - detection: `listStorages` shows `removable_sda1` EXTERNAL MOUNTED, and the state listener
    reports REMOVED and insert;
  - privileges: `filesystem.read` / `filesystem.write` are enough (`externalstorage` is not needed);
  - path and directory: `/opt/media/USBDriveA1`; `createDirectory('EliteStream/Subtitles')` creates
    nested directories in one call;
  - writing about 150 KB takes about 0.1–0.3 s; append mode works; `moveTo(…, true)` replaces a file
    and removes the `.tmp`; `moveTo(…, false)` onto an existing file is refused ("Overwrite is not
    allowed") and keeps the old file;
  - a read-only resolve refuses writes.
- **Drive pulled out during a write:** `write` throws `IOError: Could not write`, `close` still works
  and the app keeps running.
  - Right after re-insertion, `resolve` failed once (`NotFoundError: PLATFORM ERROR`), so the app must
    retry later.
  - **Files written up to about 30 s before an unsafe pull were not on the drive at all** (write
    cache). After a safe removal (or the TV switched off) the files were there.
- **Free space:** `systeminfo` STORAGE reports the internal numbers for the USB device too, so it is
  not usable. Write errors are handled instead.
- **Tizen 3.0 FileStream and non-ASCII text (also on `wgt-private`, known since Stage 5.2):**
  - **Writing:** each `write()` call writes correct UTF-8 bytes, but the stream position moves by
    *characters*, not bytes. A second `write()` on the same stream overwrites the tail of the first.
    Verified byte for byte on the PC.
  - **Reading** non-ASCII text through `read()` is also wrong (shifted and extended).
  - **Pure ASCII** (`\uXXXX` escapes) round-trips exactly: 259,585 characters.
- **Storage format that follows from this:**
  - the files the app reads back itself (index, part file and translation) are pure ASCII JSON, as the
    catalogue store already does;
  - the finished `.srt` for people and other players is written with **one** `write()` call per
    stream (correct UTF-8, verified on the PC) and is never read back by the app;
  - a translation counts as complete only after a later check finds its files present and valid;
  - the screen advises removing the drive safely.

**Consequences for the design:**
- **Timeout:** AI-05 requests need a longer timeout than the app's 30 s. Proposal: 120 s for this
  task only, with one request at a time.
- **503 "high demand":** this is not a failure. The job pauses with its checkpoint and resumes after
  a back-off. Optionally (owner decision) it tries the other free Flash-Lite model, never a paid one.
- **Output tokens:** with about 3,500 per batch, batches can grow (fewer requests) and stay well
  under the 65,536-token output limit. The adaptive size starts at 120.

## 4. Design (implementation after step 5)

### 4.1 Starting and showing
- **Menu action** (only while an online subtitle in another language is on screen and a Gemini key is
  set up): **"Vertaal volledige ondertiteling naar Nederlands met AI"**. The language name is the
  saved preference, in the interface language.
- **Before starting:** the app checks the USB drive.
  - No drive: "No USB drive: the translation cannot be saved for next time." The viewer can still
    translate for this viewing only; nothing large is written internally.
  - Drive full or read-only: says so.
- **During:** the row shows "Vertalen… 820 / 2,189 regels (37 %)". The original subtitle stays on
  screen.
- **When fully validated:** the app switches to the translation and shows it as "Nederlands ·
  AI-vertaald uit Engels · <release>". The original stays selectable.
- **Paused** (quota, network, app closed): "Vertaling gepauzeerd bij 37 % · hervat automatisch om
  HH:MM" or "· OK om te hervatten". "Incomplete" is never shown as finished.

### 4.2 Batches, context and validation
- **Batches:** start at 120 cues. Adjust from the measured token use and answer size (step 3): smaller
  when answers come near the output limit or time out, larger when far below; within the app's prompt
  limit.
- **Each request** sends JSON `[{"i": <original cue index>, "t": "<text>"}]`.
  - Only text is sent; the times never leave the TV and are never changed.
  - Instructions: translate `t` into the target language, keep line breaks, keep `i`, answer with the
    same list.
- **Context between batches:** a short glossary is carried from batch to batch (names, recurring
  terms as the model has translated them, at most about 40 entries), plus the last 5 translated
  lines, so names and style stay consistent.
- **Validation of every answer:**
  - exactly the same set of `i`, in the same order;
  - no missing, extra, duplicated or empty entries;
  - a sane length ratio;
  - plain text after the subtitle cleaner.
- **A failed check:** retried once; a second failure pauses the job with the reason. It is never
  accepted partially or silently.

### 4.3 Resumable job and safe finalisation (USB)
- **Directory:** `USB/EliteStream/Subtitles/`:
  - `index.json`: per entry the source hash (SHA-512 of the normalised source text, hex), target
    language, provider and model, status (`partial` / `complete`), file name, cue count and dates;
  - `<hash12>.<lang>.part.jsonl`: one line per validated batch (cue indexes and texts), appended
    after each batch;
  - `<hash12>.<lang>.srt`: the finished file.
- **Resume** (after a quota error, network loss or app restart): read the `.part.jsonl`, skip
  validated cues, continue. No completed batch is sent again.
- **Finalise:**
  1. write `<name>.srt.tmp`;
  2. read it back and parse it;
  3. check the cue count and every timestamp against the source;
  4. `moveTo` over the final name, if step 4 proves moveTo works on USB; otherwise a delete-then-move
     variant that keeps the old file until the new one is verified;
  5. only then set the index entry to `complete`.

  An interrupted write never destroys an existing valid translation.
- **Memory:** cues from the source and translated texts are kept once. Batches are written to the
  part file as they complete; the finished SRT is written by streaming cue by cue, not as one big
  extra string.

### 4.4 Reuse
- **When a source is picked:** its content hash is computed (on the TV, nacl SHA-512 over the
  normalised text).
- **Complete entry for that hash and target language:** the translation is loaded from USB and
  offered as "Nederlands · AI-vertaald (opgeslagen)". No Gemini request.
- **Different source:** never reused.
- **No USB:** "Opgeslagen vertalingen niet beschikbaar (geen USB)".

### 4.5 Gemini quota handling
- **App maximums** (not claims about Google's quota): 8 requests/min, 200/day, 1 at a time. The job
  also stays under the project's real limits from step 2, in requests and in tokens.
- **429 from Gemini:**
  - the job pauses with its checkpoint;
  - the retry time comes from the answer when given, else a cautious pause;
  - daily-limit answers pause until the next day;
  - nothing is retried in a loop.
- **Never:** an automatic switch to a paid model, enabling billing, or other keys or projects.
- **Expected requests per film:** about 12–19 (1,400–2,200 cues at 120 per batch), plus at most one
  retry per batch. The final numbers come from step 3.

### 4.6 Privacy and storage
- **Privacy:** subtitle text goes only to the viewer's own Gemini project. No stream URLs or IPTV
  details are sent.
- **Storage:** translations are stored only on the viewer's USB drive. Nothing goes to Cloudflare or
  any remote cache.

## 5. Tests (implementation)
- **Unit, fake Gemini:**
  - batching and adaptive sizing;
  - validation: missing, extra, duplicated, reordered and empty entries;
  - retry-once;
  - glossary carry-over;
  - 429 pause and resume from a checkpoint;
  - app-limit pacing;
  - cancel on title change.
- **Unit, fake file system:**
  - part file append and resume after a restart;
  - finalisation with read-back;
  - an interrupted finalisation keeps the old file;
  - the index (complete vs partial);
  - reuse by hash, and no reuse when the hash differs;
  - no USB, and USB removed.
- **TV (after "install"):** one full film. Record time, requests, memory, the USB file, reuse on a
  second viewing without requests, and a resume after the app is closed during translation.

## 6. Not in scope
- Embedded subtitles in step 6. They are planned separately in §8.
- Translating while the original is not on screen.
- Other AI phases.
- Cloud storage.
- Any commit, push, merge, deploy or release.

## 7. Implementation (step 6, 2026-12-01)

**New files:**
- `src/subtitles/ai-translate.ts`:
  - validation (`parseBatchAnswer`), requests (`batchRequest`), `toSrt` and `sourceHash` (SHA-512);
  - the USB store (`createTranslationStore`);
  - the job (`createTranslationJob`): adaptive batches, context, retry-once, the 503 model switch,
    quota and network pauses with automatic resume up to 15 minutes, resume from the part file, and
    reuse.
- `src/app/platform/tizen-usb-drive.ts`: `ExternalDrive` on the TV. It reads ASCII only and writes
  with one `write()` per stream, through `.tmp` and `moveTo`.

**Changed files:**
- **AI layer:**
  - `AiTextRequest.timeoutMs` (Gemini allows up to 180 s);
  - `AiCallOptions.model` (only models that are listed and suitable) and `AiCallOptions.noRetry`;
  - `subtitle.translate` is now implemented.
- **Platform:** `Platform.externalDrive`; the memory double `createMemoryExternalDrive` refuses to
  read back non-ASCII text, like the TV.
- **Player:**
  - `online.ts` `onShown` reports the subtitle on screen;
  - `track-sheet.ts` `aiRows`;
  - `vod-player-screen.ts`: the translate row, and switching to the translation once it is
    complete;
  - `vod-screens.ts` and `bootstrap.ts` wire it up;
  - 17 strings in 5 languages.
- **Bootstrap:** requests go through `ai.manager.runTask('subtitle.translate', …, {model, noRetry: true})`.

**Tests:**
- `tests/unit/ai05-translate.test.mjs` (10 tests):
  - validation; request contents;
  - SRT and hash;
  - the full run with USB files and reuse;
  - a quota pause and resume after a restart;
  - the 503 switch and a torn part line;
  - an invalid answer twice;
  - no USB and a drive lost part-way;
  - a failed read-back is never complete;
  - the menu rows;
  - the player flow.
- `ai-foundation.test.mjs`: the model option and `noRetry`.

**Still open:** the TV test (P3) after "install". Covers:
- one full film: time, requests, memory and the USB files, checked on a PC;
- reuse on a second viewing;
- resume after the app is closed part-way;
- the behaviour after a safe and an unsafe removal.

## 8. Translating embedded subtitles (rev 5, 2026-12-01)

**Owner's request (2026-12-01):**
- Many films already contain subtitles in other languages. Any subtitle that is already there may be
  used; a download from OpenSubtitles is not required first.
- Sometimes there is nothing online, or nothing can be found.
- The translation always goes into the language from the settings (D4).

### 8.1 Why this needs its own extraction
AVPlay gives the text of an embedded subtitle track only cue by cue, at the moment it is shown
(`onsubtitlechange`). There is no call that returns the whole track. D2 asks for the whole file before
translating, so the app has to read the track from the file itself with HTTP range requests. The
container probe (`media-probe.ts`) already does this for the headers.

### 8.2 Measured on the TV (dev suite `subx`, 2026-12-01)

**Sample:** 120 movies spread over the owner's library.

| | Result |
|---|---|
| Readable | 112 (66 MKV, 46 MP4) |
| With an embedded text subtitle | 36 (32 MKV, 3 MP4, 1 not probed) |
| MKV whose Cues index lists the subtitle track | **31 / 32**; **30** with `CueRelativePosition` (exact block position) |
| MKV without a subtitle index | 1 (libebml 0.7.7, very old); 1 indexed without a relative position |
| Muxers | mkvmerge (libebml/libmatroska) 22, ffmpeg (Lavf) 10. Both index subtitle blocks. |
| Time per cue | 130–310 ms (median per film); two requests per cue (Cluster header, then the block) |
| Whole track, one request at a time | median **≈ 140 s**, maximum ≈ 470 s (2,221 cues) |
| Four requests at a time | ≈ 1.7 s per batch of four, slower than serial, and 1–4 of each four failed. **Serial only.** |
| Free memory | ≈ 254 MB at the end |

**Decoding in run 1 was wrong; corrected by run 3.**
- In run 1, the blocks were found and belonged to the right track, but many non-English tracks were
  reported as "not UTF-8".
- Cause: an error in the **measurement**. XHR with `x-user-defined` returns bytes 0x80–0xFF as
  U+F780–U+F7FF, and run 1 decoded those characters without masking them back to bytes.
- Run 3 masks each byte with `& 0xFF` before decoding. Result: **629 / 629** cues across 16 films are
  valid UTF-8 or ASCII; none needed a code page.
  - French: é è à ê ç.
  - Portuguese: ã ê á.
  - German: ü ö ä ß.
  - Danish: å æ ø.
  - Arabic: U+0627 and similar.
- Run 3 logged counts of characters only, never text.
- **Consequence for the app:** the extraction must mask XHR bytes the same way.
- **Possibly the same bug elsewhere:** `media-probe.ts` `cleanText` (track names) seems to make the same
  mistake. That is outside AI-05 and to be checked separately.

**MP4:**
- Few files have a subtitle (3 of 46).
- One `moov` was over the 8 MB read limit (8,986 KB).
- One tx3g track failed on decoding.

**Run 2 (P0): extraction while the same film plays in AVPlay.** Four films; the position was sampled every
second for 15 s before, during and 15 s after.

| Film | Cues read | Time | Stalls / buffering during | Failed requests |
|---|---|---|---|---|
| 1 | 80 (spread) | 8 s | 0 / 0 | 0 |
| 2 | 80 (spread) | 11 s | 0 / 0 | 0 |
| 3 | **all 839** | **79 s** | 0 / 0 | 1 of 840 |
| 4 | **all 1,239** | **141 s** | 0 / 0 | 0 |

- **One request per cue:** the Cluster header length is learned once and every block is verified, so
  one request suffices for most cues. 535 of 629 cues needed one request in run 3; in films with
  irregular Cluster headers about 20–80 % needed two.
- **Median per cue:** 73–204 ms per film (run 3), with a median across films of 101 ms.
- **Memory:** 300–410 MB free throughout.
- **No player error** during extraction.

**Evidence:** the `subx` lines in the dev-sink log of 2026-12-01 (file `logs/dev-sink/2026-12-01.jsonl`,
lines `subx film`, `subx film cost` and `subx summary`). The dev suite is `src/dev/device-selftest-subx.ts`
(not committed). The `p0` lines from runs 2 and 3 are in the same log.

### 8.3 Source order (D12, owner 2026-12-01)
**D12, the owner's words:** "sommige films hebben geen ingebouwde sub dus dan moeten we online zoeken dus
de optie om ingebouwde te vertalen maar ook de gedownloade sub vertalen".

In practice:
- The viewer can translate **whichever subtitle is on screen**: an embedded text track, or a downloaded
  online subtitle.
- A film without an embedded subtitle: the viewer chooses an online subtitle as in step 6, and translates
  that.
- The automatic order below applies only when no subtitle is selected yet.

1. **An online subtitle in the target language exists:** use it. No translation is needed.
2. **An embedded text subtitle (SRT, ASS or WebVTT in MKV; tx3g or WebVTT in MP4) exists:** extract it,
   then translate it.
   - The track on screen comes first.
   - Otherwise English, then any other language.
   - Image subtitles (PGS, VobSub, DVB) are never used.
3. **Otherwise:** fetch an online subtitle in another language (English first), then translate it.
   Same flow as step 6, but found automatically.
4. **Otherwise:** the row says that this film has no subtitle that can be translated.

### 8.4 Design
**New module `src/subtitles/embedded-extract.ts`** (pure, uses `RangeFetch`):
- **MKV:**
  - Read the SeekHead, Info (TimecodeScale), Tracks and Cues, each at most 8 MB.
  - For each cue point of the chosen track: read the Cluster header, then the BlockGroup or SimpleBlock
    at `CueRelativePosition`.
  - Start time = `CueTime` × scale. End time = `BlockDuration` or `CueDuration`; when neither is
    present, the next start time capped at 7 s.
  - Header stripping (ContentCompAlgo 3) is supported. Zlib and encrypted tracks are refused.
- **Speed:** remember the Cluster header length once and verify it, so one request per cue is usually
  enough (expected ≈ 70–80 s median instead of 140 s). One request at a time; never parallel.
- **MP4:** `moov` up to 16 MB; `stsz`/`stsc`/`stco`/`stts` give the time and place of each sample;
  neighbouring samples are merged into one request when they are within 64 KB of each other.
- **Text:**
  - UTF-8 when it is valid UTF-8 (UTF-16 with a BOM in tx3g).
  - Otherwise a code page chosen by the track's language: 1250 (pol, cze, slo, hun, hrv, slv, rum),
    1251 (rus, ukr, bul, srp), 1253 (gre), 1254 (tur), else 1252.
  - ASS lines: the text field after the 8th comma, using the existing markup cleanup (`parse.ts`).
  - Blank cues are dropped.
- **Limits:**
  - at most 6,000 cues;
  - cancel when the viewer leaves the film or chooses again;
  - every 3 failed requests in a row: 5 s pause; after 10, stop with a clear reason.
- **Progress:** "Ondertitel uit de film ophalen… 420 / 1350". The translation (§4) starts when extraction
  is complete.

**The job stays unchanged.** `createTranslationJob` gets `cues` + `hash`, exactly as for an online
subtitle.

**Reuse without extracting again:**
- The index on USB gets an alias: SHA-512 of `vod stream id | file size | track number | language`
  (no URL, no credentials) → the content hash.
- On the next viewing the app finds the translation without reading the film again.

**Mapping the engine's track to the file's track:** the same rule as `mergeProbe`. The probe is used
only when it lists exactly as many text tracks as AVPlay, in the same order. Otherwise the row offers
no extraction for that track.

**Player and menu:**
- The translate row also appears for the selected embedded track when its language differs from the
  target language.
- With no subtitle selected, one row "Vertaal ondertiteling naar {l} met AI" follows the order in §8.3.
- The original track stays on screen until the translation is complete (unchanged).

### 8.5 Open questions for the owner
- **D12:** decided, see §8.3.
- **D13:** may extraction run while the film plays? P0 found no stalls, no buffering and 1 failed
  request in 2,000+. Proposal: yes, one request at a time; after 3 failures in a row, pause 5 s.
- **D14:** run 3 shows that a code-page fallback is not needed for this library. Proposal: keep only
  UTF-8, and treat a track that is not valid UTF-8 as "not usable" (with a clear reason). No guessing.

### 8.6 Steps
- **P0 — measure on the TV — DONE 2026-12-01** (runs 2 and 3, see §8.2):
  - extraction during playback (stalls, refusals, time);
  - the code-page fallback: the share of tracks that decode cleanly, and counts of non-ASCII
    characters only, no text;
  - one-request-per-cue speed.
- **P1 — build** `embedded-extract.ts`, using local test files made with ffmpeg (SRT, ASS, WebVTT in MKV;
  tx3g in MP4; header stripping; the XHR byte masking). Following D14, invalid UTF-8 is refused.
- **P2 — source order and menu** (§8.3), the USB alias, strings in 5 languages.
- **P3 — the online fallback in another language** (step 3 of §8.3).
- **P4 — TV test:**
  - an embedded English track;
  - an embedded French track;
  - a film with nothing online;
  - reuse on a second viewing.

**Tests:**
- extraction from the local files byte for byte against the source SRT;
- code pages;
- refused tracks (image, zlib, no index);
- cancel;
- the alias reuse;
- the source order;
- the player flow.

**Out of scope:** OCR of image subtitles; downloading the whole film; requests in parallel.

### 8.7 Implementation (P1–P3, 2026-12-01; not committed, not on the TV yet)

**Owner's answers:** D13 and D14 accepted as proposed ("build", 2026-12-01).
- Reading while the film plays: one request at a time; after 3 failures in a row, a 5 s pause.
- Text must be valid UTF-8; anything else is refused with a reason.

**New files:**
- `src/subtitles/embedded-extract.ts`: `extractEmbedded()`.
  - **MKV:** Info, Tracks and Cues; one request per cue, or two when a block does not verify (it
    learns the Cluster header length once).
  - **MP4:** `moov`/`stbl`, with neighbouring samples merged into one request.
  - **Text:** each byte masked with `& 0xFF`; UTF-8 only; ASS text field only; markup cleaned with
    `cleanCueText`.
  - **End times:** BlockDuration or CueDuration; otherwise the next start, at most 7 s.
  - **Track check:** the engine's text track must match the file's subtitle tracks in number, and the
    languages must agree.
  - **Limits:** at most 6,000 cues; at most 8 MB of index and 16 MB of `moov`.
  - **Failures:** a 5 s pause after every 3 failed requests in a row, a stop after 10; no cue is skipped.
- `src/subtitles/embedded-translate.ts`: `createEmbeddedTranslation()`.
  - It first reads the file size and looks for an earlier translation by alias:
    `hashHex('emb|' + title key + '|' + size + '|' + track + '|' + language)`, with no URL.
  - If there is none, it reads the track and then runs the normal AI-05 job, passing the alias.
- Test fixtures (ffmpeg, a few KB each):
  - `tests/fixtures/media/embedded-subs.mkv`: SRT fre plus ASS eng;
  - `embedded-subs.mp4`: tx3g;
  - `embedded-cp1252.mkv`: not UTF-8.

**Changed files:**
- **`ai-translate.ts`:**
  - `hashHex`;
  - `TranslationMeta.alias`;
  - `finish(…, times)` writes `<hash>.times.json` (the source times, ASCII) and reads it back before the
    index says complete;
  - `TranslationStore.byAlias()`;
  - phase `'extracting'`, reason `'unusable'`, `JobDeps.alias`.
- **`track-sheet.ts`:** reading progress and the unusable note in `aiRows`; `aiAutoRows` (searching,
  nothing found).
- **`vod-controller.ts`:** `source()` returns the opened source.
- **`vod-player-screen.ts`:**
  - The row works on the subtitle on screen: online (as before) or an embedded text track (not a
    picture subtitle, and not already in the target language).
  - With nothing on, the automatic order of §8.3 applies:
    - an embedded track in the target language is simply shown;
    - otherwise the English embedded track (or the first one) is shown and translated;
    - otherwise an online search runs, and the subtitle found is shown (in the target language) or
      translated (English).
  - Choosing another subtitle stops the old translation.
  - **Behaviour change (D4):** picking an embedded or external track no longer replaces a saved
    subtitle language. Online picks already worked this way (`preferenceAfterPick`). Without that,
    picking a French track would make French the target. Two S2 assertions were updated
    (`subtitles-s2.test.mjs`).
- **`bootstrap.ts`:** `readRange` uses `xhrRangeFetch` for VOD mkv, webm, mp4, m4v and mov; live streams
  are excluded.
- **Strings:** 4 new strings in 5 languages (`vod.aiExtracting`, `aiUnusable`, `aiSearching`,
  `aiNothing`).

**Tests:** `tests/unit/ai05-embedded.test.mjs`, 10 tests.
- **Reading:**
  - MKV SRT and ASS, and MP4;
  - the XHR byte form of the TV;
  - the track and language checks, and not-UTF-8 refused;
  - the failure pauses and cancelling.
- **Reuse:** by alias, with 1 request and no AI.
- **Status:** unusable versus paused.
- **Menu rows.**
- **Player flows:**
  - embedded French to Dutch;
  - the automatic English track;
  - the online fallback.
- **Existing tests updated:** one assertion in `ai05-translate.test.mjs` (the automatic row before any
  subtitle) and two in `subtitles-s2.test.mjs` (D4).

**Open: P4, the TV test after "install".** It covers:
- an embedded French and an embedded English film;
- a film without an embedded subtitle;
- reuse on a second viewing.
