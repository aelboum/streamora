// Remembered online subtitle choice per title (2026-12-01, part of S6).
//
// Kept in the TV's key-value store: WHICH subtitle the viewer chose for a title (provider, file id,
// language, release, film) and the timing shift they applied — never the subtitle text (owner rule:
// no persistent subtitle storage). Next time the menu offers it at the top; one OK loads it again
// (a normal download under all quota rules, no search) with the saved shift applied.
// Choosing a subtitle from the file or "Off" for that title forgets it.
// AUTO SYNC (2026-12-04): the reference points the viewer set are kept with the shift.
import type { KeyValueStore } from '../storage/kv-store.ts';
import type { SubtitleCandidate } from './types.ts';
import type { SyncPoint, Timing } from './timing.ts';
import { MAX_POINTS } from './sync.ts';

const KEY = 'subs.chosen';
/** Titles remembered at most (the oldest are dropped). */
export const MAX_REMEMBERED = 200;
const MAX_OFFSET_MS = 600000;

export interface RememberedChoice {
  provider: string;
  id: string;
  language: string;
  release: string;
  forced: boolean;
  hearingImpaired: boolean;
  featureTitle: string;
  featureYear: number | null;
  offsetMs: number;
  /** AUTO SYNC reference points as [subMs, videoMs, subMs, videoMs, …] (absent: none). */
  points?: number[];
  /** When it was chosen or adjusted (epoch ms). */
  at: number;
}

interface Stored { v: 1; items: Record<string, RememberedChoice> }

function str(x: unknown, max: number): string { return typeof x === 'string' ? x.slice(0, max) : ''; }

function valid(x: unknown): x is RememberedChoice {
  const c = x as RememberedChoice;
  return !!c && typeof c === 'object' && typeof c.provider === 'string' && /^[a-z0-9-]{1,32}$/.test(c.provider) &&
    typeof c.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(c.id) && typeof c.language === 'string' && /^[a-z]{2}(-[a-z]{2})?$/.test(c.language) &&
    typeof c.offsetMs === 'number' && Math.abs(c.offsetMs) <= MAX_OFFSET_MS && typeof c.at === 'number' &&
    (c.points === undefined || validPoints(c.points));
}

function validPoints(p: unknown): boolean {
  if (!Array.isArray(p) || p.length < 2 || p.length > 2 * MAX_POINTS || p.length % 2) { return false; }
  for (let i = 0; i < p.length; i++) { if (typeof p[i] !== 'number' || !isFinite(p[i]) || p[i] < 0) { return false; } }
  for (let i = 2; i < p.length; i += 2) { if (!(p[i] > p[i - 2]) || !(p[i + 1] > p[i - 1])) { return false; } }
  return true;
}

/** The AUTO SYNC points of a remembered choice; null when it has none. */
export function pointsOf(r: RememberedChoice): SyncPoint[] | null {
  if (!r.points || !validPoints(r.points)) { return null; }
  const out: SyncPoint[] = [];
  for (let i = 0; i < r.points.length; i += 2) { out.push({ subMs: r.points[i], videoMs: r.points[i + 1] }); }
  return out;
}

function isStored(x: unknown): x is Stored {
  const s = x as Stored;
  return !!s && typeof s === 'object' && s.v === 1 && !!s.items && typeof s.items === 'object';
}

export interface ChoiceStore {
  get(title: string): RememberedChoice | null;
  /** Remembers the subtitle now on screen for this title (shift 0 unless given). */
  set(title: string, c: SubtitleCandidate, offsetMs?: number): void;
  /** Updates the shift of the remembered choice (after "earlier" / "later"). */
  setOffset(title: string, offsetMs: number): void;
  /** AUTO SYNC: remembers the whole timing (shift and reference points) of the remembered choice. */
  setTiming(title: string, t: Timing): void;
  forget(title: string): void;
}

export function createChoiceStore(kv: KeyValueStore, now: () => number): ChoiceStore {
  function load(): Stored {
    const s = kv.get<Stored>(KEY, isStored, { v: 1, items: {} });
    const items: Record<string, RememberedChoice> = {};
    for (const k in s.items) {
      if (Object.prototype.hasOwnProperty.call(s.items, k) && k.length <= 200 && valid(s.items[k])) { items[k] = s.items[k]; }
    }
    return { v: 1, items: items };
  }
  function save(s: Stored): void {
    const keys: string[] = [];
    for (const k in s.items) { if (Object.prototype.hasOwnProperty.call(s.items, k)) { keys.push(k); } }
    if (keys.length > MAX_REMEMBERED) {
      keys.sort(function (a, b) { return s.items[a].at - s.items[b].at; });
      for (let i = 0; i < keys.length - MAX_REMEMBERED; i++) { delete s.items[keys[i]]; }
    }
    kv.set(KEY, s);
  }
  return {
    get: function (title) {
      if (!title) { return null; }
      const s = load();
      return Object.prototype.hasOwnProperty.call(s.items, title) ? s.items[title] : null;
    },
    set: function (title, c, offsetMs) {
      if (!title) { return; }
      const s = load();
      const off = typeof offsetMs === 'number' ? Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, offsetMs)) : 0;
      const r: RememberedChoice = {
        provider: c.provider, id: c.id, language: c.language, release: str(c.releaseName, 120), forced: !!c.forced, hearingImpaired: !!c.hearingImpaired,
        featureTitle: str(c.featureTitle, 120), featureYear: typeof c.featureYear === 'number' ? c.featureYear : null, offsetMs: off, at: now()
      };
      if (!valid(r)) { return; }
      s.items[title] = r;
      save(s);
    },
    setOffset: function (title, offsetMs) {
      if (!title) { return; }
      const s = load();
      const r = s.items[title];
      if (!r) { return; }
      r.offsetMs = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, offsetMs));
      r.at = now();
      save(s);
    },
    setTiming: function (title, tm) {
      if (!title) { return; }
      const s = load();
      const r = s.items[title];
      if (!r) { return; }
      r.offsetMs = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(tm.offsetMs)));
      const flat: number[] = [];
      if (tm.points) { for (let i = 0; i < tm.points.length; i++) { flat.push(Math.round(tm.points[i].subMs), Math.round(tm.points[i].videoMs)); } }
      if (flat.length && validPoints(flat)) { r.points = flat; } else { delete r.points; }
      r.at = now();
      save(s);
    },
    forget: function (title) {
      if (!title) { return; }
      const s = load();
      if (!Object.prototype.hasOwnProperty.call(s.items, title)) { return; }
      delete s.items[title];
      save(s);
    }
  };
}

/** The remembered choice as a candidate the online controller can load (no search needed). */
export function candidateOf(r: RememberedChoice): SubtitleCandidate {
  return {
    provider: r.provider, id: r.id, language: r.language, format: 'srt', forced: r.forced, hearingImpaired: r.hearingImpaired, releaseName: r.release,
    fps: null, hashMatch: false, downloads: 0, confidence: 0, featureTitle: r.featureTitle, featureYear: r.featureYear
  };
}
