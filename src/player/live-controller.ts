// LiveController (ARCHITECTURE.md rev 3 §5.3): channel selection and switching on top of a
// PlaybackEngine. No DOM. Rules:
//   - select(ch) shows the channel immediately (state.channel) and stops the old stream; the new
//     stream opens after the zap debounce (400 ms), so rapid presses open only the last channel;
//   - every load gets a generation number; callbacks of an older channel are ignored (cleanup on
//     channel changes);
//   - prepare watchdog (15 s): no picture by then = error 'timeout';
//   - prepare stall (Stage 5.1): when the engine reported buffering (stream data arrives) but has
//     not prepared prepareStallMs (3 s) later, the stream is closed and opened once more, inside
//     the same 15 s limit. Measured on the TV: AVPlay's prepareAsync sometimes never calls back
//     although data arrives and buffering completes, while a normal prepare follows the first
//     buffering report within 0.2–0.42 s (docs/STAGE-5.1-REPORT.md §3). Dead channels report no
//     buffering and are never reopened. One reopen per tune; 0 disables it;
//   - a dead channel (error before the first picture) shows the error; no automatic loop;
//   - a drop during playback is retried at the live edge up to 3 times (2/5/10 s), then error. The
//     count starts again only after STABLE_MS of playback, so a stream that keeps dropping right after
//     its picture ends in an error instead of reconnecting for ever (2026-12-02);
//   - a stall during playback (2026-12-02): buffering for BUFFER_STUCK_MS, or a position that stands
//     still for FROZEN_MS without any report from the engine, counts as a drop. A missed "buffering
//     complete" is noticed by the position moving on;
//   - a channel that rebuffers STORM_COUNT times in STORM_MS (2026-12-02, measured: the provider delivers
//     too slowly) is reopened once with a larger buffer and remembered; still slow = LiveState.slow;
//   - pause/resume where the stream allows it;
//   - suspend/restore when the app is hidden/shown.
// Stream URLs come from `resolve` (PlaylistService.resolvePlayback) and are never logged.
import type { Channel, PlaybackSource } from '../models/content.ts';
import type { EngineEvent, PlaybackEngine } from './engine.ts';
import type { Logger } from '../utils/log.ts';

export type LivePhase = 'idle' | 'tuning' | 'loading' | 'buffering' | 'playing' | 'paused' | 'retrying' | 'error';

export type LiveErrorCode = 'unavailable' | 'no-source' | 'timeout' | 'connection' | 'format' | 'unsupported' | 'unknown';

export interface LiveState {
  phase: LivePhase;
  channel: Channel | null;
  bufferPercent: number;
  error: LiveErrorCode | null;
  /** Reconnect attempt (1–3) while retrying. */
  attempt: number;
  /** ms from the start of the load to the first picture (last successful tune). */
  startupMs: number;
  /**
   * The engine is prepared and playing was requested for this tune. AVPlay reports the first
   * position only ~0.5 s after that (TV diagnostics), while the picture may already show.
   */
  ready: boolean;
  /** The channel keeps rebuffering with the larger buffer: its source delivers too slowly. */
  slow?: boolean;
}

/** Playback this long makes the next drop a first attempt again. */
export const STABLE_MS = 10000;
/** Buffering this long after the picture = a drop. */
export const BUFFER_STUCK_MS = 20000;
/** Position unchanged this long while "playing" = a drop (only when the engine reports positions). */
export const FROZEN_MS = 12000;
/** This many rebuffers within this time = reopen with the larger buffer. */
export const STORM_COUNT = 3;
export const STORM_MS = 30000;
/** With the larger buffer: this many within this time = the viewer is told. */
export const SLOW_COUNT = 3;
export const SLOW_MS = 120000;
/** This long without any rebuffer: the channel is no longer remembered as slow. */
export const RECOVERED_MS = 600000;
const POLL_MS = 3000;

export interface LiveControllerOptions {
  engine: PlaybackEngine | null;
  resolve: (channel: Channel) => Promise<PlaybackSource | null>;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  now: () => number;
  bufferSec: number;
  prepareTimeoutMs: number;
  zapDebounceMs: number;
  /**
   * A select() after at least this long without one tunes at once; quicker presses are debounced
   * (zapDebounceMs after the last one), so AVPlay never gets a burst of loads. 0 / absent = always
   * debounce.
   */
  zapQuietMs?: number;
  retryDelaysMs: number[];
  /** Reopen once when the engine has not prepared this long after its first buffering report. 0 = off. */
  prepareStallMs?: number;
  /** Larger buffer for slow channels; without `mark` (previews) a channel is never reopened for it. */
  slow?: { sec: number; has: (id: string) => boolean; mark?: (id: string) => void; clear?: (id: string) => void };
  log: Logger;
  /** Called once per tune when the picture starts (recently-watched list). */
  onPlaying?: (channel: Channel) => void;
}

export interface LiveController {
  /** Debounced channel change (zapping). */
  select(channel: Channel): void;
  /** Immediate channel change (OK in a list). */
  selectNow(channel: Channel): void;
  retry(): void;
  togglePause(): void;
  stop(): void;
  suspend(): void;
  restore(): void;
  state(): LiveState;
  onChange(cb: (s: LiveState) => void): () => void;
  destroy(): void;
}

export function createLiveController(o: LiveControllerOptions): LiveController {
  const listeners: Array<(s: LiveState) => void> = [];
  let s: LiveState = { phase: 'idle', channel: null, bufferPercent: 0, error: null, attempt: 0, startupMs: 0, ready: false };
  let lastSelectAt = -Infinity;
  let gen = 0;
  let zapTimer: unknown = null;
  let watchdog: unknown = null;
  let retryTimer: unknown = null;
  let stallTimer: unknown = null;
  /** The current load reported buffering (stream data arrives); dead channels never do. */
  let dataSeen = false;
  /** Arms the stall check of the current load on its first buffering report (null = none). */
  let armStall: (() => void) | null = null;
  let loadStarted = 0;
  let pictured = false;
  /** A picture since the last open (pictured also covers the opens before a reconnect). */
  let loadPictured = false;
  let suspended = false;
  /** Reconnects since the last stable stretch (s.attempt is what the screen shows). */
  let tries = 0;
  let playingSince = 0;
  let pollTimer: unknown = null;
  let bufferTimer: unknown = null;
  let lastPos = -1;
  let lastMoveAt = 0;
  let moved = false;
  // Counters of this tune, for one log line when it ends (no channel name, no URL).
  let watching = false;
  let tunedAt = 0;
  /** Paused time of this tune (not watching); pausedAt 0 = not paused. */
  let pausedMs = 0;
  let pausedAt = 0;
  let rebuffers = 0;
  let rebufferMs = 0;
  let buffering = false;
  let bufferSince = 0;
  let drops = 0;
  /** This tune uses the larger buffer. */
  let calm = false;
  let storm: number[] = [];
  let off: (() => void) | null = null;

  function emit(): void {
    const snap: LiveState = { phase: s.phase, channel: s.channel, bufferPercent: s.bufferPercent, error: s.error, attempt: s.attempt, startupMs: s.startupMs, ready: s.ready, slow: s.slow };
    const l = listeners.slice();
    for (let i = 0; i < l.length; i++) {
      try { l[i](snap); } catch (e) { /* listener failure never breaks playback */ }
    }
  }

  function set(p: Partial<LiveState>): void {
    for (const k in p) {
      if (Object.prototype.hasOwnProperty.call(p, k)) {
        (s as unknown as Record<string, unknown>)[k] = (p as Record<string, unknown>)[k];
      }
    }
    emit();
  }

  function clear(t: unknown): null {
    if (t !== null) {
      o.clearTimer(t);
    }
    return null;
  }

  function clearAll(): void {
    zapTimer = clear(zapTimer);
    watchdog = clear(watchdog);
    retryTimer = clear(retryTimer);
    stallTimer = clear(stallTimer);
    pollTimer = clear(pollTimer);
    bufferTimer = clear(bufferTimer);
    armStall = null;
  }

  function bufferEnd(): void {
    bufferTimer = clear(bufferTimer);
    if (buffering) { buffering = false; rebufferMs += o.now() - bufferSince; }
  }

  function pauseEnd(): void {
    if (pausedAt) { pausedMs += o.now() - pausedAt; pausedAt = 0; }
  }

  /** One line per channel that showed a picture: how well it played. */
  function summary(): void {
    bufferEnd();
    pauseEnd();
    const watchedMs = o.now() - tunedAt - pausedMs;
    if (watching) {
      o.log.info('live: watched', { channel: s.channel ? s.channel.id : '', sec: Math.round(watchedMs / 1000), rebuffers: rebuffers, rebufferMs: rebufferMs, drops: drops, buffer: calm ? 'large' : 'normal' });
      if (calm && rebuffers === 0 && drops === 0 && s.channel && o.slow && o.slow.clear && watchedMs >= RECOVERED_MS) { o.slow.clear(s.channel.id); }
    }
    watching = false;
    rebuffers = rebufferMs = drops = 0;
    tries = 0;
  }

  /** Counts a rebuffer; true when the channel was reopened with the larger buffer. */
  function slowCheck(): boolean {
    const t = o.now();
    storm.push(t);
    const ch = s.channel;
    if (!o.slow || !ch) { return false; }
    if (calm) {
      storm = storm.filter(function (x) { return t - x < SLOW_MS; });
      if (storm.length >= SLOW_COUNT && !s.slow) {
        o.log.warn('live: channel delivers too slowly', { channel: ch.id });
        s.slow = true; // shown with the buffering state that follows
      }
      return false;
    }
    storm = storm.filter(function (x) { return t - x < STORM_MS; });
    if (!o.slow.mark || storm.length < STORM_COUNT) { return false; }
    o.slow.mark(ch.id);
    o.log.warn('live: keeps rebuffering; reopening with a larger buffer', { channel: ch.id, bufferSec: o.slow.sec });
    bufferEnd();
    start(ch, 0, true, true);
    return true;
  }

  function engineMs(): number {
    const e = o.engine;
    if (!e || !e.timing) { return -1; }
    try { return e.timing().positionMs; } catch (x) { return -1; }
  }

  function poll(my: number): void {
    pollTimer = o.setTimer(function () {
      pollTimer = null;
      if (my !== gen) { return; }
      const p = engineMs();
      if (s.phase !== 'playing' && s.phase !== 'buffering') {
        lastPos = p;
        lastMoveAt = o.now();
      } else if (p !== lastPos) {
        const step = p - lastPos;
        lastPos = p;
        lastMoveAt = o.now();
        moved = true;
        // The stream plays on although the engine never said that buffering was over.
        if (s.phase === 'buffering' && step >= 2000) {
          bufferEnd();
          set({ phase: 'playing', bufferPercent: 100 });
        }
      } else if (moved && s.phase === 'playing' && o.now() - lastMoveAt >= FROZEN_MS) {
        fail('connection', my, 'frozen');
        return;
      }
      poll(my);
    }, POLL_MS);
  }

  function restartPoll(): void {
    pollTimer = clear(pollTimer);
    lastPos = engineMs();
    lastMoveAt = o.now();
    moved = false;
    if (lastPos >= 0) { poll(gen); }
  }

  function fail(code: LiveErrorCode, my: number, why?: string): void {
    if (my !== gen) {
      return;
    }
    clearAll();
    if (o.engine) {
      o.engine.stop();
    }
    bufferEnd();
    pauseEnd();
    const playedMs = loadPictured ? o.now() - playingSince : 0;
    if (playedMs >= STABLE_MS) { tries = 0; }
    if (pictured && tries < o.retryDelaysMs.length && code !== 'no-source' && code !== 'unavailable') {
      // Drop during playback: reconnect at the live edge with back-off.
      const attempt = ++tries;
      drops++;
      const delay = o.retryDelaysMs[attempt - 1];
      o.log.warn('live: stream dropped; reconnecting', { channel: s.channel ? s.channel.id : '', attempt: attempt, delayMs: delay, code: code, why: why || 'error', playedMs: playedMs });
      set({ phase: 'retrying', attempt: attempt, error: code });
      const ch = s.channel;
      retryTimer = o.setTimer(function () {
        retryTimer = null;
        if (ch && my === gen) {
          start(ch, attempt, true);
        }
      }, delay);
      return;
    }
    o.log.warn('live: channel failed', { channel: s.channel ? s.channel.id : '', code: code, why: why || 'error' });
    set({ phase: 'error', error: code });
  }

  /** The engine is shared: a controller that does not play must not hear the next one's events. */
  function unsubscribe(): void {
    if (off) { off(); off = null; }
  }

  function onEngine(e: EngineEvent): void {
    if (suspended || s.phase === 'idle') { return; }
    const my = gen;
    if (e.type === 'playing') {
      watchdog = clear(watchdog);
      const first = !pictured;
      pictured = true;
      loadPictured = true;
      stallTimer = clear(stallTimer);
      playingSince = o.now();
      if (!watching) { watching = true; tunedAt = o.now(); pausedMs = 0; pausedAt = 0; }
      bufferEnd();
      restartPoll();
      set({ phase: 'playing', bufferPercent: 100, error: null, attempt: 0, startupMs: first ? o.now() - loadStarted : s.startupMs });
      if (first) {
        o.log.info('live: playing', { channel: s.channel ? s.channel.id : '', startupMs: s.startupMs });
      }
      if (first && s.channel && o.onPlaying) {
        o.onPlaying(s.channel);
      }
    } else if (e.type === 'buffering') {
      if (!dataSeen) {
        dataSeen = true;
        if (armStall) {
          armStall();
        }
      }
      if (s.phase === 'playing' || s.phase === 'buffering' || s.phase === 'loading') {
        const done = e.percent >= 100;
        if (loadPictured) {
          if (done) {
            bufferEnd();
            lastMoveAt = o.now();
          } else if (!buffering) {
            buffering = true;
            bufferSince = o.now();
            rebuffers++;
            if (slowCheck()) { return; }
            bufferTimer = o.setTimer(function () {
              bufferTimer = null;
              fail('connection', my, 'buffering');
            }, BUFFER_STUCK_MS);
          }
        }
        set({ phase: done ? (pictured ? 'playing' : 'loading') : (pictured ? 'buffering' : 'loading'), bufferPercent: e.percent });
      }
    } else if (e.type === 'error') {
      fail(e.code, my);
    } else if (e.type === 'ended') {
      fail('connection', my, 'ended'); // a live stream that "ends" has dropped
    }
  }

  function start(channel: Channel, attempt: number, keepPictured: boolean, larger?: boolean): void {
    const my = ++gen;
    clearAll();
    const engine = o.engine;
    if (!engine) {
      set({ phase: 'error', channel: channel, error: 'unavailable', attempt: 0 });
      return;
    }
    if (suspended) {
      // Hidden: the channel is only remembered; restore() opens it.
      set({ phase: 'loading', channel: channel, bufferPercent: 0, error: null, attempt: 0, ready: false });
      return;
    }
    if (!off) {
      off = engine.on(onEngine);
    }
    engine.stop();
    const again = attempt > 0 || !!larger;
    pictured = keepPictured && again ? pictured : false;
    loadPictured = false;
    if (!again) { summary(); }
    if (larger) { calm = true; } else if (!again) { calm = !!o.slow && o.slow.has(channel.id); }
    storm = [];
    const slowNow = again ? s.slow : false;
    dataSeen = false;
    loadStarted = o.now();
    set({ phase: again ? 'retrying' : 'loading', channel: channel, bufferPercent: 0, error: null, attempt: attempt, ready: false, slow: slowNow });
    watchdog = o.setTimer(function () {
      watchdog = null;
      fail('timeout', my);
    }, o.prepareTimeoutMs);
    let reopened = false;
    const eng: PlaybackEngine = engine;
    function open(src: PlaybackSource): void {
      let settled = false;
      const stallMs = o.prepareStallMs || 0;
      dataSeen = false;
      // Stall check, armed by the first buffering report of this load (stream data arrives).
      // Dead channels (404, refused) never report buffering and keep their own error.
      armStall = stallMs > 0 && !reopened ? function () {
        armStall = null;
        stallTimer = o.setTimer(function () {
          stallTimer = null;
          if (my !== gen || settled || loadPictured) {
            return;
          }
          reopened = true;
          o.log.warn('live: prepare stalled; reopening', { channel: s.channel ? s.channel.id : '', afterMs: o.now() - loadStarted });
          eng.stop();
          open(src);
        }, stallMs);
      } : null;
      eng.load(src, { bufferSec: calm && o.slow ? Math.max(o.slow.sec, o.bufferSec) : o.bufferSec }).then(function () {
        settled = true;
        if (my === gen && s.phase !== 'playing') {
          // Reconnecting: the note stays until the picture is really back.
          set({ phase: again ? 'retrying' : 'loading', ready: true });
        }
      }, function (code: unknown) {
        settled = true;
        fail(typeof code === 'string' ? code as LiveErrorCode : 'unknown', my);
      });
    }
    o.resolve(channel).then(function (src) {
      if (my !== gen) {
        return;
      }
      if (!src) {
        fail('no-source', my);
        return;
      }
      open(src);
    }, function () {
      fail('no-source', my);
    });
  }

  return {
    select: function (channel) {
      gen++; // anything still loading belongs to the old channel now
      clearAll();
      if (o.engine && !suspended) {
        o.engine.stop();
      }
      summary();
      pictured = false;
      const t = o.now();
      const quiet = !!o.zapQuietMs && t - lastSelectAt >= o.zapQuietMs;
      lastSelectAt = t;
      if (quiet) {
        start(channel, 0, false); // a single zap: no waiting
        return;
      }
      set({ phase: 'tuning', channel: channel, bufferPercent: 0, error: null, attempt: 0, ready: false, slow: false });
      zapTimer = o.setTimer(function () {
        zapTimer = null;
        start(channel, 0, false);
      }, o.zapDebounceMs);
    },
    selectNow: function (channel) {
      start(channel, 0, false);
    },
    retry: function () {
      if (s.channel) {
        start(s.channel, 0, false);
      }
    },
    togglePause: function () {
      if (!o.engine) {
        return;
      }
      if (s.phase === 'playing' || s.phase === 'buffering') {
        o.engine.pause();
        bufferEnd();
        pausedAt = o.now();
        set({ phase: 'paused' });
      } else if (s.phase === 'paused') {
        o.engine.resume();
        pauseEnd();
        lastMoveAt = o.now();
        storm = []; // buffering after a pause says nothing about the source
        set({ phase: 'playing' });
      }
    },
    stop: function () {
      gen++;
      clearAll();
      if (o.engine) {
        o.engine.stop();
      }
      summary();
      pictured = false;
      unsubscribe();
      set({ phase: 'idle', channel: null, bufferPercent: 0, error: null, attempt: 0 });
    },
    suspend: function () {
      if (suspended || !o.engine) {
        return;
      }
      suspended = true;
      if (s.phase === 'idle') { return; } // nothing of ours is open (another player may be)
      summary(); // time in the background is not watching
      // Hidden: release the stream entirely; it is reopened at the live edge on restore.
      gen++;
      clearAll();
      o.engine.stop();
    },
    restore: function () {
      if (!suspended) {
        return;
      }
      suspended = false;
      if (s.channel) {
        start(s.channel, 0, false);
      }
    },
    state: function () { return s; },
    onChange: function (cb) {
      listeners.push(cb);
      return function () {
        const i = listeners.indexOf(cb);
        if (i >= 0) { listeners.splice(i, 1); }
      };
    },
    destroy: function () {
      gen++;
      clearAll();
      summary();
      if (o.engine) {
        o.engine.stop();
      }
      unsubscribe();
      listeners.length = 0;
    }
  };
}
