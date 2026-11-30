// AI-09-C1: the local request planner (search-planner.ts). Its rows were taken out of the search
// screen again (owner decision 2026-11-29: natural-language search will come with AI, AI-09-D, which
// can reuse this planner). Category names below are taken from the provider's real movie / series
// category list (verified on the TV 2026-11-29); titles and channels are synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  categoryFacets, pickCategories, runRequest, guideRequest, guideWindow, titleMatches, yearOk, ratingOk,
  REQUEST_CANDIDATES_MAX, REQUEST_RESULTS_MAX
} from '../../src/content/search-planner.ts';
import { parseSearchQuery } from '../../src/content/search-parser.ts';
import { emptyIntent } from '../../src/content/search-intent.ts';
import { foldAccents } from '../../src/content/epg-fallback.ts';
import { createMemoryFileStore } from '../../src/app/platform/memory-stores.ts';
import { createCatalogueStore } from '../../src/storage/catalogue-store.ts';
import { createVodPageWriter, createVodView } from '../../src/content/vod-pages.ts';
import { createLogger } from '../../src/utils/log.ts';

const NOW = new Date(2026, 10, 29, 12, 0, 0).getTime(); // local noon
function intent(over) { return Object.assign(emptyIntent('local', 'x'), over); }
const parse = (q) => parseSearchQuery(q, { now: NOW });

// ---------------------------------------------------------------- category facets (verified names)
test('AI-09-C1 facets: genres, countries and languages only from verified words and bracket tags', () => {
  const f = (n) => { const x = categoryFacets(n); return [x.genres.slice().sort(), x.countries.slice().sort(), x.languages.slice().sort()]; };
  assert.deepEqual(f('VOD - COMEDIE [FR]'), [['comedy'], ['FR'], []]);
  assert.deepEqual(f('VOD - KOMEDIE [NL]'), [['comedy'], ['NL'], []]);
  assert.deepEqual(f('VOD - CRIME-THRILLER [FR]'), [['crime', 'thriller'], ['FR'], []]);
  assert.deepEqual(f('VOD - GERMANY HORROR/THRILLER [DE]'), [['horror', 'thriller'], ['DE'], []]);
  assert.deepEqual(f('VOD - GRIEZELFILMS [NL]'), [['horror'], ['NL'], []]);
  assert.deepEqual(f('VOD - SCIENCE-FICTION [FR]'), [['scifi'], ['FR'], []]);
  assert.deepEqual(f('VOD - NIÑOS y FAMILIA [ES]'), [['family', 'kids'], ['ES'], []], 'accents folded in category names');
  assert.deepEqual(f('VOD - BØRNEFILM [DK]'), [['kids'], [], []]);
  assert.deepEqual(f('VOD - KRAKKABÍÓ [IS]'), [['kids'], [], []]);
  assert.deepEqual(f('SRS - CRIME/MYSTERE [FR]'), [['crime', 'mystery'], ['FR'], []]);
  assert.deepEqual(f('SRS - GUERRE/POLITIQUE [FR]'), [['war'], ['FR'], []]);
  assert.deepEqual(f('VOD - DRAMA-FILMS [NL]'), [['drama'], ['NL'], []]);
  assert.deepEqual(f('VOD - ENGLISH SUB [EN]'), [[], [], ['en']]);
  assert.deepEqual(f('VOD - INDIA'), [[], ['IN'], []]);
  assert.deepEqual(f('VOD - أفلام مغربية'), [[], ['MA'], []]);
  assert.deepEqual(f('مسلسلات مصريه'), [[], ['EG'], []]);
  assert.deepEqual(f('VOD - أفلام عربية'), [[], [], ['ar']]);
  assert.deepEqual(f('VOD - أفلام كرتون زمان'), [['animation'], [], []]);
  assert.deepEqual(f('VOD - أفلام وثائقية'), [['documentary'], [], []]);
  assert.deepEqual(f('2026 رمضانك تونسي جزائري'), [[], ['DZ', 'TN'], []]);
  assert.deepEqual(f('VOD - أفلام تركية'), [[], ['TR'], []]);
  // Not genres / not countries: platforms, periods, "new added", loose letters inside words.
  assert.deepEqual(f('VOD - NETFLIX [MULTISUB]'), [[], [], []]);
  assert.deepEqual(f('VOD - GERMANY 2024-2026 [DE]'), [[], ['DE'], []]);
  assert.deepEqual(f('VOD - NEW ADDED [EN]'), [[], [], ['en']]);
  assert.deepEqual(f('VOD - FILMOGRAPHIE LOUIS DE FUNES [FR]'), [[], ['FR'], []], '"DE" inside a name is not Germany');
  assert.deepEqual(f('VOD - TOP 500 IMDB'), [[], [], []]);
  assert.deepEqual(f('TABII | تابي'), [[], [], []]);
  // Review 2026-11-29: foreign films with Arabic subtitles are not Arabic-language films.
  assert.deepEqual(f('VOD - HDCAM عربية/أفلام أجنبية'), [[], [], []]);
  assert.deepEqual(f('VOD - أفلام عربية كلاسيكية'), [[], [], ['ar']]);
  assert.deepEqual(f('VOD - SHAHID-VIP [AR]'), [[], [], ['ar']]);
  assert.deepEqual(f('VOD - أفلام أجنبية 2025/2026'), [[], [], []]);
});

const CATS = [
  { id: '1', name: 'VOD - COMEDIE [FR]', section: 'movie', count: 0, adult: false },
  { id: '2', name: 'VOD - ACTION [FR]', section: 'movie', count: 0, adult: false },
  { id: '3', name: 'VOD - KOMEDIE [NL]', section: 'movie', count: 0, adult: false },
  { id: '4', name: 'VOD - ACTION [EN]', section: 'movie', count: 0, adult: false },
  { id: '5', name: 'VOD - أفلام مغربية', section: 'movie', count: 0, adult: false },
  { id: '6', name: 'VOD - NETFLIX [FR]', section: 'movie', count: 0, adult: false },
  { id: '7', name: 'ADULT COMEDIE [FR]', section: 'movie', count: 0, adult: true }
];

test('AI-09-C1 pickCategories: all filters together, then the most specific one; adult never', () => {
  let p = pickCategories(CATS, intent({ genres: ['comedy'], countries: ['FR'] }));
  assert.deepEqual(p, { ids: ['1'], unmatched: [], wanted: true });
  p = pickCategories(CATS, intent({ genres: ['comedy'] }));
  assert.deepEqual(p.ids, ['1', '3'], 'adult comedy left out');
  p = pickCategories(CATS, intent({ genres: ['comedy'], countries: ['MA'] }));
  assert.deepEqual(p, { ids: ['5'], unmatched: ['genre'], wanted: true }, 'no Moroccan comedy category: country wins, genre reported');
  p = pickCategories(CATS, intent({ genres: ['western'] }));
  assert.deepEqual(p, { ids: [], unmatched: ['genre'], wanted: true });
  p = pickCategories(CATS, intent({ yearFrom: 2020 }));
  assert.equal(p.wanted, false);
  p = pickCategories(CATS, intent({ countries: ['FR'] }));
  assert.deepEqual(p.ids, ['1', '2', '6'], 'a country tag covers every category of that language section');
});

test('AI-09-C1 matching helpers: accents, unknown years and ratings never match a filter', () => {
  assert.ok(titleMatches('Le Fabuleux Destin d’Amélie Poulain', ['amelie']));
  assert.ok(titleMatches('TÉLÉNOVELAS', ['telenovelas']));
  assert.ok(!titleMatches('Amelia', ['amelie']));
  assert.ok(titleMatches('Anything', []));
  assert.ok(yearOk(2021, intent({ yearFrom: 2020 })));
  assert.ok(!yearOk(undefined, intent({ yearFrom: 2020 })));
  assert.ok(!yearOk(2019, intent({ yearFrom: 2020, yearTo: 2020 })));
  assert.ok(yearOk(undefined, intent({})));
  assert.ok(ratingOk(7.2, intent({ minRating: 7 })));
  assert.ok(!ratingOk(undefined, intent({ minRating: 7 })));
  assert.ok(!ratingOk(0, intent({ minRating: 0 })), 'rating 0 means unrated');
});

// ---------------------------------------------------------------- fake movie list
/** A VodView-like list: categories in runs (as stored), item pages of 1,000, a real name search. */
function makeView(cats, rows) {
  const items = rows.map((r, i) => ({ id: 'm' + i, name: r.name, categoryId: r.cat, year: r.year, rating: r.rating, adult: !!r.adult }));
  const runs = {};
  items.forEach((it, i) => { (runs[it.categoryId] = runs[it.categoryId] || []).push(i); });
  const loaded = new Set();
  const stats = { ensures: 0, pages: new Set(), searches: [] };
  return {
    section: 'movie', total: items.length, categories: cats,
    all: () => ({ length: items.length, at: (i) => i }),
    byCategory: (id) => { const r = runs[id] || []; return { length: r.length, at: (i) => r[i] }; },
    item: (p) => (loaded.has(p) ? items[p] : null),
    failed: () => false,
    ensure: (ps) => { stats.ensures++; ps.forEach((p) => { loaded.add(p); stats.pages.add(Math.floor(p / 1000)); }); return Promise.resolve(); },
    search(q, max, onProgress, fold) {
      stats.searches.push({ q, max, fold: !!fold, args: arguments.length });
      const words = q.toLowerCase().split(/\s+/);
      const out = [];
      items.forEach((it, i) => {
        let n = it.name.toLowerCase();
        if (fold && /[^\x00-\x7f]/.test(n)) n = fold(n);
        if (out.length < max && words.every((w) => n.indexOf(w) >= 0)) out.push(i);
      });
      let cancelled = false;
      const result = Promise.resolve().then(() => { if (onProgress && !cancelled) onProgress(out.slice()); return out; });
      return { result, cancel: () => { cancelled = true; } };
    },
    sortKeys: () => Promise.resolve({ names: [], years: [] }),
    pagesInMemory: () => 0, timings: () => ({ maxReadMs: 0, maxDecodeMs: 0 }),
    stats
  };
}

const ROWS = [
  { cat: '1', name: 'Le Dîner de cons', year: 1998, rating: 7.6 },
  { cat: '1', name: 'Intouchables', year: 2011, rating: 8.5 },
  { cat: '1', name: 'Comédie 2020', year: 2020, rating: 6.1 },
  { cat: '1', name: 'Les Tuche 4', year: 2021 },
  { cat: '1', name: 'Amélie', year: 2001, rating: 8.3 },
  { cat: '2', name: 'Action Jackson', year: 1988, rating: 5.1 },
  { cat: '2', name: 'Jackson Ride', year: 2020, rating: 6.0 },
  { cat: '3', name: 'De Boezemvriend', year: 2020, rating: 6.5 },
  { cat: '4', name: 'Live Free or Die Hard', year: 2007, rating: 7.1 },
  { cat: '5', name: 'Ali Zaoua', year: 2000, rating: 7.4 },
  { cat: '6', name: 'Lupin le film', year: 2023 },
  { cat: '7', name: 'Hidden', year: 2020, adult: true }
];

test('AI-09-C1 runRequest: category, year, rating and sort on the candidates only', async () => {
  const v = makeView(CATS, ROWS);
  let r = await runRequest(v, parse('comédies françaises 2020'), () => false);
  assert.deepEqual(r.hits.map((h) => h.item.name), ['Comédie 2020']);
  assert.equal(r.examined, 5, 'only the FR comedy run is read');
  assert.equal(v.stats.searches.length, 0, 'no name-page pass for a category request');
  r = await runRequest(v, intent({ genres: ['comedy'], minRating: 8, sort: 'rating' }), () => false);
  assert.deepEqual(r.hits.map((h) => h.item.name), ['Intouchables', 'Amélie'], 'best first; unrated Tuche left out');
  r = await runRequest(v, intent({ genres: ['comedy'], countries: ['FR'], sort: 'newest' }), () => false);
  assert.deepEqual(r.hits.map((h) => h.item.year), [2021, 2020, 2011, 2001, 1998]);
  r = await runRequest(v, intent({ genres: ['comedy'], countries: ['MA'] }), () => false);
  assert.deepEqual(r.pick.unmatched, ['genre']);
  assert.deepEqual(r.hits.map((h) => h.item.name), ['Ali Zaoua']);
  r = await runRequest(v, intent({ genres: ['western'] }), () => false);
  assert.deepEqual([r.hits.length, r.pick.ids.length, r.examined], [0, 0, 0], 'no category: nothing read, nothing invented');
  r = await runRequest(v, intent({ yearFrom: 2020 }), () => false);
  assert.equal(r.needsNarrowing, true, 'a whole-catalogue year filter is not run in C1');
  assert.equal(r.examined, 0);
});

test('AI-09-C1 runRequest: title words inside a category, accent-insensitive; name search folds only for the request', async () => {
  const v = makeView(CATS, ROWS);
  let r = await runRequest(v, parse('movies jackson action'), () => false);
  assert.deepEqual(r.hits.map((h) => h.item.name), ['Action Jackson', 'Jackson Ride']);
  r = await runRequest(v, parse('amélie films'), () => false);
  assert.equal(r.usedNameSearch, true);
  assert.deepEqual(r.hits.map((h) => h.item.name), ['Amélie']);
  r = await runRequest(v, intent({ type: 'movie', words: ['amelie'] }), () => false);
  assert.deepEqual(r.hits.map((h) => h.item.name), ['Amélie'], '"amelie" finds "Amélie"');
  assert.ok(v.stats.searches.every((s) => s.fold === true), 'the request passes the fold function');
  assert.equal(foldAccents('amélie'), 'amelie');
});

test('AI-09-C1 runRequest: candidate cap, result cap, cancellation and adult items', async () => {
  const rows = [];
  for (let i = 0; i < REQUEST_CANDIDATES_MAX + 1200; i++) rows.push({ cat: '1', name: 'Film ' + i, year: 2000 + (i % 25), rating: 5 + (i % 5) });
  rows.push({ cat: '7', name: 'Film adult', year: 2020, adult: true });
  const v = makeView(CATS, rows);
  let r = await runRequest(v, intent({ genres: ['comedy'], yearFrom: 2020 }), () => false);
  assert.equal(r.capped, true);
  assert.equal(r.examined, REQUEST_CANDIDATES_MAX);
  assert.equal(r.hits.length, REQUEST_RESULTS_MAX);
  assert.ok(r.hits.every((h) => !h.item.adult && h.item.year >= 2020));
  assert.ok(v.stats.pages.size <= 5, 'one read per item page of the run');
  let calls = 0;
  r = await runRequest(makeView(CATS, rows), intent({ genres: ['comedy'] }), () => ++calls > 2);
  assert.ok(r.examined <= 2000, 'stops between pages when cancelled');
});

// ---------------------------------------------------------------- guide
function guideFake(map) {
  return {
    nowNext: (c) => {
      const list = map[c.id] || [];
      const now = list.find((p) => p.start <= NOW && p.end > NOW) || null;
      const next = list.find((p) => p.start > NOW) || null;
      return { now, next };
    },
    programmes: (c, from, to, max) => (map[c.id] || []).filter((p) => p.end > from && p.start < to).slice(0, max)
  };
}
const H = 3600000;
const MID = new Date(2026, 10, 29).getTime();
const CHANNELS = [
  { id: 'a', num: 1, name: 'Une', categoryId: 'k', adult: false },
  { id: 'b', num: 2, name: 'Deux', categoryId: 'k', adult: false },
  { id: 'c', num: 3, name: 'No guide', categoryId: 'k', adult: false },
  { id: 'x', num: 9, name: 'Adult', categoryId: 'k', adult: true }
];
const PROGS = {
  a: [{ start: NOW - H, end: NOW + H, title: 'Journal' }, { start: MID + 20 * H, end: MID + 22 * H, title: 'Film du soir' }, { start: MID + 44 * H, end: MID + 46 * H, title: 'Demain soir' }],
  b: [{ start: NOW - 2 * H, end: NOW + 30 * 60000, title: 'Télématin' }, { start: MID + 21 * H, end: MID + 23 * H, title: 'Série' }],
  x: [{ start: NOW - H, end: NOW + H, title: 'Hidden' }]
};

test('AI-09-C1 guide: now / tonight / tomorrow windows, coverage and words (folded)', () => {
  const g = guideFake(PROGS);
  let r = guideRequest(CHANNELS, g, intent({ type: 'guide', timeframe: 'now' }), NOW);
  assert.deepEqual(r.hits.map((h) => h.programme.title), ['Télématin', 'Journal']);
  assert.deepEqual([r.withGuide, r.channels], [2, 3], 'adult channel not counted; channel without guide counted');
  r = guideRequest(CHANNELS, g, intent({ type: 'guide', timeframe: 'tonight' }), NOW);
  assert.deepEqual(r.hits.map((h) => h.programme.title), ['Film du soir', 'Série']);
  r = guideRequest(CHANNELS, g, intent({ type: 'guide', timeframe: 'tomorrow' }), NOW);
  assert.deepEqual(r.hits.map((h) => h.programme.title), ['Demain soir']);
  assert.ok(r.until < r.to, 'the guide ends before the end of tomorrow');
  r = guideRequest(CHANNELS, g, intent({ type: 'guide', timeframe: 'now', words: ['telematin'] }), NOW);
  assert.deepEqual(r.hits.map((h) => h.programme.title), ['Télématin']);
  const w = guideWindow('tonight', MID + 23 * H);
  assert.deepEqual([w.from, w.to], [MID + 23 * H, MID + 24 * H], 'late evening: from now to midnight');
});

// ---------------------------------------------------------------- five languages
test('AI-09-C1 five languages: the same request gives the same matches', async () => {
  const v = makeView(CATS, ROWS);
  const qs = ['French comedy movies 2020', 'Franse komedie films 2020', 'comédies françaises 2020', 'französische Komödien 2020', 'comedias francesas 2020'];
  for (const q of qs) {
    const r = await runRequest(v, parse(q), () => false);
    assert.deepEqual(r.hits.map((h) => h.item.name), ['Comédie 2020'], q);
  }
  const g = guideFake(PROGS);
  for (const q of ['what is on tonight', 'wat is er vanavond op tv', 'qu’est-ce qu’il y a ce soir', 'was läuft heute abend', 'qué hay esta noche']) {
    const it = parse(q);
    assert.equal(it.timeframe, 'tonight', q);
    assert.deepEqual(guideRequest(CHANNELS, g, it, NOW).hits.map((h) => h.programme.title), ['Film du soir', 'Série'], q);
  }
});

test('AI-09-C1 real stored list: the planner\'s search folds accents; stored format untouched', async () => {
  const files = createMemoryFileStore();
  const store = createCatalogueStore(files, { budgetChars: 50000000, maxChars: 100000000 }, () => 1, createLogger(50));
  const w = createVodPageWriter(store, 'p1', 'movie', 'g1');
  const com = w.addCategory('1', 'VOD - COMEDIE [FR]', false);
  const act = w.addCategory('2', 'VOD - ACTION [EN]', false);
  const add = (c, id, name, year, rating) => w.addItem(c, { id, name, image: '', year, rating, ext: 'mkv', genre: '', adult: false });
  add(com, 'a', 'Amélie', 2001, 8.3);
  add(com, 'b', 'Amelia', 2009, 5.8);
  add(com, 'c', 'Le Dîner de cons', 1998, 7.6);
  add(act, 'd', 'Action Jackson', 1988, 5.1);
  const idx = await w.finish();
  const before = JSON.stringify(idx);
  const view = createVodView(store, 'p1', idx);
  // Since the accent-insensitive search (2026-11-29) the plain title search folds too.
  assert.deepEqual(await view.search('amelie', 10).result, [0], 'title search: accent-insensitive');
  assert.deepEqual(await view.search('amélie', 10).result, [0]);
  assert.deepEqual(await view.search('amelie', 10, undefined, foldAccents).result, [0], 'request: "amelie" finds "Amélie", not "Amelia"');
  const r = await runRequest(view, parse('comédies françaises 2001'), () => false);
  assert.deepEqual(r.hits.map((h) => h.item.name), ['Amélie']);
  const r2 = await runRequest(view, intent({ type: 'movie', words: ['diner'] }), () => false);
  assert.deepEqual(r2.hits.map((h) => h.item.name), ['Le Dîner de cons']);
  assert.equal(JSON.stringify(idx), before, 'the stored index is not changed');
});

// ---------------------------------------------------------------- regressions (C1 follow-up)
test('AI-09-C1 guide questions: "what is on" verbs are not title words, in all five languages', () => {
  const cases = [
    ['que ponen mañana', 'tomorrow'], ['qué echan mañana', 'tomorrow'], ['qué dan mañana en la tele', 'tomorrow'], ['qué hay mañana', 'tomorrow'], ['que ponen esta noche', 'tonight'],
    ["what's on tomorrow", 'tomorrow'], ['what is playing tomorrow', 'tomorrow'], ['what is showing tomorrow on tv', 'tomorrow'], ["what's on now", 'now'],
    ['wat is er morgen op tv', 'tomorrow'], ['wat komt er morgen', 'tomorrow'], ['wat draait er morgen', 'tomorrow'], ['wat komt er vanavond', 'tonight'],
    ["qu'est-ce qui passe demain", 'tomorrow'], ["qu'est-ce qu'il y a demain à la télé", 'tomorrow'], ["qu'est-ce qui passe ce soir", 'tonight'],
    ['was kommt morgen', 'tomorrow'], ['was läuft morgen im fernsehen', 'tomorrow'], ['was gibt es morgen', 'tomorrow'], ['was kommt heute abend', 'tonight']
  ];
  for (const [q, tf] of cases) {
    const it = parse(q);
    assert.deepEqual([it.type, it.timeframe, it.words], ['guide', tf, []], q);
  }
  // Without a timeframe or other strong word these stay title words (ordinary search unchanged).
  assert.deepEqual(parse('passe partout').words, ['passe', 'partout']);
  assert.deepEqual(parse('ponen').words, ['ponen']);
  assert.deepEqual(parse('the showing').words, ['the', 'showing']);
});

test('AI-09-C1 guide row: "que ponen mañana" lists tomorrow\'s programmes', () => {
  const r = guideRequest(CHANNELS, guideFake(PROGS), parse('que ponen mañana'), NOW);
  assert.deepEqual(r.hits.map((h) => h.programme.title), ['Demain soir']);
});

test('AI-09-C1 partial checks: totals, unreadable pages and cut results are reported', async () => {
  const rows = [];
  for (let i = 0; i < 9444; i++) rows.push({ cat: '4', name: 'Film ' + i, year: 2000 + (i % 25) });
  const v = makeView(CATS, rows);
  let r = await runRequest(v, intent({ languages: ['en'], yearFrom: 2024 }), () => false);
  assert.deepEqual([r.capped, r.total, r.examined, r.unread], [true, 9444, REQUEST_CANDIDATES_MAX, 0], 'the 9,444-title EN section: 5,000 checked, total known');
  assert.ok(r.matched > REQUEST_RESULTS_MAX && r.hits.length === REQUEST_RESULTS_MAX, 'more matches than shown');
  r = await runRequest(makeView(CATS, ROWS), intent({ genres: ['comedy'], countries: ['FR'] }), () => false);
  assert.deepEqual([r.capped, r.total, r.examined, r.unread, r.matched], [false, 5, 5, 0, 5], 'small category: complete');
  // An unreadable page: its titles are counted as not checked, never as "no match".
  const broken = makeView(CATS, ROWS);
  broken.ensure = () => Promise.reject(new Error('page read failed'));
  r = await runRequest(broken, intent({ genres: ['comedy'], countries: ['FR'] }), () => false);
  assert.deepEqual([r.hits.length, r.examined, r.unread], [0, 0, 5]);
  // Title-word search hitting the cap: total unknown.
  const many = []; for (let i = 0; i < REQUEST_CANDIDATES_MAX + 10; i++) many.push({ cat: '6', name: 'Night ' + i });
  r = await runRequest(makeView(CATS, many), intent({ type: 'movie', words: ['night'] }), () => false);
  assert.deepEqual([r.capped, r.total], [true, -1]);
});

test('AI-09-C1 planner is pure: no DOM, platform or network imports', () => {
  const src = readFileSync(new URL('../../src/content/search-planner.ts', import.meta.url), 'utf8');
  const imports = src.match(/from '[^']+'/g) || [];
  assert.deepEqual(imports.sort(), ["from '../models/content.ts'", "from './epg-fallback.ts'", "from './search-intent.ts'"]);
  assert.ok(!/\bdocument\.|\bwindow\.|tizen\.|XMLHttpRequest|fetch\(/.test(src.replace(/\/\/.*$/gm, '')));
});
