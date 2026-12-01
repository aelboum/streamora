// Universal Subtitle Engine, S1: timing correction.
// A subtitle time maps to the video as  videoMs = subtitleMs × rate + offsetMs.
//  - offset: the manual nudge (and, in later phases, an alignment result);
//  - rate: frame-rate correction. A subtitle timed for a 25 fps (PAL, sped-up) release shown on a
//    23.976 fps file needs rate 25 / 23.976 ≈ 1.0427; without it, it drifts ~2.5 min over 1 h.
// Nothing here changes the cues themselves: translation and caching keep the original times.
import type { Cue } from './types.ts';

export interface Timing {
  offsetMs: number;
  rate: number;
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

/** Offset after a nudge (±NUDGE_STEP_MS per press), clamped to ±MAX_OFFSET_MS. */
export function nudged(t: Timing, steps: number): Timing {
  const o = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, t.offsetMs + steps * NUDGE_STEP_MS));
  return { offsetMs: o, rate: t.rate };
}

/** Video position → subtitle clock (the inverse of the mapping above). */
export function toSubtitleMs(videoMs: number, t: Timing): number {
  return (videoMs - t.offsetMs) / (t.rate > 0 ? t.rate : 1);
}

/** Subtitle clock → video position. */
export function toVideoMs(subMs: number, t: Timing): number {
  return subMs * (t.rate > 0 ? t.rate : 1) + t.offsetMs;
}
