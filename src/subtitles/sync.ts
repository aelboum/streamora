// AUTO SYNC, phase 1 (docs: the AutoSync audit of 2026-12-04): correcting the timing of the
// external subtitle on screen, without AI, without a network and without touching the cues.
//
// What the TV can and cannot know: AVPlay (and Media3 on Android) give the app no audio samples and
// no video frames, and a subtitle's own times say nothing about whether they match the film. So the
// one-button sync works with a reference the viewer gives: the viewer picks a line in a short list
// and presses OK the moment that line is spoken. That moment is a SyncPoint (timing.ts):
//   - 1 point: constant offset (the frame-rate correction already in the timing is kept);
//   - 2 points: linear correction (offset + drift);
//   - 3 or more: straight pieces between the points (piecewise-linear, no jumps).
// A point close to an existing one replaces it (the viewer synced the same scene again). A point
// that would make any piece run faster or slower than MIN_SLOPE…MAX_SLOPE is not believed together
// with the old points: they are dropped and the new point alone is used (kind 'restart'), so an
// unlikely drift is never applied silently.
//
// Cost: no copies of the cues; the scheduler maps times when it looks a cue up (O(log points)).
import type { CueTrack } from './scheduler.ts';
import type { SyncPoint, Timing } from './timing.ts';
import { MAX_OFFSET_MS, toSubtitleMs, toVideoMs } from './timing.ts';

/** Points closer than this on the subtitle clock are the same scene: the new one replaces the old. */
export const MIN_GAP_MS = 60000;
export const MAX_POINTS = 8;
/** Slowest / fastest piece believed (frame-rate mixes stay within ±4.3 %). */
export const MIN_SLOPE = 0.85;
export const MAX_SLOPE = 1.15;
/**
 * Time between hearing a line and the OK press reaching the app (reaction + remote), taken off the
 * press moment. Not measured on the TV yet.
 */
export const REACTION_MS = 300;
/** Manual steps (fine, normal, quick); OK on the shift row moves to the next one. */
export const SYNC_STEPS = [100, 500, 1000];
/** How far around the current moment the list of lines reaches (subtitle clock), and its size. */
export const PICK_WINDOW_MS = 120000;
export const MAX_PICK_ROWS = 30;
const MAX_PICK_CHARS = 70;

export type SyncKind = 'offset' | 'drift' | 'restart';

export interface SyncResult {
  timing: Timing;
  kind: SyncKind;
  /** Reference points now in use. */
  points: number;
}

function slopeOk(a: SyncPoint, b: SyncPoint): boolean {
  if (!(b.subMs > a.subMs)) { return false; }
  const s = (b.videoMs - a.videoMs) / (b.subMs - a.subMs);
  return s >= MIN_SLOPE && s <= MAX_SLOPE;
}

/**
 * Adds the reference "subMs belongs at videoMs" to the timing. null when the point is unusable
 * (not a number, negative, or a shift beyond MAX_OFFSET_MS).
 */
export function addSyncPoint(t: Timing, subMs: number, videoMs: number): SyncResult | null {
  if (!isFinite(subMs) || !isFinite(videoMs) || subMs < 0 || videoMs < 0) { return null; }
  if (Math.abs(videoMs - subMs) > MAX_OFFSET_MS) { return null; }
  const p: SyncPoint = { subMs: Math.round(subMs), videoMs: Math.round(videoMs) };
  const pts: SyncPoint[] = [];
  const old = t.points || [];
  for (let i = 0; i < old.length; i++) { if (Math.abs(old[i].subMs - p.subMs) >= MIN_GAP_MS) { pts.push({ subMs: old[i].subMs, videoMs: old[i].videoMs }); } }
  pts.push(p);
  pts.sort(function (a, b) { return a.subMs - b.subMs; });
  let ok = true;
  for (let i = 0; i < pts.length - 1; i++) { if (!slopeOk(pts[i], pts[i + 1])) { ok = false; break; } }
  if (!ok) {
    return { timing: { offsetMs: p.videoMs - p.subMs, rate: t.rate, points: [p] }, kind: old.length ? 'restart' : 'offset', points: 1 };
  }
  // Too many points: drop the old one closest to a neighbour (it adds the least).
  while (pts.length > MAX_POINTS) {
    let drop = -1;
    let gap = Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i] === p) { continue; }
      const g = Math.min(i > 0 ? pts[i].subMs - pts[i - 1].subMs : Infinity, i < pts.length - 1 ? pts[i + 1].subMs - pts[i].subMs : Infinity);
      if (g < gap) { gap = g; drop = i; }
    }
    pts.splice(drop, 1);
  }
  return { timing: { offsetMs: p.videoMs - p.subMs, rate: t.rate, points: pts }, kind: pts.length > 1 ? 'drift' : 'offset', points: pts.length };
}

/** One line of the AUTO SYNC list: when it starts on the subtitle clock, and its text on one row. */
export interface PickLine {
  subMs: number;
  text: string;
  /** Where the subtitle shows it now, relative to the playback position (ms; negative = already shown). */
  inMs: number;
}

/**
 * The lines around the current moment for the AUTO SYNC list, in order, and the row to focus:
 * the line most recently started, else the first. Each cue counts from its own start, also where
 * cues overlap.
 */
export function pickLines(track: CueTrack, videoMs: number, t: Timing): { lines: PickLine[]; focus: number } {
  const now = toSubtitleMs(videoMs, t);
  const all: PickLine[] = [];
  const src = track.lines || segmentLines(track);
  for (let i = 0; i < src.length; i++) {
    const s = src[i].startMs;
    if (s < now - PICK_WINDOW_MS || s > now + PICK_WINDOW_MS) { continue; }
    const text = src[i].text;
    if (i > 0 && src[i - 1].startMs === s && src[i - 1].text === text) { continue; }
    let one = text.replace(/\s*\n\s*/g, ' / ').replace(/<[^>]*>/g, '');
    if (one.length > MAX_PICK_CHARS) { one = one.slice(0, MAX_PICK_CHARS - 1) + '…'; }
    all.push({ subMs: s, text: one, inMs: Math.round(toVideoMs(s, t) - videoMs) });
  }
  let focus = 0;
  for (let i = 0; i < all.length; i++) {
    focus = i;
    const end = i + 1 < all.length ? all[i + 1].subMs : Infinity;
    if (end > now) { break; }
  }
  // At most MAX_PICK_ROWS, centred on the focused line.
  const from = Math.max(0, Math.min(focus - (MAX_PICK_ROWS >> 1), all.length - MAX_PICK_ROWS));
  const lines = all.slice(from, from + MAX_PICK_ROWS);
  return { lines: lines, focus: lines.length ? focus - from : 0 };
}

/** Lines from the segments when a track carries no cue list: a piece that only continues the one before is left out. */
function segmentLines(track: CueTrack): Array<{ startMs: number; text: string }> {
  const out: Array<{ startMs: number; text: string }> = [];
  for (let i = 0; i < track.starts.length; i++) {
    if (i > 0 && track.ends[i - 1] === track.starts[i] && track.texts[i].indexOf(track.texts[i - 1]) === 0) { continue; }
    out.push({ startMs: track.starts[i], text: track.texts[i] });
  }
  return out;
}

/** "−8.0 s" / "+0.5 s" / "0.0 s" (one decimal; `dec` = the language's decimal sign). */
export function formatShift(ms: number, dec?: string): string {
  const s = Math.round(ms / 100) / 10;
  return (s > 0 ? '+' : s < 0 ? '−' : '') + Math.abs(s).toFixed(1).replace('.', dec || '.') + ' s';
}
