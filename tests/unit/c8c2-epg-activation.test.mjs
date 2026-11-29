// C8-C2: EliteStream EPG service client and TV activation (staging).
//   - client: XHR only, https + one origin, no Origin header added, status mapping (0/401/403/404/405/
//     429/5xx), defensive JSON, ETag / 304, own timeout, no cross-origin redirect, size cap
//   - activation: OFF by default and no request while OFF, secure storage required (no fallback),
//     device-code flow (pending, slow_down, approved, expired), key only in the KeyStore, check / revoke
//   - UI: Settings switch (off, no request at start), activation screen, approval, cancel, network
//     interruption, other platforms without the setting, existing Settings rows kept
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpgCloudClient, epgErrorKind, EPG_CLOUD_STAGING_ORIGIN } from '../../src/api/epg-cloud-client.ts';
import { createEpgActivation, EPG_KEY_ALIAS, KV_EPG_CLOUD } from '../../src/services/epg-activation.ts';
import { createAppContext, startApp } from '../../src/app/bootstrap.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryKeyStore, createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createXhrRegistry } from '../fakes/fake-xhr.mjs';
import { createFakePlatform } from '../fakes/fake-platform.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const O = EPG_CLOUD_STAGING_ORIGIN;
const KEY = 'K'.repeat(43);
const DEVICE_CODE = 'd'.repeat(43);
const tick = () => new Promise((r) => setTimeout(r, 5));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) { await tick(); } };
const realTimers = { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h) };
const kvStore = () => createKeyValueStore(createMemoryLocalStore(), createLogger(50));
const persistentKeys = () => Object.assign(createMemoryKeyStore(), { persistent: true });

/** Fake staging service on top of the scriptable XHR: answers on send(), records every request. */
function fakeService(handler) {
  const reg = createXhrRegistry();
  const log = [];
  function factory() {
    const x = reg.factory();
    const respHeaders = {};
    x.getResponseHeader = (n) => (Object.prototype.hasOwnProperty.call(respHeaders, n.toLowerCase()) ? respHeaders[n.toLowerCase()] : null);
    x.send = function (body) {
      this.sent = true;
      const hdr = {};
      for (const [k, v] of this.headersSet) { hdr[k.toLowerCase()] = v; }
      const req = { method: this.method, url: this.url, path: this.url.replace(O, ''), headers: hdr, body: body == null ? null : body };
      log.push(req);
      const r = handler(req);
      if (!r) { return; } // never answers
      Promise.resolve().then(() => {
        if (r.net) { this.fail(); return; }
        for (const k of Object.keys(r.headers || {})) { respHeaders[k.toLowerCase()] = r.headers[k]; }
        this.respond(r.status, r.text || '', r.finalUrl);
      });
    };
    return x;
  }
  return { factory, log, created: reg.created };
}

const json = (status, obj, headers) => ({ status, text: JSON.stringify(obj), headers });
const START_OK = json(200, { device_code: DEVICE_CODE, user_code: 'ABCD-EF23', verification_uri: O + '/activate', interval: 5, expires_in: 600 });

/** Staging behaviour: start, token (pending until approved), HEAD index with the key. */
function staging() {
  const s = { approved: false, revoked: false, slowDownOnce: false, down: false };
  s.svc = fakeService((req) => {
    if (s.down) { return { net: true }; }
    if (req.path === '/v1/device/start' && req.method === 'POST') { return START_OK; }
    if (req.path === '/v1/device/token' && req.method === 'POST') {
      const b = JSON.parse(req.body || '{}');
      if (b.device_code !== DEVICE_CODE) { return json(400, { error: 'expired_token' }); }
      if (s.slowDownOnce) { s.slowDownOnce = false; return json(400, { error: 'slow_down' }); }
      if (!s.approved) { return json(400, { error: 'authorization_pending' }); }
      return json(200, { access_token: KEY, token_type: 'Device' });
    }
    if (req.path === '/v1/index.json' && req.method === 'HEAD') {
      if (req.headers.authorization !== 'Device ' + KEY) { return { status: 401, text: '' }; }
      return s.revoked ? { status: 403, text: '' } : { status: 200, text: '', headers: { ETag: '"abc"' } };
    }
    return { status: 404, text: 'not found' };
  });
  return s;
}

function client(svc, timers = realTimers) {
  return createEpgCloudClient({ xhrFactory: svc.factory, origin: O, ...timers });
}

// ---------------------------------------------------------------- client

test('EPG client: https + the one staging origin only; bad paths, headers and bodies refused before any request', async () => {
  const svc = fakeService(() => json(200, {}));
  const c = client(svc);
  const refusedKind = async (r) => (await c.request({ timeoutMs: 1000, maxChars: 100, ...r }).promise).kind;
  assert.equal(await refusedKind({ method: 'GET', path: 'https://evil.example/v1/x' }), 'invalid-request');
  assert.equal(await refusedKind({ method: 'GET', path: '/activate' }), 'invalid-request', 'owner pages are never called');
  assert.equal(await refusedKind({ method: 'GET', path: '/v1/../activate' }), 'invalid-request');
  assert.equal(await refusedKind({ method: 'GET', path: '/v1/index.json', body: {} }), 'invalid-request');
  assert.equal(await refusedKind({ method: 'GET', path: '/v1/index.json', authorization: 'Bearer x' }), 'invalid-request');
  assert.equal(await refusedKind({ method: 'GET', path: '/v1/index.json', authorization: 'Device short' }), 'invalid-request');
  assert.equal(await refusedKind({ method: 'GET', path: '/v1/index.json', etag: 'no-quotes' }), 'invalid-request');
  assert.equal(await refusedKind({ method: 'PUT', path: '/v1/index.json' }), 'invalid-request');
  assert.equal(svc.log.length, 0, 'nothing was sent');
  const httpOnly = createEpgCloudClient({ xhrFactory: svc.factory, origin: 'http://epg-staging.elitestreamplayer.com', ...realTimers });
  assert.equal((await httpOnly.request({ method: 'GET', path: '/v1/index.json', timeoutMs: 1000, maxChars: 10 }).promise).kind, 'invalid-request', 'plain http origin unusable');
  const none = createEpgCloudClient({ xhrFactory: null, origin: O, ...realTimers });
  assert.equal((await none.request({ method: 'GET', path: '/v1/index.json', timeoutMs: 1000, maxChars: 10 }).promise).kind, 'unavailable');
  assert.equal(svc.log.length, 0);
});

test('EPG client: request headers — Authorization only when given, JSON Content-Type for POST, If-None-Match, never Origin; no credentials', async () => {
  const svc = fakeService(() => json(200, { ok: 1 }, { ETag: '"e1"' }));
  const c = client(svc);
  await c.request({ method: 'POST', path: '/v1/device/start', body: {}, timeoutMs: 1000, maxChars: 100 }).promise;
  await c.request({ method: 'GET', path: '/v1/index.json', authorization: 'Device ' + KEY, etag: '"e0"', timeoutMs: 1000, maxChars: 100 }).promise;
  const [a, b] = svc.log;
  assert.equal(a.url, O + '/v1/device/start');
  assert.deepEqual(Object.keys(a.headers).sort(), ['content-type']);
  assert.equal(a.headers['content-type'], 'application/json');
  assert.equal(a.body, '{}');
  assert.deepEqual(Object.keys(b.headers).sort(), ['authorization', 'if-none-match']);
  assert.equal(b.headers.authorization, 'Device ' + KEY);
  assert.equal(b.headers.origin, undefined, 'no Origin header added');
  assert.equal(svc.created[0].withCredentials, false);
  assert.ok(svc.created[1].timeout >= 1000, 'xhr.timeout set as well as the own timer');
});

test('EPG client: status mapping uses the number only; JSON parsed defensively; 429 carries Retry-After or retry_after', async () => {
  for (const [st, kind] of [[0, 'network'], [401, 'unauthorized'], [403, 'revoked'], [404, 'not-found'], [405, 'method'], [429, 'rate-limited'], [500, 'server'], [503, 'server'], [400, 'http'], [418, 'http']]) {
    assert.equal(epgErrorKind(st), kind, String(st));
  }
  const cases = [
    [{ status: 401, text: 'unauthorized' }, 'unauthorized'],
    [{ status: 403, text: '{"error":"revoked"}' }, 'revoked'],
    [{ status: 405, text: 'method not allowed' }, 'method'],
    [{ status: 502, text: '<html>bad gateway' }, 'server'],
    [{ net: true }, 'network'],
    [{ status: 200, text: '{"truncated":' }, 'parse'],
    [{ status: 200, text: '' }, 'parse']
  ];
  for (const [resp, kind] of cases) {
    const c = client(fakeService(() => resp));
    const r = await c.request({ method: 'GET', path: '/v1/index.json', timeoutMs: 1000, maxChars: 1000 }).promise;
    assert.equal(r.ok, false); assert.equal(r.kind, kind, JSON.stringify(resp));
  }
  const body = await client(fakeService(() => json(403, { error: 'revoked' }))).request({ method: 'GET', path: '/v1/index.json', timeoutMs: 1000, maxChars: 1000 }).promise;
  assert.deepEqual(body.json, { error: 'revoked' }, 'error body kept for the caller');
  const rl = await client(fakeService(() => json(429, { error: 'rate_limited', retry_after: 10 }))).request({ method: 'POST', path: '/v1/device/start', timeoutMs: 1000, maxChars: 1000 }).promise;
  assert.equal(rl.kind, 'rate-limited'); assert.equal(rl.retryAfterMs, 10000);
  const rh = await client(fakeService(() => ({ status: 429, text: '', headers: { 'Retry-After': '7' } }))).request({ method: 'POST', path: '/v1/device/start', timeoutMs: 1000, maxChars: 1000 }).promise;
  assert.equal(rh.retryAfterMs, 7000);
});

test('EPG client: ETag returned, 304 Not Modified, HEAD without body; oversize and cross-origin redirect refused', async () => {
  const ok = await client(fakeService(() => json(200, { v: 1 }, { ETag: '"aa"' }))).request({ method: 'GET', path: '/v1/index.json', timeoutMs: 1000, maxChars: 1000 }).promise;
  assert.equal(ok.ok, true); assert.equal(ok.etag, '"aa"'); assert.deepEqual(ok.json, { v: 1 }); assert.equal(ok.notModified, false);
  const nm = await client(fakeService(() => ({ status: 304, text: '', headers: { ETag: 'W/"aa"' } }))).request({ method: 'GET', path: '/v1/index.json', etag: 'W/"aa"', timeoutMs: 1000, maxChars: 1000 }).promise;
  assert.equal(nm.ok, true); assert.equal(nm.notModified, true); assert.equal(nm.status, 304); assert.equal(nm.etag, 'W/"aa"');
  const head = await client(fakeService(() => ({ status: 200, text: '' }))).request({ method: 'HEAD', path: '/v1/index.json', timeoutMs: 1000, maxChars: 0 }).promise;
  assert.equal(head.ok, true, 'HEAD 200 without body is fine');
  const big = await client(fakeService(() => ({ status: 200, text: 'x'.repeat(500) }))).request({ method: 'GET', path: '/v1/index.json', timeoutMs: 1000, maxChars: 100 }).promise;
  assert.equal(big.kind, 'too-large');
  const redir = await client(fakeService(() => ({ status: 200, text: '{}', finalUrl: 'https://evil.example/v1/index.json' }))).request({ method: 'GET', path: '/v1/index.json', timeoutMs: 1000, maxChars: 100 }).promise;
  assert.equal(redir.kind, 'redirect-blocked');
});

test('EPG client: own timeout settles once and aborts; abort() settles as aborted', async () => {
  const clk = createFakeClock();
  const svc = fakeService(() => null); // never answers
  const c = client(svc, { setTimer: clk.setTimer, clearTimer: clk.clearTimer });
  const h = c.request({ method: 'GET', path: '/v1/index.json', timeoutMs: 3000, maxChars: 100 });
  clk.advance(3600);
  const r = await h.promise;
  assert.equal(r.kind, 'timeout'); assert.equal(svc.created[0].aborted, true);
  const h2 = c.request({ method: 'GET', path: '/v1/index.json', timeoutMs: 3000, maxChars: 100 });
  h2.abort();
  assert.equal((await h2.promise).kind, 'aborted');
});

// ---------------------------------------------------------------- activation service

function activation(s, o = {}) {
  const kv = o.kv || kvStore();
  const keys = o.keys === undefined ? persistentKeys() : o.keys;
  const clk = o.clk || createFakeClock();
  const a = createEpgActivation({ client: client(s.svc), keyStore: keys, kv, now: clk.now });
  return { a, kv, keys, clk };
}

test('activation: OFF by default; while OFF start / check refuse locally and nothing is sent', async () => {
  const s = staging();
  const { a, kv } = activation(s);
  assert.equal(a.enabled(), false, 'off by default');
  assert.deepEqual(await a.start(), { ok: false, error: 'off', retryAfterMs: 0 });
  assert.deepEqual(await a.check(), { state: 'error', error: 'off' });
  assert.equal(s.svc.log.length, 0, 'no request while OFF');
  a.setEnabled(true);
  assert.equal(kv.get(KV_EPG_CLOUD, (x) => typeof x === 'boolean', false), true);
});

test('activation: no persistent secure store → unavailable, no request, no fallback to other storage', async () => {
  const s = staging();
  for (const keys of [null, createMemoryKeyStore()]) {
    const { a } = activation(s, { keys });
    a.setEnabled(true);
    assert.equal(a.secureStorage(), false);
    assert.deepEqual(await a.start(), { ok: false, error: 'no-secure-storage', retryAfterMs: 0 });
    assert.deepEqual(await a.check(), { state: 'error', error: 'no-secure-storage' });
  }
  assert.equal(s.svc.log.length, 0);
});

test('activation: full flow — code, pending, slow_down (+5 s), approved; key saved only in the KeyStore; device code sent only to /token', async () => {
  const s = staging();
  const local = createMemoryLocalStore();
  const kv = createKeyValueStore(local, createLogger(50));
  const { a, keys } = activation(s, { kv });
  a.setEnabled(true);
  const st = await a.start();
  assert.equal(st.ok, true);
  const ses = st.session;
  assert.equal(ses.userCode, 'ABCD-EF23');
  assert.equal(ses.verificationUri, O + '/activate');
  assert.equal(ses.intervalMs(), 5000);
  assert.equal(JSON.stringify(ses).indexOf(DEVICE_CODE), -1, 'device code not exposed by the session object');
  assert.deepEqual(await ses.poll(), { state: 'pending' });
  s.slowDownOnce = true;
  assert.deepEqual(await ses.poll(), { state: 'slow-down', nextPollMs: 10000 });
  assert.equal(ses.intervalMs(), 10000);
  s.approved = true;
  assert.deepEqual(await ses.poll(), { state: 'activated' });
  assert.equal(await keys.load(EPG_KEY_ALIAS), KEY, 'key in the secure store');
  assert.equal(await a.hasKey(), true);
  const stored = JSON.stringify(local.keys ? local.keys().map((k) => local.getItem(k)) : local);
  assert.equal(stored.indexOf(KEY), -1, 'key not in local storage / KV');
  const tokenCalls = s.svc.log.filter((r) => r.path === '/v1/device/token');
  assert.equal(tokenCalls.length, 3);
  assert.ok(tokenCalls.every((r) => JSON.parse(r.body).device_code === DEVICE_CODE && r.headers.authorization === undefined));
  assert.ok(s.svc.log.filter((r) => r.path !== '/v1/device/token').every((r) => (r.body || '').indexOf(DEVICE_CODE) < 0));
  assert.deepEqual(await ses.poll(), { state: 'expired' }, 'session is single use after approval');
});

test('activation: expired code, cancel, malformed start response, key-not-saved', async () => {
  const s = staging();
  const { a, clk } = activation(s);
  a.setEnabled(true);
  const st = await a.start();
  clk.advance(601000);
  assert.deepEqual(await st.session.poll(), { state: 'expired' });
  const st2 = await a.start();
  st2.session.cancel();
  assert.deepEqual(await st2.session.poll(), { state: 'cancelled' });

  for (const bad of [json(200, { device_code: DEVICE_CODE, user_code: 'abc' }), json(200, { user_code: 'ABCD-EF23' }), { status: 200, text: 'not json' }]) {
    const b = { svc: fakeService(() => bad) };
    const { a: ab } = activation(b);
    ab.setEnabled(true);
    const r = await ab.start();
    assert.equal(r.ok, false); assert.ok(r.error === 'bad-response' || r.error === 'parse', JSON.stringify(r));
  }
  const evil = { svc: fakeService((req) => req.path === '/v1/device/start' ? json(200, { device_code: DEVICE_CODE, user_code: 'ABCD-EF23', verification_uri: 'https://evil.example/x', interval: 0.01, expires_in: 99999 }) : null) };
  const { a: ae, clk: ce } = activation(evil);
  ae.setEnabled(true);
  const se = (await ae.start()).session;
  assert.equal(se.verificationUri, O + '/activate', 'only the service origin is shown');
  assert.equal(se.intervalMs(), 5000, 'interval floor 5 s');
  assert.equal(se.expiresAt - ce.now(), 600000, 'unreasonable expiry replaced by 10 min');

  s.approved = true;
  const failing = Object.assign(persistentKeys(), { save: () => Promise.reject(new Error('keymanager save failed (X)')) });
  const { a: af } = activation(s, { keys: failing });
  af.setEnabled(true);
  const sf = (await af.start()).session;
  assert.deepEqual(await sf.poll(), { state: 'error', error: 'key-not-saved', retryAfterMs: 0 });
});

test('activation: check — no key, active, revoked (403), unknown key (401); network error recoverable; OFF keeps the key; removeKey deletes only the key', async () => {
  const s = staging();
  const kv = kvStore();
  kv.set('playlists.test', { keep: true });
  const { a, keys } = activation(s, { kv });
  a.setEnabled(true);
  assert.deepEqual(await a.check(), { state: 'no-key' });
  assert.equal(s.svc.log.length, 0, 'no key: nothing sent');
  await keys.save(EPG_KEY_ALIAS, KEY);
  assert.deepEqual(await a.check(), { state: 'active' });
  const head = s.svc.log[s.svc.log.length - 1];
  assert.equal(head.method, 'HEAD'); assert.equal(head.path, '/v1/index.json');
  s.revoked = true;
  assert.deepEqual(await a.check(), { state: 'revoked' });
  await keys.save(EPG_KEY_ALIAS, 'Z'.repeat(43));
  assert.deepEqual(await a.check(), { state: 'unauthorized' });
  s.down = true;
  assert.deepEqual(await a.check(), { state: 'error', error: 'network' });
  s.down = false;
  a.setEnabled(false);
  assert.equal(await keys.load(EPG_KEY_ALIAS), 'Z'.repeat(43), 'switching off keeps the key');
  assert.deepEqual(await a.check(), { state: 'error', error: 'off' });
  await a.removeKey();
  assert.equal(await keys.load(EPG_KEY_ALIAS), null);
  assert.deepEqual(kv.get('playlists.test', (x) => !!x, null), { keep: true }, 'other data untouched');
});

// ---------------------------------------------------------------- UI (Settings + activation screen)

async function boot(o = {}) {
  const s = staging();
  const fp = createFakePlatform({ xhrFactory: s.svc.factory, keyStore: o.keys === undefined ? persistentKeys() : o.keys, ...(o.platform || {}) });
  const clk = createFakeClock();
  const ctx = createAppContext({ platform: fp.platform, build: { mode: 'release', version: '0.3.5', devSinkUrl: '' }, now: clk.now, setTimer: clk.setTimer, clearTimer: clk.clearTimer });
  await ctx.playlists.whenChecked();
  const doc = createFakeDocument();
  const app = startApp(ctx, createDomHost(doc, doc.body), doc, clk.now, { setTimer: clk.setTimer, clearTimer: clk.clearTimer });
  await settle();
  return { s, fp, clk, ctx, doc, app };
}
const epgRequests = (env) => env.s.svc.log.filter((r) => r.url.indexOf(O) === 0);
const visibleLayers = (env) => env.doc.body.childNodes.filter((n) => n.style.display !== 'none' && n.attributes && n.attributes['data-layer']);
const layerText = (env) => { const l = visibleLayers(env); return l[l.length - 1].textContent; };
const screenRows = (env) => {
  const l = visibleLayers(env);
  for (let i = l.length - 1; i >= 0; i--) { const rows = l[i].findAll('ss-set__row'); if (rows.length) { return rows; } }
  return [];
};
const focusedRow = (env) => screenRows(env).filter((r) => /is-focused/.test(r.className)).map((r) => r.attributes['data-row'])[0];
const rowEl = (env, id) => screenRows(env).filter((x) => x.attributes['data-row'] === id)[0];
const rowValue = (env, id) => { const r = rowEl(env, id); return r ? r.findAll('ss-set__value')[0].textContent : null; };
const focusedButton = (env) => env.doc.body.findAll('ss-button').filter((b) => /is-focused/.test(b.className)).map((b) => b.textContent)[0];
async function focusRow(env, id) {
  for (let i = 0; i < 80 && focusedRow(env) !== id; i++) { env.fp.press(40); }
  if (focusedRow(env) !== id) { for (let i = 0; i < 80 && focusedRow(env) !== id; i++) { env.fp.press(38); } }
  assert.equal(focusedRow(env), id, id + ' is focusable');
}
async function pressButton(env, label) {
  for (let i = 0; i < 6 && focusedButton(env) !== label; i++) { env.fp.press(39); }
  assert.equal(focusedButton(env), label);
  env.fp.press(13);
  await settle();
}

test('UI: feature OFF — Settings shows the switch Off, no Activate row, no request to the EPG service at start or in Settings', async () => {
  const env = await boot();
  env.app.router.push('settings');
  await settle();
  assert.ok(rowEl(env, 'accounts'), 'existing Settings rows kept');
  await focusRow(env, 'epg-cloud');
  assert.equal(rowValue(env, 'epg-cloud'), 'Off');
  assert.equal(rowEl(env, 'epg-activate'), undefined, 'no Activate row while OFF');
  assert.equal(epgRequests(env).length, 0, 'no request while OFF');
  // The screen itself, if opened while OFF, does not contact the service either.
  env.app.router.push('epg-activate');
  await settle();
  assert.match(layerText(env), /Switch on the EliteStream guide service in Settings first/);
  assert.equal(epgRequests(env).length, 0);
});

test('UI: feature ON — activation screen, code shown, owner approval, activated; key never on screen; Back closes', async () => {
  const env = await boot();
  env.app.router.push('settings');
  await settle();
  await focusRow(env, 'epg-cloud');
  env.fp.press(13);
  await settle();
  assert.equal(rowValue(env, 'epg-cloud'), 'On');
  assert.equal(epgRequests(env).length, 0, 'switching on sends nothing');
  await focusRow(env, 'epg-activate');
  env.fp.press(13);
  await settle();
  assert.equal(env.app.router.stack().slice(-1)[0], 'epg-activate');
  assert.match(layerText(env), /not activated yet/);
  assert.equal(epgRequests(env).length, 0, 'opening the screen sends nothing');
  await pressButton(env, 'Activate this TV');
  assert.equal(epgRequests(env).length, 1);
  assert.match(layerText(env), /ABCD-EF23/);
  assert.match(layerText(env), /epg-staging\.elitestreamplayer\.com\/activate/);
  assert.match(layerText(env), /Waiting for the owner to approve/);
  env.clk.advance(5000);
  await settle();
  assert.equal(epgRequests(env).filter((r) => r.path === '/v1/device/token').length, 1, 'polls at the server interval');
  env.s.approved = true;
  env.clk.advance(5000);
  await settle();
  assert.match(layerText(env), /This TV is activated/);
  assert.equal(env.doc.body.textContent.indexOf(KEY), -1, 'key never shown');
  assert.equal(env.doc.body.textContent.indexOf(DEVICE_CODE), -1, 'device code never shown');
  assert.equal(await env.fp.platform.keyStore.load(EPG_KEY_ALIAS), KEY);
  const pending = epgRequests(env).length;
  env.clk.advance(60000);
  await settle();
  assert.equal(epgRequests(env).length, pending, 'polling stopped after activation');
  await pressButton(env, 'Check status');
  assert.match(layerText(env), /Activated: this TV may use the guide service/);
  env.s.revoked = true;
  await pressButton(env, 'Check status');
  assert.match(layerText(env), /The owner has removed this TV/);
  await pressButton(env, 'Remove key');
  assert.match(layerText(env), /The key has been removed/);
  assert.equal(await env.fp.platform.keyStore.load(EPG_KEY_ALIAS), null);
  env.fp.press(10009);
  await settle();
  assert.equal(env.app.router.stack().slice(-1)[0], 'settings');
});

test('UI: network interruption while waiting is recoverable; Cancel stops polling; Back stops polling', async () => {
  const env = await boot();
  env.ctx.kv.set(KV_EPG_CLOUD, true);
  env.app.router.push('epg-activate');
  await settle();
  await pressButton(env, 'Activate this TV');
  env.s.down = true;
  env.clk.advance(5000);
  await settle();
  assert.match(layerText(env), /No connection\. Trying again/);
  env.s.down = false;
  env.clk.advance(5000);
  await settle();
  assert.match(layerText(env), /Waiting for the owner to approve/);
  await pressButton(env, 'Cancel');
  assert.match(layerText(env), /not activated yet/);
  const n = epgRequests(env).length;
  env.clk.advance(60000);
  await settle();
  assert.equal(epgRequests(env).length, n, 'no polling after Cancel');
  await pressButton(env, 'Activate this TV');
  env.fp.press(10009);
  await settle();
  const m = epgRequests(env).length;
  env.clk.advance(60000);
  await settle();
  assert.equal(epgRequests(env).length, m, 'no polling after Back');
  // Start failing with no connection: understandable message, Try again.
  env.s.down = true;
  env.app.router.push('epg-activate');
  await settle();
  await pressButton(env, 'Activate this TV');
  assert.match(layerText(env), /No connection to the guide service/);
  assert.equal(focusedButton(env), 'Try again');
});

test('UI: without a persistent secure store the screen says so and sends nothing; other platforms have no setting', async () => {
  const env = await boot({ keys: createMemoryKeyStore() });
  env.ctx.kv.set(KV_EPG_CLOUD, true);
  env.app.router.push('epg-activate');
  await settle();
  assert.match(layerText(env), /no secure storage/);
  assert.equal(env.doc.body.findAll('ss-button').some((b) => b.textContent === 'Activate this TV'), false);
  assert.equal(epgRequests(env).length, 0);

  const br = await boot({ platform: { name: 'browser', info: () => ({ name: 'browser', platformVersion: '', width: 1920, height: 1080, userAgent: 'fake' }) } });
  br.app.router.push('settings');
  await settle();
  assert.equal(rowEl(br, 'accounts') !== undefined, true);
  for (let i = 0; i < 80; i++) { br.fp.press(40); }
  assert.equal(screenRows(br).some((r) => /^epg-/.test(r.attributes['data-row'])), false, 'no EPG service rows off Samsung');
  assert.equal(br.app.router.isRegistered('epg-activate'), false);
});
