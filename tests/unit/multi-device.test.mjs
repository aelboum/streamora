// Multi-device Android (docs/ANDROID-MULTI-DEVICE-AUDIT.md, D2-D7): the first-launch device choice,
// the stored layout, the Settings rows, the phone tab bar, the device strings and the Android
// adapter's device control. Physical-device behaviour (rotation, keyboard, safe areas) is not
// covered here: it needs the real APK on a real TV and phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppContext, startApp } from '../../src/app/bootstrap.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { KV_PREFIX } from '../../src/storage/kv-store.ts';
import { tabOfScreen, PHONE_TABS } from '../../src/components/phone-tabs.ts';
import { deviceTranslator, DEVICE_STRINGS } from '../../src/i18n/strings-device.ts';
import { deviceControl, detectedLayout, isNativeTouch, PHONE_CLASS, PHONE_VIEWPORT, TV_VIEWPORT } from '../../src/app/platform/android-platform.ts';
import { createFakePlatform } from '../fakes/fake-platform.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const BUILD = { mode: 'test', version: '0.0.0-test', devSinkUrl: '' };
const key = (k) => ({ key: k, repeat: false, heldMs: 0, code: 0 });

/** A device control as the Android adapter gives it (APK 0.3.11+), recording every apply. */
function fakeDevice(detected) {
  const state = { applied: [], layout: 'tv' };
  const control = {
    detected: () => detected,
    current: () => state.layout,
    apply: (l) => { state.applied.push(l); state.layout = l; }
  };
  return { control, state };
}
function start(fp) {
  const clock = createFakeClock();
  const ctx = createAppContext({ platform: fp.platform, build: BUILD, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const doc = createFakeDocument();
  const app = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { ctx, clock, doc, app };
}
function androidWith(dev) { return createFakePlatform({ name: 'android', device: dev ? dev.control : null }); }
const stored = (env) => env.ctx.kv.get('config', (x) => typeof x === 'object', null);

test('first launch: the device choice opens instead of Home, with the detected layout recommended and chosen', () => {
  const dev = fakeDevice('phone');
  const env = start(androidWith(dev));
  assert.deepEqual(env.app.router.stack(), ['device-setup']);
  assert.deepEqual(dev.state.applied, ['phone'], 'the page follows the device until the choice');
  assert.equal((stored(env) || { ui: {} }).ui.device, undefined, 'nothing stored before the choice');
  const cards = env.doc.body.findAll('ss-devsel-card');
  assert.equal(cards.length, 2);
  assert.match(cards[1].className, /is-chosen/, 'phone preselected');
  assert.equal(cards[1].findAll('ss-devsel-card__rec').length, 1, 'recommended badge on the phone card');
  assert.match(env.doc.body.findAll('ss-devsel-confirm')[0].textContent, /Smartphone/);
});

test('first launch: Back does not skip the choice; OK on the button stores and applies it, then opens Home', () => {
  const dev = fakeDevice('tv');
  const fp = androidWith(dev);
  const env = start(fp);
  env.app.router.handleKey(key('back'));
  assert.deepEqual(env.app.router.stack(), ['device-setup'], 'still asking');
  env.app.router.handleKey(key('right')); // cards: TV -> Smartphone
  env.app.router.handleKey(key('ok'));    // choose Smartphone, focus moves to the button
  assert.deepEqual(dev.state.applied, ['tv'], 'choosing a card stores nothing');
  env.app.router.handleKey(key('ok'));    // confirm
  assert.deepEqual(dev.state.applied, ['tv', 'phone']);
  assert.deepEqual(env.app.router.stack(), ['home']);
  assert.equal(stored(env).ui.device, 'phone');
  // Next start: no question, the stored layout applies before any screen.
  const dev2 = fakeDevice('tv');
  const again = start(createFakePlatform({ name: 'android', device: dev2.control, localStore: fp.platform.localStore }));
  assert.deepEqual(again.app.router.stack(), ['home']);
  assert.deepEqual(dev2.state.applied, ['phone']);
});

test('no device control (Samsung, browser, APK before 0.3.11): no question, no tab bar, no Settings rows', () => {
  const env = start(createFakePlatform());
  assert.deepEqual(env.app.router.stack(), ['home']);
  assert.equal(env.doc.body.findAll('ss-tabs').length, 0);
  assert.equal(env.doc.body.findAll('ss-devsel').length, 0);
  env.app.router.push('settings');
  const rows = env.doc.body.findAll('ss-set__row').map((r) => r.attributes['data-row']);
  assert.ok(!rows.includes('device-tv') && !rows.includes('device-phone'));
});

test('an invalid stored layout counts as not chosen yet', () => {
  const fp = androidWith(fakeDevice('tv'));
  fp.platform.localStore.setItem(KV_PREFIX + 'config', JSON.stringify({ v: 1, d: { ui: { device: 'tablet' } } }));
  const env = start(fp);
  assert.deepEqual(env.app.router.stack(), ['device-setup']);
});

test('Settings: Device layout rows switch the layout at once, keep it and reopen Settings on the row', () => {
  const dev = fakeDevice('tv');
  const fp = androidWith(dev);
  fp.platform.localStore.setItem(KV_PREFIX + 'config', JSON.stringify({ v: 1, d: { ui: { device: 'tv' } } }));
  const env = start(fp);
  assert.deepEqual(dev.state.applied, ['tv']);
  env.app.router.push('settings');
  let f = null;
  for (let i = 0; i < 80; i++) {
    f = env.doc.body.findAll('ss-set__row').filter((r) => /is-focused/.test(r.className))[0];
    if (f && f.attributes['data-row'] === 'device-phone') break;
    env.app.router.handleKey(key('down'));
  }
  assert.equal(f.attributes['data-row'], 'device-phone');
  env.app.router.handleKey(key('ok'));
  assert.deepEqual(dev.state.applied, ['tv', 'phone']);
  assert.deepEqual(env.app.router.stack(), ['home', 'settings']);
  assert.equal(stored(env).ui.device, 'phone');
});

test('phone tab bar: shown over the main screens only, marks the tab and leaves room for itself', () => {
  assert.equal(tabOfScreen('home', 'home'), 'home');
  assert.equal(tabOfScreen('vod-browse', 'series'), 'series');
  assert.equal(tabOfScreen('vod-browse', 'live'), 'movies');
  assert.equal(tabOfScreen('player', 'home'), '');
  assert.equal(tabOfScreen('live-tv', 'live'), 'live', 'phone Live TV is a list screen with the tab bar');
  assert.deepEqual(PHONE_TABS.map((x) => x.id), ['home', 'live', 'movies', 'series', 'search', 'settings']);

  const fp = androidWith(fakeDevice('phone'));
  fp.platform.localStore.setItem(KV_PREFIX + 'config', JSON.stringify({ v: 1, d: { ui: { device: 'phone' } } }));
  const env = start(fp);
  const bar = env.doc.body.findAll('ss-tabs')[0];
  assert.ok(bar, 'tab bar in the page');
  assert.equal(bar.getAttribute('data-touch'), 'native', 'taps are clicks, not remote keys');
  assert.match(bar.className, /is-shown/);
  assert.match(env.doc.documentElement.className, /\bss-tabs-on\b/);
  assert.match(bar.findAll('ss-tabs__item')[0].className, /is-active/);
  env.app.router.push('settings');
  assert.match(bar.findAll('ss-tabs__item')[5].className, /is-active/);
  assert.equal(env.app.router.push('playlists'), true);
  assert.ok(!/is-shown/.test(bar.className), 'hidden over other screens');
  assert.ok(!/ss-tabs-on/.test(env.doc.documentElement.className));
  env.app.stop();
  assert.equal(env.doc.body.findAll('ss-tabs').length, 0, 'removed on stop');
});

test('device strings: every language has every key; others fall through to the app strings', () => {
  const keys = Object.keys(DEVICE_STRINGS.en).sort();
  for (const lang of ['nl', 'fr', 'es', 'de']) assert.deepEqual(Object.keys(DEVICE_STRINGS[lang]).sort(), keys, lang);
  let lang = 'nl';
  const t = deviceTranslator(() => lang, (k) => 'base:' + k);
  assert.equal(t('devsel.use', { name: 'TV' }), DEVICE_STRINGS.nl['devsel.use'].split('{name}').join('TV'));
  assert.equal(t('nav.home'), 'base:nav.home');
  lang = 'xx';
  assert.equal(t('devsel.title'), DEVICE_STRINGS.en['devsel.title']);
});

test('android adapter: device control only with an APK that can turn the screen; apply sets viewport, class, rotation and video mapping', () => {
  const calls = [];
  const meta = { content: TV_VIEWPORT, setAttribute(k, v) { this[k] = v; } };
  const html = { className: 'ss-theme-original' };
  const win = {
    document: { documentElement: html, querySelector: (q) => (/viewport/.test(q) ? meta : null) },
    ElitePlayer: { setPhoneLayout: (on) => calls.push('video:' + on) }
  };
  const oldApk = { deviceType: () => 'tv' };
  assert.equal(deviceControl(win, oldApk, () => {}, { phone: false }), null);
  const b = { deviceType: () => 'phone', setOrientation: (m) => calls.push('rotate:' + m) };
  let refits = 0;
  const dc = deviceControl(win, b, () => { refits++; }, { phone: false });
  assert.equal(dc.detected(), 'phone');
  dc.apply('phone');
  assert.equal(meta.content, PHONE_VIEWPORT);
  assert.match(html.className, new RegExp('\\b' + PHONE_CLASS + '\\b'));
  assert.match(html.className, /ss-theme-original/, 'other classes kept');
  assert.equal(dc.current(), 'phone');
  dc.apply('tv');
  assert.equal(meta.content, TV_VIEWPORT);
  assert.ok(!html.className.includes(PHONE_CLASS));
  assert.equal(refits, 2);
  assert.deepEqual(calls, ['rotate:phone', 'video:true', 'rotate:tv', 'video:false']);
  // A failing bridge never breaks the layout change.
  const bad = deviceControl({ document: win.document }, { deviceType: () => { throw new Error('x'); }, setOrientation: () => { throw new Error('x'); } }, () => {}, { phone: false });
  assert.doesNotThrow(() => bad.apply('phone'));
  assert.equal(detectedLayout({ deviceType: () => { throw new Error('x'); } }), 'phone');
});

test('android touch: elements inside data-touch="native" keep their own touch handling', () => {
  const bar = { getAttribute: (a) => (a === 'data-touch' ? 'native' : null), parentNode: null };
  const item = { getAttribute: () => null, parentNode: bar };
  const icon = { getAttribute: () => null, parentNode: item };
  assert.equal(isNativeTouch(icon), true);
  assert.equal(isNativeTouch({ getAttribute: () => null, parentNode: { getAttribute: () => null, parentNode: null } }), false);
  assert.equal(isNativeTouch(null), false);
});
