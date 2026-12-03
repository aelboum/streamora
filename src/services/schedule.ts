// Scheduled recordings (TV guide "Record"). Stored in KV `rec.schedule`. A recording starts EARLY_MS before
// the programme and stops at its end in the guide (owner, 2026-12-03). The app has to be open and
// the TV on: in standby the TV freezes the app (TV, 2026-12-03). A programme that is still on when the app
// opens or wakes is recorded from there. Anything not recorded stays in the list with its reason, 7 days.
import type { KeyValueStore } from '../storage/kv-store.ts';
import type { Logger } from '../utils/log.ts';
import type { Channel } from '../models/content.ts';
import type { RecordProgramme, RecordState } from './recorder.ts';

export const KV_SCHEDULE = 'rec.schedule';
export const MAX_JOBS = 30;
export const WARN_MS = 120000;
export const EARLY_MS = 60000;
export const RETRY_MS = 60000;
const KEEP_MS = 7 * 86400000;
/** The stream being watched is closed before the recording asks for the connection. */
const SETTLE_MS = 1500;
const POLL_MS = 5000;
const IDLE_MS = 30000;
/** At least this part of the programme counts as recorded. */
const WHOLE = 0.9;

export interface RecordJob {
  playlistId: string;
  channelId: string;
  streamId: string;
  channel: string;
  title: string;
  start: number;
  end: number;
  /** missed = nothing recorded, partial = not the whole programme. */
  state: 'set' | 'missed' | 'partial';
  /** RecordEnd, 'closed' (app closed or standby) or 'busy' (another recording). */
  reason: string;
  /** A file was started, also before the app was closed. */
  begun: boolean;
}

export type AddResult = 'ok' | 'past' | 'full' | 'overlap' | 'channel';

/** The part of the recorder that is used. */
export interface ScheduleRecorder {
  state(): RecordState;
  active(): boolean;
  start(playlistId: string, channel: Channel, title: string, programme?: RecordProgramme): void;
  stop(): void;
  onChange(cb: (s: RecordState) => void): () => void;
}

export interface ScheduleDeps {
  kv: KeyValueStore;
  recorder: ScheduleRecorder;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  log: Logger;
  /** Shows the coming recording; false = not now (a dialog is open). busy = channel of a running recording. */
  warn: (job: RecordJob, busy: string) => boolean;
  /** Frees the connection of what is watched by showing the recorded channel; true = something was closed. */
  takeOver: (job: RecordJob) => boolean;
}

export interface Scheduler {
  list(): RecordJob[];
  has(playlistId: string, channelId: string, start: number): boolean;
  add(playlistId: string, c: Channel, title: string, start: number, end: number): AddResult;
  /** Also stops it when it is being recorded. */
  remove(playlistId: string, channelId: string, start: number): void;
  /** The running recording may be stopped for this one. */
  prefer(job: RecordJob): void;
  /** Begins checking (after the start film). */
  run(): void;
  onChange(cb: () => void): () => void;
  dispose(): void;
}

function isJob(x: unknown): x is RecordJob {
  const j = x as RecordJob;
  return !!j && typeof j === 'object' && typeof j.playlistId === 'string' && typeof j.channelId === 'string' && typeof j.streamId === 'string' &&
    typeof j.channel === 'string' && typeof j.title === 'string' && typeof j.start === 'number' && typeof j.end === 'number' &&
    (j.state === 'set' || j.state === 'missed' || j.state === 'partial') && typeof j.reason === 'string' && typeof j.begun === 'boolean';
}
function isJobs(x: unknown): x is RecordJob[] {
  if (Object.prototype.toString.call(x) !== '[object Array]') { return false; }
  const a = x as unknown[];
  for (let i = 0; i < a.length; i++) { if (!isJob(a[i])) { return false; } }
  return true;
}
function keyOf(p: string, c: string, s: number): string { return p + '@' + c + '@' + s; }
function jobKey(j: RecordJob): string { return keyOf(j.playlistId, j.channelId, j.start); }

export function createScheduler(d: ScheduleDeps): Scheduler {
  const listeners: Array<() => void> = [];
  let timer: unknown = null;
  let running = false;
  let current: RecordJob | null = null;
  let begun = false; // the recorder was started for `current`
  let finishing = false;
  let settle: unknown = null;
  const got: Record<string, number> = {};
  const retryAt: Record<string, number> = {};
  const why: Record<string, string> = {};
  const warned: Record<string, boolean> = {};
  const preferred: Record<string, boolean> = {};

  function read(): RecordJob[] { return d.kv.get<RecordJob[]>(KV_SCHEDULE, isJobs, []); }
  function write(l: RecordJob[]): void {
    d.kv.set(KV_SCHEDULE, l);
    const cbs = listeners.slice();
    for (let i = 0; i < cbs.length; i++) { cbs[i](); }
  }
  function without(key: string): void { write(read().filter(function (j) { return jobKey(j) !== key; })); }
  function patch(key: string, fn: (j: RecordJob) => void): void {
    const l = read();
    for (let i = 0; i < l.length; i++) { if (jobKey(l[i]) === key) { fn(l[i]); } }
    write(l);
  }

  /** Nothing more will be recorded of this programme. */
  function conclude(job: RecordJob, reason: string): void {
    const key = jobKey(job);
    const sec = got[key] || 0;
    d.log.info('schedule: done', { reason: reason, seconds: Math.round(sec), of: Math.round((job.end - job.start) / 1000) });
    if (sec >= (job.end - job.start) / 1000 * WHOLE) { without(key); return; }
    patch(key, function (j) { j.state = sec > 0 || (j.begun && reason === 'closed') ? 'partial' : 'missed'; j.reason = reason; });
  }

  function begin(job: RecordJob): void {
    const key = jobKey(job);
    if (d.now() > job.start + EARLY_MS && !why[key]) { why[key] = 'closed'; }
    current = job;
    begun = false;
    finishing = false;
    d.log.info('schedule: start', { late: Math.max(0, Math.round((d.now() - job.start) / 1000)) });
    const go = function (): void {
      settle = null;
      if (!current || jobKey(current) !== key) { return; }
      if (d.recorder.active()) { current = null; return; } // something else began meanwhile
      begun = true;
      const c: Channel = { id: job.channelId, num: 0, name: job.channel, categoryId: '', adult: false, streamRef: { kind: 'xtream', type: 'live', id: job.streamId } };
      d.recorder.start(job.playlistId, c, job.title, { start: job.start, until: job.end });
    };
    let moved = false;
    try { moved = d.takeOver(job); } catch (e) { d.log.warn('schedule: channel not shown', {}, e); }
    if (moved) { settle = d.setTimer(go, SETTLE_MS); } else { go(); }
  }

  const offRec = d.recorder.onChange(function (s) {
    if (!current || !begun) { return; }
    const key = jobKey(current);
    if (s.phase === 'recording' && s.bytes > 0 && !got[key + '#b']) {
      got[key + '#b'] = 1;
      patch(key, function (j) { j.begun = true; });
    }
    if (s.phase !== 'idle') { return; }
    const job = current;
    const done = finishing;
    current = null;
    begun = false;
    finishing = false;
    got[key] = (got[key] || 0) + s.seconds;
    if (done || s.end === 'done') {
      conclude(job, why[key] || 'connection');
    } else if (s.end === 'stopped') {
      without(key); // the viewer stopped it
    } else if ((s.end === 'connection' || s.end === 'no-stream' || s.end === 'no-usb') && d.now() < job.end) {
      why[key] = s.end;
      retryAt[key] = d.now() + RETRY_MS;
    } else {
      // Woken after the end: the TV stood still.
      conclude(job, s.end || 'connection');
    }
  });

  function startable(l: RecordJob[], t: number): RecordJob | null {
    let best: RecordJob | null = null;
    for (let i = 0; i < l.length; i++) {
      const j = l[i];
      if (j.state !== 'set' || t < j.start - EARLY_MS || t >= j.end) { continue; }
      if (current && jobKey(j) === jobKey(current)) { continue; }
      if (retryAt[jobKey(j)] && t < retryAt[jobKey(j)]) { continue; }
      if (!best || j.start < best.start) { best = j; }
    }
    return best;
  }

  /** A failing check never ends the checking: the end of a recording is always watched. */
  function tick(): void {
    timer = null;
    try { check(); } catch (e) { d.log.error('schedule: check failed', {}, e); }
    arm(read(), d.now());
  }
  function check(): void {
    const t = d.now();
    let l = read();
    for (let i = 0; i < l.length; i++) {
      const j = l[i];
      if (j.state === 'set' && j.end <= t && !(current && jobKey(current) === jobKey(j))) { conclude(j, why[jobKey(j)] || 'closed'); }
    }
    l = read();
    const old = l.filter(function (j) { return j.state !== 'set' && j.end + KEEP_MS < t; });
    if (old.length) { l = l.filter(function (j) { return old.indexOf(j) < 0; }); write(l); }
    const due = startable(l, t);
    if (current) {
      if (begun && !finishing && t >= current.end) { finishing = true; d.recorder.stop(); }
    } else if (due) {
      const key = jobKey(due);
      if (!d.recorder.active()) {
        begin(due);
      } else if (preferred[key]) {
        preferred[key] = false;
        d.recorder.stop();
      } else {
        why[key] = 'busy';
      }
    }
    for (let i = 0; i < l.length; i++) {
      const j = l[i];
      const key = jobKey(j);
      if (j.state !== 'set' || warned[key] || t < j.start - WARN_MS || t >= j.start || (current && jobKey(current) === key)) { continue; }
      // A running scheduled recording ends by itself before this one.
      const busy = d.recorder.active() && !current ? d.recorder.state().channel : '';
      let shown = true; // a warning that fails is not tried again and never holds the recording up
      try { shown = d.warn(j, busy); } catch (e) { d.log.warn('schedule: no warning', {}, e); }
      if (shown) { warned[key] = true; }
      break;
    }
  }

  function arm(l: RecordJob[], t: number): void {
    if (!running || timer !== null) { return; }
    let any = !!current;
    let near = !!current;
    for (let i = 0; i < l.length; i++) {
      if (l[i].state !== 'set') { continue; }
      any = true;
      if (l[i].start - WARN_MS - IDLE_MS <= t) { near = true; }
    }
    if (any) { timer = d.setTimer(tick, near ? POLL_MS : IDLE_MS); }
  }

  return {
    list: read,
    has: function (p, c, s) {
      const l = read();
      for (let i = 0; i < l.length; i++) { if (l[i].state === 'set' && jobKey(l[i]) === keyOf(p, c, s)) { return true; } }
      return false;
    },
    add: function (p, c, title, start, end) {
      if (c.adult || c.streamRef.kind !== 'xtream') { return 'channel'; }
      if (start <= d.now() || end <= start) { return 'past'; }
      const l = read().filter(function (j) { return jobKey(j) !== keyOf(p, c.id, start); });
      if (l.length >= MAX_JOBS) { return 'full'; }
      for (let i = 0; i < l.length; i++) { if (l[i].state === 'set' && l[i].start < end && start < l[i].end) { return 'overlap'; } }
      l.push({ playlistId: p, channelId: c.id, streamId: c.streamRef.id, channel: c.name.substring(0, 120), title: title.substring(0, 200), start: start, end: end, state: 'set', reason: '', begun: false });
      l.sort(function (a, b) { return a.start - b.start; });
      write(l);
      arm(l, d.now());
      return 'ok';
    },
    remove: function (p, c, s) {
      const key = keyOf(p, c, s);
      if (current && jobKey(current) === key) {
        const b = begun;
        current = null;
        begun = false;
        finishing = false;
        if (b) { d.recorder.stop(); }
      }
      without(key);
    },
    prefer: function (job) { preferred[jobKey(job)] = true; },
    run: function () {
      if (running) { return; }
      running = true;
      tick();
    },
    onChange: function (cb) {
      listeners.push(cb);
      return function () { const i = listeners.indexOf(cb); if (i >= 0) { listeners.splice(i, 1); } };
    },
    dispose: function () {
      running = false;
      offRec();
      if (timer !== null) { d.clearTimer(timer); timer = null; }
      if (settle !== null) { d.clearTimer(settle); settle = null; }
    }
  };
}
