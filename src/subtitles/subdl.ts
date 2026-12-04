// SubDL as a second online subtitle source (owner decisions 2026-12-04, docs/SUBDL-AUDIT.md).
// Implements the S1 SubtitleProvider interface.
//
// Search the same way as OpenSubtitles: the TV asks the relay Worker (/v1/subs/subdl/search),
// which holds the SubDL key as a Worker secret. The file comes straight from dl.subdl.com (see
// SUBDL_DL). The TV sends only public identifiers (TMDB id, or a cleaned title and year; season, episode), languages and the anonymous
// installation id. The relay rebuilds SubDL's answer without any key; only file ids reach the TV.
//
// Terms: SubDL allows one shared key for a commercial app only with a paid plan. The owner uses it
// alone for now and takes a plan before other viewers get this build (docs/SUBDL-AUDIT.md).
import type { HttpClient } from '../api/http-client.ts';
import type {
  DownloadOutcome, Pending, ProviderError, SearchOutcome, SubtitleCandidate, SubtitleFormat, SubtitleProvider, SubtitleQuery
} from './types.ts';
import { sameTitle, titleWords, displayText, createRelayCaller, SEARCH_TIMEOUT_MS, DOWNLOAD_TIMEOUT_MS, MAX_DOWNLOAD_CHARS } from './opensubtitles.ts';
import { utf8Decode } from '../content/text.ts';

export const SUBDL_ID = 'subdl';
/** Shown in the subtitle menu next to each result. */
export const SUBDL_NAME = 'SubDL';
/** Confidence as for OpenSubtitles (confidenceOf): by TMDB id 60, by title 30. */
const ID_CONFIDENCE = 60;
const TITLE_CONFIDENCE = 30;
const FILE_ID_RE = /^[A-Za-z0-9]{4,40}$/;
/**
 * Downloads come straight from SubDL's file host, without a key (owner, 2026-12-04, "tv downloaden").
 * On the free plan SubDL allows 300 anonymous downloads a day per IP. Through the relay that limit is
 * shared with every other Worker on Cloudflare's address (the first live try got HTTP 429 until
 * midnight UTC), so each household downloads with its own address. Same certificate chain as the
 * relay (GTS Root R4 / GlobalSign Root CA). The relay route /v1/subs/subdl/download stays for a paid
 * plan (keyed downloads).
 */
export const SUBDL_DL = 'https://dl.subdl.com';

// ---------------------------------------------------------------- answers

interface SdFilm { name?: unknown; year?: unknown; tmdb_id?: unknown }
interface SdFile { url?: unknown; format?: unknown; language?: unknown; season?: unknown; episode?: unknown }
interface SdRow {
  release_name?: unknown; language?: unknown; hi?: unknown; fps?: unknown; season?: unknown; episode?: unknown;
  episode_from?: unknown; episode_end?: unknown; full_season?: unknown; unpack_files?: unknown;
}

function num(x: unknown): number | null {
  const n = typeof x === 'number' ? x : typeof x === 'string' && /^\d+(\.\d+)?$/.test(x) ? Number(x) : NaN;
  return isFinite(n) ? n : null;
}

/** "/subtitle/<n_id>/<file_id>" (any query left off) → "<n_id>.<file_id>"; '' when it has another shape. */
export function fileIdOf(url: unknown): string {
  const m = /^\/subtitle\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)(\?|$)/.exec(typeof url === 'string' ? url : '');
  return m && FILE_ID_RE.test(m[1]) && FILE_ID_RE.test(m[2]) ? m[1] + '.' + m[2] : '';
}

/** The single subtitle file of a result for this query, or null (packs without the episode, archives). */
function pickFile(r: SdRow, q: SubtitleQuery): { id: string; format: SubtitleFormat } | null {
  const files = r.unpack_files instanceof Array ? r.unpack_files as SdFile[] : [];
  const usable: Array<{ id: string; format: SubtitleFormat; season: number | null; episode: number | null }> = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (!f || typeof f !== 'object') { continue; }
    const fmt = String(f.format || '').toLowerCase();
    const format: SubtitleFormat | '' = fmt === 'srt' ? 'srt' : fmt === 'vtt' || fmt === 'webvtt' ? 'webvtt' : '';
    const id = fileIdOf(f.url);
    if (!format || !id) { continue; }
    usable.push({ id: id, format: format, season: num(f.season), episode: num(f.episode) });
  }
  if (!usable.length) { return null; }
  if (q.kind !== 'episode') { return usable[0]; }
  // An episode: the file that states this season and episode, else the one file of a result that does.
  for (let i = 0; i < usable.length; i++) {
    if (usable[i].season === q.season && usable[i].episode === q.episode) { return usable[i]; }
  }
  if (r.full_season === true || usable.length !== 1) { return null; }
  const s = num(r.season);
  const from = num(r.episode_from);
  const end = num(r.episode_end);
  const e = num(r.episode);
  const epOk = e === q.episode || (from !== null && end !== null && from === q.episode && end === q.episode);
  return s === q.season && epOk ? usable[0] : null;
}

/**
 * Whether SubDL's film is the searched one. By TMDB id: SubDL's id must agree when it states one.
 * By title: a stated year must be within ±1 of ours; a different title is accepted only with the very
 * same year (SubDL answers a foreign title with the English one: "El fundador" → "The Founder", and
 * gave other films only with another year: "On the Edge" 2022 → 2006), and is then marked unknown.
 */
export function subdlIdentity(f: SdFilm | null, q: SubtitleQuery): 'id' | 'title-exact' | 'title' | 'unknown' | null {
  if (!f) { return q.tmdbId ? 'id' : 'unknown'; }
  const tmdb = num(f.tmdb_id);
  const year = num(f.year);
  const name = typeof f.name === 'string' ? f.name : '';
  if (q.tmdbId) { return tmdb && tmdb !== q.tmdbId ? null : 'id'; }
  if (q.year && year && Math.abs(year - q.year) > 1) { return null; }
  if (!q.title || !name) { return 'unknown'; }
  if (titleWords(name).join(' ') === titleWords(q.title).join(' ')) { return 'title-exact'; }
  if (sameTitle(name, q.title)) { return 'title'; }
  return q.year && year === q.year ? 'unknown' : null;
}

/** Maps a search answer to candidates for this query (the preferred language first). */
export function subdlCandidates(body: unknown, q: SubtitleQuery): SubtitleCandidate[] | null {
  const b = body as { status?: unknown; results?: unknown; subtitles?: unknown } | null;
  if (!b || typeof b !== 'object' || b.status !== true) { return null; }
  const rows = b.subtitles instanceof Array ? b.subtitles as SdRow[] : [];
  const film = b.results instanceof Array && b.results[0] && typeof b.results[0] === 'object' ? b.results[0] as SdFilm : null;
  const identity = subdlIdentity(film, q);
  if (identity === null) { return []; }
  const out: SubtitleCandidate[] = [];
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r || typeof r !== 'object') { continue; }
    const lang = String(r.language || '').toLowerCase();
    if (!/^[a-z]{2}$/.test(lang) || q.languages.indexOf(lang) < 0) { continue; }
    const file = pickFile(r, q);
    if (!file || seen[file.id]) { continue; }
    seen[file.id] = true;
    const fps = num(r.fps);
    out.push({
      provider: SUBDL_ID, id: file.id, language: lang, format: file.format, forced: false, hearingImpaired: r.hi === true,
      releaseName: displayText(String(r.release_name || ''), 120), fps: fps && fps > 0 ? fps : null,
      hashMatch: false, downloads: 0, confidence: q.tmdbId ? ID_CONFIDENCE : TITLE_CONFIDENCE,
      featureTitle: film && typeof film.name === 'string' ? displayText(film.name, 120) : '', featureYear: film ? num(film.year) : null,
      identity: identity
    });
  }
  const order = q.languages;
  out.sort(function (x, y) { return order.indexOf(x.language) - order.indexOf(y.language); });
  return out;
}

// ---------------------------------------------------------------- bytes to text

const CP1252: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178
};

/**
 * Subtitle file bytes (a binary string: one byte per character) to text: UTF-16 or UTF-8 by its BOM,
 * UTF-8 when the bytes are valid UTF-8, otherwise Windows-1252 (most older Dutch and English files).
 * The relay has the same for its own route (relay/src/subdl.js).
 */
export function decodeSubtitleBytes(bin: string): string {
  const n = bin.length;
  const b0 = n > 0 ? bin.charCodeAt(0) & 0xff : -1;
  const b1 = n > 1 ? bin.charCodeAt(1) & 0xff : -1;
  if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff)) {
    const le = b0 === 0xff;
    const out16: string[] = [];
    for (let i = 2; i + 1 < n; i += 2) {
      const lo = bin.charCodeAt(le ? i : i + 1) & 0xff;
      const hi = bin.charCodeAt(le ? i + 1 : i) & 0xff;
      out16.push(String.fromCharCode((hi << 8) | lo));
    }
    return out16.join('');
  }
  const start = b0 === 0xef && b1 === 0xbb && n > 2 && (bin.charCodeAt(2) & 0xff) === 0xbf ? 3 : 0;
  const bytes: number[] = [];
  for (let i = start; i < n; i++) { bytes.push(bin.charCodeAt(i) & 0xff); }
  const u = utf8Decode(bytes, true);
  if (u !== null) { return u; }
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    out.push(String.fromCharCode(c >= 0x80 && c <= 0x9f && CP1252[c] ? CP1252[c] : c));
  }
  return out.join('');
}

// ---------------------------------------------------------------- provider

export interface SubdlDeps {
  http: HttpClient;
  /** https origin of the relay Worker (AI_PAIRING_URL). */
  base: string;
  installId: () => string;
  now: () => number;
}

export function createSubdlProvider(d: SubdlDeps): SubtitleProvider {
  const relay = createRelayCaller(d);
  const st = relay.st;
  return {
    id: SUBDL_ID,
    languages: function () { return []; },
    formats: function (): SubtitleFormat[] { return ['srt', 'webvtt']; },
    status: function () { return { available: st.available, quotaRemaining: st.quotaRemaining, resetAt: st.resetAt, lastError: st.lastError }; },
    search: function (q: SubtitleQuery): Pending<SearchOutcome> {
      let path = '/v1/subs/subdl/search?type=' + q.kind;
      if (q.tmdbId) { path += '&tmdb=' + q.tmdbId; } else if (q.title) {
        path += '&q=' + encodeURIComponent(q.title);
        // SubDL's own year check is loose (it is checked again here, subdlIdentity), but it narrows the answer.
        if (q.year) { path += '&year=' + q.year; }
      } else {
        const e = { kind: 'invalid' as const, message: 'query' };
        st.lastError = e;
        return { result: Promise.resolve<SearchOutcome>({ ok: false, error: e }), cancel: function () { /* nothing */ } };
      }
      if (q.kind === 'episode') { path += '&season=' + q.season + '&episode=' + q.episode; }
      path += '&lang=' + q.languages.join(',') + '&iid=' + d.installId();
      const p = relay.get(path, SEARCH_TIMEOUT_MS, 400000, function (body) { return subdlCandidates(body.sd, q); });
      return {
        result: p.result.then(function (r): SearchOutcome { return r.ok ? { ok: true, candidates: r.value } : { ok: false, error: r.error }; }),
        cancel: p.cancel
      };
    },
    download: function (c: SubtitleCandidate): Pending<DownloadOutcome> {
      if (!/^[A-Za-z0-9]{4,40}\.[A-Za-z0-9]{4,40}$/.test(c.id)) {
        return { result: Promise.resolve<DownloadOutcome>({ ok: false, error: { kind: 'invalid', message: 'id' } }), cancel: function () { /* nothing */ } };
      }
      const parts: string[] = [];
      const h = d.http.stream({
        // The file ids look like opaque tokens to the redactor: answered by dl.subdl.com only, redacted in logs.
        url: SUBDL_DL + '/subtitle/' + c.id.replace('.', '/'), policy: { kind: 'strict', allowedHosts: ['dl.subdl.com'] }, credentialOrigin: SUBDL_DL,
        maxChars: MAX_DOWNLOAD_CHARS, binary: true, totalTimeoutMs: DOWNLOAD_TIMEOUT_MS,
        onChunk: function (text: string) { parts.push(text); }
      });
      const result = h.result.then(function (r): DownloadOutcome {
        let e: ProviderError | null = null;
        if (!r.ok) {
          const s = r.error.status;
          e = s === 429 ? { kind: 'quota', message: 'download limit', retryAt: d.now() + 3600000 }
            : s === 404 || s === 410 ? { kind: 'not-found', message: 'gone' }
            : { kind: r.error.kind === 'timeout' ? 'timeout' : r.error.kind === 'too-large' ? 'invalid' : 'network', message: r.error.kind };
        } else {
          const bin = parts.join('');
          // A ZIP (PK) instead of the single file: not handled here.
          if (bin.charCodeAt(0) === 0x50 && bin.charCodeAt(1) === 0x4b) { e = { kind: 'invalid', message: 'archive' }; } else {
            const text = decodeSubtitleBytes(bin).replace(/^﻿/, '');
            const vtt = /^WEBVTT/.test(text);
            if (vtt || /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}[ 	]*-->/.test(text.slice(0, 4000))) {
              st.lastError = null;
              return { ok: true, text: text, format: vtt ? 'webvtt' : 'srt' };
            }
            e = { kind: 'invalid', message: 'not a subtitle' };
          }
        }
        st.lastError = e;
        return { ok: false, error: e };
      });
      return { result: result, cancel: function () { h.abort(); } };
    }
  };
}
