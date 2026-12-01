// "build 2" (2026-12-01): exact subtitle matches by file fingerprint (OpenSubtitles movie hash), only
// results for the right film, film title and year in the rows, and the earlier / later timing rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../relay/src/worker.js';
import { SubsGate } from '../../relay/src/subs.js';
import { memoryNamespace } from '../../relay/local-relay.mjs';
import { movieHash, fileFingerprint, HASH_CHUNK } from '../../src/subtitles/moviehash.ts';
import { createOpenSubtitlesProvider, filmMatches, sameTitle, titleWords, EXACT_CONFIDENCE } from '../../src/subtitles/opensubtitles.ts';
import { createOnlineSubtitles, SEARCH_KEY, EARLIER_KEY, LATER_KEY, FINGERPRINT_WAIT_MS } from '../../src/subtitles/online.ts';
import { createSubtitleService } from '../../src/subtitles/service.ts';
import { buildTrack } from '../../src/subtitles/scheduler.ts';
import { parseSubtitle } from '../../src/subtitles/parse.ts';
import { onlineRows, candidateLabel } from '../../src/screens/track-sheet.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createHttpClient } from '../../src/api/http-client.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const t = createTranslator('en');
const BASE = 'https://pair.elitestreamplayer.com';
const IID = 'abcdefghijklmnopqrstuv';
const SRT = '1\n00:00:10,000 --> 00:00:12,000\nOne\n';

/** Reference movie hash with BigInt (independent of the ES5 implementation). */
function refHash(bytesFirst, bytesLast, size) {
  let h = BigInt(size);
  for (const b of [bytesFirst, bytesLast]) {
    for (let i = 0; i + 8 <= b.length; i += 8) {
      let w = 0n;
      for (let k = 7; k >= 0; k--) { w = (w << 8n) | BigInt(b[i + k]); }
      h = (h + w) & 0xffffffffffffffffn;
    }
  }
  return h.toString(16).padStart(16, '0');
}
function rnd(n, seed) {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; out[i] = x >>> 24; }
  return out;
}
const bin = (u8) => Array.from(u8, (c) => String.fromCharCode(c)).join('');

test('build 2: movie hash equals a BigInt reference; fingerprint reads first and last 64 KB only', async () => {
  for (const [seed, size] of [[1, 131072], [7, 1500000123], [42, 7516192768 + 5]]) {
    const a = rnd(HASH_CHUNK, seed);
    const b = rnd(HASH_CHUNK, seed + 1);
    assert.equal(movieHash(bin(a), bin(b), size), refHash(a, b, size), 'size ' + size);
  }
  // All bytes 0xff: every word carries into the high half.
  const ff = new Uint8Array(HASH_CHUNK).fill(255);
  assert.equal(movieHash(bin(ff), bin(ff), 200000), refHash(ff, ff, 200000));
  // Over a range reader: two reads, total size from Content-Range.
  const size = 5000000;
  const first = rnd(HASH_CHUNK, 3);
  const last = rnd(HASH_CHUNK, 4);
  const reads = [];
  const read = (s, e) => { reads.push([s, e]); return Promise.resolve({ data: bin(s === 0 ? first : last), total: size }); };
  assert.deepEqual(await fileFingerprint(read), { hash: refHash(first, last, size), size });
  assert.deepEqual(reads, [[0, 65535], [size - 65536, size - 1]]);
  // Too small, no ranges, short read: no fingerprint (search goes on without it).
  assert.equal(await fileFingerprint(() => Promise.resolve({ data: bin(first), total: 100000 })), null);
  assert.equal(await fileFingerprint(() => Promise.resolve(null)), null);
  assert.equal(await fileFingerprint(() => Promise.resolve({ data: 'short', total: size })), null);
  assert.equal(await fileFingerprint(() => Promise.reject(new Error('x'))), null);
});

test('build 2: only results for the right film — titles, years, TMDB ids, episodes', () => {
  assert.deepEqual(titleWords('The Last Shot'), ['last', 'shot']);
  assert.deepEqual(titleWords('Amélie & Co.'), ['amelie', 'and', 'co']);
  assert.equal(sameTitle('Last Shot', 'The Last Shot'), true);
  assert.equal(sameTitle('Last Shot', 'The Long Shot'), false);
  assert.equal(sameTitle('Last Shot', 'Silent Shot'), false);
  assert.equal(sameTitle('John Wick 4', 'John Wick: Chapter 4'), true);
  assert.equal(sameTitle('Shot', 'One Shot with Ed Sheeran and Friends'), false, 'too many extra words');
  const byTitle = { kind: 'movie', title: 'Last Shot', year: 2025, languages: ['nl', 'en'] };
  assert.equal(filmMatches({ title: 'The Last Shot', year: 2025, tmdb: 1418297, season: null, episode: null }, byTitle), true);
  assert.equal(filmMatches({ title: 'The Long Shot', year: 2025, tmdb: 1468488, season: null, episode: null }, byTitle), false);
  assert.equal(filmMatches({ title: 'The Last Shot', year: 2019, tmdb: 1, season: null, episode: null }, byTitle), false, 'other year');
  assert.equal(filmMatches(null, byTitle), true, 'nothing stated: kept');
  const byId = { kind: 'movie', tmdbId: 603, languages: ['en'] };
  assert.equal(filmMatches({ title: 'Whatever', year: 1999, tmdb: 603, season: null, episode: null }, byId), true);
  assert.equal(filmMatches({ title: 'Vikings', year: 2014, tmdb: 44217, season: 2, episode: 1 }, byId), false, 'fingerprint collision from another film');
  const ep = { kind: 'episode', tmdbId: 1399, season: 1, episode: 3, languages: ['en'] };
  assert.equal(filmMatches({ title: 'Game of Thrones', year: 2011, tmdb: 1399, season: 1, episode: 3 }, ep), true);
  assert.equal(filmMatches({ title: 'Game of Thrones', year: 2011, tmdb: 1399, season: 1, episode: 4 }, ep), false);
});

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

test('build 2: the fingerprint reaches OpenSubtitles; exact matches first per language; other films dropped; rows show the film', async () => {
  const upstream = [];
  const env = { OPENSUBTITLES_API_KEY: 'K'.repeat(32), SUBS_NOW: () => Date.UTC(2026, 11, 1, 12), SUBS_SLEEP: () => Promise.resolve() };
  const film = (title, year, tmdb) => ({ feature_type: 'Movie', title, year, tmdb_id: tmdb });
  env.SUBS_FETCH = async (url) => {
    upstream.push(url);
    return Response.json({ data: [
      { attributes: { language: 'nl', release: 'NL.plain', download_count: 900, files: [{ file_id: 1 }], feature_details: film('The Last Shot', 2025, 1418297) } },
      { attributes: { language: 'en', release: 'EN.exact', moviehash_match: true, files: [{ file_id: 2 }], feature_details: film('The Last Shot', 2025, 1418297) } },
      { attributes: { language: 'nl', release: 'NL.exact', moviehash_match: true, download_count: 3, files: [{ file_id: 3 }], feature_details: film('The Last Shot', 2025, 1418297) } },
      { attributes: { language: 'en', release: 'Long.Shot', files: [{ file_id: 4 }], feature_details: film('The Long Shot', 2025, 1468488) } },
      { attributes: { language: 'en', release: 'Collision', moviehash_match: true, files: [{ file_id: 5 }], feature_details: { feature_type: 'Episode', title: 'x', year: 2014, parent_title: 'Vikings', parent_tmdb_id: 44217, season_number: 2, episode_number: 1 } } }
    ] });
  };
  env.SUBS = memoryNamespace(SubsGate, env, false);
  const log = [];
  const p = createOpenSubtitlesProvider({ http: createHttpClient({ xhrFactory: workerXhr(env, log) }), base: BASE, installId: () => IID, now: () => 0 });
  // A title search (the IPTV provider gave no TMDB id), with the file fingerprint.
  const r = await p.search({ kind: 'movie', title: 'Last Shot', year: 2025, languages: ['nl', 'en'], movieHash: '8e245d9679d31e12', fileSize: 1 }).result;
  assert.equal(r.ok, true);
  assert.match(log[0], /&hash=8e245d9679d31e12&/);
  assert.match(upstream[0], /moviehash=8e245d9679d31e12/);
  assert.deepEqual(r.candidates.map((c) => [c.id, c.language, c.hashMatch, c.confidence]), [
    ['3', 'nl', true, EXACT_CONFIDENCE], ['1', 'nl', false, 30], ['2', 'en', true, EXACT_CONFIDENCE]
  ], 'Dutch first; within Dutch the exact match first; The Long Shot and the Vikings collision dropped');
  assert.equal(candidateLabel(t, r.candidates[0], 'OpenSubtitles'), 'Dutch · Exact match · The Last Shot (2025) · NL.exact · OpenSubtitles');
  assert.equal(candidateLabel(t, r.candidates[1], 'OpenSubtitles'), 'Dutch · The Last Shot (2025) · NL.plain · OpenSubtitles');
  // Without a fingerprint no row is called exact, even if the provider flags one.
  const r2 = await p.search({ kind: 'movie', title: 'Last Shot', year: 2025, languages: ['nl', 'en'] }).result;
  assert.equal(r2.candidates.some((c) => c.hashMatch), false);
  assert.equal(/hash=/.test(log[1]), false);
});

test('build 2: the search waits for the fingerprint once per title, at most 10 s; then searches without it', async () => {
  const clock = createFakeClock(0);
  const queries = [];
  const prov = {
    id: 'opensubtitles', languages: () => [], formats: () => ['srt'], status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError: null }),
    search(q) { queries.push(Object.assign({}, q)); return { result: Promise.resolve({ ok: true, candidates: [] }), cancel() {} }; },
    download() { throw new Error('no'); }
  };
  const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  let fpCalls = 0;
  let fpResolve = null;
  const on = createOnlineSubtitles({
    providers: [prov], service: svc, title: () => ({ kind: 'movie', tmdbId: 603, title: 'x', year: null }), languages: () => ['nl', 'en'],
    durationMs: () => 0, tracks: () => [], now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange() {}, onSelected() {},
    providerName: () => 'OpenSubtitles', fingerprint: () => { fpCalls++; return new Promise((r) => { fpResolve = r; }); }
  });
  on.activate(SEARCH_KEY);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(queries.length, 0, 'waits for the fingerprint');
  fpResolve({ hash: 'aaaaaaaaaaaaaaaa', size: 123 });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([queries[0].movieHash, queries[0].fileSize], ['aaaaaaaaaaaaaaaa', 123]);
  on.activate(SEARCH_KEY);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fpCalls, 1, 'read once per title');
  assert.equal(queries[1].movieHash, 'aaaaaaaaaaaaaaaa');
  // New title, fingerprint never answers: search goes ahead without it after FINGERPRINT_WAIT_MS.
  on.reset();
  on.activate(SEARCH_KEY);
  await new Promise((r) => setTimeout(r, 5));
  clock.advance(FINGERPRINT_WAIT_MS);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fpCalls, 2);
  assert.equal(queries.length, 3);
  assert.equal(queries[2].movieHash, undefined);
  on.destroy();
});

test('build 2: earlier / later rows move the online subtitle 0.5 s; shown only while one is on', async () => {
  const clock = createFakeClock(0);
  const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const base = { phase: 'idle', candidates: [], busyKey: '', error: null, failedKey: '', failed: null };
  assert.deepEqual(onlineRows(t, base, 0, () => 'OpenSubtitles', svc.externalTiming()).map((r) => r.key), [SEARCH_KEY], 'no online subtitle: no timing rows');
  svc.addExternal({ key: 'ext:x', provider: 'OpenSubtitles', language: 'nl', format: 'srt', forced: false, hearingImpaired: false, name: '', track: buildTrack(parseSubtitle(SRT).cues) });
  svc.select('ext:x', []);
  let changes = 0;
  const on = createOnlineSubtitles({
    providers: [], service: svc, title: () => null, languages: () => ['nl'], durationMs: () => 0, tracks: () => [], now: clock.now,
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange() { changes++; }, onSelected() {}, providerName: () => ''
  });
  const rows = () => onlineRows(t, base, 0, () => 'OpenSubtitles', svc.externalTiming());
  assert.deepEqual(rows().map((r) => [r.key, r.label]), [
    [EARLIER_KEY, 'Subtitles earlier · now 0.0 s'], [LATER_KEY, 'Subtitles later · now 0.0 s'], [SEARCH_KEY, 'Search online subtitles']
  ]);
  on.activate(LATER_KEY);
  on.activate(LATER_KEY);
  on.activate(LATER_KEY);
  assert.equal(svc.externalTiming().offsetMs, 1500);
  assert.equal(rows()[1].label, 'Subtitles later · now +1.5 s');
  on.activate(EARLIER_KEY);
  on.activate(EARLIER_KEY);
  on.activate(EARLIER_KEY);
  on.activate(EARLIER_KEY);
  assert.equal(rows()[0].label, 'Subtitles earlier · now −0.5 s');
  assert.equal(createTranslator('nl')('vod.subsLater', { s: '+1.0 s' }), 'Ondertitels later · nu +1.0 s');
  assert.ok(changes >= 7, 'menu redrawn after each step');
  // Cue timing really moved: the cue at 10 s now starts at 9.5 s.
  svc.position(9600, true);
  assert.equal(svc.text(''), 'One');
  on.destroy();
});

test('build 2: the controller reads the fingerprint once per loaded title, only on request', async () => {
  const fe = createFakeEngine();
  const clock = createFakeClock(0);
  let calls = 0;
  const ctl = createVodController({
    engine: fe.engine, resolve: () => Promise.resolve({ url: 'http://example.invalid/m.mkv', type: 'mkv', live: false }),
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, prepareTimeoutMs: 15000, log: createLogger(100),
    fingerprint: () => { calls++; return Promise.resolve({ hash: 'bbbbbbbbbbbbbbbb', size: 9 }); }
  });
  assert.equal(await ctl.fingerprint(), null, 'nothing opened yet');
  ctl.play({ kind: 'xtream', id: '1', ext: 'mkv' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls, 0, 'not read during playback start');
  assert.deepEqual(await ctl.fingerprint(), { hash: 'bbbbbbbbbbbbbbbb', size: 9 });
  await ctl.fingerprint();
  assert.equal(calls, 1);
  ctl.play({ kind: 'xtream', id: '2', ext: 'mkv' });
  await new Promise((r) => setTimeout(r, 5));
  await ctl.fingerprint();
  assert.equal(calls, 2, 'new title, new read');
  ctl.destroy();
});
