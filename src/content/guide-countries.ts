// EPG-2: free extra TV guides per country (epgshare01, public XMLTV files rebuilt daily). The
// countries are detected from the playlist itself: the country tag in front of channel names
// ("NL: RTL 4", "[UK] BBC One", "DE| ARD"), the country ending of tvg-ids ("RTL4.nl") and, since
// EPG-3, the channel's category ("NL | Sport", "NETHERLANDS", "Deutschland HD"). Only
// countries with enough channels are used, most channels first, at most MAX_COUNTRIES, so a
// playlist with every country in the world does not download every guide.
// Nothing about the user is sent: these are plain downloads of public files.
import type { Channel } from '../models/content.ts';

export const FREE_GUIDE_BASE = 'https://epgshare01.online/epgshare01/';
export const MAX_COUNTRIES = 6;
/** A country needs at least this many channels (and 2% of the playlist) to get its guide. */
export const MIN_CHANNELS = 5;

/** Country code → file on epgshare01 (checked 2026-11-28). Codes not listed have no file. */
const FILES: Record<string, string> = {
  AE: 'AE1', AL: 'AL1', AT: 'AT1', AU: 'AU1', BA: 'BA1', BE: 'BE2', BG: 'BG1', BR: 'BR1', CA: 'CA2', CH: 'CH1',
  CL: 'CL1', CO: 'CO1', CY: 'CY1', CZ: 'CZ1', DE: 'DE1', DK: 'DK1', ES: 'ES1', FI: 'FI1', FR: 'FR1', GR: 'GR1',
  HK: 'HK1', HR: 'HR1', HU: 'HU1', IE: 'IE1', IL: 'IL1', IN: 'IN1', IT: 'IT1', JP: 'JP1', KR: 'KR1', LT: 'LT1',
  LU: 'LU1', LV: 'LV1', MT: 'MT1', MX: 'MX1', NL: 'NL1', NO: 'NO1', NZ: 'NZ1', PL: 'PL1', PT: 'PT1', RO: 'RO1',
  RS: 'RS1', SA: 'SA2', SE: 'SE1', SK: 'SK1', TR: 'TR1', UA: 'UA1', UK: 'UK1', US: 'US2', ZA: 'ZA1'
};

/** Other spellings of the same country (playlist tags and tvg-id endings). "AR" is left out: in
 *  IPTV lists it usually means Arabic, not Argentina. */
const ALIAS: Record<string, string> = {
  GB: 'UK', EN: 'UK', ENG: 'UK', USA: 'US', NED: 'NL', HOL: 'NL', GER: 'DE', DEU: 'DE', FRA: 'FR',
  ESP: 'ES', ITA: 'IT', POR: 'PT', TUR: 'TR', BEL: 'BE', VL: 'BE', SUI: 'CH', AUT: 'AT', POL: 'PL',
  SWE: 'SE', NOR: 'NO', DEN: 'DK', GRE: 'GR', ROM: 'RO', IRL: 'IE', EXYU: 'RS', CAN: 'CA', BRA: 'BR'
};

/**
 * M: countries without a guide of their own whose channels are in other countries' guides
 * (Moroccan channels in the French and Emirati guides: 2M, Al Aoula, Arryadia, Medi 1, MBC 5).
 * Their channels count for those guides, and may take a schedule from any country's guide.
 */
const RELATED: Record<string, string[]> = {
  MA: ['FR', 'AE'], DZ: ['FR', 'AE'], TN: ['FR', 'AE'], EG: ['AE'], LB: ['AE'], IQ: ['AE'], KW: ['AE'], QA: ['AE'],
  JO: ['AE'], SY: ['AE'], LY: ['AE'], OM: ['AE'], BH: ['AE'], YE: ['AE'], PS: ['AE'], AR: ['AE']
};

/** M: false for a country (any case) that has no free guide of its own ('' = unknown: true). */
export function hasOwnGuide(cc: string): boolean {
  if (!cc) { return true; }
  const c = cc.toUpperCase();
  const a = Object.prototype.hasOwnProperty.call(ALIAS, c) ? ALIAS[c] : c;
  return Object.prototype.hasOwnProperty.call(FILES, a);
}

/** Country names in category titles (upper-cased, accents kept). */
const NAMES: Array<[RegExp, string]> = [
  [/\b(NETHERLANDS|NEDERLAND|HOLLAND|DUTCH)\b/, 'NL'], [/\b(UNITED KINGDOM|BRITISH|ENGLAND|SCOTLAND)\b/, 'UK'],
  [/\b(GERMANY|DEUTSCHLAND|GERMAN)\b/, 'DE'], [/\b(BELGI|VLAANDEREN|FLEMISH)/, 'BE'],
  [/\b(FRANCE|FRENCH)\b/, 'FR'], [/\b(SPAIN|ESPANA|SPANISH)\b|ESPAÑA/, 'ES'], [/\b(ITALY|ITALIA|ITALIAN)\b/, 'IT'],
  [/\b(PORTUGAL|PORTUGUESE)\b/, 'PT'], [/\b(TURKEY|TURKIYE|TURKISH)\b|TÜRKIYE/, 'TR'], [/\b(POLAND|POLSKA|POLISH)\b/, 'PL'],
  [/\bAUSTRIA\b|ÖSTERREICH/, 'AT'], [/\b(SWITZERLAND|SCHWEIZ|SUISSE)\b/, 'CH'], [/\b(SWEDEN|SVERIGE)\b/, 'SE'],
  [/\b(NORWAY|NORGE)\b/, 'NO'], [/\b(DENMARK|DANMARK)\b/, 'DK'], [/\b(FINLAND|SUOMI)\b/, 'FI'], [/\b(GREECE|GREEK)\b/, 'GR'],
  [/\b(ROMANIA)\b/, 'RO'], [/\b(IRELAND)\b/, 'IE'], [/\b(CANADA)\b/, 'CA'], [/\b(USA|UNITED STATES|AMERICA)\b/, 'US'],
  [/\b(BRAZIL|BRASIL)\b/, 'BR'], [/\b(MEXICO)\b/, 'MX'], [/\b(INDIA)\b/, 'IN'], [/\b(AUSTRALIA)\b/, 'AU'],
  [/\b(MOROCCO|MAROC|MAROCAINE?|MAGHREB)\b/, 'MA']
];

/** Country of a category title: its tag ("NL | Sport", "[UK] Movies") or a country name in it. */
export function categoryCountry(name: string): string {
  const m = LEAD.exec(name || '');
  const k = m ? code(m[1] || m[2] || m[3] || m[4] || m[5] || '') : '';
  if (k) { return k; }
  const u = String(name || '').toUpperCase();
  for (let i = 0; i < NAMES.length; i++) { if (NAMES[i][0].test(u)) { return NAMES[i][1]; } }
  return '';
}

const LEAD = /^\s*(?:\[([A-Za-z]{2,4})\]|\(([A-Za-z]{2,4})\)|\|([A-Za-z]{2,4})\||([A-Z]{2,4})(?:\s+[A-Z]{2,6})?\s*[:|]|([A-Z]{2})\s+-\s+)/;
const TLD = /\.([a-z]{2})$/i;

function code(raw: string): string {
  const c = raw.toUpperCase();
  const a = Object.prototype.hasOwnProperty.call(ALIAS, c) ? ALIAS[c] : c;
  return Object.prototype.hasOwnProperty.call(FILES, a) || Object.prototype.hasOwnProperty.call(RELATED, a) ? a : '';
}

/** Country of the app language (its guide is taken first when the playlist has its channels). */
export const LANGUAGE_COUNTRY: Record<string, string> = { nl: 'NL', de: 'DE', fr: 'FR', es: 'ES', en: 'UK' };

/** Countries of a playlist that have a free guide, most channels first. EPG-3: the `prefer`
 *  country (the app language's: a Dutch-speaking user gets the Dutch guide, with Kijkwijzer) comes
 *  first whenever the playlist has at least MIN_CHANNELS of its channels, even if other countries
 *  have more. */
export function detectCountries(channels: Channel[], categories?: Array<{ id: string; name: string }>, prefer?: string): string[] {
  // B: several preferred countries, comma separated, in order ("UK,NL": app language, TV language).
  const pref: string[] = [];
  const raw = String(prefer || '').split(',');
  for (let q = 0; q < raw.length; q++) {
    const c = code(raw[q].replace(/^\s+|\s+$/g, ''));
    if (c && pref.indexOf(c) < 0) { pref.push(c); }
  }
  const count: Record<string, number> = {};
  const byCat: Record<string, string> = {};
  if (categories) {
    for (let j = 0; j < categories.length; j++) { byCat['k' + categories[j].id] = categoryCountry(categories[j].name); }
  }
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    let k = '';
    const m = LEAD.exec(c.name || '');
    if (m) { k = code(m[1] || m[2] || m[3] || m[4] || m[5] || ''); }
    if (!k && c.epgKey) {
      const t = TLD.exec(c.epgKey);
      if (t) { k = code(t[1]); }
    }
    if (!k) { k = byCat['k' + c.categoryId] || ''; }
    // M: a country without its own guide counts for the guides that carry its channels.
    const ks = k && !Object.prototype.hasOwnProperty.call(FILES, k) ? (RELATED[k] || []) : k ? [k] : [];
    for (let q = 0; q < ks.length; q++) { count[ks[q]] = (count[ks[q]] || 0) + 1; }
  }
  const min = Math.max(MIN_CHANNELS, Math.ceil(channels.length * 0.02));
  const out: string[] = [];
  for (const k in count) { if (Object.prototype.hasOwnProperty.call(count, k) && count[k] >= min && pref.indexOf(k) < 0) { out.push(k); } }
  out.sort(function (a, b) { return count[b] - count[a] || (a < b ? -1 : 1); });
  for (let q = pref.length - 1; q >= 0; q--) { if ((count[pref[q]] || 0) >= MIN_CHANNELS) { out.unshift(pref[q]); } }
  return out.slice(0, MAX_COUNTRIES);
}

/** EPG-3: a playlist channel's country, lower case ('nl', 'uk', …; '' unknown): its name tag,
 *  then its tvg-id ending, then its category. Codes without a free guide count as known too
 *  ('ar'), so an Arabic "MBC" does not take another country's MBC. */
export function channelCountryFn(categories?: Array<{ id: string; name: string }>): (c: Channel) => string {
  const byCat: Record<string, string> = {};
  if (categories) {
    for (let j = 0; j < categories.length; j++) {
      const m = LEAD.exec(categories[j].name || '');
      const raw = m ? (m[1] || m[2] || m[3] || m[4] || m[5] || '') : '';
      byCat['k' + categories[j].id] = (code(raw) || categoryCountry(categories[j].name) || raw).toLowerCase();
    }
  }
  return function (c: Channel): string {
    const m = LEAD.exec(c.name || '');
    if (m) {
      const raw = m[1] || m[2] || m[3] || m[4] || m[5] || '';
      return (code(raw) || raw).toLowerCase();
    }
    if (c.epgKey) {
      const t = /\.([a-z]{2})\d?$/i.exec(c.epgKey);
      if (t) { return (code(t[1]) || t[1]).toLowerCase(); }
    }
    return byCat['k' + c.categoryId] || '';
  };
}

/** Download addresses of the free guides for these countries. */
export function freeGuideUrls(countries: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < countries.length; i++) {
    const f = FILES[countries[i]];
    if (f) { out.push(FREE_GUIDE_BASE + 'epg_ripper_' + f + '.xml.gz'); }
  }
  return out;
}
