// Accent-insensitive search keys (2026-11-29). One comparison form for every title / name search:
// lower case, Latin diacritics removed ("Amélie" → "amelie", "München" → "munchen", "Straße" →
// "strasse"). Used only to compare; displayed and stored strings never change.
//   - Reuses the accent table of epg-fallback.ts (foldAccents) — one table in the app.
//   - Tizen 3.0 (WebKit 538) has no String.prototype.normalize: decomposed accents (e + U+0301)
//     are handled by removing the combining marks U+0300–U+036F instead.
//   - ASCII-only text (most titles) is returned after toLowerCase without further work.
// Non-Latin scripts (Arabic, Cyrillic, …) are left as they are.
import { foldAccents } from './epg-fallback.ts';

const NON_ASCII = /[^\x00-\x7f]/;
const NON_ASCII_ALL = /[^\x00-\x7f]/g;
const COMBINING = /[\u0300-\u036f]/g;
// Letters the shared table does not hold (kept here so the guide matching is not changed).
const EXTRA: Record<string, string> = { 'ğ': 'g', 'ĝ': 'g', 'ĥ': 'h', 'ĵ': 'j', 'ŝ': 's', 'ŭ': 'u', 'ẽ': 'e', 'ĩ': 'i', 'ũ': 'u', 'ỳ': 'y', 'ŷ': 'y' };

function foldChar(ch: string): string {
  return Object.prototype.hasOwnProperty.call(EXTRA, ch) ? EXTRA[ch] : foldAccents(ch);
}

/** True when the text has any non-ASCII character (only such text needs folding). */
export function hasNonAscii(s: string): boolean {
  return NON_ASCII.test(s);
}

/** The comparison form of a title, name or query: lower case without Latin accents. */
export function searchKey(s: string): string {
  const l = String(s).toLowerCase();
  if (!NON_ASCII.test(l)) { return l; }
  return l.replace(COMBINING, '').replace(NON_ASCII_ALL, foldChar);
}
