// Universal Subtitle Engine S1: parsers, timing, scheduler, provider aggregation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSrt, parseWebVtt, parseSubtitle, parseTimestamp, cleanCueText, detectFormat, MAX_CHARS, MAX_CUE_MS } from '../../src/subtitles/parse.ts';
import { rateForFps, suggestRate, nudged, toSubtitleMs, toVideoMs, knownFps, NO_TIMING, MAX_OFFSET_MS } from '../../src/subtitles/timing.ts';
import { buildTrack, segmentAt, createCueScheduler } from '../../src/subtitles/scheduler.ts';
import { searchAll, dedupe, providerReady } from '../../src/subtitles/providers.ts';

// ---------------------------------------------------------------- fake clock
function clock() {
  let t = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    pending: () => timers.size,
    /** Moves time forward, firing due timers in order. */
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) { if (x.at <= end && (!next || x.at < next[1].at)) { next = [id, x]; } }
        if (!next) { break; }
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
      }
      t = end;
    }
  };
}

// ---------------------------------------------------------------- parsing
test('timestamps: SRT and WebVTT forms, short milliseconds, missing hours, invalid values', () => {
  assert.equal(parseTimestamp('01:02:03,045'), 3723045);
  assert.equal(parseTimestamp('01:02:03.5'), 3723500);
  assert.equal(parseTimestamp('02:03.250'), 123250);
  assert.equal(parseTimestamp('100:00:00,000'), 360000000);
  assert.ok(Number.isNaN(parseTimestamp('00:61:00,000')));
  assert.ok(Number.isNaN(parseTimestamp('abc')));
});

test('SRT: BOM, CRLF, tags, entities, numbers without blank lines, bad blocks skipped, sorted', () => {
  const srt = '﻿1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hello</i> &amp; {\\an8}welcome\r\nsecond line\r\n\r\n' +
    '3\n00:00:10,000 --> 00:00:11,000\nLater\n2\n00:00:05,000 --> 00:00:06,000\nGlued number before\n\n' +
    '4\n00:00:20,000 --> 00:00:19,000\nEnds before it starts\n\n' +
    '5\nnot a time\nstray\n\n' +
    '6\n00:00:30,000 --> 00:00:31,000\n<font color="#ff0000">   </font>\n\n' +
    '7\n00:01:00.5 --> 00:01:02.75\nDot separator\n';
  const r = parseSrt(srt);
  assert.equal(r.ok, true);
  assert.equal(r.format, 'srt');
  assert.deepEqual(r.cues.map((c) => [c.startMs, c.endMs, c.text]), [
    [1000, 2500, 'Hello & welcome\nsecond line'],
    [5000, 6000, 'Glued number before'],
    [10000, 11000, 'Later'],
    [60500, 62750, 'Dot separator']
  ]);
  assert.ok(r.skipped >= 3, 'reversed times, unreadable lines and empty text are skipped (' + r.skipped + ')');
});

test('WebVTT: header, NOTE / STYLE / REGION, cue ids and settings, voice and class tags, inline timestamps', () => {
  const vtt = 'WEBVTT - film\nKind: captions\n\nSTYLE\n::cue { color: red }\n\nNOTE this is\na comment\n\n' +
    'intro\n00:01.000 --> 00:02.000 align:start line:0\n<v Roger>Hi <c.loud>there</c>\n\n' +
    '00:00:03.000 --> 00:00:05.000\nOne <00:00:04.000>two\n&lt;b&gt; is not a tag &nbsp;x\n';
  const r = parseWebVtt(vtt);
  assert.equal(r.ok, true);
  assert.deepEqual(r.cues.map((c) => [c.startMs, c.endMs, c.text]), [
    [1000, 2000, 'Hi there'],
    [3000, 5000, 'One two\n<b> is not a tag x']
  ]);
  assert.equal(parseWebVtt('00:01.000 --> 00:02.000\nx').error, 'unknown-format');
});

test('detection, limits and failures', () => {
  assert.equal(detectFormat('WEBVTT\n\n00:01.000 --> 00:02.000\nx'), 'webvtt');
  assert.equal(detectFormat('1\n00:00:01,000 --> 00:00:02,000\nx'), 'srt');
  assert.equal(detectFormat('[Script Info]\nTitle: x'), null, 'ASS is not supported in S1');
  assert.equal(parseSubtitle('').error, 'empty');
  assert.equal(parseSubtitle('just text').error, 'unknown-format');
  assert.equal(parseSubtitle('x'.repeat(MAX_CHARS + 1)).error, 'too-large');
  assert.equal(parseSubtitle('1\n00:00:01,000 --> 00:00:02,000\n\n').error, 'no-cues');
  // A broken end time cannot cover the rest of the film.
  assert.equal(parseSrt('1\n00:00:01,000 --> 05:00:00,000\nx').cues[0].endMs, 1000 + MAX_CUE_MS);
  // Control characters and markup never reach the screen; text stays plain.
  assert.equal(cleanCueText('a\u0007b <script>x</script> &#60;i&#62;'), 'a b x <i>');
});

test('a 2-hour subtitle (1,800 cues) parses quickly', () => {
  const blocks = [];
  for (let i = 0; i < 1800; i++) {
    const s = i * 4000;
    const f = (ms) => new Date(ms).toISOString().substring(11, 23).replace('.', ',');
    blocks.push((i + 1) + '\n' + f(s) + ' --> ' + f(s + 3000) + '\nLine number ' + i + '\nand a second line');
  }
  const text = blocks.join('\n\n');
  const t0 = performance.now();
  const r = parseSrt(text);
  const ms = performance.now() - t0;
  assert.equal(r.cues.length, 1800);
  assert.ok(ms < 200, 'parse took ' + ms.toFixed(1) + ' ms');
});

// ---------------------------------------------------------------- timing
test('frame-rate correction: stated rates, overrun detection, nudge limits, mapping both ways', () => {
  assert.equal(knownFps(23.98), 23.976);
  assert.equal(knownFps(12), 0);
  assert.ok(Math.abs(rateForFps(25, 23.976) - 1.04271) < 1e-4, 'PAL subtitle on a film-rate file stretches');
  assert.ok(Math.abs(rateForFps(23.976, 25) - 0.95904) < 1e-4);
  assert.equal(rateForFps(25, 25), 1);
  assert.equal(rateForFps(null, 25), 1);
  const cues = [{ startMs: 0, endMs: 1000, text: 'a' }, { startMs: 6200000, endMs: 6250000, text: 'b' }];
  assert.deepEqual(suggestRate(cues, 6000000, 25, 23.976).reason, 'fps');
  const over = suggestRate(cues, 6000000);
  assert.equal(over.reason, 'overrun');
  assert.ok(6250000 * over.rate <= 6000000);
  assert.deepEqual(suggestRate(cues, 7000000), { rate: 1, reason: null }, 'subtitles ending before the credits prove nothing');
  assert.deepEqual(nudged(NO_TIMING, 3), { offsetMs: 1500, rate: 1 });
  assert.equal(nudged({ offsetMs: MAX_OFFSET_MS, rate: 1 }, 5).offsetMs, MAX_OFFSET_MS);
  const t = { offsetMs: 2000, rate: 1.04 };
  assert.ok(Math.abs(toSubtitleMs(toVideoMs(123456, t), t) - 123456) < 1e-6);
});

// ---------------------------------------------------------------- scheduler
const CUES = [
  { startMs: 1000, endMs: 3000, text: 'one' },
  { startMs: 2500, endMs: 4000, text: 'overlap' },
  { startMs: 4000, endMs: 5000, text: 'two' },
  { startMs: 10000, endMs: 12000, text: 'far' }
];

test('track: overlapping cues are shown together, then split; lookups by binary search', () => {
  const tr = buildTrack(CUES);
  assert.deepEqual(tr.starts, [1000, 2500, 3000, 4000, 10000]);
  assert.deepEqual(tr.ends, [2500, 3000, 4000, 5000, 12000]);
  assert.deepEqual(tr.texts, ['one', 'one\noverlap', 'overlap', 'two', 'far']);
  assert.equal(segmentAt(tr, 999), -1);
  assert.equal(segmentAt(tr, 2600), 1);
  assert.equal(segmentAt(tr, 5000), -1, 'end is exclusive');
  assert.equal(segmentAt(tr, 11999), 4);
  // Adjacent identical text merges into one segment.
  assert.deepEqual(buildTrack([{ startMs: 0, endMs: 1000, text: 'x' }, { startMs: 1000, endMs: 2000, text: 'x' }]).ends, [2000]);
});

test('scheduler: cues appear and clear on time between 1 s position reports', () => {
  const c = clock();
  const shown = [];
  const s = createCueScheduler({ track: buildTrack(CUES), emit: (x) => shown.push([c.now(), x]), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  s.update(0, true);
  c.advance(1000); s.update(1000, true);
  c.advance(5000);
  assert.deepEqual(shown, [[1000, 'one'], [2500, 'one\noverlap'], [3000, 'overlap'], [4000, 'two'], [5000, '']]);
  c.advance(5000);
  assert.deepEqual(shown[shown.length - 1], [10000, 'far']);
  s.destroy();
  assert.equal(shown[shown.length - 1][1], '', 'destroy clears the text');
  assert.equal(c.pending(), 0, 'no timer left behind');
});

test('scheduler: report jitter does not flicker; a jump is a seek; pause stops the clock', () => {
  const c = clock();
  const shown = [];
  const s = createCueScheduler({ track: buildTrack(CUES), emit: (x) => shown.push(x), now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  s.update(3900, true);
  assert.equal(s.text(), 'overlap');
  c.advance(150);
  assert.equal(s.text(), 'two');
  s.update(3950, true); // report 100 ms behind the running clock (4050): ignored
  assert.equal(s.text(), 'two');
  assert.deepEqual(shown, ['overlap', 'two']);
  s.update(10500, true); // seek forward
  assert.equal(s.text(), 'far');
  s.update(1500, true); // seek back
  assert.equal(s.text(), 'one');
  s.update(1600, false); // paused
  c.advance(10000);
  assert.equal(s.text(), 'one', 'paused: the clock does not run');
  assert.equal(c.pending(), 0, 'no wake-ups while paused');
});

test('scheduler: offset nudge and frame-rate rate move the cues', () => {
  const c = clock();
  const s = createCueScheduler({ track: buildTrack([{ startMs: 10000, endMs: 11000, text: 'x' }]), emit: () => {}, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  s.update(10500, false);
  assert.equal(s.text(), 'x');
  s.nudge(2); // subtitles 1 s later: cue is now 11000–12000
  assert.equal(s.text(), '');
  assert.deepEqual(s.timing(), { offsetMs: 1000, rate: 1 });
  s.update(11500, false);
  assert.equal(s.text(), 'x');
  s.setTiming({ offsetMs: 0, rate: 25 / 23.976 }); // cue at 10427–11470 on the video
  s.update(10450, false);
  assert.equal(s.text(), 'x');
  s.update(10400, false);
  assert.equal(s.text(), '');
});

// ---------------------------------------------------------------- providers
function provider(id, behaviour, status) {
  let cancelled = 0;
  return {
    id,
    cancelled: () => cancelled,
    languages: () => [],
    formats: () => ['srt'],
    status: () => Object.assign({ available: true, quotaRemaining: null, resetAt: null, lastError: null }, status || {}),
    search: () => ({ result: behaviour(), cancel: () => { cancelled++; } }),
    download: () => ({ result: Promise.resolve({ ok: false, error: { kind: 'invalid', message: '' } }), cancel() {} })
  };
}
const cand = (provider, id, confidence) => ({ provider, id, language: 'en', format: 'srt', forced: false, hearingImpaired: false, releaseName: '', fps: null, hashMatch: false, downloads: 0, confidence });

test('providers: failures, timeouts and limits stay isolated; results merged, deduplicated and ranked', async () => {
  const c = clock();
  const good = provider('a', () => Promise.resolve({ ok: true, candidates: [cand('a', '1', 40), cand('a', '1', 60), cand('a', '2', 90)] }));
  const broken = provider('b', () => Promise.reject(new Error('boom')));
  const limited = provider('c', () => Promise.resolve({ ok: false, error: { kind: 'rate-limited', message: '', retryAt: 99 } }));
  const slow = provider('d', () => new Promise(() => {}));
  const waiting = provider('e', () => { throw new Error('must not be asked'); }, { lastError: { kind: 'quota', message: '', retryAt: 5000 } });
  const job = searchAll([good, broken, limited, slow, waiting], { kind: 'movie', languages: ['nl', 'en'] }, { now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, timeoutMs: 8000 });
  await Promise.resolve();
  c.advance(8000);
  const r = await job.result;
  assert.deepEqual(r.candidates.map((x) => x.provider + x.id + ':' + x.confidence), ['a2:90', 'a1:60']);
  assert.deepEqual(r.reports.map((x) => x.provider + '=' + x.outcome), ['a=ok', 'b=network', 'c=rate-limited', 'd=timeout', 'e=skipped']);
  assert.equal(slow.cancelled(), 1, 'a timed-out search is cancelled');
  assert.equal(providerReady(waiting, 6000), true, 'asked again after the reset time');
  assert.equal(providerReady(provider('f', null, { quotaRemaining: 0, resetAt: 100 }), 50), false);
  assert.equal(providerReady(provider('g', null, { available: false }), 0), false);
  assert.equal(dedupe([cand('a', '1', 1), cand('b', '1', 1)]).length, 2, 'same id at two providers is two files');
});
