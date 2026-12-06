// Theme system: visual themes (src/styles/themes.ts, build-time CSS + run-time class), the
// Theme & appearance settings, persistence and fallback, and the EliteStream Home M3U layout
// (src/screens/home-m3u-screen.ts) with fake services: real data paths only, remote navigation,
// opening films, series, live channels and Continue watching, My List, cleanup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  THEME_IDS, DEFAULT_THEME, isThemeId, normalizeTheme, themeClass, parseColor, contrast, mapValue,
  setActiveTheme, themeColor, applyThemeClass, scopeSelector, themeCss
} from '../../src/styles/themes.ts';
import { tokens } from '../../src/styles/tokens.ts';
import { applyTokens, checkCss } from '../../scripts/lib/css-check.mjs';
import { createHomeM3uScreen, qualityOf, safeUrl, visibleCards, ACTIVE_DETAILS_MS } from '../../src/screens/home-m3u-screen.ts';
import { themeSwatch } from '../../src/screens/settings-screen.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createAppContext, startApp } from '../../src/app/bootstrap.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { KV_PREFIX } from '../../src/storage/kv-store.ts';
import { createFakePlatform } from '../fakes/fake-platform.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CSS_ORDER = ['fonts.css', 'base.css', 'shell.css', 'playlists.css', 'live.css', 'vod.css', 'home-m3u.css'];
const baseCss = () => CSS_ORDER.map((f) => applyTokens(readFileSync(join(root, 'src', 'styles', f), 'utf8'), tokens)).join('\n');
const BUILD = { mode: 'test', version: '0.0.0-test', devSinkUrl: '' };
const key = (k) => ({ key: k, repeat: false, heldMs: 0, code: 0 });
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

// ---------------------------------------------------------------- themes module

test('themes: ids, default and fallback (invalid or missing values give the original look)', () => {
  assert.deepEqual(THEME_IDS, ['original', 'dark', 'light', 'gold']);
  assert.equal(DEFAULT_THEME, 'original');
  assert.ok(isThemeId('gold') && !isThemeId('neon') && !isThemeId(undefined));
  for (const bad of [undefined, null, '', 'neon', 3, {}, 'Dark']) assert.equal(normalizeTheme(bad), 'original');
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(themeClass('gold'), 'ss-theme-gold');
});

test('themes: original changes nothing; light turns dark grounds light and keeps shadows dark; gold turns blue accents gold', () => {
  for (const v of ['#080C18', '#4FA8FF', 'rgba(0,0,0,0.5)', 'linear-gradient(90deg, #000 0%, #fff 100%)']) assert.equal(mapValue('original', v), v);
  const ground = parseColor(mapValue('light', '#080C18'));
  assert.ok(ground.r > 200 && ground.g > 200 && ground.b > 200, 'light ground');
  const shadow = parseColor(mapValue('light', 'rgba(0,0,0,0.6)', 'shadow'));
  assert.ok(shadow.r < 40 && shadow.a > 0.5, 'shadows stay dark');
  const gold = parseColor(mapValue('gold', '#4FA8FF'));
  assert.ok(gold.r > gold.b + 60, 'blue focus colour becomes gold');
  const dark = parseColor(mapValue('dark', '#121A2E'));
  assert.ok(Math.abs(dark.r - dark.b) < 12, 'dark: neutrals lose their blue tint');
  assert.equal(mapValue('light', 'none'), 'none');
  assert.equal(mapValue('light', 'url("x.png") center'), 'url("x.png") center');
});

test('themes: the run-time class replaces only ss-theme-*; themeColor follows the active theme', () => {
  const el = { className: 'ss-playing ss-theme-dark foo' };
  applyThemeClass(el, 'gold');
  assert.equal(el.className, 'ss-playing foo ss-theme-gold');
  applyThemeClass(el, 'original');
  assert.equal(el.className, 'ss-playing foo ss-theme-original');
  applyThemeClass(null, 'light');
  setActiveTheme('original');
  assert.equal(themeColor('#121A2E'), '#121A2E');
  setActiveTheme('light');
  assert.notEqual(themeColor('#121A2E'), '#121A2E');
  setActiveTheme('original');
});

test('themes: selectors are scoped by one class (html selectors keep html first)', () => {
  assert.equal(scopeSelector('.a .b', 'ss-theme-x'), '.ss-theme-x .a .b');
  assert.equal(scopeSelector('.a, .b:focus', 'ss-theme-x'), '.ss-theme-x .a,.ss-theme-x .b:focus');
  assert.match(scopeSelector('html.ss-playing body', 'ss-theme-x'), /^html(\.ss-theme-x\.ss-playing|\.ss-playing\.ss-theme-x) body$/);
});

test('themes: generated CSS copies only colour declarations, keeps cascade order, skips keyframes, passes the Tizen CSS gate', () => {
  const css = '.a{color:#fff;width:10px}.b{background:#080C18;color:#0A0F1C}@keyframes k{0%,100%{opacity:.4}50%{color:#fff}}.c{left:0}';
  const out = themeCss(css, 'light');
  const rules = out.replace(/\/\*[^*]*\*\//g, '').match(/[^{}]+\{[^{}]*\}/g) || [];
  assert.ok(rules.every((r) => /^\.ss-theme-light /.test(r.trim())), out);
  assert.ok(!/width|opacity|left/.test(out), 'only colour properties');
  assert.ok(!/ 50%/.test(out), 'no keyframe steps');
  assert.ok(out.indexOf('.ss-theme-light .a{') < out.indexOf('.ss-theme-light .b{'), 'order kept');
  const b = /\.ss-theme-light \.b\{background:([^;]+);color:([^}]+)\}/.exec(out);
  assert.ok(b && contrast(parseColor(b[2]), parseColor(b[1])) >= 3, 'readable text on a solid ground: ' + out);
  const full = baseCss();
  assert.ok(!/@media|@supports/.test(full), 'no conditional blocks (theme copies would lose the condition)');
  for (const id of THEME_IDS.filter((x) => x !== 'original')) {
    const t = themeCss(full, id);
    assert.ok(checkCss(t).ok, id + ': ' + JSON.stringify(checkCss(t).errors));
  }
});

test('themes: light keeps the video banner in its original colours; all four themes stay within the size budget', () => {
  const full = baseCss();
  const light = themeCss(full, 'light');
  const kept = light.match(/\.ss-theme-light \.ss-banner\{[^}]*\}/);
  const orig = full.replace(/\/\*[\s\S]*?\*\//g, '').match(/(?:^|\})\s*\.ss-banner\s*\{([^}]*)\}/);
  assert.ok(kept && orig, 'banner rule present');
  const bg = /background(?:-color)?:\s*([^;]+)/.exec(orig[1]);
  if (bg) assert.ok(kept[0].indexOf(bg[1].trim()) >= 0, 'banner colour kept: ' + kept[0]);
  const all = [full].concat(THEME_IDS.filter((x) => x !== 'original').map((id) => themeCss(full, id))).join('\n');
  assert.ok(all.length < 260 * 1024, 'app.css ' + all.length + ' B');
});

test('settings swatch: a fixed preview of each theme (no screen, no catalogue needed)', () => {
  const sw = THEME_IDS.map(themeSwatch);
  assert.equal(new Set(sw).size, 4);
  assert.match(sw[0], /^linear-gradient\(90deg, #080C18 0%/i);
});

// ---------------------------------------------------------------- Settings, persistence (real start-up)

function boot(fp) {
  const clock = createFakeClock();
  const ctx = createAppContext({ platform: fp.platform, build: BUILD, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { ctx, clock };
}
function start(fp) {
  const { ctx, clock } = boot(fp);
  const doc = createFakeDocument();
  const app = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { ctx, clock, doc, app };
}
function focusRow(env, id) {
  for (let i = 0; i < 60; i++) {
    const f = env.doc.body.findAll('ss-set__row').filter((r) => /is-focused/.test(r.className))[0];
    if (f && f.attributes['data-row'] === id) return;
    env.app.router.handleKey(key('down'));
  }
  throw new Error('row ' + id);
}
const focused = (env) => (env.doc.body.findAll('ss-set__row').filter((r) => /is-focused/.test(r.className))[0] || { attributes: {} }).attributes['data-row'];
const value = (env, id) => env.doc.body.findAll('ss-set__row').find((r) => r.attributes['data-row'] === id).findAll('ss-set__value')[0].textContent;

test('appearance: existing installs start in the original theme and layout; Settings lists 4 themes and 2 layouts with an explanation', () => {
  setActiveTheme('original');
  const env = start(createFakePlatform());
  assert.match(env.doc.documentElement.className, /\bss-theme-original\b/);
  assert.equal(env.doc.body.findAll('ss-m3u').length, 0, 'original Home');
  env.app.router.push('settings');
  // The list scrolls: walk it with ▼ and collect every row that gets the focus (info rows are skipped).
  const ids = env.doc.body.findAll('ss-set__row').map((r) => r.attributes['data-row']);
  for (let i = 0; i < 60; i++) { env.app.router.handleKey(key('down')); ids.push(focused(env)); }
  for (const id of ['appearance-note', 'theme-original', 'theme-dark', 'theme-light', 'theme-gold', 'layout-original', 'layout-m3u']) assert.ok(ids.includes(id), id);
  env.app.router.handleKey(key('back'));
  env.app.router.push('settings');
  focusRow(env, 'theme-original');
  assert.equal(value(env, 'theme-original'), '✓');
  assert.equal(value(env, 'theme-dark'), '');
  assert.match(env.doc.body.textContent, /colours/i);
  focusRow(env, 'layout-original');
  assert.equal(value(env, 'layout-original'), '✓');
  assert.equal(env.doc.body.findAll('ss-set__swatch').length, 4);
});

test('appearance: a theme applies at once (no restart), keeps focus on its row and is kept for the next start', () => {
  const fp = createFakePlatform();
  const env = start(fp);
  env.app.router.push('settings');
  focusRow(env, 'theme-light');
  env.app.router.handleKey(key('ok'));
  assert.match(env.doc.documentElement.className, /\bss-theme-light\b/);
  assert.ok(!/ss-theme-original/.test(env.doc.documentElement.className));
  assert.deepEqual(env.app.router.stack(), ['home', 'settings']);
  assert.equal(focused(env), 'theme-light');
  assert.equal(value(env, 'theme-light'), '✓');
  assert.equal(env.ctx.kv.get('config', (x) => typeof x === 'object', null).ui.theme, 'light');
  env.app.router.handleKey(key('ok')); // the active theme again: nothing changes
  assert.deepEqual(env.app.router.stack(), ['home', 'settings']);
  const again = start(fp);
  assert.match(again.doc.documentElement.className, /\bss-theme-light\b/, 'next start');
  setActiveTheme('original');
});

test('appearance: an invalid stored theme or layout falls back to original', () => {
  const fp = createFakePlatform();
  fp.platform.localStore.setItem(KV_PREFIX + 'config', JSON.stringify({ v: 1, d: { ui: { theme: 'neon', homeLayout: 'grid' } } }));
  const env = start(fp);
  assert.match(env.doc.documentElement.className, /\bss-theme-original\b/);
  assert.equal(env.doc.body.findAll('ss-m3u').length, 0);
  assert.ok(env.ctx.warnings.some((w) => /theme/.test(w)));
});

test('appearance: a storage failure never stops the change and never crashes', () => {
  const fp = createFakePlatform();
  const env = start(fp);
  fp.platform.localStore.setItem = () => { throw new Error('quota'); };
  env.app.router.push('settings');
  focusRow(env, 'theme-gold');
  assert.doesNotThrow(() => env.app.router.handleKey(key('ok')));
  assert.match(env.doc.documentElement.className, /\bss-theme-gold\b/, 'applied for this session');
  setActiveTheme('original');
});

test('appearance: the Home layout switches both ways without a restart; the visual theme is untouched', () => {
  const fp = createFakePlatform();
  const env = start(fp);
  env.app.router.push('settings');
  focusRow(env, 'theme-dark');
  env.app.router.handleKey(key('ok'));
  focusRow(env, 'layout-m3u');
  env.app.router.handleKey(key('ok'));
  assert.deepEqual(env.app.router.stack(), ['home', 'settings']);
  assert.equal(focused(env), 'layout-m3u');
  env.app.router.handleKey(key('back'));
  assert.equal(env.doc.body.findAll('ss-m3u').length, 1, 'EliteStream Home M3U');
  assert.match(env.doc.documentElement.className, /\bss-theme-dark\b/, 'theme kept');
  assert.equal(start(fp).doc.body.findAll('ss-m3u').length, 1, 'layout kept for the next start');
  env.app.router.push('settings');
  focusRow(env, 'layout-original');
  env.app.router.handleKey(key('ok'));
  env.app.router.handleKey(key('back'));
  assert.equal(env.doc.body.findAll('ss-m3u').length, 0, 'original Home again; the M3U Home is removed');
  setActiveTheme('original');
});

// ---------------------------------------------------------------- EliteStream Home M3U (fake services)

const NOW_MS = Date.UTC(2026, 11, 6, 20, 0, 0);
const nowS = Math.floor(NOW_MS / 1000);

function item(i, extra = {}) {
  return { id: 'm' + i, name: 'Film ' + i + (i === 1 ? ' 4K' : ''), poster: 'http://img.example/p' + i + '.jpg', categoryId: i < 10 ? 'new' : 'c' + (i % 3), year: 2020 + (i % 6), rating: 7.1, added: nowS - i * 86400, adult: false, ...extra };
}

function vodView(items, categories) {
  const ref = (arr) => ({ length: arr.length, at: (i) => arr[i] });
  const pos = items.map((_, i) => i);
  const ensured = [];
  return {
    ensured,
    total: items.length,
    categories,
    all: () => ref(pos),
    byCategory: (id) => ref(pos.filter((p) => items[p].categoryId === id)),
    item: (p) => (ensured.some((e) => e.includes(p)) ? items[p] : null),
    ensure: (ps) => { ensured.push(ps.slice()); return Promise.resolve(); }
  };
}

function makeEnv(opts = {}) {
  const clock = createFakeClock(NOW_MS);
  const doc = createFakeDocument();
  const t = createTranslator('en');
  const pushes = [];
  const overlays = [];
  const nav = {
    isRegistered: () => true,
    push: (id, p) => { pushes.push({ id, p }); return true; },
    resetTo: (id) => { pushes.push({ id, reset: true }); return true; },
    openOverlay: (id, p) => { overlays.push({ id, p }); return true; },
    replace: () => true, pop: () => true, closeOverlay: () => true, handleKey: () => false,
    stack: () => ['home'], overlay: () => null, register() {}, setRootBackHandler() {}, setPushGuard() {}
  };
  const movies = Array.from({ length: 30 }, (_, i) => item(i + 1));
  if (opts.adult) movies[0].adult = true;
  const series = Array.from({ length: 5 }, (_, i) => ({ ...item(100 + i), id: 's' + i, name: 'Series ' + i, genre: 'Drama, Crime' }));
  const cats = [{ id: 'new', name: 'New releases', section: 'movie', count: 9, adult: false }, { id: 'c0', name: 'Action', section: 'movie', count: 7, adult: false }];
  const views = { movie: vodView(movies, cats), series: vodView(series, []) };
  const calls = { details: 0, live: 0 };
  const vod = {
    supported: () => true,
    load: (_pid, s) => Promise.resolve({ status: 'ok', view: views[s] }),
    movieDetails: () => { calls.details++; return Promise.resolve({ name: 'Film', plot: 'A plot.', genre: 'Action', director: 'A. Director', cast: 'A, B', year: 2024, rating: 7.5, durationSec: 6000, poster: '', backdrop: '' }); },
    seriesDetails: () => { calls.details++; return Promise.resolve({ details: { name: 'S', plot: 'Series plot.', genre: 'Drama', director: '', cast: 'C', year: 2023, rating: null, durationSec: null, poster: '', backdrop: '' }, seasons: [], invalid: 0 }); },
    movieRef: (_pid, it) => ({ kind: 'xtream', type: 'movie', id: it.id, ext: 'mp4' })
  };
  const channels = Array.from({ length: 6 }, (_, i) => ({ id: 'c' + i, num: i + 1, name: 'Channel ' + i, logo: 'http://img.example/l' + i + '.png', categoryId: 'g1', adult: false, streamRef: { kind: 'xtream', type: 'live', id: String(i) } }));
  const pid = opts.noPlaylist ? null : 'p1';
  if (!opts.checked) { opts.checked = { done: true, promise: Promise.resolve({ status: 'ok' }) }; }
  const playlists = {
    activeId: () => pid,
    get: (id) => (id === 'p1' ? { id: 'p1', kind: 'xtream', name: 'Provider' } : null),
    storageState: () => ({ status: opts.checking && !opts.checked.done ? 'checking' : 'ok' }),
    whenChecked: () => opts.checked.promise,
    loadLive: () => { calls.live++; return Promise.resolve({ status: 'ok', catalogue: { categories: [{ id: 'g1', name: 'News', section: 'live', count: 6, adult: false }], channels } }); }
  };
  const progressEntries = opts.noProgress ? [] : [{ key: 'm:m5', section: 'movie', title: 'Film 5', sub: '', poster: '', ref: { kind: 'xtream', type: 'movie', id: 'm5' }, item: movies[4], pos: 30 * 60000, dur: 100 * 60000, at: NOW_MS - 1000 }];
  const progress = { list: () => progressEntries, get: (_p, k) => progressEntries.find((e) => e.key === k) || null };
  const ml = [];
  const myList = {
    list: (_p, s) => ml.filter((e) => e.s === s).map((e) => ({ item: e.item, at: e.at })),
    has: (_p, s, id) => ml.some((e) => e.s === s && e.item.id === id),
    toggle: (_p, s, it) => { const i = ml.findIndex((e) => e.s === s && e.item.id === it.id); if (i >= 0) { ml.splice(i, 1); return 'removed'; } ml.push({ s, item: it, at: NOW_MS }); return 'added'; }
  };
  const favs = [];
  const lists = {
    favourites: () => favs.slice(), recent: () => [],
    isFavourite: (_p, id) => favs.includes(id),
    toggleFavourite: (_p, id) => { const i = favs.indexOf(id); if (i >= 0) { favs.splice(i, 1); return false; } favs.push(id); return true; }
  };
  const parental = opts.adult ? { locked: () => true } : null;
  const screen = createHomeM3uScreen({
    doc, t, playlists, vod, progress, parental, myList, lists,
    nowNext: opts.guide ? (ch) => ({ now: { start: NOW_MS - 600000, end: NOW_MS + 1200000, title: 'News at 8 on ' + ch.name, desc: 'Headlines.' }, next: null }) : () => ({ now: null, next: null }),
    memoryLow: () => !!opts.low,
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer
  }, nav);
  const layer = doc.createElement('div');
  screen.mount({ element: layer, show() {}, hide() {}, remove() {} });
  screen.onShow();
  return { clock, doc, layer, screen, pushes, overlays, calls, views, ml, favs, press: (k) => screen.onKey(key(k)) };
}

const rowKeys = (env) => env.layer.findAll('ss-m3u-row').map((r) => r.attributes['data-row']);
const visible = (el) => !/\bis-hidden\b/.test(el.className);
const railOpen = (env) => /is-open/.test(env.layer.findAll('ss-m3u-rail')[0].className);

test('M3U Home: helpers (quality badge from the title only, safe image URLs, visible window)', () => {
  assert.equal(qualityOf('Dune 4K'), '4K');
  assert.equal(qualityOf('Show UHD'), '4K');
  assert.equal(qualityOf('Film (1080p)'), 'FHD');
  assert.equal(qualityOf('Planet 8K'), '8K');
  assert.equal(qualityOf('Room 404K'), '');
  assert.equal(qualityOf('Plain'), '');
  assert.ok(safeUrl('http://a.b/c.jpg') && safeUrl('https://a.b/c.jpg?x=1'));
  for (const bad of ['', undefined, 'javascript:alert(1)', 'http://a/b") url(x', "http://a/'b", 'data:image/png;base64,AA']) assert.ok(!safeUrl(bad), String(bad));
  assert.equal(visibleCards('poster'), 7);
  assert.equal(visibleCards('compact'), 4);
});

test('M3U Home: no playlist = empty state with Add M3U / Add Xtream (existing form), rail on ◀, Back on the rail = exit', () => {
  const env = makeEnv({ noPlaylist: true });
  assert.ok(visible(env.layer.findAll('ss-m3u__empty')[0]));
  assert.ok(!visible(env.layer.findAll('ss-m3u__hero')[0]));
  env.press('ok');
  assert.deepEqual(env.pushes.pop(), { id: 'playlist-form', p: { mode: 'add-m3u' } });
  env.press('right');
  env.press('ok');
  assert.deepEqual(env.pushes.pop(), { id: 'playlist-form', p: { mode: 'add-xtream' } });
  env.press('left');
  env.press('left');
  assert.ok(railOpen(env));
  assert.equal(env.screen.onBack(), false, 'the app asks whether to leave');
  env.screen.destroy();
});

test('M3U Home: at the first start the Add buttons appear once the stored list has been checked', async () => {
  let release;
  const checked = { done: false, promise: new Promise((r) => { release = r; }) };
  const env = makeEnv({ noPlaylist: true, checking: true, checked });
  const btns = () => env.layer.findAll('ss-m3u__emptybtns')[0].findAll('ss-m3u__btn');
  assert.ok(btns().every((b) => /is-hidden/.test(b.className)), 'no Add while the list is checked');
  env.press('ok');
  assert.equal(env.pushes.length, 0);
  checked.done = true;
  release({ status: 'ok' });
  await flush();
  assert.ok(btns().every((b) => !/is-hidden/.test(b.className)));
  env.press('ok');
  assert.deepEqual(env.pushes.pop(), { id: 'playlist-form', p: { mode: 'add-m3u' } });
  env.screen.destroy();
});

test('M3U Home: real rows only (Continue, Films, Series; live last without a guide), cards from stored data, nothing hardcoded', async () => {
  const env = makeEnv();
  assert.ok(visible(env.layer.findAll('ss-m3u__loading')[0]), 'loading skeleton first');
  await flush();
  assert.deepEqual(rowKeys(env), ['cont', 'movies', 'series', 'live']);
  assert.ok(env.views.movie.ensured.every((p) => p.length <= 40), 'at most 2 × 20 positions read');
  const films = env.layer.findAll('ss-m3u-row')[1];
  assert.equal(films.findAll('ss-m3u-card__title')[0].textContent, 'Film 1 4K', 'newest first');
  assert.ok(films.findAll('ss-m3u-card__new').length > 0, 'NEW badge for titles added this week');
  assert.ok(films.findAll('ss-m3u-card').length <= 8, 'only the visible window is in the DOM');
  assert.equal(films.findAll('ss-m3u-card__q')[0].textContent, '4K');
  assert.equal(env.layer.findAll('ss-m3u__title')[0].textContent, 'Film 5', 'hero = focused Continue item');
  // Memory: only the focused row and its neighbours hold cards (and posters).
  const cardsPerRow = () => env.layer.findAll('ss-m3u-row').map((r) => r.findAll('ss-m3u-card').length + r.findAll('ss-m3u-live').length);
  assert.deepEqual(cardsPerRow().map((n) => n > 0), [true, true, false, false]);
  env.press('down'); env.press('down'); env.press('down'); // rows: Continue → Films → Series
  assert.deepEqual(cardsPerRow().map((n) => n > 0), [false, true, true, true]);
  assert.ok(cardsPerRow().reduce((a, b) => a + b, 0) <= 3 * 8, 'at most three rows of cards in the DOM');
  env.screen.destroy();
});

test('M3U Home: the live row comes first (with LIVE) while the guide has programmes; left out under memory pressure', async () => {
  const env = makeEnv({ guide: true });
  await flush();
  assert.deepEqual(rowKeys(env), ['cont', 'live', 'movies', 'series']);
  assert.equal(env.layer.findAll('ss-m3u-row__badge').length, 1);
  env.screen.destroy();
  const low = makeEnv({ low: true });
  await flush();
  assert.equal(low.calls.live, 0, 'the channel list is not even read');
  assert.ok(!rowKeys(low).includes('live'));
  low.screen.destroy();
});

test('M3U Home: Continue resumes at the saved position; Info opens Details; a film card opens Details', async () => {
  const env = makeEnv();
  await flush();
  env.press('ok'); // hero Play on the Continue item
  let p = env.pushes.pop();
  assert.equal(p.id, 'vod-player');
  assert.equal(p.p.startMs, 30 * 60000);
  env.press('down'); // rows: Continue
  env.press('ok');
  assert.equal(env.pushes.pop().id, 'vod-player');
  env.press('info');
  assert.equal(env.pushes.pop().id, 'vod-details');
  env.press('down'); // Films
  env.press('right');
  assert.equal(env.layer.findAll('ss-m3u__title')[0].textContent, 'Film 2', 'hero follows the focus');
  env.press('ok');
  p = env.pushes.pop();
  assert.equal(p.id, 'vod-details');
  assert.equal(p.p.section, 'movie');
  assert.equal(p.p.item.id, 'm2');
  env.press('up');
  env.press('up');
  assert.match(env.layer.findAll('ss-m3u__btn')[0].className, /is-focused/, '▲ from the first row = hero buttons');
  env.screen.destroy();
});

test('M3U Home: hero Play on a film starts the player; My List toggles with a toast and a row', async () => {
  const env = makeEnv({ noProgress: true });
  await flush();
  assert.equal(rowKeys(env)[0], 'movies');
  env.press('ok');
  const p = env.pushes.pop();
  assert.equal(p.id, 'vod-player');
  assert.equal(p.p.progress.key, 'm:m1');
  assert.equal(p.p.startMs, 0);
  env.press('right');
  env.press('ok');
  assert.equal(env.ml.length, 1);
  assert.ok(visible(env.layer.findAll('ss-m3u__toast')[0]));
  assert.ok(rowKeys(env).includes('mylist'));
  assert.match(env.layer.findAll('ss-m3u__btn')[1].textContent, /My List/i);
  env.clock.advance(3000);
  assert.ok(!visible(env.layer.findAll('ss-m3u__toast')[0]), 'toast hides');
  env.press('ok');
  assert.equal(env.ml.length, 0, 'removed again');
  assert.ok(!rowKeys(env).includes('mylist'));
  env.screen.destroy();
});

test('M3U Home: live cards open the channel, favourite toggles; series open Details (episodes)', async () => {
  const env = makeEnv({ noProgress: true, guide: true });
  await flush();
  assert.deepEqual(rowKeys(env), ['live', 'movies', 'series']);
  assert.match(env.layer.findAll('ss-m3u__title')[0].textContent, /^News at 8 on Channel 0$/);
  env.press('ok');
  assert.deepEqual(env.pushes.pop(), { id: 'live-tv', p: { playlistId: 'p1', resume: { channelId: 'c0' } } });
  env.press('right');
  env.press('ok');
  assert.deepEqual(env.favs, ['c0']);
  env.press('down');
  env.press('right');
  env.press('ok');
  assert.deepEqual(env.pushes.pop(), { id: 'live-tv', p: { playlistId: 'p1', resume: { channelId: 'c1' } } });
  env.press('down');
  env.press('down');
  env.press('ok');
  const p = env.pushes.pop();
  assert.equal(p.id, 'vod-details');
  assert.equal(p.p.section, 'series');
  env.screen.destroy();
});

test('M3U Home: plot, cast and director are asked for only after the focus rests, once per rest', async () => {
  const env = makeEnv({ noProgress: true });
  await flush();
  assert.equal(env.calls.details, 0);
  env.press('down');
  env.press('right'); env.press('right'); env.press('right');
  env.clock.advance(ACTIVE_DETAILS_MS - 100);
  assert.equal(env.calls.details, 0, 'no requests while moving');
  env.clock.advance(200);
  assert.equal(env.calls.details, 1);
  await flush();
  assert.equal(env.layer.findAll('ss-m3u__syn')[0].textContent, 'A plot.');
  assert.match(env.layer.textContent, /A\. Director/);
  env.press('right'); env.press('left');
  env.clock.advance(ACTIVE_DETAILS_MS + 50);
  await flush();
  assert.equal(env.calls.details, 1, 'back on a title already asked for: kept, no new request');
  env.press('right');
  env.clock.advance(ACTIVE_DETAILS_MS + 50);
  await flush();
  assert.equal(env.calls.details, 2, 'one request per new title');
  env.screen.destroy();
});

test('M3U Home: adult titles are left out while the parental lock is on', async () => {
  const env = makeEnv({ adult: true, noProgress: true });
  await flush();
  assert.ok(!/Film 1 4K/.test(env.layer.textContent));
  env.screen.destroy();
});

test('M3U Home: the rail opens existing sections; Back from the content opens the rail', async () => {
  const env = makeEnv({ noProgress: true });
  await flush();
  assert.equal(env.screen.onBack(), true);
  assert.ok(railOpen(env));
  env.press('up'); // Home → Search
  env.press('ok');
  assert.deepEqual(env.pushes.pop(), { id: 'search', p: undefined });
  env.press('down'); env.press('down'); // Live TV
  env.press('ok');
  assert.deepEqual(env.pushes.pop(), { id: 'live-tv', p: { playlistId: 'p1' } });
  env.press('right');
  assert.ok(!railOpen(env));
  env.screen.destroy();
});

test('M3U Home: hide and destroy stop every timer (clock, hero, details, toast)', async () => {
  const env = makeEnv({ noProgress: true });
  await flush();
  env.press('right');
  env.press('ok'); // My List: toast timer
  assert.ok(env.clock.pending() > 0);
  env.screen.onHide();
  env.screen.destroy();
  assert.equal(env.clock.pending(), 0);
});
