// AI-09-C1: local query planner for the "Matches for your request" and guide rows of the search
// screen. Turns a SearchIntent (search-intent.ts, from the local parser) into results from what is
// already stored on the TV: the movie / series lists (VodView) and the guide (EpgService read API).
// No network, no AI, no stored-data change. The existing title rows are not touched (the screen
// runs them exactly as before); this only adds rows.
//
// Category mapping. Verified 2026-11-29 against this provider's 143 movie and 97 series category
// names, read once on the TV (docs/AI-09-C1-IMPLEMENTATION-REPORT.md §2). Only words that occur
// in those names are listed:
//   - countries only from bracket tags ("[FR]", "[DE]") or explicit country words ("GERMANY",
//     "INDIA", Arabic "مغربية" …), never from loose two-letter words ("LOUIS DE FUNES" is not DE).
//     A tag marks a language section: "[FR]" holds French-language films, dubbed ones included.
//   - genres only from whole genre words in the name ("COMEDIE", "ACTIE", "GRIEZELFILMS" …).
//     Categories named after a platform ("NETFLIX"), a period ("2024-2026") or "NEW ADDED" carry no
//     genre and are never used for a genre.
//   - a request uses the categories that satisfy all its category filters; when none does, the
//     most specific single filter (country, then language, then genre) and the row names the
//     filters it could not apply.
// Movies have no genre in their list rows, so genre comes only from category names. Cast is not
// stored at all: people are never matched (the screen shows a note; the title rows still run).
import type { Category, Channel, Programme, VodItem } from '../models/content.ts';
import type { IntentGenre, SearchIntent } from './search-intent.ts';
import { foldAccents } from './epg-fallback.ts';

export const REQUEST_CANDIDATES_MAX = 5000;
export const REQUEST_RESULTS_MAX = 40;
export const GUIDE_RESULTS_MAX = 40;
/** Year requests: titles with the year in the name that are read (one item page each, scattered). */
export const YEAR_NAMED_MAX = 40;
/** Year requests: candidates from the period / "new" categories (contiguous, few page reads). */
export const YEAR_CATEGORY_MAX = 2000;
const PAGE = 1000; // vod-pages PAGE_ITEMS

export interface CategoryFacets { genres: IntentGenre[]; countries: string[]; languages: string[] }

// Whole words (lower case, accents folded) that occur in the verified category names.
const GENRE_WORDS: Record<string, IntentGenre> = {
  comedie: 'comedy', komedie: 'comedy',
  crime: 'crime', thriller: 'thriller', mystere: 'mystery',
  drame: 'drama', drama: 'drama',
  action: 'action', actie: 'action',
  romance: 'romance',
  horreur: 'horror', horror: 'horror', griezelfilms: 'horror',
  anime: 'animation', animazione: 'animation', manga: 'animation', crtani: 'animation', crtane: 'animation',
  documentaire: 'documentary', documentaires: 'documentary', documentary: 'documentary', documental: 'documentary', dokus: 'documentary', dokumentalne: 'documentary',
  kids: 'kids', kinder: 'kids', enfants: 'kids', ninos: 'kids', detsa: 'kids', bornefilm: 'kids', barnefilmer: 'kids', lasten: 'kids', krakkabio: 'kids', bajki: 'kids',
  familia: 'family', familijne: 'family',
  fantasie: 'fantasy',
  guerre: 'war',
  sport: 'sport'
};
// Arabic stems, matched inside a word (with or without the article / feminine ending).
const GENRE_AR: Array<[string, IntentGenre]> = [['كرتون', 'animation'], ['مانجا', 'animation'], ['وثائقي', 'documentary'], ['اطفال', 'kids'], ['أطفال', 'kids'], ['أغاني', 'music']];
const COUNTRY_TAGS: Record<string, string> = { FR: 'FR', DE: 'DE', ES: 'ES', IT: 'IT', NL: 'NL', TR: 'TR' };
const LANGUAGE_TAGS: Record<string, string> = { EN: 'en', AR: 'ar' };
const COUNTRY_WORDS: Record<string, string> = { french: 'FR', germany: 'DE', spain: 'ES', italy: 'IT', netherland: 'NL', turkey: 'TR', turkish: 'TR', india: 'IN' };
const LANGUAGE_WORDS: Record<string, string> = { english: 'en' };
const COUNTRY_AR: Array<[string, string]> = [['مغربي', 'MA'], ['تونسي', 'TN'], ['جزائري', 'DZ'], ['مصري', 'EG'], ['هندية', 'IN'], ['تركي', 'TR']];
const LANGUAGE_AR: Array<[string, string]> = [['عربي', 'ar']];
const FOREIGN_AR = 'أجنبي';

function pushU<T>(a: T[], v: T): void { if (a.indexOf(v) < 0) { a.push(v); } }
function has(o: Record<string, unknown>, k: string): boolean { return Object.prototype.hasOwnProperty.call(o, k); }

/** What a provider category name says about genre, country and language (verified rules only). */
export function categoryFacets(name: string): CategoryFacets {
  const out: CategoryFacets = { genres: [], countries: [], languages: [] };
  const raw = String(name || '');
  const tags = raw.match(/\[([A-Za-z]{2,4})\]/g) || [];
  for (let i = 0; i < tags.length; i++) {
    const tg = tags[i].substring(1, tags[i].length - 1).toUpperCase();
    if (has(COUNTRY_TAGS, tg)) { pushU(out.countries, COUNTRY_TAGS[tg]); }
    if (has(LANGUAGE_TAGS, tg)) { pushU(out.languages, LANGUAGE_TAGS[tg]); }
  }
  const words = foldAccents(raw.toLowerCase()).split(/[^a-z0-9؀-ۿ]+/);
  let science = false;
  let fiction = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w) { continue; }
    if (has(GENRE_WORDS, w)) { pushU(out.genres, GENRE_WORDS[w]); }
    if (has(COUNTRY_WORDS, w)) { pushU(out.countries, COUNTRY_WORDS[w]); }
    if (has(LANGUAGE_WORDS, w)) { pushU(out.languages, LANGUAGE_WORDS[w]); }
    if (w === 'science') { science = true; }
    if (w === 'fiction') { fiction = true; }
    for (let j = 0; j < GENRE_AR.length; j++) { if (w.indexOf(GENRE_AR[j][0]) >= 0) { pushU(out.genres, GENRE_AR[j][1]); } }
    for (let j = 0; j < COUNTRY_AR.length; j++) { if (w.indexOf(COUNTRY_AR[j][0]) >= 0) { pushU(out.countries, COUNTRY_AR[j][1]); } }
    // "عربية" next to "أجنبية" (foreign) is a subtitle note ("HDCAM عربية/أفلام أجنبية"), not Arabic films.
    for (let j = 0; j < LANGUAGE_AR.length; j++) { if (w.indexOf(LANGUAGE_AR[j][0]) >= 0 && raw.indexOf(FOREIGN_AR) < 0) { pushU(out.languages, LANGUAGE_AR[j][1]); } }
  }
  if (science && fiction) { pushU(out.genres, 'scifi'); }
  return out;
}

export type Dimension = 'genre' | 'country' | 'language';

export interface CategoryPick {
  ids: string[];
  /** Requested category filters the chosen categories do not satisfy. */
  unmatched: Dimension[];
  /** True when the intent has any category filter. */
  wanted: boolean;
}

function overlap<T>(a: T[], b: T[]): boolean {
  for (let i = 0; i < a.length; i++) { if (b.indexOf(a[i]) >= 0) { return true; } }
  return false;
}

/** The (non-adult) categories of a section that match the intent's genre / country / language. */
export function pickCategories(categories: Category[], intent: SearchIntent): CategoryPick {
  const dims: Dimension[] = [];
  if (intent.countries.length) { dims.push('country'); }
  if (intent.languages.length) { dims.push('language'); }
  if (intent.genres.length) { dims.push('genre'); }
  if (!dims.length) { return { ids: [], unmatched: [], wanted: false }; }
  const facets: CategoryFacets[] = [];
  for (let i = 0; i < categories.length; i++) { facets.push(categoryFacets(categories[i].name)); }
  const ok = function (f: CategoryFacets, d: Dimension): boolean {
    return d === 'genre' ? overlap(intent.genres, f.genres) : d === 'country' ? overlap(intent.countries, f.countries) : overlap(intent.languages, f.languages);
  };
  const tries: Dimension[][] = [dims];
  if (dims.length > 1) { for (let i = 0; i < dims.length; i++) { tries.push([dims[i]]); } }
  for (let t = 0; t < tries.length; t++) {
    const ids: string[] = [];
    for (let i = 0; i < categories.length; i++) {
      if (categories[i].adult) { continue; }
      let all = true;
      for (let k = 0; k < tries[t].length && all; k++) { if (!ok(facets[i], tries[t][k])) { all = false; } }
      if (all) { ids.push(categories[i].id); }
    }
    if (ids.length) {
      const used = tries[t];
      return { ids: ids, unmatched: dims.filter(function (d) { return used.indexOf(d) < 0; }), wanted: true };
    }
  }
  return { ids: [], unmatched: dims, wanted: true };
}

/** Accent-insensitive "every word is in the title". The parser's words are already folded. */
export function titleMatches(title: string, words: string[]): boolean {
  if (!words.length) { return true; }
  const n = foldAccents(String(title || '').toLowerCase());
  for (let i = 0; i < words.length; i++) { if (n.indexOf(foldAccents(words[i])) < 0) { return false; } }
  return true;
}

/** Unknown years / ratings never count as a match for a year / rating filter. */
export function yearOk(year: number | undefined, intent: SearchIntent): boolean {
  if (intent.yearFrom === null && intent.yearTo === null) { return true; }
  if (!year) { return false; }
  return (intent.yearFrom === null || year >= intent.yearFrom) && (intent.yearTo === null || year <= intent.yearTo);
}

export function ratingOk(rating: number | undefined, intent: SearchIntent): boolean {
  if (intent.minRating === null) { return true; }
  return typeof rating === 'number' && rating > 0 && rating >= intent.minRating;
}

// ---------------------------------------------------------------- movies / series
/** The parts of VodView the planner uses (small, so tests can fake it). */
export interface PlannerView {
  readonly categories: Category[];
  byCategory(id: string): { length: number; at(i: number): number };
  item(pos: number): VodItem | null;
  ensure(positions: number[]): Promise<void>;
  search(query: string, max: number, onProgress?: (sofar: number[]) => void, fold?: (name: string) => string): { result: Promise<number[]>; cancel(): void };
  /** Several queries in one name-page pass (optional: year requests use it when present). */
  searchMany?(queries: string[], maxEach: number): { result: Promise<number[][]>; cancel(): void };
}

export interface RequestHit { pos: number; item: VodItem }

export interface RequestResult {
  hits: RequestHit[];
  pick: CategoryPick;
  /** Candidates were cut at REQUEST_CANDIDATES_MAX: results cover only the first ones. */
  capped: boolean;
  /** Titles in the matching categories (before the cap); -1 when unknown (title-word search). */
  total: number;
  /** Candidates whose item page could not be read: not checked. */
  unread: number;
  /** Matches found before cutting to REQUEST_RESULTS_MAX. */
  matched: number;
  /** Only year / rating / sort, without a category or a title word: not run (whole catalogue). */
  needsNarrowing: boolean;
  /** Candidate positions examined (item pages read ≈ examined / 1,000, category runs are contiguous). */
  examined: number;
  /** Uses the view's name-page search (title words without category): run after the title rows. */
  usedNameSearch: boolean;
}

/** Whether this section can answer the intent's category filters without a name-page pass. */
export function needsNameSearch(view: PlannerView, intent: SearchIntent): boolean {
  return !pickCategories(view.categories, intent).wanted && intent.words.length > 0;
}

/**
 * Runs the request on one section. Never rejects. `cancelled()` is checked before each item page.
 * Candidates: the matching categories' positions (no reads), or, with title words only, the view's
 * own name search on the folded words (names with accents folded too; `onJob` gets that job so the
 * screen can cancel it). Then one item page at a time: title words (folded), year,
 * rating. Item pages go through the view's own caches (at most 8 pages + the hot items).
 */
export function runRequest(view: PlannerView, intent: SearchIntent, cancelled: () => boolean, onJob?: (job: { cancel(): void }) => void): Promise<RequestResult> {
  let pick = pickCategories(view.categories, intent);
  // "Latest movies" (only newest, no category / title words): the provider's "new" categories, each
  // with an equal share of the candidate limit (one large "NEW ADDED" must not hide the others).
  let perCategory = REQUEST_CANDIDATES_MAX;
  if (!pick.wanted && !intent.words.length && intent.sort === 'newest' && intent.yearFrom === null && intent.yearTo === null) {
    const ids = newestCategoryIds(view.categories);
    if (ids.length) {
      pick = { ids: ids, unmatched: [], wanted: true };
      perCategory = Math.ceil(REQUEST_CANDIDATES_MAX / ids.length);
    }
  }
  // "Movies 2024" (only a year range): the categories the provider names by period
  // ("GERMANY 2024-2026", "NUEVO 2024/2026", "SERIES 2026", "1980 & ÄLTER"), plus the "new"
  // categories for recent years; the year filter then keeps the requested years only.
  // Most titles also carry the year in their name ("Title (2024)"): one name-page pass for the
  // requested years (at most 10) adds them from every category.
  let yearNames: string[] = [];
  if (!pick.wanted && !intent.words.length && (intent.yearFrom !== null || intent.yearTo !== null)) {
    const thisYear = new Date().getFullYear();
    const ids = yearCategoryIds(view.categories, intent.yearFrom, intent.yearTo, thisYear);
    const hi = intent.yearTo !== null ? intent.yearTo : thisYear;
    const lo = intent.yearFrom !== null ? intent.yearFrom : hi - 9;
    if (hi - lo <= 9 && typeof view.searchMany === 'function') {
      for (let y = hi; y >= lo; y--) { yearNames.push(String(y)); }
    }
    if (ids.length || yearNames.length) {
      pick = { ids: ids, unmatched: [], wanted: true };
      perCategory = ids.length ? Math.ceil(REQUEST_CANDIDATES_MAX / ids.length) : 0;
    }
  }
  const res: RequestResult = { hits: [], pick: pick, capped: false, total: 0, unread: 0, matched: 0, needsNarrowing: false, examined: 0, usedNameSearch: false };
  let candidates: Promise<number[]>;
  if (pick.wanted) {
    if (!pick.ids.length && !yearNames.length) { return Promise.resolve(res); }
    const seen: Record<string, boolean> = {};
    const list: number[] = [];
    for (let i = 0; i < pick.ids.length; i++) {
      const ref = view.byCategory(pick.ids[i]);
      res.total += ref.length; // categories are disjoint runs
      for (let j = 0; j < ref.length && j < perCategory && list.length < REQUEST_CANDIDATES_MAX; j++) {
        const p = ref.at(j);
        if (seen['p' + p]) { continue; }
        seen['p' + p] = true;
        list.push(p);
      }
    }
    // Fewer candidates than titles in the chosen categories: a partial check (always reported).
    if (list.length < res.total) { res.capped = true; }
    candidates = Promise.resolve(list);
    if (yearNames.length && view.searchMany) {
      // Titles with the year in their name come first (precise); the period categories fill up.
      // TV cost: name matches are spread over the whole list (one item page each), so only the first
      // YEAR_NAMED_MAX are read (enough to fill the row, ≈ 3–5 s on the TV instead of reading ~100
      // pages); the period categories (contiguous runs, few pages) fill up to YEAR_CATEGORY_MAX.
      const many = view.searchMany(yearNames, YEAR_NAMED_MAX);
      if (onJob) { onJob(many); }
      res.usedNameSearch = true;
      candidates = many.result.then(function (lists) {
        const out: number[] = [];
        const had: Record<string, boolean> = {};
        for (let i = 0; i < lists.length && out.length < YEAR_NAMED_MAX; i++) {
          for (let j = 0; j < lists[i].length && out.length < YEAR_NAMED_MAX; j++) {
            const p = lists[i][j];
            if (!had['p' + p]) { had['p' + p] = true; out.push(p); }
          }
        }
        const limit = out.length + YEAR_CATEGORY_MAX;
        for (let i = 0; i < list.length && out.length < limit; i++) {
          if (!had['p' + list[i]]) { had['p' + list[i]] = true; out.push(list[i]); }
        }
        if (list.length > YEAR_CATEGORY_MAX) { res.capped = true; }
        return out;
      }, function () { return list.slice(0, YEAR_CATEGORY_MAX); });
    }
  } else if (intent.words.length) {
    res.usedNameSearch = true;
    res.total = -1;
    const job = view.search(intent.words.join(' '), REQUEST_CANDIDATES_MAX, undefined, foldAccents);
    if (onJob) { onJob(job); }
    candidates = job.result.then(function (r) {
      if (r.length >= REQUEST_CANDIDATES_MAX) { res.capped = true; }
      return r.slice(0);
    }, function () { return [] as number[]; });
  } else {
    res.needsNarrowing = true;
    return Promise.resolve(res);
  }
  return candidates.then(function (cands) {
    cands.sort(function (a, b) { return a - b; });
    let i = 0;
    const step = function (): Promise<RequestResult> {
      if (cancelled() || i >= cands.length) { return Promise.resolve(res); }
      const page = Math.floor(cands[i] / PAGE);
      const chunk: number[] = [];
      while (i < cands.length && Math.floor(cands[i] / PAGE) === page) { chunk.push(cands[i]); i++; }
      return view.ensure(chunk).then(function () {
        for (let k = 0; k < chunk.length; k++) {
          const it = view.item(chunk[k]);
          if (!it) { res.unread++; continue; } // page or row unreadable: not checked
          res.examined++;
          if (it.adult) { continue; }
          if (!titleMatches(it.name, intent.words) || !yearOk(it.year, intent) || !ratingOk(it.rating, intent)) { continue; }
          res.hits.push({ pos: chunk[k], item: it });
        }
        return step();
      }, function () { res.unread += chunk.length; return step(); });
    };
    return step();
  }).then(function (r) {
    r.matched = r.hits.length;
    sortHits(r.hits, intent);
    if (r.hits.length > REQUEST_RESULTS_MAX) { r.hits = r.hits.slice(0, REQUEST_RESULTS_MAX); }
    return r;
  }, function () { return res; });
}

/**
 * newest: most recently added first (the provider's "added" date), then newest year; rating: best
 * first; else provider order. Unknown dates / years / ratings last.
 */
export function sortHits(hits: RequestHit[], intent: SearchIntent): void {
  if (intent.sort !== 'newest' && intent.sort !== 'rating') { hits.sort(function (a, b) { return a.pos - b.pos; }); return; }
  hits.sort(function (a, b) {
    if (intent.sort === 'newest') {
      const da = a.item.added || -1;
      const db = b.item.added || -1;
      if (da !== db) { return db - da; }
    }
    const ka = intent.sort === 'rating' ? (a.item.rating || -1) : (a.item.year || -1);
    const kb = intent.sort === 'rating' ? (b.item.rating || -1) : (b.item.year || -1);
    return kb !== ka ? kb - ka : a.pos - b.pos;
  });
}

// "New" categories, verified against the provider's names (2026-11-29): "NEW ADDED [EN]",
// "RÉCEMMENT AJOUTER [FR]", "NUEVO 2024/2026 [ES]", "افلام جديدة", "SRS - NEW ADDED [EN]".
const NEW_WORDS: Record<string, boolean> = { 'new': true, 'nouveau': true, 'nouveaux': true, 'recemment': true, 'nuevo': true, 'nuevos': true, 'nieuw': true, 'nieuwe': true, 'neu': true, 'neue': true };
const NEW_AR = 'جديد';

/**
 * The years a category name covers, from the provider's naming (verified 2026-11-29):
 * "2024-2026", "2024/2026", "1990-2023" → range; "SERIES 2026" → that year;
 * "1980 & ÄLTER" / "and older" / "et avant" → up to that year. null when the name has no period.
 */
export function categoryYears(name: string): [number, number] | null {
  const s = foldAccents(String(name || '').toLowerCase());
  const r = /\b((?:19|20)\d\d)\s*[-\/–]\s*((?:19|20)\d\d)\b/.exec(s);
  if (r) {
    const a = parseInt(r[1], 10);
    const b = parseInt(r[2], 10);
    return a <= b ? [a, b] : [b, a];
  }
  const y = /\b((?:19|20)\d\d)\b/.exec(s);
  if (!y) { return null; }
  const n = parseInt(y[1], 10);
  if (/\b(alter|aelter|older|avant|antes|ouder)\b|&\s*(alter|older)/.test(s)) { return [1900, n]; }
  return [n, n];
}

/** Categories whose period overlaps the requested years (+ the "new" ones for recent years). */
export function yearCategoryIds(categories: Category[], from: number | null, to: number | null, thisYear: number): string[] {
  const lo = from !== null ? from : 1900;
  const hi = to !== null ? to : 9999;
  const out: string[] = [];
  for (let i = 0; i < categories.length; i++) {
    const c = categories[i];
    if (c.adult) { continue; }
    const yrs = categoryYears(c.name);
    if (yrs && yrs[0] <= hi && yrs[1] >= lo) { out.push(c.id); }
  }
  // Recently added titles are mostly recent: for the last two years the "new" categories count too.
  if (hi >= thisYear - 2) {
    const fresh = newestCategoryIds(categories);
    for (let i = 0; i < fresh.length; i++) { if (out.indexOf(fresh[i]) < 0) { out.push(fresh[i]); } }
  }
  return out;
}

/** The non-adult categories whose name marks new / recently added titles. */
export function newestCategoryIds(categories: Category[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < categories.length; i++) {
    const c = categories[i];
    if (c.adult) { continue; }
    const raw = String(c.name || '');
    const words = foldAccents(raw.toLowerCase()).split(/[^a-z0-9]+/);
    let hit = raw.indexOf(NEW_AR) >= 0;
    for (let j = 0; j < words.length && !hit; j++) { if (NEW_WORDS[words[j]] === true) { hit = true; } }
    if (hit) { out.push(c.id); }
  }
  return out;
}

// ---------------------------------------------------------------- guide
export interface GuideApi {
  nowNext(channel: Channel): { now: Programme | null; next: Programme | null };
  programmes(channel: Channel, from: number, to: number, max: number): Programme[];
}

export interface GuideHit { channel: number; programme: Programme }

export interface GuideResult {
  hits: GuideHit[];
  /** Visible (non-adult) channels that have any guide data around now. */
  withGuide: number;
  channels: number;
  /** End of the latest programme seen in the window (ms), 0 when none. */
  until: number;
  from: number;
  to: number;
}

/** The local-time window of a guide request. */
export function guideWindow(timeframe: 'now' | 'tonight' | 'tomorrow', now: number): { from: number; to: number } {
  const d = new Date(now);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  if (timeframe === 'now') { return { from: now, to: now + 1 }; }
  if (timeframe === 'tonight') { return { from: Math.max(now, midnight + 18 * 3600000), to: nextMidnight }; }
  return { from: nextMidnight, to: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 2).getTime() };
}

/** Programmes on the visible channels in the window, filtered by the intent's words (folded). */
export function guideRequest(channels: Channel[], guide: GuideApi, intent: SearchIntent, now: number): GuideResult {
  const tf = intent.timeframe || 'now';
  const w = guideWindow(tf, now);
  const out: GuideResult = { hits: [], withGuide: 0, channels: 0, until: 0, from: w.from, to: w.to };
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    if (c.adult) { continue; }
    out.channels++;
    const nn = guide.nowNext(c);
    if (!nn.now && !nn.next) { continue; }
    out.withGuide++;
    const list = tf === 'now' ? (nn.now ? [nn.now] : []) : guide.programmes(c, w.from, w.to, 12);
    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      if (p.end > out.until) { out.until = p.end; }
      if (!titleMatches(p.title, intent.words)) { continue; }
      out.hits.push({ channel: i, programme: p });
    }
  }
  out.hits.sort(function (a, b) { return a.programme.start - b.programme.start || a.channel - b.channel; });
  if (out.hits.length > GUIDE_RESULTS_MAX) { out.hits = out.hits.slice(0, GUIDE_RESULTS_MAX); }
  return out;
}
