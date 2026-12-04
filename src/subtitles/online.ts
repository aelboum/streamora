// Universal Subtitle Engine, S3: online subtitles in the player (search, pick, download).
//
// Ties the providers (S1 interface; OpenSubtitles through the relay) to the shared subtitle service
// (S2). Only the viewer starts anything: OK on "Search online subtitles" runs one search, OK on a
// result downloads that one file. A download is validated here with the S1 parser before the service
// ever sees it, then added as an external subtitle and selected (the service switches the embedded
// subtitles off first, S2).
//
// Quota care (S3 requirements 7 and 12):
//   - one search and one download at a time; a second OK while one runs is ignored;
//   - a file already downloaded in this session is selected again without a new request;
//   - after a quota or rate-limit refusal, nothing is sent until the provider's retry time;
//   - failures are never retried automatically; the row says what happened and OK tries once more.
// Downloaded subtitles live in memory for the current title only (no storage, no sharing).
import type { MediaTrack } from '../player/engine.ts';
import type { Cue, ProviderError, SubtitleCandidate, SubtitleFormat, SubtitleProvider, SubtitleQuery } from './types.ts';
import type { Fingerprint } from './moviehash.ts';
import type { RememberedChoice } from './memory.ts';
import { candidateOf, pointsOf } from './memory.ts';
import type { SubtitleService } from './service.ts';
import type { OnlineTitle } from './opensubtitles.ts';
import { onlineQuery } from './opensubtitles.ts';
import { searchAll } from './providers.ts';
import { parseSubtitle } from './parse.ts';
import { buildTrack } from './scheduler.ts';
import { suggestRate } from './timing.ts';
import type { SyncPoint, Timing } from './timing.ts';

export const SEARCH_KEY = 'act:search';
/** Whole-search limit on the TV side (the provider adapter has its own request timeout). */
export const ONLINE_SEARCH_LIMIT_MS = 35000;

/** Always searched next to the viewer's language, as an alternative (2026-12-01 owner rule). */
export const FALLBACK_LANGUAGE = 'en';

/**
 * Languages of one online search (ISO 639-1, most preferred first): the saved subtitle language, or
 * the interface language when none is saved, plus English. Never any other language.
 * NL saved → ['nl', 'en']; EN saved → ['en'].
 */
export function searchLanguages(saved: string, ui: string): string[] {
  const first = /^[a-z]{2}$/.test(saved) ? saved : /^[a-z]{2}$/.test(ui) ? ui : '';
  const out: string[] = [];
  if (first) { out.push(first); }
  if (out.indexOf(FALLBACK_LANGUAGE) < 0) { out.push(FALLBACK_LANGUAGE); }
  return out;
}

/**
 * Results shown in the menu (at most `max`), in their order (preferred language first). When other
 * languages have results, the preferred language takes at most `max − reserve` rows, so the
 * alternatives (English) stay visible; unused room goes to whichever language has more.
 */
export function visibleCandidates(list: SubtitleCandidate[], max: number, reserve: number): SubtitleCandidate[] {
  if (list.length <= max) { return list.slice(); }
  const firstLang = list[0].language.split('-')[0];
  const mine: SubtitleCandidate[] = [];
  const others: SubtitleCandidate[] = [];
  for (let i = 0; i < list.length; i++) { (list[i].language.split('-')[0] === firstLang ? mine : others).push(list[i]); }
  const otherRoom = Math.min(others.length, Math.max(reserve, max - mine.length));
  const mineRoom = Math.min(mine.length, max - otherRoom);
  return mine.slice(0, mineRoom).concat(others.slice(0, max - mineRoom));
}

/**
 * Orders results by the search's language order (preferred first), keeping the providers' order
 * (confidence, downloads) within a language. Stable on every engine (Tizen 3.0's sort is not).
 */
export function byLanguage(list: SubtitleCandidate[], languages: string[]): void {
  const pos: number[] = [];
  for (let i = 0; i < list.length; i++) {
    const l = languages.indexOf(list[i].language.split('-')[0]);
    pos.push((l < 0 ? 99 : l) * 100000 + i);
  }
  const idx: number[] = [];
  for (let i = 0; i < list.length; i++) { idx.push(i); }
  idx.sort(function (a, b) { return pos[a] - pos[b]; });
  const copy = list.slice();
  for (let i = 0; i < idx.length; i++) { list[i] = copy[idx[i]]; }
}

/**
 * The saved subtitle language after an online subtitle was put on screen: set only when none is
 * saved; a saved language (e.g. NL) is never replaced by an alternative's (e.g. English). null = keep.
 */
export function preferenceAfterPick(saved: string, picked: string): string | null {
  return saved ? null : picked;
}

export function candidateKey(c: SubtitleCandidate): string { return 'act:c:' + c.provider + ':' + c.id; }
export function externalKey(c: SubtitleCandidate): string { return 'ext:' + c.provider + ':' + c.id; }

export type OnlinePhase = 'idle' | 'searching' | 'results' | 'empty' | 'error';

export interface OnlineState {
  phase: OnlinePhase;
  /** Results not downloaded yet, best first. */
  candidates: SubtitleCandidate[];
  /** Key of the result being downloaded ('' = none). */
  busyKey: string;
  /** Why the search failed (phase 'error'). */
  error: ProviderError | null;
  /** The last failed download and why. */
  failedKey: string;
  failed: ProviderError | null;
  /**
   * Matching (2026-12-01): 'single' = one candidate has strong enough evidence and is shown alone
   * (others behind "show all"); 'uncertain' = no candidate is reliable, all are shown with a warning;
   * 'list' = nothing decided yet (searching, error).
   */
  mode?: 'list' | 'single' | 'uncertain';
  /** Key of the single best candidate ('' = none). */
  bestKey?: string;
  /** The viewer asked to see every candidate. */
  showAll?: boolean;
  /** 2026-12-01: the subtitle chosen for this title before, offered on top (null: none, or on screen). */
  last?: SubtitleCandidate | null;
  /** E: where the online subtitle on screen is kept (absent: none on, or not known yet). */
  kept?: 'kept' | 'absent' | 'error' | null;
}

/** How well a candidate is known to fit the playing file. Only 'verified' is ever called exact. */
export type MatchLevel = 'verified' | 'reliable' | 'uncertain';

/** What EliteStream knows about the playing video (absent values: unknown, never guessed). */
export interface VideoInfo {
  /** Catalogue name of the title (may carry quality tags such as "4K" or "FHD"). */
  name: string;
  fps: number | null;
  /** Picture height in pixels. */
  height: number | null;
}

/**
 * verified: made for this exact file (fingerprint match, film agrees).
 * reliable: the right film or episode by its TMDB identity (and S/E) or the exact title and year, a
 *   full subtitle (not forced-only), and no stated frame rate that conflicts with the video. An AI- or
 *   machine-translated subtitle can be reliable too (owner, 2026-12-01, "The Snare": the AI Dutch one
 *   fit well; the viewer's language weighs more): it is labelled as such and ranks below a human one.
 * uncertain: anything else (title-only match, film not stated, forced-only, fps conflict).
 */
export function matchLevel(c: SubtitleCandidate, v: VideoInfo | null): MatchLevel {
  if (c.hashMatch) { return 'verified'; }
  if ((c.identity === 'id' || c.identity === 'title-exact') && !c.forced && fpsFit(c, v) >= 0) { return 'reliable'; }
  return 'uncertain';
}

/** +1 same frame rate, −1 different, 0 unknown on either side. */
export function fpsFit(c: SubtitleCandidate, v: VideoInfo | null): number {
  if (!v || !v.fps || !c.fps) { return 0; }
  return Math.abs(v.fps - c.fps) < 0.05 ? 1 : -1;
}

/** Resolution class stated by a name or release ("2160", "1080", "720", "480"); '' when none. */
export function resolutionTag(s: string): string {
  const x = String(s || '').toLowerCase();
  if (/(^|[^a-z0-9])(2160p|4k|uhd)([^a-z0-9]|$)/.test(x)) { return '2160'; }
  if (/(^|[^a-z0-9])(1080p|1080i|fhd)([^a-z0-9]|$)/.test(x)) { return '1080'; }
  if (/(^|[^a-z0-9])(720p)([^a-z0-9]|$)/.test(x)) { return '720'; }
  if (/(^|[^a-z0-9])(480p|576p|sd)([^a-z0-9]|$)/.test(x)) { return '480'; }
  return '';
}

/**
 * Ranking evidence within one language (higher first). Additive and explainable, used only to
 * order candidates: whether a match is trusted comes from matchLevel, never from this number.
 */
export function evidenceScore(c: SubtitleCandidate, v: VideoInfo | null): number {
  let s = 0;
  if (c.hashMatch) { s += 100; }
  if (c.identity === 'id') { s += 40; } else if (c.identity === 'title-exact') { s += 30; } else if (c.identity === 'title') { s += 20; }
  s += fpsFit(c, v) * 15;
  const want = v ? (v.height ? (v.height >= 1600 ? '2160' : v.height >= 900 ? '1080' : v.height >= 600 ? '720' : '480') : resolutionTag(v.name)) : '';
  const has = resolutionTag(c.releaseName);
  if (want && has) { s += want === has ? 5 : -5; }
  if (c.forced) { s -= 30; }
  if (c.hearingImpaired) { s -= 1; }
  if (c.aiTranslated) { s -= 15; }
  if (c.trusted) { s += 5; }
  s += Math.min(10, Math.floor(Math.log(c.downloads + 1) / Math.LN10 * 3));
  return s;
}

/**
 * Equivalent results (same language, same release name, same forced / SDH / fps) are one subtitle
 * uploaded more than once: only the best-supported one is kept. Same file id: kept once.
 */
export function dedupeEquivalent(list: SubtitleCandidate[], v: VideoInfo | null): SubtitleCandidate[] {
  const at: Record<string, number> = {};
  const out: SubtitleCandidate[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const rel = String(c.releaseName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const keys = [c.provider + '|' + c.id];
    if (rel) { keys.push([c.language, rel, c.forced ? 'f' : '', c.hearingImpaired ? 'h' : '', c.fps || ''].join('|')); }
    let found = -1;
    for (let k = 0; k < keys.length; k++) { if (Object.prototype.hasOwnProperty.call(at, keys[k])) { found = at[keys[k]]; break; } }
    if (found < 0) {
      for (let k = 0; k < keys.length; k++) { at[keys[k]] = out.length; }
      out.push(c);
    } else if (evidenceScore(c, v) > evidenceScore(out[found], v) || (evidenceScore(c, v) === evidenceScore(out[found], v) && c.downloads > out[found].downloads)) {
      out[found] = c;
      for (let k = 0; k < keys.length; k++) { at[keys[k]] = found; }
    }
  }
  return out;
}

/** Order: language (preferred first), then match level, then evidence; stable (Tizen 3.0). */
export function rankCandidates(list: SubtitleCandidate[], languages: string[], v: VideoInfo | null): SubtitleCandidate[] {
  const lv: Record<MatchLevel, number> = { verified: 0, reliable: 1, uncertain: 2 };
  const keyed = list.map(function (c, i) {
    const l = languages.indexOf(c.language.split('-')[0]);
    return { c: c, l: l < 0 ? 99 : l, m: lv[matchLevel(c, v)], s: evidenceScore(c, v), i: i };
  });
  keyed.sort(function (a, b) { return a.l - b.l || a.m - b.m || b.s - a.s || a.i - b.i; });
  return keyed.map(function (k) { return k.c; });
}

/**
 * The single best candidate when the evidence is strong enough: the preferred language's best
 * verified-or-reliable candidate; else the fallback language's; else null (uncertain: all shown).
 */
export function bestCandidate(ranked: SubtitleCandidate[], languages: string[], v: VideoInfo | null): SubtitleCandidate | null {
  // A title match only counts when the answer holds ONE film with that title (two films with the
  // same title and a year ±1 apart — a remake, a namesake — stay uncertain).
  const films: string[] = [];
  for (let i = 0; i < ranked.length; i++) {
    if (ranked[i].identity !== 'title-exact') { continue; }
    const f = (ranked[i].featureTitle || '').toLowerCase() + '|' + (ranked[i].featureYear || '');
    if (films.indexOf(f) < 0) { films.push(f); }
  }
  const titleOk = films.length <= 1;
  for (let l = 0; l < languages.length; l++) {
    for (let i = 0; i < ranked.length; i++) {
      const c = ranked[i];
      if (c.language.split('-')[0] !== languages[l] || matchLevel(c, v) === 'uncertain') { continue; }
      if (c.identity === 'title-exact' && !titleOk) { continue; }
      return c;
    }
  }
  return null;
}

export const SHOW_ALL_KEY = 'act:all';
/** The warning row shown above uncertain results (OK does nothing). */
export const UNCERTAIN_KEY = 'act:uncertain';

export interface OnlineDeps {
  providers: SubtitleProvider[];
  service: SubtitleService;
  /** The playing title (null: not known, e.g. started from a list without details). */
  title(): OnlineTitle | null;
  /** Wanted languages, ISO 639-1, most preferred first. */
  languages(): string[];
  durationMs(): number;
  tracks(): MediaTrack[];
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
  /** State changed (redraw the menu). */
  onChange(): void;
  /** A downloaded subtitle was put on screen (remember its language as the preference). */
  onSelected(language: string): void;
  /** Display name of a provider id. */
  providerName(id: string): string;
  /**
   * build 2: the playing file's fingerprint (movie hash), read once per title on the first search;
   * null when it cannot be read (live, HLS, no byte ranges). Absent: searches without it.
   */
  fingerprint?: () => Promise<Fingerprint | null>;
  /** 2026-12-01: what is known about the playing video, for ranking (absent: unknown). */
  video?: () => VideoInfo | null;
  /**
   * Diagnosis (2026-12-01): a summary of each search result — how it was searched and why each top
   * candidate got its match level. Public metadata only: no URL, key, fingerprint or subtitle text.
   */
  report?: (summary: Record<string, unknown>) => void;
  /** 2026-12-01 (S6 part): the subtitle chosen for this title before (no text), or null. */
  remembered?: () => RememberedChoice | null;
  /** An online subtitle was put on screen (remember the choice). */
  onPicked?: (c: SubtitleCandidate) => void;
  /** The viewer moved the online subtitle earlier / later (remember the shift). */
  onTiming?: (offsetMs: number) => void;
  /** AI-05: an online subtitle is on screen (its parsed cues, not copied; its external key). */
  onShown?: (c: SubtitleCandidate, cues: Cue[], key: string) => void;
  /**
   * Lupin B (owner decision 2026-12-01): downloaded files kept on the USB drive and used again without a
   * download (absent or no drive: every pick downloads, as before).
   */
  cache?: {
    get(provider: string, id: string): Promise<{ text: string; format: SubtitleFormat } | null>;
    put(provider: string, id: string, language: string, format: SubtitleFormat, text: string, readable?: { name: string; cues: Cue[] }): Promise<'kept' | 'absent' | 'error'>;
  };
  /** E: the title in the player; names the readable file on the drive. */
  fileTitle?: () => string;
}

/** Menu key of the "last chosen" row. */
export const LAST_KEY = 'act:last';

/** The search waits at most this long for the fingerprint, then searches without it. */
export const FINGERPRINT_WAIT_MS = 10000;
/** Menu keys of the timing rows (±NUDGE_STEP_MS of the online subtitle on screen). */
export const EARLIER_KEY = 'act:nudge:-1';
export const LATER_KEY = 'act:nudge:1';

export interface OnlineSubtitles {
  /** True when a search can be built for the playing title. */
  available(): boolean;
  state(): OnlineState;
  /** Handles a menu key ('act:…'); false when it is not one of ours. */
  activate(key: string): boolean;
  /** E: downloads that were not kept (no drive then) are written when a drive is there now. */
  retryKeep(): void;
  /** New title: results and pending requests dropped. */
  reset(): void;
  destroy(): void;
}

/** Retry time of a refusal that must be respected (quota / rate limit), else 0. */
export function blockedUntil(e: ProviderError | null, now: number): number {
  if (!e || (e.kind !== 'quota' && e.kind !== 'rate-limited')) { return 0; }
  return e.retryAt && e.retryAt > now ? e.retryAt : 0;
}

export function createOnlineSubtitles(d: OnlineDeps): OnlineSubtitles {
  let st: OnlineState = { phase: 'idle', candidates: [], busyKey: '', error: null, failedKey: '', failed: null };
  let gen = 0;
  /** Counts titles (a search does not change it): a late write result belongs to its own title. */
  let title = 0;
  let kept: Record<string, { state: 'kept' | 'absent' | 'error'; write: () => void }> = {};
  let cancelSearch: (() => void) | null = null;
  let cancelDownload: (() => void) | null = null;
  /** Downloaded in this title: candidate key → external key. */
  let done: Record<string, string> = {};
  let dead = false;
  let fp: Promise<Fingerprint | null> | null = null;

  function changed(): void { if (!dead) { d.onChange(); } }

  function blocked(): number {
    const now = d.now();
    let until = Math.max(blockedUntil(st.error, now), blockedUntil(st.failed, now));
    // 2026-12-04 (SubDL as a second source): a source that has to wait does not hold the others back;
    // searching waits only when every available source waits (then until the first one is free).
    let first = 0;
    let anyFree = false;
    for (let i = 0; i < d.providers.length; i++) {
      const s = d.providers[i].status();
      if (!s.available) { continue; }
      let u = blockedUntil(s.lastError, now);
      if (s.quotaRemaining === 0 && s.resetAt && s.resetAt > now) { u = Math.max(u, s.resetAt); }
      if (!u) { anyFree = true; } else { first = first ? Math.min(first, u) : u; }
    }
    if (!anyFree && first) { until = Math.max(until, first); }
    return until;
  }

  /** Why nothing is sent right now (shown in the menu instead of a silent OK). */
  function blockReason(until: number): ProviderError {
    const now = d.now();
    for (let i = 0; i < d.providers.length; i++) {
      const e = d.providers[i].status().lastError;
      if (e && e.kind === 'rate-limited' && blockedUntil(e, now)) { return e; }
    }
    return { kind: 'quota', message: 'quota', retryAt: until };
  }

  /** The fingerprint of this title, asked once; resolves null after FINGERPRINT_WAIT_MS at most. */
  function fingerprint(): Promise<Fingerprint | null> {
    if (!d.fingerprint) { return Promise.resolve(null); }
    if (!fp) {
      const get = d.fingerprint;
      fp = new Promise<Fingerprint | null>(function (resolve) {
        const timer = d.setTimer(function () { resolve(null); }, FINGERPRINT_WAIT_MS);
        get().then(function (x) { d.clearTimer(timer); resolve(x); }, function () { d.clearTimer(timer); resolve(null); });
      });
    }
    return fp;
  }

  function search(): void {
    const t = d.title();
    const q0 = t ? onlineQuery(t, d.languages()) : null;
    if (!q0 || st.phase === 'searching' || blocked()) { return; }
    const my = ++gen;
    st = { phase: 'searching', candidates: [], busyKey: st.busyKey, error: null, failedKey: '', failed: null };
    changed();
    fingerprint().then(function (f) {
      if (my !== gen || dead) { return; }
      const q = q0;
      if (f) { q.movieHash = f.hash; q.fileSize = f.size; }
      runSearch(my, q);
    });
  }

  function runSearch(my: number, q: SubtitleQuery): void {
    const job = searchAll(d.providers, q, { now: d.now, setTimer: d.setTimer, clearTimer: d.clearTimer, timeoutMs: ONLINE_SEARCH_LIMIT_MS });
    cancelSearch = job.cancel;
    job.result.then(function (r) {
      if (my !== gen || dead) { return; }
      cancelSearch = null;
      const found: SubtitleCandidate[] = [];
      for (let i = 0; i < r.candidates.length; i++) { if (!done[candidateKey(r.candidates[i])]) { found.push(r.candidates[i]); } }
      // Matching (2026-12-01): equivalent uploads merged, ranked by language, match level, evidence.
      // Nothing is downloaded to compare: only the metadata of this one search is used.
      const video = d.video ? d.video() : null;
      const list = rankCandidates(dedupeEquivalent(found, video), q.languages, video);
      const best = bestCandidate(list, q.languages, video);
      if (d.report) {
        const top: string[] = [];
        for (let i = 0; i < list.length && i < 6; i++) {
          const c = list[i];
          top.push([c.language, matchLevel(c, video), c.identity || '-', c.aiTranslated ? 'ai' : '', c.forced ? 'forced' : '', c.hashMatch ? 'hash' : '',
            (c.featureTitle || '').slice(0, 40), String(c.featureYear || '')].join('|'));
        }
        try {
          d.report({ by: q.tmdbId ? 'tmdb' : 'title', tmdb: q.tmdbId || null, title: q.title || '', year: q.year || null, langs: q.languages.join(','),
            fingerprint: !!q.movieHash, found: found.length, shown: list.length, mode: !list.length ? 'list' : best ? 'single' : 'uncertain', top: top });
        } catch (e) { /* diagnosis never breaks the search */ }
      }
      let err: ProviderError | null = null;
      let anyOk = false;
      for (let i = 0; i < r.reports.length; i++) {
        const rep = r.reports[i];
        if (rep.outcome === 'ok') { anyOk = true; } else if (!err) {
          err = rep.error || null;
          if (!err && rep.outcome === 'skipped') {
            for (let k = 0; k < d.providers.length; k++) { if (d.providers[k].id === rep.provider) { err = d.providers[k].status().lastError || { kind: 'unavailable', message: 'skipped' }; } }
          }
        }
      }
      st = {
        phase: list.length ? 'results' : anyOk ? 'empty' : 'error', candidates: list, busyKey: st.busyKey,
        error: list.length || anyOk ? null : err || { kind: 'unavailable', message: 'none' }, failedKey: '', failed: null,
        mode: !list.length ? 'list' : best ? 'single' : 'uncertain', bestKey: best ? candidateKey(best) : '', showAll: false
      };
      changed();
    });
  }

  function pick(c: SubtitleCandidate, offsetMs?: number, points?: SyncPoint[]): void {
    const ck = candidateKey(c);
    if (done[ck]) { d.service.select(done[ck], d.tracks()); d.onSelected(c.language); if (d.onPicked) { d.onPicked(c); } changed(); return; }
    // One download at a time; nothing while the provider is blocked.
    if (st.busyKey) { return; }
    let provider: SubtitleProvider | null = null;
    for (let i = 0; i < d.providers.length; i++) { if (d.providers[i].id === c.provider) { provider = d.providers[i]; } }
    if (!provider) { return; }
    const prov = provider;
    const my = gen;
    const own = title;
    /** Downloads it (the provider's rules apply). Without a USB copy this runs at once, as before Lupin B. */
    function download(): void {
      // Allowance used up or rate-limited: nothing is sent; the row says why and until when.
      const until = blocked();
      if (until) { st.busyKey = ''; st.failedKey = ck; st.failed = blockReason(until); changed(); return; }
      st.busyKey = ck;
      st.failedKey = '';
      st.failed = null;
      changed();
      const job = prov.download(c);
      cancelDownload = job.cancel;
      job.result.then(function (r) {
        if (my !== gen || dead) { return; }
        cancelDownload = null;
        got(r);
      });
    }
    if (!d.cache) { download(); return; }
    // Lupin B (2026-12-01): a file downloaded before is on the USB drive; it is used without a download.
    st.busyKey = ck;
    st.failedKey = '';
    st.failed = null;
    changed();
    d.cache.get(c.provider, c.id).then(function (hit) {
      if (my !== gen || dead) { return; }
      if (hit) { got({ ok: true, text: hit.text, format: hit.format }); return; }
      download();
    });
    function got(r: { ok: true; text: string; format: SubtitleFormat } | { ok: false; error: ProviderError }): void {
      st.busyKey = '';
      if (!r.ok) { st.failedKey = ck; st.failed = r.error; changed(); return; }
      // Validation before the shared service sees it (S3 requirement 10).
      const parsed = parseSubtitle(r.text, r.format);
      if (!parsed.ok || !parsed.cues.length) { st.failedKey = ck; st.failed = { kind: 'invalid', message: parsed.error || 'no-cues' }; changed(); return; }
      if (d.cache) {
        const cache = d.cache;
        const name = d.fileTitle ? d.fileTitle() : '';
        const write = function (): void {
          cache.put(c.provider, c.id, c.language, r.format, r.text, { name: name, cues: parsed.cues }).then(function (k) {
            if (own !== title || dead) { return; }
            kept[externalKey(c)] = { state: k, write: write };
            changed();
          });
        };
        write();
      }
      const rate = suggestRate(parsed.cues, d.durationMs(), c.fps);
      const xk = externalKey(c);
      // A remembered choice comes back with the viewer's own timing shift.
      const off = typeof offsetMs === 'number' ? offsetMs : 0;
      const pts = points && points.length ? points : null;
      const timing: Timing | undefined = rate.reason || off || pts ? { offsetMs: off, rate: rate.reason ? rate.rate : 1 } : undefined;
      if (timing && pts) { timing.points = pts; }
      d.service.addExternal({
        key: xk, provider: d.providerName(c.provider), language: c.language, format: parsed.format || r.format, forced: c.forced,
        // Named after the film, as its result row ("NL-The Ghost and The Gun (2026)", owner 2026-12-04).
        hearingImpaired: c.hearingImpaired, name: c.featureTitle ? c.featureTitle + (c.featureYear ? ' (' + c.featureYear + ')' : '') : c.releaseName, track: buildTrack(parsed.cues), timing: timing,
        resetTiming: rate.reason ? { offsetMs: 0, rate: rate.rate } : undefined
      });
      done[ck] = xk;
      const keep: SubtitleCandidate[] = [];
      for (let i = 0; i < st.candidates.length; i++) { if (candidateKey(st.candidates[i]) !== ck) { keep.push(st.candidates[i]); } }
      st.candidates = keep;
      if (!keep.length && st.phase === 'results') { st.phase = 'idle'; }
      // The picked one is on screen; the rest stay available behind "show all".
      if (st.bestKey === ck) { st.bestKey = ''; }
      d.service.select(xk, d.tracks());
      d.onSelected(c.language);
      if (d.onShown) { d.onShown(c, parsed.cues, xk); }
      if (d.onPicked) { d.onPicked(c); }
      if ((off || pts) && d.onTiming) { d.onTiming(off); }
      changed();
    }
  }

  function retryKeep(): void {
    for (const k in kept) {
      if (Object.prototype.hasOwnProperty.call(kept, k) && kept[k].state !== 'kept') { kept[k].write(); }
    }
  }

  /** The remembered choice when it is not on screen already. */
  function lastChoice(): { c: SubtitleCandidate; offsetMs: number; points: SyncPoint[] | null } | null {
    const r = d.remembered ? d.remembered() : null;
    if (!r) { return null; }
    const c = candidateOf(r);
    const a = d.service.active(d.tracks());
    if (done[candidateKey(c)] && a.key === done[candidateKey(c)]) { return null; }
    return { c: c, offsetMs: r.offsetMs, points: pointsOf(r) };
  }

  return {
    available: function () {
      const t = d.title();
      return !!d.providers.length && !!t && !!onlineQuery(t, d.languages());
    },
    state: function () {
      return {
        phase: st.phase, candidates: st.candidates.slice(), busyKey: st.busyKey, error: st.error, failedKey: st.failedKey, failed: st.failed,
        mode: st.mode || 'list', bestKey: st.bestKey || '', showAll: !!st.showAll, last: (function () { const l = lastChoice(); return l ? l.c : null; })(),
        kept: (function () { const a = d.service.active(d.tracks()); return Object.prototype.hasOwnProperty.call(kept, a.key) ? kept[a.key].state : null; })()
      };
    },
    activate: function (key) {
      if (key.indexOf('act:') !== 0) { return false; }
      if (dead) { return true; }
      if (key === SEARCH_KEY) { search(); return true; }
      // Every candidate behind the single best one (no request).
      if (key === SHOW_ALL_KEY) { st.showAll = !st.showAll; changed(); return true; }
      if (key === UNCERTAIN_KEY) { return true; }
      // Timing of the online subtitle on screen (no request, nothing stored).
      if (key === EARLIER_KEY || key === LATER_KEY) {
        const tm = d.service.nudge(key === EARLIER_KEY ? -1 : 1);
        if (tm) {
          if (d.onTiming) { d.onTiming(tm.offsetMs); }
          changed();
        }
        return true;
      }
      // The subtitle chosen before for this title: loaded without a search, with its saved shift.
      if (key === LAST_KEY) {
        const l = lastChoice();
        if (l) { pick(l.c, l.offsetMs, l.points || undefined); }
        return true;
      }
      for (let i = 0; i < st.candidates.length; i++) {
        if (candidateKey(st.candidates[i]) === key) { pick(st.candidates[i]); return true; }
      }
      return true;
    },
    retryKeep: retryKeep,
    reset: reset,
    destroy: function () {
      reset();
      dead = true;
    }
  };

  function reset(): void {
    gen++;
    title++;
    kept = {};
    if (cancelSearch) { cancelSearch(); cancelSearch = null; }
    if (cancelDownload) { cancelDownload(); cancelDownload = null; }
    st = { phase: 'idle', candidates: [], busyKey: '', error: null, failedKey: '', failed: null };
    done = {};
    fp = null;
  }
}
