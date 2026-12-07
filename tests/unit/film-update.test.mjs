// Start-up film through "Update now" (services/film-update.ts, relay /v1/film/<id>, scripts/update.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker from '../../relay/src/worker.js';
import { fetchFilms, filmId, filmSources, runsUpdate, textFilmFiles } from '../../src/services/film-update.ts';
import { writeState } from '../../src/services/update-package.ts';
import { relayFilms } from '../../scripts/update.mjs';
import { createTizenFilmFiles } from '../../src/app/platform/tizen-file-store.ts';
import { createFakeTizenFs } from '../fakes/fake-tizen.mjs';

function memLocal() {
  const m = {};
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; }, raw: m };
}
const sha = (b) => createHash('sha512').update(b).digest('hex');
const FILM = randomBytes(3000);
const HASH = sha(FILM);
const B64 = FILM.toString('base64');

function memFilms() {
  const saved = {};
  return { saved, save: (n, b) => { saved[n] = b; return Promise.resolve(); }, address: (n) => Promise.resolve(saved[n] ? 'stored:' + n : null) };
}
function http(respond) {
  const urls = [];
  return { urls, request: (r) => { urls.push(r.url); return { promise: Promise.resolve().then(() => respond(r)), cancel() {} }; } };
}
const ok = (json) => ({ ok: true, status: 200, json, retryAfterMs: 0 });

test('film update: downloads the expected film, checks its hash, stores it, then the splash takes it first', async () => {
  const local = memLocal();
  const files = memFilms();
  const h = http(() => ok({ b64: B64 }));
  const stored = await fetchFilms({ http: h, baseUrl: 'https://relay', local, files, films: { 'splash.mp4': HASH } });
  assert.deepEqual(stored, ['splash.mp4']);
  assert.deepEqual(h.urls, ['https://relay/v1/film/' + filmId(HASH)]);
  assert.equal(files.saved['splash.mp4'], B64);
  // Stored: not downloaded again.
  assert.deepEqual(await fetchFilms({ http: h, baseUrl: 'https://relay', local, files, films: { 'splash.mp4': HASH } }), []);
  assert.equal(h.urls.length, 1);

  const installed = (n) => 'pkg:' + n;
  const deps = { local, files, films: { 'splash.mp4': HASH }, version: '0.3.12', installed };
  // The installed app (not an update): only the installed film.
  assert.deepEqual(filmSources(deps, ['splash.mp4']), ['pkg:splash.mp4']);
  writeState(local, { version: '0.3.12', ok: true, tries: 0, bad: '' });
  assert.equal(runsUpdate(local, '0.3.12'), true);
  const list = filmSources(deps, ['splash.mp4']);
  assert.equal(list.length, 2);
  assert.equal(await list[0].find(), 'stored:splash.mp4');
  assert.equal(list[1], 'pkg:splash.mp4');
  // A later build that expects another film: the stored one is not taken.
  assert.deepEqual(filmSources({ ...deps, films: { 'splash.mp4': sha(Buffer.from('other')) } }, ['splash.mp4']), ['pkg:splash.mp4']);
  // Did not play: never taken or downloaded again.
  list[0].bad();
  assert.deepEqual(filmSources(deps, ['splash.mp4']), ['pkg:splash.mp4']);
  assert.deepEqual(await fetchFilms({ http: h, baseUrl: 'https://relay', local, files, films: { 'splash.mp4': HASH } }), []);
  assert.equal(h.urls.length, 1);
});

test('film update: a wrong or broken download is never stored; offline and errors keep the installed film', async () => {
  for (const respond of [
    () => ok({ b64: randomBytes(3000).toString('base64') }), // another film
    () => ok({ b64: '***not base64***' }),
    () => ok({}),
    () => ({ ok: false, kind: 'network', status: 0, json: null, retryAfterMs: 0 }),
    () => { throw new Error('boom'); }
  ]) {
    const local = memLocal();
    const files = memFilms();
    const stored = await fetchFilms({ http: http(respond), baseUrl: 'https://relay', local, files, films: { 'splash.mp4': HASH } });
    assert.deepEqual(stored, []);
    assert.deepEqual(files.saved, {});
    writeState(local, { version: '1.0.0', ok: true, tries: 0, bad: '' });
    assert.deepEqual(filmSources({ local, files, films: { 'splash.mp4': HASH }, version: '1.0.0', installed: (n) => n }, ['splash.mp4']), ['splash.mp4']);
  }
});

test('film update: a failed save is not taken for the film; a recording stops the downloads', async () => {
  const local = memLocal();
  const files = { save: () => Promise.reject(new Error('disk')), address: () => Promise.resolve('x') };
  assert.deepEqual(await fetchFilms({ http: http(() => ok({ b64: B64 })), baseUrl: 'r', local, files, films: { 'splash.mp4': HASH } }), []);
  writeState(local, { version: '1.0.0', ok: true, tries: 0, bad: '' });
  assert.deepEqual(filmSources({ local, files, films: { 'splash.mp4': HASH }, version: '1.0.0', installed: (n) => n }, ['splash.mp4']), ['splash.mp4']);

  const h = http(() => ok({ b64: B64 }));
  assert.deepEqual(await fetchFilms({ http: h, baseUrl: 'r', local: memLocal(), files: memFilms(), films: { 'splash.mp4': HASH }, quiet: () => false }), []);
  assert.equal(h.urls.length, 0);
});

test('film update on Android: kept as base64 text in the app files; the splash gets a blob: address', async () => {
  const disk = {};
  const store = { write: (n, t) => { disk[n] = t; return Promise.resolve(); }, read: (n) => Promise.resolve(n in disk ? disk[n] : null) };
  const made = [];
  const w = { Blob, URL: { createObjectURL: (b) => { made.push(b); return 'blob:1'; } } };
  const films = textFilmFiles(store, w);
  assert.equal(await films.address('splash.mp4'), null);
  await films.save('splash.mp4', B64);
  assert.deepEqual(Object.keys(disk), ['film-splash.mp4.b64']);
  assert.equal(await films.address('splash.mp4'), 'blob:1');
  assert.equal(made[0].type, 'video/mp4');
  assert.deepEqual(Buffer.from(await made[0].arrayBuffer()), FILM);
});

test('film update on Samsung: a binary file in wgt-private (writeBase64), replaced whole; AVPlay gets its file address', async () => {
  const fs = createFakeTizenFs({ binary: true });
  const films = createTizenFilmFiles(fs.api);
  assert.equal(await films.address('splash.mp4'), null);
  const big = randomBytes(200000); // several writeBase64 pieces
  await films.save('splash.mp4', big.toString('base64'));
  const path = fs.root + '/film-splash.mp4';
  assert.deepEqual(Buffer.from(fs.files.get(path), 'latin1'), big);
  assert.equal(fs.files.has(path + '.tmp'), false);
  assert.equal(await films.address('splash.mp4'), 'file://' + path);
  await films.save('splash.mp4', B64); // a newer film replaces it
  assert.deepEqual(Buffer.from(fs.files.get(path), 'latin1'), FILM);

  // A TV without writeBase64: refused, nothing kept under the film's name.
  const old = createFakeTizenFs();
  await assert.rejects(createTizenFilmFiles(old.api).save('splash.mp4', B64), /write failed/);
  assert.equal(old.files.has(old.root + '/film-splash.mp4'), false);
});

test('relay: GET /v1/film/<id> serves public/films/<id>.json; anything else is not found', async () => {
  const id = filmId(HASH);
  const env = { ASSETS: { fetch: async (r) => new URL(r.url).pathname === '/films/' + id + '.json' ? new Response('{"b64":"AA=="}') : new Response('', { status: 404 }) } };
  const get = (p, method = 'GET') => worker.fetch(new Request('https://pair.elitestreamplayer.com/v1/film/' + p, { method }), env);
  const r = await get(id);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { b64: 'AA==' });
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await get('0'.repeat(32))).status, 404);
  assert.equal((await get('../updates/samsung')).status, 404);
  assert.equal((await get(id, 'POST')).status, 405);
  assert.equal((await get(id, 'OPTIONS')).status, 204);
});

test('update sign: the relay films are the ones app.js expects; another film stops the signing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'films-'));
  try {
    const a = randomBytes(500);
    const b = randomBytes(600);
    writeFileSync(join(dir, 'splash.mp4'), a);
    writeFileSync(join(dir, 'splash-portrait.mp4'), b);
    writeFileSync(join(dir, 'app.js'), 'var f={"splash.mp4":"' + sha(a) + '","splash-portrait.mp4":"' + sha(b) + '"};');
    const out = relayFilms('android', dir);
    assert.deepEqual(out.map((f) => f.name), ['splash.mp4', 'splash-portrait.mp4']);
    assert.equal(out[0].id, filmId(sha(a)));
    assert.deepEqual(Buffer.from(JSON.parse(out[1].text).b64, 'base64'), b);
    assert.deepEqual(relayFilms('samsung', dir).map((f) => f.name), ['splash.mp4']);
    writeFileSync(join(dir, 'splash.mp4'), randomBytes(500));
    assert.throws(() => relayFilms('samsung', dir), /not the film this app.js expects/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
