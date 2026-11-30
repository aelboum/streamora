// DEVELOPMENT TOOL (C8-C3): local EPG coverage evaluation for the enabled channels of the census.
// Runs on the PC only and sends nothing anywhere. Input:
//   docs/evidence/channel-census.json   (names, categories, tvg-ids, "has a guide now" per channel;
//                                        no addresses, credentials or stream ids)
//   --guides <dir>                      local copies of public XMLTV files (*.xml.gz)
//   --use FR1,NL1,AE1                   the files the TV itself uses (default: the app's own choice)
// Output: --out <file.json> (counts per class and per method; channel names only in this local file).
//
// It reuses the app's own code (normaliseName, nameVariants, createEpgBuilder, the XMLTV parser and
// the country detection), so "matched by free guides" here is what the TV would match from the
// same files. The provider's per-channel guide and the official Moroccan sites cannot be reproduced on
// the PC (they need the login / the TV); the census "has a guide now" flag carries their effect.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createEpgBuilder, normaliseName, nameVariants, idName, epgKeyFor, stripTags } from '../src/content/epg-index.ts';
import { createXmltvParser } from '../src/content/xmltv-parser.ts';
import { channelCountryFn, detectCountries, hasOwnGuide } from '../src/content/guide-countries.ts';
import { shiftOfName } from '../src/content/epg-shift.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const guideDir = arg('--guides', '');
const outFile = arg('--out', '');
const census = JSON.parse(readFileSync(join(root, 'docs', 'evidence', 'channel-census.json'), 'utf8'));

// ---------------------------------------------------------------- channels (enabled only)
const categories = census.summary.categories.map((c, i) => ({ id: String(i), name: c.name }));
const enabled = [];
census.rows.forEach((r, i) => {
  if (!r[4]) { return; }
  enabled.push({ id: 'c' + i, num: i, name: r[0] || '', categoryId: String(r[1]), epgKey: r[2] || undefined, adult: false, streamRef: {}, guideNow: r[5] === 1 });
});

// ---------------------------------------------------------------- classes (why a channel can or cannot have a guide)
const catName = (c) => census.summary.categories[Number(c.categoryId)].name;
const VOD_CATS = /NETFLIX 24\/7|LE MEILLEUR DES FILMS/;
const EVENT_CATS = /LIGUE 1\+ VIP/;
const VOD_NAMES = /\bPLAY (AKTIE|DOCU|DRAMA|HORROR|KOMEDIE|MISDAAD|ROMANTIEK|SCI-FI|THRILLER)\b|\bAFLAM\b|OMAR PECHE|ABDELBASSET|SOU7LIFA|KHARAZ|CHOUMICHA|BEST OF KIDS|SHAHID MUSALSALAT|STAR ACADEMY|TOPMAX MOVIES|AMOUDDOU|EL HIKMA|BIKE CHANNEL|FORJA TV|AL ONS TV/;
const EVENT_NAMES = /MOTOGP|PPV|\bMATCH\b|MULTIPLEX/;
function classify(c, inRadio) {
  if (/^#{3,}/.test(c.name)) { return 'separator'; }
  if (inRadio) { return 'radio'; }
  if (VOD_CATS.test(catName(c)) || VOD_NAMES.test(c.name)) { return '247-vod'; }
  if (EVENT_CATS.test(catName(c)) || EVENT_NAMES.test(c.name)) { return 'event'; }
  if (shiftOfName(c.name)) { return 'time-shift'; }
  return 'linear-tv';
}
// The radio stations form one block at the end of "FRANCE GÉNÉRAL" (playlist order, from "Radio Vinci Autoroute").
let radio = false;
for (const c of enabled) {
  if (catName(c) !== '|EU| FRANCE GÉNÉRAL') { radio = false; }
  else if (/Radio Vinci Autoroute/.test(c.name)) { radio = true; }
  c.cls = classify(c, radio);
}

// ---------------------------------------------------------------- guides
function readGuide(file, onCh, onProg) {
  const xml = gunzipSync(readFileSync(file)).toString('utf8');
  const p = createXmltvParser(onCh, onProg, { maxDesc: 0 });
  for (let i = 0; i < xml.length; i += 1 << 20) { p.push(xml.slice(i, i + (1 << 20))); }
  return p.end();
}
const countries = detectCountries(enabled, categories);
const FILE_OF = { FR: 'FR1', NL: 'NL1', AE: 'AE1', BE: 'BE2', DE: 'DE1', UK: 'UK1', ES: 'ES1', IT: 'IT1' };
const useList = arg('--use', countries.map((c) => FILE_OF[c]).filter(Boolean).join(','));
const used = useList.split(',').filter(Boolean);
const extra = existsSync(guideDir) ? readdirSync(guideDir).filter((f) => f.endsWith('.xml.gz')).map((f) => f.replace(/\.xml\.gz$/, '')).filter((f) => used.indexOf(f) < 0) : [];

/** Runs the app's builder over these guide files; returns the payload. */
function build(files, chans, fallback = false) {
  let from = Infinity; let to = -Infinity;
  // Window: the guides' own time span (local copies are a few days old; the TV uses now-2h..now+24h).
  for (const f of files) {
    readGuide(join(guideDir, f + '.xml.gz'), () => {}, (pr) => { if (pr.start < from) { from = pr.start; } if (pr.stop > to) { to = pr.stop; } });
  }
  const countryOf = channelCountryFn(categories);
  const b = createEpgBuilder(chans, from, to, 1000000, 100000000, countryOf, (cc) => !hasOwnGuide(cc), fallback);
  for (const f of files) {
    readGuide(join(guideDir, f + '.xml.gz'), (ch) => b.addChannel(ch.id, ch.names), (pr) => b.addProgramme(pr.channel, pr.start, pr.stop, pr.title, '', ''));
    b.nextSource();
  }
  return b.finish(Date.now()).payload;
}

/** Every guide channel per normalised name (for ambiguity: one name, several different channels). */
function nameIndex(files) {
  const idx = {};
  for (const f of files) {
    readGuide(join(guideDir, f + '.xml.gz'), (ch) => {
      for (const n of ch.names.concat([idName(ch.id)])) {
        const k = normaliseName(n);
        if (!k) { continue; }
        (idx[k] = idx[k] || new Set()).add(f + ':' + ch.id);
      }
    }, () => {});
  }
  return idx;
}

const report = { at: new Date().toISOString(), totals: {}, classes: {}, baseline: {}, methods: {}, used, extra, countries };
report.totals.enabled = enabled.length;
report.totals.guideNowCensus = enabled.filter((c) => c.guideNow).length;
for (const c of enabled) { const k = c.cls; const e = report.classes[k] || (report.classes[k] = { channels: 0, guideNow: 0 }); e.channels++; if (c.guideNow) { e.guideNow++; } }

// Baseline reproduction: the free guides the TV uses (no provider, no official sites).
const freeP = build(used, enabled);
const freeHit = new Set(enabled.filter((c) => epgKeyFor(freeP, c) !== null).map((c) => c.id));
report.baseline.freeGuidesLocal = freeHit.size;
report.baseline.censusOnlyNotFree = enabled.filter((c) => c.guideNow && !freeHit.has(c.id)).length; // provider / official
report.baseline.freeNotCensus = enabled.filter((c) => !c.guideNow && freeHit.has(c.id)).length; // matched locally but not on the TV
const guidedNow = new Set(enabled.filter((c) => c.guideNow || freeHit.has(c.id)).map((c) => c.id));

// Suspicious existing matches: radio rows that have a guide (a TV schedule on a radio station).
report.baseline.suspicious = enabled.filter((c) => c.cls === 'radio' && c.guideNow).map((c) => c.name);

// M1 time-shift: "+6H" / "-4" / "+1" copies whose base channel (same category) has a guide.
const byNorm = {};
for (const c of enabled) { const k = c.categoryId + '|' + normaliseName(c.name); (byNorm[k] = byNorm[k] || []).push(c); }
const m1 = { added: [], rejected: [] };
for (const c of enabled) {
  if (c.cls !== 'time-shift' || guidedNow.has(c.id)) { continue; }
  const s = shiftOfName(c.name);
  // Base: any guided channel of the same category whose normalised name equals the shift-free name (or a variant).
  const keys = nameVariants(normaliseName(s.base));
  let base = null;
  for (const cc of enabled) {
    if (cc.categoryId !== c.categoryId || cc.id === c.id || !guidedNow.has(cc.id) || shiftOfName(cc.name)) { continue; }
    if (keys.indexOf(normaliseName(cc.name)) >= 0 || nameVariants(normaliseName(cc.name)).some((v) => keys.indexOf(v) >= 0)) { base = cc; break; }
  }
  if (base) { m1.added.push(c.name + ' ← ' + base.name + ' ' + (s.min > 0 ? '+' : '') + s.min + ' min'); } else { m1.rejected.push(c.name); }
}
report.methods.timeShift = { added: m1.added.length, rejected: m1.rejected.length, ambiguous: 0, list: m1 };

// M2 quality copies: same category, same normalised name as a guided channel, but no guide itself.
const m2 = [];
for (const c of enabled) {
  if (c.cls !== 'linear-tv' || guidedNow.has(c.id)) { continue; }
  const same = (byNorm[c.categoryId + '|' + normaliseName(c.name)] || []).filter((x) => x.id !== c.id && guidedNow.has(x.id));
  if (same.length) { m2.push(c.name + ' = ' + same[0].name); }
}
report.methods.qualityCopies = { added: m2.length, list: m2 };

// Ambiguity in the used guides: names that point at several different guide channels.
const idxUsed = nameIndex(used);
const unguidedLinear = enabled.filter((c) => c.cls === 'linear-tv' && !guidedNow.has(c.id));
const amb = [];
for (const c of enabled) {
  if (c.cls !== 'linear-tv') { continue; }
  const set = idxUsed[normaliseName(c.name)];
  if (set && set.size > 1) { amb.push(c.name + ' → ' + [...set].slice(0, 4).join(', ')); }
}
report.methods.ambiguousNamesInUsedGuides = { channels: amb.length, list: amb };

// M3 other local guide files (NOT used by the app today: new sources need approval). Each separately, then together.
const m3 = {};
for (const f of extra) {
  const p = build([f], unguidedLinear);
  const hits = unguidedLinear.filter((c) => epgKeyFor(p, c) !== null).map((c) => c.name);
  if (hits.length) { m3[f] = { added: hits.length, list: hits }; }
}
const allP = extra.length ? build(extra, unguidedLinear) : null;
report.methods.otherLocalGuides = { perFile: m3, together: allP ? unguidedLinear.filter((c) => epgKeyFor(allP, c) !== null).length : 0 };

// M4 token overlap (suggestions only, never automatic): unguided linear channels whose name tokens
// are all contained in exactly one guide channel's name of the used guides.
const guideNames = Object.keys(idxUsed);
const m4 = { unique: [], ambiguous: [], none: 0 };
for (const c of unguidedLinear) {
  const t = stripTags(c.name).toLowerCase().replace(/\b(uhd|fhd|hd|sd|4k|lq)\b/g, ' ').split(/[^0-9a-zà-ÿ]+/).filter((x) => x.length > 1);
  if (!t.length) { m4.none++; continue; }
  const cand = guideNames.filter((g) => t.every((x) => g.indexOf(x.replace(/[^0-9a-zà-ÿ]/g, '')) >= 0));
  if (cand.length === 1) { m4.unique.push(c.name + ' ~ ' + cand[0]); } else if (cand.length > 1) { m4.ambiguous.push(c.name + ' ~ ' + cand.slice(0, 5).join('/')); } else { m4.none++; }
}
report.methods.tokenSuggestions = { unique: m4.unique.length, ambiguous: m4.ambiguous.length, none: m4.none, list: m4 };

// C8-C3 result: the same free guides with the new fallback steps (accent folding, reviewed rewrites,
// time-shifted copies). Every channel matched before must still be matched to the SAME guide id.
const newP = build(used, enabled, true);
const changed = [];
const newHit = [];
for (const c of enabled) {
  const before = epgKeyFor(freeP, c);
  const after = epgKeyFor(newP, c);
  if (before !== null && after !== before) { changed.push(c.name + ': ' + before + ' → ' + after); }
  if (before === null && after !== null) { newHit.push({ name: c.name, cls: c.cls, key: after, guideNow: c.guideNow }); }
}
report.result = {
  freeGuidesBefore: freeHit.size,
  freeGuidesAfter: enabled.filter((c) => epgKeyFor(newP, c) !== null).length,
  changedExisting: changed,
  added: newHit,
  addedNotOnTvNow: newHit.filter((x) => !x.guideNow).length,
  byClass: newHit.reduce((a, x) => { a[x.cls] = (a[x.cls] || 0) + 1; return a; }, {}),
  // What the TV would show: today's TV coverage (census) plus channels newly matched that have no guide there now.
  tvEstimate: report.totals.guideNowCensus + newHit.filter((x) => !x.guideNow).length
};

report.unguidedLinear = unguidedLinear.map((c) => c.name + (c.epgKey ? ' [' + c.epgKey + ']' : '') + ' {' + catName(c) + '}');

const summary = {
  enabled: report.totals.enabled, guideNowCensus: report.totals.guideNowCensus, classes: report.classes,
  baseline: { freeGuidesLocal: report.baseline.freeGuidesLocal, providerOrOfficialOnly: report.baseline.censusOnlyNotFree, freeNotCensus: report.baseline.freeNotCensus, suspicious: report.baseline.suspicious },
  timeShift: { added: m1.added.length, rejected: m1.rejected.length },
  qualityCopies: m2.length,
  ambiguousNames: amb.length,
  otherLocalGuides: { together: report.methods.otherLocalGuides.together, perFile: Object.fromEntries(Object.entries(m3).map(([k, v]) => [k, v.added])) },
  tokenSuggestions: { unique: m4.unique.length, ambiguous: m4.ambiguous.length, none: m4.none },
  unguidedLinear: unguidedLinear.length, used, countries,
  result: { freeGuidesBefore: report.result.freeGuidesBefore, freeGuidesAfter: report.result.freeGuidesAfter, changedExisting: report.result.changedExisting.length, added: report.result.added.length, addedNotOnTvNow: report.result.addedNotOnTvNow, byClass: report.result.byClass, tvEstimate: report.result.tvEstimate }
};
console.log(JSON.stringify(summary, null, 1));
if (outFile) { writeFileSync(outFile, JSON.stringify(report, null, 1)); }
