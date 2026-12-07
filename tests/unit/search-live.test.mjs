// Live search (2026-11-29): results update while typing on the docked Search keyboard.
// A key changes the query at once; the search runs after a short pause (TYPE_PAUSE_MS), a newer
// key cancels the running scan, the previous results stay until new ones arrive, and the focus
// stays on the keyboard. The TV keyboard (query box / "TV keyboard" key) still works as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSearchScreen, TYPE_PAUSE_MS } from '../../src/screens/search-screen.ts';
import { searchKeyLayout, SEARCH_KB_COLUMNS } from '../../src/components/search-keyboard.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createPhoneSearchScreen, CHANNEL_STEP } from '../../src/screens/phone/phone-search-screen.ts';
import { deviceTranslator } from '../../src/i18n/strings-device.ts';

const flush = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 10; i++) await flush(); }
const EN = createTranslator('en');
let hold = false;

/** A movie list with a real (instant) name search that records each call and cancel. */
function view(section, names) {
  const items = names.map((n, i) => ({ id: section + i, name: n, categoryId: '1', adult: false, year: 2000 + i }));
  const loaded = new Set();
  const calls = [];
  return {
    section, total: items.length, categories: [],
    all: () => ({ length: items.length, at: (i) => i }),
    byCategory: () => ({ length: 0, at: (i) => i }),
    item: (p) => (loaded.has(p) ? items[p] : null),
    failed: () => false,
    ensure: (ps) => { ps.forEach((p) => loaded.add(p)); return Promise.resolve(); },
    search(q, max, onProgress) {
      const c = { q, cancelled: false, release: null };
      calls.push(c);
      const words = q.toLowerCase().split(/\s+/);
      const hits = [];
      items.forEach((it, i) => { const n = it.name.toLowerCase(); if (words.every((w) => n.indexOf(w) >= 0) && hits.length < max) hits.push(i); });
      // Held until released (or released at once) so a test can type while a scan runs.
      const result = new Promise((res) => { c.release = () => { if (onProgress) onProgress(hits.slice()); res(hits); }; });
      if (!hold) c.release();
      return { result, cancel: () => { c.cancelled = true; } };
    },
    pagesInMemory: () => 0, timings: () => ({ maxReadMs: 0, maxDecodeMs: 0 }),
    calls
  };
}

function env() {
  const doc = createFakeDocument();
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const channels = ['Action TV', 'News One'].map((n, i) => ({ id: 'c' + i, num: i + 1, name: n, categoryId: 'k', adult: false, streamRef: { kind: 'url', url: 'http://x/' + i } }));
  const playlists = {
    activeId: () => 'p1', get: () => ({ id: 'p1', name: 'Provider', kind: 'xtream' }), list: () => [{ id: 'p1', name: 'Provider', kind: 'xtream' }],
    loadLive: () => Promise.resolve({ status: 'ok', catalogue: { categories: [], channels }, meta: {}, ms: 1 })
  };
  const views = { movie: view('movie', ['Action Jackson', 'Avatar', 'Accident', 'Bad Boys', 'The Accountant']), series: view('series', ['Acapulco']) };
  const vod = { supported: () => true, state: () => ({ at: 1 }), load: (_p, sec) => Promise.resolve({ status: 'ok', view: views[sec], ms: 1 }) };
  const timers = [];
  const setTimer = (fn, ms) => { const hd = { fn, ms, done: false }; timers.push(hd); return hd; };
  const clearTimer = (hd) => { if (hd) hd.done = true; };
  // The typing-pause timers only (the 1.5 s "understand a request" timer has its own test).
  const fire = () => { const due = timers.filter((x) => !x.done && x.ms === TYPE_PAUSE_MS); due.forEach((x) => { x.done = true; x.fn(); }); return due.length; };
  let textOpts = null;
  const pushed = [];
  const nav = { isRegistered: () => true, push: (n, p) => { pushed.push([n, p]); return true; }, resetTo: () => true, stack: () => ['search'] };
  const screen = createSearchScreen({ doc, t: EN, playlists, vod, kv, openText: (_n, o) => { textOpts = o; }, setTimer, clearTimer }, nav);
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  const keys = searchKeyLayout(EN);
  const key = (k) => screen.onKey({ key: k, repeat: false, heldMs: 0, code: 0 });
  const focusedKey = () => root.findAll('ss-skb__key').findIndex((k) => k.className.includes('is-focused'));
  /** Moves the keyboard focus to a key (the focus must be on the keyboard) and presses OK. */
  function press(label) {
    const target = keys.findIndex((k) => k.label === label);
    assert.ok(target >= 0, 'key ' + label);
    let at = focusedKey();
    assert.ok(at >= 0, 'focus on the keyboard');
    while (Math.floor(at / SEARCH_KB_COLUMNS) > Math.floor(target / SEARCH_KB_COLUMNS)) { key('up'); at -= SEARCH_KB_COLUMNS; }
    while (Math.floor(at / SEARCH_KB_COLUMNS) < Math.floor(target / SEARCH_KB_COLUMNS)) { key('down'); at += SEARCH_KB_COLUMNS; }
    while (at % SEARCH_KB_COLUMNS > target % SEARCH_KB_COLUMNS) { key('left'); at--; }
    while (at % SEARCH_KB_COLUMNS < target % SEARCH_KB_COLUMNS) { key('right'); at++; }
    assert.equal(focusedKey(), target);
    key('ok');
  }
  const type = (s) => { for (const ch of s) press(ch); };
  const box = () => root.findAll('ss-srch__query')[0].textContent;
  const rowLabels = () => root.findAll('ss-srch__row').map((r) => r.findAll('ss-srch__label')[0].textContent);
  const titles = (i) => root.findAll('ss-srch__row')[i].findAll('ss-srch__title').map((x) => x.textContent);
  const message = () => root.findAll('ss-srch__message')[0].textContent;
  return { screen, root, views, kv, key, press, type, box, rowLabels, titles, focusedKey, message, fire, timers, pushed, text: () => textOpts };
}

test('live search: the keyboard has the focus; a key shows at once, the search runs after the pause', async () => {
  const e = env();
  assert.equal(e.focusedKey(), 0, 'focus on "a"');
  assert.equal(TYPE_PAUSE_MS, 300);
  e.press('a');
  assert.equal(e.box(), 'a▏', 'typed text shown immediately');
  assert.equal(e.views.movie.calls.length, 0, 'no search before the pause');
  assert.equal(e.timers.filter((x) => !x.done)[0].ms, TYPE_PAUSE_MS);
  e.fire();
  await settle();
  assert.deepEqual(e.views.movie.calls.map((c) => c.q), ['a']);
  assert.deepEqual(e.rowLabels(), ['Channels · 1', 'Movies · 5', 'Series · 1']);
  assert.ok(e.focusedKey() >= 0, 'the focus stays on the keyboard');
  assert.deepEqual(e.kv.get('search.recent', Array.isArray, []), [], 'typing does not fill the recent searches');
});

test('live search: fast typing runs one search per pause; results narrow A → AC → ACTION', async () => {
  const e = env();
  e.type('ac');
  assert.equal(e.box(), 'ac▏');
  assert.equal(e.fire(), 1, 'the first key\'s timer was replaced by the second');
  await settle();
  assert.deepEqual(e.views.movie.calls.map((c) => c.q), ['ac']);
  assert.deepEqual(e.titles(1), ['Action Jackson', 'Accident', 'The Accountant']);
  e.type('tion');
  e.fire();
  await settle();
  assert.deepEqual(e.views.movie.calls.map((c) => c.q), ['ac', 'action']);
  assert.deepEqual(e.rowLabels(), ['Channels · 1', 'Movies · 1']);
  assert.deepEqual(e.titles(1), ['Action Jackson']);
});

test('live search: a new key cancels the running scan; the old results stay until new ones arrive', async () => {
  const e = env();
  e.type('a');
  e.fire();
  await settle();
  assert.deepEqual(e.rowLabels(), ['Channels · 1', 'Movies · 5', 'Series · 1']);
  hold = true;
  try {
    e.type('v');
    e.fire();
    await settle();
    const scan = e.views.movie.calls[1];
    assert.equal(scan.q, 'av');
    assert.deepEqual(e.rowLabels(), ['Channels · 1', 'Movies · 5', 'Series · 1'], 'previous results still on screen while "av" scans');
    e.type('x');
    assert.equal(e.fire(), 1);
    assert.equal(scan.cancelled, true, 'the next search cancels the running scan');
    await settle();
    e.views.movie.calls[2].release();
    e.views.series.calls[2].release();
    await settle();
    assert.equal(e.message(), 'Nothing found for “avx”.');
    assert.deepEqual(e.rowLabels(), []);
  } finally { hold = false; }
});

test('live search: delete, clear and space; an empty box shows the recent searches again', async () => {
  const e = env();
  e.kv.set('search.recent', ['night']);
  e.type('ab');
  e.press(EN('kb.delete'));
  assert.equal(e.box(), 'a▏');
  e.press(EN('kb.space'));
  e.press(EN('kb.space'));
  assert.equal(e.box(), 'a ▏', 'no double spaces');
  e.fire();
  await settle();
  assert.deepEqual(e.views.movie.calls.map((c) => c.q), ['a'], 'trailing space not searched');
  e.press(EN('kb.clear'));
  assert.equal(e.box(), 'Search channels, movies and series');
  assert.deepEqual(e.rowLabels(), [], 'results cleared at once');
  assert.equal(e.fire(), 0, 'no search for an empty box');
});

test('live search: remote digits type; ▶ at the keyboard edge enters the results; opening one remembers the query', async () => {
  const e = env();
  e.type('acc');
  e.fire();
  await settle();
  for (let i = 0; i < 4; i++) e.key('right'); // c → d, e, f, then the edge
  assert.equal(e.focusedKey(), -1, 'focus left the keyboard');
  assert.equal(e.root.findAll('ss-srch__card')[0].className.includes('is-focused'), true);
  e.key('down');
  e.key('ok');
  assert.equal(e.pushed[0][0], 'vod-details');
  assert.deepEqual(e.kv.get('search.recent', Array.isArray, []), ['acc']);
  assert.equal(e.screen.onBack(), true, 'Back from the results returns to the keyboard');
  assert.ok(e.focusedKey() >= 0);
  e.screen.onKey({ key: 'digit', digit: 7, repeat: false, heldMs: 0, code: 0 });
  assert.equal(e.box(), 'acc7▏');
});

test('live search: the TV keyboard key still uses the system keyboard; ◀ at the left edge opens the rail', async () => {
  const e = env();
  e.press(EN('search.kb.tv'));
  assert.ok(e.text(), 'TV keyboard opened');
  e.text().onDone('  bad ');
  await settle();
  assert.deepEqual(e.views.movie.calls.map((c) => c.q), ['bad']);
  assert.deepEqual(e.rowLabels(), ['Movies · 1']);
  assert.deepEqual(e.kv.get('search.recent', Array.isArray, []), ['bad'], 'a Done search is remembered as before');
  assert.equal(e.root.findAll('ss-srch__card')[0].className.includes('is-focused'), true, 'Done moves the focus to the results');
  e.screen.onBack();
  for (let i = 0; i < 6; i++) e.key('left');
  assert.equal(e.root.findAll('ss-rail')[0].className.includes('is-open'), true);
});

// ---------------------------------------------------------------- phone search (multi-device Android, D10)
test('phone search: a real text field, live results as channel rows and poster strips, Enter, recent chips, Show more', async () => {
  const doc = createFakeDocument();
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  // 45 matching channels: the first CHANNEL_STEP rows, then "Show more".
  const channels = Array.from({ length: 45 }, (_, i) => ({ id: 'c' + i, num: i + 1, name: 'Action ' + (i + 1), categoryId: 'k', adult: false, streamRef: { kind: 'url', url: 'http://x/' + i } }));
  const playlists = {
    activeId: () => 'p1', get: () => ({ id: 'p1', name: 'Provider', kind: 'xtream' }), list: () => [{ id: 'p1', name: 'Provider', kind: 'xtream' }],
    loadLive: () => Promise.resolve({ status: 'ok', catalogue: { categories: [], channels }, meta: {}, ms: 1 })
  };
  const views = { movie: view('movie', ['Action Jackson', 'Avatar', 'The Accountant']), series: view('series', ['Acapulco']) };
  const vod = { supported: () => true, state: () => ({ at: 1 }), load: (_p, sec) => Promise.resolve({ status: 'ok', view: views[sec], ms: 1 }) };
  const timers = [];
  const setTimer = (fn, ms) => { const hd = { fn, ms, done: false }; timers.push(hd); return hd; };
  const clearTimer = (hd) => { if (hd) hd.done = true; };
  const fire = () => { const due = timers.filter((x) => !x.done && x.ms === TYPE_PAUSE_MS); due.forEach((x) => { x.done = true; x.fn(); }); return due.length; };
  const pushed = [];
  const nav = { isRegistered: () => true, push: (n, p) => { pushed.push([n, p]); return true; }, pop: () => { pushed.push(['pop']); return true; }, resetTo: () => true, stack: () => ['search'] };
  const t = deviceTranslator(() => 'en', EN);
  const screen = createPhoneSearchScreen({ doc, t, playlists, vod, kv, setTimer, clearTimer }, nav);
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  const input = root.findAll('ss-psrch__input')[0];
  assert.ok(input, 'a text field for the Android keyboard');
  assert.equal(input.placeholder, 'Search channels, movies and series');
  assert.equal(screen.onKey({ key: 'ok', repeat: false, heldMs: 0, code: 0 }), false, 'no remote focus handling');
  const labels = () => root.findAll('ss-psrch__label').map((x) => x.textContent);

  // Typing: the search runs after the pause, results as rows (channels) and strips (movies, series).
  input.value = 'act';
  input.dispatch('input', {});
  assert.equal(views.movie.calls.length, 0, 'no search before the pause');
  assert.equal(fire(), 1);
  await settle();
  assert.deepEqual(labels(), ['Channels · 45', 'Movies · 1'], 'channels and movies (no series match)');
  assert.equal(root.findAll('ss-psrch-ch').length, CHANNEL_STEP, 'only the first step of channel rows');
  const more = root.findAll('ss-pbtn')[0];
  assert.equal(more.textContent, 'Show 25 more');
  more.dispatch('click', {});
  assert.equal(root.findAll('ss-psrch-ch').length, CHANNEL_STEP * 2);
  assert.deepEqual(root.findAll('ss-psrch__strip')[0].findAll('ss-psrch__title').map((x) => x.textContent), ['Action Jackson']);
  assert.deepEqual(kv.get('search.recent', Array.isArray, []), [], 'typing does not fill the recent searches');

  // A tap on a movie opens Details and remembers the query.
  root.findAll('ss-psrch__card')[0].dispatch('click', {});
  assert.equal(pushed[0][0], 'vod-details');
  assert.equal(pushed[0][1].item.name, 'Action Jackson');
  assert.deepEqual(kv.get('search.recent', Array.isArray, []), ['act']);

  // A tap on a channel row plays it, with the found channels to zap through.
  root.findAll('ss-psrch-ch')[2].dispatch('click', {});
  assert.equal(pushed[1][0], 'player');
  assert.equal(pushed[1][1].pos, 2);
  assert.equal(pushed[1][1].list.length, 45);

  // Clearing the field shows the recent searches; a chip searches at once.
  input.value = '';
  input.dispatch('input', {});
  await settle();
  const chip = root.findAll('ss-plive__chip')[0];
  assert.ok(chip, 'recent search chip');
  assert.equal(labels()[0], 'Recent searches');
  chip.dispatch('click', {});
  await settle();
  assert.equal(input.value, 'act', 'the chip fills the field');
  assert.equal(labels()[0], 'Channels · 45');

  // The keyboard's search key (Enter): at once, no pause.
  input.value = 'avatar';
  input.dispatch('keydown', { keyCode: 13, key: 'Enter', preventDefault() {} });
  await settle();
  assert.deepEqual(root.findAll('ss-psrch__title').map((x) => x.textContent), ['Avatar']);
  // ← leaves.
  root.findAll('ss-pbar__back')[0].dispatch('click', {});
  assert.deepEqual(pushed[pushed.length - 1], ['pop']);
  screen.destroy();
});

test('phone search: without an account the field is off and says so', () => {
  const doc = createFakeDocument();
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const playlists = { activeId: () => null, get: () => null, list: () => [] };
  const nav = { isRegistered: () => true, push: () => true, pop: () => true, resetTo: () => true, stack: () => ['search'] };
  const screen = createPhoneSearchScreen({ doc, t: EN, playlists, vod: null, kv }, nav);
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  assert.equal(root.findAll('ss-psrch__input')[0].disabled, true);
  assert.match(root.findAll('ss-psrch__message')[0].textContent, /Add an account first/);
  screen.destroy();
});
