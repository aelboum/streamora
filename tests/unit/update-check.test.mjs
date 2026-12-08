// Update check: version file, comparison, the daily automatic check, Skip, Settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../relay/src/worker.js';
import { RELEASE } from '../../relay/src/release.js';
import { compareVersions } from '../../src/services/update-package.ts';
import { createUpdateChecker, parseRelease, CHECK_EVERY_MS } from '../../src/services/update-check.ts';
import { createAppContext, startApp } from '../../src/app/bootstrap.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakePlatform } from '../fakes/fake-platform.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';

const file = (version, notes = { en: ['Better'] }) => ({ v: 1, apps: { samsung: version ? { version, notes } : null, android: null } });

test('release file: served by the relay, readable by the app, every platform named', async () => {
  const get = (method) => worker.fetch(new Request('https://pair.elitestreamplayer.com/v1/release', { method }), {});
  const r = await get('GET');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(await r.json(), RELEASE);
  assert.equal((await get('POST')).status, 405);
  assert.equal((await get('OPTIONS')).status, 204);
  assert.deepEqual(Object.keys(RELEASE.apps), ['samsung', 'android', 'lite', 'lg', 'titan']);
  for (const a of Object.values(RELEASE.apps).filter(Boolean)) {
    assert.deepEqual(Object.keys(a.notes).sort(), ['de', 'en', 'es', 'fr', 'nl']);
    assert.match(a.url, /^(https:\/\/.+)?$/);
    assert.match(a.date, /^\d{4}-\d\d-\d\d$/);
  }
  for (const l of ['en', 'nl', 'de', 'es', 'fr']) { assert.equal(parseRelease(RELEASE, 'samsung', l).notes.length, RELEASE.apps.samsung.notes[l].length); }
});

test('versions compare by number; a bad file never counts as an update', async () => {
  assert.ok(compareVersions('0.3.10', '0.3.9') > 0 && compareVersions('1.0.0', '0.9.9') > 0 && compareVersions('0.3.6', '0.3.7') < 0);
  assert.equal(compareVersions('0.3.6', '0.3.6'), 0);
  for (const bad of [null, 'x', {}, { v: 2, apps: {} }, { v: 1 }, file('9'), file('1.0.0-beta'), { v: 1, apps: { samsung: 'x' } }]) { assert.equal(parseRelease(bad, 'samsung', 'en'), undefined, JSON.stringify(bad)); }
  assert.equal(parseRelease(file(null), 'samsung', 'en'), null);
  assert.deepEqual(parseRelease(file('1.0.0', { en: ['a', 5, 'x'.repeat(300)] }), 'samsung', 'nl').notes, ['a', 'x'.repeat(160)]);
  assert.deepEqual(parseRelease(file('1.0.0', null), 'samsung', 'en').notes, []);
  const clock = createFakeClock(1e12);
  let answer = { ok: true, json: file('0.3.7') };
  const u = createUpdateChecker({ http: { request: () => ({ abort() {}, promise: Promise.resolve(answer) }) }, baseUrl: 'https://x.test', kv: createKeyValueStore(createMemoryLocalStore(), createLogger(5)), now: clock.now, version: '0.3.6', app: 'samsung', lang: () => 'en' });
  assert.equal((await u.check()).state, 'new');
  answer = { ok: true, json: file('0.3.6') }; assert.equal((await u.check()).state, 'latest');
  answer = { ok: true, json: file('0.3.5') }; assert.equal((await u.check()).state, 'latest');
  answer = { ok: true, json: file(null) }; assert.equal((await u.check()).state, 'none');
  answer = { ok: false, json: null }; assert.equal((await u.check()).state, 'offline');
  assert.equal(u.due(), true);
  u.checked(); assert.equal(u.due(), false);
  clock.advance(CHECK_EVERY_MS); assert.equal(u.due(), true);
  u.setAuto(false); assert.deepEqual([u.due(), u.auto()], [false, false]);
  u.skip('0.3.7'); assert.deepEqual([u.skipped('0.3.7'), u.skipped('0.3.8'), u.auto()], [true, false, false]);
});

function app(fileNow, kvBefore) {
  const fp = createFakePlatform();
  const clock = createFakeClock(1e12);
  const asked = [];
  const state = { file: fileNow };
  fp.platform.xhrFactory = () => {
    const x = { status: 0, responseText: '', responseURL: '', readyState: 0, open(m, u) { x.u = u; }, setRequestHeader() {}, getResponseHeader: () => null, abort() {},
      send() {
        if (!/\/v1\/release$/.test(x.u) || !state.file) { if (x.onerror) { x.onerror(); } return; }
        asked.push(x.u);
        Promise.resolve().then(() => { x.status = 200; x.responseText = JSON.stringify(state.file); x.responseURL = x.u; x.readyState = 4; if (x.onreadystatechange) { x.onreadystatechange(); } if (x.onload) { x.onload(); } if (x.onloadend) { x.onloadend(); } });
      } };
    return x;
  };
  const ctx = createAppContext({ platform: fp.platform, build: { mode: 'test', version: '0.3.6', devSinkUrl: '' }, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, engineFactory: () => createFakeEngine().engine });
  if (kvBefore) { ctx.kv.set('update', kvBefore); }
  const doc = createFakeDocument();
  const a = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const settle = () => new Promise((r) => setTimeout(r, 40));
  return { a, ctx, doc, asked, state, clock, settle, text: () => doc.body.textContent, key: (k) => a.router.handleKey({ key: k, code: 0, repeat: false, heldMs: 0 }), saved: () => ctx.kv.get('update', (x) => !!x, null) };
}

test('app: a new version is announced once a day after the start; Later and Skip; never over a film', async () => {
  const e = app(file('0.4.0'));
  e.clock.advance(9000); await e.settle();
  assert.equal(e.asked.length, 0);
  e.clock.advance(2000); await e.settle();
  assert.equal(e.a.router.overlay(), 'confirm');
  assert.match(e.text(), /Version 0\.4\.0 is available/);
  assert.match(e.text(), /You have version 0\.3\.6\./);
  assert.match(e.text(), /• Better/);
  assert.match(e.text(), /elitestreamplayer\.com\/downloads/);
  e.key('right'); e.key('ok');
  assert.equal(e.saved().skip, '0.4.0');
  assert.equal(/[?&]/.test(e.asked[0]), false, 'nothing is sent along');
  e.a.stop();

  const skip = app(file('0.4.0'), { auto: true, last: 0, skip: '0.4.0' });
  skip.clock.advance(11000); await skip.settle();
  assert.deepEqual([skip.asked.length, skip.a.router.overlay()], [1, null]);
  skip.a.stop();
  for (const kv of [{ auto: false, last: 0, skip: '' }, { auto: true, last: 1e12 - 1000, skip: '' }]) {
    const off = app(file('0.4.0'), kv);
    off.clock.advance(11000); await off.settle();
    assert.equal(off.asked.length, 0);
    off.a.stop();
  }
  const film = app(file('0.4.0'));
  film.a.router.register('player', () => ({ mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => false, destroy() {} }));
  film.a.router.push('player');
  film.clock.advance(11000); await film.settle();
  assert.equal(film.a.router.overlay(), null);
  assert.equal(film.saved(), null, 'asked again the next time');
  film.a.stop();
});

test('app: Settings checks on request and has the switch', async () => {
  const e = app(file('0.3.6'), { auto: false, last: 0, skip: '' });
  const rows = () => e.doc.body.findAll('ss-set__row');
  const to = (id) => { for (let i = 0; i < 60; i++) { const f = rows().find((r) => /is-focused/.test(r.className)); if (f && f.attributes['data-row'] === id) { return f; } e.key('down'); } return assert.fail(id); };
  e.a.router.push('settings');
  const check = async (f) => { e.state.file = f; to('update'); e.key('ok'); await e.settle(); const s = e.text(); assert.equal(e.a.router.overlay(), 'confirm'); e.key('ok'); return s; };
  assert.match(await check(file('0.3.6')), /You have the latest version \(0\.3\.6\)/);
  assert.match(await check(file('0.3.7')), /Version 0\.3\.7 is available/);
  assert.match(await check(file(null)), /No version has been published/);
  assert.match(await check(null), /cannot be reached/);
  assert.match(to('update-auto').textContent, /Off/);
  e.key('ok');
  assert.match(to('update-auto').textContent, /On/);
  assert.equal(e.saved().auto, true);
  e.state.file = file('0.3.7'); e.key('up'); to('update'); e.key('ok');
  e.a.router.resetTo('home'); await e.settle();
  assert.equal(e.a.router.overlay(), null, 'the viewer went on');
  e.a.stop();
});
