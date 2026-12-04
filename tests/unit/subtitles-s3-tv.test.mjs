// Universal Subtitle Engine, S3 on the TV: TMDB ids from the provider, the anonymous installation id,
// the OpenSubtitles adapter (S1 provider interface) end to end through the real relay Worker, the
// online-subtitles controller (validation before the shared service, one request at a time, quota
// handling, no automatic retries) and the "Online subtitles" part of the player's subtitle menu.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../relay/src/worker.js';
import { SubsGate } from '../../relay/src/subs.js';
import { memoryNamespace } from '../../relay/local-relay.mjs';
import { parseVodInfo, toTmdb } from '../../src/api/xtream/xtream-types.ts';
import { iso639_1 } from '../../src/i18n/languages.ts';
import { createOpenSubtitlesProvider, installId, onlineQuery, searchTitle, confidenceOf, OPENSUBTITLES_ID } from '../../src/subtitles/opensubtitles.ts';
import { createOnlineSubtitles, SEARCH_KEY, candidateKey, externalKey, searchLanguages, visibleCandidates, preferenceAfterPick, byLanguage } from '../../src/subtitles/online.ts';
import { createSubtitleService } from '../../src/subtitles/service.ts';
import { onlineRows, candidateLabel, onlineProblem, MAX_ONLINE_ROWS, ONLINE_RESERVE } from '../../src/screens/track-sheet.ts';
import { createVodPlayerScreen } from '../../src/screens/vod-player-screen.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createTrackPrefs } from '../../src/services/track-prefs.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createHttpClient } from '../../src/api/http-client.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const t = createTranslator('en');
const BASE = 'https://pair.elitestreamplayer.com';
const IID = 'abcdefghijklmnopqrstuv';
const SRT = '1\n00:00:10,000 --> 00:00:12,000\nOnline one\n\n2\n00:00:15,000 --> 00:00:17,000\nOnline two\n';

/** XHR stand-in that sends TV requests into the real Worker (as in ai-phone-pair.test.mjs). */
function workerXhr(env, log) {
  return function () {
    return {
      readyState: 0, status: 0, responseText: '', responseURL: undefined, withCredentials: undefined, headers: {},
      onreadystatechange: null, onerror: null, ontimeout: null, onabort: null, onload: null, onprogress: null, aborted: false,
      open(m, u) { this.method = m; this.url = u; this.readyState = 1; },
      setRequestHeader(k, v) { this.headers[k] = v; },
      getResponseHeader() { return null; },
      send() {
        log.push(this.url);
        worker.fetch(new Request(this.url, { method: this.method, headers: Object.assign({ 'CF-Connecting-IP': '203.0.113.9' }, this.headers) }), env)
          .then((r) => r.text().then((txt) => {
            if (this.aborted) { return; }
            this.status = r.status; this.responseURL = this.url; this.readyState = 2;
            if (this.onreadystatechange) { this.onreadystatechange(); }
            this.responseText = txt; this.readyState = 4;
            if (this.onreadystatechange) { this.onreadystatechange(); }
            if (this.onload) { this.onload(); }
          }));
      },
      abort() { this.aborted = true; }
    };
  };
}

function relayEnv(handlers = {}) {
  const upstream = [];
  let left = 100;
  const env = { OPENSUBTITLES_API_KEY: 'K'.repeat(32), SUBS_NOW: () => Date.UTC(2026, 10, 30, 12), SUBS_SLEEP: () => Promise.resolve() };
  env.SUBS_FETCH = async (url, init) => {
    const u = new URL(url);
    upstream.push(u.href);
    if (u.pathname === '/api/v1/subtitles') {
      return (handlers.search || (() => Response.json({ data: [
        { attributes: { language: 'nl', release: 'Film.2020.NL', download_count: 40, from_trusted: true, files: [{ file_id: 501 }] } },
        { attributes: { language: 'en', release: 'Film.2020.1080p', download_count: 900, hearing_impaired: true, files: [{ file_id: 502 }] } },
        { attributes: { language: 'en', release: 'Film.2020.AI', download_count: 5, ai_translated: true, files: [{ file_id: 503 }] } }
      ] })))(u);
    }
    if (u.pathname === '/api/v1/download') {
      const b = JSON.parse(init.body);
      return (handlers.download || (() => Response.json({ link: 'https://www.opensubtitles.com/download/X/subfile/' + b.file_id + '.srt', remaining: --left, reset_time_utc: '2026-11-30T23:59:59.999Z' })))(b);
    }
    return (handlers.file || (() => new Response(SRT, { status: 200 })))(u);
  };
  env.SUBS = memoryNamespace(SubsGate, env, false);
  return { env, upstream };
}

function provider(env, log) {
  const http = createHttpClient({ xhrFactory: workerXhr(env, log) });
  return createOpenSubtitlesProvider({ http, base: BASE, installId: () => IID, now: () => Date.UTC(2026, 10, 30, 12) });
}

test('S3 TV: TMDB id from the provider details (numbers only), ISO 639-1 codes, installation id', () => {
  assert.deepEqual([toTmdb('603'), toTmdb(603), toTmdb(' 1399 '), toTmdb('tt0133093'), toTmdb(''), toTmdb('0'), toTmdb(null), toTmdb('https://x/603')], [603, 603, 1399, null, null, null, null, null]);
  assert.equal(parseVodInfo({ info: { name: 'The Matrix', tmdb_id: '603' }, movie_data: {} }).tmdbId, 603);
  assert.equal(parseVodInfo({ info: { name: 'X', tmdb: 77 }, movie_data: {} }).tmdbId, 77);
  assert.equal(parseVodInfo({ info: { name: 'X' }, movie_data: {} }).tmdbId, null);
  assert.deepEqual(['nld', 'dut', 'nl', 'eng', 'pt-BR', 'yue', 'xyz', ''].map(iso639_1), ['nl', 'nl', 'nl', 'en', 'pt', '', '', '']);
  const kv = createKeyValueStore(createMemoryLocalStore());
  const a = installId(kv, (n) => Array.from({ length: n }, (_, i) => i * 7));
  assert.match(a, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(installId(kv), a, 'made once, then kept');
  assert.match(installId(createKeyValueStore(createMemoryLocalStore())), /^[A-Za-z0-9_-]{22}$/);
});

test('S3 TV: search title cleaning and the query (TMDB id first, title + year only as a fallback)', () => {
  assert.equal(searchTitle('EN - The Matrix (1999) [4K]'), 'The Matrix');
  assert.equal(searchTitle('|NL| Amélie HD'), 'Amélie');
  assert.equal(searchTitle('★★★'), '');
  assert.deepEqual(onlineQuery({ kind: 'movie', tmdbId: 603, title: 'EN - The Matrix', year: 1999 }, ['nl', 'en', 'nl', 'fr', 'de']), { kind: 'movie', languages: ['nl', 'en', 'fr'], tmdbId: 603 });
  assert.deepEqual(onlineQuery({ kind: 'movie', tmdbId: null, title: 'EN - The Matrix (1999)', year: 1999 }, ['en']), { kind: 'movie', languages: ['en'], title: 'The Matrix', year: 1999 });
  assert.deepEqual(onlineQuery({ kind: 'episode', tmdbId: 1399, title: 'GoT', year: 2011, season: 1, episode: 3 }, ['en']), { kind: 'episode', languages: ['en'], tmdbId: 1399, season: 1, episode: 3 });
  assert.equal(onlineQuery({ kind: 'episode', tmdbId: 1399, title: 'GoT', year: null }, ['en']), null, 'an episode needs season and episode');
  assert.equal(onlineQuery({ kind: 'movie', tmdbId: null, title: '★', year: null }, ['en']), null, 'no usable title and no id');
  assert.equal(onlineQuery({ kind: 'movie', tmdbId: 1, title: 'x', year: null }, ['eng']), null, 'languages must be ISO 639-1');
  assert.equal(confidenceOf({ trusted: true, ai: false }, 'id'), 65);
  assert.equal(confidenceOf({ trusted: false, ai: true }, 'query'), 15);
});

test('S3 TV: the adapter through the real Worker — only public ids leave the TV, results ranked, download validated', async () => {
  const { env, upstream } = relayEnv();
  const log = [];
  const p = provider(env, log);
  const s = await p.search({ kind: 'movie', tmdbId: 603, languages: ['nl', 'en'] }).result;
  assert.equal(s.ok, true);
  assert.equal(log[0], BASE + '/v1/subs/search?type=movie&tmdb=603&lang=nl,en&iid=' + IID);
  assert.equal(upstream[0], 'https://api.opensubtitles.com/api/v1/subtitles?languages=en%2Cnl&tmdb_id=603&type=movie');
  // Trusted Dutch first (65, preferred language), then English (60), the AI one last (45).
  assert.deepEqual(s.candidates.map((c) => [c.id, c.language, c.confidence, c.hearingImpaired, !!c.aiTranslated]), [
    ['501', 'nl', 65, false, false], ['502', 'en', 60, true, false], ['503', 'en', 45, false, true]
  ]);
  assert.ok(s.candidates.every((c) => c.provider === OPENSUBTITLES_ID && c.confidence < 90 && !c.hashMatch));
  const d = await p.download(s.candidates[0]).result;
  assert.deepEqual(d, { ok: true, text: SRT, format: 'srt' });
  assert.equal(log[1], BASE + '/v1/subs/download?file=501&iid=' + IID);
  assert.equal(p.status().quotaRemaining, 99);
  assert.ok(log.every((u) => u.indexOf(BASE + '/v1/subs/') === 0), 'the TV only talks to the relay');
  // A title search carries the cleaned title, never a stream URL.
  await p.search({ kind: 'movie', title: 'The Matrix', year: 1999, languages: ['en'] }).result;
  assert.equal(log[2], BASE + '/v1/subs/search?type=movie&q=The%20Matrix&lang=en&iid=' + IID);
  assert.equal((await p.download({ id: '../x' }).result).ok, false, 'bad ids never sent');
  assert.equal(log.length, 3);
});

test('S3 TV: quota and provider refusals become provider errors with the retry time; the aggregator then skips the provider', async () => {
  const { env } = relayEnv({ download: () => Response.json({ remaining: -1, reset_time_utc: '2026-11-30T23:59:59.999Z' }, { status: 406 }) });
  const log = [];
  const p = provider(env, log);
  const d = await p.download({ id: '9', provider: OPENSUBTITLES_ID }).result;
  assert.equal(d.ok, false);
  assert.equal(d.error.kind, 'quota');
  assert.equal(d.error.retryAt, Date.parse('2026-11-30T23:59:59.999Z'));
  assert.equal(p.status().quotaRemaining, 0);
  assert.equal(onlineProblem(t, d.error, Date.UTC(2026, 10, 30, 12)).indexOf('Daily limit for online subtitles reached · available again at'), 0);
  // A missing key on the Worker: unavailable for the rest of the session.
  const noKey = relayEnv();
  delete noKey.env.OPENSUBTITLES_API_KEY;
  const q = provider(noKey.env, []);
  const r = await q.search({ kind: 'movie', tmdbId: 1, languages: ['en'] }).result;
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, 'unavailable');
  assert.equal(q.status().available, false);
  assert.equal(onlineProblem(t, r.error, 0), 'Online subtitles are not available');
  // A relay without the subtitle routes (not deployed yet) answers 404: shown as not available.
  const oldRelay = { SUBS: noKey.env.SUBS };
  const http = createHttpClient({ xhrFactory: workerXhr(oldRelay, []) });
  const z = createOpenSubtitlesProvider({ http, base: BASE + '/old', installId: () => IID, now: () => 0 });
  const zr = await z.search({ kind: 'movie', tmdbId: 1, languages: ['en'] }).result;
  assert.equal(zr.ok, false);
  assert.equal(zr.error.kind, 'unavailable');
  assert.equal(z.status().available, false);
});

function fakeProvider(opts = {}) {
  const calls = [];
  let st = { available: true, quotaRemaining: null, resetAt: null, lastError: null };
  const cands = opts.candidates || [
    { provider: 'opensubtitles', id: '11', language: 'en', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'Rel.A', fps: null, hashMatch: false, downloads: 9, confidence: 60 },
    { provider: 'opensubtitles', id: '12', language: 'nl', format: 'srt', forced: true, hearingImpaired: true, releaseName: 'Rel.B', fps: null, hashMatch: false, downloads: 3, confidence: 60, aiTranslated: true }
  ];
  const pending = [];
  const p = {
    id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => st,
    search(q) { calls.push({ op: 'search', q }); return { result: Promise.resolve(opts.searchFails ? { ok: false, error: opts.searchFails } : { ok: true, candidates: cands }), cancel() {} }; },
    download(c) {
      calls.push({ op: 'download', id: c.id });
      let resolve;
      const result = new Promise((r) => { resolve = r; });
      pending.push((outcome) => { if (!outcome.ok) { st = Object.assign({}, st, { lastError: outcome.error }); } resolve(outcome); });
      return { result, cancel() { calls.push({ op: 'cancel', id: c.id }); } };
    }
  };
  return { p, calls, finish: (outcome) => pending.shift()(outcome) };
}

function onlineHarness(fp, title = { kind: 'movie', tmdbId: 603, title: 'Film', year: 2020 }) {
  const clock = createFakeClock(Date.UTC(2026, 10, 30, 12));
  const engineCalls = [];
  const selected = [];
  let changes = 0;
  const svc = createSubtitleService({ selectEmbedded: (id) => engineCalls.push(id), onText() {}, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const on = createOnlineSubtitles({
    providers: [fp.p], service: svc, title: () => title, languages: () => ['en', 'nl'], durationMs: () => 7200000, tracks: () => [],
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange: () => { changes++; }, onSelected: (l) => selected.push(l),
    providerName: () => 'OpenSubtitles'
  });
  return { clock, svc, on, engineCalls, selected, changes: () => changes };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test('S3 TV: online controller — search, pick, validate, add and select; one download at a time; no automatic retries', async () => {
  const fp = fakeProvider();
  const h = onlineHarness(fp);
  assert.equal(h.on.available(), true);
  assert.equal(h.on.activate('e:3'), false, 'not an online key');
  h.on.activate(SEARCH_KEY);
  assert.equal(h.on.state().phase, 'searching');
  h.on.activate(SEARCH_KEY);
  await flush();
  assert.equal(fp.calls.filter((c) => c.op === 'search').length, 1, 'a second OK while searching is ignored');
  assert.equal(h.on.state().phase, 'results');
  const [a, b] = h.on.state().candidates;
  // Pick one: download starts; a second pick (or the same again) while it runs is ignored.
  h.on.activate(candidateKey(a));
  h.on.activate(candidateKey(a));
  h.on.activate(candidateKey(b));
  assert.equal(fp.calls.filter((c) => c.op === 'download').length, 1);
  assert.equal(h.on.state().busyKey, candidateKey(a));
  // Delivered: validated with the S1 parser, added to the service and selected (engine subtitles off).
  fp.finish({ ok: true, text: SRT, format: 'srt' });
  await flush();
  assert.equal(h.on.state().busyKey, '');
  assert.deepEqual(h.svc.active([]), { source: 'external', trackId: -1, key: externalKey(a) });
  assert.deepEqual(h.engineCalls, [-1], 'embedded subtitles switched off first (S2)');
  assert.deepEqual(h.selected, ['en'], 'language remembered');
  assert.deepEqual(h.on.state().candidates.map((c) => c.id), ['12'], 'the downloaded one leaves the result list');
  const opt = h.svc.options([]).find((o) => o.key === externalKey(a));
  assert.deepEqual([opt.provider, opt.language, opt.name, opt.format], ['OpenSubtitles', 'en', 'Rel.A', 'srt']);
  h.svc.position(10500, true);
  assert.equal(h.svc.text(''), 'Online one');
  // A broken file never reaches the service; the row says so; nothing is retried by itself.
  h.on.activate(candidateKey(b));
  fp.finish({ ok: true, text: '<html>not a subtitle</html>', format: 'srt' });
  await flush();
  assert.equal(h.on.state().failedKey, candidateKey(b));
  assert.equal(h.on.state().failed.kind, 'invalid');
  assert.equal(h.svc.options([]).length, 1);
  assert.equal(fp.calls.filter((c) => c.op === 'download').length, 2);
  // OK on the failed row tries once more (the viewer's choice).
  h.on.activate(candidateKey(b));
  assert.equal(fp.calls.filter((c) => c.op === 'download').length, 3);
  // New title: pending download cancelled, results dropped.
  h.on.reset();
  assert.deepEqual(fp.calls.pop(), { op: 'cancel', id: '12' });
  assert.equal(h.on.state().phase, 'idle');
});

test('S3 TV: after a quota refusal nothing is sent until the reset time; search errors are shown, not retried', async () => {
  const fp = fakeProvider();
  const h = onlineHarness(fp);
  h.on.activate(SEARCH_KEY);
  await flush();
  const [a, b] = h.on.state().candidates;
  h.on.activate(candidateKey(a));
  const reset = h.clock.now() + 3600000;
  fp.finish({ ok: false, error: { kind: 'quota', message: 'quota', retryAt: reset } });
  await flush();
  assert.equal(h.on.state().failed.kind, 'quota');
  h.on.activate(candidateKey(b));
  h.on.activate(candidateKey(a));
  h.on.activate(SEARCH_KEY);
  assert.equal(fp.calls.filter((c) => c.op === 'download').length, 1, 'no download while the quota is used up');
  assert.equal(fp.calls.filter((c) => c.op === 'search').length, 1, 'no search either');
  h.clock.advance(3600001);
  h.on.activate(candidateKey(b));
  assert.equal(fp.calls.filter((c) => c.op === 'download').length, 2, 'allowed again after the reset');

  const failing = fakeProvider({ searchFails: { kind: 'unavailable', message: 'provider' } });
  const h2 = onlineHarness(failing);
  h2.on.activate(SEARCH_KEY);
  await flush();
  assert.equal(h2.on.state().phase, 'error');
  assert.equal(h2.on.state().error.kind, 'unavailable');
  assert.equal(failing.calls.length, 1, 'no automatic retry');
  // No title known (e.g. started from a catch-up programme): no online part.
  assert.equal(onlineHarness(fakeProvider(), null).on.available(), false);
});

test('S3 TV: menu rows — search row text per state, results with language, flags, release and source, capped', () => {
  const c = (i, o = {}) => Object.assign({ provider: 'opensubtitles', id: String(i), language: 'en', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'R' + i, fps: null, hashMatch: false, downloads: 0, confidence: 60 }, o);
  const base = { phase: 'idle', candidates: [], busyKey: '', error: null, failedKey: '', failed: null };
  const name = () => 'OpenSubtitles';
  const now = Date.UTC(2026, 10, 30, 12);
  assert.deepEqual(onlineRows(t, base, now, name), [{ key: SEARCH_KEY, label: 'Search online subtitles', language: '' }]);
  assert.equal(onlineRows(t, Object.assign({}, base, { phase: 'searching' }), now, name)[0].label, 'Searching…');
  assert.equal(onlineRows(t, Object.assign({}, base, { phase: 'empty' }), now, name)[0].label, 'No online subtitles found · OK to search again');
  assert.equal(onlineRows(t, Object.assign({}, base, { phase: 'error', error: { kind: 'rate-limited', message: '' } }), now, name)[0].label, 'Online subtitles are busy · try again in a moment');
  assert.equal(onlineProblem(t, { kind: 'rate-limited', message: '', retryAt: now + 30000 }, now), 'Online subtitles are busy · try again in a moment', 'a short wait');
  // The hourly search limit: say until when (local time of the TV).
  const at = new Date(now + 35 * 60000);
  const hhmm = (at.getHours() < 10 ? '0' : '') + at.getHours() + ':' + (at.getMinutes() < 10 ? '0' : '') + at.getMinutes();
  assert.equal(onlineProblem(t, { kind: 'rate-limited', message: 'throttled', retryAt: now + 35 * 60000 }, now), 'Online subtitles are busy · available again at ' + hhmm);
  assert.equal(onlineProblem(createTranslator('nl'), { kind: 'rate-limited', message: 'throttled', retryAt: now + 35 * 60000 }, now), 'Online ondertitels zijn druk · weer beschikbaar om ' + hhmm);
  const many = Array.from({ length: 30 }, (_, i) => c(i));
  const rows = onlineRows(t, Object.assign({}, base, { phase: 'results', candidates: many, showAll: true, busyKey: candidateKey(many[0]), failedKey: candidateKey(many[1]), failed: { kind: 'network', message: '' } }), now, name);
  assert.equal(rows.length, 1 + MAX_ONLINE_ROWS + 1, 'opened: the results and the "show less" row');
  assert.equal(rows[1].label, 'Downloading… · EN-R0 · OS', 'no film known: the release name stands in');
  assert.equal(rows[2].label, 'Could not load · OK to try again · EN-R1 · OS');
  const closed = onlineRows(t, Object.assign({}, base, { phase: 'results', candidates: many }), now, name);
  assert.deepEqual(closed.slice(1).map((r) => r.label), ['EN-R0 · OS', 'Show all 30 subtitles ▸'], 'closed by default: the first one and "show all"');
  assert.equal(candidateLabel(t, c(5, { language: 'nl', forced: true, hearingImpaired: true, aiTranslated: true }), 'OpenSubtitles'), 'NL-R5 · Forced · SDH · AI translated · OS');
  assert.equal(candidateLabel(t, c(6, { language: 'nl', featureTitle: 'The Ghost and The Gun', featureYear: 2026 }), 'SubDL'), 'NL-The Ghost and The Gun (2026) · SubDL');
  assert.equal(createTranslator('nl')('vod.subsSearch'), 'Online ondertitels zoeken');
});

test('S3 player: Online subtitles in the real menu — search, pick, the downloaded subtitle replaces the embedded one, preference kept', async () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(Date.UTC(2026, 10, 30, 12));
  const fe = createFakeEngine();
  let pos = 0;
  fe.engine.timing = () => ({ positionMs: pos, durationMs: 7200000 });
  const fp = fakeProvider();
  const trackPrefs = createTrackPrefs(createKeyValueStore(createMemoryLocalStore()));
  trackPrefs.set({ text: 'nld' });
  const lifecycle = { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} };
  const screen = createVodPlayerScreen({
    doc, t, lifecycle, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs, subtitleProviders: [fp.p],
    createController: () => createVodController({
      engine: fe.engine, resolve: () => Promise.resolve({ url: 'http://example.invalid/m.mkv', type: 'mkv', live: false }),
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, prepareTimeoutMs: 15000, log: createLogger(100)
    })
  }, { playlistId: 'p', ref: { kind: 'xtream', id: '1', ext: 'mkv' }, title: 'Film', subs: { kind: 'movie', tmdbId: 603, title: 'Film', year: 2020 } }, null);
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  await flush();
  fe.prepared();
  fe.picture();
  fe.setTracks([{ kind: 'audio', id: 0, language: 'eng', selected: true }, { kind: 'text', id: 2, language: 'nld' }]);
  const key = (k) => screen.onKey({ key: k, repeat: false });
  // The "Subtitle look" part at the end is tested in vod-ui.test.mjs.
  const names = () => root.findAll('ss-tracks__row').map((r) => r.findAll('ss-tracks__name')[0].textContent).filter((n) => !/^(Size|Colour|Background|Position): /.test(n));
  const heads = () => root.findAll('ss-tracks__head').map((x) => x.textContent).filter((x) => x !== 'Subtitle look');
  const lines = () => root.findAll('ss-subs__line').map((l) => l.textContent);
  const trackCalls = () => fe.calls.filter((c) => c.op === 'track');
  assert.deepEqual(trackCalls().pop(), { op: 'track', kind: 'text', id: 2 }, 'saved Dutch preference applied to the embedded track (unchanged)');
  fe.emit({ type: 'subtitle', text: 'Embedded NL' });
  key('down'); key('right'); key('right'); key('ok');
  // Round 1 (2026-12-04): the sheet opens on the subtitle chosen now; counted from the top here.
  for (let i = 0; i < 30; i++) { key('up'); }
  assert.deepEqual(heads(), ['Audio', 'Subtitles', 'Online subtitles']);
  assert.deepEqual(names(), ['English', 'Off', 'Dutch', 'Search online subtitles', 'Subtitle look ▸']);
  assert.equal(fp.calls.length, 0, 'nothing is searched until the viewer asks');
  // ▼ to "Search online subtitles" (focus starts on the selected audio row), OK.
  key('down'); key('down'); key('down'); key('ok');
  await flush();
  assert.equal(fp.calls.length, 1, 'one request');
  assert.deepEqual(fp.calls[0].q, { kind: 'movie', languages: ['nl', 'en'], tmdbId: 603 }, 'saved NL preference: Dutch and English, nothing else');
  // Dutch first, English as an alternative (2026-12-01).
  // These results state no film, so none is reliable: the warning, the first one, "show all" (closed by
  // default, owner 2026-12-04).
  assert.deepEqual(names().slice(3), ['Search online subtitles', 'The right subtitle could not be verified · choose one',
    'NL-Rel.B · Forced · SDH · AI translated · OS', 'Show all 2 subtitles ▸', 'Subtitle look ▸']);
  // Open them and pick the English alternative (round 1: ▼ skips the warning, it is plain text).
  key('down'); key('down'); key('ok');
  assert.deepEqual(names().slice(5, 8), ['NL-Rel.B · Forced · SDH · AI translated · OS', 'EN-Rel.A · OS', 'Show only the best match ▾']);
  key('ok');
  assert.equal(names()[6], 'Downloading… · EN-Rel.A · OS');
  fp.finish({ ok: true, text: SRT, format: 'srt' });
  await flush();
  assert.deepEqual(trackCalls().pop(), { op: 'track', kind: 'text', id: -1 }, 'embedded subtitles off');
  assert.deepEqual(lines(), [], 'embedded cue gone at once');
  assert.equal(trackPrefs.get().text, 'nld', 'picking English keeps the saved NL preference');
  // Downloaded: now a subtitle row like any other, in the short form of its result row.
  // AUTO SYNC (2026-12-04): with an online subtitle on, the (closed) "Sync" part appears.
  assert.deepEqual(names(), ['English', 'Off', 'Dutch', 'EN-Rel.A · OS', 'Sync ▸',
    'Search online subtitles', 'The right subtitle could not be verified · choose one', 'NL-Rel.B · Forced · SDH · AI translated · OS', 'Show only the best match ▾', 'Subtitle look ▸']);
  const checked = root.findAll('ss-tracks__row').map((r) => /is-selected/.test(r.className));
  assert.deepEqual(checked, [true, false, false, true, false, false, false, false, false, false], 'one subtitle row marked');
  for (let i = 0; i < 110; i++) { pos += 100; clock.advance(100); }
  assert.deepEqual(lines(), ['Online one']);
  // The Dutch result still works as before: picked, shown, preference stays NL.
  const focusedName = () => { const r = root.findAll('ss-tracks__row').filter((x) => /is-focused/.test(x.className))[0]; return r ? r.findAll('ss-tracks__name')[0].textContent : ''; };
  for (let i = 0; i < 30; i++) { key('up'); }
  for (let i = 0; i < 20 && !/^NL-Rel\.B/.test(focusedName()); i++) { key('down'); }
  key('ok');
  assert.match(names()[7], /^Downloading… · NL-Rel\.B/);
  fp.finish({ ok: true, text: SRT.replace('Online one', 'Online een'), format: 'srt' });
  await flush();
  assert.deepEqual(root.findAll('ss-tracks__row').map((r) => /is-selected/.test(r.className)).filter(Boolean).length, 2, 'audio row + the Dutch subtitle row');
  assert.match(names().filter((n, i) => /is-selected/.test(root.findAll('ss-tracks__row')[i].className))[1], /^NL-Rel\.B · Forced · SDH · OS/);
  assert.equal(trackPrefs.get().text, 'nld');
  key('back');
  screen.destroy();
  assert.equal(clock.pending(), 0);
});

test('2026-12-01: NL preference searches NL + EN only (one request); Dutch first; English kept visible; duplicates removed; preference kept', async () => {
  // Languages: the saved language (or the interface language) plus English, never others.
  assert.deepEqual(searchLanguages('nl', 'nl'), ['nl', 'en']);
  assert.deepEqual(searchLanguages('nl', 'fr'), ['nl', 'en'], 'a French interface adds no French search');
  assert.deepEqual(searchLanguages('en', 'nl'), ['en']);
  assert.deepEqual(searchLanguages('', 'de'), ['de', 'en']);
  assert.deepEqual(searchLanguages('', ''), ['en']);
  // The real adapter through the real Worker: one request with both codes; Dutch ranked first even when
  // an English one is trusted (higher confidence) and more downloaded.
  const { env, upstream } = relayEnv({
    search: () => Response.json({ data: [
      { attributes: { language: 'en', release: 'EN.trusted', download_count: 9000, from_trusted: true, files: [{ file_id: 701 }] } },
      { attributes: { language: 'nl', release: 'NL.a', download_count: 10, files: [{ file_id: 702 }] } },
      { attributes: { language: 'en', release: 'EN.b', download_count: 50, files: [{ file_id: 703 }] } },
      { attributes: { language: 'nl', release: 'NL.b', download_count: 99, files: [{ file_id: 704 }] } },
      { attributes: { language: 'nl', release: 'NL.dup', download_count: 99, files: [{ file_id: 704 }] } }
    ] })
  });
  const log = [];
  const p = provider(env, log);
  const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: () => 0, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h) });
  let changes = 0;
  const on = createOnlineSubtitles({
    providers: [p], service: svc, title: () => ({ kind: 'movie', tmdbId: 603, title: 'Film', year: 2020 }), languages: () => searchLanguages('nl', 'nl'),
    durationMs: () => 0, tracks: () => [], now: () => Date.UTC(2026, 10, 30, 12), setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h),
    onChange: () => { changes++; }, onSelected() {}, providerName: () => 'OpenSubtitles'
  });
  on.activate(SEARCH_KEY);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(log.length, 1, 'one request from the TV');
  assert.match(log[0], /lang=nl,en&/);
  assert.equal(upstream.length, 1, 'one provider search');
  assert.match(upstream[0], /languages=en%2Cnl/);
  assert.deepEqual(on.state().candidates.map((c) => c.language + ':' + c.id), ['nl:704', 'nl:702', 'en:701', 'en:703'], 'Dutch first, duplicate file listed once');
  // English stays visible even when Dutch alone would fill the list.
  const many = [];
  for (let i = 0; i < 20; i++) { many.push({ provider: 'opensubtitles', id: 'n' + i, language: 'nl', format: 'srt', forced: false, hearingImpaired: false, releaseName: '', fps: null, hashMatch: false, downloads: 0, confidence: 60 }); }
  for (let i = 0; i < 8; i++) { many.push({ provider: 'opensubtitles', id: 'e' + i, language: 'en', format: 'srt', forced: false, hearingImpaired: false, releaseName: '', fps: null, hashMatch: false, downloads: 0, confidence: 60 }); }
  const shown = visibleCandidates(many, MAX_ONLINE_ROWS, ONLINE_RESERVE);
  assert.equal(shown.length, MAX_ONLINE_ROWS);
  assert.deepEqual([shown.filter((c) => c.language === 'nl').length, shown.filter((c) => c.language === 'en').length], [10, 5]);
  assert.equal(shown[0].language, 'nl');
  assert.equal(shown[10].language, 'en', 'Dutch rows first, then the English alternatives');
  assert.deepEqual(visibleCandidates(many.slice(17), MAX_ONLINE_ROWS, ONLINE_RESERVE).map((c) => c.language).join(''), 'nlnlnl' + 'en'.repeat(8), 'few Dutch: English fills the rest');
  // Preference rule: a saved NL is never replaced; with none saved the pick sets it (as before).
  assert.equal(preferenceAfterPick('nld', 'en'), null);
  assert.equal(preferenceAfterPick('nld', 'nl'), null);
  assert.equal(preferenceAfterPick('', 'en'), 'en');
  // byLanguage is stable (Tizen 3.0's sort is not guaranteed to be).
  const mix = [{ language: 'en', id: '1' }, { language: 'nl', id: '2' }, { language: 'en', id: '3' }, { language: 'nl', id: '4' }];
  byLanguage(mix, ['nl', 'en']);
  assert.deepEqual(mix.map((c) => c.id), ['2', '4', '1', '3']);
  on.destroy();
});
