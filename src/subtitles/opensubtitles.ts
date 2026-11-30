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

interface Row { id: number; lang: string; hi: boolean; forced: boolean; fps: number | null; release: string; dl: number; trusted: boolean; ai: boolean }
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

type Got<T> = { ok: true; value: T } | { ok: false; error: ProviderError };

export function createOpenSubtitlesProvider(d: OpenSubtitlesDeps): SubtitleProvider {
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

  return {
    id: OPENSUBTITLES_ID,
    languages: function () { return []; },
    formats: function (): SubtitleFormat[] { return ['srt', 'webvtt']; },
    status: function () { return { available: st.available, quotaRemaining: st.quotaRemaining, resetAt: st.resetAt, lastError: st.lastError }; },
    search: function (q: SubtitleQuery): Pending<SearchOutcome> {
      let path = '/v1/subs/search?type=' + q.kind;
      if (q.tmdbId) { path += '&tmdb=' + q.tmdbId; } else if (q.title) { path += '&q=' + encodeURIComponent(q.title) + (q.year ? '&year=' + q.year : ''); }
      if (q.kind === 'episode') { path += '&season=' + q.season + '&episode=' + q.episode; }
      path += '&lang=' + q.languages.join(',') + '&iid=' + d.installId();
      const p = get(path, SEARCH_TIMEOUT_MS, 200000, function (body) {
        const rows = body.rows;
        if (!(rows instanceof Array)) { return null; }
        const by = body.by === 'id' ? 'id' : 'query';
        const out: SubtitleCandidate[] = [];
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (!isRow(r)) { continue; }
          out.push({
            provider: OPENSUBTITLES_ID, id: String(r.id), language: r.lang, format: 'srt', forced: r.forced === true, hearingImpaired: r.hi === true,
            releaseName: r.release, fps: typeof r.fps === 'number' && r.fps > 0 ? r.fps : null, hashMatch: false, downloads: r.dl > 0 ? r.dl : 0,
            confidence: confidenceOf(r, by), aiTranslated: r.ai === true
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
