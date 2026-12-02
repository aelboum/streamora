// AI-05: AI translation of a whole online subtitle, kept on a USB drive (docs/AI-05-PLAN.md rev 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBatchAnswer, toSrt, sourceHash, batchRequest, createTranslationJob, createTranslationStore, baseName, srtFileName,
  FALLBACK_MODEL, PACE_MS, BATCH_START, TRANSLATE_KEY, AI_NOTE_KEY
} from '../../src/subtitles/ai-translate.ts';
import { createMemoryExternalDrive } from '../../src/app/platform/memory-stores.ts';
import { aiRows } from '../../src/screens/track-sheet.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createFakeClock, flush } from '../fakes/fake-clock.mjs';

function makeCues(n, tag = '') {
  const out = [];
  for (let i = 0; i < n; i++) { out.push({ startMs: 1000 + i * 3000, endMs: 3000 + i * 3000, text: 'Line ' + i + tag + (i % 7 === 0 ? '\n- second line' : '') }); }
  return out;
}

function linesOf(req) {
  const at = req.prompt.lastIndexOf('Lines: ');
  return JSON.parse(req.prompt.slice(at + 7));
}

/** A fake AI: translates "Line" → "Regel é" (non-ASCII on purpose), or follows a script per call. */
function fakeAi(script = []) {
  const calls = [];
  const run = (req, model) => {
    const n = calls.length;
    calls.push({ req, model });
    const step = script[n];
    if (step && step.fail) { return Promise.resolve({ ok: false, code: step.fail, status: step.status || 0, retryAfterMs: step.retryAfterMs || 0, provider: 'gemini' }); }
    const lines = linesOf(req);
    let out = lines.map((l) => ({ i: l.i, t: l.t.replace('Line', 'Regel é') }));
    if (step && step.mangle) { out = step.mangle(out); }
    return Promise.resolve({ ok: true, text: JSON.stringify({ lines: out, glossary: [{ src: 'Cobb', dst: 'Cobb' }] }), provider: 'gemini', model: model || 'gemini-3.5-flash-lite', usage: { inputTokens: 100, outputTokens: 100 }, cached: false, fallback: false });
  };
  return { calls, run };
}

async function settle(clock, job, rounds = 400) {
  for (let r = 0; r < rounds; r++) {
    for (let k = 0; k < 6; k++) { await flush(); }
    const p = job.state().phase;
    if (p === 'done' || p === 'failed' || (p === 'paused' && !job.state().resumeAt)) { return; }
    clock.advance(PACE_MS);
  }
}

function newJob(cues, ai, drive, clock, extra = {}) {
  const done = [];
  const job = createTranslationJob(Object.assign({
    cues, hash: sourceHash(cues), from: 'en', to: 'nl', run: ai.run, store: createTranslationStore(drive),
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange() {}, onDone: (t) => done.push(t)
  }, extra));
  return { job, done };
}

test('ai05: answers are validated — missing, extra, reordered, duplicated, empty or marked-up lines are never accepted', () => {
  const lines = [{ i: 4, t: 'Hello there' }, { i: 5, t: 'Where?' }];
  assert.deepEqual(parseBatchAnswer('{"lines":[{"i":4,"t":"Hallo daar"},{"i":5,"t":"Waar?"}],"glossary":[{"src":"x","dst":"y"}]}', lines),
    { ok: true, texts: ['Hallo daar', 'Waar?'], glossary: [{ src: 'x', dst: 'y' }] });
  assert.equal(parseBatchAnswer('```json\n{"lines":[{"i":4,"t":"A"},{"i":5,"t":"B"}]}\n```', lines).ok, true, 'code fence tolerated');
  const bad = {
    missing: '{"lines":[{"i":4,"t":"A"}]}',
    extra: '{"lines":[{"i":4,"t":"A"},{"i":5,"t":"B"},{"i":6,"t":"C"}]}',
    reordered: '{"lines":[{"i":5,"t":"B"},{"i":4,"t":"A"}]}',
    duplicated: '{"lines":[{"i":4,"t":"A"},{"i":4,"t":"A"}]}',
    empty: '{"lines":[{"i":4,"t":"A"},{"i":5,"t":"  "}]}',
    markup: '{"lines":[{"i":4,"t":"<i>A</i>"},{"i":5,"t":"B"}]}',
    notJson: 'Sure! Here is the translation',
    noLines: '{"translation":[]}'
  };
  for (const k in bad) { assert.equal(parseBatchAnswer(bad[k], lines).ok, false, k); }
});

test('ai05: requests carry cue numbers and texts only (no times); SRT keeps the source times exactly', () => {
  const cues = makeCues(3);
  const req = batchRequest(cues.map((c, i) => ({ i, t: c.text })), 'en', 'nl', [{ src: 'Cobb', dst: 'Cobb' }], ['vorige regel']);
  assert.equal(req.json, true);
  assert.equal(req.timeoutMs, 120000);
  assert.equal(/-->|00:00/.test(req.prompt + req.system), false);
  for (const l of linesOf(req)) { assert.deepEqual(Object.keys(l).sort(), ['i', 't']); }
  assert.match(req.system, /from English into Dutch/);
  const srt = toSrt(cues, ['Een', 'Twee é', 'Drie']);
  assert.equal(srt, '1\r\n00:00:01,000 --> 00:00:03,000\r\nEen\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nTwee é\r\n\r\n3\r\n00:00:07,000 --> 00:00:09,000\r\nDrie\r\n');
  assert.equal(sourceHash(cues), sourceHash(makeCues(3)), 'same source → same hash');
  assert.notEqual(sourceHash(cues), sourceHash(makeCues(3, 'x')), 'different text → different hash');
  const shifted = makeCues(3); shifted[1].startMs++;
  assert.notEqual(sourceHash(cues), sourceHash(shifted), 'different times → different hash');
});

test('ai05: whole file in adaptive batches, saved to USB (ASCII JSON + UTF-8 SRT), then reused without any AI request', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  const cues = makeCues(700);
  const ai = fakeAi();
  const a = newJob(cues, ai, drive, clock);
  a.job.start();
  await settle(clock, a.job);
  const st = a.job.state();
  assert.equal(st.phase, 'done');
  assert.equal(st.saved, true);
  assert.equal(st.done, 700);
  assert.equal(a.done.length, 1);
  assert.equal(a.done[0][3], 'Regel é 3');
  assert.equal(a.done[0][0], 'Regel é 0\n- second line', 'line breaks and dialogue dashes kept');
  // Batches grow from 120 while answers are fast; every cue is sent exactly once.
  const sent = ai.calls.flatMap((c) => linesOf(c.req).map((l) => l.i));
  assert.equal(sent.length, 700);
  assert.equal(new Set(sent).size, 700);
  assert.equal(linesOf(ai.calls[0].req).length, BATCH_START);
  assert.ok(linesOf(ai.calls[1].req).length > BATCH_START, 'adaptive: larger after a fast answer');
  assert.ok(ai.calls.length < 700 / BATCH_START + 1);
  // Context carried: the glossary from the first answer is in the second request.
  assert.match(ai.calls[1].req.prompt, /Use these earlier choices consistently: \[\{"src":"Cobb"/);
  const base = baseName(sourceHash(cues), 'nl');
  const json = drive.peek(base + '.json');
  assert.equal(/[^\x00-\x7f]/.test(json), false, 'what the app reads back is pure ASCII');
  assert.equal(JSON.parse(json).texts[3], 'Regel é 3');
  const srt = drive.peek(base + '.srt');
  assert.match(srt, /^1\r\n00:00:01,000 --> 00:00:03,000\r\nRegel é 0\r\n- second line\r\n/);
  assert.equal(drive.peek(base + '.part.jsonl'), null, 'part file removed after the finish');
  const index = JSON.parse(drive.peek('index.json'));
  assert.equal(index.items[base].status, 'complete');
  assert.equal(index.items[base].cues, 700);
  // Same source again (a new playback): loaded from USB, no AI request at all.
  const ai2 = fakeAi();
  const b = newJob(makeCues(700), ai2, drive, clock);
  b.job.start();
  await settle(clock, b.job);
  assert.equal(b.job.state().phase, 'done');
  assert.equal(b.job.state().reused, true);
  assert.equal(ai2.calls.length, 0);
  assert.equal(b.done[0][699], 'Regel é 699');
  // A different source (one line changed) is never served the old translation.
  const other = makeCues(700); other[10].text = 'Changed';
  const ai3 = fakeAi();
  const c = newJob(other, ai3, drive, clock);
  c.job.start();
  await settle(clock, c.job);
  assert.equal(c.job.state().reused, false);
  assert.ok(ai3.calls.length > 0);
});

test('ai05: a quota stop pauses with the reset time; after a restart it resumes from the saved batches without resending them', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  const cues = makeCues(400);
  const ai = fakeAi([{}, {}, { fail: 'quota', status: 429, retryAfterMs: 3 * 3600000 }]);
  const a = newJob(cues, ai, drive, clock);
  a.job.start();
  await settle(clock, a.job, 20);
  const st = a.job.state();
  assert.equal(st.phase, 'paused');
  assert.equal(st.reason, 'quota');
  assert.ok(st.resumeAt > clock.now() + 2 * 3600000, 'reset time shown');
  assert.equal(ai.calls.length, 3, 'no retry loop');
  assert.equal(ai.calls[2].model, '', 'a 429 never switches to another model');
  const firstTwo = linesOf(ai.calls[0].req).length + linesOf(ai.calls[1].req).length;
  assert.equal(st.done, firstTwo);
  assert.equal(a.done.length, 0, 'nothing incomplete is shown');
  a.job.cancel(); // the app is closed
  // App restart: a new job for the same source picks up the part file.
  const ai2 = fakeAi();
  const b = newJob(makeCues(400), ai2, drive, clock);
  b.job.start();
  await settle(clock, b.job);
  assert.equal(b.job.state().phase, 'done');
  const resent = ai2.calls.flatMap((c) => linesOf(c.req).map((l) => l.i));
  assert.equal(resent.length, 400 - firstTwo, 'completed batches are not sent again');
  assert.equal(Math.min(...resent), firstTwo);
  assert.equal(b.done[0].length, 400);
});

test('ai05: 503 "high demand" switches to the other free Flash-Lite model for the same batch; a torn part line is ignored', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  const cues = makeCues(150);
  const ai = fakeAi([{ fail: 'unavailable', status: 503 }]);
  const a = newJob(cues, ai, drive, clock);
  a.job.start();
  await settle(clock, a.job);
  assert.equal(a.job.state().phase, 'done');
  assert.equal(ai.calls[0].model, '');
  assert.equal(ai.calls[1].model, FALLBACK_MODEL);
  assert.deepEqual(linesOf(ai.calls[1].req).map((l) => l.i), linesOf(ai.calls[0].req).map((l) => l.i), 'same batch');
  // Speed B (2026-12-01, was "stays on the fallback for this job"): only that batch used the other model.
  assert.ok(ai.calls.length >= 3, 'more than one batch');
  assert.equal(ai.calls[2].model, '', 'the next batch goes to the first model again');
  // Torn last line (drive pulled out while appending): ignored, that batch is redone.
  const cues2 = makeCues(50, 'b');
  const base = baseName(sourceHash(cues2), 'nl');
  drive.poke(base + '.part.jsonl', '{"b":[[0,"Regel 0"],[1,"Regel 1"]]}\n{"b":[[2,"Reg');
  const ai2 = fakeAi();
  const b = newJob(cues2, ai2, drive, clock);
  b.job.start();
  await settle(clock, b.job);
  assert.equal(b.job.state().phase, 'done');
  assert.equal(Math.min(...ai2.calls.flatMap((c) => linesOf(c.req).map((l) => l.i))), 2);
  assert.equal(b.done[0][0], 'Regel 0');
});

test('ai05: an invalid answer is asked once more, then the job pauses; resuming tries a smaller batch', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  const cues = makeCues(200);
  const drop = (out) => out.slice(1);
  const ai = fakeAi([{ mangle: drop }, { mangle: drop }]);
  const a = newJob(cues, ai, drive, clock);
  a.job.start();
  await settle(clock, a.job, 10);
  assert.equal(a.job.state().phase, 'paused');
  assert.equal(a.job.state().reason, 'invalid');
  assert.equal(a.job.state().resumeAt, 0, 'the viewer resumes with OK');
  assert.equal(ai.calls.length, 2, 'asked exactly twice');
  assert.equal(a.job.state().done, 0, 'nothing of the bad batch accepted');
  a.job.start(); // OK pressed
  await settle(clock, a.job);
  assert.equal(a.job.state().phase, 'done');
  assert.equal(linesOf(ai.calls[2].req).length, BATCH_START / 2);
});

test('ai05: without a USB drive it translates for this viewing only and says so; a drive lost mid-way is reported', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  drive.setState('absent');
  const ai = fakeAi();
  const a = newJob(makeCues(130), ai, drive, clock);
  a.job.start();
  await settle(clock, a.job);
  assert.equal(a.job.state().phase, 'done');
  assert.equal(a.job.state().usb, 'absent');
  assert.equal(a.job.state().saved, false);
  assert.equal(drive.writes(), 0, 'nothing written anywhere');
  // Drive present at the start, removed after the first batch: carries on, not saved, reported.
  const d2 = createMemoryExternalDrive();
  const ai2 = fakeAi();
  let n = 0;
  const b = newJob(makeCues(300), { run: (req, m) => { if (++n === 2) { d2.setState('error'); } return ai2.run(req, m); } }, d2, clock);
  b.job.start();
  await settle(clock, b.job);
  assert.equal(b.job.state().phase, 'done');
  assert.equal(b.job.state().usb, 'error');
  assert.equal(b.job.state().saved, false);
  assert.equal(b.done[0].length, 300);
  // No AI set up: fails with the reason, nothing retried.
  const noKey = fakeAi([{ fail: 'no-credentials' }]);
  const c = newJob(makeCues(20), noKey, createMemoryExternalDrive(), clock);
  c.job.start();
  await settle(clock, c.job);
  assert.equal(c.job.state().phase, 'failed');
  assert.equal(c.job.state().reason, 'no-ai');
  assert.equal(noKey.calls.length, 1);
});

test('ai05: a finish whose JSON does not read back identically is never marked complete', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  const realWrite = drive.write;
  drive.write = (name, text) => realWrite(name, name.endsWith('.json') && name !== 'index.json' ? text.slice(0, -5) : text);
  const cues = makeCues(60);
  const a = newJob(cues, fakeAi(), drive, clock);
  a.job.start();
  await settle(clock, a.job);
  assert.equal(a.job.state().phase, 'done', 'still shown for this viewing');
  assert.equal(a.job.state().saved, false);
  const base = baseName(sourceHash(cues), 'nl');
  const ix = JSON.parse(drive.peek('index.json'));
  assert.equal(ix.items[base].status, 'partial');
  assert.equal(drive.peek(base + '.srt'), null);
  assert.ok(drive.peek(base + '.part.jsonl'), 'validated batches kept for the next try');
});

test('ai05: menu rows (NL) — start, progress, pause with resume time, no USB, saved / reused notes', () => {
  const t = createTranslator('nl');
  const now = Date.UTC(2026, 11, 1, 12);
  assert.deepEqual(aiRows(t, 'nl', null, now), [{ key: TRANSLATE_KEY, label: 'Vertaal volledige ondertiteling naar Nederlands met AI', language: '' }]);
  const base = { phase: 'running', done: 820, total: 2189, reason: '', resumeAt: 0, usb: 'ready', saved: false, reused: false };
  assert.equal(aiRows(t, 'nl', base, now)[0].label, 'Vertalen naar Nederlands… 820 / 2189 regels (37 %)');
  const noUsb = aiRows(t, 'nl', Object.assign({}, base, { usb: 'absent' }), now);
  assert.deepEqual(noUsb.map((r) => r.key), [TRANSLATE_KEY, AI_NOTE_KEY]);
  assert.equal(noUsb[1].label, 'Geen USB-stick: deze vertaling wordt niet bewaard');
  const at = new Date(now + 3600000);
  const hhmm = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
  assert.equal(aiRows(t, 'nl', Object.assign({}, base, { phase: 'paused', reason: 'quota', resumeAt: now + 3600000 }), now)[0].label,
    'AI-vertaling gepauzeerd bij 37 % · AI-limiet bereikt · gaat verder om ' + hhmm);
  assert.equal(aiRows(t, 'nl', Object.assign({}, base, { phase: 'paused', reason: 'invalid' }), now)[0].label,
    'AI-vertaling gepauzeerd bij 37 % · AI-antwoord onbruikbaar · OK om verder te gaan');
  assert.equal(aiRows(t, 'nl', Object.assign({}, base, { phase: 'failed', reason: 'no-ai' }), now)[0].label, 'AI-vertaling: geen AI-sleutel ingesteld (Instellingen › AI)');
  assert.equal(aiRows(t, 'nl', Object.assign({}, base, { phase: 'done', saved: true }), now)[0].label, 'AI-vertaling bewaard op de USB-stick · verwijder de stick veilig (Bron › USB)');
  assert.equal(aiRows(t, 'nl', Object.assign({}, base, { phase: 'done', saved: true, reused: true }), now)[0].label, 'AI-vertaling geladen van de USB-stick (geen AI-verzoek)');
  assert.equal(aiRows(createTranslator('en'), 'nl', null, now)[0].label, 'Translate the full subtitle into Dutch with AI');
});

// ---- in the player: row → translation → switched to the translated subtitle ----
import { createVodPlayerScreen } from '../../src/screens/vod-player-screen.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createTrackPrefs } from '../../src/services/track-prefs.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createChoiceStore } from '../../src/subtitles/memory.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';

test('ai05 player: the row appears for an English online subtitle (target NL), the original stays on until the whole translation is validated, then it switches', async () => {
  const NOW = Date.UTC(2026, 11, 1, 12);
  const doc = createFakeDocument();
  const clock = createFakeClock(NOW);
  const fe = createFakeEngine();
  fe.engine.timing = () => ({ positionMs: 0, durationMs: 7200000 });
  const kv = createKeyValueStore(createMemoryLocalStore());
  const prefs = createTrackPrefs(kv);
  prefs.set({ text: 'nl' });
  const choices = createChoiceStore(kv, () => NOW);
  choices.set('p|movie:9', { provider: 'opensubtitles', id: '5', language: 'en', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'Rel.5', fps: null, hashMatch: false, downloads: 5, confidence: 60, featureTitle: 'Film', featureYear: 2025 });
  const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nLine two\n\n3\n00:00:05,000 --> 00:00:06,000\nBye\n';
  const prov = {
    id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError: null }),
    search() { throw new Error('no search expected'); },
    download() { return { result: Promise.resolve({ ok: true, text: SRT, format: 'srt' }), cancel() {} }; }
  };
  const ai = fakeAi();
  const drive = createMemoryExternalDrive();
  const lifecycle = { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} };
  const t = createTranslator('en');
  const screen = createVodPlayerScreen({
    doc, t, lifecycle, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs: prefs,
    subtitleProviders: [prov], subtitleChoices: choices,
    subtitleTranslate: { run: ai.run, store: createTranslationStore(drive), enabled: () => true },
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
  await new Promise((r) => setTimeout(r, 5));
  fe.prepared();
  fe.picture();
  fe.setTracks([{ kind: 'audio', id: 0, language: 'eng', selected: true }]);
  const key = (k) => screen.onKey({ key: k, repeat: false });
  const rows = () => root.findAll('ss-tracks__row');
  const names = () => rows().map((r) => r.findAll('ss-tracks__name')[0].textContent);
  const selected = () => rows().filter((r) => /is-selected/.test(r.className)).map((r) => r.findAll('ss-tracks__name')[0].textContent);
  async function activate(prefix) {
    const target = names().findIndex((n) => n.indexOf(prefix) === 0);
    assert.ok(target >= 0, 'row "' + prefix + '" in ' + JSON.stringify(names()));
    let f = rows().findIndex((r) => /is-focused/.test(r.className));
    while (f < target) { key('down'); f++; }
    while (f > target) { key('up'); f--; }
    key('ok');
    for (let k = 0; k < 6; k++) { await flush(); }
  }
  key('down'); key('right'); key('right'); key('ok');
  // Section 8.3: with no subtitle on, the automatic row is offered (it would search online first).
  assert.equal(names().filter((n) => /Translate the full subtitle/.test(n)).length, 1, 'one (automatic) row before a subtitle is on screen');
  await activate('Last chosen');
  assert.ok(names().indexOf('Translate the full subtitle into Dutch with AI') >= 0);
  await activate('Translate the full subtitle');
  assert.equal(ai.calls.length, 1, 'started by the viewer');
  assert.ok(selected().some((n) => /English/.test(n)), 'the original stays on while translating');
  for (let r = 0; r < 20 && !names().some((n) => /kept on the USB drive/.test(n)); r++) { clock.advance(PACE_MS); for (let k = 0; k < 6; k++) { await flush(); } }
  assert.ok(names().some((n) => n.indexOf('AI translation kept on the USB drive') === 0), JSON.stringify(names()));
  assert.ok(selected().some((n) => /Dutch/.test(n) && /AI-translated from English/.test(n)), 'switched to the validated translation: ' + JSON.stringify(selected()));
  assert.ok(drive.list && (await drive.list()).some((n) => /\.nl\.srt$/.test(n)), 'SRT on the drive');
  key('back');
  screen.destroy();
});

test('ai05: the .srt carries the film title (readable on a PC); the app still reads the code-named JSON', async () => {
  const h = 'abcdef0123456789abcdef0123456789';
  assert.equal(srtFileName('Amélie: Le Fabuleux / Destin?', h, 'nl'), 'Amelie Le Fabuleux Destin - abcdef01.nl.srt');
  assert.equal(srtFileName("Breaking Bad · S1 E2 Cat's in the Bag", h, 'nl'), "Breaking Bad - S1 E2 Cat's in the Bag - abcdef01.nl.srt");
  assert.equal(srtFileName('', h, 'nl'), 'abcdef0123456789.nl.srt', 'no title: the code name');
  assert.equal(srtFileName('七人の侍', h, 'nl'), 'abcdef0123456789.nl.srt', 'nothing readable left: the code name');
  assert.equal(srtFileName('x'.repeat(90), h, 'nl'), 'x'.repeat(60) + ' - abcdef01.nl.srt');
  const drive = createMemoryExternalDrive();
  const store = createTranslationStore(drive);
  const cues = makeCues(3);
  const hash = sourceHash(cues);
  const texts = ['Een', 'Twee', 'Drie'];
  await store.finish({ hash, lang: 'nl', from: 'en', provider: 'gemini', model: 'm', status: 'complete', cues: 3, at: 1, name: 'The Holdovers' }, texts, toSrt(cues, texts));
  const name = 'The Holdovers - ' + hash.slice(0, 8) + '.nl.srt';
  assert.match(drive.peek(name), /Een/);
  assert.equal(drive.peek(baseName(hash, 'nl') + '.srt'), null, 'no second, code-named copy');
  const index = JSON.parse(drive.peek('index.json'));
  assert.equal(index.items[baseName(hash, 'nl')].srt, name);
  assert.equal(index.items[baseName(hash, 'nl')].name, 'The Holdovers');
  assert.deepEqual(await store.complete(hash, 'nl', 3), texts, 'reuse reads the JSON, not the .srt');
});

test('F: titles with spaces and marks are valid names on the drive; a refused title name falls back to the code name and the translation is still complete', async () => {
  const { checkExtName } = await import('../../src/app/platform/common.ts');
  const h = 'abcdef0123456789abcdef0123456789';
  for (const n of ["Wait... What?! (2024) & Co, it's + more", '...And Justice', 'x'.repeat(90), "'71", '(500) Days', 'Lupin · S1 E2 · Chapitre 2', '']) {
    for (const l of ['nl', 'pt-br']) { checkExtName(srtFileName(n, h, l)); }
  }
  for (const bad of ['../a', 'a/b', 'a\\b', 'a:b', ' a', '.a', 'a..b', '', 'é.srt']) { assert.throws(() => checkExtName(bad), undefined, JSON.stringify(bad)); }
  const base = createMemoryExternalDrive();
  const drive = Object.assign({}, base, { write: (n, t) => / /.test(n) ? Promise.reject(new Error('refused')) : base.write(n, t) });
  const store = createTranslationStore(drive);
  const cues = makeCues(2);
  const hash = sourceHash(cues);
  await store.finish({ hash, lang: 'nl', from: 'en', provider: 'gemini', model: 'm', status: 'complete', cues: 2, at: 1, name: 'The Holdovers' }, ['Een', 'Twee'], toSrt(cues, ['Een', 'Twee']));
  assert.deepEqual(await store.complete(hash, 'nl', 2), ['Een', 'Twee']);
  assert.match(base.peek(baseName(hash, 'nl') + '.srt'), /Een/);
});

test('ai05 player: without a USB drive the translate row asks first; only a second OK starts the translation', async () => {
  const NOW = Date.UTC(2026, 11, 1, 12);
  const doc = createFakeDocument();
  const clock = createFakeClock(NOW);
  const fe = createFakeEngine();
  fe.engine.timing = () => ({ positionMs: 0, durationMs: 7200000 });
  const kv = createKeyValueStore(createMemoryLocalStore());
  const prefs = createTrackPrefs(kv);
  prefs.set({ text: 'nl' });
  const choices = createChoiceStore(kv, () => NOW);
  choices.set('p|movie:9', { provider: 'opensubtitles', id: '5', language: 'en', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'Rel.5', fps: null, hashMatch: false, downloads: 5, confidence: 60, featureTitle: 'Film', featureYear: 2025 });
  const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nBye\n';
  const prov = {
    id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError: null }),
    search() { throw new Error('no search expected'); },
    download() { return { result: Promise.resolve({ ok: true, text: SRT, format: 'srt' }), cancel() {} }; }
  };
  const ai = fakeAi();
  const drive = createMemoryExternalDrive();
  drive.setState('absent');
  const lifecycle = { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} };
  const screen = createVodPlayerScreen({
    doc, t: createTranslator('en'), lifecycle, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs: prefs,
    subtitleProviders: [prov], subtitleChoices: choices,
    subtitleTranslate: { run: ai.run, store: createTranslationStore(drive), enabled: () => true },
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
  await new Promise((r) => setTimeout(r, 5));
  fe.prepared();
  fe.picture();
  fe.setTracks([{ kind: 'audio', id: 0, language: 'eng', selected: true }]);
  const key = (k) => screen.onKey({ key: k, repeat: false });
  const rows = () => root.findAll('ss-tracks__row');
  const names = () => rows().map((r) => r.findAll('ss-tracks__name')[0].textContent);
  async function activate(prefix) {
    const target = names().findIndex((n) => n.indexOf(prefix) === 0);
    assert.ok(target >= 0, 'row "' + prefix + '" in ' + JSON.stringify(names()));
    let f = rows().findIndex((r) => /is-focused/.test(r.className));
    while (f < target) { key('down'); f++; }
    while (f > target) { key('up'); f--; }
    key('ok');
    for (let k = 0; k < 6; k++) { await flush(); }
  }
  key('down'); key('right'); key('right'); key('ok');
  await activate('Last chosen');
  await activate('Translate the full subtitle');
  assert.equal(ai.calls.length, 0, 'not started: no USB drive');
  assert.ok(names().indexOf('No USB drive: the translation will not be kept · OK to translate anyway') >= 0, JSON.stringify(names()));
  await activate('No USB drive: the translation will not be kept');
  assert.equal(ai.calls.length, 1, 'started after the second OK');
  key('back');
  screen.destroy();
});

test('ai05 speed A: cues that are still arriving are translated in full batches while reading goes on; the rest after the last cue', async () => {
  const clock = createFakeClock(Date.UTC(2026, 11, 1, 12));
  const drive = createMemoryExternalDrive();
  const all = makeCues(300);
  const fed = [];
  let reading = true;
  const ai = fakeAi();
  const a = newJob(fed, ai, drive, clock, { hash: 'a'.repeat(32), alias: 'a'.repeat(32), more: () => reading, expected: () => 300 });
  a.job.start();
  for (let k = 0; k < 6; k++) { await flush(); }
  assert.equal(a.job.state().total, 300, 'menu total = the cues expected');
  for (let i = 0; i < 100; i++) { fed.push({ ...all[i] }); a.job.fed(); }
  for (let k = 0; k < 6; k++) { await flush(); }
  assert.equal(ai.calls.length, 0, 'fewer cues than a batch: waits');
  for (let i = 100; i < 200; i++) { fed.push({ ...all[i] }); a.job.fed(); }
  for (let k = 0; k < 6; k++) { await flush(); }
  assert.equal(ai.calls.length, 1, 'a full batch is sent while reading goes on');
  assert.deepEqual(linesOf(ai.calls[0].req).map((l) => l.i), Array.from({ length: 120 }, (_, i) => i));
  for (let r = 0; r < 4; r++) { clock.advance(PACE_MS); for (let k = 0; k < 6; k++) { await flush(); } }
  assert.equal(a.job.state().phase, 'running', 'not finished while cues still arrive');
  for (let i = 200; i < 300; i++) { fed.push({ ...all[i] }); a.job.fed(); }
  reading = false;
  a.job.fed();
  await settle(clock, a.job);
  assert.equal(a.job.state().phase, 'done');
  assert.equal(a.done[0].length, 300);
  const sent = ai.calls.flatMap((c) => linesOf(c.req).map((l) => l.i));
  assert.equal(sent.length, 300, 'every cue sent once');
  assert.equal(new Set(sent).size, 300);
  assert.equal(a.done[0][299], 'Regel é 299');
});
