// Compact EPG index: the programmes kept for one playlist, keyed by XMLTV channel id (lower case),
// plus a name alias table for channels mapped by display name. Pure; stored as catalogue section
// 'epg' and loaded into memory for the active playlist only.
//
// Stored form (version 1):
//   { "v":1, "builtAt":<ms>, "from":<ms>, "to":<ms>,
//     "ch": { "<xmltv id>": [[startMin, durationMin, title, desc], …] },   sorted by start
//     "alias": { "<normalised display name>": "<xmltv id>" },
//     "cov": [<playlist channels with a guide>, <playlist channels>] }   (optional, since EPG-2)
// Times are whole minutes since the epoch (UTC) to keep the file small.
//
// Channel mapping, in order: tvg-id / epg_channel_id exact (case-insensitive) → display-name
// match on the normalised channel name. Unmapped channels have no EPG ("missing EPG").
// EPG-2: the normalised name ignores country / provider tags in front ("NL: ", "NL | ", "[NL] ",
// "|NL| ", "NL - "), a country tag at the end ("(NL)", "[UK]"), quality tags (HD, FHD, 4K, HEVC,
// VIP, RAW, 50FPS …) and superscript marks (ᴴᴰ), so "NL: RTL 4 HD" matches a guide's "RTL 4".
import type { Channel, Programme } from '../models/content.ts';
import { fallbackKeys, foldAccents } from './epg-fallback.ts';
import { shiftOfName } from './epg-shift.ts';

export const EPG_FORMAT_VERSION = 1;

/** [startMin, durationMin, title, desc, rating?] — the 5th element only when the guide has one. */
export type EpgRow = [number, number, string, string] | [number, number, string, string, string];

export interface EpgPayload {
  v: number;
  builtAt: number;
  from: number;
  to: number;
  ch: Record<string, EpgRow[]>;
  alias: Record<string, string>;
  /** EPG-2: [playlist channels with a guide, playlist channels] at build time. */
  cov?: number[];
  /** EPG-3: playlist channel id → guide id, decided at build time (country-aware name matching).
   *  When present it is the only name mapping used; tvg-id exact matches still come first. */
  map?: Record<string, string>;
  /** EPG-3: guide build version; an older one is refreshed once automatically. */
  gv?: number;
  /** F: Live TV categories hidden when the guide was built (or last trimmed); their channels have
   *  no guide data here. Showing one of them again makes the guide stale. */
  vh?: string[];
  /** Guide time setting the guide was built with (epgTimeKey); absent = an older guide ('auto|0'). */
  tm?: string;
}

/** F: true when every id of `a` is in `b` (nothing hidden then was shown again since). */
export function hiddenSubset(a: string[] | undefined, b: string[]): boolean {
  if (!a || !a.length) { return true; }
  const inB: Record<string, boolean> = {};
  for (let i = 0; i < b.length; i++) { inB['k' + b[i]] = true; }
  for (let j = 0; j < a.length; j++) { if (!inB['k' + a[j]]) { return false; } }
  return true;
}

/** F: same set of ids (order and repeats ignored). */
export function sameHidden(a: string[] | undefined, b: string[]): boolean {
  return hiddenSubset(a, b) && hiddenSubset(b, a || []);
}

/**
 * F: the guide trimmed to these (visible) channels: guide channels no visible channel uses are
 * dropped, with their name aliases and mappings. Nothing is downloaded; `cov` is recounted.
 */
export function prunePayload(p: EpgPayload, channels: Channel[], hidden: string[]): EpgPayload {
  const keep: Record<string, boolean> = {};
  const map: Record<string, string> = {};
  let mapped = 0;
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    const k = epgKeyFor(p, c);
    if (k === null) { continue; }
    keep['k' + k] = true;
    mapped++;
    if (p.map && Object.prototype.hasOwnProperty.call(p.map, c.id)) { map[c.id] = p.map[c.id]; }
  }
  const ch: Record<string, EpgRow[]> = {};
  for (const k in p.ch) {
    if (Object.prototype.hasOwnProperty.call(p.ch, k) && keep['k' + k]) { ch[k] = p.ch[k]; }
  }
  const alias: Record<string, string> = {};
  for (const n in p.alias) {
    if (Object.prototype.hasOwnProperty.call(p.alias, n) && keep['k' + p.alias[n]]) { alias[n] = p.alias[n]; }
  }
  const out: EpgPayload = { v: p.v, builtAt: p.builtAt, from: p.from, to: p.to, ch: ch, alias: alias, cov: [mapped, channels.length], vh: hidden.slice() };
  if (p.map) { out.map = map; }
  if (typeof p.gv === 'number') { out.gv = p.gv; }
  if (typeof p.tm === 'string') { out.tm = p.tm; }
  return out;
}

/** Bumped when the way guides are chosen or matched changes (an older stored guide is stale). */
export const GUIDE_BUILD_VERSION = 5; // C8-C3: fallback names and time-shifted copies; C8-C4: NO_NAME_GUIDE

/**
 * C8-C4: exact playlist names (case-sensitive) that never take a guide BY NAME. "FR - France Info" is
 * the Radio France station in the provider's radio block; by name it took the TV channel
 * "franceinfo:" (franceinfo:.fr), see docs C8-C4. The provider's TV rows are written differently
 * ("FR - FRANCE INFO", "FR - FRANCE INFO:") and keep their match. A tvg-id or the channel's own
 * provider guide still applies.
 */
const NO_NAME_GUIDE = ['FR - France Info'];

export function isEpgPayload(x: unknown): x is EpgPayload {
  const p = x as EpgPayload;
  return !!p && typeof p === 'object' && p.v === EPG_FORMAT_VERSION && typeof p.builtAt === 'number' &&
    typeof p.from === 'number' && typeof p.to === 'number' && !!p.ch && typeof p.ch === 'object' && !!p.alias && typeof p.alias === 'object';
}

/** Country / provider tag in front of a channel name: "NL:", "NL|", "[NL]", "(NL)", "|NL|", "NL - ". */
const LEAD_TAG = /^\s*(?:\[[^\]]{1,12}\]|\([^)]{1,12}\)|\|[^|]{1,12}\||[A-Z]{2,3}(?:\s+[A-Z]{2,6})?\s*[:|]|[A-Z]{2}\s+-\s+)\s*/;
/** Country tag at the end: "(NL)", "[UK]", "| NL". */
const TRAIL_TAG = /\s*(?:[\[(][A-Za-z]{2,3}[\])]|\|\s*[A-Z]{2,3})\s*$/;
/** Superscript / modifier letters used as quality marks (ᴴᴰ, ʰᵈ, ⁴ᴷ). */
const MARKS = /[\u02B0-\u02FF\u1D2C-\u1D6A\u2070-\u209F]+/g;
const QUALITY = /\b(?:uhd|fhd|hd|sd|4k|8k|hevc|h265|h264|vip|raw|backup|50fps|60fps|\+1)\b/g;

/** The channel name without country / provider tags (at most three in front, one at the end). */
export function stripTags(s: string): string {
  let v = String(s || '').replace(MARKS, ' ');
  for (let i = 0; i < 3; i++) {
    const w = v.replace(LEAD_TAG, '');
    if (w === v || !w.replace(/\s+/g, '')) { break; }
    v = w;
  }
  const w2 = v.replace(TRAIL_TAG, '');
  return w2.replace(/\s+/g, '') ? w2 : v;
}

/** Name normalisation for display-name matching: tags removed (stripTags), lower case, accents
 *  kept, punctuation, quality tags and spaces removed. */
export function normaliseName(s: string): string {
  return stripTags(s).toLowerCase()
    .replace(QUALITY, '')
    .replace(/[^0-9a-zÀ-ɏͰ-ϿЀ-ӿ]+/g, '');
}

/**
 * M: other spellings of a few playlist channel names, as the guides write them (normalised
 * forms). Only exact whole-name rewrites, so no channel takes a look-alike's schedule.
 */
const NAME_VARIANTS: Array<[RegExp, string]> = [
  [/^tnt(.+)$/, '$1'],                                   // "MA - TNT 2M" → "2m"
  [/^aloula(?:inter)?$/, 'alaoula'],                     // "AL OULA INTER" → "Al Aoula"
  [/^arriadia(?:tnt)?$/, 'arryadia'],                    // "ARRIADIA TNT" → "Arryadia"
  [/^arrabiaa?$/, 'alrabiaa'],                           // "ARRABIA" → "Al Rabiaa"
  [/^m24$/, 'm24tv'],                                    // "M24" → "M24 TV"
  [/^medi1(?:tv)?(?:maghreb|arab|afrique)?(?:tv)?$/, 'medi1tv'], // Medi 1 TV editions → "Medi1TV"
  [/^f3(.+)$/, 'france3$1'],                             // "FR - F3 ALPES" → "France 3 - Alpes"
  [/^ab3$/, 'ab3channel'],                               // "AB3" → "AB3 Channel"
  [/^novelastv$/, 'novelas']                             // "NOVELAS TV" → "NOVELAS"
];

/** M: a normalised name and its known other spellings. */
export function nameVariants(n: string): string[] {
  const out: string[] = n ? [n] : [];
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < out.length; i++) {
      for (let r = 0; r < NAME_VARIANTS.length; r++) {
        if (NAME_VARIANTS[r][0].test(out[i])) {
          const v = out[i].replace(NAME_VARIANTS[r][0], NAME_VARIANTS[r][1]);
          if (v && out.indexOf(v) < 0) { out.push(v); }
        }
      }
    }
  }
  return out;
}

/** EPG-3: a guide id read as a name: "RTL4.nl" → "RTL4", "Ziggo.Sport.nl@HD" → "Ziggo Sport".
 *  Used so a tvg-id that is not in a guide can still meet that guide's channel of the same name. */
export function idName(id: string): string {
  return String(id || '').replace(/@[^@]*$/, '').replace(/\.[A-Za-z]{2,3}\d?$/, '').replace(/[._]+/g, ' ');
}

/** Country ending of a guide id ("RTL.4.nl" → "nl", "FXX.HD.us2" → "us"), lower case, or ''. */
export function idCountry(id: string): string {
  const m = /\.([A-Za-z]{2})\d?$/.exec(String(id || '').replace(/@[^@]*$/, ''));
  return m ? m[1].toLowerCase() : '';
}

/** "Veronica / Disney Jr." → the whole name and each part, so either part can match. */
function nameParts(names: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < names.length; i++) {
    out.push(names[i]);
    const parts = names[i].split(/\s+\/\s+/);
    if (parts.length > 1) { for (let j = 0; j < parts.length; j++) { out.push(parts[j]); } }
  }
  return out;
}

/** EPG-2: how many of the playlist's channels have a guide in this index. */
export function guideCoverage(p: EpgPayload, channels: Channel[]): number {
  let n = 0;
  for (let i = 0; i < channels.length; i++) { if (epgKeyFor(p, channels[i]) !== null) { n++; } }
  return n;
}

export function epgKeyFor(p: EpgPayload, channel: Channel): string | null {
  if (channel.epgKey) {
    const k = channel.epgKey.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(p.ch, k)) {
      return k;
    }
  }
  if (p.map) {
    const v = Object.prototype.hasOwnProperty.call(p.map, channel.id) ? p.map[channel.id] : '';
    return v && Object.prototype.hasOwnProperty.call(p.ch, v) ? v : null;
  }
  const n = normaliseName(channel.name);
  if (n && Object.prototype.hasOwnProperty.call(p.alias, n) && Object.prototype.hasOwnProperty.call(p.ch, p.alias[n])) {
    return p.alias[n];
  }
  // EPG-3: the tvg-id read as a name ("RTL4.nl" → "rtl4") against the guide's names and ids.
  const m = channel.epgKey ? normaliseName(idName(channel.epgKey)) : '';
  if (m && m !== n && Object.prototype.hasOwnProperty.call(p.alias, m) && Object.prototype.hasOwnProperty.call(p.ch, p.alias[m])) {
    return p.alias[m];
  }
  return null;
}

function toProgramme(r: EpgRow): Programme {
  const pr: Programme = { start: r[0] * 60000, end: (r[0] + r[1]) * 60000, title: r[2] };
  if (r[3]) { pr.desc = r[3]; }
  if (r.length > 4 && r[4]) { pr.rating = r[4]; }
  return pr;
}

/** Index of the last row starting at or before t (binary search), or -1. */
function rowAt(rows: EpgRow[], tMin: number): number {
  let lo = 0;
  let hi = rows.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] <= tMin) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return found;
}

export interface NowNext {
  now: Programme | null;
  next: Programme | null;
}

export function nowNext(rows: EpgRow[] | undefined, t: number): NowNext {
  if (!rows || rows.length === 0) {
    return { now: null, next: null };
  }
  const tMin = t / 60000;
  const i = rowAt(rows, tMin);
  let now: Programme | null = null;
  let nextIdx = i + 1;
  if (i >= 0 && rows[i][0] + rows[i][1] > tMin) {
    now = toProgramme(rows[i]);
  } else if (i < 0) {
    nextIdx = 0;
  }
  const next = nextIdx < rows.length ? toProgramme(rows[nextIdx]) : null;
  return { now: now, next: next };
}

export function programmesBetween(rows: EpgRow[] | undefined, from: number, to: number, max: number): Programme[] {
  const out: Programme[] = [];
  if (!rows) {
    return out;
  }
  let i = Math.max(0, rowAt(rows, from / 60000));
  for (; i < rows.length && out.length < max; i++) {
    const r = rows[i];
    if ((r[0] + r[1]) * 60000 <= from) {
      continue;
    }
    if (r[0] * 60000 >= to) {
      break;
    }
    out.push(toProgramme(r));
  }
  return out;
}

/** Collects programmes during a parse; finish() sorts, de-duplicates and returns the payload. */
export interface EpgBuilder {
  /** Declares an XMLTV channel; returns true when it maps to a playlist channel. */
  addChannel(id: string, names: string[]): boolean;
  addProgramme(channelId: string, start: number, stop: number, title: string, desc: string, rating?: string): boolean;
  /**
   * L: a programme of one playlist channel itself (the panel's per-channel guide). Stored under
   * its tvg-id when it has one (found by exact lookup), otherwise under "own:<id>" mapped to it.
   */
  addOwn(channel: Channel, start: number, stop: number, title: string, desc: string): boolean;
  /** Ids already filled by an earlier source are skipped by later sources. */
  nextSource(): void;
  finish(builtAt: number): { payload: EpgPayload; channels: number; programmes: number };
}

/**
 * `countryOf` (EPG-3) gives a playlist channel's country (lower case, '' unknown). A name match is
 * then only accepted from a guide channel of the same country (its id ending, e.g. ".nl"), or from
 * one whose country is unknown: "NL: Comedy Central" no longer takes the US schedule.
 */
/**
 * C8-C3 (`fallback`, default on): for a channel the normal choice leaves without a guide, two more
 * steps, never replacing a match:
 *   1. fallback name keys (epg-fallback.ts: accents folded, reviewed whole-name rewrites), same
 *      country rule as the normal choice;
 *   2. time-shifted copies ("+6H", "-4", "+1", epg-shift.ts): the schedule of the base channel of the
 *      same category, moved by the shift. The base channel's guide is kept for a wider window so the
 *      copy has programmes "now" (a +6H copy shows what the base showed six hours earlier).
 */
export function createEpgBuilder(channels: Channel[], from: number, to: number, maxPerChannel: number, maxTotal: number, countryOf?: (c: Channel) => string,
  anyCountry?: (cc: string) => boolean, fallback?: boolean): EpgBuilder {
  const fb = fallback !== false;
  const wantedIds: Record<string, boolean> = {};
  const wantedNames: Record<string, boolean> = {};
  /** C8-C3: folded fallback keys of playlist channels (step 1). */
  const wantedFb: Record<string, boolean> = {};
  /** C8-C3: guide ids / names of base channels of time-shifted copies (their wider window). */
  const baseIds: Record<string, boolean> = {};
  const baseNames: Record<string, boolean> = {};
  let shiftPast = 0;
  let shiftAhead = 0;
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    if (c.epgKey) {
      wantedIds['k' + c.epgKey.toLowerCase()] = true;
    }
    const vs = nameVariants(normaliseName(c.name));
    for (let v = 0; v < vs.length; v++) { wantedNames['k' + vs[v]] = true; }
    const m = c.epgKey ? normaliseName(idName(c.epgKey)) : '';
    if (m) {
      wantedNames['k' + m] = true;
    }
    if (fb) {
      const fk = fallbackKeys(m ? vs.concat([m]) : vs);
      for (let v = 0; v < fk.length; v++) { wantedFb['k' + fk[v]] = true; }
    }
  }
  if (fb) {
    for (let i = 0; i < channels.length; i++) {
      const s = shiftOfName(channels[i].name);
      if (!s) { continue; }
      const bk = fallbackKeys(nameVariants(normaliseName(s.base)));
      for (let j = 0; j < channels.length; j++) {
        const cc = channels[j];
        if (j === i || cc.categoryId !== channels[i].categoryId || shiftOfName(cc.name)) { continue; }
        const ck = fallbackKeys(nameVariants(normaliseName(cc.name)));
        let same = false;
        for (let q = 0; q < ck.length && !same; q++) { if (bk.indexOf(ck[q]) >= 0) { same = true; } }
        if (!same) { continue; }
        if (cc.epgKey) { baseIds['k' + cc.epgKey.toLowerCase()] = true; }
        for (let q = 0; q < ck.length; q++) { baseNames['k' + ck[q]] = true; }
        if (s.min > shiftPast) { shiftPast = s.min; }
        if (-s.min > shiftAhead) { shiftAhead = -s.min; }
      }
    }
  }
  const keep: Record<string, boolean> = {};
  const fromEarlier: Record<string, boolean> = {};
  const ch: Record<string, EpgRow[]> = {};
  const alias: Record<string, string> = {};
  /** Every guide channel per normalised name, in source order (for the country-aware choice). */
  const cands: Record<string, string[]> = {};
  /** L: playlist channel id → its own guide key (channels without a tvg-id). */
  const own: Record<string, string> = {};
  /** C8-C3: guide channels per folded fallback key (step 1). */
  const candsFb: Record<string, string[]> = {};
  /** C8-C3: guide ids that keep the wider window (bases of time-shifted copies). */
  const wide: Record<string, boolean> = {};
  let total = 0;
  const fromMin = Math.floor(from / 60000);
  const toMin = Math.ceil(to / 60000);

  function wanted(idLower: string): boolean {
    return wantedIds['k' + idLower] === true || keep['k' + idLower] === true;
  }

  const b: EpgBuilder = {
    addChannel: function (id, names) {
      const k = id.toLowerCase();
      let hit = wantedIds['k' + k] === true;
      const all = nameParts(names).concat([idName(id)]);
      for (let i = 0; i < all.length; i++) {
        const n = normaliseName(all[i]);
        if (n && wantedNames['k' + n]) {
          hit = true;
          if (!Object.prototype.hasOwnProperty.call(alias, n)) {
            alias[n] = k;
          }
          const l = cands['k' + n] || (cands['k' + n] = []);
          if (l.length < 12 && l.indexOf(k) < 0) { l.push(k); }
        }
        if (fb && n) {
          const f = foldAccents(n);
          if (wantedFb['k' + f]) {
            hit = true;
            const l2 = candsFb['k' + f] || (candsFb['k' + f] = []);
            if (l2.length < 12 && l2.indexOf(k) < 0) { l2.push(k); }
          }
          if (baseNames['k' + f]) { wide['k' + k] = true; }
        }
      }
      if (fb && baseIds['k' + k]) { wide['k' + k] = true; }
      if (hit) {
        keep['k' + k] = true;
      }
      return hit;
    },
    addProgramme: function (channelId, start, stop, title, desc, rating) {
      const k = channelId.toLowerCase();
      if (!wanted(k) || fromEarlier['k' + k] || total >= maxTotal) {
        return false;
      }
      const s = Math.floor(start / 60000);
      const e = Math.ceil(stop / 60000);
      const w = wide['k' + k] === true; // C8-C3: base of a time-shifted copy
      if (e <= fromMin - (w ? shiftPast : 0) || s >= toMin + (w ? shiftAhead : 0)) {
        return false;
      }
      if (k === '__proto__') {
        return false; // never a valid key on a plain object
      }
      let rows = Object.prototype.hasOwnProperty.call(ch, k) ? ch[k] : undefined;
      if (!rows) {
        rows = [];
        ch[k] = rows;
      }
      if (rows.length >= maxPerChannel) {
        return false;
      }
      rows.push(rating ? [s, Math.max(1, e - s), title, desc, rating] : [s, Math.max(1, e - s), title, desc]);
      total++;
      return true;
    },
    addOwn: function (c, start, stop, title, desc) {
      const k = c.epgKey ? c.epgKey.toLowerCase() : 'own:' + c.id.toLowerCase();
      keep['k' + k] = true;
      if (!c.epgKey) { own['k' + c.id] = k; }
      return b.addProgramme(k, start, stop, title, desc);
    },
    nextSource: function () {
      for (const k in ch) {
        if (Object.prototype.hasOwnProperty.call(ch, k)) {
          fromEarlier['k' + k] = true;
        }
      }
    },
    finish: function (builtAt) {
      let n = 0;
      let count = 0;
      for (const k in ch) {
        if (!Object.prototype.hasOwnProperty.call(ch, k)) {
          continue;
        }
        const rows = ch[k].sort(function (a, b) { return a[0] - b[0]; });
        const dedup: EpgRow[] = [];
        for (let i = 0; i < rows.length; i++) {
          if (dedup.length && dedup[dedup.length - 1][0] === rows[i][0]) {
            continue; // same start twice (duplicate listing)
          }
          dedup.push(rows[i]);
        }
        ch[k] = dedup;
        n++;
        count += dedup.length;
      }
      // EPG-3: decide each playlist channel's guide now, with its country.
      const map: Record<string, string> = {};
      for (let i = 0; i < channels.length; i++) {
        const c = channels[i];
        if (c.epgKey && Object.prototype.hasOwnProperty.call(ch, c.epgKey.toLowerCase())) { continue; } // exact tvg-id: found at lookup
        const ok = own['k' + c.id];
        if (ok && Object.prototype.hasOwnProperty.call(ch, ok)) { map[c.id] = ok; continue; } // L: its own guide
        if (!c.epgKey && NO_NAME_GUIDE.indexOf(c.name) >= 0) { continue; } // C8-C4: no schedule by name
        // M: a channel of a country without its own guide (Morocco) takes another country's schedule.
        const cc0 = countryOf ? countryOf(c) : '';
        const cc = cc0 && anyCountry && anyCountry(cc0) ? '' : cc0;
        const keys = nameVariants(normaliseName(c.name)).concat([c.epgKey ? normaliseName(idName(c.epgKey)) : '']);
        let pick = '';
        for (let j = 0; j < keys.length && !pick; j++) {
          const l = keys[j] ? cands['k' + keys[j]] : undefined;
          for (let q = 0; l && q < l.length && !pick; q++) {
            const gc = idCountry(l[q]);
            if (Object.prototype.hasOwnProperty.call(ch, l[q]) && (!cc || !gc || gc === cc || (cc === 'uk' && gc === 'gb'))) { pick = l[q]; }
          }
        }
        // C8-C3 step 1: only when the normal choice found nothing.
        if (!pick && fb) {
          const fk = fallbackKeys(keys.filter(function (x) { return !!x; }));
          for (let j = 0; j < fk.length && !pick; j++) {
            const l = candsFb['k' + fk[j]];
            for (let q = 0; l && q < l.length && !pick; q++) {
              const gc = idCountry(l[q]);
              if (Object.prototype.hasOwnProperty.call(ch, l[q]) && (!cc || !gc || gc === cc || (cc === 'uk' && gc === 'gb'))) { pick = l[q]; }
            }
          }
        }
        if (pick) { map[c.id] = pick; }
      }
      // C8-C3 step 2: time-shifted copies of a channel of the same category that has a guide.
      if (fb) {
        const keyOf = function (c: Channel): string {
          if (c.epgKey && Object.prototype.hasOwnProperty.call(ch, c.epgKey.toLowerCase())) { return c.epgKey.toLowerCase(); }
          return Object.prototype.hasOwnProperty.call(map, c.id) ? map[c.id] : '';
        };
        for (let i = 0; i < channels.length; i++) {
          const c = channels[i];
          if (keyOf(c)) { continue; }
          const s = shiftOfName(c.name);
          if (!s) { continue; }
          const bk = fallbackKeys(nameVariants(normaliseName(s.base)));
          let baseKey = '';
          for (let j = 0; j < channels.length && !baseKey; j++) {
            const cc = channels[j];
            if (j === i || cc.categoryId !== c.categoryId || shiftOfName(cc.name)) { continue; }
            const k2 = keyOf(cc);
            if (!k2 || k2.indexOf('shift:') === 0) { continue; }
            const ck = fallbackKeys(nameVariants(normaliseName(cc.name)));
            for (let q = 0; q < ck.length && !baseKey; q++) { if (bk.indexOf(ck[q]) >= 0) { baseKey = k2; } }
          }
          if (!baseKey) { continue; }
          const sk = 'shift:' + s.min + ':' + baseKey;
          if (!Object.prototype.hasOwnProperty.call(ch, sk)) {
            const src = ch[baseKey];
            const rows: EpgRow[] = [];
            for (let r = 0; r < src.length; r++) {
              const st = src[r][0] + s.min;
              if (st + src[r][1] <= fromMin || st >= toMin) { continue; }
              const row = src[r].slice() as EpgRow;
              row[0] = st;
              rows.push(row);
            }
            if (!rows.length) { continue; }
            ch[sk] = rows;
            n++;
            count += rows.length;
          }
          map[c.id] = sk;
        }
      }
      return { payload: { v: EPG_FORMAT_VERSION, builtAt: builtAt, from: from, to: to, ch: ch, alias: alias, map: map, gv: GUIDE_BUILD_VERSION }, channels: n, programmes: count };
    }
  };
  return b;
}
