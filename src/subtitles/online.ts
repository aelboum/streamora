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
import type { ProviderError, SubtitleCandidate, SubtitleProvider } from './types.ts';
import type { SubtitleService } from './service.ts';
import type { OnlineTitle } from './opensubtitles.ts';
import { onlineQuery } from './opensubtitles.ts';
import { searchAll } from './providers.ts';
import { parseSubtitle } from './parse.ts';
import { buildTrack } from './scheduler.ts';
import { suggestRate } from './timing.ts';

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
}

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
}

export interface OnlineSubtitles {
  /** True when a search can be built for the playing title. */
  available(): boolean;
  state(): OnlineState;
  /** Handles a menu key ('act:…'); false when it is not one of ours. */
  activate(key: string): boolean;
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
  let cancelSearch: (() => void) | null = null;
  let cancelDownload: (() => void) | null = null;
  /** Downloaded in this title: candidate key → external key. */
  let done: Record<string, string> = {};
  let dead = false;

  function changed(): void { if (!dead) { d.onChange(); } }

  function blocked(): number {
    const now = d.now();
    let until = Math.max(blockedUntil(st.error, now), blockedUntil(st.failed, now));
    for (let i = 0; i < d.providers.length; i++) {
      const s = d.providers[i].status();
      until = Math.max(until, blockedUntil(s.lastError, now));
      if (s.quotaRemaining === 0 && s.resetAt && s.resetAt > now) { until = Math.max(until, s.resetAt); }
    }
    return until;
  }

  function search(): void {
    const t = d.title();
    const q = t ? onlineQuery(t, d.languages()) : null;
    if (!q || st.phase === 'searching' || blocked()) { return; }
    const my = ++gen;
    st = { phase: 'searching', candidates: [], busyKey: st.busyKey, error: null, failedKey: '', failed: null };
    changed();
    const job = searchAll(d.providers, q, { now: d.now, setTimer: d.setTimer, clearTimer: d.clearTimer, timeoutMs: ONLINE_SEARCH_LIMIT_MS });
    cancelSearch = job.cancel;
    job.result.then(function (r) {
      if (my !== gen || dead) { return; }
      cancelSearch = null;
      const list: SubtitleCandidate[] = [];
      for (let i = 0; i < r.candidates.length; i++) { if (!done[candidateKey(r.candidates[i])]) { list.push(r.candidates[i]); } }
      byLanguage(list, q.languages);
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
        error: list.length || anyOk ? null : err || { kind: 'unavailable', message: 'none' }, failedKey: '', failed: null
      };
      changed();
    });
  }

  function pick(c: SubtitleCandidate): void {
    const ck = candidateKey(c);
    if (done[ck]) { d.service.select(done[ck], d.tracks()); d.onSelected(c.language); changed(); return; }
    // One download at a time; nothing while the provider is blocked.
    if (st.busyKey || blocked()) { return; }
    let provider: SubtitleProvider | null = null;
    for (let i = 0; i < d.providers.length; i++) { if (d.providers[i].id === c.provider) { provider = d.providers[i]; } }
    if (!provider) { return; }
    const my = gen;
    st.busyKey = ck;
    st.failedKey = '';
    st.failed = null;
    changed();
    const job = provider.download(c);
    cancelDownload = job.cancel;
    job.result.then(function (r) {
      if (my !== gen || dead) { return; }
      cancelDownload = null;
      st.busyKey = '';
      if (!r.ok) { st.failedKey = ck; st.failed = r.error; changed(); return; }
      // Validation before the shared service sees it (S3 requirement 10).
      const parsed = parseSubtitle(r.text, r.format);
      if (!parsed.ok || !parsed.cues.length) { st.failedKey = ck; st.failed = { kind: 'invalid', message: parsed.error || 'no-cues' }; changed(); return; }
      const rate = suggestRate(parsed.cues, d.durationMs(), c.fps);
      const xk = externalKey(c);
      d.service.addExternal({
        key: xk, provider: d.providerName(c.provider), language: c.language, format: parsed.format || r.format, forced: c.forced,
        hearingImpaired: c.hearingImpaired, name: c.releaseName, track: buildTrack(parsed.cues),
        timing: rate.reason ? { offsetMs: 0, rate: rate.rate } : undefined
      });
      done[ck] = xk;
      const keep: SubtitleCandidate[] = [];
      for (let i = 0; i < st.candidates.length; i++) { if (candidateKey(st.candidates[i]) !== ck) { keep.push(st.candidates[i]); } }
      st.candidates = keep;
      if (!keep.length && st.phase === 'results') { st.phase = 'idle'; }
      d.service.select(xk, d.tracks());
      d.onSelected(c.language);
      changed();
    });
  }

  return {
    available: function () {
      const t = d.title();
      return !!d.providers.length && !!t && !!onlineQuery(t, d.languages());
    },
    state: function () {
      return { phase: st.phase, candidates: st.candidates.slice(), busyKey: st.busyKey, error: st.error, failedKey: st.failedKey, failed: st.failed };
    },
    activate: function (key) {
      if (key.indexOf('act:') !== 0) { return false; }
      if (dead) { return true; }
      if (key === SEARCH_KEY) { search(); return true; }
      for (let i = 0; i < st.candidates.length; i++) {
        if (candidateKey(st.candidates[i]) === key) { pick(st.candidates[i]); return true; }
      }
      return true;
    },
    reset: reset,
    destroy: function () {
      reset();
      dead = true;
    }
  };

  function reset(): void {
    gen++;
    if (cancelSearch) { cancelSearch(); cancelSearch = null; }
    if (cancelDownload) { cancelDownload(); cancelDownload = null; }
    st = { phase: 'idle', candidates: [], busyKey: '', error: null, failedKey: '', failed: null };
    done = {};
  }
}
