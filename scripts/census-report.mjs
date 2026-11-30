// DEVELOPMENT TOOL (Phase 1b, EPG Cloud): turns the channel census that a dev build of the TV app
// sent to the dev log sink (logs/dev-sink/<date>.jsonl) into
//   docs/evidence/channel-census.json   (the census as received: names, categories, counts)
//   docs/EPG-CHANNEL-CENSUS.md          (statistics, variants, duplicates, matching opportunities)
// Optional: --guides <dir> with public XMLTV files (*.xml.gz, e.g. epgshare01 country files) to
// measure how many channels could be matched by name. Runs locally only; sends nothing anywhere.
// The census never contains stream addresses, server, user name, password or stream ids.
//
// Usage: node scripts/census-report.mjs [--guides <dir>] [--sink <dir>] [--out <dir>]  (tests use --sink/--out)
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { channelCountryFn } from '../src/content/guide-countries.ts';
import { normaliseName, nameVariants, idName, idCountry } from '../src/content/epg-index.ts';

const root = join(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const gi = args.indexOf('--guides');
const guideDir = gi >= 0 ? args[gi + 1] : '';
const si = args.indexOf('--sink');
const oi = args.indexOf('--out');
const outRoot = oi >= 0 ? args[oi + 1] : root;

// ---------------------------------------------------------------- read the census from the sink logs
const sinkDir = si >= 0 ? args[si + 1] : join(root, 'logs', 'dev-sink');
const files = existsSync(sinkDir) ? readdirSync(sinkDir).filter((f) => f.endsWith('.jsonl')).sort() : [];
let summary = null;
let parts = {};
for (const f of files) {
  for (const line of readFileSync(join(sinkDir, f), 'utf8').split('\n')) {
    if (!line.includes('"census')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.msg === 'census summary') { summary = e.data; parts = {}; }
    if (e.msg === 'census rows' && summary && e.data && Array.isArray(e.data.rows)) parts[e.data.part] = e.data;
  }
}
if (!summary) { console.error('No census found in ' + sinkDir + '. Run a dev build of the TV app with the dev sink first.'); process.exit(1); }
const rows = [];
for (let p = 1; p <= summary.parts; p++) {
  if (!parts[p]) { console.error('Census incomplete: part ' + p + ' of ' + summary.parts + ' missing.'); process.exit(1); }
  for (const r of parts[p].rows) rows.push(r);
}
mkdirSync(join(outRoot, 'docs', 'evidence'), { recursive: true });
writeFileSync(join(outRoot, 'docs', 'evidence', 'channel-census.json'), JSON.stringify({ summary, rows }));

// ---------------------------------------------------------------- classify
const cats = summary.categories;
const countryOf = channelCountryFn(cats.map((c) => ({ id: String(c.i), name: c.name })));
const LANG = { nl: 'Dutch', be: 'Dutch/French', fr: 'French', de: 'German', at: 'German', ch: 'German/French/Italian', uk: 'English', us: 'English', ie: 'English', ca: 'English/French', au: 'English', es: 'Spanish', mx: 'Spanish', pt: 'Portuguese', br: 'Portuguese', it: 'Italian', tr: 'Turkish', pl: 'Polish', ma: 'Arabic/French/Amazigh', ar: 'Arabic', ae: 'Arabic', sa: 'Arabic', in: 'Hindi/other', gr: 'Greek', ro: 'Romanian', ru: 'Russian', se: 'Swedish', no: 'Norwegian', dk: 'Danish', fi: 'Finnish', al: 'Albanian', rs: 'Serbian', hr: 'Croatian', ba: 'Bosnian', bg: 'Bulgarian', hu: 'Hungarian', cz: 'Czech', sk: 'Slovak', ua: 'Ukrainian', il: 'Hebrew', ir: 'Persian', af: 'Pashto/Dari', pk: 'Urdu', cn: 'Chinese', jp: 'Japanese', kr: 'Korean' };
const QUALITY = /\b(UHD|4K|8K|FHD|HD|SD|LQ|LOW|HEVC|H265|50FPS|60FPS|RAW|BACKUP)\b/i;
const SHIFT = /(^|\s)[+-]\s?\d{1,2}\s?H?(\s|$)|\+\d{1,2}\b/i;
const SEPARATOR = /^[#\-=*_~ ]{3,}|#{3,}/;
const VOD = /\b(NETFLIX|PLUTO|24\/7|24-7|VOD|DISNEY\+|PRIME VIDEO|CANALPLAY|OCS GO|PLAY (AKTIE|DRAMA|DOCU|HORROR|KOMEDIE|MISDAAD|ROMANTIEK|SCI-FI|THRILLER)|MOVIES? \d|FILMS? \d|CINEMA \d|KIDS \d|SERIES \d)\b/i;
const EVENT = /\b(PPV|EVENT|MATCH|LIGUE ?1\+? .*\(|DAZN \d|FLOSPORTS|MULTIPLEX|LIVE ONLY|NFL GAME|NBA \d|NHL \d|MLB \d|ESPN\+ \d|UFC|BOXING)\b/i;

const stat = { total: rows.length, named: 0, adultHidden: 0, separators: 0, quality: 0, shift: 0, vod: 0, event: 0, withTvg: 0, withCatchup: 0, enabled: 0, enabledWithGuide: 0 };
const byCountry = {};
const groups = {}; // country|base name → count
for (const r of rows) {
  const [name, ci, tvg, cu, on, guide] = r;
  if (on) { stat.enabled++; if (guide === 1) stat.enabledWithGuide++; }
  if (tvg) stat.withTvg++;
  if (cu) stat.withCatchup++;
  if (name === null) { stat.adultHidden++; continue; }
  stat.named++;
  const cc = countryOf({ name, epgKey: tvg || undefined, categoryId: String(ci) }) || '?';
  const b = byCountry[cc] || (byCountry[cc] = { channels: 0, enabled: 0, separators: 0, vod: 0, event: 0, shift: 0, quality: 0, unique: 0 });
  b.channels++;
  if (on) b.enabled++;
  if (SEPARATOR.test(name)) { stat.separators++; b.separators++; continue; }
  if (VOD.test(name)) { stat.vod++; b.vod++; }
  else if (EVENT.test(name)) { stat.event++; b.event++; }
  if (SHIFT.test(name)) { stat.shift++; b.shift++; }
  if (QUALITY.test(name)) { stat.quality++; b.quality++; }
  const base = normaliseName(name);
  if (!base) continue;
  const key = cc + '|' + base;
  groups[key] = (groups[key] || 0) + 1;
}
let unique = 0;
let dupRows = 0;
for (const k of Object.keys(groups)) {
  unique++;
  if (groups[k] > 1) dupRows += groups[k] - 1;
  const cc = k.split('|')[0];
  byCountry[cc].unique++;
}

// ---------------------------------------------------------------- matching opportunities (optional)
const guideNames = {}; // normalised name → set of guide countries
const guideIds = {};
let guideFiles = [];
if (guideDir && existsSync(guideDir)) {
  guideFiles = readdirSync(guideDir).filter((f) => f.endsWith('.xml.gz'));
  for (const f of guideFiles) {
    const xml = gunzipSync(readFileSync(join(guideDir, f))).toString('utf8');
    const re = /<channel id="([^"]*)">([\s\S]*?)<\/channel>/g;
    let m;
    while ((m = re.exec(xml))) {
      const id = m[1];
      guideIds[id.toLowerCase()] = true;
      const names = [idName(id)];
      const dn = /<display-name[^>]*>([^<]*)<\/display-name>/g;
      let d;
      while ((d = dn.exec(m[2]))) names.push(d[1]);
      for (const n of names) {
        for (const part of String(n).split(/\s+\/\s+/)) {
          const k = normaliseName(part);
          if (k) (guideNames[k] || (guideNames[k] = new Set())).add(idCountry(id) || '?');
        }
      }
    }
  }
}
// Proposal (not in the app yet): also strip 3–5 letter tags ("USA - ", "ALB | ", "(FLSP) ") and
// trailing call signs in brackets ("(KTVK/KPHO)"), measured separately.
const extNorm = (name) => normaliseName(String(name).replace(/^\s*[\[(|]?[A-Z]{2,5}[\])|]?\s*[-:|]\s*/, '').replace(/\s*\([^)]*\)\s*$/, ''));
const extGroups = {};
for (const r of rows) {
  if (!r[0] || SEPARATOR.test(r[0])) continue;
  const cc = countryOf({ name: r[0], epgKey: r[2] || undefined, categoryId: String(r[1]) }) || '?';
  const n = extNorm(r[0]);
  if (n) extGroups[cc + '|' + n] = true;
}
const match = { checked: 0, exactId: 0, byName: 0, none: 0, extChecked: 0, extByName: 0 };
const matchByCountry = {};
if (guideFiles.length) {
  for (const k of Object.keys(groups)) {
    const [cc, base] = k.split('|');
    const mc = matchByCountry[cc] || (matchByCountry[cc] = { unique: 0, matched: 0, extUnique: 0, extMatched: 0 });
    mc.unique++;
    match.checked++;
    const hit = nameVariants(base).some((v) => guideNames[v]);
    if (hit) { match.byName++; mc.matched++; } else match.none++;
  }
  for (const k of Object.keys(extGroups)) {
    const [cc, base] = k.split('|');
    const mc = matchByCountry[cc] || (matchByCountry[cc] = { unique: 0, matched: 0, extUnique: 0, extMatched: 0 });
    mc.extUnique++;
    match.extChecked++;
    if (nameVariants(base).some((v) => guideNames[v])) { match.extByName++; mc.extMatched++; }
  }
  for (const r of rows) if (r[2] && guideIds[String(r[2]).toLowerCase()]) match.exactId++;
}

// ---------------------------------------------------------------- report
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) + ' %' : '–');
const t = summary.totals;
const lines = [];
lines.push('# EPG Channel Census (Phase 1b)', '');
lines.push('Generated ' + new Date().toISOString() + ' by `scripts/census-report.mjs` from the census the dev build sent on ' + new Date(summary.at).toISOString() + '.');
lines.push('Contains channel names, categories and counts only — no stream addresses, server, user name, password or stream ids. Adult categories: counts only.', '');
lines.push('## 1. Totals (measured)', '', '| Population | Count |', '|---|---|');
lines.push('| All channels in the playlist | ' + t.channels + ' |', '| Categories (with channels) | ' + t.categories + ' (' + t.categoriesWithChannels + ') |');
lines.push('| Enabled categories | ' + t.enabledCategories + ' |', '| Enabled channels | ' + t.enabledChannels + ' |', '| Displayed (loaded) channels | ' + t.displayedChannels + ' |');
lines.push('| With tvg-id | ' + t.withTvgId + ' (' + pct(t.withTvgId, t.channels) + ') |', '| With catch-up (provider) | ' + t.withCatchup + ' (' + pct(t.withCatchup, t.channels) + ') |');
lines.push('| Enabled channels with a guide now | ' + stat.enabledWithGuide + ' of ' + stat.enabled + ' (' + pct(stat.enabledWithGuide, stat.enabled) + ') |', '');
lines.push('## 2. Variants and duplicates (heuristic, from names)', '', '| Kind | Channels | Share |', '|---|---|---|');
for (const [label, n] of [['Category separators (not channels)', stat.separators], ['Quality marks (SD/HD/FHD/UHD/4K/LQ…)', stat.quality], ['Time-shifted (+1, +6H…)', stat.shift], ['Provider 24/7 / VOD channels (likely)', stat.vod], ['Event / PPV slots (likely)', stat.event], ['Adult (names not exported)', stat.adultHidden]]) {
  lines.push('| ' + label + ' | ' + n + ' | ' + pct(n, t.channels) + ' |');
}
lines.push('', 'Unique channels after removing tags and quality marks (per country): **' + unique + '**; duplicate rows: ' + dupRows + ' (' + pct(dupRows, stat.named) + ' of named channels).', '');
lines.push('## 3. Countries and languages (derived from name tags, tvg-ids and category names)', '', '| Country | Language (derived) | Channels | Enabled | Unique | 24/7-VOD | Events | Time-shift | Separators |', '|---|---|---|---|---|---|---|---|---|');
for (const [cc, b] of Object.entries(byCountry).sort((a, b2) => b2[1].channels - a[1].channels)) {
  lines.push('| ' + cc.toUpperCase() + ' | ' + (LANG[cc] || '?') + ' | ' + b.channels + ' | ' + b.enabled + ' | ' + b.unique + ' | ' + b.vod + ' | ' + b.event + ' | ' + b.shift + ' | ' + b.separators + ' |');
}
lines.push('', 'Countries identified: ' + Object.keys(byCountry).filter((c) => c !== '?').length + ' (plus "?" = not identifiable).', '');
lines.push('## 4. Categories', '', '| # | Category | Enabled | Adult | Channels | With tvg-id |', '|---|---|---|---|---|---|');
for (const c of cats.filter((c2) => c2.channels > 0)) lines.push('| ' + c.i + ' | ' + c.name.replace(/\|/g, '\\|') + ' | ' + (c.enabled ? 'yes' : '') + ' | ' + (c.adult ? 'yes' : '') + ' | ' + c.channels + ' | ' + c.withTvgId + ' |');
lines.push('');
lines.push('## 5. Matching opportunities');
if (guideFiles.length) {
  lines.push('', 'Guide files compared: ' + guideFiles.join(', ') + '.', '');
  lines.push('- Channels whose tvg-id appears exactly in these guides: ' + match.exactId);
  lines.push('- Unique channels (per country) whose name matches a guide channel name (with the alias table): **' + match.byName + ' of ' + match.checked + ' (' + pct(match.byName, match.checked) + ')**', '');
  lines.push('- With the proposed extra tag cleanup ("USA - ", "ALB | ", trailing "(call signs)"): **' + match.extByName + ' of ' + match.extChecked + ' (' + pct(match.extByName, match.extChecked) + ')**', '');
  lines.push('| Country | Unique channels | Name match (app today) | Share | Unique (cleanup) | Name match (cleanup) | Share |', '|---|---|---|---|---|---|---|');
  for (const [cc, m] of Object.entries(matchByCountry).sort((a, b2) => b2[1].unique - a[1].unique)) lines.push('| ' + cc.toUpperCase() + ' | ' + m.unique + ' | ' + m.matched + ' | ' + pct(m.matched, m.unique) + ' | ' + m.extUnique + ' | ' + m.extMatched + ' | ' + pct(m.extMatched, m.extUnique) + ' |');
} else {
  lines.push('', 'Not computed (run with `--guides <dir>` pointing at public XMLTV files).');
}
writeFileSync(join(outRoot, 'docs', 'EPG-CHANNEL-CENSUS.md'), lines.join('\n') + '\n');
console.log('census: ' + rows.length + ' channels, ' + unique + ' unique; wrote docs/evidence/channel-census.json and docs/EPG-CHANNEL-CENSUS.md');
