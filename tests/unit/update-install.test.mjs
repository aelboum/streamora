// Update B: signed packages, the loader's decisions, "Update now", the relay route, the key script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import worker from '../../relay/src/worker.js';
import { RELEASE } from '../../relay/src/release.js';
import { lockKey, makePackage, unlockKey } from '../../scripts/update.mjs';
import { openPackage, readState, writeState, UPDATE_FILE } from '../../src/services/update-package.ts';
import { createUpdateInstaller } from '../../src/services/update-install.ts';
import { boot, MAX_TRIES, READ_MS, START_MS } from '../../src/app/boot-core.ts';
import { createAppContext, startApp } from '../../src/app/bootstrap.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createFakePlatform } from '../fakes/fake-platform.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';

const keys = nacl.sign.keyPair();
const KEY = Buffer.from(keys.publicKey).toString('hex');
const pack = (version, over = {}) => makePackage({ app: 'samsung', version, js: 'run("é")', css: '.a{}', ...over }, keys.secretKey);
const settle = () => new Promise((r) => setTimeout(r, 30));

test('package: only a whole, signed package for this device and this key opens', () => {
  const p = pack('0.4.0');
  assert.deepEqual(openPackage(p, KEY, 'samsung'), { version: '0.4.0', js: 'run("é")', css: '.a{}' });
  assert.equal(/[^\x00-\x7f]/.test(p.payload), false);
  const other = Buffer.from(nacl.sign.keyPair().publicKey).toString('hex');
  const resigned = (o) => { const payload = JSON.stringify({ v: 1, app: 'samsung', version: '0.4.0', shell: 1, js: 'x', css: 'y', ...o }); return { payload, sig: Buffer.from(nacl.sign.detached(nacl.hash(new Uint8Array(Buffer.from('EliteStream update 1\n' + payload))), keys.secretKey)).toString('hex') }; };
  assert.ok(openPackage(resigned({}), KEY, 'samsung'));
  for (const [pkg, key, app] of [
    [p, KEY, 'android'], [p, other, 'samsung'], [p, '', 'samsung'], [null, KEY, 'samsung'], [{}, KEY, 'samsung'],
    [{ ...p, payload: p.payload.replace('0.4.0', '0.5.0') }, KEY, 'samsung'], [{ ...p, sig: p.sig.slice(2) }, KEY, 'samsung'],
    [{ ...p, sig: (p.sig[0] === '0' ? '1' : '0') + p.sig.slice(1) }, KEY, 'samsung'], [{ ...p, payload: p.payload + 'é' }, KEY, 'samsung'],
    [resigned({ shell: 2 }), KEY, 'samsung'], [resigned({ v: 2 }), KEY, 'samsung'], [resigned({ version: '1' }), KEY, 'samsung'], [resigned({ js: '' }), KEY, 'samsung'], [resigned({ css: 5 }), KEY, 'samsung']
  ]) { assert.equal(openPackage(pkg, key, app), null); }
});

test('key file: the password opens it, another one does not, the key is not readable in it', () => {
  const seed = randomBytes(32);
  const f = lockKey(seed, 'a long password');
  assert.equal(Buffer.from(unlockKey(f, 'a long password').publicKey).toString('hex'), f.public);
  assert.throws(() => unlockKey(f, 'a long passwort'));
  assert.equal(JSON.stringify(f).includes(seed.toString('hex')), false);
});

function start(over = {}) {
  const clock = createFakeClock(1e6);
  const local = over.local || createMemoryLocalStore();
  const fileMap = new Map();
  const log = [];
  const files = { read: (n) => Promise.resolve(fileMap.has(n) ? fileMap.get(n) : null), write: (n, t) => { fileMap.set(n, t); return Promise.resolve(); }, remove: (n) => { fileMap.delete(n); return Promise.resolve(); }, list: () => Promise.resolve([...fileMap.keys()]), atomicReplace: true };
  if (over.state) { writeState(local, over.state); }
  if (over.file) { fileMap.set(UPDATE_FILE, typeof over.file === 'string' ? over.file : JSON.stringify(over.file)); }
  let fail;
  const go = () => boot({ local, files: over.files === undefined ? files : over.files, installed: over.installed || '0.3.6', app: 'samsung', key: over.key === undefined ? KEY : over.key,
    launchInstalled: () => log.push('installed'), launchUpdate: (p, f) => { fail = f; log.push('update ' + p.version); }, reload: () => log.push('reload'), setTimer: (fn, ms) => { clock.setTimer(fn, ms); } });
  return { go, log, local, files, fileMap, clock, state: () => readState(local), fail: () => fail() };
}
const ST = (o = {}) => ({ version: '0.4.0', ok: false, tries: 0, bad: '', ...o });

test('loader: starts a newer, valid update and keeps it once it reports a good start', async () => {
  const e = start({ state: ST(), file: pack('0.4.0') });
  const hooks = e.go(); await settle();
  assert.deepEqual(e.log, ['update 0.4.0']);
  assert.equal(e.state().tries, 1);
  hooks.ok();
  assert.deepEqual(e.state(), ST({ ok: true }));
  e.clock.advance(START_MS + READ_MS); await settle();
  assert.deepEqual(e.log, ['update 0.4.0']);
  assert.equal(hooks.failed(), false, 'a later error never reloads');
});

test('loader: every doubt means the installed app', async () => {
  const cases = [
    [{}, {}], [{ state: ST(), file: pack('0.4.0'), key: '' }, {}], [{ state: ST(), file: pack('0.4.0'), files: null }, {}],
    [{ state: ST(), file: pack('0.4.0'), installed: '0.4.0' }, { gone: true }], [{ state: ST(), file: pack('0.4.0'), installed: '0.5.0' }, { gone: true }],
    [{ state: ST({ ok: true }) }, { gone: true }], [{ state: ST(), file: '{"sig":' }, { gone: true }], [{ state: ST(), file: pack('0.4.1') }, { gone: true }],
    [{ state: ST(), file: pack('0.4.0', { app: 'android' }) }, { gone: true }],
    [{ state: ST(), file: { ...pack('0.4.0'), sig: '0'.repeat(128) } }, { gone: true }],
    [{ state: ST({ tries: MAX_TRIES }), file: pack('0.4.0') }, { bad: '0.4.0' }],
    [{ state: ST(), file: pack('0.4.0'), files: { read: () => Promise.reject(new Error('x')), remove: () => Promise.resolve() } }, {}]
  ];
  for (const [over, want] of cases) {
    const e = start(over);
    const h = e.go(); await settle();
    assert.deepEqual(e.log, ['installed'], JSON.stringify(over).slice(0, 80));
    if (want.gone) { assert.deepEqual([e.state().version, e.fileMap.size], ['', 0]); }
    if (want.bad) { assert.deepEqual([e.state().version, e.state().bad], ['', want.bad]); }
    assert.equal(h.failed(), false);
  }
  const slow = start({ state: ST(), file: pack('0.4.0'), files: { read: () => new Promise(() => {}) } });
  slow.go(); slow.clock.advance(READ_MS); await settle();
  assert.deepEqual(slow.log, ['installed']);
  const locked = createMemoryLocalStore();
  writeState(locked, ST());
  locked.setItem = () => { throw new Error('quota'); };
  const ro = start({ local: locked, file: pack('0.4.0') });
  ro.go(); await settle();
  assert.deepEqual(ro.log, ['installed'], 'a start that cannot be counted is not tried');
});

test('loader: an update that does not start is dropped and the installed app comes back', async () => {
  for (const how of ['error', 'app', 'silent']) {
    const e = start({ state: ST(), file: pack('0.4.0') });
    const h = e.go(); await settle();
    if (how === 'error') { e.fail(); } else if (how === 'app') { assert.equal(h.failed(), true); } else { e.clock.advance(START_MS); }
    assert.deepEqual(e.log, ['update 0.4.0', 'reload'], how);
    assert.deepEqual([e.state().version, e.state().bad], ['', '0.4.0']);
    e.go(); await settle();
    assert.equal(e.log[2], 'installed');
  }
  const crash = start({ state: ST(), file: pack('0.4.0') });
  for (let i = 0; i < MAX_TRIES + 1; i++) { crash.go(); await settle(); }
  assert.deepEqual(crash.log, ['update 0.4.0', 'update 0.4.0', 'update 0.4.0', 'installed'], 'closed or crashed before the good start');
});

test('installer: stores only the announced, newer version and reads it back', async () => {
  const e = start();
  const inst = (answer, files = e.files) => createUpdateInstaller({ http: { request: (r) => { assert.equal(r.url, 'https://x.test/v1/update/samsung'); return { abort() {}, promise: Promise.resolve(answer) }; } }, baseUrl: 'https://x.test', files, local: e.local, key: KEY, app: 'samsung', current: '0.3.6' });
  assert.equal(await inst({ ok: false, json: null }).install('0.4.0'), 'offline');
  for (const [p, v] of [[pack('0.4.1'), '0.4.0'], [pack('0.3.6'), '0.3.6'], [pack('0.3.5'), '0.3.5'], [{ ...pack('0.4.0'), sig: '0'.repeat(128) }, '0.4.0'], ['x', '0.4.0']]) { assert.equal(await inst({ ok: true, json: p }).install(v), 'refused'); }
  assert.equal(e.fileMap.size, 0);
  assert.equal(await inst({ ok: true, json: pack('0.4.0') }, { ...e.files, write: () => Promise.reject(new Error('full')) }).install('0.4.0'), 'storage');
  assert.equal(await inst({ ok: true, json: pack('0.4.0') }, { ...e.files, read: () => Promise.resolve('torn') }).install('0.4.0'), 'storage');
  assert.equal(e.state().version, '');
  assert.equal(await inst({ ok: true, json: pack('0.4.0') }).install('0.4.0'), 'ok');
  assert.deepEqual(e.state(), ST());
  e.go(); await settle();
  assert.deepEqual(e.log, ['update 0.4.0']);
});

test('relay: a package is served only when its release says so', async () => {
  const env = { ASSETS: { fetch: async (r) => new URL(r.url).pathname === '/updates/samsung.json' ? new Response('{"sig":"s"}') : new Response('', { status: 404 }) } };
  const get = (p, method = 'GET') => worker.fetch(new Request('https://pair.elitestreamplayer.com/v1/update/' + p, { method }), env);
  const was = RELEASE.apps.samsung.direct;
  try {
    RELEASE.apps.samsung.direct = false;
    assert.equal((await get('samsung')).status, 404);
    RELEASE.apps.samsung.direct = true;
    const r = await get('samsung');
    assert.deepEqual([r.status, r.headers.get('Access-Control-Allow-Origin'), await r.text()], [200, '*', '{"sig":"s"}']);
    assert.equal((await get('android')).status, 404);
    assert.equal((await get('samsung', 'POST')).status, 405);
    assert.equal((await get('samsung', 'OPTIONS')).status, 204);
    assert.equal((await worker.fetch(new Request('https://pair.elitestreamplayer.com/v1/update/__proto__'), env)).status, 404);
  } finally { RELEASE.apps.samsung.direct = was; }
});

function app(o = {}) {
  const fp = createFakePlatform();
  const clock = createFakeClock(1e12);
  const st = { restarts: 0, pkg: pack('0.4.0'), hold: null };
  const rel = { v: 1, apps: { samsung: { version: '0.4.0', notes: { en: ['Better'] }, direct: o.direct !== false } } };
  fp.platform.xhrFactory = () => {
    const x = { status: 0, responseText: '', responseURL: '', readyState: 0, open(m, u) { x.u = u; }, setRequestHeader() {}, getResponseHeader: () => null, abort() {},
      send() {
        const body = /\/v1\/release$/.test(x.u) ? rel : /\/v1\/update\/samsung$/.test(x.u) ? st.pkg : null;
        if (!body) { if (x.onerror) { x.onerror(); } return; }
        const done = () => { x.status = 200; x.responseText = JSON.stringify(body); x.responseURL = x.u; x.readyState = 4; if (x.onreadystatechange) { x.onreadystatechange(); } if (x.onload) { x.onload(); } if (x.onloadend) { x.onloadend(); } };
        if (/update/.test(x.u) && st.hold) { st.hold = done; } else { Promise.resolve().then(done); }
      } };
    return x;
  };
  const ctx = createAppContext({ platform: fp.platform, build: { mode: 'test', version: '0.3.6', devSinkUrl: '' }, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, engineFactory: () => createFakeEngine().engine, restart: () => { st.restarts++; }, updateKey: o.key === undefined ? KEY : o.key });
  const doc = createFakeDocument();
  const a = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { a, ctx, st, clock, fp, text: () => doc.body.textContent, key: (k) => a.router.handleKey({ key: k, code: 0, repeat: false, heldMs: 0 }), state: () => readState(fp.platform.localStore) };
}
const announced = async (e) => { e.clock.advance(11000); await settle(); assert.equal(e.a.router.overlay(), 'confirm'); };

test('app: Update now downloads, stores and restarts', async () => {
  const e = app();
  await announced(e);
  assert.match(e.text(), /Update now/);
  assert.doesNotMatch(e.text(), /elitestreamplayer\.com\/downloads/);
  e.key('ok');
  assert.match(e.text(), /Downloading the update/);
  await settle(); await settle();
  assert.equal(e.st.restarts, 1);
  assert.deepEqual(e.state(), ST());
  e.a.stop();
});

test('app: closing the message keeps the update for the next start, without a restart', async () => {
  const e = app();
  e.st.hold = true;
  await announced(e);
  e.key('ok'); e.key('ok');
  assert.equal(e.a.router.overlay(), null);
  e.st.hold(); await settle(); await settle();
  assert.deepEqual([e.st.restarts, e.state().version], [0, '0.4.0']);
  e.a.stop();
});

test('app: a bad package changes nothing; without key or package there is no button; a version that failed is not announced', async () => {
  const bad = app();
  bad.st.pkg = { ...pack('0.4.0'), sig: '0'.repeat(128) };
  await announced(bad);
  bad.key('ok'); await settle(); await settle();
  assert.match(bad.text(), /could not be installed/);
  assert.deepEqual([bad.st.restarts, bad.state().version], [0, '']);
  bad.a.stop();
  for (const o of [{ key: '' }, { direct: false }]) {
    const e = app(o);
    await announced(e);
    assert.doesNotMatch(e.text(), /Update now/);
    assert.match(e.text(), /elitestreamplayer\.com\/downloads/);
    e.a.stop();
  }
  const failed = app();
  writeState(failed.fp.platform.localStore, ST({ version: '', bad: '0.4.0' }));
  failed.clock.advance(11000); await settle();
  assert.equal(failed.a.router.overlay(), null);
  failed.a.stop();
});

test('owner rule 2026-12-06: a release goes out for samsung and android together', () => {
  const s = RELEASE.apps.samsung;
  const a = RELEASE.apps.android;
  assert.ok(s && a, 'both platforms are published');
  assert.equal(a.version, s.version);
  assert.equal(a.direct, s.direct);
  assert.deepEqual(a.notes, s.notes);
});
