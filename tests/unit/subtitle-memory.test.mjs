// Remembered online subtitle choice per title (2026-12-01, part of S6). The TV keeps WHICH subtitle was
// chosen and the timing shift — never the subtitle text. Next time one OK loads it again without a
// search (a normal download under every quota rule) with the shift applied. A subtitle from the file
// or Off forgets it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../relay/src/worker.js';
import { SubsGate } from '../../relay/src/subs.js';
import { memoryNamespace } from '../../relay/local-relay.mjs';
import { createChoiceStore, candidateOf, MAX_REMEMBERED } from '../../src/subtitles/memory.ts';
import { createOpenSubtitlesProvider } from '../../src/subtitles/opensubtitles.ts';
import { createOnlineSubtitles, searchLanguages, SEARCH_KEY, LATER_KEY, LAST_KEY } from '../../src/subtitles/online.ts';
import { createSubtitleService } from '../../src/subtitles/service.ts';
import { onlineRows } from '../../src/screens/track-sheet.ts';
import { createVodPlayerScreen } from '../../src/screens/vod-player-screen.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createTrackPrefs } from '../../src/services/track-prefs.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore, createMemoryExternalDrive } from '../../src/app/platform/memory-stores.ts';
import { createOnlineCache, onlineFileName } from '../../src/subtitles/ai-translate.ts';
import { createHttpClient } from '../../src/api/http-client.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const t = createTranslator('en');
const NOW = Date.UTC(2026, 11, 1, 12);
const SRT = '1\n00:00:10,000 --> 00:00:12,000\nSecret line\n';
const cand = (id, extra = {}) => Object.assign({ provider: 'opensubtitles', id: String(id), language: 'nl', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'Rel.' + id, fps: null, hashMatch: false, downloads: 5, confidence: 60, featureTitle: 'Film', featureYear: 2025 }, extra);

test('memory: remembers the choice and its shift, never the subtitle text; forgets; capped; bad data ignored', () => {
  const local = createMemoryLocalStore();
  const kv = createKeyValueStore(local);
  let now = 1000;
  const store = createChoiceStore(kv, () => now);
  assert.equal(store.get('p|movie:1'), null);
  store.set('p|movie:1', cand(42));
  store.setOffset('p|movie:1', 1500);
  const r = store.get('p|movie:1');
  assert.deepEqual([r.provider, r.id, r.language, r.release, r.featureTitle, r.featureYear, r.offsetMs], ['opensubtitles', '42', 'nl', 'Rel.42', 'Film', 2025, 1500]);
  assert.deepEqual(candidateOf(r).id, '42');
  const raw = JSON.stringify(kv.get('subs.chosen', () => true, null));
  assert.equal(/Secret line|-->/.test(raw), false, 'no subtitle text stored');
  store.forget('p|movie:1');
  assert.equal(store.get('p|movie:1'), null);
  for (let i = 0; i < MAX_REMEMBERED + 5; i++) { now++; store.set('p|movie:' + i, cand(i)); }
  assert.equal(store.get('p|movie:0'), null, 'oldest dropped');
  assert.ok(store.get('p|movie:' + (MAX_REMEMBERED + 4)));
  kv.set('subs.chosen', { v: 1, items: { 'p|movie:x': { provider: 'bad provider!', id: '1', language: 'nl', offsetMs: 0, at: 1 } } });
  assert.equal(store.get('p|movie:x'), null, 'invalid entry ignored');
  assert.equal(store.get(''), null);
});

function workerXhr(env, log) {
  return function () {
    return {
      readyState: 0, status: 0, responseText: '', responseURL: undefined, withCredentials: undefined, headers: {},
      onreadystatechange: null, onerror: null, ontimeout: null, onabort: null, onload: null, onprogress: null, aborted: false,
      open(m, u) { this.method = m; this.url = u; this.readyState = 1; },
      setRequestHeader() {}, getResponseHeader() { return null; },
      send() {
        log.push(this.url);
        worker.fetch(new Request(this.url, { method: this.method, headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env).then((r) => r.text().then((txt) => {
          if (this.aborted) { return; }
          this.status = r.status; this.responseURL = this.url; this.readyState = 4; this.responseText = txt;
          if (this.onreadystatechange) { this.onreadystatechange(); }
          if (this.onload) { this.onload(); }
        }));
      },
      abort() { this.aborted = true; }
    };
  };
}

test('memory: choose + shift once; next time one OK loads it without a search, shift applied, the same file not counted again today', async () => {
  const calls = { search: 0, download: 0, file: 0 };
  const env = { OPENSUBTITLES_API_KEY: 'K'.repeat(32), SUBS_NOW: () => NOW, SUBS_SLEEP: () => Promise.resolve() };
  env.SUBS_FETCH = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/v1/subtitles') { calls.search++; return Response.json({ data: [{ attributes: { language: 'nl', release: 'Rel.7', download_count: 10, files: [{ file_id: 7 }], feature_details: { feature_type: 'Movie', title: 'Film', year: 2025, tmdb_id: 603 } } }] }); }
    if (u.pathname === '/api/v1/download') { calls.download++; return Response.json({ link: 'https://www.opensubtitles.com/download/X/subfile/7.srt', remaining: 90, reset_time_utc: '2026-12-01T23:59:59.999Z' }); }
    calls.file++;
    return new Response(SRT, { status: 200 });
  };
  env.SUBS = memoryNamespace(SubsGate, env, false);
  const kv = createKeyValueStore(createMemoryLocalStore());
  const store = createChoiceStore(kv, () => NOW);
  const KEY = 'pl|movie:603';
  function session() {
    const log = [];
    const provider = createOpenSubtitlesProvider({ http: createHttpClient({ xhrFactory: workerXhr(env, log) }), base: 'https://pair.elitestreamplayer.com', installId: () => 'abcdefghijklmnopqrstuv', now: () => NOW });
    const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: () => NOW, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h) });
    const on = createOnlineSubtitles({
      providers: [provider], service: svc, title: () => ({ kind: 'movie', tmdbId: 603, title: 'Film', year: 2025 }), languages: () => searchLanguages('nl', 'nl'),
      durationMs: () => 0, tracks: () => [], now: () => NOW, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h), onChange() {}, onSelected() {},
      providerName: () => 'OpenSubtitles',
      remembered: () => store.get(KEY), onPicked: (c) => store.set(KEY, c), onTiming: (ms) => store.setOffset(KEY, ms)
    });
    return { on, svc, log };
  }
  const settle = () => new Promise((r) => setTimeout(r, 40));
  const a = session();
  assert.equal(a.on.state().last, null, 'nothing remembered yet');
  a.on.activate(SEARCH_KEY);
  await settle();
  a.on.activate(a.on.state().bestKey);
  await settle();
  a.on.activate(LATER_KEY);
  a.on.activate(LATER_KEY);
  assert.equal(store.get(KEY).offsetMs, 1000, 'shift remembered');
  assert.deepEqual(calls, { search: 1, download: 1, file: 1 });
  // Next playback.
  const b = session();
  const rows = onlineRows(t, b.on.state(), NOW, () => 'OpenSubtitles');
  assert.deepEqual(rows.map((r) => r.key), [LAST_KEY, SEARCH_KEY]);
  assert.equal(rows[0].label, 'Last chosen: Dutch · Film (2025) · Rel.7 · OpenSubtitles');
  b.on.activate(LAST_KEY);
  await settle();
  assert.equal(calls.search, 1, 'no search for the remembered subtitle');
  // Within the hour the relay reuses its download link for this TV and file: no new provider
  // download at all, only the file is fetched again (the user pressed OK; never automatic).
  assert.equal(calls.download, 1);
  assert.equal(calls.file, 2);
  assert.equal(b.svc.active([]).source, 'external');
  assert.equal(b.svc.externalTiming().offsetMs, 1000, 'shift applied');
  assert.equal(b.on.state().last, null, 'on screen: the row is not offered again');
  const raw = JSON.stringify([...env.SUBS.objects.get('global').storage.raw()]);
  assert.match(raw, /"used":1/, 'the same file counts once a day');
});

test('Lupin B: a downloaded subtitle is kept on the USB drive (ASCII) and the remembered choice loads from it without any request', async () => {
  const calls = { search: 0, download: 0, file: 0 };
  const SRT_NL = '1\n00:00:10,000 --> 00:00:12,000\nZeg één woord\n';
  const env = { OPENSUBTITLES_API_KEY: 'K'.repeat(32), SUBS_NOW: () => NOW, SUBS_SLEEP: () => Promise.resolve() };
  env.SUBS_FETCH = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/v1/subtitles') { calls.search++; return Response.json({ data: [{ attributes: { language: 'nl', release: 'Rel.8', download_count: 10, files: [{ file_id: 8 }], feature_details: { feature_type: 'Movie', title: 'Film', year: 2025, tmdb_id: 603 } } }] }); }
    if (u.pathname === '/api/v1/download') { calls.download++; return Response.json({ link: 'https://www.opensubtitles.com/download/X/subfile/8.srt', remaining: 90, reset_time_utc: '2026-12-01T23:59:59.999Z' }); }
    calls.file++;
    return new Response(SRT_NL, { status: 200 });
  };
  env.SUBS = memoryNamespace(SubsGate, env, false);
  const kv = createKeyValueStore(createMemoryLocalStore());
  const store = createChoiceStore(kv, () => NOW);
  const drive = createMemoryExternalDrive();
  const cache = createOnlineCache(drive);
  const KEY = 'pl|movie:604';
  function session() {
    const provider = createOpenSubtitlesProvider({ http: createHttpClient({ xhrFactory: workerXhr(env, []) }), base: 'https://pair.elitestreamplayer.com', installId: () => 'abcdefghijklmnopqrstuv', now: () => NOW });
    const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: () => NOW, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h) });
    const on = createOnlineSubtitles({
      providers: [provider], service: svc, title: () => ({ kind: 'movie', tmdbId: 603, title: 'Film', year: 2025 }), languages: () => searchLanguages('nl', 'nl'),
      durationMs: () => 0, tracks: () => [], now: () => NOW, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h), onChange() {}, onSelected() {},
      providerName: () => 'OpenSubtitles', cache,
      remembered: () => store.get(KEY), onPicked: (c) => store.set(KEY, c), onTiming: (ms) => store.setOffset(KEY, ms)
    });
    return { on, svc };
  }
  const settle = () => new Promise((r) => setTimeout(r, 40));
  const a = session();
  a.on.activate(SEARCH_KEY);
  await settle();
  a.on.activate(a.on.state().bestKey);
  await settle();
  assert.deepEqual(calls, { search: 1, download: 1, file: 1 });
  const name = onlineFileName('opensubtitles', '8');
  assert.match(name, /^o-[0-9a-f]{16}\.json$/);
  const kept = drive.peek(name);
  assert.ok(kept, 'kept on the drive');
  assert.equal(/[^\x00-\x7f]/.test(kept), false, 'ASCII on the drive');
  // Next playback: one OK on "Last chosen" loads it from the drive — no search, no download, no file.
  const b = session();
  b.on.activate(LAST_KEY);
  await settle();
  assert.deepEqual(calls, { search: 1, download: 1, file: 1 }, 'nothing requested');
  assert.equal(b.svc.active([]).source, 'external');
  // A damaged copy is ignored: downloaded as before.
  drive.poke(name, '{"v":1,"provider":"opensubtitles","id":"8","format":"srt","text":');
  const c = session();
  c.on.activate(LAST_KEY);
  await settle();
  assert.equal(calls.file, 2, 'downloaded again');
  assert.equal(c.svc.active([]).source, 'external');
});

test('E: a download also gets a readable .srt with the title; without a drive it is said, and written once a drive is there', async () => {
  const drive = createMemoryExternalDrive();
  let present = false;
  let writes = 0;
  const gated = Object.assign({}, drive, { check: () => Promise.resolve(present ? 'ready' : 'absent'), write: (n, t) => { writes++; return drive.write(n, t); } });
  const cache = createOnlineCache(gated);
  const cues = [{ startMs: 1000, endMs: 2000, text: 'Zeg één woord' }];
  assert.equal(await cache.put('opensubtitles', '8', 'nl', 'srt', 'x', { name: 'Café: 2', cues }), 'absent');
  assert.equal(writes, 0);
  present = true;
  assert.equal(await cache.put('opensubtitles', '8', 'nl', 'srt', 'x', { name: 'Café: 2', cues }), 'kept');
  const srt = (await drive.list()).filter((n) => /\.srt$/.test(n));
  assert.equal(srt.length, 1);
  assert.match(srt[0], /^Cafe 2 - [0-9a-f]{8}\.nl\.srt$/);
  assert.match(drive.peek(srt[0]), /^1\r\n00:00:01,000 --> 00:00:02,000\r\nZeg één woord/);
  assert.equal(writes, 2);
  assert.equal(await cache.put('opensubtitles', '8', 'nl', 'srt', 'x', { name: 'Café: 2', cues }), 'kept');
  assert.equal(writes, 2, 'nothing written twice');
  assert.equal(await cache.put('opensubtitles', '9', 'nl', 'srt', 'y', { name: 'Café: 2', cues }), 'kept');
  assert.equal((await drive.list()).filter((n) => /\.srt$/.test(n)).length, 2, 'two subtitles of one film do not overwrite each other');
  const broken = createOnlineCache(Object.assign({}, drive, { write: () => Promise.reject(new Error('full')) }));
  assert.equal(await broken.put('opensubtitles', '10', 'nl', 'srt', 'z', { name: 'F', cues }), 'error');

  // In the menu state: not kept, then kept after the menu is opened again with a drive in.
  present = false;
  const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: () => NOW, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h) });
  const prov = { id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError: null }),
    search() { throw new Error('no'); }, download() { return { result: Promise.resolve({ ok: true, text: '1\n00:00:10,000 --> 00:00:12,000\nHi\n', format: 'srt' }), cancel() {} }; } };
  const on = createOnlineSubtitles({
    providers: [prov], service: svc, title: () => ({ kind: 'movie', tmdbId: 603, title: 'Film', year: 2025 }), languages: () => ['nl'],
    durationMs: () => 0, tracks: () => [], now: () => NOW, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h), onChange() {}, onSelected() {},
    providerName: () => 'OpenSubtitles', cache, fileTitle: () => 'Film', remembered: () => Object.assign(cand(20), { offsetMs: 0 })
  });
  const settle = () => new Promise((r) => setTimeout(r, 30));
  on.activate(LAST_KEY);
  await settle();
  assert.equal(svc.active([]).source, 'external');
  assert.equal(on.state().kept, 'absent');
  present = true;
  on.retryKeep();
  await settle();
  assert.equal(on.state().kept, 'kept');
  assert.ok((await drive.list()).some((n) => /^Film - .*\.srt$/.test(n)));
  on.reset();
  assert.equal(on.state().kept, null);
});

test('memory: in the player, picking Off or a subtitle from the file forgets the choice; titles are kept apart', async () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(NOW);
  const fe = createFakeEngine();
  fe.engine.timing = () => ({ positionMs: 0, durationMs: 7200000 });
  const kv = createKeyValueStore(createMemoryLocalStore());
  const store = createChoiceStore(kv, () => NOW);
  store.set('p|movie:9', cand(5));
  store.set('p|movie:10', cand(6));
  const prov = {
    id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError: null }),
    search() { throw new Error('no search expected'); }, download() { throw new Error('no download expected'); }
  };
  const lifecycle = { visible: () => true, online: () => true, on: () => () => {}, exit() {}, dispose() {} };
  const screen = createVodPlayerScreen({
    doc, t, lifecycle, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, trackPrefs: createTrackPrefs(kv),
    subtitleProviders: [prov], subtitleChoices: store,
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
  fe.setTracks([{ kind: 'audio', id: 0, language: 'eng', selected: true }, { kind: 'text', id: 2, language: 'nld' }]);
  const key = (k) => screen.onKey({ key: k, repeat: false });
  // The "Subtitle look" rows at the end are tested in vod-ui.test.mjs.
  const names = () => root.findAll('ss-tracks__row').map((r) => r.findAll('ss-tracks__name')[0].textContent).filter((n) => !/^(Size|Colour|Background|Position): /.test(n));
  key('down'); key('right'); key('right'); key('ok');
  assert.deepEqual(names(), ['English', 'Off', 'Dutch', 'Last chosen: Dutch · Film (2025) · Rel.5 · OpenSubtitles', 'Search online subtitles']);
  // Off (row 1): this title's choice is forgotten; another title keeps its own.
  key('down');
  key('ok');
  assert.equal(store.get('p|movie:9'), null);
  assert.ok(store.get('p|movie:10'));
  assert.deepEqual(names(), ['English', 'Off', 'Dutch', 'Search online subtitles']);
  key('back');
  screen.destroy();
});
