// Universal Subtitle Engine, S2: one subtitle service per player screen.
//
// The service lists every subtitle the viewer can pick: first the subtitles inside the file (the
// engine's text tracks, already merged with the file's own track table by media-probe /
// track-info.mergeProbe), then external subtitles (S3 onwards; none exist yet). It also owns the
// choice between them, so only one subtitle source can ever reach the screen:
//   - an embedded track is chosen on the engine (selectEmbedded), which draws its cues through the
//     engine's {type:'subtitle'} event, as before S2;
//   - an external subtitle switches the engine's subtitles off first and then runs a cue scheduler
//     (scheduler.ts) on the playback position. While it is on, cue text coming from the engine is
//     ignored (text()), and an embedded track the engine turns back on is switched off again
//     (syncTracks()), so two subtitle tracks are never shown together.
// The embedded selection itself stays the engine's: the service never keeps its own copy of it.
// No network, no storage: preferences stay in services/track-prefs.ts.
import type { MediaTrack } from '../player/engine.ts';
import type { SubtitleFormat } from './types.ts';
import type { CueTrack, CueScheduler } from './scheduler.ts';
import { createCueScheduler } from './scheduler.ts';
import type { Timing } from './timing.ts';
import { NO_TIMING } from './timing.ts';

/** Key of the "Off" choice. */
export const OFF_KEY = 'off';
/** Codecs of picture-based subtitles (drawn by the engine, never as text cues). */
const IMAGE_CODECS: Record<string, boolean> = { pgs: true, vobsub: true, dvbsub: true };
/** How often the engine may turn an embedded track back on while an external one is shown. */
const MAX_REASSERT = 3;

export type SubtitleSource = 'embedded' | 'external';

/** One row of the subtitle menu (apart from "Off"). */
export interface SubtitleOption {
  source: SubtitleSource;
  /** Unique in the list: 'e:<engine id>' for embedded, the external subtitle's own key otherwise. */
  key: string;
  /** Engine track id (embedded); −1 for external. */
  trackId: number;
  /** ISO 639 code ('' when unknown). */
  language: string;
  /** false when the language may be cut short (AVPlay's two letters). */
  langExact: boolean;
  /** Codec as the file states it (srt, ass, pgs, …) or the external format; '' when unknown. */
  format: string;
  forced: boolean;
  hearingImpaired: boolean;
  /** Picture-based subtitles (PGS, VobSub, DVB). */
  image: boolean;
  /** Track name stated by the file, or the release name of an external subtitle. */
  name: string;
  /** '' for embedded; the provider id for external. */
  provider: string;
  selected: boolean;
  /** Embedded: the engine track (row labels are made from it exactly as before S2). */
  track: MediaTrack | null;
}

/** An external subtitle ready to show: already downloaded and parsed (S3 adds the sources). */
export interface ExternalSubtitle {
  key: string;
  provider: string;
  language: string;
  format: SubtitleFormat;
  forced: boolean;
  hearingImpaired: boolean;
  name: string;
  track: CueTrack;
  timing?: Timing;
  /** AUTO SYNC "reset": the timing to go back to (the automatic frame-rate correction); none = the file's own times. */
  resetTiming?: Timing;
}

export interface ActiveSubtitle {
  source: 'off' | SubtitleSource;
  /** Engine track id when embedded, −1 otherwise. */
  trackId: number;
  /** Option key, OFF_KEY when off. */
  key: string;
}

export interface SubtitleServiceDeps {
  /** Selects an embedded text track on the engine; −1 turns the engine's subtitles off. */
  selectEmbedded(id: number): void;
  /** The text to draw changed outside an engine event (an external cue started or ended). */
  onText(): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
}

export interface SubtitleService {
  /** Menu rows: embedded tracks in file order, then external subtitles in the order added. */
  options(tracks: MediaTrack[]): SubtitleOption[];
  /** The current choice (embedded read from `tracks`). */
  active(tracks: MediaTrack[]): ActiveSubtitle;
  /** Picks a row by key (OFF_KEY = off). false when the key is not in the list. */
  select(key: string, tracks: MediaTrack[]): boolean;
  /** Text to draw, given the engine's last cue: the external cue while an external subtitle is on. */
  text(engineText: string): string;
  /** Playback position report (from the player state); repeated identical reports are ignored. */
  position(positionMs: number, playing: boolean): void;
  /** The engine's track list changed: keeps the engine's subtitles off while an external one is on. */
  syncTracks(tracks: MediaTrack[]): void;
  addExternal(x: ExternalSubtitle): void;
  removeExternal(key: string): void;
  /** Timing nudge of the external subtitle on screen (±500 ms steps); null when none is on. */
  nudge(steps: number): Timing | null;
  /** build 2: timing of the external subtitle on screen; null when none is on. */
  externalTiming(): Timing | null;
  /** AUTO SYNC: new timing for the external subtitle on screen (applied at once); false when none is on. */
  setExternalTiming(t: Timing): boolean;
  /** AUTO SYNC: the reset timing of the external subtitle on screen; null when none is on. */
  externalResetTiming(): Timing | null;
  /** AUTO SYNC: the cues and running position of the external subtitle on screen; null when none is on. */
  externalTrack(): { track: CueTrack; clockMs: number } | null;
  /** New title: external subtitles are dropped; the embedded choice follows the new file. */
  reset(): void;
  destroy(): void;
}

export function embeddedKey(id: number): string { return 'e:' + id; }

function anyEmbeddedOn(tracks: MediaTrack[]): boolean {
  for (let i = 0; i < tracks.length; i++) { if (tracks[i].kind === 'text' && tracks[i].selected) { return true; } }
  return false;
}

export function createSubtitleService(d: SubtitleServiceDeps): SubtitleService {
  let externals: ExternalSubtitle[] = [];
  /** Key of the external subtitle on screen; '' when the engine (or nothing) has the subtitles. */
  let extKey = '';
  let sched: CueScheduler | null = null;
  let extText = '';
  let lastPos = -1;
  let lastPlaying = false;
  let reasserts = 0;
  let dead = false;
  /**
   * The engine's last cue while an external subtitle was on. After switching back it is not drawn
   * (it may belong to a track that is off now) until the engine sends its next cue.
   */
  let mutedEngine: string | null = null;

  function findExternal(key: string): ExternalSubtitle | null {
    for (let i = 0; i < externals.length; i++) { if (externals[i].key === key) { return externals[i]; } }
    return null;
  }

  function stopExternal(): void {
    const had = extKey !== '' || extText !== '';
    // AUTO SYNC: the timing set while it was on stays with the subtitle for this title.
    const cur = sched && extKey ? findExternal(extKey) : null;
    if (cur && sched) { cur.timing = sched.timing(); }
    // Cleared before the scheduler's own final '' so the screen is told once, below.
    const s = sched;
    sched = null;
    extKey = '';
    extText = '';
    if (s) { s.destroy(); }
    if (had) { d.onText(); }
  }

  function startExternal(x: ExternalSubtitle): void {
    extKey = x.key;
    extText = '';
    reasserts = 0;
    sched = createCueScheduler({
      track: x.track,
      timing: x.timing,
      now: d.now,
      setTimer: d.setTimer,
      clearTimer: d.clearTimer,
      emit: function (text: string) {
        if (dead || extKey !== x.key) { return; }
        extText = text;
        d.onText();
      }
    });
    if (lastPos >= 0) { sched.update(lastPos, lastPlaying); }
    // Whatever the engine drew is replaced at once (by the external cue, or by nothing).
    d.onText();
  }

  const svc: SubtitleService = {
    options: function (tracks) {
      const out: SubtitleOption[] = [];
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (t.kind !== 'text') { continue; }
        const codec = t.codec || '';
        out.push({
          source: 'embedded', key: embeddedKey(t.id), trackId: t.id, language: t.language || '', langExact: t.langExact !== false,
          format: codec, forced: !!t.forced, hearingImpaired: !!t.sdh, image: !!IMAGE_CODECS[codec], name: t.name || '', provider: '',
          selected: !extKey && t.selected, track: t
        });
      }
      for (let i = 0; i < externals.length; i++) {
        const x = externals[i];
        out.push({
          source: 'external', key: x.key, trackId: -1, language: x.language, langExact: true, format: x.format, forced: x.forced,
          hearingImpaired: x.hearingImpaired, image: false, name: x.name, provider: x.provider, selected: extKey === x.key, track: null
        });
      }
      return out;
    },
    active: function (tracks) {
      if (extKey) { return { source: 'external', trackId: -1, key: extKey }; }
      for (let i = 0; i < tracks.length; i++) {
        if (tracks[i].kind === 'text' && tracks[i].selected) { return { source: 'embedded', trackId: tracks[i].id, key: embeddedKey(tracks[i].id) }; }
      }
      return { source: 'off', trackId: -1, key: OFF_KEY };
    },
    select: function (key, tracks) {
      if (dead) { return false; }
      if (key === OFF_KEY) {
        // Always told to the engine, as before S2 (its own flags may lag behind what it draws).
        stopExternal();
        d.selectEmbedded(-1);
        return true;
      }
      const x = findExternal(key);
      if (x) {
        if (extKey === x.key) { return true; }
        // Engine subtitles off first, then the external cues: never both on screen.
        stopExternal();
        d.selectEmbedded(-1);
        startExternal(x);
        return true;
      }
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (t.kind === 'text' && embeddedKey(t.id) === key) {
          // External cues cleared first; the engine draws the embedded track from here on.
          stopExternal();
          d.selectEmbedded(t.id);
          return true;
        }
      }
      return false;
    },
    text: function (engineText) {
      if (extKey) { mutedEngine = engineText; return extText; }
      if (mutedEngine !== null) {
        if (engineText && engineText === mutedEngine) { return ''; }
        mutedEngine = null;
      }
      return engineText;
    },
    position: function (positionMs, playing) {
      if (dead || !(positionMs >= 0)) { return; }
      if (positionMs === lastPos && playing === lastPlaying) { return; }
      lastPos = positionMs;
      lastPlaying = playing;
      if (sched) { sched.update(positionMs, playing); }
    },
    syncTracks: function (tracks) {
      if (dead || !extKey || !anyEmbeddedOn(tracks)) { return; }
      // The engine turned a subtitle track on by itself while an external one is shown. Its cues are
      // already ignored (text()); switch it off again, a few times at most (no loop with the engine).
      if (reasserts >= MAX_REASSERT) { return; }
      reasserts++;
      d.selectEmbedded(-1);
    },
    addExternal: function (x) {
      // Keys of the "Off" row and of embedded rows are reserved.
      if (dead || !x || !x.key || x.key === OFF_KEY || x.key.indexOf('e:') === 0) { return; }
      for (let i = 0; i < externals.length; i++) {
        if (externals[i].key === x.key) {
          if (extKey === x.key) { stopExternal(); }
          externals[i] = x;
          return;
        }
      }
      externals.push(x);
    },
    removeExternal: function (key) {
      if (extKey === key) { stopExternal(); }
      const keep: ExternalSubtitle[] = [];
      for (let i = 0; i < externals.length; i++) { if (externals[i].key !== key) { keep.push(externals[i]); } }
      externals = keep;
    },
    nudge: function (steps) {
      return sched ? sched.nudge(steps) : null;
    },
    externalTiming: function () {
      return sched ? sched.timing() : null;
    },
    setExternalTiming: function (t) {
      if (!sched || dead) { return false; }
      sched.setTiming(t);
      return true;
    },
    externalResetTiming: function () {
      const x = extKey ? findExternal(extKey) : null;
      return x ? (x.resetTiming || NO_TIMING) : null;
    },
    externalTrack: function () {
      const x = extKey ? findExternal(extKey) : null;
      return x && sched ? { track: x.track, clockMs: sched.clock() } : null;
    },
    reset: function () {
      stopExternal();
      externals = [];
      lastPos = -1;
      lastPlaying = false;
      reasserts = 0;
      mutedEngine = null;
    },
    destroy: function () {
      if (dead) { return; }
      if (sched) { const s = sched; sched = null; s.destroy(); }
      extKey = '';
      extText = '';
      externals = [];
      dead = true;
    }
  };
  return svc;
}
