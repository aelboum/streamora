// SubDL as a second online subtitle source through the relay (2026-12-04, docs/SUBDL-AUDIT.md): the
// key only as a Worker secret, search by TMDB id or title + year with strict film checks, single files
// through unpack=1, the answer rebuilt without any key, the file decoded to text in the Worker
// (UTF-8 / Windows-1252 / UTF-16), its own limits in the gate, and a waiting source no longer holding
// the other back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../relay/src/worker.js';
import { SubsGate } from '../../relay/src/subs.js';
import {
  subdlSearchQuery, subdlDownloadQuery, compactSubdl, decodeSubtitleBytes, cleanFileUrl, SD_DOWNLOAD_PER_INSTALL_DAY, SD_SEARCH_PER_INSTALL_HOUR
} from '../../relay/src/subdl.js';
import { memoryNamespace } from '../../relay/local-relay.mjs';
import { createSubdlProvider, subdlCandidates, subdlIdentity, fileIdOf, SUBDL_ID, decodeSubtitleBytes as tvDecode } from '../../src/subtitles/subdl.ts';
import { createOnlineSubtitles, SEARCH_KEY } from '../../src/subtitles/online.ts';
import { displayText } from '../../src/subtitles/opensubtitles.ts';
import { createSubtitleService } from '../../src/subtitles/service.ts';
import { createHttpClient } from '../../src/api/http-client.ts';

const KEY = 'Abc_def-' + 'x'.repeat(41);
const IID = 'abcdefghijklmnopqrstuv';
const BASE = 'https://pair.elitestreamplayer.com';
const T0 = Date.UTC(2026, 11, 4, 12, 0, 0);
const SRT = '1\r\n00:00:01,000 --> 00:00:02,000\r\nHallo daar\r\n';
const flush = () => new Promise((r) => setTimeout(r, 5));
const sp = (qs) => new URLSearchParams(qs);

function answer(film, rows) { return { status: true, results: film ? [film] : [], subtitles: rows }; }
function row(lang, files, extra = {}) {
  return Object.assign({
    release_name: 'Rel.' + lang, name: 'x.zip', language: lang, lang: 'dutch', url: '/subtitle/111-222.zip?api_key=' + KEY, hi: false, fps: '23.976',
    season: 0, episode: null, full_season: false, author: 'someone', comment: '<b>hi</b>',
    unpack_files: files.map((f) => Object.assign({ url: '/subtitle/Nid' + f.n + '/File' + f.n + '?api_key=' + KEY, format: 'srt', language: lang, season: 0, episode: 0, md5: 'x' }, f.x || {}))
  }, extra);
}
const JP = { name: 'Jurassic Park', year: 1993, tmdb_id: 329, imdb_id: 'tt0107290', sd_id: 1, poster: 'https://x/p.jpg' };

/** The real Worker with SubDL faked behind SUBS_FETCH; the TV provider talks to it through a fake XHR. */
function setup(opts = {}) {
  let now = T0;
  const calls = [];
  const tvMimes = [];
  const handlers = Object.assign({
    search: () => Response.json(answer(JP, [row('NL', [{ n: 2 }]), row('EN', [{ n: 1 }])])),
    file: () => new Response(new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(SRT.replace('Hallo', 'Hé'), 'utf8')]), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
  }, opts.handlers || {});
  const env = Object.assign({ SUBDL_API_KEY: KEY, OPENSUBTITLES_API_KEY: 'K'.repeat(32) }, opts.env || {});
  env.SUBS_NOW = () => now;
  env.SUBS_SLEEP = () => Promise.resolve();
  env.SUBS_FETCH = async (url) => {
    const u = new URL(url);
    calls.push(u.href);
    if (u.hostname === 'api.subdl.com') { return handlers.search(u); }
    if (u.hostname === 'dl.subdl.com') { return handlers.file(u); }
    return new Response('?', { status: 500 });
  };
  env.SUBS = memoryNamespace(SubsGate, env, false);
  const get = async (path) => {
    const r = await worker.fetch(new Request(BASE + path, { headers: { 'CF-Connecting-IP': '203.0.113.5' } }), env);
    return { status: r.status, body: await r.json() };
  };
  const xhr = function () {
    return {
      readyState: 0, status: 0, responseText: '', responseURL: undefined, withCredentials: undefined, aborted: false,
      onreadystatechange: null, onerror: null, ontimeout: null, onabort: null, onload: null, onprogress: null,
      open(m, u) { this.method = m; this.url = u; this.readyState = 1; }, setRequestHeader() {}, getResponseHeader() { return null; },
      overrideMimeType(m) { this.mime = m; },
      send() {
        // The TV fetches SubDL files itself (dl.subdl.com, read as bytes); everything else goes to the Worker.
        const direct = this.url.indexOf('https://dl.subdl.com/') === 0;
        if (direct) { calls.push(this.url); tvMimes.push(this.mime || ''); }
        const got = direct ? Promise.resolve(handlers.file(new URL(this.url))).then((r) => r.arrayBuffer().then((b) => ({ status: r.status, text: () => Promise.resolve(Buffer.from(b).toString('latin1')) })))
          : worker.fetch(new Request(this.url, { headers: { 'CF-Connecting-IP': '203.0.113.5' } }), env);
        got.then((r) => r.text().then((txt) => {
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
  const provider = createSubdlProvider({ http: createHttpClient({ xhrFactory: xhr }), base: BASE, installId: () => IID, now: () => now });
  return { env, calls, tvMimes, get, provider, advance: (ms) => { now += ms; } };
}

test('SubDL relay: request validation and the SubDL query (no key in it; title + year as a fallback)', () => {
  assert.deepEqual(subdlSearchQuery(sp('type=movie&tmdb=329&lang=nl,en&iid=' + IID)), { qs: 'type=movie&tmdb_id=329&languages=EN%2CNL&unpack=1&subs_per_page=30', iid: IID });
  assert.equal(subdlSearchQuery(sp('type=movie&q=El fundador&year=2016&lang=nl&iid=' + IID)).qs, 'type=movie&film_name=El%20fundador&year=2016&languages=NL&unpack=1&subs_per_page=30');
  assert.equal(subdlSearchQuery(sp('type=episode&tmdb=1399&season=2&episode=5&lang=nl&iid=' + IID)).qs, 'type=tv&tmdb_id=1399&season_number=2&episode_number=5&languages=NL&unpack=1&subs_per_page=30');
  assert.equal(subdlSearchQuery(sp('type=movie&tmdb=329&lang=pt-br&iid=' + IID)), null, 'SubDL takes two-letter codes only');
  assert.equal(subdlSearchQuery(sp('type=movie&tmdb=329&lang=nl&iid=short')), null);
  assert.equal(subdlSearchQuery(sp('type=movie&lang=nl&iid=' + IID)), null, 'no id and no title');
  assert.deepEqual(subdlDownloadQuery(sp('file=Nid2.File2&iid=' + IID)), { file: 'Nid2.File2', n: 'Nid2', f: 'File2', iid: IID });
  for (const bad of ['../x.y', 'Nid2/File2', 'a.b', 'Nid2.File2?api_key=1']) { assert.equal(subdlDownloadQuery(sp('file=' + encodeURIComponent(bad) + '&iid=' + IID)), null, bad); }
  assert.equal(cleanFileUrl('/subtitle/Tp63RFyjni/iTa73of3xc?api_key=' + KEY), '/subtitle/Tp63RFyjni/iTa73of3xc');
  assert.equal(cleanFileUrl('/subtitle/3564070-8483571.zip?api_key=' + KEY), '');
  assert.equal(cleanFileUrl('https://evil.example/subtitle/a1234/b1234'), '');
});

test('SubDL relay: the answer rebuilt from known fields only (no key, no links, no other fields); refusals', () => {
  const c = compactSubdl(answer(JP, [row('nl', [{ n: 2 }, { n: 3, x: { url: 'https://evil.example/x' } }], { hi: 1, fps: '25' })]));
  assert.ok(!JSON.stringify(c).includes(KEY));
  assert.ok(!/zip|evil|poster|someone|<b>|md5|imdb/.test(JSON.stringify(c)));
  assert.deepEqual(c.results, [{ name: 'Jurassic Park', year: 1993, tmdb_id: 329 }]);
  assert.deepEqual(c.subtitles[0], {
    release_name: 'Rel.nl', language: 'NL', hi: true, fps: 25, season: 0, episode: null, episode_from: null, episode_end: null, full_season: false,
    unpack_files: [{ url: '/subtitle/Nid2/File2', format: 'srt', season: 0, episode: 0 }]
  });
  assert.deepEqual(compactSubdl({ status: false, error: "Can't find movie or TV" }), { status: true, results: [], subtitles: [] });
  assert.deepEqual(compactSubdl({ status: false, error: 'Daily limit exceeded' }), { error: 'quota' });
  assert.deepEqual(compactSubdl({ status: false, error: 'Invalid API key' }), { error: 'auth' });
  assert.deepEqual(compactSubdl(null), { error: 'not-json' });
});

test('SubDL on the TV: file bytes to text (binary string; UTF-8 with and without BOM, Windows-1252, UTF-16)', () => {
  const bin = (bytes) => bytes.map((b) => String.fromCharCode(b)).join('');
  const utf8 = (s) => bin(Array.from(Buffer.from(s, 'utf8')));
  assert.equal(tvDecode(utf8('Café –')), 'Café –');
  assert.equal(tvDecode(bin([0xef, 0xbb, 0xbf]) + utf8('Één')), 'Één');
  assert.equal(tvDecode(bin([0x43, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x6a, 0x61, 0x94, 0x20, 0x80])), 'Café “ja” €');
  assert.equal(tvDecode(bin(Array.from(Buffer.from('﻿Hé', 'utf16le')))), 'Hé');
});

test('SubDL relay: file bytes to text (UTF-8 with and without BOM, Windows-1252, UTF-16 LE and BE)', () => {
  const u8 = (s) => new Uint8Array(Buffer.from(s, 'utf8'));
  assert.equal(decodeSubtitleBytes(u8('Café –')), 'Café –');
  assert.equal(decodeSubtitleBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...u8('Één')])), 'Één');
  assert.equal(decodeSubtitleBytes(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x6a, 0x61, 0x94, 0x20, 0x80])), 'Café “ja” €');
  assert.equal(decodeSubtitleBytes(new Uint8Array(Buffer.from('﻿Hé', 'utf16le'))), 'Hé');
  assert.equal(decodeSubtitleBytes(new Uint8Array([0xfe, 0xff, 0x00, 0x48, 0x00, 0xe9])), 'Hé');
});

test('SubDL end to end: the TV searches through the relay (the key stays in the Worker) and fetches the file itself', async () => {
  const s = setup();
  const r = await s.provider.search({ kind: 'movie', tmdbId: 329, languages: ['nl', 'en'] }).result;
  assert.equal(r.ok, true);
  assert.deepEqual(r.candidates.map((c) => [c.provider, c.id, c.language, c.identity, c.featureTitle]), [
    [SUBDL_ID, 'Nid2.File2', 'nl', 'id', 'Jurassic Park'], [SUBDL_ID, 'Nid1.File1', 'en', 'id', 'Jurassic Park']
  ]);
  const up = new URL(s.calls[0]);
  assert.equal(up.origin + up.pathname, 'https://api.subdl.com/api/v1/subtitles');
  assert.equal(up.searchParams.get('api_key'), KEY, 'the key is added by the Worker');
  assert.equal(up.searchParams.get('tmdb_id'), '329');
  const dl = await s.provider.download(r.candidates[0]).result;
  assert.equal(dl.ok, true);
  assert.equal(dl.format, 'srt');
  assert.match(dl.text, /^1\r\n.*Hé daar/s, 'decoded, BOM dropped');
  assert.equal(s.calls[1], 'https://dl.subdl.com/subtitle/Nid2/File2', 'straight from SubDL, no key: each household has its own 300 a day');
  assert.match(s.tvMimes[0], /x-user-defined/, 'read as bytes');
  // Direct download refusals on the TV.
  const z = setup({ handlers: { file: () => new Response(new Uint8Array([0x50, 0x4b, 3, 4]), { status: 200 }) } });
  assert.equal((await z.provider.download(r.candidates[0]).result).error.message, 'archive');
  const lim = setup({ handlers: { file: () => new Response('', { status: 429 }) } });
  assert.equal((await lim.provider.download(r.candidates[0]).result).error.kind, 'quota');
  const gone = setup({ handlers: { file: () => new Response('', { status: 404 }) } });
  assert.equal((await gone.provider.download(r.candidates[0]).result).error.kind, 'not-found');
  const junk = setup({ handlers: { file: () => new Response('<html>x</html>', { status: 200 }) } });
  assert.equal((await junk.provider.download(r.candidates[0]).result).error.message, 'not a subtitle');
  assert.equal((await s.provider.download({ provider: SUBDL_ID, id: '../x', format: 'srt' }).result).error.kind, 'invalid');
  const raw = await s.get('/v1/subs/subdl/search?type=movie&tmdb=329&lang=nl&iid=' + IID);
  assert.ok(!JSON.stringify(raw.body).includes(KEY), 'no key in what the TV receives');
  // Paid plan: keyed downloads.
  const p = setup({ env: { SUBDL_KEYED_DOWNLOAD: '1' } });
  await p.get('/v1/subs/subdl/download?file=Nid2.File2&iid=' + IID);
  assert.equal(new URL(p.calls[0]).searchParams.get('api_key'), KEY);
});

test('SubDL end to end: no key = unavailable; refused key, SubDL limits, archives, gone files, per-viewer shares', async () => {
  const none = setup({ env: { SUBDL_API_KEY: '' } });
  const r0 = await none.provider.search({ kind: 'movie', tmdbId: 1, languages: ['nl'] }).result;
  assert.equal(r0.error.kind, 'unavailable');
  assert.equal(none.provider.status().available, false);
  assert.equal(none.calls.length, 0);

  const auth = setup({ handlers: { search: () => Response.json({ status: false, error: 'not_authorized' }, { status: 403 }) } });
  assert.equal((await auth.provider.search({ kind: 'movie', tmdbId: 1, languages: ['nl'] }).result).error.kind, 'auth');
  assert.equal(auth.provider.status().available, false);

  const lim = setup({ handlers: { search: () => Response.json({ status: false, error: 'Daily limit exceeded' }) } });
  const rl = await lim.provider.search({ kind: 'movie', tmdbId: 1, languages: ['nl'] }).result;
  assert.equal(rl.error.kind, 'quota');
  await lim.get('/v1/subs/subdl/search?type=movie&tmdb=2&lang=nl&iid=' + IID);
  assert.equal(lim.calls.length, 1, 'no further SubDL call until the next day');

  const busy = setup({ handlers: { search: () => new Response('', { status: 429, headers: { 'Retry-After': '30' } }) } });
  const rb = await busy.provider.search({ kind: 'movie', tmdbId: 1, languages: ['nl'] }).result;
  assert.equal(rb.error.kind, 'rate-limited');
  assert.equal(rb.error.retryAt, T0 + 30000);

  const nf = setup({ handlers: { search: () => Response.json({ status: false, error: "Can't find movie or TV" }) } });
  assert.deepEqual(await nf.provider.search({ kind: 'movie', tmdbId: 1, languages: ['nl'] }).result, { ok: true, candidates: [] });

  const zip = setup({ handlers: { file: () => new Response(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2]), { status: 200 }) } });
  assert.equal((await zip.get('/v1/subs/subdl/download?file=Zip1.Zip1&iid=' + IID)).body.error, 'invalid');
  const junk = setup({ handlers: { file: () => new Response('<html>nope</html>', { status: 200 }) } });
  assert.equal((await junk.get('/v1/subs/subdl/download?file=Abcd.Efgh&iid=' + IID)).body.error, 'invalid');
  const gone = setup({ handlers: { file: () => new Response('', { status: 404 }) } });
  const g = await gone.get('/v1/subs/subdl/download?file=Abcd.Efgh&iid=' + IID);
  assert.equal(g.body.error, 'not-found');
  assert.equal(g.body.quota.remaining, 250, 'a missing file is handed back');
  assert.equal((await gone.get('/v1/subs/subdl/download?file=a.b&iid=' + IID)).status, 400);

  const share = setup();
  for (let i = 0; i < SD_DOWNLOAD_PER_INSTALL_DAY; i++) { assert.equal((await share.get('/v1/subs/subdl/download?file=Nid2.File2&iid=' + IID)).body.format, 'srt'); }
  assert.equal((await share.get('/v1/subs/subdl/download?file=Nid2.File2&iid=' + IID)).body.error, 'viewer-limit');
  for (let i = 0; i < SD_SEARCH_PER_INSTALL_HOUR; i++) { await share.get('/v1/subs/subdl/search?type=movie&tmdb=329&lang=nl&iid=' + IID); }
  assert.equal((await share.get('/v1/subs/subdl/search?type=movie&tmdb=329&lang=nl&iid=' + IID)).body.error, 'throttled');
  share.advance(3600000);
  assert.ok((await share.get('/v1/subs/subdl/search?type=movie&tmdb=329&lang=nl&iid=' + IID)).body.sd, 'next hour: searching again');
});

test('SubDL on the TV: film checks (TMDB id; title + year: a translated title only with the very same year)', () => {
  const byId = { kind: 'movie', tmdbId: 329, languages: ['nl'] };
  assert.equal(subdlIdentity(JP, byId), 'id');
  assert.equal(subdlIdentity({ name: 'Other', year: 1993, tmdb_id: 7 }, byId), null, 'another TMDB film is refused');
  const byTitle = (title, year) => ({ kind: 'movie', title, year, languages: ['nl'] });
  assert.equal(subdlIdentity({ name: 'The Founder', year: 2016 }, byTitle('The Founder', 2016)), 'title-exact');
  assert.equal(subdlIdentity({ name: 'The Founder', year: 2016 }, byTitle('El fundador', 2016)), 'unknown', 'SubDL answers the English title: kept, marked unknown');
  assert.equal(subdlIdentity({ name: 'On the Edge', year: 2006 }, byTitle('On the Edge', 2022)), null, 'another year = another film');
  assert.equal(subdlIdentity({ name: 'Escape Plan: The Extractors', year: 2019 }, byTitle('Plan de Escape 3: El rescate', 2018)), null, 'a different title needs the same year');
  assert.equal(subdlIdentity({ name: 'Emma.', year: 2020 }, byTitle('Emma', 2019)), 'title-exact', 'year ±1 with the same title');
  assert.equal(fileIdOf('/subtitle/Tp63RFyjni/iTa73of3xc'), 'Tp63RFyjni.iTa73of3xc');
});

test('SubDL on the TV: candidates (wanted languages only, one single file per result, packs by episode)', () => {
  const q = { kind: 'movie', tmdbId: 329, languages: ['nl', 'en'] };
  const list = subdlCandidates(compactSubdl(answer(JP, [
    row('EN', [{ n: 1 }]), row('NL', [{ n: 2 }], { hi: true }), row('FR', [{ n: 3 }]), row('NL', []), row('NL', [{ n: 2 }])
  ])), q);
  assert.deepEqual(list.map((c) => [c.language, c.id, c.hearingImpaired]), [['nl', 'Nid2.File2', true], ['en', 'Nid1.File1', false]], 'Dutch first; French, file-less and repeated files left out');
  assert.equal(list[0].confidence, 60);
  assert.equal(list[0].fps, 23.976);
  assert.deepEqual(subdlCandidates(compactSubdl(answer({ name: 'Other', year: 1, tmdb_id: 9 }, [row('NL', [{ n: 2 }])])), q), [], 'another film: nothing');
  assert.equal(subdlCandidates({ status: false }, q), null);
  const ep = { kind: 'episode', tmdbId: 1399, season: 1, episode: 3, languages: ['nl'] };
  const got = subdlCandidates(compactSubdl(answer({ name: 'GoT', year: 2011, tmdb_id: 1399 }, [
    row('NL', [{ n: 11, x: { season: 1, episode: 2 } }, { n: 12, x: { season: 1, episode: 3 } }], { full_season: true, season: 1 }),
    row('NL', [{ n: 13 }], { full_season: true, season: 1 }),
    row('NL', [{ n: 14 }], { season: 1, episode: 3, episode_from: 3, episode_end: 3 }),
    row('NL', [{ n: 15 }], { season: 1, episode: 4, episode_from: 4, episode_end: 4 })
  ])), ep);
  assert.deepEqual(got.map((c) => c.id), ['Nid12.File12', 'Nid14.File14'], 'the pack file of episode 3 and the single episode-3 file; not a pack without episode numbers, not episode 4');
});

test('Release names as the TV fonts can show them (styled Unicode letters showed as "????", 2026-12-04)', () => {
  assert.equal(displayText('[𝐜𝐅𝐩𝐑] 𝐓𝐇𝐄 𝐆𝐇𝐎𝐒𝐓 𝐀𝐍𝐃 𝐓𝐇𝐄 𝐆𝐔𝐍 (𝟐𝟎𝟐𝟔) 𝐍𝐅𝐗 𝐖𝐄𝐁 (𝐇𝐈)', 120), '[cFpR] THE GHOST AND THE GUN (2026) NFX WEB (HI)');
  assert.equal(displayText('𝘐𝘵𝘢𝘭𝘪𝘤 𝙈𝙤𝙣𝙤 𝟗𝟖', 120), 'Italic Mono 98');
  assert.equal(displayText('Ａｍéｌｉｅ 🎬 HD', 120), 'Amélie HD', 'full-width letters plain, emoji dropped, accents kept');
  assert.equal(displayText('Café	NL', 120), 'Café NL');
  const list = subdlCandidates(compactSubdl(answer({ name: '𝐓𝐡𝐞 𝐆𝐡𝐨𝐬𝐭', year: 2026, tmdb_id: 5 }, [row('NL', [{ n: 2 }], { release_name: '𝐓𝐇𝐄 𝐆𝐇𝐎𝐒𝐓 (𝟐𝟎𝟐𝟔)' })])), { kind: 'movie', tmdbId: 5, languages: ['nl'] });
  assert.deepEqual([list[0].releaseName, list[0].featureTitle], ['THE GHOST (2026)', 'The Ghost']);
});

test('Online subtitles: a source that waits (rate limit) does not hold back the other one', async () => {
  const src = (id, lastError) => ({
    id, languages: () => [], formats: () => ['srt'],
    status: () => ({ available: true, quotaRemaining: null, resetAt: null, lastError }),
    search: () => ({
      result: Promise.resolve({ ok: true, candidates: [{ provider: id, id: '1', language: 'nl', format: 'srt', forced: false, hearingImpaired: false, releaseName: 'R.' + id, fps: null, hashMatch: false, downloads: 0, confidence: 60, identity: 'id' }] }),
      cancel() {}
    }),
    download: () => ({ result: Promise.resolve({ ok: false, error: { kind: 'network', message: 'x' } }), cancel() {} })
  });
  const waiting = { kind: 'rate-limited', message: 'rate-limited', retryAt: 10000 };
  const mk = (providers) => {
    const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: () => 0, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h) });
    return createOnlineSubtitles({
      providers, service: svc, title: () => ({ kind: 'movie', tmdbId: 5, title: 'X', year: 2000 }), languages: () => ['nl'], durationMs: () => 7200000, tracks: () => [],
      now: () => 0, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h), onChange() {}, onSelected() {}, providerName: (x) => x
    });
  };
  const one = mk([src('opensubtitles', null), src(SUBDL_ID, waiting)]);
  one.activate(SEARCH_KEY);
  await flush();
  assert.equal(one.state().phase, 'results', 'searching goes on with the free source');
  assert.deepEqual(one.state().candidates.map((c) => c.provider), ['opensubtitles'], 'the waiting source is skipped');
  const both = mk([src('opensubtitles', waiting), src(SUBDL_ID, waiting)]);
  both.activate(SEARCH_KEY);
  await flush();
  assert.notEqual(both.state().phase, 'results', 'every source waits: nothing is sent');
});
