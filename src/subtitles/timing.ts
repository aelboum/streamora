// Universal Subtitle Engine, S1: timing correction.
// A subtitle time maps to the video as  videoMs = subtitleMs × rate + offsetMs.
//  - offset: the manual nudge (and, in later phases, an alignment result);
//  - rate: frame-rate correction. A subtitle timed for a 25 fps (PAL, sped-up) release shown on a
//    23.976 fps file needs rate 25 / 23.976 ≈ 1.0427; without it, it drifts ~2.5 min over 1 h.
// Nothing here changes the cues themselves: translation and caching keep the original times.
import type { Cue } from './types.ts';

/** AUTO SYNC (phase 1): a moment the viewer confirmed: this subtitle time belongs at this video time. */
export interface SyncPoint {
  subMs: number;
  videoMs: number;
}

export interface Timing {
  offsetMs: number;
  rate: number;
  /**
   * AUTO SYNC reference points, sorted by subMs. When present they replace offsetMs: one point shifts
   * the subtitle through that point (keeping `rate`); two or more give straight pieces between the
   * points, continued past the first and last point with the slope of the nearest piece. Every
   * slope is positive (sync.ts checks it), so the cue order never changes and the map has an inverse.
   */
  points?: SyncPoint[];
}

export const NO_TIMING: Timing = { offsetMs: 0, rate: 1 };
export const NUDGE_STEP_MS = 500;
export const MAX_OFFSET_MS = 10 * 60000;
/** Frame rates found in releases (24000/1001 and 30000/1001 written out). */
export const KNOWN_FPS = [23.976, 24, 25, 29.97, 30];

function near(a: number, b: number): boolean { return Math.abs(a - b) < 0.02; }

/** Snaps a stated frame rate to a known one (23.98 → 23.976); 0 when unknown. */
export function knownFps(fps: number | null | undefined): number {
  if (!fps || !(fps > 0)) { return 0; }
  for (let i = 0; i < KNOWN_FPS.length; i++) { if (near(fps, KNOWN_FPS[i])) { return KNOWN_FPS[i]; } }
  return 0;
}

/** Rate for a subtitle timed at subFps shown on a videoFps file (1 when either is unknown). */
export function rateForFps(subFps: number | null | undefined, videoFps: number | null | undefined): number {
  const s = knownFps(subFps);
  const v = knownFps(videoFps);
  if (!s || !v || s === v) { return 1; }
  const r = (s === 23.976 ? 24000 / 1001 : s === 29.97 ? 30000 / 1001 : s) / (v === 23.976 ? 24000 / 1001 : v === 29.97 ? 30000 / 1001 : v);
  return r;
}

export interface RateSuggestion {
  rate: number;
  /** 'fps': both frame rates are known and differ. 'overrun': the subtitles run past the end of the
   *  video and one standard rate brings them inside. null: no correction suggested. */
  reason: 'fps' | 'overrun' | null;
}

/**
 * Suggests a frame-rate correction. Stated frame rates win. Otherwise only the safe signal is used:
 * cues that end after the video ends (a subtitle normally ends before the credits, so a short
 * subtitle proves nothing).
 */
export function suggestRate(cues: Cue[], videoDurationMs: number, subFps?: number | null, videoFps?: number | null): RateSuggestion {
  const byFps = rateForFps(subFps, videoFps);
  if (byFps !== 1) { return { rate: byFps, reason: 'fps' }; }
  if (!cues.length || !(videoDurationMs > 0)) { return { rate: 1, reason: null }; }
  let lastEnd = 0;
  for (let i = 0; i < cues.length; i++) { if (cues[i].endMs > lastEnd) { lastEnd = cues[i].endMs; } }
  if (lastEnd <= videoDurationMs * 1.02) { return { rate: 1, reason: null }; }
  // Rates below 1 shrink the subtitle clock: try the standard pairs, smallest change first.
  const candidates = [rateForFps(23.976, 25), rateForFps(24, 25), rateForFps(29.97, 30), rateForFps(23.976, 24)];
  candidates.sort(function (a, b) { return b - a; });
  for (let i = 0; i < candidates.length; i++) {
    if (lastEnd * candidates[i] <= videoDurationMs) { return { rate: candidates[i], reason: 'overrun' }; }
  }
  return { rate: 1, reason: null };
}

/** The timing moved by ms (positive = later), each shift clamped to ±MAX_OFFSET_MS. */
export function shifted(t: Timing, ms: number): Timing {
  const o = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, t.offsetMs + ms));
  if (!t.points || !t.points.length) { return { offsetMs: o, rate: t.rate }; }
  const pts: SyncPoint[] = [];
  for (let i = 0; i < t.points.length; i++) {
    const p = t.points[i];
    const v = p.subMs + Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, p.videoMs - p.subMs + ms));
    pts.push({ subMs: p.subMs, videoMs: v });
  }
  return { offsetMs: o, rate: t.rate, points: pts };
}

/** Offset after a nudge (±NUDGE_STEP_MS per press), clamped to ±MAX_OFFSET_MS. */
export function nudged(t: Timing, steps: number): Timing {
  return shifted(t, steps * NUDGE_STEP_MS);
}

function rateOf(t: Timing): number { return t.rate > 0 ? t.rate : 1; }

/** Index of the piece used for x (0 … n−2): the last point at or before x, kept inside the range. */
function piece(pts: SyncPoint[], x: number, byVideo: boolean): number {
  let lo = 0;
  let hi = pts.length - 2;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((byVideo ? pts[mid].videoMs : pts[mid].subMs) <= x) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return found;
}

/** Video position → subtitle clock (the inverse of the mapping above). */
export function toSubtitleMs(videoMs: number, t: Timing): number {
  const pts = t.points;
  if (pts && pts.length === 1) { return pts[0].subMs + (videoMs - pts[0].videoMs) / rateOf(t); }
  if (pts && pts.length > 1) {
    const i = piece(pts, videoMs, true);
    const a = pts[i];
    const b = pts[i + 1];
    return a.subMs + (videoMs - a.videoMs) * (b.subMs - a.subMs) / (b.videoMs - a.videoMs);
  }
  return (videoMs - t.offsetMs) / rateOf(t);
}

/** Subtitle clock → video position. */
export function toVideoMs(subMs: number, t: Timing): number {
  const pts = t.points;
  if (pts && pts.length === 1) { return pts[0].videoMs + (subMs - pts[0].subMs) * rateOf(t); }
  if (pts && pts.length > 1) {
    const i = piece(pts, subMs, false);
    const a = pts[i];
    const b = pts[i + 1];
    return a.videoMs + (subMs - a.subMs) * (b.videoMs - a.videoMs) / (b.subMs - a.subMs);
  }
  return subMs * rateOf(t) + t.offsetMs;
}

/** How much later (+) or earlier (−) than its own time the subtitle is shown at this video position. */
export function correctionAt(videoMs: number, t: Timing): number {
  return Math.round(videoMs - toSubtitleMs(videoMs, t));
}
