// AI-05 section 8: reads an EMBEDDED text subtitle track from the film file with HTTP range requests,
// before translation (docs/AI-05-PLAN.md section 8). AVPlay only hands out cue texts one by one while
// playing, so the track is read from the file itself, the way media-probe.ts reads the headers.
//
// MKV: Segment Info (TimecodeScale), Tracks and the Cues index (each at most MAX_INDEX). Every cue point
// of the chosen track gives its Cluster and the block's place in it (CueRelativePosition). The Cluster
// header length is learned once and every block is verified (element id and track number), so one
// request per cue is usually enough; a block that does not verify is read again via its real header.
// MP4: moov (at most MAX_MOOV); the sample tables give each sample's time and place; samples close to
// each other are read in one request.
//
// Measured on the TV (2026-12-01, plan section 8.2): 31 of 32 MKV text tracks indexed; about 100 ms
// per cue; reading while the same film plays caused no stalls (2 full films, 2,078 cues).
//
// Rules: one request at a time; after 3 failed requests in a row a 5 s pause, after 10 the read stops
// ('read'); no cue is ever skipped. Text must be valid UTF-8 (owner D14: no code-page guessing). XHR
// binary strings carry bytes 0x80-0xFF as U+F780-U+F7FF, so every byte is masked with 0xFF first.
// Nothing here logs subtitle text, URLs or credentials.
import type { RangeFetch } from '../player/media-probe.ts';
import type { Cue } from './types.ts';
import { cleanCueText } from './parse.ts';
import { iso639_1, normLangLoose } from '../i18n/languages.ts';

export const MAX_INDEX = 8 * 1048576;
export const MAX_MOOV = 16 * 1048576;
export const MAX_CUES = 6000;
const PIECE = 1048576;
const BLOCK_READ = 2048;
const MAX_BLOCK = 262144;
const MERGE_GAP = 65536;
const FAIL_PAUSE_EVERY = 3;
const FAIL_PAUSE_MS = 5000;
const FAIL_STOP = 10;
/** Without a stated duration a cue lasts until the next one, at most this long (last cue: DEFAULT_LAST_MS). */
const MAX_GUESS_MS = 7000;
const DEFAULT_LAST_MS = 3000;

/** Why a track was not read. 'read': the server kept failing (try again later); the rest are final. */
export type ExtractReason = 'container' | 'no-track' | 'image' | 'compressed' | 'not-indexed' | 'too-big' | 'not-utf8' | 'read' | 'too-many' | 'empty' | 'cancelled';

export type ExtractResult =
  | { ok: true; cues: Cue[]; language: string; size: number; track: number }
  | { ok: false; reason: ExtractReason };

export interface ExtractDeps {
  read: RangeFetch;
  /** The engine's subtitle track: its place among the engine's text tracks, how many there are, its language. */
  ordinal: number;
  count: number;
  language: string;
  wait(ms: number): Promise<void>;
  cancelled(): boolean;
  /** Cues read so far of the total (called after every cue). */
  progress(done: number, total: number): void;
  /**
   * Read while translating (speed A): the track's language and the number of cues to read, once, before
   * the first cue. With onText the result keeps the order the cues arrived in (times filled in, not sorted).
   */
  onStart?(language: string, total: number): void;
  /** Every cue's text as it is read, in the order of the result. */
  onText?(text: string): void;
}

// ---------------------------------------------------------------- bytes

function u8(s: string, i: number): number { return s.charCodeAt(i) & 0xff; }
function u16(s: string, i: number): number { return u8(s, i) * 256 + u8(s, i + 1); }
function u32(s: string, i: number): number { return u16(s, i) * 65536 + u16(s, i + 2); }
function u64(s: string, i: number): number { return u32(s, i) * 4294967296 + u32(s, i + 4); }
function uintOf(s: string): number { let v = 0; for (let k = 0; k < s.length && k < 8; k++) { v = v * 256 + u8(s, k); } return v; }

/** One char per byte (XHR x-user-defined gives 0x80-0xFF as U+F780-U+F7FF). */
export function bytesOf(s: string): string {
  let o = '';
  for (let i = 0; i < s.length; i++) { o += String.fromCharCode(s.charCodeAt(i) & 0xff); }
  return o;
}

/** UTF-8 bytes to text; null when not valid UTF-8. */
export function utf8Text(bytes: string): string | null {
  if (!/[\x80-\xff]/.test(bytes)) { return bytes; }
  try { return decodeURIComponent(escape(bytes)); } catch (e) { return null; }
}

function utf16be(bytes: string): string {
  let o = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) { o += String.fromCharCode(u16(bytes, i)); }
  return o;
}

/** Same language, allowing AVPlay's two-letter cut ("fr" for "fre") and either side unknown. */
export function languagesAgree(engine: string, file: string): boolean {
  const e = String(engine || '').toLowerCase();
  const f = String(file || '').toLowerCase();
  if (!e || !f || e === 'und' || f === 'und') { return true; }
  const a = iso639_1(e) || iso639_1(normLangLoose(e));
  const b = iso639_1(f);
  if (a && b) { return a === b; }
  return e.length === 2 && f.substring(0, 2) === e;
}

interface Reader {
  get(off: number, len: number): Promise<string | null>;
  total(): number;
  dead(): boolean;
}

/** Range reads with the failure rule: 3 in a row → pause, 10 in a row → null for good. */
function reader(d: ExtractDeps): Reader {
  let size = -1;
  let fails = 0;
  let dead = false;
  function get(off: number, len: number): Promise<string | null> {
    if (dead || d.cancelled()) { return Promise.resolve(null); }
    return d.read(off, off + len - 1).then(function (r) { return r; }, function () { return null; }).then(function (r): Promise<string | null> | string | null {
      if (r) {
        fails = 0;
        if (r.total > 0) { size = r.total; }
        return r.data;
      }
      fails++;
      if (fails >= FAIL_STOP) { dead = true; return null; }
      const pause = fails % FAIL_PAUSE_EVERY === 0 ? d.wait(FAIL_PAUSE_MS) : Promise.resolve();
      return pause.then(function () { return get(off, len); });
    });
  }
  return { get: get, total: function () { return size; }, dead: function () { return dead; } };
}

function readBig(r: Reader, off: number, len: number): Promise<string | null> {
  const parts: string[] = [];
  function step(at: number): Promise<string | null> {
    if (at >= off + len) { return Promise.resolve(parts.join('')); }
    const n = Math.min(PIECE, off + len - at);
    return r.get(at, n).then(function (s) {
      if (s === null) { return null; }
      parts.push(s);
      return s.length < n ? parts.join('') : step(at + n);
    });
  }
  return step(off);
}

/**
 * Fills in missing end times: the next start (at most MAX_GUESS_MS later), DEFAULT_LAST_MS for the last.
 * Sorted by start, unless keepOrder (read while translating: cue i must stay cue i; the next start is
 * then found in time order, ties by arrival, so the result does not depend on the sort's stability).
 */
function finishTimes(list: Array<{ start: number; end: number; text: string }>, keepOrder?: boolean): Cue[] {
  const idx: number[] = [];
  for (let i = 0; i < list.length; i++) { idx.push(i); }
  idx.sort(function (a, b) { return list[a].start - list[b].start || a - b; });
  const ends: number[] = new Array(list.length);
  for (let k = 0; k < idx.length; k++) {
    const c = list[idx[k]];
    let end = c.end;
    if (!(end > c.start)) {
      const next = k + 1 < idx.length ? list[idx[k + 1]].start : c.start + DEFAULT_LAST_MS;
      end = Math.min(next > c.start ? next : c.start + DEFAULT_LAST_MS, c.start + MAX_GUESS_MS);
    }
    ends[idx[k]] = end;
  }
  const out: Cue[] = [];
  for (let k = 0; k < list.length; k++) {
    const i = keepOrder ? k : idx[k];
    out.push({ startMs: Math.round(list[i].start), endMs: Math.round(ends[i]), text: list[i].text });
  }
  return out;
}

/** Text of an ASS / SSA event as stored in MKV: "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text". */
export function assText(line: string): string {
  let at = 0;
  for (let k = 0; k < 8; k++) {
    const c = line.indexOf(',', at);
    if (c < 0) { return line; }
    at = c + 1;
  }
  const bs = String.fromCharCode(92);
  return line.substring(at).split(bs + 'N').join('\n').split(bs + 'n').join('\n').split(bs + 'h').join(' ');
}

// ---------------------------------------------------------------- MKV

interface El { id: number; size: number; data: number; end: number }

function el(s: string, i: number): El | null {
  if (i >= s.length) { return null; }
  const first = u8(s, i);
  let len = 1;
  while (len <= 4 && !(first & (0x80 >> (len - 1)))) { len++; }
  if (len > 4 || i + len > s.length) { return null; }
  let id = 0;
  for (let k = 0; k < len; k++) { id = id * 256 + u8(s, i + k); }
  let j = i + len;
  if (j >= s.length) { return null; }
  const f2 = u8(s, j);
  let sl = 1;
  while (sl <= 8 && !(f2 & (0x80 >> (sl - 1)))) { sl++; }
  if (sl > 8 || j + sl > s.length) { return null; }
  let size = f2 & (0xff >> sl);
  let allOnes = size === (0xff >> sl);
  for (let k = 1; k < sl; k++) { const c = u8(s, j + k); size = size * 256 + c; if (c !== 0xff) { allOnes = false; } }
  j += sl;
  if (allOnes) { size = -1; }
  return { id: id, size: size, data: j, end: size < 0 ? -1 : j + size };
}

function kids(s: string, fn: (e: El, p: string) => void): void {
  let i = 0;
  let g = 0;
  while (i < s.length && g++ < 1000000) {
    const e = el(s, i);
    if (!e || e.size < 0 || e.end > s.length) { break; }
    fn(e, s.substring(e.data, e.end));
    i = e.end;
  }
}

function ascii(v: string): string { return bytesOf(v).split(String.fromCharCode(0)).join(''); }

interface MkvTrack { num: number; type: number; codec: string; lang: string; comp: number; strip: string; enc: boolean }
interface CueRef { time: number; cluster: number; rel: number; dur: number }

function mkvTracks(s: string): MkvTrack[] {
  const out: MkvTrack[] = [];
  kids(s, function (e, te) {
    if (e.id !== 0xae) { return; }
    // Matroska's default language is English.
    const t: MkvTrack = { num: 0, type: 0, codec: '', lang: 'eng', comp: -1, strip: '', enc: false };
    kids(te, function (x, v) {
      if (x.id === 0xd7) { t.num = uintOf(v); }
      if (x.id === 0x83) { t.type = uintOf(v); }
      if (x.id === 0x86) { t.codec = ascii(v); }
      if (x.id === 0x22b59c) { t.lang = ascii(v); }
      if (x.id === 0x6d80) {
        kids(v, function (ce, cv) {
          if (ce.id !== 0x6240) { return; }
          kids(cv, function (c2, c2v) {
            if (c2.id === 0x5035) { t.enc = true; }
            if (c2.id !== 0x5034) { return; }
            t.comp = 0;
            kids(c2v, function (c3, c3v) {
              if (c3.id === 0x4254) { t.comp = uintOf(c3v); }
              if (c3.id === 0x4255) { t.strip = bytesOf(c3v); }
            });
          });
        });
      }
    });
    out.push(t);
  });
  return out;
}

type Block = { data: string; dur: number } | string;

/** The block element at the start of s: its payload bytes and BlockDuration (−1 = none). */
function blockOf(s: string, want: number): Block {
  const e = el(s, 0);
  if (!e || e.size < 0) { return 'not-block'; }
  if (e.id !== 0xa3 && e.id !== 0xa0) { return 'not-block'; }
  if (e.end > s.length) { return 'short:' + e.end; }
  let b = '';
  let dur = -1;
  if (e.id === 0xa3) { b = s.substring(e.data, e.end); } else {
    kids(s.substring(e.data, e.end), function (x, v) { if (x.id === 0xa1) { b = v; } if (x.id === 0x9b) { dur = uintOf(v); } });
  }
  if (b.length < 4) { return 'not-block'; }
  const f = u8(b, 0);
  let vl = 1;
  while (vl <= 8 && !(f & (0x80 >> (vl - 1)))) { vl++; }
  let tn = f & (0xff >> vl);
  for (let k = 1; k < vl; k++) { tn = tn * 256 + u8(b, k); }
  if (tn !== want) { return 'not-block'; }
  if (u8(b, vl + 2) & 0x06) { return 'not-block'; }
  return { data: bytesOf(b.substring(vl + 3)), dur: dur };
}

function extractMkv(d: ExtractDeps, r: Reader, head: string): Promise<ExtractResult> {
  const eb = el(head, 0);
  if (!eb || eb.end < 0) { return Promise.resolve({ ok: false, reason: 'container' } as ExtractResult); }
  const sg = el(head, eb.end);
  if (!sg || sg.id !== 0x18538067) { return Promise.resolve({ ok: false, reason: 'container' } as ExtractResult); }
  const seg = sg.data;
  let infoS = '';
  let tracksS = '';
  let cuesAt = -1;
  let tracksAt = -1;
  let infoAt = -1;
  let n = 0;
  function hdr(off: number): Promise<string | null> {
    return off + 16 <= head.length ? Promise.resolve(head.substring(off, off + 16)) : r.get(off, 16);
  }
  function payload(off: number, e: El): Promise<string | null> {
    if (off + e.end <= head.length) { return Promise.resolve(head.substring(off + e.data, off + e.end)); }
    return e.size <= PIECE ? r.get(off + e.data, e.size) : Promise.resolve(null);
  }
  function walk(off: number): Promise<void> {
    if (n++ >= 40) { return Promise.resolve(); }
    return hdr(off).then(function (h): Promise<void> | undefined {
      const e = h ? el(h, 0) : null;
      if (!e || e.size < 0 || e.id === 0x1f43b675) { return undefined; }
      if (e.id === 0x1c53bb6b) { cuesAt = off; }
      if (e.id === 0x1549a966 || e.id === 0x1654ae6b || e.id === 0x114d9b74) {
        return payload(off, e).then(function (p) {
          if (p !== null && e.id === 0x1549a966) { infoS = p; }
          if (p !== null && e.id === 0x1654ae6b) { tracksS = p; }
          if (p !== null && e.id === 0x114d9b74) {
            kids(p, function (sk, sb) {
              if (sk.id !== 0x4dbb) { return; }
              let sid = 0;
              let pos = -1;
              kids(sb, function (x, xv) { if (x.id === 0x53ab) { sid = uintOf(xv); } if (x.id === 0x53ac) { pos = uintOf(xv); } });
              if (pos < 0) { return; }
              if (sid === 0x1c53bb6b && cuesAt < 0) { cuesAt = seg + pos; }
              if (sid === 0x1654ae6b && tracksAt < 0) { tracksAt = seg + pos; }
              if (sid === 0x1549a966 && infoAt < 0) { infoAt = seg + pos; }
            });
          }
          return walk(off + e.end);
        });
      }
      return walk(off + e.end);
    });
  }
  function viaSeek(at: number, id: number, set: (p: string) => void): Promise<void> {
    if (at < 0) { return Promise.resolve(); }
    return r.get(at, 16).then(function (h): Promise<void> | undefined {
      const e = h ? el(h, 0) : null;
      if (!e || e.id !== id || e.size < 0 || e.size > PIECE) { return undefined; }
      return r.get(at + e.data, e.size).then(function (p) { if (p !== null) { set(p); } });
    });
  }
  return walk(seg).then(function () {
    return tracksS ? undefined : viaSeek(tracksAt, 0x1654ae6b, function (p) { tracksS = p; });
  }).then(function () {
    return infoS ? undefined : viaSeek(infoAt, 0x1549a966, function (p) { infoS = p; });
  }).then(function (): Promise<ExtractResult> | ExtractResult {
    if (d.cancelled()) { return { ok: false, reason: 'cancelled' }; }
    if (r.dead()) { return { ok: false, reason: 'read' }; }
    let scale = 1000000;
    kids(infoS, function (x, v) { if (x.id === 0x2ad7b1) { scale = uintOf(v) || scale; } });
    const subs = mkvTracks(tracksS).filter(function (t) { return t.type === 0x11; });
    // The engine lists the file's subtitle tracks in file order (as mergeProbe relies on): only an
    // exact count and an agreeing language say which file track the engine's track is.
    if (subs.length !== d.count || d.ordinal < 0 || d.ordinal >= subs.length) { return { ok: false, reason: 'no-track' }; }
    const t = subs[d.ordinal];
    if (!languagesAgree(d.language, t.lang)) { return { ok: false, reason: 'no-track' }; }
    if (!/^S_TEXT\/(UTF8|ASS|SSA|WEBVTT)/.test(t.codec)) { return { ok: false, reason: /^S_TEXT\//.test(t.codec) ? 'no-track' : 'image' }; }
    if (t.enc || t.comp === 0 || (t.comp > 0 && t.comp !== 3)) { return { ok: false, reason: 'compressed' }; }
    const isAss = /^S_TEXT\/(ASS|SSA)/.test(t.codec);
    if (cuesAt < 0) { return { ok: false, reason: 'not-indexed' }; }
    return r.get(cuesAt, 16).then(function (h): Promise<ExtractResult> | ExtractResult {
      if (!h) { return { ok: false, reason: d.cancelled() ? 'cancelled' : 'read' }; }
      const e = el(h, 0);
      if (!e || e.id !== 0x1c53bb6b || e.size < 0) { return { ok: false, reason: 'not-indexed' }; }
      if (e.size > MAX_INDEX) { return { ok: false, reason: 'too-big' }; }
      return readBig(r, cuesAt + e.data, e.size).then(function (cs): Promise<ExtractResult> | ExtractResult {
        if (cs === null) { return { ok: false, reason: d.cancelled() ? 'cancelled' : 'read' }; }
        const refs: CueRef[] = [];
        let missing = 0;
        kids(cs, function (cp, cv) {
          if (cp.id !== 0xbb) { return; }
          let time = 0;
          kids(cv, function (x, xv) {
            if (x.id === 0xb3) { time = uintOf(xv); return; }
            if (x.id !== 0xb7) { return; }
            let tr = 0;
            let cl = -1;
            let rel = -1;
            let dur = -1;
            kids(xv, function (y, yv) {
              if (y.id === 0xf7) { tr = uintOf(yv); }
              if (y.id === 0xf1) { cl = uintOf(yv); }
              if (y.id === 0xf0) { rel = uintOf(yv); }
              if (y.id === 0xb2) { dur = uintOf(yv); }
            });
            if (tr !== t.num) { return; }
            if (cl < 0 || rel < 0) { missing++; return; }
            refs.push({ time: time, cluster: cl, rel: rel, dur: dur });
          });
        });
        if (!refs.length || missing) { return { ok: false, reason: 'not-indexed' }; }
        if (refs.length > MAX_CUES) { return { ok: false, reason: 'too-many' }; }
        return readBlocks(d, r, seg, scale, t, isAss, refs);
      });
    });
  });
}

function readBlocks(d: ExtractDeps, r: Reader, seg: number, scale: number, t: MkvTrack, isAss: boolean, refs: CueRef[]): Promise<ExtractResult> {
  const out: Array<{ start: number; end: number; text: string }> = [];
  let hl = -1;
  let bad = false;
  const ms = scale / 1000000;
  function realHeader(cl: number): Promise<number | null> {
    return r.get(cl, 16).then(function (h) {
      if (h === null) { return null; }
      const e = el(h, 0);
      return e && e.id === 0x1f43b675 ? e.data : -1;
    });
  }
  function readAt(off: number): Promise<Block | null> {
    return r.get(off, BLOCK_READ).then(function (s): Promise<Block | null> | Block | null {
      if (s === null) { return null; }
      const b = blockOf(s, t.num);
      if (typeof b === 'string' && b.indexOf('short:') === 0) {
        const need = +b.substring(6);
        if (need > MAX_BLOCK) { return 'too-big'; }
        return r.get(off, need).then(function (s2): Block | null { return s2 === null ? null : blockOf(s2, t.num); });
      }
      return b;
    });
  }
  function take(c: CueRef, b: { data: string; dur: number }): void {
    const raw = utf8Text(t.comp === 3 ? t.strip + b.data : b.data);
    if (raw === null) { bad = true; return; }
    const text = cleanCueText(isAss ? assText(raw) : raw);
    if (!text) { return; }
    const start = c.time * ms;
    const durTicks = b.dur >= 0 ? b.dur : c.dur;
    out.push({ start: start, end: durTicks > 0 ? start + durTicks * ms : -1, text: text });
    if (d.onText) { d.onText(text); }
  }
  function one(c: CueRef): Promise<string> {
    const cl = seg + c.cluster;
    function viaHeader(): Promise<string> {
      return realHeader(cl).then(function (h): Promise<string> | string {
        if (h === null) { return 'read'; }
        if (h < 0) { return 'not-indexed'; }
        hl = h;
        return readAt(cl + h + c.rel).then(function (b) {
          if (b === null) { return 'read'; }
          if (typeof b === 'string') { return b === 'too-big' ? 'too-big' : 'not-indexed'; }
          take(c, b);
          return '';
        });
      });
    }
    if (hl < 0) { return viaHeader(); }
    return readAt(cl + hl + c.rel).then(function (b): Promise<string> | string {
      if (b === null) { return 'read'; }
      if (typeof b === 'string') { return b === 'too-big' ? 'too-big' : viaHeader(); }
      take(c, b);
      return '';
    });
  }
  let i = 0;
  function step(): Promise<ExtractResult> {
    if (d.cancelled()) { return Promise.resolve({ ok: false, reason: 'cancelled' } as ExtractResult); }
    if (bad) { return Promise.resolve({ ok: false, reason: 'not-utf8' } as ExtractResult); }
    if (i >= refs.length) {
      if (!out.length) { return Promise.resolve({ ok: false, reason: 'empty' } as ExtractResult); }
      return Promise.resolve({ ok: true, cues: finishTimes(out, !!d.onText), language: t.lang, size: r.total(), track: t.num } as ExtractResult);
    }
    return one(refs[i]).then(function (why): Promise<ExtractResult> | ExtractResult {
      if (why) { return { ok: false, reason: (d.cancelled() ? 'cancelled' : why) as ExtractReason }; }
      i++;
      d.progress(i, refs.length);
      return step();
    });
  }
  if (d.onStart) { d.onStart(t.lang, refs.length); }
  d.progress(0, refs.length);
  return step();
}

// ---------------------------------------------------------------- MP4

function boxes(s: string, start: number, end: number, fn: (t: string, p: number, pe: number) => void): void {
  let i = start;
  let g = 0;
  while (i + 8 <= end && g++ < 100000) {
    let size = u32(s, i);
    const t = bytesOf(s.substring(i + 4, i + 8));
    let h = 8;
    if (size === 1) { size = u64(s, i + 8); h = 16; } else if (size === 0) { size = end - i; }
    if (size < h || i + size > end) { break; }
    fn(t, i + h, i + size);
    i += size;
  }
}

interface Mp4Track { handler: string; codec: string; lang: string; scale: number; offs: number[]; sizes: number[]; starts: number[]; durs: number[] }

function mp4Tracks(moov: string): Mp4Track[] {
  const out: Mp4Track[] = [];
  boxes(moov, 0, moov.length, function (t, p, pe) {
    if (t !== 'trak') { return; }
    const k: Mp4Track = { handler: '', codec: '', lang: '', scale: 0, offs: [], sizes: [], starts: [], durs: [] };
    let chunks: number[] = [];
    let stsc: number[][] = [];
    let stts: number[][] = [];
    function walk(a: number, b: number): void {
      boxes(moov, a, b, function (t2, p2, pe2) {
        if (t2 === 'mdia' || t2 === 'minf' || t2 === 'stbl') { walk(p2, pe2); return; }
        if (t2 === 'hdlr') { k.handler = bytesOf(moov.substring(p2 + 8, p2 + 12)); }
        if (t2 === 'mdhd') {
          const v = u8(moov, p2);
          k.scale = u32(moov, p2 + (v === 1 ? 20 : 12));
          const l = u16(moov, p2 + (v === 1 ? 32 : 20));
          k.lang = String.fromCharCode(((l >> 10) & 31) + 96, ((l >> 5) & 31) + 96, (l & 31) + 96);
        }
        if (t2 === 'stsd') { k.codec = bytesOf(moov.substring(p2 + 12, p2 + 16)); }
        if (t2 === 'stsz') {
          const one = u32(moov, p2 + 4);
          const n = Math.min(u32(moov, p2 + 8), MAX_CUES * 4);
          k.sizes = [];
          for (let i = 0; i < n; i++) { k.sizes.push(one || u32(moov, p2 + 12 + i * 4)); }
        }
        if (t2 === 'stsc') {
          const n = Math.min(u32(moov, p2 + 4), MAX_CUES * 4);
          stsc = [];
          for (let i = 0; i < n; i++) { stsc.push([u32(moov, p2 + 8 + i * 12), u32(moov, p2 + 12 + i * 12)]); }
        }
        if (t2 === 'stts') {
          const n = Math.min(u32(moov, p2 + 4), MAX_CUES * 4);
          stts = [];
          for (let i = 0; i < n; i++) { stts.push([u32(moov, p2 + 8 + i * 8), u32(moov, p2 + 12 + i * 8)]); }
        }
        if (t2 === 'stco' || t2 === 'co64') {
          const n = Math.min(u32(moov, p2 + 4), MAX_CUES * 4);
          chunks = [];
          for (let i = 0; i < n; i++) { chunks.push(t2 === 'stco' ? u32(moov, p2 + 8 + i * 4) : u64(moov, p2 + 8 + i * 8)); }
        }
      });
    }
    walk(p, pe);
    const isText = /^(text|sbtl|subt)$/.test(k.handler) || /^(tx3g|wvtt|stpp|c608)$/.test(k.codec);
    if (!isText) { return; }
    let si = 0;
    let j = 0;
    for (let c = 0; c < chunks.length && si < k.sizes.length; c++) {
      while (j + 1 < stsc.length && stsc[j + 1][0] <= c + 1) { j++; }
      const spc = stsc.length ? stsc[j][1] : 1;
      let o = chunks[c];
      for (let q = 0; q < spc && si < k.sizes.length; q++) { k.offs.push(o); o += k.sizes[si]; si++; }
    }
    let at = 0;
    for (let e = 0; e < stts.length && k.starts.length < k.offs.length; e++) {
      for (let q = 0; q < stts[e][0] && k.starts.length < k.offs.length; q++) { k.starts.push(at); k.durs.push(stts[e][1]); at += stts[e][1]; }
    }
    out.push(k);
  });
  return out;
}

function sampleText(sIn: string, codec: string): string | null {
  const s = bytesOf(sIn);
  if (codec === 'tx3g') {
    if (s.length < 2) { return ''; }
    const n = u16(s, 0);
    const body = s.substring(2, 2 + n);
    if (n >= 2 && u8(body, 0) === 0xfe && u8(body, 1) === 0xff) { return utf16be(body.substring(2)); }
    return utf8Text(body);
  }
  // wvtt: 'vttc' boxes carry the text in 'payl'; 'vtte' is an empty gap.
  let payl = '';
  boxes(s, 0, s.length, function (t, p, pe) {
    if (t === 'vttc') { boxes(s, p, pe, function (t2, p2, pe2) { if (t2 === 'payl') { payl += (payl ? '\n' : '') + s.substring(p2, pe2); } }); }
  });
  return payl ? utf8Text(payl) : '';
}

function extractMp4(d: ExtractDeps, r: Reader): Promise<ExtractResult> {
  let moovAt = -1;
  let moovSize = 0;
  let n = 0;
  function walk(off: number): Promise<void> {
    if (n++ >= 40) { return Promise.resolve(); }
    return r.get(off, 16).then(function (h): Promise<void> | undefined {
      if (!h || h.length < 8) { return undefined; }
      let size = u32(h, 0);
      const t = bytesOf(h.substring(4, 8));
      if (size === 1) { size = u64(h, 8); } else if (size === 0) { size = r.total() - off; }
      if (size < 8) { return undefined; }
      if (t === 'moov') { moovAt = off; moovSize = size; return undefined; }
      return walk(off + size);
    });
  }
  return walk(0).then(function (): Promise<ExtractResult> | ExtractResult {
    if (d.cancelled()) { return { ok: false, reason: 'cancelled' }; }
    if (moovAt < 0) { return { ok: false, reason: r.dead() ? 'read' : 'container' }; }
    if (moovSize > MAX_MOOV) { return { ok: false, reason: 'too-big' }; }
    return readBig(r, moovAt, moovSize).then(function (mv): Promise<ExtractResult> | ExtractResult {
      if (mv === null) { return { ok: false, reason: d.cancelled() ? 'cancelled' : 'read' }; }
      const texts = mp4Tracks(mv.substring(8));
      if (texts.length !== d.count || d.ordinal < 0 || d.ordinal >= texts.length) { return { ok: false, reason: 'no-track' }; }
      const t = texts[d.ordinal];
      if (!languagesAgree(d.language, t.lang)) { return { ok: false, reason: 'no-track' }; }
      if (t.codec !== 'tx3g' && t.codec !== 'wvtt') { return { ok: false, reason: 'no-track' }; }
      if (!t.offs.length || !t.scale) { return { ok: false, reason: 'empty' }; }
      if (t.offs.length > MAX_CUES * 2) { return { ok: false, reason: 'too-many' }; }
      return readSamples(d, r, t);
    });
  });
}

function readSamples(d: ExtractDeps, r: Reader, t: Mp4Track): Promise<ExtractResult> {
  // Groups of neighbouring samples, read in one request each.
  const groups: Array<{ a: number; b: number; from: number; to: number }> = [];
  for (let i = 0; i < t.offs.length; i++) {
    const a = t.offs[i];
    const b = a + t.sizes[i];
    const g = groups.length ? groups[groups.length - 1] : null;
    if (g && a >= g.b && a - g.b <= MERGE_GAP && b - g.a <= PIECE) { g.b = b; g.to = i; continue; }
    groups.push({ a: a, b: b, from: i, to: i });
  }
  const out: Array<{ start: number; end: number; text: string }> = [];
  const k = 1000 / t.scale;
  let gi = 0;
  function step(): Promise<ExtractResult> {
    if (d.cancelled()) { return Promise.resolve({ ok: false, reason: 'cancelled' } as ExtractResult); }
    if (gi >= groups.length) {
      if (!out.length) { return Promise.resolve({ ok: false, reason: 'empty' } as ExtractResult); }
      if (out.length > MAX_CUES) { return Promise.resolve({ ok: false, reason: 'too-many' } as ExtractResult); }
      return Promise.resolve({ ok: true, cues: finishTimes(out, !!d.onText), language: t.lang, size: r.total(), track: 0 } as ExtractResult);
    }
    const g = groups[gi];
    return r.get(g.a, g.b - g.a).then(function (s): Promise<ExtractResult> | ExtractResult {
      if (s === null) { return { ok: false, reason: d.cancelled() ? 'cancelled' : 'read' }; }
      for (let i = g.from; i <= g.to; i++) {
        const raw = sampleText(s.substring(t.offs[i] - g.a, t.offs[i] - g.a + t.sizes[i]), t.codec);
        if (raw === null) { return { ok: false, reason: 'not-utf8' }; }
        const text = cleanCueText(raw);
        if (!text || i >= t.starts.length) { continue; }
        out.push({ start: t.starts[i] * k, end: (t.starts[i] + t.durs[i]) * k, text: text });
        if (d.onText) { d.onText(text); }
      }
      gi++;
      d.progress(g.to + 1, t.offs.length);
      return step();
    });
  }
  if (d.onStart) { d.onStart(t.lang, t.offs.length); }
  d.progress(0, t.offs.length);
  return step();
}

// ---------------------------------------------------------------- entry point

/** Reads the engine's text track `ordinal` (of `count`) from the file behind `read`. */
export function extractEmbedded(d: ExtractDeps): Promise<ExtractResult> {
  const r = reader(d);
  return r.get(0, 65536).then(function (head): Promise<ExtractResult> | ExtractResult {
    if (d.cancelled()) { return { ok: false, reason: 'cancelled' }; }
    if (head === null) { return { ok: false, reason: 'read' }; }
    if (head.length >= 4 && u32(head, 0) === 0x1a45dfa3) { return extractMkv(d, r, head); }
    const box = head.length >= 8 ? bytesOf(head.substring(4, 8)) : '';
    if (/^(ftyp|moov|free|mdat|wide|skip)$/.test(box)) { return extractMp4(d, r); }
    return { ok: false, reason: 'container' };
  }).then(null, function () { return { ok: false, reason: d.cancelled() ? 'cancelled' : 'read' } as ExtractResult; });
}
