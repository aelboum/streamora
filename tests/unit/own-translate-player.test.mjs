// The extra translator's row in the player's track menu, next to the AI row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTranslationStore, PACE_MS } from '../../src/subtitles/ai-translate.ts';
import { createMemoryExternalDrive } from '../../src/app/platform/memory-stores.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createFakeClock, flush } from '../fakes/fake-clock.mjs';
import { createVodPlayerScreen } from '../../src/screens/vod-player-screen.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createTrackPrefs } from '../../src/services/track-prefs.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createChoiceStore } from '../../src/subtitles/memory.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';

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

async function open(withOwn) {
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
  const ownCalls = [];
  const own = withOwn ? { supports: (f, to) => f === 'en' && to === 'nl', translate: (ls) => { ownCalls.push(ls); return Promise.resolve({ ok: true, text: JSON.stringify({ lines: ls.map((l) => ({ i: l.i, t: 'NL ' + l.t })) }), provider: 'own', model: 'pilot-1', usage: { inputTokens: 0, outputTokens: 0 }, cached: false, fallback: false }); } } : null;
  const drive = createMemoryExternalDrive();
  const lifecycle = { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} };
  const t = createTranslator('en');
  const screen = createVodPlayerScreen({
    doc, t, lifecycle, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs: prefs,
    subtitleProviders: [prov], subtitleChoices: choices,
    subtitleTranslate: { run: ai.run, store: createTranslationStore(drive), own, enabled: () => true },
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
  await activate('Last chosen');
  const run = async () => { for (let r = 0; r < 20; r++) { clock.advance(PACE_MS); for (let k = 0; k < 6; k++) { await flush(); } } };
  return { names, selected, activate, run, ai, ownCalls, drive, key, screen };
}
const has = (names, s) => names.filter((n) => n.indexOf(s) === 0).length;
const OWN = 'Translate the full subtitle into Dutch with EliteStream (beta)';
const AI = 'Translate the full subtitle into Dutch with AI';

test('own row: absent without the translator; the AI row is unchanged', async () => {
  const p = await open(false);
  assert.equal(has(p.names(), OWN), 0);
  assert.equal(has(p.names(), AI), 1);
  p.screen.destroy();
});

test('own row: an extra choice; using it sends nothing to the AI, and both results can exist side by side', async () => {
  const p = await open(true);
  assert.equal(has(p.names(), OWN), 1);
  assert.equal(has(p.names(), AI), 1);
  await p.activate(OWN);
  await p.run();
  assert.equal(p.ownCalls.length, 1);
  assert.equal(p.ai.calls.length, 0, 'the AI layer was not used');
  assert.ok(p.selected().some((n) => /EliteStream translation from English/.test(n)), JSON.stringify(p.selected()));
  const original = p.names().find((n) => /^(English · SRT|EN-)/.test(n));
  assert.ok(original, JSON.stringify(p.names()));
  await p.activate(original);
  assert.equal(has(p.names(), AI), 1, JSON.stringify(p.names()));
  await p.activate(AI);
  await p.run();
  assert.equal(p.ai.calls.length, 1, 'the AI translates itself, it does not get the own result');
  assert.ok(p.selected().some((n) => /AI-translated from English/.test(n)), JSON.stringify(p.selected()));
  assert.ok(p.names().some((n) => /EliteStream translation from English/.test(n)), 'the own one is still in the menu');
  p.screen.destroy();
});
