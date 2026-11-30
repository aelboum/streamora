// AI-09-B: the search intent, the one typed object that natural-language search produces, whether
// it comes from the local parser (search-parser.ts) or, from AI-09-D, from the AI ('search' task,
// JSON). Phase C turns it into a local catalogue / guide query; nothing here searches anything.
//
// validateIntent() is the only way into the type: every field is checked against a closed set or a
// range, lists are capped, strings are short, unknown fields are dropped. An AI answer can therefore
// never carry instructions, URLs, credentials or extra fields into the app. Pure and synchronous:
// no network, no storage, no platform calls (Tizen 3.0 safe, any platform).

export const INTENT_VERSION = 1;

export type IntentType = 'movie' | 'series' | 'live' | 'guide' | 'any';
export const INTENT_TYPES: IntentType[] = ['movie', 'series', 'live', 'guide', 'any'];

/** Genres the app can map to provider categories (Phase C). Closed list. */
export type IntentGenre =
  | 'action' | 'adventure' | 'animation' | 'comedy' | 'crime' | 'documentary' | 'drama' | 'family'
  | 'fantasy' | 'history' | 'horror' | 'kids' | 'music' | 'mystery' | 'romance' | 'scifi' | 'sport'
  | 'thriller' | 'war' | 'western' | 'news';
export const INTENT_GENRES: IntentGenre[] = ['action', 'adventure', 'animation', 'comedy', 'crime', 'documentary', 'drama', 'family',
  'fantasy', 'history', 'horror', 'kids', 'music', 'mystery', 'romance', 'scifi', 'sport', 'thriller', 'war', 'western', 'news'];

/** Countries (ISO 3166-1 alpha-2, upper case) the parser knows. Closed list. */
export const INTENT_COUNTRIES = ['MA', 'FR', 'NL', 'BE', 'DE', 'ES', 'IT', 'GB', 'US', 'TR', 'IN', 'EG', 'DZ', 'TN'];
/** Spoken languages (ISO 639-1) that are not simply a country's nationality word. Closed list. */
export const INTENT_LANGUAGES = ['ar', 'en', 'hi'];

export type IntentTimeframe = 'now' | 'tonight' | 'tomorrow';
export const INTENT_TIMEFRAMES: IntentTimeframe[] = ['now', 'tonight', 'tomorrow'];

export type IntentSort = 'relevance' | 'newest' | 'year' | 'rating';
export const INTENT_SORTS: IntentSort[] = ['relevance', 'newest', 'year', 'rating'];

export type IntentSource = 'local' | 'ai';

export interface SearchIntent {
  v: 1;
  source: IntentSource;
  type: IntentType;
  genres: IntentGenre[];
  countries: string[];
  languages: string[];
  /** Inclusive year range; null = open. */
  yearFrom: number | null;
  yearTo: number | null;
  /** 0–10 (one decimal); null = no threshold. */
  minRating: number | null;
  /** Title words (lower case, accents folded). All of them must appear in a title (Phase C). */
  words: string[];
  /** Names the user asked about ("with Tom Cruise"), as typed. Not searchable in local lists: shown
   *  as context, and resolved only through titles that exist in the catalogue (never invented). */
  people: string[];
  /** Well-known titles proposed by the AI (Phase D) for people / franchise questions; the parser never
   *  fills this. Phase C shows only those found in the local catalogue. */
  titles: string[];
  timeframe: IntentTimeframe | null;
  sort: IntentSort;
  /** The normalised query itself (≤ INTENT_LIMITS.query), so Phase C can always fall back to today's search. */
  query: string;
}

export const INTENT_LIMITS = { genres: 3, countries: 3, languages: 2, words: 6, people: 3, titles: 10, wordChars: 40, nameChars: 60, titleChars: 80, query: 200 };
export const MIN_YEAR = 1900;

export function emptyIntent(source: IntentSource, query: string): SearchIntent {
  return { v: 1, source: source, type: 'any', genres: [], countries: [], languages: [], yearFrom: null, yearTo: null, minRating: null, words: [], people: [], titles: [], timeframe: null, sort: 'relevance', query: cleanQuery(query) };
}

/** Whitespace collapsed, control characters removed, at most INTENT_LIMITS.query characters. */
export function cleanQuery(q: unknown): string {
  const s = typeof q === 'string' ? q : '';
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').substring(0, INTENT_LIMITS.query);
}

// Text that must never be in an intent (mirrors ai-manager's privacy guard for the output side).
const UNSAFE = /[a-z][a-z0-9+.\-]{1,15}:\/\/|[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}|[A-Za-z0-9_\-]{40,}|[<>{}\\]/;

function cleanText(x: unknown, max: number, lower: boolean): string | null {
  if (typeof x !== 'string') { return null; }
  let s = x.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  if (!s || s.length > max || UNSAFE.test(s)) { return null; }
  if (lower) { s = s.toLowerCase(); }
  return s;
}

function list<T>(x: unknown, max: number, item: (v: unknown) => T | null): T[] {
  const out: T[] = [];
  if (!(x instanceof Array)) { return out; }
  for (let i = 0; i < x.length && out.length < max; i++) {
    const v = item(x[i]);
    if (v !== null && out.indexOf(v) < 0) { out.push(v); }
  }
  return out;
}

function oneOf<T extends string>(x: unknown, allowed: readonly T[]): T | null {
  return typeof x === 'string' && allowed.indexOf(x as T) >= 0 ? x as T : null;
}

function year(x: unknown, maxYear: number): number | null {
  return typeof x === 'number' && x === Math.floor(x) && x >= MIN_YEAR && x <= maxYear ? x : null;
}

export type IntentCheck = { ok: true; intent: SearchIntent; dropped: string[] } | { ok: false; reason: string };

const KNOWN_FIELDS = ['v', 'source', 'type', 'genres', 'countries', 'languages', 'yearFrom', 'yearTo', 'minRating', 'words', 'people', 'titles', 'timeframe', 'sort', 'query'];

/**
 * Validates and normalises an intent-like object (the parser's draft, or an AI's JSON in Phase D).
 * Rejected as a whole: not an object, or an unknown `type`. Otherwise each invalid field is dropped
 * (reported in `dropped`) and the rest kept. `now` bounds the years (≤ next year). A contradictory
 * year range (from > to) drops both ends rather than guessing.
 */
export function validateIntent(raw: unknown, source: IntentSource, now: number): IntentCheck {
  if (!raw || typeof raw !== 'object' || raw instanceof Array) { return { ok: false, reason: 'not-an-object' }; }
  const r = raw as Record<string, unknown>;
  const type = r.type === undefined ? 'any' : oneOf(r.type, INTENT_TYPES);
  if (!type) { return { ok: false, reason: 'type' }; }
  const dropped: string[] = [];
  const present = function (name: string): boolean { return r[name] !== undefined && r[name] !== null; };
  const maxYear = new Date(now).getFullYear() + 1;
  const out = emptyIntent(source, typeof r.query === 'string' ? r.query : '');
  out.type = type;

  out.genres = list(r.genres, INTENT_LIMITS.genres, function (v) { return oneOf(v, INTENT_GENRES); });
  if (present('genres') && !out.genres.length) { dropped.push('genres'); }
  out.countries = list(r.countries, INTENT_LIMITS.countries, function (v) { return typeof v === 'string' ? oneOf(v.toUpperCase(), INTENT_COUNTRIES) : null; });
  if (present('countries') && !out.countries.length) { dropped.push('countries'); }
  out.languages = list(r.languages, INTENT_LIMITS.languages, function (v) { return typeof v === 'string' ? oneOf(v.toLowerCase(), INTENT_LANGUAGES) : null; });
  if (present('languages') && !out.languages.length) { dropped.push('languages'); }

  let yf = year(r.yearFrom, maxYear);
  let yt = year(r.yearTo, maxYear);
  if (present('yearFrom') && yf === null) { dropped.push('yearFrom'); }
  if (present('yearTo') && yt === null) { dropped.push('yearTo'); }
  if (yf !== null && yt !== null && yf > yt) { dropped.push('yearRange'); yf = null; yt = null; }
  out.yearFrom = yf;
  out.yearTo = yt;

  const mr = r.minRating;
  out.minRating = typeof mr === 'number' && mr >= 0 && mr <= 10 ? Math.round(mr * 10) / 10 : null;
  if (present('minRating') && out.minRating === null) { dropped.push('minRating'); }

  if (present('words') && !(r.words instanceof Array)) { dropped.push('words'); }
  out.words = list(r.words, INTENT_LIMITS.words, function (v) { return cleanText(v, INTENT_LIMITS.wordChars, true); });
  out.people = list(r.people, INTENT_LIMITS.people, function (v) { return cleanText(v, INTENT_LIMITS.nameChars, false); });
  out.titles = list(r.titles, INTENT_LIMITS.titles, function (v) { return cleanText(v, INTENT_LIMITS.titleChars, false); });

  out.timeframe = oneOf(r.timeframe, INTENT_TIMEFRAMES);
  if (present('timeframe') && out.timeframe === null) { dropped.push('timeframe'); }
  const sort = oneOf(r.sort, INTENT_SORTS);
  if (present('sort') && sort === null) { dropped.push('sort'); }
  out.sort = sort || 'relevance';

  for (const k in r) {
    if (Object.prototype.hasOwnProperty.call(r, k) && KNOWN_FIELDS.indexOf(k) < 0) { dropped.push(k); } // unknown field: never copied
  }
  return { ok: true, intent: out, dropped: dropped };
}

/** True when the intent asks for more than a plain title search (Phase C decides the query plan). */
export function hasFilters(i: SearchIntent): boolean {
  return i.type !== 'any' || i.genres.length > 0 || i.countries.length > 0 || i.languages.length > 0 || i.yearFrom !== null ||
    i.yearTo !== null || i.minRating !== null || i.people.length > 0 || i.titles.length > 0 || i.timeframe !== null || i.sort !== 'relevance';
}
