// Universal Subtitle Engine, S3: the relay Worker's OpenSubtitles routes (relay/src/subs.js) and the
// global SubsGate. A fake OpenSubtitles answers; time is a fake clock. Covers validation, the key
// staying server-side, the 5 requests/s spacing, the global daily allowance, per-viewer shares,
// refunds only on clear refusals, duplicate protection (link reuse, shared in-flight requests),
// file validation, and that nothing but counters and links is stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../relay/src/worker.js';
import {
  SubsGate, subsSearchQuery, subsDownloadQuery, compactSearch, subtitleFormatOf, nextUtcDay, MIN_GAP_MS, PER_INSTALL_DAY, DAILY_LIMIT,
  SEARCH_PER_IP_HOUR, SEARCH_PER_INSTALL_HOUR
} from '../../relay/src/subs.js';
import { memoryNamespace } from '../../relay/local-relay.mjs';

const KEY = 'K'.repeat(32);
const IID = 'abcdefghijklmnopqrstuv';
const IID2 = 'ABCDEFGHIJKLMNOPQRSTUV';
const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHello\n';
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);

function setup(opts = {}) {
  let now = opts.now || T0;
  const calls = [];
  const waits = [];
  let downloadLeft = opts.providerRemaining === undefined ? 99 : opts.providerRemaining;
  const handlers = Object.assign({
    search: () => Response.json({ data: [
      { attributes: { language: 'en', hearing_impaired: false, foreign_parts_only: false, fps: 23.976, release: 'The.Matrix.1999.1080p', download_count: 500, from_trusted: true, ai_translated: false, machine_translated: false, files: [{ file_id: 11 }] } },
      { attributes: { language: 'nl', hearing_impaired: true, foreign_parts_only: false, fps: 0, release: 'Matrix\tNL', download_count: 20, ai_translated: true, files: [{ file_id: 12 }] } },
      { attributes: { language: 'en', nb_cd: 2, files: [{ file_id: 13 }, { file_id: 14 }] } },
      { attributes: { language: '<script>', files: [{ file_id: 15 }] } }
    ] }),
    download: (body) => Response.json({ link: 'https://www.opensubtitles.com/download/ABCDEF1234567890/subfile/' + body.file_id + '.srt', file_name: 'x.srt', requests: 1, remaining: --downloadLeft, reset_time_utc: '2026-11-30T23:59:59.999Z' }),
    file: () => new Response(SRT, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }, opts.handlers || {});
  const env = { OPENSUBTITLES_API_KEY: KEY, OPENSUBTITLES_USER_AGENT: 'EliteStream v0.3.5' };
  if (opts.limit) { env.OPENSUBTITLES_DAILY_LIMIT = String(opts.limit); }
  env.SUBS_NOW = () => now;
  env.SUBS_SLEEP = (ms) => { waits.push(ms); return Promise.resolve(); };
  env.SUBS_FETCH = async (url, init) => {
    const u = new URL(url);
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u.href, method: (init && init.method) || 'GET', headers: (init && init.headers) || {}, body, at: now });
    if (u.hostname === 'api.opensubtitles.com' && u.pathname === '/api/v1/subtitles') { return handlers.search(u); }
    if (u.hostname === 'api.opensubtitles.com' && u.pathname === '/api/v1/download') { return handlers.download(body); }
    return handlers.file(u);
  };
  env.SUBS = memoryNamespace(SubsGate, env, false);
  const get = async (path, ip = '203.0.113.5') => {
    const r = await worker.fetch(new Request('https://pair.elitestreamplayer.com' + path, { headers: { 'CF-Connecting-IP': ip } }), env);
    return { status: r.status, headers: r.headers, body: await r.json() };
  };
  const gate = () => env.SUBS.objects.get('global');
  return { env, calls, waits, get, gate, advance: (ms) => { now += ms; }, setNow: (t) => { now = t; }, downloads: () => calls.filter((c) => c.url.endsWith('/download')).length };
}
const dl = (file, iid = IID) => '/v1/subs/download?file=' + file + '&iid=' + iid;
const search = '/v1/subs/search?type=movie&tmdb=603&lang=nl,en&iid=' + IID;

test('S3 relay: request validation and the provider query (sorted, lower case, only public identifiers)', () => {
  const q = (s) => subsSearchQuery(new URLSearchParams(s));
  assert.deepEqual(q('type=movie&tmdb=603&lang=nl,en,EN&iid=' + IID), { qs: 'languages=en%2Cnl&tmdb_id=603&type=movie', iid: IID, by: 'id' });
  assert.equal(q('type=episode&tmdb=1399&season=1&episode=3&lang=en&iid=' + IID).qs, 'episode_number=3&languages=en&parent_tmdb_id=1399&season_number=1&type=episode');
  assert.equal(q('type=movie&q=Am%C3%A9lie&year=2001&lang=fr&iid=' + IID).qs, 'languages=fr&query=am%C3%A9lie&type=movie&year=2001');
  assert.equal(q('type=movie&q=Amelie&year=2001&lang=fr&iid=' + IID).by, 'query');
  for (const bad of [
    'type=film&tmdb=603&lang=en&iid=' + IID, 'type=movie&tmdb=603&lang=en&iid=short', 'type=movie&lang=en&iid=' + IID,
    'type=movie&tmdb=0&lang=en&iid=' + IID, 'type=movie&tmdb=6x3&lang=en&iid=' + IID, 'type=movie&tmdb=603&iid=' + IID,
    'type=movie&tmdb=603&lang=english&iid=' + IID, 'type=movie&tmdb=603&lang=en,nl,fr,de&iid=' + IID,
    'type=episode&tmdb=1399&lang=en&iid=' + IID, 'type=movie&q=' + encodeURIComponent('http://x/get.php?username=a') + '&lang=en&iid=' + IID,
    'type=movie&q=x&year=1800&lang=en&iid=' + IID, 'type=movie&q=' + 'a'.repeat(101) + '&lang=en&iid=' + IID
  ]) { assert.equal(q(bad), null, bad); }
  assert.deepEqual(subsDownloadQuery(new URLSearchParams('file=11&iid=' + IID)), { file: 11, iid: IID });
  assert.equal(subsDownloadQuery(new URLSearchParams('file=-1&iid=' + IID)), null);
  assert.equal(subsDownloadQuery(new URLSearchParams('file=11&iid=x')), null);
  // Rows: multi-part and bad languages left out; control characters removed; flags kept.
  const rows = compactSearch({ data: [
    { attributes: { language: 'en', fps: 23.976, release: 'A', download_count: 5, from_trusted: true, files: [{ file_id: 1 }] } },
    { attributes: { language: 'pt-BR', hearing_impaired: true, foreign_parts_only: true, machine_translated: true, release: 'B\u0007', files: [{ file_id: 2 }] } },
    { attributes: { language: 'en', nb_cd: 2, files: [{ file_id: 3 }, { file_id: 4 }] } },
    { attributes: { language: 'en', files: [{ file_id: 'x' }] } }
  ] });
  assert.deepEqual(rows, [
    { id: 1, lang: 'en', hi: false, forced: false, fps: 23.976, release: 'A', dl: 5, trusted: true, ai: false, hash: false, film: null },
    { id: 2, lang: 'pt-br', hi: true, forced: true, fps: null, release: 'B', dl: 0, trusted: false, ai: true, hash: false, film: null }
  ]);
  // build 2: the file fingerprint goes to the provider as moviehash; film details come back per row.
  assert.equal(q('type=movie&tmdb=603&lang=en&hash=8E245D9679D31E12&iid=' + IID).qs, 'languages=en&moviehash=8e245d9679d31e12&tmdb_id=603&type=movie');
  assert.equal(q('type=movie&tmdb=603&lang=en&hash=xyz&iid=' + IID), null, 'only 16 hex digits');
  assert.equal(q('type=movie&tmdb=603&lang=en&hash=8e245d9679d31e1&iid=' + IID), null);
  const fr = compactSearch({ data: [
    { attributes: { language: 'en', moviehash_match: true, files: [{ file_id: 9 }], feature_details: { feature_type: 'Movie', title: 'The Last Shot', year: 2025, tmdb_id: 1418297 } } },
    { attributes: { language: 'en', files: [{ file_id: 10 }], feature_details: { feature_type: 'Episode', title: "Brother's War", year: 2014, tmdb_id: 970845, parent_title: 'Vikings', parent_tmdb_id: 44217, season_number: 2, episode_number: 1 } } }
  ] });
  assert.deepEqual(fr.map((r) => [r.hash, r.film]), [
    [true, { title: 'The Last Shot', year: 2025, tmdb: 1418297, season: null, episode: null }],
    [false, { title: 'Vikings', year: 2014, tmdb: 44217, season: 2, episode: 1 }]
  ]);
  assert.equal(subtitleFormatOf(SRT), 'srt');
  assert.equal(subtitleFormatOf('﻿WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n'), 'webvtt');
  assert.equal(subtitleFormatOf('<!DOCTYPE html><html>00:00:01,000 --> 00:00:02,000</html>'), null);
  assert.equal(subtitleFormatOf('just text'), null);
  assert.equal(subtitleFormatOf(''), null);
});

test('S3 relay: search goes through the gate with the key server-side; routes, methods, missing key', async () => {
  const s = setup();
  const r = await s.get(search);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(r.body.rows.map((x) => [x.id, x.lang, x.hi, x.ai, x.release]), [[11, 'en', false, false, 'The.Matrix.1999.1080p'], [12, 'nl', true, true, 'Matrix NL']]);
  assert.equal(r.body.by, 'id');
  assert.deepEqual(r.body.quota, { remaining: DAILY_LIMIT, resetAt: nextUtcDay(T0) });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].url, 'https://api.opensubtitles.com/api/v1/subtitles?languages=en%2Cnl&tmdb_id=603&type=movie');
  assert.equal(s.calls[0].headers['Api-Key'], KEY);
  assert.equal(s.calls[0].headers['User-Agent'], 'EliteStream v0.3.5');
  assert.equal(JSON.stringify(r.body).includes(KEY), false, 'the key never reaches the TV');
  assert.equal((await s.get('/v1/subs/search?type=movie&lang=en&iid=' + IID)).status, 400);
  assert.equal((await s.get('/v1/subs/other')).status, 404);
  const post = await worker.fetch(new Request('https://pair.elitestreamplayer.com' + search, { method: 'POST', body: '{}' }), s.env);
  assert.equal(post.status, 405);
  const opt = await worker.fetch(new Request('https://pair.elitestreamplayer.com' + search, { method: 'OPTIONS' }), s.env);
  assert.equal(opt.status, 204);
  const noKey = await worker.fetch(new Request('https://pair.elitestreamplayer.com' + search), { SUBS: s.env.SUBS });
  assert.deepEqual(await noKey.json(), { v: 1, error: 'unavailable' });
  assert.equal(s.calls.length, 1, 'nothing sent without a key');
});

test('S3 relay: at most 5 provider requests per second in total (one every 200 ms), even in parallel', async () => {
  const s = setup();
  const n = 12;
  const all = await Promise.all(Array.from({ length: n }, (_, i) => s.get(search, '198.51.100.' + i)));
  assert.ok(all.every((r) => r.body.rows), 'all answered');
  assert.equal(s.calls.length, n);
  // The first goes at once; each next one waits one more slot: 200, 400, … ms.
  assert.deepEqual(s.waits, Array.from({ length: n - 1 }, (_, i) => (i + 1) * MIN_GAP_MS));
  // Hence in any 1 s window at most 1000 / 200 = 5 requests start.
  const starts = [0, ...s.waits];
  for (let i = 0; i + 5 < starts.length; i++) { assert.ok(starts[i + 5] - starts[i] >= 1000); }
});

test('S3 relay: a download is counted once, delivered validated, and a retry reuses the link (no second download)', async () => {
  let fileFails = 1;
  const s = setup({ handlers: { file: () => (fileFails-- > 0 ? new Response('busy', { status: 502 }) : new Response('﻿' + SRT, { status: 200 })) } });
  const first = await s.get(dl(11));
  assert.equal(first.body.error, 'transfer', 'file transfer failed');
  assert.equal(s.downloads(), 1);
  const again = await s.get(dl(11));
  assert.equal(again.body.format, 'srt');
  assert.equal(again.body.text, SRT, 'BOM removed, text as delivered');
  assert.equal(s.downloads(), 1, 'the retry used the stored link: no second download');
  assert.equal(again.body.quota.remaining, 98, 'provider says 98 left after its one download (min of ours and theirs)');
  // Same file, another installation: a new download (nothing shared between viewers).
  await s.get(dl(11, IID2));
  assert.equal(s.downloads(), 2);
  // Parallel duplicates from one installation share one provider call.
  const dup = await Promise.all([s.get(dl(21)), s.get(dl(21)), s.get(dl(21))]);
  assert.ok(dup.every((r) => r.body.text === SRT));
  assert.equal(s.downloads(), 3);
  // The link is forgotten after an hour: a later request is a new download.
  s.advance(61 * 60000);
  await s.get(dl(21));
  assert.equal(s.downloads(), 4);
  // Storage: counters and links only, no subtitle text, no IP address, no key.
  const raw = JSON.stringify([...s.gate().storage.raw()]);
  assert.equal(raw.includes('Hello'), false);
  assert.equal(raw.includes('203.0.113.5'), false);
  assert.equal(raw.includes(KEY), false);
  // 4 provider downloads of 2 different files: each file counts once a day.
  assert.match(raw, /"used":2/);
});

test('S3 relay: the global daily allowance is enforced before the provider is asked, also under parallel requests', async () => {
  const s = setup({ limit: 3 });
  const files = [31, 32, 33, 34, 35];
  const res = await Promise.all(files.map((f, i) => s.get(dl(f, IID.slice(0, 21) + String.fromCharCode(97 + i)), '192.0.2.' + i)));
  const ok = res.filter((r) => r.body.text);
  const quota = res.filter((r) => r.body.error === 'quota');
  assert.equal(ok.length, 3);
  assert.equal(quota.length, 2);
  assert.equal(s.downloads(), 3, 'never more provider downloads than the allowance');
  assert.equal(quota[0].body.retryAt, nextUtcDay(T0));
  // Next UTC day: a new allowance.
  s.setNow(nextUtcDay(T0) + 1000);
  assert.ok((await s.get(dl(36))).body.text);
  assert.equal(DAILY_LIMIT, 100);
});

test('S3 relay: per-installation share; provider quota answer blocks until its reset; refunds only on clear refusals', async () => {
  const s = setup();
  for (let i = 0; i < PER_INSTALL_DAY; i++) { assert.ok((await s.get(dl(100 + i), '192.0.2.' + i)).body.text); }
  const limited = await s.get(dl(200), '192.0.2.99');
  assert.equal(limited.body.error, 'viewer-limit');
  assert.equal(s.downloads(), PER_INSTALL_DAY);

  // Provider says its own allowance is used up (406): refunded, blocked until its reset time.
  const p = setup({ handlers: { download: () => Response.json({ message: 'You have downloaded your allowed 100 subtitles', remaining: -1, reset_time_utc: '2026-11-30T23:59:59.999Z' }, { status: 406 }) } });
  const q1 = await p.get(dl(1));
  assert.equal(q1.body.error, 'quota');
  assert.equal(q1.body.retryAt, Date.parse('2026-11-30T23:59:59.999Z'));
  assert.equal(q1.body.quota.remaining, 0);
  const q2 = await p.get(dl(2));
  assert.equal(q2.body.error, 'quota');
  assert.equal(p.downloads(), 1, 'no further provider call while blocked');
  assert.match(JSON.stringify([...p.gate().storage.raw()]), /"used":0/, 'refused download handed back');

  // 404 (file gone): refunded. 5xx and no answer: stays counted (the provider may have counted it).
  let mode = '404';
  const e = setup({ handlers: { download: () => (mode === 'throw' ? Promise.reject(new Error('net')) : new Response('{}', { status: mode === '404' ? 404 : 503 })) } });
  assert.equal((await e.get(dl(1))).body.error, 'not-found');
  assert.match(JSON.stringify([...e.gate().storage.raw()]), /"used":0/);
  mode = '503';
  assert.equal((await e.get(dl(2))).body.error, 'provider');
  mode = 'throw';
  assert.equal((await e.get(dl(3))).body.error, 'provider');
  assert.match(JSON.stringify([...e.gate().storage.raw()]), /"used":2/);
});

test('S3 relay: without an injected fetch the gate calls the global fetch unbound (Workers reject fetch called as a method)', async () => {
  const realFetch = globalThis.fetch;
  let thisSeen = 'unset';
  globalThis.fetch = function (url) {
    thisSeen = this;
    if (this !== undefined && this !== globalThis) { return Promise.reject(new TypeError('Illegal invocation')); }
    return Promise.resolve(Response.json({ data: [] }));
  };
  try {
    const env = { OPENSUBTITLES_API_KEY: KEY, SUBS_SLEEP: () => Promise.resolve() };
    env.SUBS = memoryNamespace(SubsGate, env, false);
    const r = await worker.fetch(new Request('https://pair.elitestreamplayer.com' + search, { headers: { 'CF-Connecting-IP': '192.0.2.1' } }), env);
    const body = await r.json();
    assert.deepEqual(body.rows, [], 'provider reached: ' + JSON.stringify(body));
    assert.ok(thisSeen === undefined || thisSeen === globalThis);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('S3 relay: a provider 429 blocks all provider calls until its time; never retried', async () => {
  let n = 0;
  const s = setup({ handlers: { search: () => (n++ === 0 ? new Response('{}', { status: 429, headers: { 'Retry-After': '5' } }) : Response.json({ data: [] })) } });
  const a = await s.get(search);
  assert.equal(a.body.error, 'rate-limited');
  assert.equal(a.body.retryAt, T0 + 5000);
  assert.equal((await s.get(search)).body.error, 'rate-limited');
  assert.equal((await s.get(dl(5))).body.error, 'rate-limited');
  assert.equal(s.calls.length, 1, 'no provider call while blocked');
  s.advance(5001);
  assert.deepEqual((await s.get(search)).body.rows, []);
  assert.equal(s.calls.length, 2);
});

test('S3 relay: downloads are validated; foreign links and HTML pages are refused; search throttle per IP', async () => {
  const html = setup({ handlers: { file: () => new Response('<!DOCTYPE html><html>login</html>', { status: 200 }) } });
  assert.equal((await html.get(dl(1))).body.error, 'invalid');
  const foreign = setup({ handlers: { download: () => Response.json({ link: 'https://evil.example/x.srt', remaining: 50 }) } });
  assert.equal((await foreign.get(dl(1))).body.error, 'provider');
  assert.equal(foreign.calls.some((c) => c.url.startsWith('https://evil.example')), false, 'never fetched');
  const plain = setup({ handlers: { download: () => Response.json({ link: 'http://www.opensubtitles.com/x.srt', remaining: 50 }) } });
  assert.equal((await plain.get(dl(1))).body.error, 'provider', 'https only');
  const gone = setup({ handlers: { file: () => new Response('gone', { status: 410 }) } });
  assert.equal((await gone.get(dl(1))).body.error, 'expired');
  await gone.get(dl(1));
  assert.equal(gone.downloads(), 2, 'an expired link is forgotten; the next request is a new (counted) download');
});

const iidN = (n) => ('i' + String(n).padStart(21, '0')).slice(0, 22);
const searchAs = (iid) => '/v1/subs/search?type=movie&tmdb=603&lang=nl,en&iid=' + iid;

test('S3 relay: search limits per installation (120/h) and per address (600/h); a household with several TVs is not blocked early', async () => {
  const t = setup();
  // One installation: 120 an hour, then throttled until the next hour; another TV in the same home goes on.
  let last = null;
  for (let i = 0; i < SEARCH_PER_INSTALL_HOUR + 1; i++) { last = await t.get(searchAs(IID), '198.51.100.7'); }
  assert.equal(last.body.error, 'throttled');
  assert.equal(last.body.retryAt, (Math.floor(T0 / 3600000) + 1) * 3600000);
  assert.equal(t.calls.length, SEARCH_PER_INSTALL_HOUR);
  assert.ok((await t.get(searchAs(IID2), '198.51.100.7')).body.rows, 'second TV at the same address still searches');
  // The address as a whole: 600 an hour across installations.
  const u = setup();
  for (let i = 0; i < SEARCH_PER_IP_HOUR; i++) { await u.get(searchAs(iidN(i % 10)), '198.51.100.9'); }
  assert.equal((await u.get(searchAs(iidN(11)), '198.51.100.9')).body.error, 'throttled');
  assert.equal(u.calls.length, SEARCH_PER_IP_HOUR);
  assert.ok((await u.get(searchAs(iidN(12)), '198.51.100.10')).body.rows, 'another address is not affected');
  // Next hour: allowed again.
  u.advance(3600000);
  assert.ok((await u.get(searchAs(iidN(11)), '198.51.100.9')).body.rows);
});

test('S3 relay: each file counts once a day against the global allowance (as OpenSubtitles counts); each TV still gets its own copy', async () => {
  const s = setup({ limit: 2 });
  assert.ok((await s.get(dl(41, iidN(1)))).body.text);
  assert.ok((await s.get(dl(41, iidN(2)), '192.0.2.2')).body.text, 'same file, another TV: delivered');
  assert.equal(s.downloads(), 2, 'each TV fetches its own copy from the provider (nothing shared or stored)');
  assert.match(JSON.stringify([...s.gate().storage.raw()]), /"used":1/, 'but it counts once');
  assert.ok((await s.get(dl(42, iidN(3)), '192.0.2.3')).body.text, 'second file: counted');
  assert.equal((await s.get(dl(43, iidN(4)), '192.0.2.4')).body.error, 'quota', 'a third new file is over the allowance of 2');
  assert.ok((await s.get(dl(41, iidN(5)), '192.0.2.5')).body.text, 'a file already counted today is still allowed');
  // Per-viewer shares still apply to repeats.
  const v = setup();
  for (let i = 0; i < PER_INSTALL_DAY; i++) { await v.get(dl(50 + i)); }
  assert.equal((await v.get(dl(50, IID2))).body.text.length > 0, true);
  assert.equal((await v.get(dl(70))).body.error, 'viewer-limit');
  // A refused first download is handed back and the file is not marked as counted.
  const r = setup({ handlers: { download: () => new Response('{}', { status: 404 }) } });
  await r.get(dl(60));
  const raw = JSON.stringify([...r.gate().storage.raw()]);
  assert.match(raw, /"used":0/);
  assert.equal(/"files":\{"60"/.test(raw), false);
  // The provider saying its allowance is used up blocks repeats too.
  const p = setup({ handlers: { download: () => Response.json({ remaining: -1, reset_time_utc: '2026-11-30T23:59:59.999Z' }, { status: 406 }) } });
  await p.get(dl(1));
  assert.equal((await p.get(dl(1, IID2))).body.error, 'quota');
});
