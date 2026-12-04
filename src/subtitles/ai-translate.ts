// AI-05: translating a whole online subtitle into the viewer's language with AI (owner decisions
// 2026-12-01, docs/AI-05-PLAN.md rev 4).
//
// - The viewer starts it (one menu row); never automatic.
// - The whole file is translated in adaptive batches (start 120 cues). Only cue texts are sent; times
//   never leave the TV and are never changed. A glossary of names / terms and the last translated
//   lines carry context from batch to batch.
// - Every answer is validated: the same cue numbers in the same order, none missing, extra,
//   duplicated or empty, sane length, no markup. An invalid answer is asked once more, then the job
//   pauses with the reason. Nothing incomplete is ever shown as finished.
// - Model (D11): the route's own choice (Gemini 3.5 Flash-Lite) first; on 503 "high demand" the
//   job switches to Gemini 3.1 Flash-Lite. Never on a quota answer (429), never a paid model.
// - Quotas: the AI layer's limits apply (8 per minute, 200 per day, one at a time). A quota or rate
//   answer pauses the job until the given time; nothing is retried in a loop.
// - USB (D5, D6, D9): validated batches are appended to a part file as they finish, so a quota stop,
//   a lost connection or an app restart resumes without sending them again. The finished translation
//   is written as ASCII JSON (what the app reads back) and as a UTF-8 .srt (for people and other
//   players; one write call, Tizen 3.0 FileStream limits). An identical source (same content hash and
//   target language) is reused without any AI request. Without a drive the translation is for this
//   viewing only: nothing large is written to the TV's own storage. Nothing goes to any cloud store.
import naclLib from 'tweetnacl';
import type { ExternalDrive } from '../app/platform/platform.ts';
import type { AiTextRequest, AiTextResult, AiErrorCode } from '../ai/types.ts';
import { privacyViolation } from '../ai/ai-manager.ts';
import { escapeNonAscii } from '../storage/catalogue-store.ts';
import type { Cue, SubtitleFormat } from './types.ts';
import type { OwnTranslator } from './own-translate.ts';

export const TRANSLATE_KEY = 'act:ai-translate';
/** The extra translator (own-translate.ts): its own row, next to the AI row. */
export const OWN_KEY = 'act:own-translate';
export const AI_NOTE_KEY = 'act:ai-note';
/** B (2026-12-02): opens the list of other target languages; its rows are AI_TO_PREFIX + language. */
export const AI_OTHER_KEY = 'act:ai-other';
export const AI_TO_PREFIX = 'act:ai-to:';
export const AI_LANGUAGES = ['nl', 'en', 'fr', 'de', 'es', 'ar'];
export const BATCH_START = 120;
export const BATCH_MIN = 30;
export const BATCH_MAX = 240;
/** Characters of cue text per batch at most (the measured 120-cue batches were 7–9 K with instructions). */
export const BATCH_MAX_CHARS = 9000;
/** Per-request timeout: 4 of 15 measured requests took 61–89 s (2026-12-01). */
export const REQUEST_TIMEOUT_MS = 120000;
/** D11: the free model used after a 503 "high demand" of the first one. */
export const FALLBACK_MODEL = 'gemini-3.1-flash-lite';
/** Spacing between request starts: the app's 8 requests per minute. */
export const PACE_MS = 7500;
/** Spacing between batches of the own translator (no provider quota per minute). */
export const OWN_PACE_MS = 1000;
/** Pauses shorter than this resume by themselves while the player is open. */
export const AUTO_RESUME_MAX_MS = 15 * 60000;
const GLOSSARY_MAX = 40;
const TAIL_LINES = 5;
const MAX_AUTO_RESUMES = 3;

interface NaclHash { hash(m: Uint8Array): Uint8Array }
const nacl = naclLib as unknown as NaclHash;

const LANG_NAMES: Record<string, string> = { nl: 'Dutch', en: 'English', fr: 'French', de: 'German', es: 'Spanish', it: 'Italian', pt: 'Portuguese', tr: 'Turkish', ar: 'Arabic', pl: 'Polish' };
function langName(code: string): string { return LANG_NAMES[code] || code; }

function utf8(s: string): Uint8Array {
  const b = unescape(encodeURIComponent(s));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) { out[i] = b.charCodeAt(i); }
  return out;
}

/** SHA-512 of a text, first 16 bytes as hex. */
export function hashHex(text: string): string {
  const h = nacl.hash(utf8(text));
  let hex = '';
  for (let i = 0; i < 16; i++) { hex += (h[i] < 16 ? '0' : '') + h[i].toString(16); }
  return hex;
}

/** Content hash of a source subtitle (times and texts): SHA-512, first 16 bytes as hex. */
export function sourceHash(cues: Cue[]): string {
  const parts: string[] = [];
  for (let i = 0; i < cues.length; i++) { parts.push(cues[i].startMs + '|' + cues[i].endMs + '|' + cues[i].text); }
  return hashHex(parts.join('\n'));
}

function pad(n: number, w: number): string { let s = String(n); while (s.length < w) { s = '0' + s; } return s; }
function srtTime(ms: number): string {
  const t = Math.max(0, Math.round(ms));
  return pad(Math.floor(t / 3600000), 2) + ':' + pad(Math.floor(t / 60000) % 60, 2) + ':' + pad(Math.floor(t / 1000) % 60, 2) + ',' + pad(t % 1000, 3);
}

/** SubRip text with the source's times and the given texts (CRLF, numbered from 1). */
export function toSrt(cues: Cue[], texts: string[]): string {
  const out: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    out.push((i + 1) + '\r\n' + srtTime(cues[i].startMs) + ' --> ' + srtTime(cues[i].endMs) + '\r\n' + String(texts[i]).replace(/\r?\n/g, '\r\n') + '\r\n');
  }
  return out.join('\r\n');
}

export interface GlossaryEntry { src: string; dst: string }

/** The request for one batch. Only cue numbers and texts are sent. */
export function batchRequest(lines: Array<{ i: number; t: string }>, from: string, to: string, glossary: GlossaryEntry[], tail: string[]): AiTextRequest {
  const system = [
    'You translate film and TV subtitles from ' + langName(from) + ' into ' + langName(to) + '.',
    'Input: a JSON array of {"i": number, "t": text}. Answer ONLY with a JSON object:',
    '{"lines": [{"i": same number, "t": translation}], "glossary": [{"src": term, "dst": translation}]}.',
    'Keep every i exactly once, in the same order. Translate only t. Keep line breaks (\\n) and leading dialogue dashes.',
    'Natural, short spoken subtitle style. Keep names as they are. No notes, no markup.',
    'glossary: names and recurring terms of this batch (at most 15) with the translation you used.'
  ].join('\n');
  const parts: string[] = [];
  if (glossary.length) { parts.push('Use these earlier choices consistently: ' + JSON.stringify(glossary)); }
  if (tail.length) { parts.push('Previous translated lines (context only, do not output): ' + JSON.stringify(tail)); }
  parts.push('Lines: ' + JSON.stringify(lines));
  return { system: system, prompt: parts.join('\n'), json: true, temperature: 0.2, timeoutMs: REQUEST_TIMEOUT_MS };
}

export type BatchAnswer = { ok: true; texts: string[]; glossary: GlossaryEntry[] } | { ok: false; reason: string };

/** Validates one answer against its batch. Never accepts missing, extra, reordered, duplicated or empty lines. */
export function parseBatchAnswer(text: string, lines: Array<{ i: number; t: string }>): BatchAnswer {
  let o: unknown;
  try { o = JSON.parse(String(text || '').replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')); } catch (e) { return { ok: false, reason: 'not-json' }; }
  const arr = o && typeof o === 'object' ? (o as { lines?: unknown }).lines : null;
  if (!Array.isArray(arr)) { return { ok: false, reason: 'no-lines' }; }
  if (arr.length !== lines.length) { return { ok: false, reason: 'count ' + arr.length + '/' + lines.length }; }
  const texts: string[] = [];
  for (let k = 0; k < lines.length; k++) {
    const a = arr[k] as { i?: unknown; t?: unknown } | null;
    if (!a || typeof a !== 'object' || a.i !== lines[k].i) { return { ok: false, reason: 'order at ' + k }; }
    if (typeof a.t !== 'string') { return { ok: false, reason: 'empty at ' + k }; }
    const t = a.t.replace(/\r/g, '').replace(/^\s+|\s+$/g, '');
    if (!t) { return { ok: false, reason: 'empty at ' + k }; }
    if (/<\/?[a-z][^>]*>/i.test(t)) { return { ok: false, reason: 'markup at ' + k }; }
    const src = lines[k].t.length;
    if (t.length > Math.max(40, src * 4) || (src > 20 && t.length < src * 0.2)) { return { ok: false, reason: 'length at ' + k }; }
    texts.push(t);
  }
  const glossary: GlossaryEntry[] = [];
  const g = (o as { glossary?: unknown }).glossary;
  if (Array.isArray(g)) {
    for (let k = 0; k < g.length && glossary.length < 15; k++) {
      const x = g[k] as { src?: unknown; dst?: unknown } | null;
      if (x && typeof x.src === 'string' && typeof x.dst === 'string' && x.src && x.dst) { glossary.push({ src: x.src.slice(0, 40), dst: x.dst.slice(0, 40) }); }
    }
  }
  return { ok: true, texts: texts, glossary: glossary };
}

// ---- USB store ----

export interface TranslationMeta {
  hash: string;
  lang: string;
  from: string;
  provider: string;
  model: string;
  status: 'partial' | 'complete';
  cues: number;
  at: number;
  /**
   * Section 8: the embedded track this translation came from (hash of title, file size and track; no
   * URL). When set, the source times are kept next to it, so the translation is found without reading
   * the film again.
   */
  alias?: string;
  /** The title shown in the player; names the .srt so the viewer can find it on a PC. */
  name?: string;
  /** The .srt file name written for this translation (the app itself reads only the JSON). */
  srt?: string;
}
interface IndexFile { v: 1; items: Record<string, TranslationMeta> }

export interface TranslationStore {
  state(): Promise<'ready' | 'absent' | 'error'>;
  /** The texts of a complete translation of this source into lang (null: none, or not usable). */
  complete(hash: string, lang: string, cues: number): Promise<string[] | null>;
  /** Validated batches of an unfinished translation (cue index → text). */
  partial(hash: string, lang: string): Promise<Record<number, string>>;
  begin(meta: TranslationMeta): Promise<void>;
  appendBatch(hash: string, lang: string, pairs: Array<[number, string]>): Promise<void>;
  /**
   * Safe finish: JSON written and read back, then the .srt, then the index says complete. With
   * meta.alias, `times` (the source cue times) are written and read back before the index too.
   */
  finish(meta: TranslationMeta, texts: string[], srt: string, times?: Array<[number, number]>): Promise<void>;
  /** Section 8: the complete translation into lang of the embedded track with this alias, or null. */
  byAlias(alias: string, lang: string): Promise<{ cues: Cue[]; from: string } | null>;
}

export function baseName(hash: string, lang: string): string { return hash.slice(0, 16) + '.' + lang; }
const ACCENTS: Record<string, string> = {
  a: 'àáâãäå', c: 'ç', e: 'èéêë', i: 'ìíîï',
  n: 'ñ', o: 'òóôõöø', u: 'ùúûü', y: 'ýÿ'
};
/**
 * File name of the readable .srt: "<title> - <8 hex>.<lang>.srt". Only plain ASCII letters, digits and a few
 * marks are kept (Tizen 3.0 and FAT sticks); accents become the plain letter. No usable title: the code name.
 */
export function srtFileName(name: string | undefined, hash: string, lang: string): string {
  let out = '';
  const src = String(name || '').replace(/·/g, '-');
  for (let i = 0; i < src.length; i++) {
    let ch = src.charAt(i);
    const low = ch.toLowerCase();
    for (const k in ACCENTS) {
      if (Object.prototype.hasOwnProperty.call(ACCENTS, k) && ACCENTS[k].indexOf(low) >= 0) { ch = low === ch ? k : k.toUpperCase(); break; }
    }
    out += /[A-Za-z0-9 ()&',.!+-]/.test(ch) ? ch : ' ';
  }
  out = out.replace(/\.{2,}/g, ' ').replace(/\s+/g, ' ').replace(/^[ .-]+|[ .-]+$/g, '');
  if (out.length > 60) { out = out.slice(0, 60).replace(/[ .-]+$/, ''); }
  return out ? out + ' - ' + hash.slice(0, 8) + '.' + lang + '.srt' : baseName(hash, lang) + '.srt';
}
const INDEX = 'index.json';

/** Writes the readable file; a title name the drive refuses becomes the code name. Resolves the name used. */
function writeReadable(dr: ExternalDrive, name: string, code: string, srt: string): Promise<string> {
  return dr.write(name, srt).then(function () { return name; }, function (e) {
    if (name === code) { throw e; }
    return dr.write(code, srt).then(function () { return code; });
  });
}

function isIndex(x: unknown): x is IndexFile {
  const o = x as IndexFile;
  return !!o && typeof o === 'object' && o.v === 1 && !!o.items && typeof o.items === 'object';
}

export function createTranslationStore(drive: ExternalDrive | null): TranslationStore {
  function readIndex(): Promise<IndexFile> {
    if (!drive) { return Promise.resolve({ v: 1, items: {} }); }
    return drive.read(INDEX).then(function (t) {
      if (!t) { return { v: 1 as const, items: {} }; }
      try { const o = JSON.parse(t); return isIndex(o) ? o : { v: 1 as const, items: {} }; } catch (e) { return { v: 1 as const, items: {} }; }
    });
  }
  function writeIndex(ix: IndexFile): Promise<void> {
    return drive ? drive.write(INDEX, escapeNonAscii(JSON.stringify(ix))) : Promise.resolve();
  }
  function update(key: string, meta: TranslationMeta | null): Promise<void> {
    return readIndex().then(function (ix) {
      if (meta) { ix.items[key] = meta; } else { delete ix.items[key]; }
      return writeIndex(ix);
    });
  }
  const store: TranslationStore = {
    state: function () { return drive ? drive.check() : Promise.resolve('absent' as const); },
    complete: function (hash, lang, cues) {
      if (!drive) { return Promise.resolve(null); }
      const dr = drive;
      const key = baseName(hash, lang);
      return readIndex().then(function (ix) {
        const m = ix.items[key];
        if (!m || m.status !== 'complete' || m.hash !== hash || m.cues !== cues) { return null; }
        return dr.read(key + '.json').then(function (t) {
          if (!t) { return null; }
          try {
            const o = JSON.parse(t) as { v?: number; hash?: string; lang?: string; texts?: unknown };
            if (o.v !== 1 || o.hash !== hash || o.lang !== lang || !Array.isArray(o.texts) || o.texts.length !== cues) { return null; }
            for (let i = 0; i < o.texts.length; i++) { if (typeof o.texts[i] !== 'string' || !o.texts[i]) { return null; } }
            return o.texts as string[];
          } catch (e) { return null; }
        });
      }).then(null, function () { return null; });
    },
    partial: function (hash, lang) {
      const out: Record<number, string> = {};
      if (!drive) { return Promise.resolve(out); }
      return drive.read(baseName(hash, lang) + '.part.jsonl').then(function (t) {
        const rows = (t || '').split('\n');
        for (let r = 0; r < rows.length; r++) {
          if (!rows[r]) { continue; }
          // A line cut off by a removed drive is ignored; its batch is translated again.
          try {
            const o = JSON.parse(rows[r]) as { b?: unknown };
            if (!Array.isArray(o.b)) { continue; }
            for (let k = 0; k < o.b.length; k++) {
              const p = o.b[k] as unknown[];
              if (Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'string' && p[1]) { out[p[0]] = p[1]; }
            }
          } catch (e) { /* torn line */ }
        }
        return out;
      }).then(null, function () { return out; });
    },
    begin: function (meta) {
      if (!drive) { return Promise.resolve(); }
      const key = baseName(meta.hash, meta.lang);
      return readIndex().then(function (ix) {
        const m = ix.items[key];
        if (m && m.status === 'complete' && m.hash === meta.hash) { return; }
        ix.items[key] = meta;
        return writeIndex(ix);
      });
    },
    appendBatch: function (hash, lang, pairs) {
      if (!drive) { return Promise.resolve(); }
      return drive.append(baseName(hash, lang) + '.part.jsonl', escapeNonAscii(JSON.stringify({ b: pairs })) + '\n');
    },
    finish: function (meta, texts, srt, times) {
      if (!drive) { return Promise.resolve(); }
      const dr = drive;
      const key = baseName(meta.hash, meta.lang);
      const json = escapeNonAscii(JSON.stringify({ v: 1, hash: meta.hash, lang: meta.lang, from: meta.from, texts: texts }));
      const tname = baseName(meta.hash, 'times') + '.json';
      const srtName = srtFileName(meta.name, meta.hash, meta.lang);
      const tjson = meta.alias && times ? JSON.stringify({ v: 1, hash: meta.hash, times: times }) : '';
      // The JSON is the copy the app reuses: written (temp + move), read back and compared first.
      return dr.write(key + '.json', json).then(function () { return dr.read(key + '.json'); }).then(function (back) {
        if (back !== json) { throw new Error('read-back mismatch'); }
        if (!tjson) { return undefined; }
        return dr.write(tname, tjson).then(function () { return dr.read(tname); }).then(function (tb) {
          if (tb !== tjson) { throw new Error('read-back mismatch'); }
        });
      }).then(function () {
        return writeReadable(dr, srtName, key + '.srt', srt);
      }).then(function (used) {
        const m: TranslationMeta = { hash: meta.hash, lang: meta.lang, from: meta.from, provider: meta.provider, model: meta.model, status: 'complete', cues: meta.cues, at: meta.at, srt: used };
        if (meta.name) { m.name = meta.name; }
        if (tjson && meta.alias) { m.alias = meta.alias; }
        return update(key, m);
      }).then(function () {
        return dr.remove(key + '.part.jsonl').then(null, function () { /* harmless leftover */ });
      });
    },
    byAlias: function (alias, lang) {
      if (!drive || !alias) { return Promise.resolve(null); }
      const dr = drive;
      return readIndex().then(function (ix): Promise<{ cues: Cue[]; from: string } | null> | null {
        let m: TranslationMeta | null = null;
        for (const k in ix.items) {
          if (!Object.prototype.hasOwnProperty.call(ix.items, k)) { continue; }
          const it = ix.items[k];
          if (it && it.alias === alias && it.lang === lang && it.status === 'complete') { m = it; break; }
        }
        if (!m) { return null; }
        const meta = m;
        return dr.read(baseName(meta.hash, 'times') + '.json').then(function (t): Promise<{ cues: Cue[]; from: string } | null> | null {
          if (!t) { return null; }
          let times: Array<[number, number]>;
          try {
            const o = JSON.parse(t) as { v?: number; hash?: string; times?: unknown };
            if (o.v !== 1 || o.hash !== meta.hash || !Array.isArray(o.times) || o.times.length !== meta.cues) { return null; }
            times = o.times as Array<[number, number]>;
            for (let i = 0; i < times.length; i++) {
              const x = times[i];
              if (!Array.isArray(x) || typeof x[0] !== 'number' || typeof x[1] !== 'number' || x[1] < x[0]) { return null; }
            }
          } catch (e) { return null; }
          return store.complete(meta.hash, lang, meta.cues).then(function (texts) {
            if (!texts) { return null; }
            const cues: Cue[] = [];
            for (let i = 0; i < texts.length; i++) { cues.push({ startMs: times[i][0], endMs: times[i][1], text: texts[i] }); }
            return { cues: cues, from: meta.from };
          });
        });
      }).then(null, function () { return null; });
    }
  };
  return store;
}

// ---- online subtitles kept on the drive (Lupin B, owner decision 2026-12-01) ----

/** 'kept' on the drive, no drive ('absent'), or the drive could not be written ('error'). */
export type KeptState = 'kept' | 'absent' | 'error';

/** A downloaded online subtitle on the USB drive, so the same file is not downloaded again. */
export interface OnlineCache {
  get(provider: string, id: string): Promise<{ text: string; format: SubtitleFormat } | null>;
  /**
   * Keeps the file for the app (JSON) and, E (owner, 2026-12-02), as a readable "<title> - <8 hex>.<lang>.srt"
   * with the source times. Files that are already there are not written again.
   */
  put(provider: string, id: string, language: string, format: SubtitleFormat, text: string, readable?: { name: string; cues: Cue[] }): Promise<KeptState>;
}

/** "o-<16 hex>.json" next to the translations (no URL or title in the name). */
export function onlineFileName(provider: string, id: string): string { return 'o-' + hashHex(provider + '|' + id).slice(0, 16) + '.json'; }

/** ASCII JSON {v, provider, id, language, format, text} (the TV reads non-ASCII back wrongly). Errors: as if absent. */
export function createOnlineCache(drive: ExternalDrive | null): OnlineCache {
  return {
    get: function (provider, id) {
      if (!drive) { return Promise.resolve(null); }
      const dr = drive;
      return dr.check().then(function (s): Promise<{ text: string; format: SubtitleFormat } | null> | null {
        if (s !== 'ready') { return null; }
        return dr.read(onlineFileName(provider, id)).then(function (t) {
          if (!t) { return null; }
          try {
            const o = JSON.parse(t) as { v?: number; provider?: string; id?: string; format?: string; text?: unknown };
            if (o.v === 1 && o.provider === provider && o.id === id && typeof o.text === 'string' && o.text && (o.format === 'srt' || o.format === 'webvtt')) {
              return { text: o.text, format: o.format };
            }
          } catch (e) { /* damaged: downloaded again */ }
          return null;
        });
      }).then(null, function () { return null; });
    },
    put: function (provider, id, language, format, text, readable) {
      if (!drive) { return Promise.resolve('absent' as const); }
      const dr = drive;
      return dr.check().then(function (s): Promise<KeptState> | KeptState {
        if (s !== 'ready') { return s; }
        const file = onlineFileName(provider, id);
        const json = escapeNonAscii(JSON.stringify({ v: 1, provider: provider, id: id, language: language, format: format, text: text }));
        return dr.read(file).then(null, function () { return null; }).then(function (old) {
          return old === json ? undefined : dr.write(file, json);
        }).then(function () {
          if (!readable || !readable.cues.length) { return undefined; }
          const lang = String(language || '').toLowerCase().replace(/[^a-z-]/g, '') || 'und';
          const name = srtFileName(readable.name, hashHex(provider + '|' + id), lang);
          const code = file.replace(/\.json$/, '') + '.' + lang + '.srt';
          const texts: string[] = [];
          for (let i = 0; i < readable.cues.length; i++) { texts.push(readable.cues[i].text); }
          return dr.list().then(function (l) { return l.indexOf(name) >= 0 || l.indexOf(code) >= 0; }, function () { return false; }).then(function (there) {
            return there ? undefined : writeReadable(dr, name, code, toSrt(readable.cues, texts)).then(function () { return undefined; });
          });
        }).then(function () { return 'kept' as const; });
      }).then(null, function () { return 'error' as const; });
    }
  };
}

// ---- job ----

/** 'extracting': section 8, the embedded subtitle is being read from the film (before translating). */
export type JobPhase = 'idle' | 'checking' | 'extracting' | 'running' | 'paused' | 'done' | 'failed';
/** Why a job paused or failed (menu row). 'unusable': section 8, the embedded track cannot be read. */
export type JobReason = '' | 'quota' | 'busy' | 'network' | 'invalid' | 'no-ai' | 'disabled' | 'blocked' | 'error' | 'unusable';

export interface JobState {
  phase: JobPhase;
  done: number;
  total: number;
  reason: JobReason;
  /** Automatic resume time (epoch ms; 0 = the viewer resumes with OK). */
  resumeAt: number;
  /** USB drive at the start: 'ready' (kept), 'absent' / 'error' (this viewing only). */
  usb: 'unknown' | 'ready' | 'absent' | 'error';
  /** The finished translation is on the drive. */
  saved: boolean;
  /** Loaded from the drive (no AI request). */
  reused: boolean;
}

export interface JobDeps {
  cues: Cue[];
  hash: string;
  from: string;
  to: string;
  /** The own translator instead of the AI layer (the caller gives it its own hash / alias). */
  own?: OwnTranslator;
  /** One AI request (subtitle.translate); model '' = the route's choice. */
  run: (req: AiTextRequest, model: string) => Promise<AiTextResult>;
  store: TranslationStore;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  onChange: () => void;
  /** All cues translated and validated: the texts in cue order. */
  onDone: (texts: string[]) => void;
  log?: (msg: string, data?: Record<string, unknown>) => void;
  /** Section 8: alias of the embedded track (TranslationMeta.alias); the source times are kept with it. */
  alias?: string;
  /** The title shown in the player; names the .srt on the drive (TranslationMeta.name). */
  name?: string;
  /**
   * Read while translating (section 8, speed A): `cues` grows while this returns true (cue i stays cue i);
   * batches are sent as soon as enough cues are there. Without it `cues` is complete from the start.
   */
  more?: () => boolean;
  /** With `more`: the number of cues expected in all (the menu total while they still arrive). */
  expected?: () => number;
}

export interface TranslationJob {
  start(): void;
  cancel(): void;
  state(): JobState;
  /** With JobDeps.more: new cues arrived, or the source is complete. */
  fed?(): void;
}

function pauseReason(code: AiErrorCode): { reason: JobReason; waitMs: number; fail: boolean } {
  switch (code) {
    case 'quota': case 'rate-limited': case 'budget': case 'user-quota': return { reason: 'quota', waitMs: 60000, fail: false };
    case 'unavailable': return { reason: 'busy', waitMs: 60000, fail: false };
    case 'network': case 'timeout': case 'busy': return { reason: 'network', waitMs: 60000, fail: false };
    case 'disabled': return { reason: 'disabled', waitMs: 0, fail: true };
    case 'no-consent': case 'no-credentials': case 'no-key-store': case 'no-route': case 'invalid-key': case 'permission': case 'not-configured':
      return { reason: 'no-ai', waitMs: 0, fail: true };
    case 'blocked': case 'privacy-blocked': return { reason: 'blocked', waitMs: 0, fail: false };
    case 'bad-response': case 'too-large': return { reason: 'invalid', waitMs: 0, fail: false };
    default: return { reason: 'error', waitMs: 0, fail: false };
  }
}

export function createTranslationJob(d: JobDeps): TranslationJob {
  let n = d.cues.length;
  // One copy of the translated texts; the source cues are only referenced.
  const texts: Array<string | null> = [];
  for (let i = 0; i < n; i++) { texts.push(null); }
  const st: JobState = { phase: 'idle', done: 0, total: n, reason: '', resumeAt: 0, usb: 'unknown', saved: false, reused: false };
  // Read while translating: validated batches from the drive for cues that have not arrived yet.
  let resume: Record<number, string> = {};
  let waiting = false;
  let gen = 0;
  let timer: unknown = null;
  let size = BATCH_START;
  let model = '';
  let usedModel = '';
  let lastStart = 0;
  let glossary: GlossaryEntry[] = [];
  let tail: string[] = [];
  let autoResumes = 0;
  let persist = false;
  const pace = d.own ? OWN_PACE_MS : PACE_MS;
  const provider = d.own ? 'own' : 'gemini';

  function log(msg: string, data?: Record<string, unknown>): void { if (d.log) { d.log(msg, data); } }
  function changed(): void { d.onChange(); }
  function count(): number { let c = 0; for (let i = 0; i < n; i++) { if (texts[i] !== null) { c++; } } return c; }
  function arriving(): boolean { return !!d.more && d.more(); }
  /** Cues that arrived since: their (saved or unsendable) texts, the totals. */
  function grow(): void {
    while (texts.length < d.cues.length) {
      const i = texts.length;
      const r = resume[i];
      texts.push(typeof r === 'string' && r ? r : (privacyViolation(d.cues[i].text) ? d.cues[i].text : null));
    }
    n = texts.length;
    st.total = Math.max(n, d.more && d.expected ? d.expected() : 0);
    st.done = count();
  }
  function later(fn: () => void, ms: number): void {
    if (timer !== null) { d.clearTimer(timer); }
    const my = gen;
    timer = d.setTimer(function () { timer = null; if (my === gen) { fn(); } }, Math.max(0, ms));
  }

  function pause(reason: JobReason, waitMs: number): void {
    st.phase = 'paused';
    st.reason = reason;
    st.resumeAt = 0;
    if (waitMs > 0 && waitMs <= AUTO_RESUME_MAX_MS && autoResumes < MAX_AUTO_RESUMES) {
      autoResumes++;
      st.resumeAt = d.now() + waitMs;
      later(function () { st.phase = 'running'; st.reason = ''; st.resumeAt = 0; changed(); next(); }, waitMs);
    } else if (waitMs > 0) {
      st.resumeAt = d.now() + waitMs;
    }
    log('ai-translate: paused', { reason: reason, done: st.done, total: n, waitMs: waitMs });
    changed();
  }

  function finish(): void {
    grow();
    const all: string[] = [];
    for (let i = 0; i < n; i++) { all.push(texts[i] as string); }
    const my = gen;
    const meta: TranslationMeta = { hash: d.hash, lang: d.to, from: d.from, provider: provider, model: usedModel, status: 'complete', cues: n, at: d.now() };
    if (d.name) { meta.name = d.name; }
    let times: Array<[number, number]> | undefined;
    if (d.alias) {
      meta.alias = d.alias;
      times = [];
      for (let i = 0; i < n; i++) { times.push([d.cues[i].startMs, d.cues[i].endMs]); }
    }
    const save = persist ? d.store.finish(meta, all, toSrt(d.cues, all), times).then(function () { return true; }, function (e) {
      log('ai-translate: not saved', { error: String(e && (e as Error).message) });
      return false;
    }) : Promise.resolve(false);
    save.then(function (ok) {
      if (my !== gen) { return; }
      st.saved = ok;
      st.phase = 'done';
      st.reason = '';
      log('ai-translate: done', { total: n, saved: ok, model: usedModel });
      d.onDone(all);
      changed();
    });
  }

  /** The next run of untranslated cues, within the batch size and character budget. */
  function nextBatch(): Array<{ i: number; t: string }> {
    const out: Array<{ i: number; t: string }> = [];
    let chars = 0;
    for (let i = 0; i < n && out.length < size; i++) {
      if (texts[i] !== null) { if (out.length) { break; } continue; }
      const t = d.cues[i].text;
      if (out.length && chars + t.length > BATCH_MAX_CHARS) { break; }
      out.push({ i: i, t: t });
      chars += t.length;
    }
    return out;
  }

  function next(): void {
    if (st.phase !== 'running') { return; }
    grow();
    if (count() >= n && !arriving()) { finish(); return; }
    const wait = lastStart + pace - d.now();
    if (wait > 0) { later(next, wait); return; }
    const batch = nextBatch();
    // Read while translating: a batch that reaches the last cue read so far waits until it is full.
    if (arriving() && (!batch.length || (batch[batch.length - 1].i === n - 1 && batch.length < size))) { waiting = true; return; }
    send(batch, 1);
  }

  function send(batch: Array<{ i: number; t: string }>, attempt: number): void {
    const my = gen;
    lastStart = d.now();
    const t0 = lastStart;
    const asked = d.own ? d.own.translate(batch, d.from, d.to) : d.run(batchRequest(batch, d.from, d.to, glossary, tail), model);
    asked.then(function (r) {
      if (my !== gen) { return; }
      if (!r.ok) {
        if (!d.own && r.code === 'unavailable' && model !== FALLBACK_MODEL) {
          // D11: 503 "high demand" → the other free Flash-Lite model, same batch (not a retry of an answer).
          model = FALLBACK_MODEL;
          log('ai-translate: model busy, switching', { to: model });
          later(function () { send(batch, attempt); }, PACE_MS);
          return;
        }
        if (r.code === 'privacy-blocked') {
          // A cue carried something that must not be sent (a URL in a credit line): keep it as it is.
          const before = count();
          keepUnsendable(batch);
          if (count() > before) { later(next, 0); return; }
          // Otherwise the context (glossary / previous lines) tripped the guard: send without it, once.
          glossary = [];
          tail = [];
          if (attempt < 2) { later(function () { send(batch, attempt + 1); }, PACE_MS); return; }
        }
        const p = pauseReason(r.code);
        if (p.fail) { st.phase = 'failed'; st.reason = p.reason; log('ai-translate: failed', { code: r.code }); changed(); return; }
        pause(p.reason, r.retryAfterMs > 0 ? r.retryAfterMs : p.waitMs);
        return;
      }
      const a = parseBatchAnswer(r.text, batch);
      if (!a.ok) {
        log('ai-translate: invalid answer', { reason: a.reason, attempt: attempt, size: batch.length });
        if (attempt < 2) { later(function () { send(batch, attempt + 1); }, pace); return; }
        // Asked twice: pause; a smaller batch is tried when the viewer resumes.
        size = Math.max(BATCH_MIN, Math.floor(size / 2));
        pause('invalid', 0);
        return;
      }
      usedModel = r.model;
      autoResumes = 0;
      if (model === FALLBACK_MODEL) {
        // Speed B: the other model only stood in for this batch; the next one goes to the first model again.
        model = '';
        log('ai-translate: back to the first model');
      }
      const pairs: Array<[number, string]> = [];
      for (let k = 0; k < batch.length; k++) { texts[batch[k].i] = a.texts[k]; pairs.push([batch[k].i, a.texts[k]]); }
      st.done = count();
      mergeGlossary(a.glossary);
      tail = a.texts.slice(-TAIL_LINES);
      const ms = d.now() - t0;
      if (ms > 45000) { size = Math.max(BATCH_MIN, Math.round(size * 0.75)); } else if (ms < 15000 && r.usage.outputTokens < 12000) { size = Math.min(BATCH_MAX, Math.round(size * 1.25)); }
      log('ai-translate: batch', { cues: batch.length, ms: ms, inTok: r.usage.inputTokens, outTok: r.usage.outputTokens, model: r.model, done: st.done, total: n });
      changed();
      const saved = persist ? d.store.appendBatch(d.hash, d.to, pairs).then(null, function () {
        // The drive went away: carry on for this viewing; resuming after a restart redoes those batches.
        persist = false;
        st.usb = 'error';
        log('ai-translate: USB write failed, continuing without saving');
      }) : Promise.resolve();
      saved.then(function () { if (my === gen) { next(); } });
    }, function () {
      if (my !== gen) { return; }
      pause('network', 60000);
    });
  }

  function keepUnsendable(batch: Array<{ i: number; t: string }>): void {
    for (let k = 0; k < batch.length; k++) {
      if (privacyViolation(batch[k].t)) { texts[batch[k].i] = batch[k].t; }
    }
    st.done = count();
  }

  function mergeGlossary(g: GlossaryEntry[]): void {
    for (let k = 0; k < g.length; k++) {
      let seen = false;
      for (let j = 0; j < glossary.length; j++) { if (glossary[j].src === g[k].src) { seen = true; break; } }
      if (!seen && !privacyViolation(g[k].src + ' ' + g[k].dst)) { glossary.push(g[k]); }
    }
    if (glossary.length > GLOSSARY_MAX) { glossary = glossary.slice(glossary.length - GLOSSARY_MAX); }
  }

  return {
    start: function () {
      if (st.phase === 'running' || st.phase === 'checking' || st.phase === 'done') { return; }
      if (st.phase === 'paused' || st.phase === 'failed') {
        // The viewer resumes: validated batches are kept, nothing is sent twice.
        gen++;
        if (timer !== null) { d.clearTimer(timer); timer = null; }
        autoResumes = 0;
        st.phase = 'running';
        st.reason = '';
        st.resumeAt = 0;
        changed();
        next();
        return;
      }
      const my = ++gen;
      st.phase = 'checking';
      changed();
      d.store.state().then(function (u) {
        if (my !== gen) { return null; }
        st.usb = u;
        persist = u === 'ready';
        // Read while translating: a finished copy was looked for by alias before reading (embedded-translate.ts).
        return persist && !d.more ? d.store.complete(d.hash, d.to, n) : null;
      }).then(function (done) {
        if (my !== gen) { return null; }
        if (done) {
          // D6: identical source, same language: no AI request at all.
          for (let i = 0; i < n; i++) { texts[i] = done[i]; }
          st.done = n;
          st.reused = true;
          st.saved = true;
          st.phase = 'done';
          log('ai-translate: reused from USB', { total: n });
          d.onDone(done);
          changed();
          return null;
        }
        const none: Record<number, string> = {};
        return persist ? d.store.partial(d.hash, d.to) : none;
      }).then(function (part) {
        if (my !== gen || !part || st.phase === 'done') { return; }
        let resumed = 0;
        resume = part;
        grow();
        for (const k in part) {
          if (Object.prototype.hasOwnProperty.call(part, k)) {
            const i = Number(k);
            if (i >= 0 && i < n && i === Math.floor(i)) { texts[i] = part[i]; resumed++; }
          }
        }
        // Lines that must never be sent (URLs, e-mail addresses) stay as they are.
        for (let i = 0; i < n; i++) { if (texts[i] === null && privacyViolation(d.cues[i].text)) { texts[i] = d.cues[i].text; } }
        st.done = count();
        if (resumed) { log('ai-translate: resumed', { cues: resumed, total: n }); }
        const begin = persist ? d.store.begin({ hash: d.hash, lang: d.to, from: d.from, provider: provider, model: '', status: 'partial', cues: n, at: d.now() }).then(null, function () {
          persist = false;
          st.usb = 'error';
        }) : Promise.resolve();
        return begin.then(function () {
          if (my !== gen) { return; }
          st.phase = 'running';
          changed();
          next();
        });
      }).then(null, function (e) {
        if (my !== gen) { return; }
        log('ai-translate: start failed', { error: String(e && (e as Error).message) });
        st.phase = 'failed';
        st.reason = 'error';
        changed();
      });
    },
    cancel: function () {
      gen++;
      waiting = false;
      if (timer !== null) { d.clearTimer(timer); timer = null; }
      if (st.phase === 'running' || st.phase === 'checking') { st.phase = 'paused'; st.reason = ''; st.resumeAt = 0; }
    },
    state: function () { return st; },
    fed: function () {
      if (waiting && st.phase === 'running') { waiting = false; next(); return; }
      if (st.phase === 'running' || st.phase === 'paused') { grow(); }
    }
  };
}
