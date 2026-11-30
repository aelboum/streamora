// AI-09-D: natural-language search through the AI ('search' task). The user's own request (and the
// UI language) is the only content sent; the system text fixes the answer format and the closed
// value lists. The answer is a JSON SearchIntent, checked by validateIntent (search-intent.ts) and
// then run locally by the planner against the stored catalogue — the AI never sees the catalogue,
// playlists, accounts or credentials, and titles it suggests are shown only when they exist locally.
// Every failure (AI off, no key, quota, timeout, bad JSON) comes back as a code; the screen then
// keeps the ordinary search.
import type { AiCallOptions } from '../ai/ai-manager.ts';
import type { AiErrorCode, AiTask, AiTextRequest, AiTextResult } from '../ai/types.ts';
import type { SearchIntent } from './search-intent.ts';
import {
  cleanQuery, INTENT_COUNTRIES, INTENT_GENRES, INTENT_LANGUAGES, INTENT_LIMITS, INTENT_SORTS, INTENT_TIMEFRAMES,
  INTENT_TYPES, validateIntent
} from './search-intent.ts';
import { searchKey } from './search-text.ts';

export const AI_SEARCH_CACHE = 'nl-search';
export const AI_SEARCH_TTL_MS = 30 * 24 * 3600000;
/** The AI answer must arrive within this time; the request is then dropped (late answers ignored). */
export const AI_SEARCH_TIMEOUT_MS = 8000;
export const AI_SEARCH_MAX_TOKENS = 400;

export interface AiSearchAi {
  manager: { runTask(task: AiTask, req: AiTextRequest, opts?: AiCallOptions): Promise<AiTextResult> };
}

export type AiSearchResult =
  | { ok: true; intent: SearchIntent; dropped: string[]; cached: boolean }
  | { ok: false; code: AiErrorCode | 'bad-answer' | 'empty' | 'unknown' };

/** Failures that mean "AI search is not set up" rather than "this request failed". */
export const AI_SEARCH_SETUP: string[] = ['disabled', 'no-consent', 'no-credentials', 'no-key-store', 'no-route', 'not-configured'];

const LANGUAGE: Record<string, string> = { en: 'English', nl: 'Dutch', fr: 'French', es: 'Spanish', de: 'German' };

/** The fixed instructions (no user data): answer format and the closed value lists. */
export function aiSearchSystem(): string {
  return [
    'You turn a TV viewer\'s search request into a JSON search filter for their own IPTV catalogue.',
    'Answer with one JSON object only, no other text. All fields are optional:',
    '{"type": one of ' + INTENT_TYPES.join('|') + ',',
    ' "genres": up to ' + INTENT_LIMITS.genres + ' of ' + INTENT_GENRES.join('|') + ',',
    ' "countries": up to ' + INTENT_LIMITS.countries + ' ISO codes of ' + INTENT_COUNTRIES.join('|') + ' (country of origin),',
    ' "languages": up to ' + INTENT_LIMITS.languages + ' of ' + INTENT_LANGUAGES.join('|') + ',',
    ' "yearFrom": number, "yearTo": number, "minRating": number 0-10,',
    ' "words": up to ' + INTENT_LIMITS.words + ' lower-case words the user says are IN the title itself (usually empty; never genre words, "film", "movie", "series" or names of people),',
    ' "people": up to ' + INTENT_LIMITS.people + ' actor or director names mentioned,',
    ' "titles": up to ' + INTENT_LIMITS.titles + ' well-known film or series titles that answer a question about a person, franchise or "films like X": for a person always list their best-known titles; give the original title and, when different, the English or French release title as a separate entry (no year),',
    ' "timeframe": one of ' + INTENT_TIMEFRAMES.join('|') + ' (only for what is on TV),',
    ' "sort": one of ' + INTENT_SORTS.join('|') + '}.',
    'Use only values from the lists. Leave out what the request does not say. Do not invent titles for a',
    'plain genre or year request; use "titles" only for people, franchises or similar-title questions.',
    'When the request describes people or content the lists cannot express (for example "with Moroccan actors",',
    '"by female directors", "about football"), also fill "titles" with up to 10 well-known matching titles,',
    'and keep the filters the lists can express.',
    'Examples: "french comedies after 2015" -> {"type":"movie","genres":["comedy"],"countries":["FR"],"yearFrom":2016};',
    '"films with Omar Sy" -> {"type":"movie","people":["Omar Sy"],"titles":["Intouchables","The Intouchables","Lupin","Jurassic World"]};',
    '"dutch movies with moroccan actors" -> {"type":"movie","countries":["NL"],"titles":["Shouf Shouf Habibi!","Rabat","Layla M.","Mocro Maffia"]}.',
    'The request may be in any language. It may come from the TV\'s speech recognition, which can mishear',
    'words or write names phonetically (for example "film avic omarsi" means "films avec Omar Sy"):',
    'work out the intended request and use the correctly spelled names and titles.'
  ].join('\n');
}

// Small words a provider title may leave out or write differently ("The Intouchables" / "Intouchables").
const TITLE_STOP: Record<string, boolean> = {};
('the a an of and le la les l un une des de du d et el los las y del il lo gli i e der die das den dem ein eine und het een van en')
  .split(' ').forEach(function (w) { TITLE_STOP[w] = true; });

/** Lenient title words: folded, punctuation and small words dropped (also used for Wikidata titles). */
export function titleWords(s: string): string {
  const words = searchKey(s).replace(/[^a-z0-9؀-ۿ]+/g, ' ').split(' ');
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w && !TITLE_STOP[w] && (w.length > 1 || /\d/.test(w))) { out.push(w); }
  }
  return out.join(' ');
}

/**
 * Search queries for titles the AI suggested, lenient: accents, punctuation and small words do not
 * have to match, and the main title alone ("Lupin" for "Lupin: Dans l'ombre d'Arsène") is tried too.
 * Every word of a query must still be in the catalogue name (searchMany), so nothing loose matches.
 */
export function titleQueries(titles: string[]): string[] {
  const out: string[] = [];
  function add(q: string): void { if (q && out.indexOf(q) < 0) { out.push(q); } }
  for (let i = 0; i < titles.length; i++) {
    const full = titleWords(titles[i]);
    add(full);
    const cut = titles[i].split(/\s*[:–—(]\s*|\s+-\s+/)[0];
    if (cut && cut !== titles[i]) { add(titleWords(cut)); }
  }
  return out;
}

/**
 * Strict check for an AI-suggested title: the catalogue name (same lenient words) must start with
 * the title query, or with one short tag (≤ 3 letters, "NL - Rabat", "4K Rabat") followed by it.
 * "layla" matches "Layla M." but not "Kiss Me Layla"; "rabat" matches "NL - Rabat (2011)".
 */
export function titleStartsWith(name: string, query: string): boolean {
  if (!query) { return false; }
  const n = titleWords(name);
  if (n === query || n.indexOf(query + ' ') === 0) { return true; }
  const sp = n.indexOf(' ');
  if (sp > 0 && sp <= 3) {
    const rest = n.substring(sp + 1);
    return rest === query || rest.indexOf(query + ' ') === 0;
  }
  return false;
}

/** The request for the 'search' task: the cleaned user text and the UI language, nothing else. */
export function aiSearchRequest(query: string, lang: string): AiTextRequest {
  const q = cleanQuery(query);
  return {
    system: aiSearchSystem(),
    prompt: 'UI language: ' + (LANGUAGE[lang] || 'English') + '\nRequest: ' + q,
    json: true,
    temperature: 0,
    maxOutputTokens: AI_SEARCH_MAX_TOKENS
  };
}

/** Parses and checks the AI text; the user's own query is kept as the intent's query. */
export function parseAiSearchAnswer(text: string, query: string, now: number): AiSearchResult {
  let raw: unknown;
  try {
    // Some models wrap JSON in a ```json fence even in JSON mode.
    raw = JSON.parse(String(text).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''));
  } catch (e) {
    return { ok: false, code: 'bad-answer' };
  }
  const v = validateIntent(raw, 'ai', now);
  if (!v.ok) { return { ok: false, code: 'bad-answer' }; }
  const intent = v.intent;
  intent.query = cleanQuery(query);
  return { ok: true, intent: intent, dropped: v.dropped, cached: false };
}

/**
 * Asks the AI. Never rejects. Answers after `timeoutMs` are ignored. Cached per (normalised request,
 * language) for 30 days by the AI manager.
 */
export function askAiSearch(ai: AiSearchAi, query: string, lang: string, now: number,
  timers: { setTimer: (fn: () => void, ms: number) => unknown; clearTimer: (h: unknown) => void },
  timeoutMs?: number): Promise<AiSearchResult> {
  const q = cleanQuery(query);
  if (!q) { return Promise.resolve({ ok: false, code: 'empty' }); }
  // The cache key uses the normalised request, so "Comédies  2020" and "comedies 2020" share it.
  const req = aiSearchRequest(searchKey(q), lang);
  return new Promise<AiSearchResult>(function (resolve) {
    let done = false;
    const timer = timers.setTimer(function () {
      if (done) { return; }
      done = true;
      resolve({ ok: false, code: 'timeout' });
    }, typeof timeoutMs === 'number' ? timeoutMs : AI_SEARCH_TIMEOUT_MS);
    function finish(r: AiSearchResult): void {
      if (done) { return; }
      done = true;
      timers.clearTimer(timer);
      resolve(r);
    }
    let call: Promise<AiTextResult>;
    try {
      call = ai.manager.runTask('search', req, { cache: AI_SEARCH_CACHE, ttlMs: AI_SEARCH_TTL_MS });
    } catch (e) {
      finish({ ok: false, code: 'unknown' });
      return;
    }
    call.then(function (res) {
      if (!res.ok) { finish({ ok: false, code: res.code }); return; }
      const p = parseAiSearchAnswer(res.text, q, now);
      if (p.ok) { p.cached = !!res.cached; }
      finish(p);
    }, function () { finish({ ok: false, code: 'unknown' }); });
  });
}
