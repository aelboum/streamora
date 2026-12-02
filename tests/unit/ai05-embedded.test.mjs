// AI-05 section 8: embedded subtitles read from the film file and translated (docs/AI-05-PLAN.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractEmbedded, assText, languagesAgree, utf8Text } from '../../src/subtitles/embedded-extract.ts';
import { createEmbeddedTranslation, embeddedAlias } from '../../src/subtitles/embedded-translate.ts';
import { createTranslationStore, PACE_MS, TRANSLATE_KEY, AI_NOTE_KEY } from '../../src/subtitles/ai-translate.ts';
import { createMemoryExternalDrive } from '../../src/app/platform/memory-stores.ts';
import { aiRows, aiAutoRows } from '../../src/screens/track-sheet.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createFakeClock, flush } from '../fakes/fake-clock.mjs';

const MEDIA = fileURLToPath(new URL('../fixtures/media/', import.meta.url));

/**
 * Range reads of a local file, returned like the TV's XHR with x-user-defined: bytes 0x80-0xFF arrive
 * as U+F780-U+F7FF. `fail(n)` decides per request (n = 0, 1, …) whether it fails.
 */
function fileReader(name, fail = () => false) {
  const buf = readFileSync(MEDIA + name);
  const calls = [];
  const read = (a, b) => {
    const n = calls.length;
    calls.push([a, b]);
    if (fail(n)) { return Promise.resolve(null); }
    const part = buf.subarray(a, Math.min(b, buf.length - 1) + 1);
    let s = '';
    for (const x of part) { s += String.fromCharCode(x >= 0x80 ? 0xf700 + x : x); }
    return Promise.resolve({ data: s, total: buf.length });
  };
  return { read, calls };
}

function deps(read, extra = {}) {
  const waits = [];
  return Object.assign({ read, ordinal: 0, count: 1, language: 'fr', wait: (ms) => { waits.push(ms); return Promise.resolve(); }, cancelled: () => false, progress() {}, waits }, extra);
}

const FIRST = 'Café numéro 0 — ça va?\nDeuxième ligne';

test('embedded: MKV text tracks are read from the Cues index with the exact times; ASS keeps only the text', async () => {
  const srt = fileReader('embedded-subs.mkv');
  const a = await extractEmbedded(deps(srt.read, { ordinal: 0, count: 2, language: 'fr' }));
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.cues.length, 12);
  assert.deepEqual(a.cues[0], { startMs: 1000, endMs: 3000, text: FIRST }, 'UTF-8 accents survive the XHR byte form');
  assert.deepEqual(a.cues[11], { startMs: 34000, endMs: 36000, text: 'Café numéro 11 — ça va?' });
  assert.equal(a.language, 'fre');
  assert.ok(a.size > 0);
  assert.ok(a.cues.length && srt.calls.length <= 20, 'about one request per cue: ' + srt.calls.length);
  const ass = await extractEmbedded(deps(fileReader('embedded-subs.mkv').read, { ordinal: 1, count: 2, language: 'en' }));
  assert.equal(ass.ok, true, JSON.stringify(ass));
  assert.deepEqual(ass.cues.map((c) => c.text), a.cues.map((c) => c.text), 'ASS fields and markup removed');
  assert.equal(assText('0,0,Default,,0,0,0,,{\\i1}Hi,\\Nthere'), '{\\i1}Hi,\nthere');
});

test('embedded: MP4 tx3g samples are read in merged requests with their times', async () => {
  const r = fileReader('embedded-subs.mp4');
  const x = await extractEmbedded(deps(r.read, { language: 'fre' }));
  assert.equal(x.ok, true, JSON.stringify(x));
  assert.equal(x.cues.length, 12);
  assert.deepEqual(x.cues[0], { startMs: 1000, endMs: 3000, text: FIRST });
  assert.ok(r.calls.length < 12, 'neighbouring samples share a request: ' + r.calls.length);
});

test('embedded: the engine track must match the file (count and language); text that is not UTF-8 is refused (D14)', async () => {
  assert.equal((await extractEmbedded(deps(fileReader('embedded-subs.mkv').read, { ordinal: 0, count: 3 }))).reason, 'no-track', 'different number of tracks');
  assert.equal((await extractEmbedded(deps(fileReader('embedded-subs.mkv').read, { ordinal: 0, count: 2, language: 'de' }))).reason, 'no-track', 'language does not agree');
  assert.equal((await extractEmbedded(deps(fileReader('embedded-cp1252.mkv').read))).reason, 'not-utf8');
  assert.equal(languagesAgree('fr', 'fre'), true, "AVPlay's two-letter cut");
  assert.equal(languagesAgree('', 'ger'), true);
  assert.equal(languagesAgree('en', 'fre'), false);
  assert.equal(utf8Text('caf\xc3\xa9'), 'café');
  assert.equal(utf8Text('caf\xe9'), null);
});

test('embedded: failed requests pause every 3 in a row and stop after 10; a cancelled read stops at once', async () => {
  let failsLeft = 4;
  // Request 5 fails 4 times in a row (the same range is asked again): one 5 s pause, then it continues.
  const flaky = fileReader('embedded-subs.mkv', (n) => n >= 5 && failsLeft-- > 0);
  const d1 = deps(flaky.read, { ordinal: 0, count: 2 });
  const ok = await extractEmbedded(d1);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.cues.length, 12, 'no cue skipped');
  assert.deepEqual(d1.waits, [5000]);
  const dead = fileReader('embedded-subs.mkv', (n) => n >= 3);
  const d2 = deps(dead.read, { ordinal: 0, count: 2 });
  const bad = await extractEmbedded(d2);
  assert.equal(bad.reason, 'read');
  assert.deepEqual(d2.waits, [5000, 5000, 5000], 'a pause after every 3 failures, stop at 10');
  let stop = false;
  const d3 = deps(fileReader('embedded-subs.mkv').read, { ordinal: 0, count: 2, progress: (done) => { if (done >= 3) { stop = true; } }, cancelled: () => stop });
  assert.equal((await extractEmbedded(d3)).reason, 'cancelled');
});

/** Fake AI: "Café" → "Koffie", every line kept in order. */
function fakeAi() {
  const calls = [];
  const run = (req, model) => {
    calls.push({ req, model });
    const at = req.prompt.lastIndexOf('Lines: ');
    const lines = JSON.parse(req.prompt.slice(at + 7));
    const out = lines.map((l) => ({ i: l.i, t: l.t.replace('Café', 'Koffie') }));
    return Promise.resolve({ ok: true, text: JSON.stringify({ lines: out, glossary: [] }), provider: 'gemini', model: model || 'gemini-3.5-flash-lite', usage: { inputTokens: 1, outputTokens: 1 }, cached: false, fallback: false });
  };
  return { calls, run };
}

async function settle(clock, job, rounds = 200) {
  for (let r = 0; r < rounds; r++) {
    for (let k = 0; k < 8; k++) { await flush(); }
    const p = job.state().phase;
    if (p === 'done' || p === 'failed' || (p === 'paused' && !job.state().resumeAt)) { return; }
    clock.advance(PACE_MS);
  }
}

test('embedded translation: read, translated, kept on USB with its times; the next viewing finds it by alias without reading the film', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  const ai = fakeAi();
  const done = [];
  const make = (read) => createEmbeddedTranslation({
    read, ordinal: 0, count: 2, language: 'fr', title: 'p|movie:9', to: 'nl', run: ai.run, store: createTranslationStore(drive),
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange() {}, onDone: (cues, from) => done.push({ cues, from })
  });
  const job = make(fileReader('embedded-subs.mkv').read);
  assert.equal(job.state().phase, 'idle');
  job.start();
  await settle(clock, job);
  assert.equal(job.state().phase, 'done', JSON.stringify(job.state()));
  assert.equal(job.state().saved, true);
  assert.equal(done.length, 1);
  assert.equal(done[0].from, 'fr');
  assert.deepEqual(done[0].cues[0], { startMs: 1000, endMs: 3000, text: 'Koffie numéro 0 — ça va?\nDeuxième ligne' });
  const files = await drive.list();
  assert.ok(files.some((n) => /\.times\.json$/.test(n)), 'source times kept: ' + JSON.stringify(files));
  const index = JSON.parse(drive.peek('index.json'));
  const alias = embeddedAlias('p|movie:9', readFileSync(MEDIA + 'embedded-subs.mkv').length, 0, 2, 'fr');
  assert.ok(Object.values(index.items).some((m) => m.alias === alias && m.status === 'complete'));
  assert.doesNotMatch(drive.peek('index.json'), /http|movie:9/, 'no URL or title key on the drive, only the alias hash');
  // Second viewing: one request for the file size, no AI request.
  const aiBefore = ai.calls.length;
  const again = fileReader('embedded-subs.mkv');
  const job2 = make(again.read);
  job2.start();
  await settle(clock, job2);
  assert.equal(job2.state().phase, 'done');
  assert.equal(job2.state().reused, true);
  assert.equal(again.calls.length, 1, 'only the size was read');
  assert.equal(ai.calls.length, aiBefore, 'no AI request');
  assert.deepEqual(done[1].cues, done[0].cues);
});

test('embedded translation: an unreadable track is final ("unusable"); a server that keeps failing pauses (OK tries again)', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const ai = fakeAi();
  const base = { ordinal: 0, count: 1, language: 'fr', title: 't', to: 'nl', run: ai.run, store: createTranslationStore(null), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange() {}, onDone() {} };
  const j1 = createEmbeddedTranslation(Object.assign({ read: fileReader('embedded-cp1252.mkv').read }, base));
  j1.start();
  await settle(clock, j1);
  assert.equal(j1.state().phase, 'failed');
  assert.equal(j1.state().reason, 'unusable');
  const j2 = createEmbeddedTranslation(Object.assign({ read: fileReader('embedded-subs.mkv', () => true).read }, base));
  j2.start();
  await settle(clock, j2);
  assert.equal(j2.state().phase, 'paused');
  assert.equal(j2.state().reason, 'network');
  assert.equal(ai.calls.length, 0);
});

test('embedded rows (NL): reading progress, unusable note, the automatic row while no subtitle is on', () => {
  const t = createTranslator('nl');
  const st = (o) => Object.assign({ phase: 'idle', done: 0, total: 0, reason: '', resumeAt: 0, usb: 'ready', saved: false, reused: false }, o);
  assert.equal(aiRows(t, 'nl', st({ phase: 'extracting', done: 420, total: 1350 }), 0)[0].label, 'Ondertitel uit de film halen… 420 / 1350');
  const u = aiRows(t, 'nl', st({ phase: 'failed', reason: 'unusable' }), 0);
  assert.deepEqual(u.map((r) => [r.key, r.label]), [[AI_NOTE_KEY, 'Deze ondertitel kan niet uit de film worden gelezen']]);
  assert.deepEqual(aiAutoRows(t, 'nl', 'idle').map((r) => r.key), [TRANSLATE_KEY]);
  assert.equal(aiAutoRows(t, 'nl', 'searching')[0].label, 'Ondertitel zoeken om te vertalen…');
  assert.equal(aiAutoRows(t, 'nl', 'nothing')[1].label, 'Geen ondertitel gevonden om te vertalen');
});

// ---- in the player: an embedded French track → translated into NL → switched ----
import { createVodPlayerScreen } from '../../src/screens/vod-player-screen.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createTrackPrefs } from '../../src/services/track-prefs.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';

function playerWith(prefs, ai, drive, read, providers = [], choices = undefined) {
  const NOW = Date.UTC(2026, 11, 1, 12);
  const doc = createFakeDocument();
  const clock = createFakeClock(NOW);
  const fe = createFakeEngine();
  fe.engine.timing = () => ({ positionMs: 0, durationMs: 7200000 });
  const lifecycle = { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} };
  const screen = createVodPlayerScreen({
    doc, t: createTranslator('en'), lifecycle, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs: prefs, subtitleProviders: providers, subtitleChoices: choices,
    subtitleTranslate: { run: ai.run, store: createTranslationStore(drive), enabled: () => true, readRange: () => read },
    createController: () => createVodController({
      engine: fe.engine, resolve: () => Promise.resolve({ url: 'http://example.invalid/m.mkv', type: 'mkv', live: false }),
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, prepareTimeoutMs: 15000, log: createLogger(100)
    })
  }, {
    playlistId: 'p', ref: { kind: 'xtream', id: '9', ext: 'mkv' }, title: 'Film', subs: { kind: 'movie', tmdbId: 603, title: 'Film', year: 2025 },
    progress: { key: 'movie:9', section: 'movie', title: 'Film', sub: '', poster: '', item: { id: '9', name: 'Film', categoryId: '1', adult: false } }
  }, null);
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  const key = (k) => screen.onKey({ key: k, repeat: false });
  const rows = () => root.findAll('ss-tracks__row');
  const names = () => rows().map((r) => r.findAll('ss-tracks__name')[0].textContent);
  const selected = () => rows().filter((r) => /is-selected/.test(r.className)).map((r) => r.findAll('ss-tracks__name')[0].textContent);
  async function activate(match) {
    const target = names().findIndex((n) => match.test(n));
    assert.ok(target >= 0, 'row ' + match + ' in ' + JSON.stringify(names()));
    let f = rows().findIndex((r) => /is-focused/.test(r.className));
    while (f < target) { key('down'); f++; }
    while (f > target) { key('up'); f--; }
    key('ok');
    for (let k = 0; k < 8; k++) { await flush(); }
  }
  async function untilRow(match) {
    for (let r = 0; r < 60 && !names().some((n) => match.test(n)); r++) { clock.advance(PACE_MS); for (let k = 0; k < 8; k++) { await flush(); } }
  }
  async function start(tracks) {
    await new Promise((r) => setTimeout(r, 5));
    fe.prepared();
    fe.picture();
    fe.setTracks(tracks);
    key('down'); key('right'); key('right'); key('right'); key('ok');
  }
  return { screen, key, names, selected, activate, untilRow, start };
}

const TRACKS = [
  { kind: 'audio', id: 0, language: 'eng', selected: true },
  { kind: 'text', id: 1, language: 'fr', selected: false },
  { kind: 'text', id: 2, language: 'en', selected: false }
];

test('embedded player: picking the French track keeps NL as the target; the row reads and translates it, then switches', async () => {
  const prefs = createTrackPrefs(createKeyValueStore(createMemoryLocalStore()));
  prefs.set({ text: 'nl' });
  const ai = fakeAi();
  const drive = createMemoryExternalDrive();
  const p = playerWith(prefs, ai, drive, fileReader('embedded-subs.mkv').read);
  await p.start(TRACKS);
  assert.equal(p.names().filter((n) => n === 'Translate the full subtitle into Dutch with AI').length, 1, 'automatic row: ' + JSON.stringify(p.names()));
  await p.activate(/^French/);
  assert.equal(prefs.get().text, 'nld', 'picking French keeps NL as the saved language (the target)');
  await p.activate(/^Translate the full subtitle into Dutch/);
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.names().some((n) => n.indexOf('AI translation kept on the USB drive') === 0), JSON.stringify(p.names()));
  assert.ok(p.selected().some((n) => /Dutch/.test(n) && /AI-translated from French/.test(n)), JSON.stringify(p.selected()));
  assert.ok(ai.calls.length >= 1);
  p.key('back');
  p.screen.destroy();
});

test('embedded player: with no subtitle on, the automatic row picks the English track, shows it and translates it', async () => {
  const prefs = createTrackPrefs(createKeyValueStore(createMemoryLocalStore()));
  prefs.set({ text: 'nl' });
  const ai = fakeAi();
  // The English track of the fixture is its second one (ASS).
  const p = playerWith(prefs, ai, createMemoryExternalDrive(), fileReader('embedded-subs.mkv').read);
  await p.start(TRACKS);
  await p.activate(/^Translate the full subtitle into Dutch/);
  assert.ok(p.selected().some((n) => /^English/.test(n)), 'the English track is put on: ' + JSON.stringify(p.selected()));
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.selected().some((n) => /Dutch/.test(n) && /AI-translated from English/.test(n)), JSON.stringify(p.selected()));
  p.key('back');
  p.screen.destroy();
});

test('online fallback (section 8.3): no embedded track, nothing on: the row searches online, takes the English subtitle and translates it', async () => {
  const prefs = createTrackPrefs(createKeyValueStore(createMemoryLocalStore()));
  prefs.set({ text: 'nl' });
  const ai = fakeAi();
  const SRT = ['1', '00:00:01,000 --> 00:00:02,000', 'Café one', '', '2', '00:00:03,000 --> 00:00:04,000', 'Café two', ''].join('\n');
  const searches = [];
  const prov = {
    id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError: null }),
    search(q) {
      searches.push(q);
      return { result: Promise.resolve({ ok: true, candidates: [{ provider: 'opensubtitles', id: '11', language: 'en', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'Rel.A', fps: null, hashMatch: true, downloads: 9, confidence: 90 }] }), cancel() {} };
    },
    download() { return { result: Promise.resolve({ ok: true, text: SRT, format: 'srt' }), cancel() {} }; }
  };
  const p = playerWith(prefs, ai, createMemoryExternalDrive(), null, [prov]);
  await p.start([{ kind: 'audio', id: 0, language: 'eng', selected: true }]);
  await p.activate(/^Translate the full subtitle into Dutch/);
  for (let k = 0; k < 20; k++) { await flush(); }
  assert.equal(searches.length, 1, 'one online search');
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.selected().some((n) => /Dutch/.test(n) && /AI-translated from English/.test(n)), JSON.stringify(p.selected()) + ' ' + JSON.stringify(p.names()));
  assert.ok(ai.calls.length >= 1);
  p.key('back');
  p.screen.destroy();
});

// ---- 2026-12-02 A, B, D: every download can be translated, into any language, before the film is read ----
import { createChoiceStore } from '../../src/subtitles/memory.ts';

const cand = (id, language) => ({ provider: 'opensubtitles', id, language, format: 'srt', forced: false, hearingImpaired: false, releaseName: 'Rel.' + id, fps: null, hashMatch: false, downloads: 5, confidence: 60, featureTitle: 'Film', featureYear: 2025 });
const srtOf = (w) => ['1', '00:00:01,000 --> 00:00:02,000', w + ' one', '', '2', '00:00:03,000 --> 00:00:04,000', w + ' two', ''].join('\n');
function provider(ok) {
  return {
    id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError: null }),
    search() { return { result: Promise.resolve({ ok: true, candidates: [] }), cancel() {} }; },
    download(c) { return { result: Promise.resolve(ok ? { ok: true, text: srtOf(c.language), format: 'srt' } : { ok: false, error: { kind: 'network', message: 'x' } }), cancel() {} }; }
  };
}
function setup({ ok = true, text = 'nl' } = {}) {
  const kv = createKeyValueStore(createMemoryLocalStore());
  const prefs = createTrackPrefs(kv);
  prefs.set({ text });
  const choices = createChoiceStore(kv, () => Date.UTC(2026, 11, 1, 12));
  choices.set('p|movie:9', cand('5', 'en'));
  const ai = fakeAi();
  const file = fileReader('embedded-subs.mkv');
  let reads = 0;
  const read = (...a) => { reads++; return file.read(...a); };
  const p = playerWith(prefs, ai, createMemoryExternalDrive(), read, [provider(ok)], choices);
  return { p, ai, reads: () => reads };
}

test('D: the remembered download is translated without reading the film, though the film has text tracks', async () => {
  const { p, reads } = setup();
  await p.start(TRACKS);
  await p.activate(/^Translate the full subtitle into Dutch/);
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.selected().some((n) => /Dutch/.test(n) && /AI-translated from English/.test(n)), JSON.stringify(p.selected()));
  assert.equal(reads(), 0, 'the film is not read');
  p.key('back'); p.screen.destroy();
});

test('D: a remembered download that cannot be fetched falls back to the subtitle in the film', async () => {
  const { p, reads } = setup({ ok: false });
  await p.start(TRACKS);
  await p.activate(/^Translate the full subtitle into Dutch/);
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.selected().some((n) => /Dutch/.test(n)), JSON.stringify(p.selected()) + JSON.stringify(p.names()));
  assert.ok(reads() > 0);
  p.key('back'); p.screen.destroy();
});

test('D: with a film subtitle on screen and a download present, the download is translated', async () => {
  const { p, reads } = setup();
  await p.start(TRACKS);
  await p.activate(/^Last chosen/);
  await p.activate(/^French/);
  await p.activate(/^Translate the full subtitle into Dutch/);
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.selected().some((n) => /AI-translated from English/.test(n)), JSON.stringify(p.selected()));
  assert.equal(reads(), 0);
  p.key('back'); p.screen.destroy();
});

test('A: Off stops a running translation and nothing comes back by itself; the earlier download can be translated again', async () => {
  const { p, reads } = setup();
  await p.start(TRACKS);
  await p.activate(/^Last chosen/);
  await p.activate(/^Off/);
  await p.activate(/^Translate the full subtitle into Dutch/);
  await p.activate(/^Off/);
  await p.untilRow(/never/);
  assert.ok(p.selected().some((n) => /^Off/.test(n)), JSON.stringify(p.selected()));
  await p.activate(/^Translate the full subtitle into Dutch/);
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.selected().some((n) => /AI-translated from English/.test(n)), JSON.stringify(p.selected()));
  assert.equal(reads(), 0);
  p.key('back'); p.screen.destroy();
});

test('B: an English download with English saved goes into another language, then into a third one from the same source', async () => {
  const { p, reads } = setup({ text: 'en' });
  await p.start([TRACKS[0]]);
  await p.activate(/^Last chosen/);
  assert.equal(p.names().filter((n) => /^Translate the full subtitle/.test(n)).length, 0, 'already the saved language');
  await p.activate(/^Translate into another language/);
  assert.equal(p.names().indexOf('Translate into English'), -1);
  await p.activate(/^Translate into French/);
  await p.untilRow(/kept on the USB drive/);
  assert.ok(p.selected().some((n) => /French/.test(n) && /AI-translated from English/.test(n)), JSON.stringify(p.selected()));
  await p.activate(/^Translate into another language/);
  await p.activate(/^Translate into German/);
  await p.untilRow(/never/);
  assert.ok(p.selected().some((n) => /German/.test(n) && /AI-translated from English/.test(n)), JSON.stringify(p.selected()));
  assert.equal(reads(), 0);
  p.key('back'); p.screen.destroy();
});
