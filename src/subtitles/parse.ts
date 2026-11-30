// Universal Subtitle Engine, S1: SRT and WebVTT parsers (plain text out, never HTML).
// Tolerant of what real files contain: BOM, CRLF / CR line ends, missing or extra blank lines,
// cue numbers glued to the previous text, "," or "." before milliseconds, 1–3 digit milliseconds,
// missing hours, <i>/<b>/<font> and {\an8} tags, WebVTT voice / class / timestamp tags, NOTE / STYLE /
// REGION blocks and cue settings. Bounded: at most MAX_CHARS of input and MAX_CUES cues.
import type { Cue, ParseResult, SubtitleFormat } from './types.ts';

export const MAX_CHARS = 2000000;
export const MAX_CUES = 20000;
export const MAX_CUE_TEXT = 1000;
/** Longest single cue accepted (a broken end time must not cover the rest of the film). */
export const MAX_CUE_MS = 60000;

const ARROW = /-->/;
const TIME = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}[.,]\d{1,3}|\d{1,2}:\d{1,2})\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}[.,]\d{1,3}|\d{1,2}:\d{1,2})/;

/** "01:02:03,5" / "02:03.500" / "1:02:03.045" → ms; NaN when unreadable. */
export function parseTimestamp(s: string): number {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(s.replace(/^\s+|\s+$/g, ''));
  if (!m) { return NaN; }
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (min > 59 || sec > 59) { return NaN; }
  let frac = m[4] || '0';
  while (frac.length < 3) { frac += '0'; }
  return ((h * 60 + min) * 60 + sec) * 1000 + Number(frac);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', lrm: '', rlm: '' };

/** Markup → plain text: tags and ASS overrides removed, entities decoded, blank lines dropped. */
export function cleanCueText(raw: string): string {
  let s = raw.replace(/\{\\[^}]*\}/g, '').replace(/<[^>]*>/g, '');
  s = s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (all: string, name: string): string {
    if (name.charAt(0) === '#') {
      const code = name.charAt(1) === 'x' || name.charAt(1) === 'X' ? parseInt(name.substring(2), 16) : parseInt(name.substring(1), 10);
      return code > 0 && code < 0x110000 && code !== 0xfeff ? String.fromCharCode(code > 0xffff ? 0xfffd : code) : '';
    }
    const v = ENTITIES[name.toLowerCase()];
    return v !== undefined ? v : all;
  });
  // Control characters (except the line break) never reach the screen.
  s = s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ');
  const lines = s.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    if (l) { out.push(l); }
  }
  return out.join('\n').substring(0, MAX_CUE_TEXT);
}

export function detectFormat(text: string): SubtitleFormat | null {
  const head = text.replace(/^﻿/, '').substring(0, 2000);
  if (/^WEBVTT(?:[ \t]|\r|\n|$)/.test(head)) { return 'webvtt'; }
  if (/^\s*\[Script Info\]/i.test(head)) { return null; }
  return TIME.test(head.split(/\r\n|\r|\n/).filter(function (l) { return ARROW.test(l); })[0] || '') ? 'srt' : null;
}

function fail(error: ParseResult['error'], format: SubtitleFormat | null): ParseResult {
  return { ok: false, format: format, cues: [], skipped: 0, error: error };
}

/** One state machine for both formats: a timing line opens a cue, text runs to the next blank line. */
function parseLines(text: string, format: SubtitleFormat): ParseResult {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  const cues: Cue[] = [];
  let skipped = 0;
  let i = 0;
  if (format === 'webvtt') {
    // Header runs to the first blank line.
    while (i < lines.length && lines[i].replace(/\s+/g, '') !== '') { i++; }
  }
  while (i < lines.length && cues.length < MAX_CUES) {
    const line = lines[i];
    if (line.replace(/\s+/g, '') === '') { i++; continue; }
    if (format === 'webvtt' && /^(NOTE|STYLE|REGION)(\s|$)/.test(line)) {
      while (i < lines.length && lines[i].replace(/\s+/g, '') !== '') { i++; }
      continue;
    }
    const t = TIME.exec(line);
    if (!t) {
      // A cue number or id line, or stray text: skip it (counted only when it is not an id before a timing line).
      if (!(i + 1 < lines.length && TIME.test(lines[i + 1]))) { skipped++; }
      i++;
      continue;
    }
    const start = parseTimestamp(t[1]);
    const end = parseTimestamp(t[2]);
    i++;
    const body: string[] = [];
    while (i < lines.length && lines[i].replace(/\s+/g, '') !== '') {
      // SRT without blank lines: "12" followed by a timing line is the next cue's number.
      if (TIME.test(lines[i])) { break; }
      if (/^\s*\d+\s*$/.test(lines[i]) && i + 1 < lines.length && TIME.test(lines[i + 1])) { break; }
      body.push(lines[i]);
      i++;
    }
    const txt = cleanCueText(body.join('\n'));
    if (isNaN(start) || isNaN(end) || end <= start || !txt) { skipped++; continue; }
    cues.push({ startMs: start, endMs: Math.min(end, start + MAX_CUE_MS), text: txt });
  }
  // Stable sort by start (files are nearly always in order already).
  for (let k = 0; k < cues.length; k++) { (cues[k] as Cue & { n?: number }).n = k; }
  cues.sort(function (a, b) { return a.startMs - b.startMs || (a as Cue & { n: number }).n - (b as Cue & { n: number }).n; });
  for (let k = 0; k < cues.length; k++) { delete (cues[k] as Cue & { n?: number }).n; }
  if (!cues.length) { return { ok: false, format: format, cues: [], skipped: skipped, error: 'no-cues' }; }
  return { ok: true, format: format, cues: cues, skipped: skipped, error: '' };
}

export function parseSrt(text: string): ParseResult {
  if (!text) { return fail('empty', 'srt'); }
  if (text.length > MAX_CHARS) { return fail('too-large', 'srt'); }
  return parseLines(text, 'srt');
}

export function parseWebVtt(text: string): ParseResult {
  if (!text) { return fail('empty', 'webvtt'); }
  if (text.length > MAX_CHARS) { return fail('too-large', 'webvtt'); }
  if (!/^WEBVTT/.test(text.replace(/^﻿/, ''))) { return fail('unknown-format', 'webvtt'); }
  return parseLines(text, 'webvtt');
}

/** Detects the format and parses; a declared format is used only when it agrees with the content. */
export function parseSubtitle(text: string, declared?: SubtitleFormat): ParseResult {
  if (!text) { return fail('empty', null); }
  if (text.length > MAX_CHARS) { return fail('too-large', null); }
  const f = detectFormat(text) || declared || null;
  if (f === 'webvtt') { return parseWebVtt(text); }
  if (f === 'srt') { return parseSrt(text); }
  return fail('unknown-format', null);
}
