// Age rating badge from the TV guide (Kijkwijzer in the Netherlands: AL, 6, 9, 12, 14, 16, 18;
// other systems show their value as given). A plain text badge in the app's own style, coloured
// by age group; not the official Kijkwijzer pictograms (those are protected artwork).
import { h } from '../utils/dom.ts';

/** Colour group of a rating value: all ages, young, teen, adult, or other. */
export function ageGroup(rating: string): 'all' | 'young' | 'teen' | 'adult' | 'other' {
  const v = String(rating || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (v === 'AL' || v === 'ALL' || v === 'G' || v === 'U' || v === '0' || v === 'TVY' || v === 'TVG') { return 'all'; }
  // US film / TV ratings as some providers state them for movies and series.
  if (v === 'PG' || v === 'TVPG' || v === 'TVY7') { return 'young'; }
  if (v === 'PG13' || v === 'TV14') { return 'teen'; }
  if (v === 'R' || v === 'NC17' || v === 'TVMA') { return 'adult'; }
  const n = parseInt(v, 10);
  if (isNaN(n)) { return 'other'; }
  return n <= 9 ? 'young' : n <= 14 ? 'teen' : 'adult';
}

/** Short badge text: "AL", "12", "PG-13", or the first 5 characters of another value. */
export function ageText(rating: string): string {
  const v = String(rating || '').replace(/^\s+|\s+$/g, '');
  return /^al$/i.test(v) ? 'AL' : v.replace(/\+$/, '').substring(0, 5);
}

/** The badge element, or null when the programme has no rating. */
export function ageBadge(doc: Document, rating: string | undefined): HTMLElement | null {
  if (!rating || !ageText(rating)) { return null; }
  return h(doc, 'span', { className: 'ss-age ss-age--' + ageGroup(rating), text: ageText(rating) });
}
