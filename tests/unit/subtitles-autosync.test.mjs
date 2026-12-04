// AUTO SYNC phase 1 (2026-12-04): sync engine (constant offset, drift, piecewise), the scheduler and
// service with sync timing, the remembered points, and the player sheet flow without a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSyncPoint, pickLines, formatShift, REACTION_MS, MIN_GAP_MS, MAX_POINTS } from '../../src/subtitles/sync.ts';
import { NO_TIMING, toVideoMs, toSubtitleMs, shifted, nudged, correctionAt } from '../../src/subtitles/timing.ts';
import { buildTrack, createCueScheduler } from '../../src/subtitles/scheduler.ts';
import { createSubtitleService } from '../../src/subtitles/service.ts';
import { parseSubtitle } from '../../src/subtitles/parse.ts';
import { createChoiceStore, pointsOf } from '../../src/subtitles/memory.ts';
import { syncRows, SYNC_AUTO_KEY, SYNC_SHIFT_KEY, SYNC_RESET_KEY, SYNC_NOTE_KEY } from '../../src/screens/track-sheet.ts';
import { createVodPlayerScreen } from '../../src/screens/vod-player-screen.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createTrackPrefs } from '../../src/services/track-prefs.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const t = createTranslator('en');
const near = (a, b, d = 1) => assert.ok(Math.abs(a - b) <= d, a + ' ≈ ' + b);

function sched(cues, timing) {
  const c = createFakeClock(0);
  const s = createCueScheduler({ track: buildTrack(cues), emit: () => {}, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, timing });
  return { s, c };
}

test('1: subtitle 5 s too early: one point gives +5 s, the cue is shown when spoken', () => {
  // The line at 10 s in the file is spoken at 15 s; the viewer presses OK 0.3 s after hearing it.
  const r = addSyncPoint(NO_TIMING, 10000, 15300 - REACTION_MS);
  assert.equal(r.kind, 'offset');
  assert.equal(r.points, 1);
  assert.equal(toVideoMs(10000, r.timing), 15000);
  assert.equal(correctionAt(60000, r.timing), 5000);
  const { s } = sched([{ startMs: 10000, endMs: 12000, text: 'A' }], r.timing);
  s.update(10500, false);
  assert.equal(s.text(), '', 'not at its old time');
  s.update(15500, false);
  assert.equal(s.text(), 'A');
});

test('2: subtitle 8 s too late: one point gives −8 s', () => {
  const r = addSyncPoint(NO_TIMING, 20000, 12000);
  assert.equal(toVideoMs(20000, r.timing), 12000);
  assert.equal(formatShift(correctionAt(30000, r.timing)), '−8.0 s');
  const { s } = sched([{ startMs: 20000, endMs: 22000, text: 'B' }], r.timing);
  s.update(12500, false);
  assert.equal(s.text(), 'B');
  s.update(20500, false);
  assert.equal(s.text(), '');
});

test('3: progressive drift (2 s late after 30 min, 6 s after 90 min): two points correct the whole film', () => {
  const late = (v) => v * (1 + 1 / 900); // subtitle-file time of a line spoken at v
  let r = addSyncPoint(NO_TIMING, late(1800000), 1800000);
  assert.equal(r.kind, 'offset');
  r = addSyncPoint(r.timing, late(5400000), 5400000);
  assert.equal(r.kind, 'drift');
  assert.equal(r.points, 2);
  for (const v of [0, 600000, 3600000, 7200000]) { near(toVideoMs(late(v), r.timing), v, 2); }
  // The frame-rate correction already in place is the slope of a single point.
  const fps = { offsetMs: 0, rate: 25 / 23.976 };
  const one = addSyncPoint(fps, 600000, 630000).timing;
  near(toVideoMs(1200000, one), 630000 + 600000 * fps.rate, 1);
});

test('4+5: several points: piecewise-linear, continuous at every point, monotone, exact inverse', () => {
  let tm = NO_TIMING;
  for (const [s, v] of [[600000, 601000], [1800000, 1803000], [3600000, 3602000]]) { tm = addSyncPoint(tm, s, v).timing; }
  assert.equal(tm.points.length, 3);
  assert.equal(toVideoMs(600000, tm), 601000);
  assert.equal(toVideoMs(1800000, tm), 1803000);
  assert.equal(toVideoMs(1200000, tm), 1202000, 'halfway between the first two points');
  // Past the ends: the slope of the nearest piece.
  near(toVideoMs(0, tm), 601000 - 600000 * (1803000 - 601000) / 1200000, 1);
  let prev = -Infinity;
  for (let s = 0; s <= 5400000; s += 1000) {
    const v = toVideoMs(s, tm);
    assert.ok(v > prev, 'order kept');
    assert.ok(Math.abs(v - prev - 1000) < 20 || prev === -Infinity, 'no jump');
    prev = v;
    near(toSubtitleMs(v, tm), s, 0.001);
  }
});

test('points: a point near an old one replaces it; an implausible drift restarts from the new point; capped', () => {
  let tm = addSyncPoint(NO_TIMING, 600000, 605000).timing;
  tm = addSyncPoint(tm, 600000 + MIN_GAP_MS - 1, 604000).timing;
  assert.equal(tm.points.length, 1, 'same scene: replaced');
  assert.equal(toVideoMs(600000 + MIN_GAP_MS - 1, tm), 604000);
  // 10 min later the subtitle would have to run 30 % slower: not believed together.
  const r = addSyncPoint(tm, 1260000, 1260000 + 300000);
  assert.equal(r.kind, 'restart');
  assert.equal(r.points, 1);
  let m = NO_TIMING;
  for (let i = 1; i <= MAX_POINTS + 3; i++) { m = addSyncPoint(m, i * 600000, i * 600000 + 1000).timing; }
  assert.equal(m.points.length, MAX_POINTS);
  assert.equal(addSyncPoint(NO_TIMING, NaN, 1), null);
  assert.equal(addSyncPoint(NO_TIMING, 1000, 1000 + 11 * 60000), null, 'beyond 10 min');
});

test('6: no negative times: a point before 0 is refused; a cue moved before 0 shows from the start', () => {
  assert.equal(addSyncPoint(NO_TIMING, 5000, -1), null);
  const { s } = sched([{ startMs: 2000, endMs: 5000, text: 'Early' }], shifted(NO_TIMING, -3000));
  s.update(0, false);
  assert.equal(s.text(), 'Early');
  s.update(2100, false);
  assert.equal(s.text(), '');
});

test('7: overlapping cues: shown together, and the sync list uses each cue\'s own start', () => {
  const track = buildTrack([{ startMs: 0, endMs: 4000, text: 'A' }, { startMs: 2000, endMs: 6000, text: 'B' }, { startMs: 8000, endMs: 9000, text: 'C\nD <i>x</i>' }]);
  const { lines, focus } = pickLines(track, 2500, NO_TIMING);
  assert.deepEqual(lines.map((l) => [l.subMs, l.text]), [[0, 'A'], [2000, 'B'], [8000, 'C / D x']]);
  assert.equal(focus, 1, 'the line most recently started');
  assert.equal(lines[2].inMs, 5500);
  const { s } = sched([{ startMs: 0, endMs: 4000, text: 'A' }, { startMs: 2000, endMs: 6000, text: 'B' }], shifted(NO_TIMING, 1000));
  s.update(3500, false);
  assert.equal(s.text(), 'A\nB');
});

test('8-11: service: reset, switching tracks keeps each timing, seeking and pausing follow the corrected times', () => {
  const clock = createFakeClock(0);
  const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const cues = parseSubtitle('1\n00:00:10,000 --> 00:00:12,000\nOne\n\n2\n00:01:40,000 --> 00:01:42,000\nTwo\n').cues;
  const fps = { offsetMs: 0, rate: 1 };
  svc.addExternal({ key: 'x:1', provider: 'T', language: 'nl', format: 'srt', forced: false, hearingImpaired: false, name: 'a', track: buildTrack(cues), timing: fps, resetTiming: fps });
  svc.addExternal({ key: 'x:2', provider: 'T', language: 'en', format: 'srt', forced: false, hearingImpaired: false, name: 'b', track: buildTrack(cues) });
  assert.equal(svc.setExternalTiming(NO_TIMING), false, 'nothing on');
  svc.select('x:1', []);
  svc.position(0, true);
  const r = addSyncPoint(svc.externalTiming(), 10000, 14000);
  assert.ok(svc.setExternalTiming(r.timing));
  // 10: seeking forward and back.
  svc.position(14500, true);
  assert.equal(svc.text(''), 'One');
  svc.position(104500, true);
  assert.equal(svc.text(''), 'Two');
  svc.position(10500, true);
  assert.equal(svc.text(''), '');
  // 11: paused, then resumed.
  svc.position(13000, false);
  clock.advance(5000);
  assert.equal(svc.text(''), '', 'paused: the clock stands still');
  svc.position(13000, true);
  clock.advance(1100);
  assert.equal(svc.text(''), 'One');
  // 9: another subtitle has its own timing; switching back brings the correction back.
  svc.select('x:2', []);
  assert.deepEqual(svc.externalTiming(), { offsetMs: 0, rate: 1 });
  svc.select('x:1', []);
  assert.equal(svc.externalTiming().points.length, 1);
  assert.equal(correctionAt(50000, svc.externalTiming()), 4000);
  // 8: reset goes back to the automatic timing.
  assert.deepEqual(svc.externalResetTiming(), fps);
  svc.setExternalTiming(svc.externalResetTiming());
  assert.equal(correctionAt(50000, svc.externalTiming()), 0);
  svc.select('x:2', []);
  assert.deepEqual(svc.externalResetTiming(), NO_TIMING);
  assert.equal(svc.externalTrack().clockMs >= 0, true);
});

test('nudge and shift keep the points; the old nudge result shape is unchanged without points', () => {
  assert.deepEqual(nudged(NO_TIMING, 2), { offsetMs: 1000, rate: 1 });
  const tm = addSyncPoint(addSyncPoint(NO_TIMING, 600000, 601000).timing, 1800000, 1802000).timing;
  const sh = shifted(tm, -500);
  assert.equal(toVideoMs(600000, sh), 600500);
  assert.equal(toVideoMs(1800000, sh), 1801500);
});

test('memory: the points are remembered with the shift, validated, and dropped by a new choice', () => {
  const kv = createKeyValueStore(createMemoryLocalStore());
  const store = createChoiceStore(kv, () => 1);
  const c = { provider: 'opensubtitles', id: '7', language: 'nl', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'R', fps: null, hashMatch: false, downloads: 1, confidence: 1, featureTitle: 'F', featureYear: 2020 };
  store.set('k', c);
  const tm = addSyncPoint(addSyncPoint(NO_TIMING, 600000, 601000).timing, 1800000, 1802000).timing;
  store.setTiming('k', tm);
  assert.deepEqual(store.get('k').points, [600000, 601000, 1800000, 1802000]);
  assert.deepEqual(pointsOf(store.get('k')), tm.points);
  store.setTiming('k', { offsetMs: 500, rate: 1 });
  assert.equal(store.get('k').points, undefined);
  assert.equal(store.get('k').offsetMs, 500);
  kv.set('subs.chosen', { v: 1, items: { k: Object.assign({}, store.get('k'), { points: [5, 1, 3, 2] }) } });
  assert.equal(store.get('k'), null, 'points out of order: entry ignored');
});

test('sheet rows: AUTO SYNC, the shift with its step, drift / restart notes, reset; decimal sign per language', () => {
  assert.deepEqual(syncRows(t, null), []);
  const rows = syncRows(t, { shiftMs: -8000, stepMs: 100, points: 2, last: 'drift' });
  assert.deepEqual(rows.map((r) => r.key), [SYNC_AUTO_KEY, SYNC_SHIFT_KEY, SYNC_NOTE_KEY, SYNC_RESET_KEY]);
  assert.equal(rows[0].label, 'AUTO SYNC · pick a line');
  assert.equal(rows[1].label, 'Offset ◀ −8.0 s ▶');
  assert.equal(rows[1].hint, 'Step 0.1 s · OK changes the step');
  assert.equal(rows[2].label, 'Drift corrected with 2 points');
  assert.equal(syncRows(t, { shiftMs: 0, stepMs: 500, points: 1, last: 'restart' })[2].label, 'Earlier sync points did not fit and were replaced');
  const nl = syncRows(createTranslator('nl'), { shiftMs: 5000, stepMs: 500, points: 1, last: '' });
  assert.equal(nl[1].label, 'Verschuiving ◀ +5,0 s ▶');
  assert.equal(nl[1].hint, 'Stap 0,5 s · OK wijzigt de stap');
});

test('12: player: AUTO SYNC, ◀ ▶ steps and reset during playback; no reload, seek or pause', async () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(0);
  const fe = createFakeEngine();
  let pos = 0;
  fe.engine.timing = () => ({ positionMs: pos, durationMs: 7200000 });
  const screen = createVodPlayerScreen({
    doc, t, lifecycle: { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} },
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs: createTrackPrefs(createKeyValueStore(createMemoryLocalStore())),
    createController: () => createVodController({
      engine: fe.engine, resolve: () => Promise.resolve({ url: 'http://example.invalid/m.mkv', type: 'mkv', live: false }),
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, prepareTimeoutMs: 15000, log: createLogger(100)
    })
  }, { playlistId: 'p', ref: { kind: 'movie', id: '1', ext: 'mkv' }, title: 'Film' }, null);
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  await new Promise((r) => setTimeout(r, 5));
  fe.prepared();
  fe.picture();
  fe.setTracks([{ kind: 'audio', id: 0, language: 'eng', selected: true }]);
  const key = (k) => screen.onKey({ key: k, repeat: false });
  const names = () => root.findAll('ss-tracks__row').map((r) => r.findAll('ss-tracks__name')[0].textContent);
  const focused = () => { const r = root.findAll('ss-tracks__row').filter((x) => /is-focused/.test(x.className))[0]; return r ? r.findAll('ss-tracks__name')[0].textContent : null; };
  const goTo = (re) => { for (let i = 0; i < 40 && !re.test(focused() || ''); i++) { key('down'); } assert.match(focused(), re); };
  const lines = () => root.findAll('ss-subs__line').map((l) => l.textContent);
  const advance = (ms) => { for (let i = 0; i < ms; i += 100) { pos += 100; clock.advance(100); } };
  const srt = '1\n00:00:20,000 --> 00:00:22,000\nFirst line\n\n2\n00:00:40,000 --> 00:00:42,000\nSecond line\n';
  screen.subtitles().addExternal({ key: 'ext:t:1', provider: 'T', language: 'nl', format: 'srt', forced: false, hearingImpaired: false, name: 'R', track: buildTrack(parseSubtitle(srt).cues) });
  key('down'); key('right'); key('right'); key('ok');
  assert.equal(focused(), 'Off', 'round 1: the sheet opens on the subtitle chosen now');
  assert.match(root.findAll('ss-subs')[0].className, /ss-subs--sheet/, 'round 1: subtitles move out from under the sheet');
  goTo(/^Dutch/);
  key('ok');
  // Owner, 2026-12-04: the Sync part is closed until OK on its name row.
  assert.ok(names().includes('Sync ▸'));
  assert.ok(!names().includes('AUTO SYNC · pick a line'));
  goTo(/^Sync ▸/);
  key('ok');
  assert.equal(focused(), 'Sync ▾');
  assert.ok(names().includes('AUTO SYNC · pick a line'));
  assert.ok(names().includes('Offset ◀ 0.0 s ▶'));
  const before = fe.calls.length;
  // "First line" (file time 20 s) is spoken at 12 s: the viewer opens AUTO SYNC and presses OK.
  advance(11000);
  goTo(/^AUTO SYNC/);
  key('ok');
  assert.equal(root.findAll('ss-tracks__title')[0].textContent, 'AUTO SYNC');
  assert.match(root.findAll('ss-tracks__lead')[0].textContent, /^Pick the line with ▲▼/);
  assert.equal(focused(), '+9 s · First line', 'the next line, 9 s ahead');
  advance(1000 + REACTION_MS);
  assert.equal(focused(), '+8 s · First line', 'round 1: the times follow the playback');
  key('ok');
  assert.equal(focused(), 'Offset ◀ −8.0 s ▶');
  advance(500);
  assert.deepEqual(lines(), ['First line'], 'shown at once, 8 s earlier');
  // Manual: OK changes the step (0.5 → 1.0 s), ▶ moves 1 s later, ◀ 1 s earlier twice.
  key('ok');
  key('right');
  assert.equal(focused(), 'Offset ◀ −7.0 s ▶');
  assert.ok(root.findAll('ss-tracks__hint').some((x) => x.textContent === 'Step 1.0 s · OK changes the step'));
  key('left'); key('left');
  assert.equal(focused(), 'Offset ◀ −9.0 s ▶');
  goTo(/^Reset sync$/);
  key('ok');
  assert.ok(names().includes('Offset ◀ 0.0 s ▶'));
  // Back out of the AUTO SYNC list changes nothing.
  for (let i = 0; i < 40 && focused() !== 'AUTO SYNC · pick a line'; i++) { key('up'); }
  key('ok');
  key('back');
  assert.equal(focused(), 'AUTO SYNC · pick a line');
  assert.deepEqual(fe.calls.slice(before).filter((c) => c.op !== 'track'), [], 'no load, seek, pause or stop');
  screen.unmount && screen.unmount();
});
