// Playlists by MAC address: the real web page script, the real relay and the app's device link.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import nacl from 'tweetnacl';
import worker, { DeviceBox } from '../../relay/src/worker.js';
import { macOf, keyOf, MAX_ITEMS, ITEM_TTL_MS } from '../../relay/src/device.js';
import { localEnv, memoryStorage } from '../../relay/local-relay.mjs';
import { createDeviceLink, addPageUrl, DEVICE_ALIAS } from '../../src/services/device-link.ts';
import { createDevicePanel } from '../../src/components/device-panel.ts';
import { deviceFromSecret, b64url } from '../../src/ai/pairing/pair-crypto.ts';
import { createMemoryKeyStore } from '../../src/app/platform/memory-stores.ts';
import { createAiHttpClient } from '../../src/api/ai-http-client.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const BASE = 'https://pair.elitestreamplayer.com';
const call = async (env, path, body, method = 'POST') => {
  const r = await worker.fetch(new Request(BASE + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};
/** http client of the app, straight into the Worker. */
const httpTo = (env, seen = []) => ({
  request: (r) => ({ abort() {}, promise: env.down ? Promise.resolve({ ok: false, kind: 'network', status: 0, json: null, retryAfterMs: 0 })
    : call(env, r.url.slice(BASE.length), r.body, r.method).then((x) => { seen.push([r.url, r.body, x]); return { ok: x.status === 200, status: x.status, json: x.body, retryAfterMs: 0 }; }) })
});
const linkFor = (env, keyStore = createMemoryKeyStore(), seen) => createDeviceLink({ http: httpTo(env, seen), baseUrl: BASE, keyStore });

function page(env, hash = '', sent = []) {
  const els = {};
  const el = (id) => els[id] || (els[id] = { id, value: '', hidden: false, textContent: '', className: '', type: 'password', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
  const ctx = {
    document: { getElementById: el }, location: { hash, pathname: '/add/' }, history: { replaceState() { ctx.location.hash = ''; } },
    TextEncoder, Uint8Array, TypeError, Error, JSON, String, Math, setTimeout,
    fetch: (u, o) => { sent.push(String(o.body)); return worker.fetch(new Request(u, { method: 'POST', body: o.body }), env); }
  };
  ctx.window = { nacl };
  vm.runInNewContext(readFileSync(new URL('../../website/public/add.js', import.meta.url), 'utf8'), ctx);
  return { el, ctx, send: async () => { el('addSend').onclick(); for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 2)); if (!el('addSend').disabled) { break; } } return el('addMsg').textContent; } };
}

test('device: MAC address and key follow from the public key, the same on the TV, the relay and the page', async () => {
  for (let i = 0; i < 20; i++) {
    const k = deviceFromSecret(nacl.randomBytes(32));
    assert.match(k.mac, /^02(:[0-9A-F]{2}){5}$/);
    assert.match(k.key, /^[2-9A-HJ-NP-Z]{8}$/);
    assert.equal(await macOf(b64url(k.publicKey)), k.mac);
    assert.equal(await keyOf(b64url(k.publicKey)), k.key);
  }
  const ks = createMemoryKeyStore();
  const a = await linkFor(localEnv(), ks).identity();
  assert.deepEqual(await linkFor(localEnv(), ks).identity(), a, 'kept');
  assert.equal((await ks.load(DEVICE_ALIAS)).length, 43);
  assert.match(addPageUrl(a), /^https:\/\/elitestreamplayer\.com\/add\/#02[0-9A-F]{10}\.[2-9A-HJ-NP-Z]{8}$/);
  assert.equal(await linkFor(localEnv(), { load: () => Promise.reject(new Error('x')) }).identity(), null);
});

test('device: the page sends an Xtream login and an M3U link; the relay never sees them; the TV adds them once', async () => {
  const env = localEnv();
  const seen = [];
  const link = linkFor(env, createMemoryKeyStore(), seen);
  const id = await link.identity();
  assert.deepEqual(await link.check(), []);
  const sent = [];
  const p = page(env, '#' + addPageUrl(id).split('#')[1], sent);
  assert.equal(p.el('devMac').value, id.mac);
  assert.equal(p.el('devKey').value, id.key);
  assert.equal(p.ctx.location.hash, '', 'removed from the address bar');
  p.el('xtServer').value = 'http://panel.example.test:8080/get.php?username=bob&password=hunter22&type=m3u_plus';
  p.el('plName').value = 'Home TV';
  assert.match(await p.send(), /^Sent\./);
  assert.equal(p.el('xtPass').value, '');
  p.el('kindM3u').onclick();
  p.el('m3uLink').value = 'https://lists.example.test/a.m3u?token=s3cret';
  p.el('plName').value = '';
  assert.match(await p.send(), /^Sent\./);
  const wire = sent.join(' ') + JSON.stringify(seen);
  assert.equal(/hunter22|bob|s3cret|panel\.example|lists\.example/.test(wire), false);
  const got = await link.check();
  assert.deepEqual(got.map((x) => x.input), [
    { name: 'Home TV', kind: 'xtream', server: 'http://panel.example.test:8080', username: 'bob', password: 'hunter22', liveFormat: 'ts' },
    { name: 'lists.example.test', kind: 'm3u', url: 'https://lists.example.test/a.m3u?token=s3cret', epgUrl: '', liveFormat: 'ts' }]);
  assert.equal((await link.check()).length, 2, 'kept until it was added or discarded');
  link.done(got[0].id);
  for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 2)); }
  assert.deepEqual((await link.check()).map((x) => x.id), [got[1].id]);
  link.done(got[1].id);
  await new Promise((r) => setTimeout(r, 20));
  // 2026-12-08: a get.php link as M3U is sent as typed; the TV decides about Xtream (it tries the login
  // first since app 0.3.13, so a provider without the Xtream API keeps its M3U link).
  p.el('m3uLink').value = 'http://h.example.test:80/x/get.php?username=a%40b&password=c&type=m3u_plus';
  assert.match(await p.send(), /^Sent\. /);
  p.el('m3uLink').value = 'http://h.example.test/get.php?username=a&password=c';
  p.el('m3uEpg').value = 'http://epg.example.test/g.xml';
  assert.match(await p.send(), /^Sent\. /);
  p.el('m3uEpg').value = '';
  p.el('m3uLink').value = 'http://h.example.test/get.php?user=a';
  assert.match(await p.send(), /^Sent\. /);
  const kinds = (await link.check()).map((x) => [x.input.kind, x.input.server || x.input.url, x.input.username]);
  assert.deepEqual(kinds, [['m3u', 'http://h.example.test:80/x/get.php?username=a%40b&password=c&type=m3u_plus', undefined], ['m3u', 'http://h.example.test/get.php?username=a&password=c', undefined], ['m3u', 'http://h.example.test/get.php?user=a', undefined]]);
  env.down = true;
  assert.equal(await link.check(), null);
});

test('device: a wrong key, an unknown address, a swapped key and bad input are refused', async () => {
  const env = localEnv();
  const link = linkFor(env);
  const id = await link.identity();
  await link.check();
  const p = page(env);
  const fill = (mac, key) => { p.el('devMac').value = mac; p.el('devKey').value = key; p.el('xtServer').value = 'h.example.test'; p.el('xtUser').value = 'u'; p.el('xtPass').value = 'w'; };
  fill('12', id.key); assert.match(await p.send(), /MAC address/);
  fill(id.mac, 'AB'); assert.match(await p.send(), /device key/);
  fill(id.mac, 'AAAA-AAAA'); assert.match(await p.send(), /do not belong together/);
  fill('02:00:00:00:00:00', id.key); assert.match(await p.send(), /do not belong together/);
  assert.equal((await link.check()).length, 0);
  // A relay that hands out another public key.
  const evil = b64url(nacl.box.keyPair().publicKey);
  p.ctx.fetch = () => Promise.resolve(new Response(JSON.stringify({ pk: evil })));
  fill(id.mac, id.key);
  assert.match(await p.send(), /could not be verified/);
  fill(id.mac.toLowerCase().replace(/:/g, '-'), id.key.toLowerCase());
  p.ctx.fetch = (u, o) => worker.fetch(new Request(u, { method: 'POST', body: o.body }), env);
  assert.match(await p.send(), /^Sent/, 'lower case and dashes are fine');
});

test('relay: only the device reads and deletes; limits, expiry and clean-up', async () => {
  const env = localEnv();
  const k = deviceFromSecret(nacl.randomBytes(32));
  const pk = b64url(k.publicKey);
  const e = { v: 1, epk: 'A'.repeat(43), n: 'B'.repeat(32), c: 'C'.repeat(40) };
  const path = '/v1/d/' + k.mac;
  assert.equal((await call(env, path, { key: k.key, env: e })).status, 404, 'not registered');
  assert.equal((await call(env, path + '/poll', { pk: b64url(nacl.box.keyPair().publicKey), token: k.token })).status, 400, 'address of another key');
  assert.equal((await call(env, path + '/poll', { pk, token: k.token })).status, 200);
  assert.equal((await call(env, path + '/poll', { pk, token: 'x'.repeat(43) })).status, 403);
  for (let i = 0; i < MAX_ITEMS; i++) { assert.equal((await call(env, path, { key: k.key, env: e })).status, 200); }
  assert.deepEqual((await call(env, path, { key: k.key, env: e })).body, { error: 'full' });
  const items = (await call(env, path + '/poll', { pk, token: k.token })).body.items;
  assert.equal(items.length, MAX_ITEMS);
  assert.equal((await call(env, path + '/ack', { token: 'x'.repeat(43), ids: [items[0].id] })).status, 403);
  assert.equal((await call(env, path + '/poll', { pk, token: k.token })).body.items.length, MAX_ITEMS);
  for (const [p, b] of [['/v1/d/zz/poll', {}], [path, { key: 'O0', env: e }], [path, { key: k.key, env: { v: 1 } }], [path + '/ack', { token: k.token }]]) { assert.equal((await call(env, p, b)).status, 400, p); }
  assert.equal((await call(env, path, undefined, 'GET')).status, 405);
  assert.equal((await call(env, path, undefined, 'OPTIONS')).status, 204);
  assert.equal((await call(env, path, { key: k.key, env: { ...e, c: 'C'.repeat(4000) } })).status, 413);
  assert.equal((await call(localEnv(), path + '/key', { key: k.key })).status, 404);
  const storage = memoryStorage();
  const box = new DeviceBox({ storage });
  await storage.put('d', { pk, th: 'x', seen: Date.now() });
  await storage.put('i', [{ id: 'a', at: Date.now() - ITEM_TTL_MS - 1, env: e }, { id: 'b', at: Date.now(), env: e }]);
  await box.alarm();
  assert.deepEqual((await storage.get('i')).map((x) => x.id), ['b']);
  await storage.put('d', { pk, th: 'x', seen: 0 });
  await box.alarm();
  assert.equal(storage.size(), 0);
});

test('device panel: shows address, key and QR, looks every 5 s, pauses after 15 minutes', async () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(1e6);
  let looks = 0;
  let answer = 'none';
  const panel = createDevicePanel({ doc, t: createTranslator('en'), link: linkFor(localEnv()), look: () => { looks++; return Promise.resolve(answer); }, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, qrMaxPx: 300 }, { close() {}, buttonsChanged() {} });
  const flush = async () => { for (let i = 0; i < 12; i++) { await Promise.resolve(); } };
  panel.start(); await flush();
  assert.match(panel.element.textContent, /elitestreamplayer\.com\/add/);
  assert.match(panel.element.textContent, /02(:[0-9A-F]{2}){5}/);
  assert.match(panel.element.textContent, /[2-9A-Z]{4}-[2-9A-Z]{4}/);
  assert.match(panel.element.textContent, /Waiting for your playlist/);
  const px = parseInt(panel.element.findAll('ss-pair__qr')[0].style.width, 10);
  assert.ok(px > 200 && px <= 300);
  answer = 'offline'; clock.advance(5000); await flush();
  assert.equal(looks, 2);
  assert.match(panel.element.textContent, /cannot be reached/);
  answer = 'none';
  for (let i = 0; i < 200; i++) { clock.advance(5000); await flush(); }
  assert.ok(looks < 185);
  assert.match(panel.element.textContent, /Check now to look again/);
  const n = looks;
  panel.select(0); await flush();
  assert.equal(looks, n + 1);
  panel.destroy();
  assert.equal(clock.pending(), 0);
});

test('app: a sent playlist is offered after the start; Add saves it, Later asks again on the Add form, never over a film', async () => {
  const { createAppContext, startApp } = await import('../../src/app/bootstrap.ts');
  const { createDomHost } = await import('../../src/app/dom-host.ts');
  const { createFakePlatform } = await import('../fakes/fake-platform.mjs');
  for (const mode of ['add', 'later', 'discard', 'watching', 'convert', 'keep']) {
    const env = localEnv();
    const keyStore = Object.assign(createMemoryKeyStore(), {});
    const store = { persistent: true, load: (a) => keyStore.load(a), save: (a, v) => keyStore.save(a, v), remove: (a) => keyStore.remove(a) };
    const outside = linkFor(env, store);
    const id = await outside.identity();
    await outside.check();
    const p = page(env, '#' + addPageUrl(id).split('#')[1]);
    p.el('xtServer').value = 'http://panel.example.test'; p.el('xtUser').value = 'u'; p.el('xtPass').value = 'w'; p.el('plName').value = 'My list';
    const asLink = mode === 'convert' || mode === 'keep';
    if (asLink) { p.el('kindM3u').onclick(); p.el('m3uLink').value = 'http://panel.example.test/get.php?username=user1&password=pass1'; p.el('m3uEpg').value = 'http://epg.example.test/g.xml'; }
    assert.match(await p.send(), /^Sent/);
    const fp = createFakePlatform();
    fp.platform.keyStore = store;
    fp.platform.xhrFactory = () => {
      const x = { status: 0, responseText: '', responseURL: '', readyState: 0, open(m, u) { x.m = m; x.u = u; }, setRequestHeader() {}, getResponseHeader: () => null, abort() {},
        send(b) { if (x.u.indexOf(BASE) !== 0) { if (x.onerror) { x.onerror(); } return; }
          worker.fetch(new Request(x.u, { method: x.m, body: b || undefined }), env).then(async (r) => { x.status = r.status; x.responseText = await r.text(); x.responseURL = x.u; x.readyState = 4; if (x.onreadystatechange) { x.onreadystatechange(); } if (x.onload) { x.onload(); } if (x.onloadend) { x.onloadend(); } }); } };
      return x;
    };
    const clock = createFakeClock(1e12);
    const { createFakeEngine } = await import('../fakes/fake-engine.mjs');
    const ctx = createAppContext({ platform: fp.platform, build: { mode: 'test', version: '0.0.0-test', devSinkUrl: '' }, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, engineFactory: () => createFakeEngine().engine });
    const doc = createFakeDocument();
    const app = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    const settle = () => new Promise((r) => setTimeout(r, 60));
    const key = (k) => app.router.handleKey({ key: k, code: 0, repeat: false, heldMs: 0 });
    if (mode === 'watching') {
      app.router.register('player', () => ({ mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => false, destroy() {} }));
      app.router.push('player');
    }
    clock.advance(4500); await settle();
    if (mode === 'watching') { assert.equal(app.router.overlay(), null); app.stop(); continue; }
    assert.equal(app.router.overlay(), 'confirm', mode);
    assert.match(doc.body.textContent, /Playlist received/);
    assert.match(doc.body.textContent, /My list · panel\.example\.test/);
    assert.equal(/Add as Xtream account/.test(doc.body.textContent), asLink);
    if (mode === 'later' || mode === 'keep') { key('right'); } else if (mode === 'discard') { key('right'); key('right'); }
    key('ok'); await settle();
    assert.equal(ctx.playlists.list().length, mode === 'add' || asLink ? 1 : 0);
    if (asLink) { assert.equal(ctx.playlists.list()[0].kind, mode === 'convert' ? 'xtream' : 'm3u'); }
    assert.equal((await outside.check()).length, mode === 'later' ? 1 : 0, mode);
    if (mode === 'add') { assert.equal(app.router.stack().slice(-1)[0], 'playlist-details'); }
    if (mode === 'later') {
      app.router.push('playlist-form', { mode: 'add-m3u' }); await settle();
      assert.match(doc.body.textContent, /Add by MAC address/);
      assert.equal(app.router.overlay(), 'confirm', 'asked once more');
      key('right'); key('ok'); await settle();
      clock.advance(5000); await settle();
      assert.equal(app.router.overlay(), null);
    }
    app.stop();
  }
});

test('relay: a poll deletes expired playlists', async () => {
  const pk = b64url(deviceFromSecret(new Uint8Array(32).fill(9)).publicKey);
  const token = b64url(new Uint8Array(32).fill(3));
  const storage = memoryStorage();
  const box = new DeviceBox({ storage });
  const poll = async () => (await box.fetch(new Request('https://device.internal/poll', { method: 'POST', body: JSON.stringify({ pk, token }) }))).json();
  await poll();
  const env = { v: 1, epk: 'e', n: 'n', c: 'c' };
  await storage.put('i', [{ id: 'old', at: Date.now() - ITEM_TTL_MS - 1, env }, { id: 'new', at: Date.now(), env }]);
  assert.deepEqual((await poll()).items.map((x) => x.id), ['new']);
  assert.deepEqual((await storage.get('i')).map((x) => x.id), ['new']);
});

test('relay: the clean-up runs when the oldest playlist expires, also when the TV stays off', async () => {
  const pk = b64url(deviceFromSecret(new Uint8Array(32).fill(9)).publicKey);
  const token = b64url(new Uint8Array(32).fill(3));
  const key = await keyOf(pk);
  const storage = memoryStorage();
  let alarm = 0;
  storage.setAlarm = async (t) => { alarm = t; };
  const box = new DeviceBox({ storage });
  const send = async (op, body) => (await box.fetch(new Request('https://device.internal/' + op, { method: 'POST', body: JSON.stringify(body) }))).json();
  const env = { v: 1, epk: 'e', n: 'n', c: 'c' };
  await send('poll', { pk, token });
  await box.alarm();
  assert.ok(alarm > Date.now() + 2 * ITEM_TTL_MS, 'nothing waiting: rarely');
  await send('put', { key, env });
  const first = (await storage.get('i'))[0];
  assert.equal(alarm, first.at + ITEM_TTL_MS);
  await send('put', { key, env });
  await storage.put('d', { ...(await storage.get('d')), seen: 1 });
  await send('poll', { pk, token });
  await box.alarm();
  assert.equal(alarm, first.at + ITEM_TTL_MS, 'never later than the oldest');
});
