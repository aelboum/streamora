// DEV BUILDS ONLY (Phase 1b, EPG Cloud): channel census. Runs on the TV, reads only what the app
// already stored (the full live list, the enabled categories, the current guide) and sends a
// census to the dev log sink on the developer's own PC (home network; the address is built into
// dev builds only and removed from release builds by scripts/build.mjs + release-check).
//
// Exported per channel: name, category index, tvg-id, catch-up days, enabled, has a guide now.
// Per category: name, enabled, adult, counts. NEVER exported: stream addresses, URL prefixes,
// server, user name, password, stream ids, logos, user agents or referrers. Channels of adult
// categories are counted only (no names).
//
// The census is sent in parts of CHUNK channels (the sink accepts up to 1 MB per request).
import type { DevApp } from './device-selftest-stage4b.ts';
import type { Logger } from '../utils/log.ts';
import type { XhrLike } from '../app/platform/platform.ts';
import { isLivePayload } from '../content/catalogue-codec.ts';
import type { LivePayload } from '../content/catalogue-codec.ts';

export const CENSUS_VERSION = 1;
const CHUNK = 1500;

/** One channel row: [name|null, categoryIndex, tvgId, catchupDays, enabled 0/1, hasGuide 0/1/-1]. */
export type CensusRow = [string | null, number, string, number, number, number];

export interface CensusCategory { i: number; name: string; enabled: boolean; adult: boolean; channels: number; withTvgId: number }

export interface CensusSummary {
  v: number;
  at: number;
  playlistKind: string;
  totals: { channels: number; categories: number; categoriesWithChannels: number; enabledCategories: number; enabledChannels: number; displayedChannels: number; withTvgId: number; withCatchup: number };
  categories: CensusCategory[];
  parts: number;
}

/**
 * Builds the census from a stored live payload (rows are arrays; no channel objects are made for
 * the full list), the hidden category ids, and a guide test for enabled channels.
 */
export function buildCensus(p: LivePayload, hidden: string[], kind: string, now: number,
  hasGuide: (rowIndex: number) => number, displayed: number): { summary: CensusSummary; rows: CensusRow[] } {
  const off: Record<string, boolean> = {};
  for (let h = 0; h < hidden.length; h++) { off['k' + hidden[h]] = true; }
  const cats: CensusCategory[] = [];
  for (let c = 0; c < p.c.length; c++) {
    const cc = p.c[c];
    cats.push({ i: c, name: String(cc[1] || ''), enabled: !off['k' + cc[0]], adult: cc[2] === 1, channels: 0, withTvgId: 0 });
  }
  const rows: CensusRow[] = [];
  let withTvg = 0;
  let withCu = 0;
  let enabled = 0;
  for (let r = 0; r < p.r.length; r++) {
    const row = p.r[r];
    const ci = row[3];
    const cat = cats[ci];
    if (!cat) { continue; }
    cat.channels++;
    const tvg = String(row[6] || '').substring(0, 80);
    if (tvg) { cat.withTvgId++; withTvg++; }
    const cu = typeof row[11] === 'number' && row[11] > 0 ? row[11] : 0;
    if (cu) { withCu++; }
    const adult = cat.adult || (row[10] & 1) === 1;
    const on = cat.enabled ? 1 : 0;
    if (on) { enabled++; }
    rows.push([adult ? null : String(row[2] || '').substring(0, 100), ci, adult ? '' : tvg, cu, on, on ? hasGuide(r) : -1]);
  }
  let withChannels = 0;
  let enabledCats = 0;
  for (let k = 0; k < cats.length; k++) {
    if (cats[k].channels > 0) { withChannels++; if (cats[k].enabled) { enabledCats++; } }
  }
  return {
    summary: {
      v: CENSUS_VERSION, at: now, playlistKind: kind,
      totals: { channels: rows.length, categories: cats.length, categoriesWithChannels: withChannels, enabledCategories: enabledCats, enabledChannels: enabled, displayedChannels: displayed, withTvgId: withTvg, withCatchup: withCu },
      categories: cats, parts: Math.ceil(rows.length / CHUNK)
    },
    rows: rows
  };
}

function post(makeXhr: () => XhrLike, url: string, msg: string, data: unknown): Promise<boolean> {
  return new Promise<boolean>(function (resolve) {
    try {
      const x = makeXhr();
      x.open('POST', url, true);
      x.setRequestHeader('Content-Type', 'text/plain');
      x.timeout = 15000;
      x.onload = function () { resolve(x.status === 200); };
      x.onerror = function () { resolve(false); };
      x.ontimeout = function () { resolve(false); };
      x.send(JSON.stringify({ entries: [{ t: Date.now(), level: 'info', component: 'census', msg: msg, data: data }] }));
    } catch (e) { resolve(false); }
  });
}

/** Runs the census for the active playlist and sends it to the dev sink. Read-only on the TV. */
export function runChannelCensus(app: DevApp, log: Logger, sinkUrl: string, makeXhr: () => XhrLike): Promise<void> {
  const L = log.child('census');
  const ctx = app.ctx;
  const pl = ctx.playlists;
  const cat = ctx.catalogue;
  const pid = pl ? pl.activeId() : null;
  if (!pl || !pid || !cat) { L.info('census skipped', { reason: 'no active playlist' }); return Promise.resolve(); }
  const def = pl.get(pid);
  const t0 = Date.now();
  // The visible (enabled) list as the app shows it, for "displayed" and the guide test.
  return pl.loadLive(pid).then(function (vis) {
    const shown = vis.status === 'ok' ? vis.catalogue.channels : [];
    const guide: Record<string, number> = {};
    if (ctx.epg) {
      for (let i = 0; i < shown.length; i++) {
        const nn = ctx.epg.nowNext(shown[i]);
        guide['k' + shown[i].id] = nn.now || nn.next ? 1 : 0;
      }
    }
    return cat.load(pid, 'live', isLivePayload).then(function (l): Promise<void> | undefined {
      if (l.status !== 'ok') { L.info('census skipped', { reason: 'full list not readable', status: l.status }); return undefined; }
      const data = l.data;
      const hidden = ctx.catPrefs.get(pid, 'live').hidden;
      const built = buildCensus(data, hidden, def ? def.kind : '', Date.now(), function (r) {
        const id = 'k' + data.r[r][0];
        return Object.prototype.hasOwnProperty.call(guide, id) ? guide[id] : -1;
      }, shown.length);
      let chain = post(makeXhr, sinkUrl, 'census summary', built.summary);
      for (let part = 0; part < built.summary.parts; part++) {
        const from = part * CHUNK;
        const slice = built.rows.slice(from, from + CHUNK);
        const n = part + 1;
        chain = chain.then(function () { return post(makeXhr, sinkUrl, 'census rows', { part: n, of: built.summary.parts, from: from, rows: slice }); });
      }
      return chain.then(function () {
        L.info('census sent', { channels: built.summary.totals.channels, enabled: built.summary.totals.enabledChannels, parts: built.summary.parts, ms: Date.now() - t0 });
      });
    });
  }).then(null, function (e) { L.warn('census failed', { error: String(e && (e as Error).message || e) }); });
}
