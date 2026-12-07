// Live TV UI (Stage 5), driven by remote key codes through the real key router and screen router,
// against the real PlaylistService, EpgService and UserLists (memory stores, fake HTTP server),
// the fake playback engine and a fake DOM. Covers channel and category navigation, favourites,
// recently watched, search, channel details, previous/next channel, player state and errors,
// the system-keyboard (IME) strategy, and performance with 1,000 / 10,000 / 50,000 channels.
import { createPhonePlayerControls } from '../../src/screens/phone/phone-player-controls.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRouter } from '../../src/navigation/router.ts';
import { createKeyRouter } from '../../src/navigation/key-router.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { registerPlaylistScreens } from '../../src/screens/playlist-screens.ts';
import { registerLiveScreens, textOpener } from '../../src/screens/live-screens.ts';
import { keyboardLayout, KEY_COLUMNS } from '../../src/screens/keyboard-overlay.ts';
import { IME_DONE, IME_CANCEL } from '../../src/screens/text-entry-overlay.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createPlaylistService } from '../../src/services/playlist-service.ts';
import { createEpgService } from '../../src/services/epg-service.ts';
import { createUserLists } from '../../src/services/user-lists.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createCatalogueStore } from '../../src/storage/catalogue-store.ts';
import { createSecretStore } from '../../src/storage/secret-store.ts';
import { createMemoryFileStore, createMemoryKeyStore, createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createHttpClient } from '../../src/api/http-client.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeServer } from '../fakes/fake-http-server.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createPhoneLiveScreen, windowOf, PHONE_LIVE_ROW } from '../../src/screens/phone/phone-live-screen.ts';
import { createPhoneGuideScreen } from '../../src/screens/phone/phone-guide-screen.ts';
import { createCategoryPrefsStore } from '../../src/content/category-prefs.ts';

const M3U = readFileSync(new URL('../fixtures/m3u/provider-extended.m3u', import.meta.url), 'utf8');
const GUIDE = readFileSync(new URL('../fixtures/xmltv/guide.xml', import.meta.url), 'utf8');
const KEY = { left: 37, up: 38, right: 39, down: 40, ok: 13, back: 10009, chUp: 427, chDown: 428, playPause: 10252, green: 404 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(5);
  }
}

function makeM3u(n, groups) {
  const parts = ['#EXTM3U url-tvg="http://epg.example.org/guide.xml"\n'];
  for (let i = 0; i < n; i++) {
    parts.push('#EXTINF:-1 tvg-id="ch' + i + '" tvg-logo="http://logos.example.org/' + (i % 500) + '.png" group-title="Group ' + (i % groups) + '",Channel ' + i + '\nhttp://s.example/live/' + i + '.ts\n');
  }
  return parts.join('');
}

function makeGuide(channels, perChannel, base) {
  const parts = ['<?xml version="1.0"?><tv>'];
  const f = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').substring(0, 14) + ' +0000';
  for (let c = 0; c < channels; c++) {
    parts.push('<channel id="ch' + c + '"><display-name>Channel ' + c + '</display-name></channel>');
  }
  for (let c = 0; c < channels; c++) {
    for (let k = 0; k < perChannel; k++) {
      const s = base + (k - 2) * 3600000;
      parts.push('<programme start="' + f(s) + '" stop="' + f(s + 3600000) + '" channel="ch' + c + '"><title>Show ' + k + ' on ' + c + '</title><desc>Episode description ' + k + '</desc></programme>');
    }
  }
  parts.push('</tv>');
  return parts.join('');
}

async function setup(opts = {}) {
  const now = opts.now || Date.UTC(2025, 10, 23, 12, 15);
  const clockNow = () => now + (Date.now() - started);
  const started = Date.now();
  const local = createMemoryLocalStore();
  const files = createMemoryFileStore();
  const log = createLogger(2000);
  const kv = createKeyValueStore(local, log);
  const srv = createFakeServer((url) => {
    if (url.includes('xmltv.php') || url.includes('guide.xml')) return { status: 200, body: opts.guide || GUIDE, chunk: 1048576 };
    if (url.includes('.gz')) return { status: 404 };
    return { status: 200, body: opts.m3u || M3U, chunk: 1048576 };
  });
  const http = createHttpClient({ xhrFactory: srv.factory });
  const timers = { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h) };
  const catalogue = createCatalogueStore(files, { budgetChars: 50000000, maxChars: 100000000 }, clockNow, log);
  const playlists = createPlaylistService({
    kv, catalogue, secrets: createSecretStore(createMemoryKeyStore()), http, now: clockNow, log: log.child('playlists'), timers,
    retry: { attempts: 1, delaysMs: [] },
    limits: { requestTimeoutMs: 5000, maxResponseChars: 2000000, maxPlaylistChars: 100000000, idleTimeoutMs: 5000, totalTimeoutMs: 120000 }
  });
  const epg = createEpgService({
    playlists, catalogue, http, now: clockNow, timers: { ...timers, now: clockNow }, log: log.child('epg'),
    limits: { maxChars: 100000000, idleTimeoutMs: 5000, totalTimeoutMs: 120000, pastHours: 2, futureHours: 24, maxPerChannel: 300, maxTotal: 400000, staleMs: 12 * 3600000, defaultOffsetMin: 0 }
  });
  const lists = createUserLists(kv);
  const fe = createFakeEngine();
  const doc = createFakeDocument();
  const t = createTranslator('en');
  const router = createRouter(createDomHost(doc, doc.body), log.child('router'));
  const textInput = { active: false };
  const lifeCbs = [];
  const lifecycle = { on: (cb) => { lifeCbs.push(cb); return () => lifeCbs.splice(lifeCbs.indexOf(cb), 1); } };
  registerPlaylistScreens(router, { doc, playlists, t, now: clockNow, ...timers, openText: textOpener(!!opts.ime), live: true });
  registerLiveScreens(router, {
    doc, t, playlists, epg, lists, lifecycle, engine: fe.engine, textInput, preferIme: !!opts.ime, touch: !!opts.touch, phoneLayout: opts.phone ? () => true : undefined, now: clockNow, ...timers, log,
    player: { bufferSec: 2, prepareTimeoutMs: 15000, zapDebounceMs: 40, retryDelaysMs: [50, 50, 50] },
    preview: opts.preview ? { debounceMs: opts.debounceMs || 60, quietMs: opts.quietMs } : null,
    parental: opts.parental || null,
    ai: opts.ai || null,
    catPrefs: opts.cats ? createCategoryPrefsStore(kv) : undefined,
    phoneScreen: opts.phone ? (id, deps, p, nav) => (id === 'tv-guide' ? createPhoneGuideScreen(deps, p, nav) : createPhoneLiveScreen(deps, p, nav)) : undefined,
    touchControls: opts.touchControls ? (api) => createPhonePlayerControls(doc, t, api) : undefined
  });
  router.register('diagnostics', () => ({ mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => false, destroy() {} }));
  let k = 0;
  const keyRouter = createKeyRouter({ now: () => (k += 200), throttleMs: 110, allowBrowserKeys: false, dispatch: (e) => router.handleKey(e), textInputActive: () => textInput.active });
  const ev = (code) => ({ keyCode: code, preventDefault() {} });
  function press(name, times = 1) {
    for (let i = 0; i < times; i++) {
      const code = typeof name === 'number' ? name : KEY[name];
      keyRouter.keyDown(ev(code));
      keyRouter.keyUp(ev(code));
    }
  }
  const layer = () => { const l = doc.body.childNodes.filter((n) => n.style.display !== 'none' && n.attributes && n.attributes['data-layer']); return l[l.length - 1]; };
  const focused = () => { const f = layer().findAll('is-focused'); return f.map((x) => x.textContent); };
  const pl = (await playlists.add({ name: 'Home', kind: 'm3u', url: 'https://secure.example.org/get.php?username=demo_user&password=demo_pass_9f3k' })).playlist;
  await playlists.update(pl.id, { epgTime: 'auto' }); // the fixture guides state correct +0000 offsets
  const imp = await playlists.refresh(pl.id).result;
  assert.equal(imp.ok, true, JSON.stringify(imp));
  return { router, press, layer, focused, doc, fe, lists, epg, playlists, pl, textInput, log, t, srv, lifeCbs, kv };
}

async function openLive(env) {
  env.router.push('live-tv', { playlistId: env.pl.id });
  await until(() => env.log.entries().some((e) => e.msg === 'live tv ready'), 30000, 'live tv ready');
  await until(() => /Guide (updated|update failed)|No guide/.test(env.layer().textContent) && !env.epg.status().refreshing, 30000, 'guide');
}

const rows = (env) => env.layer().findAll('ss-ch').filter((r) => r.style.display !== 'none');
const rowNames = (env) => rows(env).map((r) => r.findAll('ss-ch__name')[0].textContent);
const focusedRow = (env) => env.layer().findAll('ss-ch').find((r) => / is-focused/.test(r.className));
const focusedCat = (env) => env.layer().findAll('ss-cat').find((r) => / is-focused/.test(r.className));

test('Live TV: channel list, logos, current programme, channel details, channel navigation', async () => {
  const env = await setup();
  await openLive(env);
  const names = rowNames(env);
  assert.equal(names[0], 'News One HD');
  assert.equal(names.length, 8, 'Stage 7B.1: 8 rows of 100 in the channel panel');
  const first = rows(env)[0];
  assert.equal(first.findAll('ss-ch__logo')[0].attributes.src, 'http://logos.example.org/uk/news-one.png');
  assert.equal(first.findAll('ss-ch__now')[0].textContent, 'Midday "Special"', 'current programme from the EPG');
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'News One HD');
  await sleep(150);
  const info = env.layer().findAll('ss-live__info')[0].textContent;
  assert.match(info, /News One HD/);
  assert.match(info, /Channel 1 · UK \| News/);
  assert.match(info, /12:00|13:00/, 'local start time shown');
  assert.match(info, /Midday "Special"/);
  assert.match(info, /Raw <b>text<\/b> & more/, 'description as plain text');
  assert.match(info, /Afternoon Report/, 'next programme');
  env.press('down', 2);
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'Sport Max 1');
  env.press('up');
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'News Two');
  env.press('down', 30);
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'Grouped By EXTGRP', 'stops at the last channel');
  env.press('chUp');
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'News Two', 'CH+ pages up by 8 rows (Stage 7B.1)');
  env.press('chUp');
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'News One HD', 'CH+ stops at the first channel');
  await sleep(150);
  const news2 = (await env.playlists.loadLive(env.pl.id)).catalogue.channels.find((c) => c.name === 'News Two');
  assert.deepEqual(env.epg.nowNext(news2), { now: null, next: null });
  env.press('down');
  await sleep(150);
  assert.match(env.layer().findAll('ss-live__info')[0].textContent, /No guide information/, 'missing programme data');
});

test('AI-08 Live TV: Red and the "AI info" action ask about the programme on now; the answer appears in a dialog', async () => {
  const calls = [];
  const ai = {
    manager: { runTask: (task, req, o) => { calls.push({ task, req, o }); return Promise.resolve({ ok: true, text: 'A lunchtime news special.', provider: 'gemini', model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, cached: false, fallback: false }); } },
    registry: { descriptor: () => ({ name: 'Google Gemini' }) }
  };
  const env = await setup({ ai });
  await openLive(env);
  await sleep(150);
  env.press(403); // Red
  await sleep(20);
  assert.equal(env.router.overlay(), 'ai-info');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].task, 'epg.summary', 'the programme has a description');
  assert.match(calls[0].req.prompt, /^Channel: News One HD\nProgramme: Midday "Special"\nDescription: /);
  assert.doesNotMatch(calls[0].req.prompt, /secure\.example|demo_user|demo_pass|https?:/, 'nothing from the playlist address');
  assert.match(env.layer().textContent, /A lunchtime news special\./);
  env.press('back');
  assert.equal(env.router.overlay(), null, 'Back closes the dialog');
  env.press('right');
  const buttons = env.layer().findAll('ss-live__actions')[0].findAll('ss-button').map((b) => b.textContent);
  assert.deepEqual(buttons, ['Watch', 'Add to favourites', 'TV guide', 'Update guide', 'AI info']);
  env.press('right', 4);
  assert.deepEqual(env.focused().filter((x) => x === 'AI info'), ['AI info']);
  env.press('ok');
  await sleep(20);
  assert.equal(env.router.overlay(), 'ai-info', 'D6: reachable with arrows and OK');
  assert.equal(calls.length, 2);
});

test('Live TV: category navigation, Back steps left then leaves', async () => {
  const env = await setup();
  env.router.resetTo('playlists');
  await openLive(env);
  env.press('back');
  assert.equal(focusedCat(env).findAll('ss-cat__name')[0].textContent, 'All channels');
  env.press('down');
  assert.equal(focusedCat(env).findAll('ss-cat__name')[0].textContent, 'UK | News');
  await sleep(200);
  assert.deepEqual(rowNames(env), ['News One HD', 'News Two'], 'list follows the focused category (debounced)');
  env.press('down');
  env.press('down');
  env.press('ok'); // NL | Kinderen -> channels immediately
  assert.deepEqual(rowNames(env), ['Kids Fun']);
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'Kids Fun');
  env.press('left');
  assert.ok(focusedCat(env));
  env.press('back');
  assert.deepEqual(env.router.stack(), ['playlists'], 'Back from the categories leaves Live TV');
});

test('Favourites and recently watched; player opens, zaps with CH+/CH−/↑/↓, records history', async () => {
  const env = await setup();
  await openLive(env);
  env.press('right'); // actions
  assert.deepEqual(env.focused().filter((x) => x === 'Watch'), ['Watch']);
  env.press('right');
  env.press('ok'); // Add to favourites
  assert.equal(rows(env)[0].findAll('ss-ch__fav')[0].textContent, '★');
  assert.deepEqual(env.lists.favourites(env.pl.id).length, 1);
  assert.match(env.layer().textContent, /Remove from favourites/);
  env.press('left');
  env.press('back');
  env.press('up', 2); // All -> Recent -> Favourites
  env.press('ok');
  assert.deepEqual(rowNames(env), ['News One HD']);
  env.press('ok'); // watch
  assert.deepEqual(env.router.stack().slice(-1), ['player']);
  await until(() => env.fe.loads().length === 1, 2000, 'load');
  assert.equal(env.fe.loads()[0].bufferSec, 2);
  assert.match(env.layer().textContent, /Loading…/);
  env.fe.prepared();
  env.fe.picture();
  await sleep(10);
  assert.equal(env.layer().findAll('ss-player__status')[0].textContent, '');
  assert.deepEqual(env.lists.recent(env.pl.id).length, 1, 'recently watched recorded when the picture starts');
  assert.ok(env.doc.body.className.includes('ss-playing'), 'page transparent for the video plane');
  env.press('back');
  assert.equal(env.router.stack().slice(-1)[0], 'live-tv');
  assert.equal(env.doc.body.className.includes('ss-playing'), false);
  env.press('back');
  env.press('down', 2); // Favourites -> Recent -> All
  env.press('ok');
  env.press('down');
  env.press('ok'); // play News Two from "All channels"
  await until(() => env.fe.loads().length === 2, 2000, 'second load');
  env.fe.prepared(); env.fe.picture();
  env.press('chUp');
  assert.match(env.layer().findAll('ss-banner__name')[0].textContent, /Sport Max 1/, 'banner updates immediately');
  env.press('up');
  env.press('down');
  env.press('chDown');
  assert.match(env.layer().findAll('ss-banner__name')[0].textContent, /News Two/);
  await until(() => env.fe.loads().length === 3, 2000, 'debounced zap');
  assert.match(env.fe.loads()[2].url, /\/live\/demo_user\/demo_pass_9f3k\/1002\.ts$/, 'zapped back to News Two once, after the debounce');
  env.fe.prepared(); env.fe.picture();
  env.press('playPause');
  assert.match(env.layer().textContent, /Paused/);
  env.press('playPause');
  env.press('down', 2);
  await until(() => env.fe.loads().length === 4, 2000, 'zap to the previous channel (wraps)');
  env.fe.failPrepare('connection');
  await sleep(10);
  assert.match(env.layer().textContent, /The channel can’t be reached\. Press OK to try again/);
  env.press('ok');
  await until(() => env.fe.loads().length === 5, 2000, 'retry');
  env.press('back');
  env.press('back');
  env.press('up');
  await sleep(200);
  assert.equal(focusedCat(env).findAll('ss-cat__name')[0].textContent, 'Recently watched');
  assert.ok(rowNames(env).length >= 2, 'recent list shows watched channels');
  // Home key while playing: suspend and restore.
  env.press('ok');
  env.press('ok');
  await until(() => env.fe.loads().length === 6, 2000, 'play from recent');
  env.fe.prepared(); env.fe.picture();
  env.lifeCbs.forEach((cb) => cb('hidden'));
  env.lifeCbs.forEach((cb) => cb('visible'));
  await until(() => env.fe.loads().length === 7, 2000, 'reopened after Home');
});

test('Channel search with the app keyboard: name and number; no results; results open the player', async () => {
  const env = await setup();
  await openLive(env);
  env.press('back');
  env.press('up', 3);
  assert.equal(focusedCat(env).findAll('ss-cat__name')[0].textContent, 'Search');
  env.press('ok');
  assert.equal(env.router.overlay(), 'keyboard', 'no IME in this environment: app keyboard');
  const kl = keyboardLayout(env.t, 'text');
  const pos = () => Number(env.layer().findAll('is-focused')[0].attributes['data-key']);
  function goKey(target) {
    const tr = Math.floor(target / KEY_COLUMNS);
    while (Math.floor(pos() / KEY_COLUMNS) < tr) env.press('down');
    while (Math.floor(pos() / KEY_COLUMNS) > tr) env.press('up');
    while (pos() < target) env.press('right');
    while (pos() > target) env.press('left');
  }
  for (const c of 'sport') { goKey(kl.findIndex((x) => x.text === c)); env.press('ok'); }
  goKey(kl.findIndex((x) => x.action === 'done'));
  env.press('ok');
  assert.deepEqual(rowNames(env), ['Sport Max 1', 'Sport Max 2']);
  assert.match(focusedCat(env) ? '' : env.layer().textContent, /Search: “sport”/);
  assert.equal(focusedRow(env).findAll('ss-ch__name')[0].textContent, 'Sport Max 1', 'focus on the first result');
  env.press('back');
  env.press('ok'); // search again: number
  goKey(kl.findIndex((x) => x.action === 'clear')); env.press('ok');
  env.press(48 + 1); env.press(48 + 0); env.press(48 + 2); // remote digits "102"
  goKey(kl.findIndex((x) => x.action === 'done')); env.press('ok');
  assert.deepEqual(rowNames(env), ['News Two'], 'channel number search');
  env.press('back');
  env.press('ok');
  goKey(kl.findIndex((x) => x.action === 'clear')); env.press('ok');
  for (const c of 'zzz') { goKey(kl.findIndex((x) => x.text === c)); env.press('ok'); }
  goKey(kl.findIndex((x) => x.action === 'done')); env.press('ok');
  assert.deepEqual(rowNames(env), []);
  assert.match(env.layer().textContent, /No channel matches this search/);
});

test('Keyboard on a touch screen (Android): the hints say tap, not OK or TV keyboard', async () => {
  const env = await setup({ ime: true, touch: true });
  await openLive(env);
  env.press('back');
  env.press('up', 3);
  env.press('ok'); // Search -> system keyboard dialog
  assert.equal(env.router.overlay(), 'text-entry');
  await sleep(5);
  assert.match(env.layer().textContent, /Type with the keyboard\. Tap Done to save\./);
  assert.equal(/TV keyboard/.test(env.layer().textContent), false);
  env.press('back'); // leave the field
  assert.match(env.layer().textContent, /Tap the field to type again\./);
});

// Phone fix (2026-12-07): in the Smartphone layout the sheet offers no on-screen (TV) keyboard;
// an Android TV keeps it.
test('Keyboard on a phone: no On-screen keyboard button; on an Android TV it stays', async () => {
  for (const phone of [false, true]) {
    const env = await setup({ ime: true, touch: true, phone });
    env.router.openOverlay('text-entry', { title: 'Key', value: '', mode: 'secret', maxLength: 80, onDone() {} });
    await sleep(5);
    const text = env.doc.body.textContent;
    assert.equal(/On-screen keyboard/.test(text), !phone, phone ? 'phone: no button' : 'TV: button');
    assert.match(text, /Done/);
    assert.match(text, /Cancel/);
    env.router.closeOverlay && env.router.closeOverlay();
  }
});

test('Keyboard strategy: Samsung IME preferred, Back closes the IME first, Done/Cancel keys, password input, fallback keeps the text', async () => {
  const env = await setup({ ime: true });
  await openLive(env);
  env.press('back');
  env.press('up', 3);
  env.press('ok'); // Search -> system keyboard dialog
  assert.equal(env.router.overlay(), 'text-entry');
  await sleep(5);
  const input = env.layer().findAll('ss-ime__input')[0];
  assert.equal(input.attributes.type, 'text');
  assert.equal(env.doc.activeElement, input, 'input focused: the TV raises its keyboard');
  assert.equal(env.textInput.active, true);
  env.press('down');
  env.press('ok');
  assert.equal(env.router.overlay(), 'text-entry', 'arrows and OK go to the IME, not the app');
  env.press('back');
  assert.equal(env.textInput.active, false, 'first Back closes the IME only');
  assert.equal(env.router.overlay(), 'text-entry');
  assert.deepEqual(env.focused(), ['Done']);
  env.press('up');
  env.press('ok'); // field -> type again
  assert.equal(env.textInput.active, true);
  input.value = 'kids';
  input.dispatch('keydown', { keyCode: IME_DONE });
  assert.equal(env.router.overlay(), null);
  assert.deepEqual(rowNames(env), ['Kids Fun']);
  assert.equal(input.value, '', 'field cleared after use');
  // IME Cancel key, then the app keyboard fallback keeps what was typed.
  env.press('back');
  env.press('ok');
  await sleep(5);
  const input2 = env.layer().findAll('ss-ime__input')[0];
  input2.value = 'spo';
  input2.dispatch('keydown', { keyCode: IME_CANCEL });
  assert.equal(env.textInput.active, false);
  env.press('right');
  assert.deepEqual(env.focused(), ['On-screen keyboard']);
  env.press('ok');
  assert.equal(env.router.overlay(), 'keyboard');
  assert.match(env.layer().textContent, /spo▏/, 'fallback starts with the text typed so far');
  env.press('back');
  assert.equal(env.router.overlay(), null);
  // Password fields in the playlist form use a masked input; Back twice cancels without saving.
  env.router.resetTo('playlists');
  env.router.push('playlist-form', { mode: 'add-xtream' });
  env.press('down', 3);
  env.press('ok');
  await sleep(5);
  const pw = env.layer().findAll('ss-ime__input')[0];
  assert.equal(pw.attributes.type, 'password');
  assert.equal(pw.attributes.autocomplete, 'off');
  pw.value = 'secret1';
  env.press('back'); // close the IME; focus on Done
  // Show / Hide: the password is visible only on request.
  env.press('right');
  assert.deepEqual(env.focused(), ['Show']);
  env.press('ok');
  assert.equal(pw.attributes.type, 'text', 'Show reveals the password');
  assert.deepEqual(env.focused(), ['Hide']);
  env.press('ok');
  assert.equal(pw.attributes.type, 'password', 'Hide masks it again');
  env.press('ok'); // show again, then cancel: closing hides it again
  assert.equal(pw.attributes.type, 'text');
  env.press('back');
  assert.equal(env.router.overlay(), null);
  assert.equal(pw.attributes.type, 'password', 'closing the dialog hides the password again');
  assert.equal(pw.value, '', 'cancelled password cleared');
  assert.match(env.layer().textContent, /PasswordNot set/);
  assert.equal(JSON.stringify(env.log.entries()).includes('secret1'), false);
});

for (const n of [1000, 10000, 50000]) {
  test('performance with ' + n.toLocaleString('en') + ' channels: render, category switch, navigation, search, EPG', async () => {
    const heap0 = process.memoryUsage().heapUsed;
    const env = await setup({ m3u: makeM3u(n, 100), guide: makeGuide(Math.min(n, 2000), 26, Date.UTC(2025, 10, 23, 12, 15)) });
    const t0 = Date.now();
    env.router.push('live-tv', { playlistId: env.pl.id });
    await until(() => env.log.entries().some((e) => e.msg === 'live tv ready'), 60000, 'ready');
    const readyMs = Date.now() - t0;
    const guideT0 = Date.now();
    await until(() => env.epg.status().state === 'ready' && !env.epg.status().refreshing, 120000, 'guide');
    const guideMs = Date.now() - guideT0;
    const screen = env.layer();
    assert.equal(screen.findAll('ss-ch').length, 8, 'pooled rows: DOM size independent of the channel count');
    assert.equal(screen.findAll('is-focused').length, 1, 'one focus indicator');
    let m = Date.now();
    env.press('down', 200);
    const navMs = (Date.now() - m) / 200;
    env.press('back');
    m = Date.now();
    env.press('down');
    await until(() => rowNames(env)[1] === 'Channel 100', 2000, 'category switch: ' + JSON.stringify(rowNames(env).slice(0, 3)) + ' ' + (focusedCat(env) ? focusedCat(env).textContent : 'no cat focus'));
    const catMs = Date.now() - m - 150; // minus the 150 ms debounce
    assert.equal(env.layer().findAll('is-focused').length, 1, 'only the category is focused after the switch');
    env.press('up', 4);
    env.press('ok');
    const kl = keyboardLayout(env.t, 'text');
    const pos = () => Number(env.layer().findAll('is-focused')[0].attributes['data-key']);
    const goKey = (target) => { while (Math.floor(pos() / KEY_COLUMNS) < Math.floor(target / KEY_COLUMNS)) env.press('down'); while (pos() < target) env.press('right'); while (pos() > target) env.press('left'); };
    env.press(48 + 9); env.press(48 + 9);
    m = Date.now();
    goKey(kl.findIndex((x) => x.action === 'done')); env.press('ok');
    const searchMs = Date.now() - m;
    assert.ok(rowNames(env).length > 0);
    const heapMb = Math.round((process.memoryUsage().heapUsed - heap0) / 1048576);
    console.log('live ui [W] ' + n + ' channels: ready ' + readyMs + ' ms, guide refresh ' + guideMs + ' ms (' + env.epg.status().programmes + ' programmes), ' +
      'key ' + navMs.toFixed(2) + ' ms/press, category switch ' + catMs + ' ms, search ' + searchMs + ' ms, heap +' + heapMb + ' MB');
    assert.ok(navMs < 20, 'navigation handled in < 20 ms per key press');
  });
}

// ---------------------------------------------------------------- Stage 7E: mini live preview
const FULL_RECT = [0, 0, 1920, 1080];
const htmlPlaying = (env) => / ?ss-playing/.test(env.doc.body.className) && / ?ss-playing/.test(env.doc.documentElement.className);
const slot = (env) => env.layer().findAll('ss-preview')[0];
const ground = (env) => env.layer().findAll('ss-ground')[0];

test('Stage 7E preview: the focused channel plays in the slot after the focus rests; picture makes the slot a hole', async () => {
  const env = await setup({ preview: true });
  await openLive(env);
  assert.ok(slot(env), 'preview slot in the details column');
  assert.equal(env.layer().findAll('ss-info__logo').length, 0, 'the logo moved into the slot');
  await until(() => env.fe.loads().length === 1, 2000, 'preview load');
  assert.equal(env.fe.loads()[0].bufferSec, 2);
  const r = env.fe.rects[env.fe.rects.length - 1];
  assert.deepEqual([r[2], r[3]], [556, 313], 'video rectangle = slot');
  assert.equal(htmlPlaying(env), true, 'page transparent while the preview is active');
  assert.doesNotMatch(ground(env).className, /is-hidden/, 'ground strips repaint the background around the slot');
  assert.match(slot(env).textContent, /Loading preview/);
  env.fe.prepared();
  env.fe.picture();
  await sleep(10);
  assert.match(slot(env).className, /is-live/);
  assert.equal(env.lists.recent(env.pl.id).length, 0, 'a preview is not "recently watched"');
});

test('Stage 7E preview: rapid ↑↓ opens only the channel the focus rests on; every change stops the old stream first', async () => {
  const env = await setup({ preview: true });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'first preview');
  env.fe.prepared();
  env.fe.picture();
  const before = env.fe.calls.length;
  env.press('down', 4);
  await sleep(400);
  const after = env.fe.calls.slice(before);
  assert.equal(after.filter((c) => c.op === 'load').length, 1, 'one load for 4 fast moves');
  assert.equal(after[0].op, 'stop', 'old stream stopped before the next one opens');
  assert.equal(env.fe.pendingUrl(), env.fe.loads()[1].url, 'the open load is the rested-on channel');
  assert.notEqual(env.fe.loads()[1].url, env.fe.loads()[0].url);
});

test('Stage 7E preview: OK hands the decoder to the full-screen player; Back resumes the preview; leaving releases everything', async () => {
  const env = await setup({ preview: true });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'preview');
  env.fe.prepared();
  env.fe.picture();
  env.press('ok');
  assert.deepEqual(env.router.stack().slice(-1), ['player']);
  assert.deepEqual(env.fe.rects[env.fe.rects.length - 1], FULL_RECT, 'full-screen rectangle restored before the player opens');
  await until(() => env.fe.loads().length === 2, 2000, 'player load');
  env.fe.prepared();
  env.fe.picture();
  await sleep(20);
  assert.equal(env.fe.loads().length, 2, 'the stopped preview does not react to the player picture');
  assert.equal(env.lists.recent(env.pl.id).length, 1, 'the player records history');
  env.press('back');
  assert.deepEqual(env.router.stack().slice(-1), ['live-tv']);
  await until(() => env.fe.loads().length === 3, 2000, 'preview again');
  env.fe.prepared();
  env.fe.picture();
  await sleep(10);
  assert.match(slot(env).className, /is-live/);
  env.press('back'); // channels -> categories: the preview keeps playing
  assert.match(slot(env).className, /is-live/);
  env.router.push('diagnostics'); // another screen on top (Live TV is the root here, Back cannot leave)
  assert.deepEqual(env.fe.rects[env.fe.rects.length - 1], FULL_RECT);
  assert.equal(htmlPlaying(env), false, 'page opaque again');
  assert.equal(env.fe.calls[env.fe.calls.length - 1].op, 'stop', 'decoder released');
});

test('Stage 7E preview: a failed channel shows "Preview not available" and is not retried', async () => {
  const env = await setup({ preview: true });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'preview');
  env.fe.failPrepare('connection');
  await sleep(300);
  assert.equal(env.fe.loads().length, 1, 'no reconnect loop while browsing');
  assert.match(slot(env).textContent, /Preview not available/);
  assert.equal(htmlPlaying(env), false, 'page opaque again after the failure');
});

test('Stage 7E preview: without the option the Live TV screen is unchanged (logo in the details, no playback while browsing)', async () => {
  const env = await setup();
  await openLive(env);
  await sleep(300);
  assert.equal(env.fe.loads().length, 0);
  assert.equal(env.layer().findAll('ss-preview').length, 0);
});

// ---------------------------------------------------------------- Stage 7F: no logo over the picture
const logoEl = (env) => slot(env).findAll('ss-preview__logo')[0];

test('Stage 7F preview: the logo disappears when the picture starts and stays hidden on re-renders; failure brings logo + message back', async () => {
  const env = await setup({ preview: true });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'preview');
  assert.doesNotMatch(slot(env).className, /is-live/, 'loading: logo shown');
  assert.match(slot(env).textContent, /Loading preview/);
  assert.equal(logoEl(env).style.visibility || '', '', 'no inline visibility (it used to beat the is-live rule)');
  env.fe.prepared();
  env.fe.picture();
  await sleep(10);
  assert.match(slot(env).className, /is-live/, 'picture: logo and note hidden by the is-live class');
  // Re-render while live (focus to the actions and back re-renders the details).
  env.press('right');
  env.press('left');
  await sleep(200);
  assert.match(slot(env).className, /is-live/, 'still live after re-renders: no stale logo over the picture');
  assert.equal(logoEl(env).style.visibility || '', '');
  // Next channel: the old picture stops, the new logo shows until its picture starts.
  env.press('down');
  await sleep(200); // details re-render 120 ms after the focus move
  assert.doesNotMatch(slot(env).className, /is-live/, 'new channel: logo, not the old picture');
  await until(() => env.fe.loads().length === 2, 2000, 'next preview');
  env.fe.failPrepare('connection');
  await sleep(20);
  assert.doesNotMatch(slot(env).className, /is-live/);
  assert.match(slot(env).textContent, /Preview not available/, 'failure: logo + message');
});

test('Stage 7F preview: a channel without a logo gets the no-logo class (empty box, no broken image)', async () => {
  const m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="a" group-title="G",No Logo One\nhttp://s.example/live/1.ts\n#EXTINF:-1 tvg-id="b" group-title="G",No Logo Two\nhttp://s.example/live/2.ts\n';
  const env = await setup({ preview: true, m3u });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'preview');
  assert.match(slot(env).className, /no-logo/);
  env.fe.prepared();
  env.fe.picture();
  await sleep(10);
  assert.match(slot(env).className, /is-live/);
});

// ---------------------------------------------------------------- accent-insensitive channel search
test('Live TV search is accent-insensitive: "cafe" and "munchen" find "Café TV" and "MÜNCHEN EINS"; names shown as stored', async () => {
  const m3u = '#EXTM3U url-tvg="http://epg.example.org/guide.xml"\n' +
    ['News One', 'Café TV', 'MÜNCHEN EINS', 'News Two'].map((n, i) =>
      '#EXTINF:-1 tvg-id="acc' + i + '" group-title="News",' + n + '\nhttp://s.example/live/acc' + i + '.ts\n').join('');
  const env = await setup({ m3u });
  await openLive(env);
  env.press('back');
  env.press('up', 3);
  assert.equal(focusedCat(env).findAll('ss-cat__name')[0].textContent, 'Search');
  const kl = keyboardLayout(env.t, 'text');
  const pos = () => Number(env.layer().findAll('is-focused')[0].attributes['data-key']);
  function goKey(target) {
    const tr = Math.floor(target / KEY_COLUMNS);
    while (Math.floor(pos() / KEY_COLUMNS) < tr) env.press('down');
    while (Math.floor(pos() / KEY_COLUMNS) > tr) env.press('up');
    while (pos() < target) env.press('right');
    while (pos() > target) env.press('left');
  }
  function search(word) {
    env.press('ok');
    assert.equal(env.router.overlay(), 'keyboard');
    goKey(kl.findIndex((x) => x.action === 'clear')); env.press('ok');
    for (const c of word) { goKey(kl.findIndex((x) => x.text === c)); env.press('ok'); }
    goKey(kl.findIndex((x) => x.action === 'done'));
    env.press('ok');
  }
  search('cafe');
  await until(() => rowNames(env).join() === 'Café TV', 2000, 'cafe → Café TV');
  env.press('back');
  search('munchen');
  await until(() => rowNames(env).join() === 'MÜNCHEN EINS', 2000, 'munchen → MÜNCHEN EINS');
  env.press('back');
  search('news');
  await until(() => rowNames(env).join() === 'News One,News Two', 2000, 'plain search unchanged');
});

// ---------------------------------------------------------------- TV guide over the playing channel
test('TV guide (2026-11-30): the channel plays full screen behind a see-through guide; Back returns to the Live TV preview', async () => {
  const env = await setup({ preview: true });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'preview load');
  const channelUrl = env.fe.loads()[0].url;
  env.press('green');
  assert.equal(env.router.stack().slice(-1)[0], 'tv-guide');
  await until(() => env.fe.loads().length === 2, 2000, 'guide video load');
  assert.equal(env.fe.loads()[1].url, channelUrl, 'the same channel plays behind the guide');
  // The full-screen rect may follow the load by a tick (an intermittent failure in full-file runs).
  const full = () => env.fe.rects[env.fe.rects.length - 1].join() === '0,0,1920,1080';
  await until(full, 2000, 'full screen').catch((e) => { throw new Error(e.message + '; rects: ' + JSON.stringify(env.fe.rects)); });
  assert.equal(htmlPlaying(env), true, 'page transparent: the video shows through');
  assert.equal(env.layer().findAll('ss-guide--video').length, 1, 'see-through guide style');
  env.fe.prepared();
  env.fe.picture();
  await sleep(10);
  // Back: the guide's player is released, the Live TV preview takes over again.
  env.press('back');
  assert.equal(env.router.stack().slice(-1)[0], 'live-tv');
  await until(() => env.fe.loads().length === 3, 2000, 'preview again');
  const last = env.fe.rects[env.fe.rects.length - 1];
  assert.deepEqual([last[2], last[3]], [556, 313], 'back in the preview slot');
});

test('TV guide (2026-12-01 TV finding): OK on the programme on now opens the player with the picture visible (not sound over a black page)', async () => {
  const env = await setup({ preview: true });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'preview load');
  env.press('green');
  await until(() => env.fe.loads().length === 2, 2000, 'guide video load');
  env.fe.prepared();
  env.fe.picture();
  await sleep(10);
  env.press('ok'); // the programme on now: watch the channel
  assert.equal(env.router.stack().slice(-1)[0], 'player');
  // The guide's video stopped after the player was mounted; the page must stay transparent.
  assert.equal(htmlPlaying(env), true, 'page transparent: the picture shows');
  const r = env.fe.rects[env.fe.rects.length - 1];
  assert.deepEqual(r, [0, 0, 1920, 1080], 'full screen');
  env.press('back'); // player → guide
  env.press('back'); // guide → Live TV (its preview ends with the test, as in the test above)
  assert.equal(env.router.stack().slice(-1)[0], 'live-tv');
});

test('preview: a single move opens without the scroll wait; held keys open only the channel the focus rests on', async () => {
  const env = await setup({ preview: true, quietMs: 500, debounceMs: 900 });
  await openLive(env);
  await until(() => env.fe.loads().length === 1, 2000, 'preview');
  await sleep(600);
  env.press('down');
  await until(() => env.fe.loads().length === 2, 700, 'no scroll wait after a rest (only the 120 ms of the details)');
  env.press('down');
  await sleep(250); // the details moved on; the preview waits, the last move was just now
  env.press('down');
  await sleep(250);
  assert.equal(env.fe.loads().length, 2, 'scrolling waits');
  await until(() => env.fe.loads().length === 3, 3000, 'the last one');
  await sleep(1000);
  assert.equal(env.fe.loads().length, 3, 'nothing in between');
});

// Multi-device Android P2: the phone Live TV (taps and finger scrolling; the same groups and lists).
test('phone Live TV: windowed rows for a large list, groups as chips, search, favourite and tap to play', async () => {
  assert.deepEqual(windowOf(0, 600, 3000, PHONE_LIVE_ROW, 6), { first: 0, end: 15 });
  assert.deepEqual(windowOf(68 * 1000, 600, 3000, PHONE_LIVE_ROW, 6), { first: 994, end: 1015 });
  assert.deepEqual(windowOf(68 * 2990, 600, 3000, PHONE_LIVE_ROW, 6), { first: 2984, end: 3000 });
  assert.deepEqual(windowOf(0, 600, 0, PHONE_LIVE_ROW, 6), { first: 0, end: 0 });
  const env = await setup({ phone: true, m3u: makeM3u(3000, 12) });
  env.router.push('live-tv', { playlistId: env.pl.id });
  await until(() => env.layer().findAll('ss-plive-row').length > 0, 30000, 'phone rows');
  assert.equal(env.layer().findAll('ss-ch').length, 0, 'not the TV list');
  const shown = env.layer().findAll('ss-plive-row').filter((r) => r.style.display !== 'none');
  assert.ok(shown.length > 5 && shown.length < 40, 'only a window of rows is in the page: ' + shown.length);
  assert.equal(env.layer().findAll('ss-plive__spacer')[0].style.height, (3000 * PHONE_LIVE_ROW) + 'px');
  const chips = env.layer().findAll('ss-plive__chip');
  assert.match(chips[2].className, /is-on/, 'All channels first');
  assert.equal(chips.length, 3 + 12, 'Favourites, Recent, All, then the 12 groups');
  chips[3].dispatch('click');
  assert.equal(env.layer().findAll('ss-plive__spacer')[0].style.height, (250 * PHONE_LIVE_ROW) + 'px', 'one group: 250 channels');
  const search = env.layer().findAll('ss-plive__search')[0];
  search.value = 'Channel 2999'; search.dispatch('input');
  const hits = env.layer().findAll('ss-plive-row').filter((r) => r.style.display !== 'none');
  assert.deepEqual(hits.map((r) => r.findAll('ss-plive-row__name')[0].textContent), ['Channel 2999']);
  hits[0].findAll('ss-plive-row__fav')[0].dispatch('click', { stopPropagation() {} });
  assert.equal(env.lists.favourites(env.pl.id).length, 1);
  hits[0].dispatch('click');
  assert.deepEqual(env.router.stack(), ['live-tv', 'player']);
});

// Multi-device Android P2: touch controls over the live player (phone layout only).
test('phone live player controls: channel name, next / previous channel, channel list (a tap beside it closes it), ← leaves', async () => {
  const ev = (x) => ({ stopPropagation() {}, preventDefault() {}, clientX: x || 0 });
  const env = await setup({ phone: true, touchControls: true, m3u: makeM3u(30, 3) });
  env.router.push('live-tv', { playlistId: env.pl.id });
  await until(() => env.layer().findAll('ss-plive-row').length > 0, 30000, 'phone rows');
  env.layer().findAll('ss-plive-row').filter((r) => r.style.display !== 'none')[0].dispatch('click');
  assert.deepEqual(env.router.stack(), ['live-tv', 'player']);
  const L = env.layer();
  const one = (c) => L.findAll(c)[0];
  assert.equal(L.findAll('ss-ptouch').length, 1, 'touch layer over the picture');
  assert.equal(L.findAll('ss-ptouch__seek').length, 0, 'no seek bar on live TV');
  const first = one('ss-ptouch__title').textContent;
  assert.match(first, /Channel/);
  one('ss-ptouch__chup').dispatch('click', ev());
  assert.notEqual(one('ss-ptouch__title').textContent, first, 'next channel');
  one('ss-ptouch__chdown').dispatch('click', ev());
  assert.equal(one('ss-ptouch__title').textContent, first, 'previous channel');
  one('ss-ptouch__channels').dispatch('click', ev());
  assert.ok(!/is-hidden/.test(one('ss-chlist').className), 'channel list open');
  assert.match(one('ss-ptouch__ui').className, /is-hidden/, 'controls step aside');
  one('ss-ptouch').dispatch('click', ev(300));
  assert.match(one('ss-chlist').className, /is-hidden/, 'a tap beside the list closes it');
  assert.equal(env.router.stack().slice(-1)[0], 'player');
  one('ss-ptouch__back').dispatch('click', ev());
  assert.deepEqual(env.router.stack(), ['live-tv']);
  env.router.resetTo('playlists'); // stops the Live TV clock
});

// Multi-device Android P3: the phone TV guide (owner's choice: one channel's schedule as a list).
test('phone TV guide: the Guide button opens the schedule of one channel; now marked; ‹ › change channel; taps watch or open the programme', async () => {
  const env = await setup({ phone: true });
  env.router.push('live-tv', { playlistId: env.pl.id });
  await until(() => env.layer().findAll('ss-plive-row').length > 0, 30000, 'phone rows');
  await until(() => env.epg.status().playlistId === env.pl.id && env.epg.status().state !== 'loading' && !env.epg.status().refreshing, 30000, 'guide loaded');
  env.layer().findAll('ss-plive__guide')[0].dispatch('click');
  assert.equal(env.router.stack().slice(-1)[0], 'tv-guide');
  assert.equal(env.layer().findAll('ss-guide__grid').length, 0, 'not the TV grid');
  const name = () => env.layer().findAll('ss-pguide__name')[0].textContent;
  const first = name();
  assert.ok(first, 'first channel of the list');
  assert.match(env.layer().findAll('ss-pguide__prev')[0].className, /is-disabled/, 'no channel before the first');
  // Step to Sport Max with ›; the chips show only a window around the channel.
  let steps = 0;
  while (!/Sport Max/.test(name()) && steps < 30) { env.layer().findAll('ss-pguide__next')[0].dispatch('click'); steps++; }
  assert.match(name(), /Sport Max/);
  assert.ok(env.layer().findAll('ss-plive__chip').length <= 21, 'a window of channel chips');
  const rows = () => env.layer().findAll('ss-pguide__prog');
  const titles = rows().map((r) => r.findAll('ss-pguide__title')[0].textContent);
  assert.deepEqual(titles, ['Live Football', 'Highlights (no seconds, no offset)']);
  assert.match(rows()[0].className, /is-live/, 'on now');
  assert.equal(rows()[0].findAll('ss-pguide__now').length, 1, 'Now label');
  assert.equal(rows()[0].findAll('ss-pguide__bar').length, 1, 'progress of the programme on now');
  assert.equal(env.layer().findAll('ss-pguide__day')[0].textContent, 'Today');
  // An upcoming programme opens its details (Remind me / Record …).
  rows()[1].dispatch('click');
  assert.equal(env.router.overlay(), 'guide-programme');
  env.router.closeOverlay();
  // The programme on now watches the channel, zapping over the same list.
  await until(() => !env.router.overlay(), 2000, 'details closed');
  rows()[0].dispatch('click');
  assert.equal(env.router.stack().slice(-1)[0], 'player');
  env.router.resetTo('playlists');
});

// Multi-device Android P3: Manage categories on the phone (taps; saved at once, as on the TV).
test('phone Live TV: Manage categories hides, moves and restores groups; saved at once; the shown list follows', async () => {
  const env = await setup({ phone: true, cats: true, m3u: makeM3u(240, 12) });
  env.router.push('live-tv', { playlistId: env.pl.id });
  await until(() => env.layer().findAll('ss-plive-row').length > 0, 30000, 'phone rows');
  const chips = () => env.layer().findAll('ss-plive__chip');
  const groups = () => chips().slice(3, -1).map((c) => c.childNodes[0].textContent);
  const before = groups();
  assert.equal(before.length, 12);
  const manage = chips().slice(-1)[0];
  assert.match(manage.className, /ss-plive__manage/, 'Manage categories is the last chip');
  manage.dispatch('click');
  const sheet = () => env.layer().findAll('ss-pcat')[0];
  assert.doesNotMatch(sheet().className, /is-hidden/);
  const rows = () => sheet().findAll('ss-pcat__row');
  assert.equal(rows().length, 12);
  assert.match(rows()[0].findAll('ss-pcat__up')[0].className, /is-disabled/, 'the first row cannot move up');
  rows()[0].dispatch('click'); // hide the first group
  assert.match(rows()[0].className, /is-off/);
  assert.equal(rows()[0].findAll('ss-pcat__count')[0].textContent, 'Hidden');
  rows()[2].findAll('ss-pcat__up')[0].dispatch('click', { stopPropagation() {} }); // third group one place up
  assert.match(sheet().findAll('ss-pcat__note')[0].textContent, /Saved/);
  const saved = createCategoryPrefsStore(env.kv).get(env.pl.id, 'live');
  assert.equal(saved.hidden.length, 1, 'stored at once');
  // Android Back closes the sheet, not the screen; the chips follow the new order.
  env.router.handleKey({ key: 'back', repeat: false, heldMs: 0, code: 0 });
  assert.match(sheet().className, /is-hidden/);
  assert.deepEqual(env.router.stack(), ['live-tv']);
  assert.deepEqual(groups(), [before[2], before[1]].concat(before.slice(3)));
  // Restore defaults asks first (Cancel first), then shows every group again in the provider order.
  chips().slice(-1)[0].dispatch('click');
  sheet().findAll('ss-pcat__restore')[0].dispatch('click');
  assert.equal(env.router.overlay(), 'confirm');
  env.router.closeOverlay();
  assert.equal(rows().length, 12);
  sheet().findAll('ss-pbar__back')[0].dispatch('click');
  assert.match(sheet().className, /is-hidden/, 'the top bar arrow closes it too');
  assert.equal(createCategoryPrefsStore(env.kv).get(env.pl.id, 'live').hidden.length, 1, 'Cancel changes nothing');
  env.router.resetTo('playlists');
});
