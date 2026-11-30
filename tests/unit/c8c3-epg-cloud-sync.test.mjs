// C8-C3: EPG service download and cache, against the backend's real generated synthetic output
// (elitestream-epg/out/v1, the same format staging serves), through a scripted fake server.
//   - OFF / no key: no request; local matching only (no channel data in any request)
//   - download, validation, publish, programmes from the cache, usage
//   - ETag / 304 on the index, content-addressed guide files reused
//   - interrupted downloads, corrupted / truncated data, 401 / 403 / 429 / 5xx, storage failure:
//     the last known-good set stays published; leftovers are cleaned at the next start
//   - only our own "epgc." files are ever removed; ambiguous matches are skipped
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createEpgCloudClient, EPG_CLOUD_STAGING_ORIGIN } from '../../src/api/epg-cloud-client.ts';
import { createEpgCloudSync, matchDirectory, KV_EPG_CLOUD_META } from '../../src/services/epg-cloud-sync.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryFileStore, createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createXhrRegistry } from '../fakes/fake-xhr.mjs';

const O = EPG_CLOUD_STAGING_ORIGIN;
const KEY = 'K'.repeat(43);
const OUT = join(import.meta.dirname, '..', '..', '..', 'elitestream-epg', 'out', 'v1');
const timers = { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h) };

function tree(dir) {
  const files = {};
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { walk(p); } else { files['/v1/' + relative(OUT, p).replace(/\\/g, '/')] = readFileSync(p, 'utf8'); } } };
  walk(dir);
  return files;
}
const SERVED = tree(OUT);

/** Fake service: serves the files; index ETag; scripted failures per path; records every request. */
function server(files = SERVED) {
  const reg = createXhrRegistry();
  const s = { files: { ...files }, log: [], fail: {}, auth: 'Device ' + KEY, etag: '"idx-1"', revoked: false };
  s.factory = function () {
    const x = reg.factory();
    const rh = {};
    x.getResponseHeader = (n) => rh[n.toLowerCase()] ?? null;
    x.send = function (body) {
      const hdr = {};
      for (const [k, v] of this.headersSet) { hdr[k.toLowerCase()] = v; }
      const path = this.url.replace(O, '');
      s.log.push({ method: this.method, path, headers: hdr, body });
      let resp;
      const f = s.fail[path] || s.fail['*'];
      if (f) { resp = typeof f === 'function' ? f() : f; }
      else if (hdr.authorization !== s.auth) { resp = { status: 401, text: 'unauthorized' }; }
      else if (s.revoked) { resp = { status: 403, text: '{"error":"revoked"}' }; }
      else if (path === '/v1/index.json' && hdr['if-none-match'] === s.etag) { resp = { status: 304, text: '', headers: { ETag: s.etag } }; }
      else if (Object.prototype.hasOwnProperty.call(s.files, path)) { resp = { status: 200, text: s.files[path], headers: path === '/v1/index.json' ? { ETag: s.etag } : {} }; }
      else { resp = { status: 404, text: '{"error":"not_found"}' }; }
      if (resp === 'hang') { return; }
      Promise.resolve().then(() => {
        if (resp.net) { this.fail(); return; }
        for (const k of Object.keys(resp.headers || {})) { rh[k.toLowerCase()] = resp.headers[k]; }
        this.respond(resp.status, resp.text);
      });
    };
    return x;
  };
  return s;
}

function setup(o = {}) {
  const s = o.server || server();
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const files = o.files || createMemoryFileStore();
  let on = o.on !== false;
  const activation = { enabled: () => on, deviceAuthorization: () => Promise.resolve(on && o.key !== null ? 'Device ' + (o.key || KEY) : null) };
  const client = createEpgCloudClient({ xhrFactory: s.factory, origin: O, ...timers });
  const sync = createEpgCloudSync({ client, activation, files, kv, now: Date.now });
  return { s, kv, files, sync, setOn: (v) => { on = v; } };
}
const ch = (id, name, cc, epgKey) => ({ id, num: 1, name, categoryId: cc, epgKey, adult: false, streamRef: {} });
const CHANNELS = [
  ch('a', 'NL - KANAAL EEN HD', 'nl'), ch('b', 'NL - Kanaal Een +1', 'nl'), ch('c', 'NL - TEST SPORT', 'nl'),
  ch('d', 'MA - QANAT TAJRIBA', 'ma'), ch('e', 'NL - RTL 4', 'nl'), ch('f', 'FR - TF1', 'fr')
];
const countryOf = (c) => c.categoryId;

test('OFF or no key: nothing is requested', async () => {
  const off = setup({ on: false });
  assert.equal((await off.sync.sync(CHANNELS, countryOf)).error, 'off');
  const nokey = setup({ key: null });
  assert.equal((await nokey.sync.sync(CHANNELS, countryOf)).error, 'no-key');
  assert.equal(off.s.log.length + nokey.s.log.length, 0);
});

test('download: validated, published with one meta, programmes from the cache; requests carry no channel data', async () => {
  const t = setup();
  const r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.countries, 2, 'nl and ma (fr is not in the index)');
  assert.equal(r.directoryChannels, 4);
  assert.equal(r.matched, 4, 'Kanaal Een, Kanaal Een +1, Test Sport, Qanat Tajriba; RTL 4 has no synthetic counterpart');
  assert.equal(r.downloaded, 4 + 4, '2 directories + 2 manifests + 4 guide files');
  const m = t.kv.get(KV_EPG_CLOUD_META, (x) => !!x, null);
  assert.equal(m.map.a, 'nl.kanaal-een');
  assert.equal(m.map.b, 'nl.kanaal-een-plus-1');
  assert.equal(m.map.e, undefined);
  const rows = await t.sync.programmes('a');
  assert.ok(rows.length > 10);
  assert.match(rows[0].title, /Kanaal Een programma/);
  assert.equal(await t.sync.programmes('e'), null);
  const u = await t.sync.usage();
  assert.equal(u.files, 8);
  assert.ok(u.chars > 1000);
  for (const q of t.s.log) {
    assert.equal(q.method, 'GET');
    assert.equal(q.body, null);
    assert.match(q.path, /^\/v1\/(index\.json|countries\/[a-z]{2}\/(directory|manifest)\.json|g\/[a-z]{2}\.[a-z0-9-]+\/[0-9a-f]{16}\.json)$/);
    assert.equal(q.headers.authorization, 'Device ' + KEY);
    assert.equal(q.headers.origin, undefined);
  }
  const all = JSON.stringify(t.s.log);
  for (const c of CHANNELS) { assert.equal(all.toUpperCase().indexOf(c.name.toUpperCase()), -1, 'channel name never sent: ' + c.name); }
});

test('ETag / 304: an unchanged index downloads nothing; content-addressed files are reused', async () => {
  const t = setup();
  await t.sync.sync(CHANNELS, countryOf);
  const n = t.s.log.length;
  const r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.ok, true);
  assert.equal(r.unchanged, true);
  assert.equal(r.downloaded, 0);
  assert.equal(t.s.log.length - n, 1, 'only the conditional index request');
  assert.equal(t.s.log[t.s.log.length - 1].headers['if-none-match'], '"idx-1"');
  assert.equal(r.reused, 8);
});

test('interrupted download: the last known-good set stays published; leftovers removed at the next start', async () => {
  const t = setup();
  assert.equal((await t.sync.sync(CHANNELS, countryOf)).ok, true);
  const before = JSON.stringify(t.kv.get(KV_EPG_CLOUD_META, (x) => !!x, null));
  // New build on the server: every hash changes. The connection drops on the second guide file.
  // A new build: new build id, new directory / manifest hashes, new guide file hashes.
  const rev = (h) => h.split('').reverse().join('');
  const nb = {};
  for (const [p, v] of Object.entries(SERVED)) {
    const m = /^\/v1\/g\/([^/]+)\/([0-9a-f]{16})\.json$/.exec(p);
    nb[m ? '/v1/g/' + m[1] + '/' + rev(m[2]) + '.json' : p] = v.split('20261128-2018').join('20261129-0315');
  }
  for (const cc of ['nl', 'ma']) {
    const mp = '/v1/countries/' + cc + '/manifest.json';
    const man = JSON.parse(nb[mp]);
    for (const g of Object.keys(man.files)) { man.files[g][0] = rev(man.files[g][0]); }
    nb[mp] = JSON.stringify(man);
  }
  const idx = JSON.parse(nb['/v1/index.json']);
  idx.countries.nl.directory = '1111111111111111'; idx.countries.nl.manifest = '2222222222222222';
  idx.countries.ma.directory = '3333333333333333'; idx.countries.ma.manifest = '4444444444444444';
  nb['/v1/index.json'] = JSON.stringify(idx);
  t.s.files = nb; t.s.etag = '"idx-2"';
  let guides = 0;
  for (const p of Object.keys(nb)) { if (p.indexOf('/v1/g/nl.') === 0) { t.s.fail[p] = () => (++guides === 2 ? { net: true } : { status: 200, text: nb[p] }); } }
  const r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'network');
  assert.equal(JSON.stringify(t.kv.get(KV_EPG_CLOUD_META, (x) => !!x, null)), before, 'published set unchanged');
  assert.ok((await t.sync.programmes('a')).length > 0, 'old guide still readable');
  const leftovers = (await t.files.list()).length;
  // Next start with the server back: cleanup + complete sync.
  for (const p of Object.keys(t.s.fail)) { delete t.s.fail[p]; }
  const r2 = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.build, '20261129-0315');
  assert.ok(r2.removed > 0, 'files of the interrupted / old set removed');
  assert.ok((await t.files.list()).length <= leftovers);
});

test('corrupted or truncated data is never published', async () => {
  const bad = [
    ['/v1/g/nl.test-sport/d780e8f77468de60.json', '{"v":1,"gid":"nl.test-sport","tz":"x","from":1,"to":2,"src":[],"p":[[5,30,"","",""," ",0]]}'],
    ['/v1/g/nl.test-sport/d780e8f77468de60.json', '{"v":1,"gid":"OTHER","from":1,"to":2,"p":[]}'],
    ['/v1/g/nl.test-sport/d780e8f77468de60.json', '{"v":1,"gid":"nl.test-sport","from":1,"to":2,"p":[[5,30,"A","","","",0],[1,30,"B","","","",0]]}'],
    ['/v1/countries/nl/directory.json', '{"v":1,"cc":"nl","build":"20261128-2018","channels":[{"gid":"BAD GID","names":["x"],"ids":[]}]}'],
    ['/v1/countries/nl/manifest.json', '{"v":1,"build":"other-build","files":{}}'],
    ['/v1/index.json', '{"v":1,"build":"b","generatedAt":1,"countries":{"nl":{"manifest":"zz","directory":"zz","channels":1}},"aliases":"x"}'],
    ['/v1/g/nl.test-sport/d780e8f77468de60.json', '{"v":1,"gid":"nl.test-sport","from":1,"to":2,"p":[[5,30,"A"']
  ];
  for (const [path, text] of bad) {
    const t = setup();
    t.s.files[path] = text;
    const r = await t.sync.sync(CHANNELS, countryOf);
    assert.equal(r.ok, false, path + ' ' + text);
    assert.ok(r.error === 'bad-data' || r.error === 'parse', r.error);
    assert.equal(t.kv.get(KV_EPG_CLOUD_META, (x) => !!x, null), null, 'nothing published');
  }
});

test('401 / 403 / 429 / 5xx: reported, nothing published, previous set kept', async () => {
  const t = setup();
  assert.equal((await t.sync.sync(CHANNELS, countryOf)).ok, true);
  const before = JSON.stringify(t.kv.get(KV_EPG_CLOUD_META, (x) => !!x, null));
  t.s.etag = '"changed"';
  t.s.revoked = true;
  let r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.error, 'revoked'); assert.equal(r.status, 403);
  t.s.revoked = false; t.s.auth = 'Device other';
  r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.error, 'unauthorized'); assert.equal(r.status, 401);
  t.s.auth = 'Device ' + KEY;
  t.s.fail['/v1/index.json'] = { status: 429, text: '{"error":"rate_limited","retry_after":10}' };
  r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.error, 'rate-limited'); assert.equal(r.retryAfterMs, 10000);
  t.s.fail['/v1/index.json'] = { status: 503, text: 'unavailable' };
  r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.error, 'server');
  assert.equal(JSON.stringify(t.kv.get(KV_EPG_CLOUD_META, (x) => !!x, null)), before);
});

test('storage failure while writing: nothing published; our cleanup never touches other files', async () => {
  const files = createMemoryFileStore();
  await files.write('cat.abc.live.json', '{"keep":true}');
  await files.write('epgc.g.0000000000000000.json', 'leftover');
  const realWrite = files.write;
  let writes = 0;
  files.write = (n, t) => (n.indexOf('epgc.g.') === 0 && ++writes === 2 ? Promise.reject(new Error('disk full')) : realWrite.call(files, n, t));
  const t = setup({ files });
  const r = await t.sync.sync(CHANNELS, countryOf);
  assert.equal(r.error, 'storage');
  assert.equal(t.kv.get(KV_EPG_CLOUD_META, (x) => !!x, null), null);
  assert.equal(await files.read('cat.abc.live.json'), '{"keep":true}', 'catalogue file untouched');
  assert.equal(await files.read('epgc.g.0000000000000000.json'), null, 'own leftover removed');
});

test('local matching: exact id first, names, folded fallback; ambiguous names skipped', () => {
  const dir = [
    { gid: 'fr.tf1', names: ['TF1'], ids: ['TF1.fr'], shiftOf: null },
    { gid: 'fr.cherie-25', names: ['Chérie 25'], ids: [], shiftOf: null },
    { gid: 'fr.arte-a', names: ['Arte'], ids: [], shiftOf: null },
    { gid: 'fr.arte-b', names: ['ARTE'], ids: [], shiftOf: null }
  ];
  const m = matchDirectory([ch('1', 'FR - TF1 FHD', 'fr'), ch('2', 'FR - CHERIE 25', 'fr'), ch('3', 'FR - ARTE', 'fr'), ch('4', 'X', 'fr', 'tf1.FR')], dir);
  assert.equal(m.map['1'], 'fr.tf1');
  assert.equal(m.map['2'], 'fr.cherie-25');
  assert.equal(m.map['3'], undefined);
  assert.deepEqual(m.ambiguous, ['3']);
  assert.equal(m.map['4'], 'fr.tf1', 'exact id, case-insensitive');
});

test('timeout on a hanging server: reported as timeout, nothing published', async () => {
  const s = server();
  s.fail['/v1/index.json'] = 'hang';
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const fired = [];
  const fakeTimers = { setTimer: (fn, ms) => { fired.push(fn); return fired.length; }, clearTimer: () => {} };
  const client = createEpgCloudClient({ xhrFactory: s.factory, origin: O, ...fakeTimers });
  const sync = createEpgCloudSync({ client, activation: { enabled: () => true, deviceAuthorization: () => Promise.resolve('Device ' + KEY) }, files: createMemoryFileStore(), kv, now: Date.now });
  const p = sync.sync(CHANNELS, countryOf);
  await new Promise((r) => setTimeout(r, 10));
  fired.forEach((fn) => fn());
  const r = await p;
  assert.equal(r.error, 'timeout');
  assert.equal(kv.get(KV_EPG_CLOUD_META, (x) => !!x, null), null);
});
