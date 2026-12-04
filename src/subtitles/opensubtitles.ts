// Universal Subtitle Engine, S3: OpenSubtitles on the TV, through the relay Worker
// (relay/src/subs.js). Implements the S1 SubtitleProvider interface.
//
// The TV never contacts OpenSubtitles and never holds its key. It asks the relay
// (https://pair.elitestreamplayer.com, a host Tizen 3.0 already trusts) with public identifiers only:
// TMDB id, season and episode (or a cleaned title and year when the provider states no id),
// ISO 639-1 languages and an anonymous installation id. Never an IPTV URL, name or password.
//
// Limits are the Worker's: it answers every refusal with a reason ({error, retryAt}). The adapter
// turns those into ProviderError / ProviderStatus, so searchAll() (providers.ts) skips the provider
// until its reset time. Nothing is retried automatically, and every download is the viewer's own
// choice (OK on one row): no request costs quota that the viewer did not ask for.
import type { HttpClient } from '../api/http-client.ts';
import type { KeyValueStore } from '../storage/kv-store.ts';
import type {
  DownloadOutcome, Pending, ProviderError, ProviderErrorKind, ProviderStatus, SearchOutcome, SubtitleCandidate, SubtitleFormat,
  SubtitleProvider, SubtitleQuery
} from './types.ts';

export const OPENSUBTITLES_ID = 'opensubtitles';
/** Shown in the subtitle menu next to each result (the source is always named). */
export const OPENSUBTITLES_NAME = 'OpenSubtitles';
export const SEARCH_TIMEOUT_MS = 30000;
/** A download may wait for the Worker's request slots and two provider calls. */
export const DOWNLOAD_TIMEOUT_MS = 60000;
export const MAX_DOWNLOAD_CHARS = 2500000;
const IID_KEY = 'subs.iid';
const IID_RE = /^[A-Za-z0-9_-]{22}$/;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** The playing title, as far as the subtitle search needs it (no stream data). */
export interface OnlineTitle {
  kind: 'movie' | 'episode';
  tmdbId: number | null;
  title: string;
  year: number | null;
  season?: number;
  episode?: number;
}

/**
 * Anonymous installation id (22 base64url characters), made once and kept in the key-value store.
 * It identifies nothing but this installation; the Worker uses it only for per-viewer limits.
 */
export function installId(kv: KeyValueStore, random?: (n: number) => number[]): string {
  const cur = kv.get<string>(IID_KEY, function (x): x is string { return typeof x === 'string' && IID_RE.test(x); }, '');
  if (cur) { return cur; }
  const bytes = random ? random(22) : defaultRandom(22);
  let s = '';
  for (let i = 0; i < 22; i++) { s += B64.charAt((bytes[i] || 0) & 63); }
  kv.set(IID_KEY, s);
  return s;
}

function defaultRandom(n: number): number[] {
  const out: number[] = [];
  const g = typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function' ? crypto : null;
  if (g) {
    const a = new Uint8Array(n);
    g.getRandomValues(a);
    for (let i = 0; i < n; i++) { out.push(a[i]); }
    return out;
  }
  // Not a secret, only a throttling key: a weaker source is acceptable where WebCrypto is missing.
  for (let i = 0; i < n; i++) { out.push(Math.floor(Math.random() * 256)); }
  return out;
}

/**
 * A catalogue name cleaned for a title search: provider tags ("EN - ", "|NL| ", "[4K]"), a year in
 * brackets and quality words removed; only letters, digits and simple punctuation kept. '' = unusable.
 */
export function searchTitle(name: string): string {
  let s = String(name || '');
  s = s.replace(/^\s*(\|[^|]{1,12}\||\[[^\]]{1,12}\]|[A-Za-z]{2,4}\s*[-:|])\s*/, '');
  s = s.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ');
  s = s.replace(/\(\s*(19|20)\d\d\s*\)/g, ' ');
  s = s.replace(/\b(4k|uhd|fhd|hd|sd|1080p|720p|2160p|hevc|x264|x265|multi|vostfr|subbed|dubbed)\b/gi, ' ');
  s = s.replace(/[^0-9A-Za-zÀ-ɏͰ-ϿЀ-ӿ .,'&:!?()-]/g, ' ');
  s = s.replace(/\s+/g, ' ').replace(/^[\s.,:-]+|[\s.,:-]+$/g, '');
  return s.length >= 2 ? s.slice(0, 100) : '';
}

/** The query for a title in the wanted languages (ISO 639-1, most preferred first, at most 3). */
export function onlineQuery(t: OnlineTitle, languages: string[]): SubtitleQuery | null {
  const langs: string[] = [];
  for (let i = 0; i < languages.length && langs.length < 3; i++) {
    const l = String(languages[i] || '').toLowerCase();
    if (/^[a-z]{2}$/.test(l) && langs.indexOf(l) < 0) { langs.push(l); }
  }
  if (!langs.length) { return null; }
  if (t.kind === 'episode' && !(typeof t.season === 'number' && t.season >= 0 && typeof t.episode === 'number' && t.episode >= 1)) { return null; }
  const q: SubtitleQuery = { kind: t.kind, languages: langs };
  if (t.tmdbId && t.tmdbId > 0) {
    q.tmdbId = t.tmdbId;
  } else {
    const title = searchTitle(t.title);
    if (!title) { return null; }
    q.title = title;
    if (t.year && t.year >= 1900 && t.year <= 2100) { q.year = t.year; }
  }
  if (t.kind === 'episode') { q.season = t.season; q.episode = t.episode; }
  return q;
}

/** The film a result belongs to (relay featureOf); null when the provider states none. */
export interface Film { title: string; year: number | null; tmdb: number | null; season: number | null; episode: number | null }
interface Row {
  id: number; lang: string; hi: boolean; forced: boolean; fps: number | null; release: string; dl: number; trusted: boolean; ai: boolean;
  hash?: boolean; film?: Film | null;
}

/** Exact file match (same movie hash, and the film agrees): ranked first within its language. */
export const EXACT_CONFIDENCE = 95;

const ARTICLES: Record<string, boolean> = { the: true, a: true, an: true, de: true, het: true, een: true, le: true, la: true, les: true, el: true, los: true, las: true, der: true, die: true, das: true };
const FOLD: Record<string, string> = {
  'à': 'a', 'á': 'a', 'â': 'a', 'ã': 'a', 'ä': 'a', 'å': 'a', 'æ': 'ae', 'ç': 'c', 'è': 'e', 'é': 'e', 'ê': 'e', 'ë': 'e', 'ì': 'i', 'í': 'i', 'î': 'i', 'ï': 'i',
  'ñ': 'n', 'ò': 'o', 'ó': 'o', 'ô': 'o', 'õ': 'o', 'ö': 'o', 'ø': 'o', 'ù': 'u', 'ú': 'u', 'û': 'u', 'ü': 'u', 'ý': 'y', 'ÿ': 'y', 'ß': 'ss', 'œ': 'oe'
};

/** Title words: lower case, accents folded, punctuation dropped, articles left out. */
export function titleWords(s: string): string[] {
  const low = String(s || '').toLowerCase().replace(/[àáâãäåæçèéêëìíîïñòóôõöøùúûüýÿßœ]/g, function (c) { return FOLD[c] || c; });
  const parts = low.replace(/&/g, ' and ').replace(/[^a-z0-9Ͱ-ϿЀ-ӿ]+/g, ' ').split(' ');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) { if (parts[i] && !ARTICLES[parts[i]]) { out.push(parts[i]); } }
  return out;
}

/** Same film title: every word of the shorter title is in the longer one, which has at most 2 more. */
/**
 * Uploader text (release names, film titles) as the TV fonts can show it (2026-12-04: SubDL's
 * "[𝐜𝐅𝐩𝐑] 𝐓𝐇𝐄 𝐆𝐇𝐎𝐒𝐓 𝐀𝐍𝐃 𝐓𝐇𝐄 𝐆𝐔𝐍" showed as "????"). Styled letters and digits (mathematical
 * alphanumerics U+1D400–U+1D7FF, full-width forms) become plain ones; other characters outside the
 * basic plane (emoji) and control characters are dropped; spaces collapsed.
 */
export function displayText(s: string, max: number): string {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      i++;
      if (lo < 0xdc00 || lo > 0xdfff) { continue; }
      const cp = (c - 0xd800) * 0x400 + (lo - 0xdc00) + 0x10000;
      if (cp >= 0x1d400 && cp < 0x1d400 + 13 * 52) {
        const k = (cp - 0x1d400) % 52;
        out.push(String.fromCharCode(k < 26 ? 65 + k : 97 + k - 26));
      } else if (cp >= 0x1d7ce && cp <= 0x1d7ff) {
        out.push(String.fromCharCode(48 + (cp - 0x1d7ce) % 10));
      }
      continue;
    }
    if (c >= 0xd800 && c <= 0xdfff) { continue; }
    if (c >= 0xff01 && c <= 0xff5e) { out.push(String.fromCharCode(c - 0xfee0)); continue; }
    if (c < 0x20 || (c >= 0x7f && c < 0xa0) || (c >= 0xfe00 && c <= 0xfe0f) || c === 0x200d) { out.push(c < 0x20 ? ' ' : ''); continue; }
    out.push(s.charAt(i));
  }
  return out.join('').replace(/\s+/g, ' ').replace(/^ | $/g, '').slice(0, max);
}

export function sameTitle(a: string, b: string): boolean {
  const wa = titleWords(a);
  const wb = titleWords(b);
  if (!wa.length || !wb.length) { return true; }
  const short = wa.length <= wb.length ? wa : wb;
  const long = wa.length <= wb.length ? wb : wa;
  if (long.length - short.length > 2) { return false; }
  for (let i = 0; i < short.length; i++) { if (long.indexOf(short[i]) < 0) { return false; } }
  return true;
}

/**
 * Matching evidence of a result that passed filmMatches: 'id' only when the provider states the same
 * TMDB film (for episodes: the series id and the same season and episode); 'title' when the title (and
 * year, if both state one) agree; 'unknown' when the provider states no film.
 */
export function identityOf(f: Film | null | undefined, q: SubtitleQuery, hashRow?: boolean): 'id' | 'title-exact' | 'title' | 'unknown' {
  if (q.tmdbId) {
    if (f && f.tmdb === q.tmdbId) {
      if (q.kind !== 'episode') { return 'id'; }
      return f.season === q.season && f.episode === q.episode ? 'id' : 'title';
    }
    // 2026-12-01 ("The Share", 2026): OpenSubtitles often has not linked a new film to its TMDB id
    // yet, so its results state no id of their own. In an id search they are there BECAUSE the
    // provider matched our id, so they are the right film. Not so for a fingerprint result: the
    // fingerprint is searched alongside and can match any film.
    if ((!f || !f.tmdb) && !hashRow) {
      if (q.kind !== 'episode' || !f) { return 'id'; }
      const seOk = (f.season === null || f.season === q.season) && (f.episode === null || f.episode === q.episode);
      return seOk ? 'id' : 'unknown';
    }
    return 'unknown';
  }
  if (!f) { return 'unknown'; }
  if (!f.title || !q.title) { return 'unknown'; }
  if (q.kind === 'episode' && !(f.season === q.season && f.episode === q.episode)) { return 'unknown'; }
  // 2026-12-01 ("The Snare", no TMDB id from the IPTV provider): the very same title (all words, not
  // a part of it) and a stated year within ±1 is strong evidence. Whether it is the ONLY such film
  // in the answer is checked by the online controller (bestCandidate).
  // A year OpenSubtitles does not know counts as agreeing ("Way of the Warrior Kid": no year there);
  // a stated year must be within ±1 of ours.
  const yearOk = !f.year || (!!q.year && Math.abs(f.year - q.year) <= 1);
  if (yearOk && titleWords(f.title).join(' ') === titleWords(q.title).join(' ')) { return 'title-exact'; }
  return 'title';
}

/**
 * Whether a result belongs to the searched film. By TMDB id: the film's id (series id for episodes)
 * and season / episode must agree when stated. By title: the year within ±1 and the same title.
 * Nothing stated by the provider = kept (never guessed away).
 */
export function filmMatches(f: Film | null | undefined, q: SubtitleQuery): boolean {
  if (!f) { return true; }
  if (q.kind === 'episode') {
    if (f.season !== null && typeof q.season === 'number' && f.season !== q.season) { return false; }
    if (f.episode !== null && typeof q.episode === 'number' && f.episode !== q.episode) { return false; }
  }
  if (q.tmdbId) { return !(f.tmdb && f.tmdb !== q.tmdbId); }
  if (q.year && f.year && Math.abs(f.year - q.year) > 1) { return false; }
  return !(q.title && f.title && !sameTitle(f.title, q.title));
}
interface Quota { remaining: number; resetAt: number }

function isQuota(x: unknown): x is Quota {
  const q = x as Quota;
  return !!q && typeof q === 'object' && typeof q.remaining === 'number' && typeof q.resetAt === 'number';
}

function isRow(x: unknown): x is Row {
  const r = x as Row;
  return !!r && typeof r === 'object' && typeof r.id === 'number' && r.id > 0 && typeof r.lang === 'string' && /^[a-z]{2}(-[a-z]{2})?$/.test(r.lang) &&
    typeof r.release === 'string' && typeof r.dl === 'number';
}

/** Match confidence (internal ranking, never shown as "exact"): by TMDB id 60, by title 30 (audit §4). */
export function confidenceOf(r: { trusted: boolean; ai: boolean }, by: string): number {
  let c = by === 'id' ? 60 : 30;
  if (r.trusted) { c += 5; }
  if (r.ai) { c -= 15; }
  return Math.max(0, Math.min(89, c));
}

const ERRORS: Record<string, ProviderErrorKind> = {
  'quota': 'quota', 'viewer-limit': 'quota', 'rate-limited': 'rate-limited', 'throttled': 'rate-limited', 'unavailable': 'unavailable',
  'auth': 'auth', 'not-found': 'not-found', 'invalid': 'invalid', 'expired': 'not-found', 'provider': 'unavailable', 'transfer': 'network'
};

export interface OpenSubtitlesDeps {
  http: HttpClient;
  /** https origin of the relay Worker (AI_PAIRING_URL). */
  base: string;
  installId: () => string;
  now: () => number;
}

export type Got<T> = { ok: true; value: T } | { ok: false; error: ProviderError };

export interface RelayCaller {
  st: ProviderStatus;
  fail(e: ProviderError): Got<never>;
  get<T>(path: string, timeoutMs: number, maxChars: number, parse: (body: Record<string, unknown>) => T | null): { result: Promise<Got<T>>; cancel(): void };
}

/**
 * GET on the relay's subtitle routes ({v:1, …} answers; a refusal carries `error`), with the status
 * the aggregator reads. Shared by every source the relay serves (OpenSubtitles, SubDL).
 */
export function createRelayCaller(d: { http: HttpClient; base: string; now: () => number }): RelayCaller {
  const host = d.base.replace(/^https:\/\//, '').replace(/\/.*$/, '');
  const st: ProviderStatus = { available: d.base.indexOf('https://') === 0, quotaRemaining: null, resetAt: null, lastError: null };

  function note(body: Record<string, unknown>): void {
    const q = body.quota;
    if (isQuota(q)) { st.quotaRemaining = q.remaining; st.resetAt = q.resetAt; }
  }

  /** The Worker's refusal → ProviderError (and the status the aggregator reads). */
  function refusal(body: Record<string, unknown>): ProviderError {
    const code = typeof body.error === 'string' ? body.error : 'provider';
    const kind = ERRORS[code] || 'unavailable';
    const e: ProviderError = { kind: kind, message: code };
    if (typeof body.retryAt === 'number' && body.retryAt > d.now()) { e.retryAt = body.retryAt; }
    if (code === 'quota') { st.quotaRemaining = 0; if (e.retryAt) { st.resetAt = e.retryAt; } }
    // A missing or refused key is not fixed by trying again this session.
    if (code === 'unavailable' || code === 'auth') { st.available = false; }
    st.lastError = e;
    return e;
  }

  function fail(e: ProviderError): Got<never> { st.lastError = e; return { ok: false, error: e }; }

  function get<T>(path: string, timeoutMs: number, maxChars: number, parse: (body: Record<string, unknown>) => T | null): { result: Promise<Got<T>>; cancel(): void } {
    // The installation id looks like an opaque token to the redactor (utils/redact.ts), so the URL
    // counts as credential-bearing: it may only be answered by the relay itself (no redirect away)
    // and is redacted in logs.
    const h = d.http.request<unknown>({
      url: d.base + path, policy: { kind: 'strict', allowedHosts: [host] }, responseType: 'json', timeoutMs: timeoutMs, maxChars: maxChars,
      credentialOrigin: d.base
    });
    const result = h.result.then(function (r): Got<T> {
      if (!r.ok) {
        // 404: the relay has no subtitle routes (an older Worker): unavailable for this session.
        if (r.error.kind === 'http' && r.error.status === 404) { st.available = false; return fail({ kind: 'unavailable', message: 'no-route' }); }
        return fail({ kind: r.error.kind === 'timeout' ? 'timeout' : r.error.kind === 'http' && r.error.status === 400 ? 'invalid' : 'network', message: r.error.kind });
      }
      const body = r.data && typeof r.data === 'object' ? r.data as Record<string, unknown> : null;
      if (!body || body.v !== 1) { return fail({ kind: 'invalid', message: 'answer' }); }
      note(body);
      if (typeof body.error === 'string') { return { ok: false, error: refusal(body) }; }
      const v = parse(body);
      if (v === null) { return fail({ kind: 'invalid', message: 'answer' }); }
      st.lastError = null;
      return { ok: true, value: v };
    }, function (): Got<T> {
      return fail({ kind: 'network', message: 'failed' });
    });
    return { result: result, cancel: function () { h.abort(); } };
  }

  return { st: st, fail: fail, get: get };
}

export function createOpenSubtitlesProvider(d: OpenSubtitlesDeps): SubtitleProvider {
  const relay = createRelayCaller(d);
  const st = relay.st;
  const get = relay.get;
  return {
    id: OPENSUBTITLES_ID,
    languages: function () { return []; },
    formats: function (): SubtitleFormat[] { return ['srt', 'webvtt']; },
    status: function () { return { available: st.available, quotaRemaining: st.quotaRemaining, resetAt: st.resetAt, lastError: st.lastError }; },
    search: function (q: SubtitleQuery): Pending<SearchOutcome> {
      let path = '/v1/subs/search?type=' + q.kind;
      // A title search is sent WITHOUT the year: OpenSubtitles' year filter drops films whose year it
      // does not know (2026-12-01: "Way of the Warrior Kid", year unknown there). The year is checked
      // here instead (filmMatches: ±1 when both state one), so no extra request is needed.
      if (q.tmdbId) { path += '&tmdb=' + q.tmdbId; } else if (q.title) { path += '&q=' + encodeURIComponent(q.title); }
      if (q.kind === 'episode') { path += '&season=' + q.season + '&episode=' + q.episode; }
      if (q.movieHash && /^[0-9a-f]{16}$/.test(q.movieHash)) { path += '&hash=' + q.movieHash; }
      path += '&lang=' + q.languages.join(',') + '&iid=' + d.installId();
      const p = get(path, SEARCH_TIMEOUT_MS, 200000, function (body) {
        const rows = body.rows;
        if (!(rows instanceof Array)) { return null; }
        const by = body.by === 'id' ? 'id' : 'query';
        const out: SubtitleCandidate[] = [];
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (!isRow(r)) { continue; }
          const film = r.film && typeof r.film === 'object' ? r.film : null;
          // A result for another film is left out (title searches mix films; a fingerprint can collide).
          if (!filmMatches(film, q)) { continue; }
          const exact = r.hash === true && !!q.movieHash;
          out.push({
            provider: OPENSUBTITLES_ID, id: String(r.id), language: r.lang, format: 'srt', forced: r.forced === true, hearingImpaired: r.hi === true,
            releaseName: displayText(r.release, 120), fps: typeof r.fps === 'number' && r.fps > 0 ? r.fps : null, hashMatch: exact, downloads: r.dl > 0 ? r.dl : 0,
            confidence: exact ? EXACT_CONFIDENCE : confidenceOf(r, by), aiTranslated: r.ai === true,
            featureTitle: film && film.title ? displayText(film.title, 120) : '', featureYear: film ? film.year : null,
            identity: identityOf(film, q, r.hash === true), trusted: r.trusted === true
          });
        }
        // The preferred language first (all of it, before the alternatives), then match confidence,
        // then the most downloaded.
        const order = q.languages;
        out.sort(function (a, b) {
          const la = order.indexOf(a.language.split('-')[0]);
          const lb = order.indexOf(b.language.split('-')[0]);
          return (la < 0 ? 99 : la) - (lb < 0 ? 99 : lb) || b.confidence - a.confidence || b.downloads - a.downloads;
        });
        return out;
      });
      return {
        result: p.result.then(function (r): SearchOutcome { return r.ok ? { ok: true, candidates: r.value } : { ok: false, error: r.error }; }),
        cancel: p.cancel
      };
    },
    download: function (c: SubtitleCandidate): Pending<DownloadOutcome> {
      if (!/^\d{1,9}$/.test(c.id)) {
        return { result: Promise.resolve<DownloadOutcome>({ ok: false, error: { kind: 'invalid', message: 'id' } }), cancel: function () { /* nothing */ } };
      }
      const p = get('/v1/subs/download?file=' + c.id + '&iid=' + d.installId(), DOWNLOAD_TIMEOUT_MS, MAX_DOWNLOAD_CHARS, function (body) {
        const f = body.format;
        const text = body.text;
        if ((f !== 'srt' && f !== 'webvtt') || typeof text !== 'string' || !text) { return null; }
        return { format: f as SubtitleFormat, text: text };
      });
      return {
        result: p.result.then(function (r): DownloadOutcome { return r.ok ? { ok: true, text: r.value.text, format: r.value.format } : { ok: false, error: r.error }; }),
        cancel: p.cancel
      };
    }
  };
}
