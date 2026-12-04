// Universal Subtitle Engine, S2: the shared subtitle service (src/subtitles/service.ts), its rows in
// the Audio & subtitles sheet, and the VOD player wiring. Embedded tracks are listed first with what
// the file states; picking a subtitle never leaves two sources on screen; preferences keep their
// meaning. External subtitles are added directly here (their sources arrive in S3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSubtitleService, embeddedKey, OFF_KEY } from '../../src/subtitles/service.ts';
import { buildTrack } from '../../src/subtitles/scheduler.ts';
import { parseSubtitle } from '../../src/subtitles/parse.ts';
import { mergeProbe } from '../../src/player/track-info.ts';
import { createTrackSheet, externalLabel } from '../../src/screens/track-sheet.ts';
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

const SRT = '1\n00:00:10,000 --> 00:00:12,000\nExternal one\n\n2\n00:00:15,000 --> 00:00:17,000\nExternal two\n';
const extTrack = () => buildTrack(parseSubtitle(SRT).cues);
const external = (key = 'test:1', over = {}) => ({
  key, provider: 'Test', language: 'eng', format: 'srt', forced: false, hearingImpaired: false, name: 'Release.1080p', track: extTrack(), ...over
});

function harness() {
  const clock = createFakeClock(0);
  const calls = [];
  let texts = 0;
  const svc = createSubtitleService({
    selectEmbedded: (id) => calls.push(id),
    onText: () => { texts++; },
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer
  });
  return { clock, calls, svc, texts: () => texts };
}

const embedded = (sel = -1) => [
  { kind: 'audio', id: 0, language: 'eng', label: '', selected: true },
  { kind: 'text', id: 2, language: 'nl', label: '', selected: sel === 2, langExact: false },
  { kind: 'text', id: 3, language: 'en', label: '', selected: sel === 3, langExact: false },
  { kind: 'text', id: 4, language: 'en', label: '', selected: sel === 4, langExact: false }
];
// The file's own table (media-probe), same order: the existing file inspection fills in the facts.
const probe = [
  { kind: 'video', language: '', name: '', codec: 'h264', channels: 0, sampleRate: 0, bitrate: 0, isDefault: true, forced: false, hearingImpaired: false, enabled: true },
  { kind: 'audio', language: 'eng', name: '', codec: 'aac', channels: 2, sampleRate: 48000, bitrate: 0, isDefault: true, forced: false, hearingImpaired: false, enabled: true },
  { kind: 'text', language: 'dut', name: '', codec: 'srt', channels: 0, sampleRate: 0, bitrate: 0, isDefault: false, forced: true, hearingImpaired: false, enabled: true },
  { kind: 'text', language: 'eng', name: 'English SDH', codec: 'srt', channels: 0, sampleRate: 0, bitrate: 0, isDefault: false, forced: false, hearingImpaired: true, enabled: true },
  { kind: 'text', language: 'eng', name: '', codec: 'pgs', channels: 0, sampleRate: 0, bitrate: 0, isDefault: false, forced: false, hearingImpaired: false, enabled: true }
];

test('S2 options: embedded tracks first, in file order, with language, format, forced, SDH and picture flags from the file', () => {
  const { svc } = harness();
  svc.addExternal(external());
  const o = svc.options(mergeProbe(embedded(), probe));
  assert.deepEqual(o.map((x) => [x.source, x.key, x.trackId, x.language, x.format, x.forced, x.hearingImpaired, x.image]), [
    ['embedded', 'e:2', 2, 'dut', 'srt', true, false, false],
    ['embedded', 'e:3', 3, 'eng', 'srt', false, true, false],
    ['embedded', 'e:4', 4, 'eng', 'pgs', false, false, true],
    ['external', 'test:1', -1, 'eng', 'srt', false, false, false]
  ]);
  assert.equal(o[1].name, 'English SDH');
  assert.equal(o[3].provider, 'Test');
  // Without the file's table the engine's values stay (nothing guessed).
  const raw = svc.options(embedded());
  assert.deepEqual(raw.slice(0, 3).map((x) => [x.language, x.langExact, x.format, x.forced, x.hearingImpaired]), [
    ['nl', false, '', false, false], ['en', false, '', false, false], ['en', false, '', false, false]
  ]);
  assert.deepEqual(svc.options([]).map((x) => x.key), ['test:1'], 'no embedded tracks: only external rows');
});

test('S2 select: one source at a time; the engine is switched off before external cues start', () => {
  const { clock, calls, svc } = harness();
  svc.addExternal(external());
  svc.position(0, true);
  // Embedded track picked: the engine draws it.
  assert.equal(svc.select('e:3', embedded()), true);
  assert.deepEqual(calls, [3]);
  assert.equal(svc.text('engine cue'), 'engine cue');
  assert.deepEqual(svc.active(embedded(3)), { source: 'embedded', trackId: 3, key: 'e:3' });
  // External picked while track 3 is on: engine off first, engine cues ignored from then on.
  assert.equal(svc.select('test:1', embedded(3)), true);
  assert.deepEqual(calls, [3, -1]);
  assert.equal(svc.text('engine cue'), '', 'engine cue never drawn next to the external subtitle');
  assert.deepEqual(svc.active(embedded(3)), { source: 'external', trackId: -1, key: 'test:1' });
  const sel = svc.options(embedded(3)).filter((x) => x.selected).map((x) => x.key);
  assert.deepEqual(sel, ['test:1'], 'exactly one row is marked, even while the engine still reports track 3');
  clock.advance(10000);
  assert.equal(svc.text('engine cue'), 'External one');
  clock.advance(2000);
  assert.equal(svc.text('engine cue'), '');
  clock.advance(3500);
  assert.equal(svc.text('x'), 'External two');
  // Back to an embedded track: external cue cleared, engine selects the track, its cues show again.
  svc.select('e:2', embedded());
  assert.deepEqual(calls, [3, -1, 2]);
  assert.equal(svc.text('engine cue'), 'engine cue');
  clock.advance(60000);
  assert.equal(svc.text('engine cue'), 'engine cue', 'no external timer left behind');
  assert.equal(clock.pending(), 0);
  // Off: engine told, external stopped.
  svc.select('test:1', embedded(2));
  svc.select(OFF_KEY, embedded());
  assert.deepEqual(calls.slice(-2), [-1, -1]);
  assert.deepEqual(svc.active(embedded()), { source: 'off', trackId: -1, key: OFF_KEY });
  assert.equal(svc.text('late engine cue'), 'late engine cue', 'after Off the engine owns the (silent) subtitles again');
  assert.equal(svc.select('nope', embedded()), false, 'unknown key: nothing changes');
  assert.equal(svc.select(embeddedKey(9), embedded()), false);
});

test('S2 syncTracks: an embedded track the engine turns back on during an external subtitle is switched off, a few times at most', () => {
  const { calls, svc } = harness();
  svc.addExternal(external());
  svc.syncTracks(embedded(2));
  assert.deepEqual(calls, [], 'no external subtitle on: the engine choice is left alone');
  svc.select('test:1', embedded());
  assert.deepEqual(calls, [-1]);
  svc.syncTracks(embedded());
  assert.deepEqual(calls, [-1], 'nothing on: no call');
  for (let i = 0; i < 6; i++) { svc.syncTracks(embedded(4)); }
  assert.deepEqual(calls, [-1, -1, -1, -1], 'three re-asserts, then no loop with the engine');
  assert.equal(svc.text('engine'), '', 'its cues stay hidden regardless');
  // Switching away: the engine cue last seen during the external subtitle stays hidden until the
  // engine sends a new one (it may belong to a track that is off now).
  svc.select(OFF_KEY, []);
  assert.equal(svc.text('engine'), '');
  assert.equal(svc.text(''), '');
  assert.equal(svc.text('engine'), 'engine', 'a later cue, even with the same text, is drawn');
  assert.equal(svc.text('next'), 'next');
});

test('S2 position: repeated identical reports are ignored (no false seek between 1 s ticks)', () => {
  const { clock, svc } = harness();
  svc.addExternal(external());
  svc.select('test:1', []);
  svc.position(9000, true);
  clock.advance(1200);
  // A render for another reason repeats the 9000 ms report: the clock keeps running.
  svc.position(9000, true);
  assert.equal(svc.text(''), 'External one');
  // Pause stops it; resume continues from the reported position.
  svc.position(10500, false);
  clock.advance(5000);
  assert.equal(svc.text(''), 'External one');
  svc.position(10500, true);
  clock.advance(1600);
  assert.equal(svc.text(''), '');
  // Seek forward and back.
  svc.position(15200, true);
  assert.equal(svc.text(''), 'External two');
  svc.position(3000, true);
  assert.equal(svc.text(''), '');
  // Nudge only works for an external subtitle.
  assert.deepEqual(svc.nudge(2), { offsetMs: 1000, rate: 1 });
  svc.select(OFF_KEY, []);
  assert.equal(svc.nudge(1), null);
});

test('S2 externals: reserved keys refused, replace and remove, reset per title, destroy', () => {
  const { clock, calls, svc, texts } = harness();
  svc.addExternal(external(OFF_KEY));
  svc.addExternal(external('e:5'));
  svc.addExternal(external(''));
  assert.deepEqual(svc.options([]).map((x) => x.key), [], 'Off and embedded keys are reserved');
  svc.addExternal(external('a'));
  svc.addExternal(external('b', { language: 'fre' }));
  svc.addExternal(external('a', { language: 'ger' }));
  assert.deepEqual(svc.options([]).map((x) => x.key + ':' + x.language), ['a:ger', 'b:fre'], 'same key replaced in place');
  svc.position(10500, true);
  svc.select('b', []);
  assert.equal(svc.text(''), 'External one', 'starts at the current position');
  const before = texts();
  svc.removeExternal('b');
  assert.equal(svc.text('engine'), 'engine', 'removing the shown subtitle stops it');
  assert.ok(texts() > before, 'screen told to redraw');
  svc.select('a', []);
  svc.reset();
  assert.deepEqual(svc.options([]), [], 'next title: no externals');
  assert.equal(svc.text('engine'), 'engine');
  clock.advance(20000);
  svc.addExternal(external('c'));
  svc.select('c', []);
  svc.destroy();
  assert.equal(svc.text('engine'), 'engine');
  assert.equal(svc.select('c', []), false, 'dead service ignores picks');
  assert.equal(clock.pending(), 0, 'no timers left');
  assert.ok(calls.every((c) => c === -1));
});

test('S2 sheet: embedded rows keep their labels; external rows after them; one check mark; rows carry the option key', () => {
  const tracks = mergeProbe(embedded(), probe);
  const { svc } = harness();
  svc.addExternal(external('x:1', { hearingImpaired: true }));
  const doc = createFakeDocument();
  const sheet = createTrackSheet(doc, t);
  sheet.open(tracks, svc.options(tracks));
  const names = (s) => s.element.findAll('ss-tracks__row').map((r) => r.findAll('ss-tracks__name')[0].textContent);
  const checked = () => sheet.element.findAll('ss-tracks__row').map((r) => /is-selected/.test(r.className));
  // Same rows as before S2 when no service rows are given.
  const plain = createTrackSheet(doc, t);
  plain.open(tracks);
  const before = names(plain);
  assert.deepEqual(names(sheet).slice(0, before.length), before, 'embedded rows unchanged');
  assert.equal(names(sheet).length, before.length + 1);
  assert.equal(before[1], 'Off');
  assert.match(before[2], /^Dutch · Forced/);
  assert.match(before[3], /^English · SDH/);
  assert.match(before[4], /^English · Image · PGS/);
  assert.equal(names(sheet)[5], 'English · SDH · SRT · Release.1080p · Test');
  assert.deepEqual(checked(), [true, true, false, false, false, false]);
  // Picks return the key: Off, then the external row.
  sheet.key('down');
  assert.deepEqual(sheet.key('ok'), { kind: 'text', id: -1, language: '', key: OFF_KEY });
  for (let i = 0; i < 4; i++) { sheet.key('down'); }
  assert.deepEqual(sheet.key('ok'), { kind: 'text', id: -1, language: 'eng', key: 'x:1' });
  svc.select('x:1', tracks);
  const engineStillOn = tracks.map((x) => (x.id === 3 ? { ...x, selected: true } : x));
  sheet.update(engineStillOn, svc.options(engineStillOn));
  assert.deepEqual(checked(), [true, false, false, false, false, true], 'external marked, the engine track is not');
  assert.equal(externalLabel(t, { language: '', forced: true, hearingImpaired: false, format: 'webvtt', name: '', provider: '' }), 'Unknown language · Forced · WebVTT');
});

test('S2 player: embedded ↔ external in the real sheet never draws two sources; the language preference keeps its meaning', async () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(0);
  const fe = createFakeEngine();
  let pos = 0;
  fe.engine.timing = () => ({ positionMs: pos, durationMs: 7200000 });
  const trackPrefs = createTrackPrefs(createKeyValueStore(createMemoryLocalStore()));
  const lifecycle = { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} };
  const screen = createVodPlayerScreen({
    doc, t, lifecycle, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs,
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
  fe.setTracks([
    { kind: 'audio', id: 0, language: 'eng', selected: true },
    { kind: 'text', id: 2, language: 'nld' },
    { kind: 'text', id: 3, language: 'eng' }
  ]);
  const key = (k) => screen.onKey({ key: k, repeat: false });
  const lines = () => root.findAll('ss-subs__line').map((l) => l.textContent);
  const rows = () => root.findAll('ss-tracks__row');
  // The "Subtitle look" rows at the end are tested in vod-ui.test.mjs.
  const names = () => rows().map((r) => r.findAll('ss-tracks__name')[0].textContent).filter((n) => !/^(Size|Colour|Background|Position): /.test(n));
  const trackCalls = () => fe.calls.filter((c) => c.op === 'track');
  const advance = (ms) => { for (let i = 0; i < ms; i += 100) { pos += 100; clock.advance(100); } };
  assert.deepEqual(trackCalls(), [], 'no preference: subtitles stay off (unchanged)');

  screen.subtitles().addExternal(external('test:1', { language: 'fre' }));
  key('down'); key('right'); key('right'); key('ok');
  // Round 1 (2026-12-04): the sheet opens on the subtitle chosen now ("Off"); counted from the top here.
  for (let i = 0; i < 30; i++) { key('up'); }
  assert.deepEqual(names(), ['English', 'Off', 'Dutch', 'English', 'French · SRT · Release.1080p · Test', 'Subtitle look ▸']);
  // Embedded Dutch first.
  key('down'); key('down'); key('ok');
  assert.deepEqual(trackCalls().pop(), { op: 'track', kind: 'text', id: 2 });
  assert.equal(trackPrefs.get().text, 'nld');
  fe.emit({ type: 'subtitle', text: 'Hallo' });
  assert.deepEqual(lines(), ['Hallo']);
  // External French: engine off at once, the Dutch cue disappears, French cues follow the position.
  key('down'); key('down'); key('ok');
  assert.deepEqual(trackCalls().pop(), { op: 'track', kind: 'text', id: -1 });
  assert.deepEqual(lines(), [], 'Dutch cue gone the moment the external subtitle is picked');
  // AI-05 section 8 (D4): the saved language is the translation target, so a pick in another language keeps it.
  assert.equal(trackPrefs.get().text, 'nld', 'the saved preference is kept (and stays a language)');
  assert.deepEqual(rows().map((r) => /is-selected/.test(r.className)), [true, false, false, false, true, false, false], '(+ the closed Sync and Subtitle look rows)');
  fe.emit({ type: 'subtitle', text: 'Late Dutch cue' });
  assert.deepEqual(lines(), [], 'engine cues ignored while the external subtitle is on');
  advance(10500);
  assert.deepEqual(lines(), ['External one']);
  // The engine re-enables a track by itself: switched off again, still one source on screen.
  const n = trackCalls().length;
  fe.engine.selectTrack('text', 3);
  assert.deepEqual(trackCalls().slice(n), [{ op: 'track', kind: 'text', id: 3 }, { op: 'track', kind: 'text', id: -1 }]);
  fe.emit({ type: 'subtitle', text: 'English cue' });
  assert.deepEqual(lines(), ['External one']);
  // Back to embedded English: external cleared first, then the engine's cues.
  key('up'); key('ok');
  assert.deepEqual(trackCalls().pop(), { op: 'track', kind: 'text', id: 3 });
  assert.deepEqual(lines(), [], 'the engine cue that arrived during the external subtitle is not drawn afterwards');
  fe.emit({ type: 'subtitle', text: 'English cue 2' });
  assert.deepEqual(lines(), ['English cue 2']);
  advance(6000);
  assert.deepEqual(lines(), ['English cue 2'], 'no external cue comes back');
  assert.equal(trackPrefs.get().text, 'nld', 'AI-05 section 8 (D4): the saved language is kept');
  // Off.
  key('up'); key('up'); key('ok');
  assert.deepEqual(trackCalls().pop(), { op: 'track', kind: 'text', id: -1 });
  assert.equal(trackPrefs.get().text, '');
  key('back');
  screen.destroy();
  assert.equal(clock.pending(), 0, 'no subtitle or player timers left after the player closes');
});
