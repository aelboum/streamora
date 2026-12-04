// Universal Subtitle Engine, S1: cue scheduler for external subtitles.
// The players draw subtitles from one text event ({type:'subtitle', text}, src/player/engine.ts); an
// external file only needs the right text at the right moment. The player screen reports the
// playback position about once a second (vod-player-screen tick); between reports the scheduler
// moves its own clock forward and wakes up exactly at the next cue boundary.
//
// Memory: the cues become one flat, non-overlapping list (overlapping cues are shown together), about
// 2 small entries per cue: ~1,500 cues for a 2-hour film. Nothing is kept after destroy().
import type { Cue } from './types.ts';
import { NO_TIMING, nudged, toSubtitleMs, toVideoMs } from './timing.ts';
import type { Timing } from './timing.ts';

/** Non-overlapping segments on the subtitle clock, sorted by start. */
export interface CueTrack {
  starts: number[];
  ends: number[];
  texts: string[];
  /**
   * AUTO SYNC: where each cue starts (sorted), for the list of lines to sync on: overlapping cues
   * merge into segments above, which would hide the real start of the second cue. The texts are the
   * same strings as the cues' (no copies).
   */
  lines?: Array<{ startMs: number; text: string }>;
}

/** Flattens cues into segments; where cues overlap, their texts are shown together (first-started on top). */
export function buildTrack(cues: Cue[]): CueTrack {
  const bounds: number[] = [];
  for (let i = 0; i < cues.length; i++) { bounds.push(cues[i].startMs, cues[i].endMs); }
  bounds.sort(function (a, b) { return a - b; });
  const track: CueTrack = { starts: [], ends: [], texts: [], lines: [] };
  for (let i = 0; i < cues.length; i++) {
    if (cues[i].endMs > cues[i].startMs && track.lines) { track.lines.push({ startMs: cues[i].startMs, text: cues[i].text }); }
  }
  let next = 0; // first cue not yet started (cues are sorted by start)
  const active: Cue[] = [];
  for (let b = 0; b < bounds.length - 1; b++) {
    const from = bounds[b];
    const to = bounds[b + 1];
    if (to <= from) { continue; }
    while (next < cues.length && cues[next].startMs <= from) { active.push(cues[next]); next++; }
    for (let k = active.length - 1; k >= 0; k--) { if (active[k].endMs <= from) { active.splice(k, 1); } }
    if (!active.length) { continue; }
    const parts: string[] = [];
    for (let k = 0; k < active.length; k++) { if (parts.indexOf(active[k].text) < 0) { parts.push(active[k].text); } }
    const text = parts.join('\n');
    const n = track.starts.length;
    if (n && track.ends[n - 1] === from && track.texts[n - 1] === text) {
      track.ends[n - 1] = to;
    } else {
      track.starts.push(from); track.ends.push(to); track.texts.push(text);
    }
  }
  return track;
}

/** Index of the segment containing t, or -1. Binary search: O(log n). */
export function segmentAt(track: CueTrack, t: number): number {
  let lo = 0;
  let hi = track.starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (track.starts[mid] <= t) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return found >= 0 && t < track.ends[found] ? found : -1;
}

/** Index of the first segment starting after t, or -1. */
function nextStart(track: CueTrack, t: number): number {
  let lo = 0;
  let hi = track.starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (track.starts[mid] > t) { found = mid; hi = mid - 1; } else { lo = mid + 1; }
  }
  return found;
}

export interface SchedulerDeps {
  track: CueTrack;
  /** Text to draw ('' clears), same meaning as the engine's subtitle event. Called only on change. */
  emit(text: string): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
  timing?: Timing;
}

export interface CueScheduler {
  /** A position report from the player. playing=false while paused, buffering or seeking. */
  update(positionMs: number, playing: boolean): void;
  setTiming(t: Timing): void;
  timing(): Timing;
  /** ±steps of NUDGE_STEP_MS; returns the new timing. */
  nudge(steps: number): Timing;
  /** The text on screen now. */
  text(): string;
  /** AUTO SYNC: the playback position the scheduler runs on now (between the 1 s reports); −1 before the first. */
  clock(): number;
  /** Stops timers and clears the text. */
  destroy(): void;
}

/** A report this far behind the running clock is a seek; less is report jitter and is ignored. */
export const JITTER_MS = 350;
/** Wake at least this often while playing, even between distant cues. */
const MAX_SLEEP_MS = 2000;
const MIN_SLEEP_MS = 15;

function copyTiming(t: Timing): Timing {
  const c: Timing = { offsetMs: t.offsetMs, rate: t.rate > 0 ? t.rate : 1 };
  if (t.points && t.points.length) {
    c.points = [];
    for (let i = 0; i < t.points.length; i++) { c.points.push({ subMs: t.points[i].subMs, videoMs: t.points[i].videoMs }); }
  }
  return c;
}

export function createCueScheduler(d: SchedulerDeps): CueScheduler {
  let timing: Timing = copyTiming(d.timing || NO_TIMING);
  let anchorPos = 0;
  let anchorAt = 0;
  let playing = false;
  let known = false;
  let shown = '';
  let timer: unknown = null;
  let dead = false;

  function position(): number {
    return playing ? anchorPos + (d.now() - anchorAt) : anchorPos;
  }

  function clearWake(): void {
    if (timer !== null) { d.clearTimer(timer); timer = null; }
  }

  function show(text: string): void {
    if (text !== shown) { shown = text; d.emit(text); }
  }

  function render(): void {
    clearWake();
    if (dead || !known) { return; }
    const t = toSubtitleMs(position(), timing);
    const i = segmentAt(d.track, t);
    show(i >= 0 ? d.track.texts[i] : '');
    if (!playing) { return; }
    // Next boundary on the subtitle clock, converted back to video ms.
    let boundary = -1;
    if (i >= 0) { boundary = d.track.ends[i]; } else {
      const n = nextStart(d.track, t);
      if (n >= 0) { boundary = d.track.starts[n]; }
    }
    let sleep = boundary >= 0 ? toVideoMs(boundary, timing) - position() : MAX_SLEEP_MS;
    sleep = Math.max(MIN_SLEEP_MS, Math.min(MAX_SLEEP_MS, Math.ceil(sleep)));
    timer = d.setTimer(function () { timer = null; render(); }, sleep);
  }

  function setTiming(t: Timing): void {
    if (dead) { return; }
    anchorPos = position();
    anchorAt = d.now();
    timing = copyTiming(t);
    render();
  }

  return {
    update: function (positionMs: number, isPlaying: boolean): void {
      if (dead || !(positionMs >= 0)) { return; }
      const est = position();
      // Keep the running clock when the report is only slightly behind it (no flicker at boundaries).
      const keep = known && playing && isPlaying && positionMs < est && est - positionMs < JITTER_MS;
      anchorPos = keep ? est : positionMs;
      anchorAt = d.now();
      playing = isPlaying;
      known = true;
      render();
    },
    setTiming: setTiming,
    timing: function (): Timing { return copyTiming(timing); },
    nudge: function (steps: number): Timing {
      const t = nudged(timing, steps);
      setTiming(t);
      return t;
    },
    text: function (): string { return shown; },
    clock: function (): number { return known ? position() : -1; },
    destroy: function (): void {
      if (dead) { return; }
      clearWake();
      show('');
      dead = true;
    }
  };
}
