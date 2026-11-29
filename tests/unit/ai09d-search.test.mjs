// AI-09-D: natural-language search through the AI ('search' task). Only the typed request and the UI
// language are sent; the JSON answer is checked (validateIntent) and run locally (planner, stored
// lists); AI-suggested titles appear only when they exist in the catalogue; every failure keeps the
// ordinary search. No real AI service is called (fake Gemini / fake manager).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aiSearchRequest, aiSearchSystem, parseAiSearchAnswer, askAiSearch, AI_SEARCH_CACHE, AI_SEARCH_TTL_MS, AI_SEARCH_TIMEOUT_MS
} from '../../src/content/ai-search.ts';
import { privacyViolation } from '../../src/ai/ai-manager.ts';
import { createAiEngine } from '../../src/ai/ai-engine.ts';
import { createVodPageWriter, createVodView } from '../../src/content/vod-pages.ts';
import { createCatalogueStore } from '../../src/storage/catalogue-store.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryFileStore, createMemoryKeyStore, createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createSearchScreen } from '../../src/screens/search-screen.ts';
import { searchKeyLayout } from '../../src/components/search-keyboard.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeGemini, defaultGemini, FAKE_KEY } from '../fakes/fake-gemini.mjs';

const NOW = new Date(2026, 10, 29, 12, 0, 0).getTime();
const EN = createTranslator('en');
const flush = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 40) { for (let i = 0; i < n; i++) await flush(); }
const realTimers = { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h) };
const ok = (obj, extra = {}) => Promise.resolve({ ok: true, text: typeof obj === 'string' ? obj : JSON.stringify(obj), provider: 'gemini', model: 'm', usage: {}, cached: false, fallback: false, ...extra });

// ---------------------------------------------------------------- request: only the user's text
test('AI request: the typed request and UI language only; fixed instructions pass the privacy guard', () => {
  const r = aiSearchRequest('  French   comedies after 2015 with Omar Sy ', 'fr');
  assert.equal(r.prompt, 'UI language: French\nRequest: French comedies after 2015 with Omar Sy');
  assert.deepEqual([r.json, r.temperature, r.maxOutputTokens], [true, 0, 400]);
  assert.equal(r.system, aiSearchSystem());
  assert.equal(privacyViolation(r.system), false, 'the instructions contain nothing the guard blocks');
  assert.equal(privacyViolation(r.prompt), false);
  assert.match(r.system, /comedy/);
  assert.match(r.system, /"titles"/);
  assert.doesNotMatch(r.system + r.prompt, /http|@|password|playlist id/i, 'no URLs, accounts or catalogue data');
  assert.equal(aiSearchRequest('x', 'xx').prompt.split('\n')[0], 'UI language: English');
});

// ---------------------------------------------------------------- answer: parsed, checked, never trusted
test('AI answer: JSON checked by validateIntent; fences tolerated; unknown fields dropped; the user\'s query kept', () => {
  let r = parseAiSearchAnswer('{"type":"movie","genres":["comedy","nonsense"],"countries":["FR"],"yearFrom":2016,"titles":["Intouchables","http://x.example/evil"],"query":"injected","extra":1}', 'French comedies', NOW);
  assert.equal(r.ok, true);
  assert.deepEqual([r.intent.source, r.intent.type, r.intent.genres, r.intent.countries, r.intent.yearFrom], ['ai', 'movie', ['comedy'], ['FR'], 2016]);
  assert.deepEqual(r.intent.titles, ['Intouchables'], 'URLs are never kept');
  assert.equal(r.intent.query, 'French comedies', 'the query is the user\'s own text');
  assert.ok(r.dropped.includes('extra'));
  r = parseAiSearchAnswer('```json\n{"type":"series"}\n```', 'q', NOW);
  assert.deepEqual([r.ok, r.intent.type], [true, 'series']);
  assert.deepEqual(parseAiSearchAnswer('Sure! Here are some films…', 'q', NOW), { ok: false, code: 'bad-answer' });
  assert.deepEqual(parseAiSearchAnswer('"just a string"', 'q', NOW), { ok: false, code: 'bad-answer' });
  assert.deepEqual(parseAiSearchAnswer('{"type":"podcast"}', 'q', NOW), { ok: false, code: 'bad-answer' });
});

test('askAiSearch: cache namespace and TTL, error codes passed on, timeout, empty request, never rejects', async () => {
  const calls = [];
  const ai = { manager: { runTask: (task, req, opts) => { calls.push({ task, req, opts }); return ok({ type: 'movie', words: ['night'] }); } } };
  let r = await askAiSearch(ai, 'Night films', 'en', NOW, realTimers);
  assert.deepEqual([r.ok, r.intent.words], [true, ['night']]);
  assert.deepEqual([calls[0].task, calls[0].opts], ['search', { cache: AI_SEARCH_CACHE, ttlMs: AI_SEARCH_TTL_MS }]);
  assert.equal(AI_SEARCH_TTL_MS, 30 * 24 * 3600000);
  assert.match(calls[0].req.prompt, /Request: night films$/, 'normalised request (shared cache entry)');
  r = await askAiSearch({ manager: { runTask: () => Promise.resolve({ ok: false, code: 'quota' }) } }, 'x', 'en', NOW, realTimers);
  assert.deepEqual(r, { ok: false, code: 'quota' });
  r = await askAiSearch({ manager: { runTask: () => Promise.reject(new Error('boom')) } }, 'x', 'en', NOW, realTimers);
  assert.deepEqual(r, { ok: false, code: 'unknown' });
  r = await askAiSearch({ manager: { runTask: () => { throw new Error('sync'); } } }, 'x', 'en', NOW, realTimers);
  assert.deepEqual(r, { ok: false, code: 'unknown' });
  r = await askAiSearch(ai, '   ', 'en', NOW, realTimers);
  assert.deepEqual(r, { ok: false, code: 'empty' });
  assert.equal(AI_SEARCH_TIMEOUT_MS, 8000);
  r = await askAiSearch({ manager: { runTask: () => new Promise(() => {}) } }, 'slow', 'en', NOW, realTimers, 20);
  assert.deepEqual(r, { ok: false, code: 'timeout' }, 'a hanging AI call ends as a timeout');
  r = await askAiSearch({ manager: { runTask: () => ok({ type: 'movie' }, { cached: true }) } }, 'x', 'en', NOW, realTimers);
  assert.equal(r.cached, true);
});

test('full AI stack (fake Gemini): the search task runs on the automatic route in JSON mode; only the request is sent', async () => {
  const sent = [];
  const handler = (req, n) => {
    if (req.method === 'POST' && /:generateContent$/.test(req.url)) {
      sent.push(req.body);
      return { status: 200, json: { candidates: [{ content: { role: 'model', parts: [{ text: '{"type":"movie","genres":["comedy"],"countries":["FR"],"yearFrom":2016}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20 } } };
    }
    return defaultGemini(req, n);
  };
  const g = createFakeGemini(handler);
  const e = createAiEngine({
    kv: createKeyValueStore(createMemoryLocalStore(), createLogger(50)), keyStore: createMemoryKeyStore(), files: createMemoryFileStore(),
    xhrFactory: g.factory, log: createLogger(200), now: Date.now, ...realTimers, gatewayUrl: '', random: () => 0,
    limits: { requestsPerMinute: 100, retryBaseMs: 5, retryMaxMs: 50 }
  });
  // AI off by default: the search falls back.
  let r = await askAiSearch(e, 'Franse komedies na 2015', 'nl', NOW, realTimers);
  assert.deepEqual(r, { ok: false, code: 'disabled' });
  e.settings.setEnabled(true);
  e.settings.setConsent('google', true);
  await e.settings.setCredential('gemini', 'api-key', FAKE_KEY, () => true);
  r = await askAiSearch(e, 'Franse komedies na 2015', 'nl', NOW, realTimers);
  assert.equal(r.ok, true);
  assert.deepEqual([r.intent.genres, r.intent.countries, r.intent.yearFrom], [['comedy'], ['FR'], 2016]);
  assert.equal(sent.length, 1);
  const body = JSON.stringify(sent[0]);
  assert.match(body, /Request: franse komedies na 2015/);
  assert.match(body, /application\/json/, 'JSON mode');
  assert.doesNotMatch(body, /AIza|playlist|username|password/i, 'no key or account data in the body');
  r = await askAiSearch(e, 'Franse komedies na 2015', 'nl', NOW, realTimers);
  assert.deepEqual([r.ok, r.cached, sent.length], [true, true, 1], 'the same request is answered from the cache');
});

// ---------------------------------------------------------------- the search screen
async function vodView(section, cats, rows) {
  const store = createCatalogueStore(createMemoryFileStore(), { budgetChars: 50000000, maxChars: 100000000 }, () => 1, createLogger(50));
  const w = createVodPageWriter(store, 'p1', section, 'g1');
  const ids = {};
  for (const [id, name, adult] of cats) ids[id] = w.addCategory(id, name, !!adult);
  rows.forEach((r, i) => w.addItem(ids[r.cat], { id: section + i, name: r.name, image: '', year: r.year || null, rating: r.rating || null, ext: 'mkv', genre: '', adult: false, cast: r.cast }));
  const idx = await w.finish();
  return createVodView(store, 'p1', idx);
}

async function env(ai) {
  const doc = createFakeDocument();
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const channels = [{ id: 'c0', num: 1, name: 'News One', categoryId: 'k', adult: false, streamRef: { kind: 'url', url: 'http://x/0' } }];
  const playlists = {
    activeId: () => 'p1', get: () => ({ id: 'p1', name: 'Provider', kind: 'xtream' }), list: () => [{ id: 'p1', name: 'Provider', kind: 'xtream' }],
    loadLive: () => Promise.resolve({ status: 'ok', catalogue: { categories: [], channels }, meta: {}, ms: 1 })
  };
  const movies = await vodView('movie', [['1', 'VOD - COMEDIE [FR]'], ['2', 'VOD - ACTION [EN]'], ['3', 'VOD - NEW ADDED [EN]'], ['4', 'VOD - RÉCEMMENT AJOUTER [FR]'], ['9', 'XXX', true]], [
    { cat: '1', name: 'Intouchables', year: 2011, rating: 8.5 },
    { cat: '1', name: 'Le Sens de la fête', year: 2017, rating: 7.1 },
    { cat: '1', name: 'Les Tuche 3', year: 2018 },
    { cat: '2', name: 'Lupin III', year: 2019 },
    { cat: '2', name: 'Night Action', year: 2020 },
    { cat: '3', name: 'Brand New Film', year: 2026 },
    { cat: '3', name: 'Older New Film', year: 2024 },
    { cat: '4', name: 'Nouveau Film', year: 2025 }
  ]);
  const series = await vodView('series', [['s', 'SRS - NETFLIX [FR]']], [{ cat: 's', name: 'Lupin', year: 2021, cast: 'Omar Sy, Ludivine Sagnier' }, { cat: 's', name: 'Call My Agent', year: 2015, cast: 'Camille Cottin' }]);
  // Cast as the provider's details would give it (get_vod_info / get_series_info).
  const CAST = { 'Intouchables': 'François Cluzet, Omar Sy', 'Lupin III': 'Kanichi Kurita', 'Lupin': 'Omar Sy, Ludivine Sagnier' };
  const details = (item) => Promise.resolve({ name: item.name, plot: '', genre: '', director: '', cast: CAST[item.name] || '', year: item.year || null, rating: null, durationSec: null, poster: '', backdrop: '' });
  const vod = {
    supported: () => true, state: () => ({ at: 1 }), load: (_p, sec) => Promise.resolve({ status: 'ok', view: sec === 'movie' ? movies : series, ms: 1 }),
    movieDetails: (_p, item) => details(item), seriesDetails: (_p, item) => details(item).then((x) => ({ details: x, seasons: [], invalid: 0 }))
  };
  const timers = [];
  const setTimer = (fn, ms) => { const hd = { fn, ms, done: false }; timers.push(hd); if (ms >= 1000) setTimeout(() => { if (!hd.done) { hd.done = true; fn(); } }, 5); return hd; };
  const clearTimer = (hd) => { if (hd) hd.done = true; };
  const fire = () => timers.filter((x) => !x.done && x.ms < 1000).forEach((x) => { x.done = true; x.fn(); });
  const pushed = [];
  const textOpts = [];
  const nav = { isRegistered: () => true, push: (n, p) => { pushed.push([n, p]); return true; }, resetTo: () => true, stack: () => ['search'] };
  const screen = createSearchScreen({ doc, t: EN, playlists, vod, kv, openText: (_n, o) => { textOpts.push(o); }, setTimer, clearTimer, ai, lang: 'en', now: () => NOW }, nav);
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  const keys = searchKeyLayout(EN, { ai: !!ai });
  const key = (k) => screen.onKey({ key: k, repeat: false, heldMs: 0, code: 0 });
  const focusedKey = () => root.findAll('ss-skb__key').findIndex((k) => k.className.includes('is-focused'));
  function press(target) {
    let at = focusedKey();
    const cols = 6;
    while (Math.floor(at / cols) < Math.floor(target / cols)) { key('down'); at = focusedKey(); }
    while (Math.floor(at / cols) > Math.floor(target / cols)) { key('up'); at = focusedKey(); }
    while (at % cols < target % cols) { key('right'); at = focusedKey(); }
    while (at % cols > target % cols) { key('left'); at = focusedKey(); }
    assert.equal(focusedKey(), target);
    key('ok');
  }
  const type = (s) => { for (const ch of s) press(ch === ' ' ? keys.findIndex((k) => k.action === 'space') : keys.findIndex((k) => k.text === ch)); };
  const askAi = () => press(keys.findIndex((k) => k.action === 'ai'));
  const labels = () => root.findAll('ss-srch__row').map((r) => r.findAll('ss-srch__label')[0].textContent);
  const titles = (i) => root.findAll('ss-srch__row')[i].findAll('ss-srch__title').map((x) => x.textContent);
  const aiNote = () => root.findAll('ss-srch__ai')[0].textContent;
  return { screen, root, keys, key, type, askAi, labels, titles, aiNote, fire, pushed, kv, textOpts };
}

test('screen: the "Ask AI" key exists only with an AI engine; without one Search is unchanged', async () => {
  const off = await env(null);
  assert.equal(off.keys.some((k) => k.action === 'ai'), false);
  assert.equal(off.root.findAll('ss-skb__key').length, 42);
  const on = await env({ manager: { runTask: () => ok({}) } });
  assert.equal(on.root.findAll('ss-skb__key').length, 43);
  assert.equal(on.root.findAll('ss-skb__key')[42].textContent, 'Ask AI');
});

test('screen: Ask AI sends the typed request once; AI titles shown only when in the catalogue; filters run locally; AI row first', async () => {
  const calls = [];
  const e = await env({ manager: { runTask: (task, req) => { calls.push(req); return ok({ type: 'any', people: ['Omar Sy'], titles: ['Intouchables', 'Lupin', 'A Film That Is Not There'] }); } } });
  e.type('omar sy');
  assert.equal(calls.length, 0, 'typing never calls the AI');
  e.askAi();
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Request: omar sy$/);
  assert.match(e.aiNote(), /Asking the AI/);
  await settle();
  e.fire();
  await settle();
  // Catalogue matches only (never the invented title); the cast check then drops "Lupin III"
  // (Omar Sy is not in its cast) and marks the others.
  assert.equal(e.labels()[0], 'Results from AI · 2');
  assert.deepEqual(e.titles(0), ['Intouchables', 'Lupin']);
  const subs = e.root.findAll('ss-srch__row')[0].findAll('ss-srch__sub').map((x) => x.textContent);
  assert.deepEqual(subs, ['2011 · ✓ Omar Sy', '2021 · ✓ Omar Sy']);
  assert.equal(e.aiNote(), 'AI understood: Omar Sy · Intouchables, Lupin, A Film That Is Not There. Cast checked for 3 titles.', 'what the AI made of the request');
  // Opening an AI result remembers the request.
  for (let i = 0; i < 6; i++) e.key('right'); // to the results
  e.key('ok');
  assert.equal(e.pushed[0][0], 'vod-details');
  assert.deepEqual(e.kv.get('search.recent', Array.isArray, []), ['omar sy']);
});

test('screen: a filter answer (genre + country + year) is run by the planner on the stored lists', async () => {
  const e = await env({ manager: { runTask: () => ok({ type: 'movie', genres: ['comedy'], countries: ['FR'], yearFrom: 2016, sort: 'newest' }) } });
  e.type('comedies');
  e.askAi();
  await settle();
  assert.equal(e.labels()[0], 'Results from AI · 2');
  assert.deepEqual(e.titles(0), ['Les Tuche 3', 'Le Sens de la fête'], 'FR comedies from 2016 on, newest first');
});

test('screen: AI off, failures and empty answers keep the ordinary search with a short note', async () => {
  let e = await env({ manager: { runTask: () => Promise.resolve({ ok: false, code: 'disabled' }) } });
  e.type('lupin');
  e.fire();
  await settle();
  e.askAi();
  await settle();
  assert.match(e.aiNote(), /AI search is not set up/);
  assert.deepEqual(e.labels(), ['Movies · 1', 'Series · 1'], 'ordinary results stay');
  e = await env({ manager: { runTask: () => Promise.resolve({ ok: false, code: 'quota' }) } });
  e.type('lupin'); e.askAi(); await settle();
  assert.match(e.aiNote(), /AI search did not work \(.+\)\. Showing the normal results\./);
  e = await env({ manager: { runTask: () => ok('not json at all') } });
  e.type('lupin'); e.askAi(); await settle();
  assert.match(e.aiNote(), /The answer could not be read/);
  e = await env({ manager: { runTask: () => ok({ type: 'movie', people: ['Nobody Known'] }) } });
  e.type('films with nobody'); e.askAi(); await settle();
  assert.match(e.aiNote(), /no titles with this person/);
  e = await env({ manager: { runTask: () => ok({ type: 'guide', timeframe: 'tonight' }) } });
  e.type('tonight'); e.askAi(); await settle();
  assert.match(e.aiNote(), /use the TV guide/);
  e = await env({ manager: { runTask: () => ok({}) } });
  e.askAi();
  assert.equal(e.textOpts.length, 1, 'empty box: the TV keyboard opens (its microphone for voice)');
  e.textOpts[0].onDone('  ');
  assert.match(e.aiNote(), /Type a request first/);
});

test('screen: a new query drops the AI row; a late AI answer for an old request is ignored', async () => {
  let release;
  const e = await env({ manager: { runTask: () => new Promise((r) => { release = () => r({ ok: true, text: '{"titles":["Intouchables"]}', provider: 'gemini', model: 'm', usage: {}, cached: false, fallback: false }); }) } });
  e.type('omar');
  e.askAi();
  e.type('x'); // the request changes before the answer arrives
  e.fire();
  await settle();
  release();
  await settle();
  assert.equal(e.labels().some((l) => /Results from AI/.test(l)), false, 'the late answer is not shown for "omarx"');
});

// ---------------------------------------------------------------- TV follow-up (2026-11-29)
test('title queries are lenient: articles, punctuation, subtitles and accents do not have to match', async () => {
  const { titleQueries } = await import('../../src/content/ai-search.ts');
  assert.deepEqual(titleQueries(['The Intouchables', 'Lupin: Dans l\'ombre d\'Arsène', 'Le Sens de la fête', 'Harry Potter and the Philosopher\'s Stone', 'It']),
    ['intouchables', 'lupin dans ombre arsene', 'lupin', 'sens fete', 'harry potter philosopher stone', 'it']);
});

test('screen: English / long AI titles still find the catalogue titles ("The Intouchables" → "Intouchables")', async () => {
  const e = await env({ manager: { runTask: () => ok({ type: 'movie', people: ['Omar Sy'], titles: ['The Intouchables', 'Lupin: Dans l\'ombre d\'Arsène'] }) } });
  e.type('omar sy');
  e.askAi();
  await settle();
  // "Lupin III" matches the title words but not the cast (Omar Sy) and is dropped.
  assert.equal(e.labels()[0], 'Results from AI · 1');
  assert.deepEqual(e.titles(0), ['Intouchables']);
});

test('series cast search: a named person finds series by their stored cast, without any AI title', async () => {
  const e = await env({ manager: { runTask: () => ok({ type: 'series', people: ['Camille Cottin'] }) } });
  e.type('series with camille cottin');
  e.askAi();
  await settle();
  assert.equal(e.labels()[0], 'Results from AI · 1');
  assert.deepEqual(e.titles(0), ['Call My Agent']);
  assert.deepEqual(e.root.findAll('ss-srch__row')[0].findAll('ss-srch__sub').map((x) => x.textContent), ['2015 · ✓ Camille Cottin']);
});

test('stored lists: series get cast pages (cp); movies do not; old indexes without cp have no cast search', async () => {
  const series = await vodView('series', [['s', 'Drama']], [{ cat: 's', name: 'A', cast: 'Omar Sy' }, { cat: 's', name: 'B' }]);
  assert.equal(series.hasCast(), true);
  assert.deepEqual(await series.searchCast('OMAR sy', 10).result, [0]);
  assert.deepEqual(await series.searchCast('nobody', 10).result, []);
  const movies = await vodView('movie', [['m', 'Drama']], [{ cat: 'm', name: 'A', cast: 'Omar Sy' }]);
  assert.equal(movies.hasCast(), false);
  assert.deepEqual(await movies.searchCast('omar sy', 10).result, []);
});

test('screen: title words that match nothing are dropped once when category filters exist', async () => {
  const e = await env({ manager: { runTask: () => ok({ type: 'movie', genres: ['comedy'], countries: ['FR'], words: ['comedies'] }) } });
  e.type('comedies');
  e.askAi();
  await settle();
  assert.equal(e.labels()[0], 'Results from AI · 3', 'the FR comedies without the stray word');
  assert.match(e.aiNote(), /^AI understood: movies · comedy · FR · “comedies”\.$/);
});

test('screen: Ask AI with an empty box opens the TV keyboard (voice via its mic key); Done asks the AI', async () => {
  const calls = [];
  const e = await env({ manager: { runTask: (task, req) => { calls.push(req); return ok({ type: 'movie', titles: ['Intouchables'] }); } } });
  e.askAi();
  assert.equal(e.textOpts.length, 1);
  assert.equal(e.textOpts[0].title, 'Say or type your request (mic key on the remote)');
  assert.ok(e.textOpts[0].maxLength >= 100, 'room for a spoken sentence');
  e.textOpts[0].onDone('Films avec Omar Sy');
  await settle();
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Request: films avec omar sy$/);
  assert.equal(e.labels()[0], 'Results from AI · 1');
});

test('"latest movies" (newest only): the provider\'s "new" categories, newest first', async () => {
  const { newestCategoryIds } = await import('../../src/content/search-planner.ts');
  const cats = ['VOD - NEW ADDED [EN]', 'VOD - RÉCEMMENT AJOUTER [FR]', 'VOD - NUEVO 2024/2026 [ES]', 'VOD - افلام جديدة', 'SRS - NEW ADDED [EN]', 'VOD - NETFLIX [FR]', 'VOD - GERMANY 2024-2026 [DE]', 'NEW XXX']
    .map((n, i) => ({ id: String(i), name: n, section: 'movie', count: 1, adult: i === 7 }));
  assert.deepEqual(newestCategoryIds(cats), ['0', '1', '2', '3', '4'], 'verified "new" names; not Netflix / periods / adult');
  const e = await env({ manager: { runTask: () => ok({ type: 'movie', sort: 'newest' }) } });
  e.type('latest movies');
  e.askAi();
  await settle();
  assert.equal(e.labels()[0], 'Results from AI · 3');
  assert.deepEqual(e.titles(0), ['Brand New Film', 'Nouveau Film', 'Older New Film'], 'from the EN and FR "new" categories, newest year first');
  assert.match(e.aiNote(), /AI understood: movies · newest\./);
});

test('voice: the instructions tell the AI that speech recognition may mishear words and names', () => {
  const s = aiSearchSystem();
  assert.match(s, /speech recognition/);
  assert.match(s, /film avic omarsi/);
  assert.equal(privacyViolation(s), false);
  assert.ok(s.length < 4000, 'the fixed instructions stay small: ' + s.length);
});

test('described people / content ("with Moroccan actors"): titles are asked for, filters kept; titles first in the row', async () => {
  const s = aiSearchSystem();
  assert.match(s, /with Moroccan actors/);
  assert.match(s, /dutch movies with moroccan actors/);
  assert.equal(privacyViolation(s), false);
  const e = await env({ manager: { runTask: () => ok({ type: 'movie', countries: ['FR'], titles: ['Intouchables', 'Not In Catalogue'] }) } });
  e.type('french movies with senegalese actors');
  e.askAi();
  await settle();
  assert.deepEqual(e.titles(0).slice(0, 1), ['Intouchables'], 'the matching title first, then the other FR films');
  assert.match(e.labels()[0], /^Results from AI · \d+$/);
});

test('strict title check: the catalogue title must start with the suggested title (one short tag allowed)', async () => {
  const { titleStartsWith } = await import('../../src/content/ai-search.ts');
  assert.equal(titleStartsWith('Layla M. (2016)', 'layla'), true);
  assert.equal(titleStartsWith('Kiss Me Layla', 'layla'), false, 'contains is not enough');
  assert.equal(titleStartsWith('NL - Rabat (2011)', 'rabat'), true, 'short tag in front');
  assert.equal(titleStartsWith('4K Rabat', 'rabat'), true);
  assert.equal(titleStartsWith('Rabatman', 'rabat'), false, 'whole words only');
  assert.equal(titleStartsWith('The Intouchables', 'intouchables'), true, 'articles ignored');
  assert.equal(titleStartsWith('Shouf Shouf Habibi!', 'shouf shouf habibi'), true);
  assert.equal(titleStartsWith('Lupin III', 'lupin'), true);
  assert.equal(titleStartsWith('anything', ''), false);
});

test('screen: with suggested titles found, only they are shown — not the whole country / genre section', async () => {
  const e = await env({ manager: { runTask: () => ok({ type: 'movie', countries: ['FR'], titles: ['Intouchables'] }) } });
  e.type('french movies with senegalese actors');
  e.askAi();
  await settle();
  assert.equal(e.labels()[0], 'Results from AI · 1');
  assert.deepEqual(e.titles(0), ['Intouchables'], 'no other FR films mixed in');
  assert.doesNotMatch(e.aiNote(), /closest/);
});

test('screen: suggested titles not in the catalogue → the filters\' results, marked as the closest', async () => {
  const e = await env({ manager: { runTask: () => ok({ type: 'movie', countries: ['FR'], genres: ['comedy'], titles: ['Not In Catalogue'] }) } });
  e.type('comedies with someone');
  e.askAi();
  await settle();
  assert.equal(e.labels()[0], 'Results from AI · 3');
  assert.match(e.aiNote(), /None of the suggested titles is in your catalogue; showing the closest results\./);
});
