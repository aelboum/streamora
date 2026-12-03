// Manual recording of a live channel to the USB drive (2026-12-03). The channel's HLS segments are
// downloaded on their own connection and appended to one .ts file, so zapping goes on meanwhile.
// One recording at a time; it lives in the app, not in a screen. It stops by itself on a write error
// (drive pulled or full: free space cannot be read on the TV), below the memory floor, when nothing
// came for NO_DATA_MS, and after MAX_MS. Stream URLs are never logged.
import type { Channel, PlaybackSource } from '../models/content.ts';
import type { RecordDrive, XhrLike } from '../app/platform/platform.ts';
import type { Logger } from '../utils/log.ts';
import { parseMediaPlaylist } from '../content/hls-list.ts';
import type { HlsList, HlsSegment } from '../content/hls-list.ts';

export type RecordEnd = '' | 'stopped' | 'done' | 'no-usb' | 'no-stream' | 'format' | 'write' | 'memory' | 'connection' | 'limit';

export interface RecordState {
  phase: 'idle' | 'starting' | 'recording' | 'stopping';
  playlistId: string;
  channelId: string;
  channel: string;
  /** Seconds recorded, bytes written and segments that are missing. */
  seconds: number;
  bytes: number;
  missing: number;
  /** It stops by itself at this time (a scheduled programme's end); 0 = not. */
  until: number;
  /** Why the last recording ended ('' while none ended). */
  end: RecordEnd;
}

/** What the players need to know about a recording on an account with one connection. */
export interface RecordLink {
  /** The shared stream address for this channel, '' = play as usual. */
  session(playlistId: string, channelId: string): string;
  /** Playing this ('' = a film) would break the recording. */
  busy(playlistId: string, channelId: string): boolean;
  /** Asks whether the recording may stop; run() after yes. */
  ask(run: () => void): void;
  /** The player tells which channel it shows; '' = none. */
  watching?(playlistId: string, channelId: string): void;
}

/** Guide programme a recording belongs to. */
export interface RecordProgramme { start: number; until?: number }

export interface RecorderOptions {
  drive: RecordDrive;
  xhrFactory: () => XhrLike;
  /** HLS address of a channel; null when the channel has none. */
  resolve: (playlistId: string, channel: Channel) => Promise<PlaybackSource | null>;
  memoryLow: () => boolean;
  /** A recording with something in it has ended. */
  saved?: (r: { playlistId: string; channelId: string; title: string; start: number; files: string[] }) => void;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  log: Logger;
}

export interface Recorder {
  state(): RecordState;
  active(): boolean;
  /** Channel and title name the file; ignored while a recording runs. */
  start(playlistId: string, channel: Channel, title: string, programme?: RecordProgramme): void;
  stop(): void;
  onChange(cb: (s: RecordState) => void): () => void;
  drive: RecordDrive;
  /** File being written ('' = none). */
  file(): string;
  /**
   * The stream address (behind the redirects) of the running recording of this channel, '' = none.
   * Never logged. The provider counts every request to the channel's own address as a new viewer and
   * drops the older one; player and recorder on this address count as one (TV, 2026-12-03).
   */
  session(playlistId: string, channelId: string): string;
}

/** FAT32 ends a file at 4 GB: a new part starts before that. */
export const PART_BYTES = 3500000000;
export const MAX_MS = 4 * 3600000;
export const NO_DATA_MS = 90000;
/** List failures in a row, or time without data, before a new session is asked for. */
export const SESSION_FAILS = 3;
export const SESSION_STALE_MS = 30000;
const HTTP_MS = 15000;
/** A write that never answers must not keep the recording (and its stop) waiting. */
export const WRITE_MS = 30000;

function two(n: number): string { return (n < 10 ? '0' : '') + n; }

/** Letters and digits that are safe on every drive; accents are dropped. */
export function plainName(s: string): string {
  return s.replace(/[^A-Za-z0-9 _.-]+/g, ' ').replace(/[ .]+/g, ' ').replace(/^[ _-]+|[ _-]+$/g, '');
}

export function recordingName(at: number, channel: string, title: string, part: number): string {
  const d = new Date(at);
  const stamp = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + two(d.getMinutes());
  const c = plainName(channel).slice(0, 40) || 'TV';
  const p = plainName(title).slice(0, 40);
  return (stamp + ' ' + c + (p ? ' - ' + p : '')).replace(/ +$/, '') + (part > 1 ? ' p' + part : '') + '.ts';
}

export interface RecordingInfo { name: string; title: string; at: number; size: number }

export function recordingInfo(name: string, size: number): RecordingInfo {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d)(\d\d) (.+)\.ts$/.exec(name);
  if (!m) { return { name: name, title: name.replace(/\.ts$/, ''), at: 0, size: size }; }
  return { name: name, title: m[6], at: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime(), size: size };
}

interface Found { list: HlsList | null; url: string }
interface Got { ok: boolean; text: string; bytes: Uint8Array | null; url: string }

export function createRecorder(o: RecorderOptions): Recorder {
  const listeners: Array<(s: RecordState) => void> = [];
  let s: RecordState = { phase: 'idle', playlistId: '', channelId: '', channel: '', seconds: 0, bytes: 0, missing: 0, until: 0, end: '' };
  let gen = 0;
  let running: XhrLike | null = null;
  let timer: unknown = null;
  let wake: (() => void) | null = null;
  let name = '';
  let session = '';
  let files: string[] = [];
  let about: { title: string; start: number } | null = null;

  function emit(): void {
    const l = listeners.slice();
    for (let i = 0; i < l.length; i++) { try { l[i](s); } catch (e) { /* a screen never breaks the recording */ } }
  }
  function set(patch: Partial<RecordState>): void {
    const n = JSON.parse(JSON.stringify(s)) as RecordState;
    for (const k in patch) { (n as unknown as Record<string, unknown>)[k] = (patch as unknown as Record<string, unknown>)[k]; }
    s = n;
    emit();
  }
  function wait(ms: number): Promise<void> {
    return new Promise<void>(function (r) {
      wake = r;
      timer = o.setTimer(function () { timer = null; wake = null; r(); }, ms);
    });
  }

  function get(url: string, binary: boolean): Promise<Got> {
    return new Promise<Got>(function (resolve) {
      const x = o.xhrFactory();
      running = x;
      const done = function (ok: boolean): void {
        if (running === x) { running = null; }
        const good = ok && x.status >= 200 && x.status < 300;
        resolve({
          ok: good, text: good && !binary ? x.responseText : '', url: x.responseURL || url,
          bytes: good && binary && x.response ? new Uint8Array(x.response as ArrayBuffer) : null
        });
      };
      try {
        x.open('GET', url, true);
        x.timeout = HTTP_MS;
        if (binary) { x.responseType = 'arraybuffer'; }
        x.onload = function () { done(true); };
        x.onerror = x.ontimeout = x.onabort = function () { done(false); };
        x.send();
      } catch (e) { done(false); }
    });
  }

  function run(my: number, channel: Channel, title: string, playlistId: string): Promise<RecordEnd> {
    const startedAt = o.now();
    let part = 1;
    let partBytes = 0;
    let last = -1;
    let dataAt = startedAt;
    let url = '';
    let lowTurns = 0;
    let fails = 0;
    let renewedAt = startedAt;
    function gone(): boolean { return my !== gen; }
    /** The next free name (a recording of the same minute, or the next part). */
    function newFile(tries: number): Promise<void> {
      const n = recordingName(startedAt, channel.name, title, part);
      return o.drive.create(n).then(function () { name = n; files.push(n); partBytes = 0; }, function (e): Promise<void> {
        if (tries > 0 && e && (e as Error).message === 'recording exists') { part++; return newFile(tries - 1); }
        throw e;
      });
    }
    function append(bytes: Uint8Array): Promise<void> {
      return new Promise<void>(function (ok, no) {
        const h = o.setTimer(function () { no(new Error('write timeout')); }, WRITE_MS);
        o.drive.append(name, bytes).then(function () { o.clearTimer(h); ok(); }, function (e) { o.clearTimer(h); no(e); });
      });
    }
    function store(g: HlsSegment, bytes: Uint8Array): Promise<RecordEnd> {
      const ready = partBytes && partBytes + bytes.length > PART_BYTES ? (part++, newFile(20)) : Promise.resolve();
      return ready.then(function () { return append(bytes); }).then(function (): RecordEnd {
        partBytes += bytes.length;
        dataAt = o.now();
        if (!gone()) { set({ seconds: s.seconds + g.dur, bytes: s.bytes + bytes.length }); }
        return '';
      }, function (e): RecordEnd {
        o.log.warn('record: write failed', { bytes: s.bytes }, e);
        return 'write';
      });
    }
    function segments(list: HlsSegment[], i: number, retry: boolean): Promise<RecordEnd> {
      if (gone()) { return Promise.resolve<RecordEnd>('stopped'); }
      if (i >= list.length) { return Promise.resolve<RecordEnd>(''); }
      if (s.until && o.now() >= s.until) { return Promise.resolve<RecordEnd>('done'); }
      const g = list[i];
      return get(g.url, true).then(function (r): Promise<RecordEnd> {
        if (gone()) { return Promise.resolve<RecordEnd>('stopped'); }
        if (!r.bytes || !r.bytes.length) {
          if (!retry) { return wait(500).then(function () { return segments(list, i, true); }); }
          last = g.seq;
          set({ missing: s.missing + 1 });
          return segments(list, i + 1, false);
        }
        if (r.bytes[0] !== 0x47) { return Promise.resolve<RecordEnd>('format'); }
        last = g.seq;
        return store(g, r.bytes).then(function (end) { return end ? end : segments(list, i + 1, false); });
      });
    }
    function turn(): Promise<RecordEnd> {
      if (gone()) { return Promise.resolve<RecordEnd>('stopped'); }
      // One low reading is normal on this TV; three in a row (some 10 s) are not.
      lowTurns = o.memoryLow() ? lowTurns + 1 : 0;
      if (lowTurns >= 3) { return Promise.resolve<RecordEnd>('memory'); }
      if (s.until && o.now() >= s.until) { return Promise.resolve<RecordEnd>('done'); }
      if (o.now() - startedAt >= MAX_MS) { return Promise.resolve<RecordEnd>('limit'); }
      if (o.now() - dataAt >= NO_DATA_MS) { return Promise.resolve<RecordEnd>('connection'); }
      const renew = fails >= SESSION_FAILS || (o.now() - dataAt >= SESSION_STALE_MS && o.now() - renewedAt >= SESSION_STALE_MS);
      if (renew) { fails = 0; renewedAt = o.now(); o.log.info('record: new session', { seconds: Math.round(s.seconds) }); }
      return list(renew ? url : session, 2).then(function (f): Promise<RecordEnd> {
        if (gone()) { return Promise.resolve<RecordEnd>('stopped'); }
        const l = f.list;
        if (!l) { fails++; return wait(2000).then(turn); }
        fails = 0;
        if (renew) { session = f.url; emit(); }
        if (l.unsupported) { return Promise.resolve<RecordEnd>('format'); }
        const segs = l.segments;
        // The server started counting again: go on from the live edge.
        if (segs.length && last >= 0 && segs[segs.length - 1].seq < last) { last = segs[segs.length - 1].seq - 1; }
        const fresh = segs.filter(function (g) { return g.seq > last; });
        if (last >= 0 && fresh.length && fresh[0].seq > last + 1) { set({ missing: s.missing + fresh[0].seq - last - 1 }); }
        const todo = last < 0 ? fresh.slice(-2) : fresh;
        return segments(todo, 0, false).then(function (end): Promise<RecordEnd> {
          if (end) { return Promise.resolve(end); }
          return wait(todo.length ? Math.max(1000, Math.min(5000, l.target * 300)) : 2000).then(turn);
        });
      });
    }
    function list(u: string, depth: number): Promise<Found> {
      return get(u, false).then(function (r): Promise<Found> | Found {
        const l = r.ok ? parseMediaPlaylist(r.text, r.url) : null;
        return l && l.variant && depth > 0 && !gone() ? list(l.variant, depth - 1) : { list: l, url: r.url };
      });
    }

    return o.drive.check().then(function (c): Promise<RecordEnd> | RecordEnd {
      if (gone()) { return 'stopped'; }
      if (c !== 'ready') { return 'no-usb'; }
      return o.resolve(playlistId, channel).then(function (src): Promise<RecordEnd> | RecordEnd {
        if (gone()) { return 'stopped'; }
        if (!src) { return 'no-stream'; }
        url = src.url;
        // The file is made only when the channel answers with a usable list.
        return list(url, 2).then(function (f): Promise<RecordEnd> | RecordEnd {
          if (gone()) { return 'stopped'; }
          const l = f.list;
          if (!l || !l.segments.length) { return 'no-stream'; }
          if (l.unsupported) { return 'format'; }
          return newFile(20).then(function (): Promise<RecordEnd> {
            if (gone()) { return Promise.resolve<RecordEnd>('stopped'); }
            session = f.url;
            set({ phase: 'recording' });
            return turn();
          }, function (e): RecordEnd { o.log.warn('record: no file', {}, e); return 'write'; });
        });
      });
    });
  }

  function finish(end: RecordEnd): void {
    const empty = s.bytes ? '' : name;
    if (s.bytes && about && about.start && files.length && o.saved) {
      o.saved({ playlistId: s.playlistId, channelId: s.channelId, title: about.title, start: about.start, files: files });
    }
    about = null;
    name = '';
    session = '';
    o.log.info('record: ended', { end: end, seconds: Math.round(s.seconds), MB: Math.round(s.bytes / 1048576), missing: s.missing });
    if (empty) { o.drive.remove(empty).then(undefined, function () { /* drive gone */ }); }
    set({ phase: 'idle', end: end });
  }

  return {
    drive: o.drive,
    state: function () { return s; },
    active: function () { return s.phase !== 'idle'; },
    file: function () { return name; },
    session: function (pid, cid) { return s.phase === 'recording' && s.playlistId === pid && s.channelId === cid ? session : ''; },
    start: function (playlistId, channel, title, programme) {
      if (s.phase !== 'idle') { return; }
      const my = ++gen;
      files = [];
      about = { title: title, start: programme ? programme.start : 0 };
      set({ phase: 'starting', playlistId: playlistId, channelId: channel.id, channel: channel.name, seconds: 0, bytes: 0, missing: 0, until: (programme && programme.until) || 0, end: '' });
      o.log.info('record: start', { channel: channel.id });
      run(my, channel, title, playlistId).then(finish, function (e) {
        o.log.warn('record: failed', {}, e);
        finish(my === gen ? 'connection' : 'stopped');
      });
    },
    /** The piece being written is finished first; then the state is idle again. */
    stop: function () {
      if (s.phase === 'idle' || s.phase === 'stopping') { return; }
      gen++;
      set({ phase: 'stopping' });
      if (timer !== null) { o.clearTimer(timer); timer = null; }
      if (wake) { const w = wake; wake = null; w(); }
      if (running) { running.abort(); }
    },
    onChange: function (cb) {
      listeners.push(cb);
      return function () { const i = listeners.indexOf(cb); if (i >= 0) { listeners.splice(i, 1); } };
    }
  };
}
