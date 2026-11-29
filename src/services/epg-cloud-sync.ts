// C8-C3: download and cache of the EliteStream EPG service data (staging), with the C8-C2 client.
//
// Server files (elitestream-epg src/schema.js, checked against out/v1 and staging):
//   /v1/index.json                         { v, build, generatedAt, countries: { cc: { manifest, directory, channels } }, aliases }
//   /v1/countries/<cc>/directory.json      { v, cc, build, channels: [{ gid, names[], ids[], tz, shiftOf|null, … }] }
//   /v1/countries/<cc>/manifest.json       { v, build, files: { gid: [hash16, dataEndsAt] } }
//   /v1/g/<gid>/<hash16>.json              { v, gid, tz, from, to, src[], p: [[startMin, durMin, title, desc, cat, rating, flags]] }  (immutable)
//
// Rules:
//   - Nothing while the switch is OFF or without a key (no request at all). Only "Device <key>" auth.
//   - Matching is LOCAL: the TV downloads the country directories and decides itself which guide
//     files it needs. No channel name, playlist or subscription data is ever sent; the requests
//     carry only country codes and guide ids that come from the server's own directory.
//   - Ambiguous matches (one channel → several guide channels) are skipped, never guessed.
//   - ETag / If-None-Match for the index; guide files are content-addressed (hash in the name) and
//     reused when already cached; directories and manifests are cached by their index hash.
//   - Every file is validated before it is kept. A sync publishes its result with ONE KV write
//     (epg.cloud.meta). Until then the previous, last known-good set stays in use; on any failure it
//     is untouched. Files no published meta refers to (an interrupted sync) are removed at the next
//     start; only our own "epgc." files are ever removed.
//   - One file in memory at a time (guide files are ≤ 128 KB by the server's cap); no XML at all.
//   - Not connected to the TV guide in C8-C3 (the staging data is synthetic).
import type { EpgCloudClient, EpgErrorKind, EpgResult } from '../api/epg-cloud-client.ts';
import { EPG_TIMEOUT_LONG_MS, EPG_TIMEOUT_SHORT_MS } from '../api/epg-cloud-client.ts';
import type { EpgActivation } from './epg-activation.ts';
import type { FileStore } from '../app/platform/platform.ts';
import type { KeyValueStore } from '../storage/kv-store.ts';
import type { Channel } from '../models/content.ts';
import { idName, nameVariants, normaliseName } from '../content/epg-index.ts';
import { fallbackKeys, foldAccents } from '../content/epg-fallback.ts';

export const KV_EPG_CLOUD_META = 'epg.cloud.meta';
const PREFIX = 'epgc.';
const H16 = /^[0-9a-f]{16}$/;
const CC = /^[a-z]{2,3}$/;
const GID = /^[a-z]{2,3}\.[a-z0-9-]{1,80}$/;
export const SYNC_LIMITS = { maxGuideFiles: 800, maxGuideChars: 200000, maxDirectoryChars: 2000000, maxIndexChars: 200000, maxTotalChars: 30000000, parallel: 4 };

export interface CloudMeta {
  v: 1;
  build: string;
  at: number;
  indexEtag: string;
  /** cc → hashes from the index. */
  countries: Record<string, { directory: string; manifest: string }>;
  /** gid → guide file hash (the published, validated set). */
  files: Record<string, string>;
  /** playlist channel id → gid (local matching result). */
  map: Record<string, string>;
  ambiguous: number;
}

export type CloudSyncError = 'off' | 'no-key' | 'bad-data' | 'storage' | EpgErrorKind;

export interface CloudSyncResult {
  ok: boolean;
  error?: CloudSyncError;
  status?: number;
  retryAfterMs?: number;
  unchanged?: boolean;
  build?: string;
  countries: number;
  directoryChannels: number;
  localChannels: number;
  matched: number;
  ambiguous: number;
  downloaded: number;
  reused: number;
  removed: number;
  chars: number;
  ms: number;
}

export interface CloudGuideRow { start: number; end: number; title: string; desc: string }

export interface EpgCloudSync {
  /** Downloads what the given (visible) channels need. Never rejects. */
  sync(channels: Channel[], countryOf: (c: Channel) => string): Promise<CloudSyncResult>;
  /** The published meta, or null. */
  meta(): CloudMeta | null;
  /** Programmes of a channel from the published cache (null when it has none). */
  programmes(channelId: string): Promise<CloudGuideRow[] | null>;
  /** Our files and their total size in characters (diagnostics). */
  usage(): Promise<{ files: number; chars: number }>;
}

export interface EpgCloudSyncDeps {
  client: EpgCloudClient;
  activation: EpgActivation;
  files: FileStore;
  kv: KeyValueStore;
  now: () => number;
}

export interface DirChannel { gid: string; names: string[]; ids: string[]; shiftOf: { gid: string; min: number } | null }
interface Index { v: 1; build: string; generatedAt: number; countries: Record<string, { manifest: string; directory: string; channels: number }> }

function isMeta(x: unknown): x is CloudMeta {
  const m = x as CloudMeta;
  return !!m && m.v === 1 && typeof m.build === 'string' && !!m.files && typeof m.files === 'object' && !!m.map && typeof m.map === 'object' && !!m.countries && typeof m.countries === 'object';
}

// ---------------------------------------------------------------- validation (mirrors the server's schema.js)
export function validIndex(o: unknown): o is Index {
  const x = o as { v?: unknown; build?: unknown; generatedAt?: unknown; countries?: Record<string, { manifest?: unknown; directory?: unknown; channels?: unknown }> };
  if (!x || x.v !== 1 || typeof x.build !== 'string' || typeof x.generatedAt !== 'number' || !x.countries || typeof x.countries !== 'object') { return false; }
  for (const cc in x.countries) {
    if (!Object.prototype.hasOwnProperty.call(x.countries, cc)) { continue; }
    const c = x.countries[cc];
    if (!CC.test(cc) || !c || typeof c.manifest !== 'string' || !H16.test(c.manifest) || typeof c.directory !== 'string' || !H16.test(c.directory) || typeof c.channels !== 'number') { return false; }
  }
  return true;
}

export function validDirectory(o: unknown, cc: string, build: string): DirChannel[] | null {
  const x = o as { v?: unknown; cc?: unknown; build?: unknown; channels?: unknown };
  if (!x || x.v !== 1 || x.cc !== cc || x.build !== build || !(x.channels instanceof Array)) { return null; }
  const out: DirChannel[] = [];
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < x.channels.length; i++) {
    const c = x.channels[i] as { gid?: unknown; names?: unknown; ids?: unknown; shiftOf?: unknown };
    if (!c || typeof c.gid !== 'string' || !GID.test(c.gid) || seen['k' + c.gid] || !(c.names instanceof Array) || !c.names.length || !(c.ids instanceof Array)) { return null; }
    seen['k' + c.gid] = true;
    const so = c.shiftOf as { gid?: unknown; min?: unknown } | null | undefined;
    const shift = so && typeof so.gid === 'string' && typeof so.min === 'number' ? { gid: so.gid, min: so.min } : null;
    const strs = function (a: unknown[]): string[] { const r: string[] = []; for (let j = 0; j < a.length; j++) { if (typeof a[j] === 'string') { r.push(a[j] as string); } } return r; };
    out.push({ gid: c.gid, names: strs(c.names as unknown[]), ids: strs(c.ids as unknown[]), shiftOf: shift });
  }
  return out;
}

export function validManifest(o: unknown, build: string): Record<string, string> | null {
  const x = o as { v?: unknown; build?: unknown; files?: Record<string, unknown> };
  if (!x || x.v !== 1 || x.build !== build || !x.files || typeof x.files !== 'object') { return null; }
  const out: Record<string, string> = {};
  for (const gid in x.files) {
    if (!Object.prototype.hasOwnProperty.call(x.files, gid)) { continue; }
    const v = x.files[gid] as unknown[];
    if (!GID.test(gid) || !(v instanceof Array) || typeof v[0] !== 'string' || !H16.test(v[0] as string) || typeof v[1] !== 'number') { return null; }
    out[gid] = v[0] as string;
  }
  return out;
}

export function validGuide(o: unknown, gid: string): boolean {
  const x = o as { v?: unknown; gid?: unknown; from?: unknown; to?: unknown; p?: unknown };
  if (!x || x.v !== 1 || x.gid !== gid || typeof x.from !== 'number' || typeof x.to !== 'number' || x.to <= x.from || !(x.p instanceof Array)) { return false; }
  let last = -Infinity;
  for (let i = 0; i < x.p.length; i++) {
    const r = x.p[i] as unknown[];
    if (!(r instanceof Array) || r.length !== 7 || typeof r[0] !== 'number' || typeof r[1] !== 'number' || (r[1] as number) < 1 || (r[0] as number) < last ||
      typeof r[2] !== 'string' || !r[2] || typeof r[3] !== 'string') { return false; }
    last = (r[0] as number) + (r[1] as number);
  }
  return true;
}

// ---------------------------------------------------------------- local matching
/**
 * Playlist channels → directory gids. Exact id (tvg-id) first, then the normalised name and its
 * variants, then the fallback keys (folded accents, reviewed rewrites). More than one gid for a
 * channel at the same step = ambiguous: skipped, never guessed.
 */
export function matchDirectory(channels: Channel[], dir: DirChannel[]): { map: Record<string, string>; ambiguous: string[] } {
  const byId: Record<string, string[]> = {};
  const byName: Record<string, string[]> = {};
  const byFold: Record<string, string[]> = {};
  const add = function (t: Record<string, string[]>, k: string, gid: string): void {
    if (!k) { return; }
    const l = t['k' + k] || (t['k' + k] = []);
    if (l.indexOf(gid) < 0) { l.push(gid); }
  };
  for (let i = 0; i < dir.length; i++) {
    const dc = dir[i];
    for (let j = 0; j < dc.ids.length; j++) { add(byId, dc.ids[j].toLowerCase(), dc.gid); }
    const names = dc.names.concat(dc.ids.map(idName));
    for (let j = 0; j < names.length; j++) {
      const n = normaliseName(names[j]);
      add(byName, n, dc.gid);
      add(byFold, foldAccents(n), dc.gid);
    }
  }
  const map: Record<string, string> = {};
  const ambiguous: string[] = [];
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    const steps: string[][] = [];
    if (c.epgKey) { steps.push(byId['k' + c.epgKey.toLowerCase()] || []); }
    const vs = nameVariants(normaliseName(c.name));
    let s2: string[] = [];
    for (let j = 0; j < vs.length; j++) { s2 = s2.concat(byName['k' + vs[j]] || []); }
    steps.push(s2);
    const fk = fallbackKeys(vs);
    let s3: string[] = [];
    for (let j = 0; j < fk.length; j++) { s3 = s3.concat(byFold['k' + fk[j]] || []); }
    steps.push(s3);
    for (let s = 0; s < steps.length; s++) {
      const uniq: string[] = [];
      for (let q = 0; q < steps[s].length; q++) { if (uniq.indexOf(steps[s][q]) < 0) { uniq.push(steps[s][q]); } }
      if (uniq.length === 1) { map[c.id] = uniq[0]; break; }
      if (uniq.length > 1) { ambiguous.push(c.id); break; }
    }
  }
  return { map: map, ambiguous: ambiguous };
}

// ---------------------------------------------------------------- the sync
/** Thrown to end a sync early; carries its result (the published set stays untouched). */
interface Stop { stopResult: CloudSyncResult }
function isStop(e: unknown): e is Stop { return !!e && typeof e === 'object' && !!(e as Stop).stopResult; }

export function createEpgCloudSync(d: EpgCloudSyncDeps): EpgCloudSync {
  let running: Promise<CloudSyncResult> | null = null;

  function meta(): CloudMeta | null {
    const m = d.kv.get<CloudMeta | null>(KV_EPG_CLOUD_META, function (x): x is CloudMeta | null { return x === null || isMeta(x); }, null);
    return m && isMeta(m) ? m : null;
  }
  const guideFile = function (hash: string): string { return PREFIX + 'g.' + hash + '.json'; };
  const dirFile = function (cc: string, hash: string): string { return PREFIX + 'd.' + cc + '.' + hash + '.json'; };
  const manFile = function (cc: string, hash: string): string { return PREFIX + 'm.' + cc + '.' + hash + '.json'; };

  function referenced(m: CloudMeta | null): Record<string, boolean> {
    const keep: Record<string, boolean> = {};
    if (!m) { return keep; }
    for (const g in m.files) { if (Object.prototype.hasOwnProperty.call(m.files, g)) { keep[guideFile(m.files[g])] = true; } }
    for (const cc in m.countries) {
      if (Object.prototype.hasOwnProperty.call(m.countries, cc)) { keep[dirFile(cc, m.countries[cc].directory)] = true; keep[manFile(cc, m.countries[cc].manifest)] = true; }
    }
    return keep;
  }

  /** Removes our files that the published meta does not refer to. Never touches other files. */
  function cleanup(m: CloudMeta | null): Promise<number> {
    const keep = referenced(m);
    return d.files.list().then(function (names) {
      let chain: Promise<void> = Promise.resolve();
      let n = 0;
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (name.indexOf(PREFIX) !== 0 || keep[name]) { continue; }
        chain = chain.then(function () { return d.files.remove(name).then(function () { n++; }, function () { /* keep going */ }); });
      }
      return chain.then(function () { return n; });
    }, function () { return 0; });
  }

  function readJson(name: string): Promise<unknown> {
    return d.files.read(name).then(function (t) { if (t === null) { return null; } try { return JSON.parse(t); } catch (e) { return null; } }, function () { return null; });
  }

  function run(channels: Channel[], countryOf: (c: Channel) => string): Promise<CloudSyncResult> {
    const t0 = d.now();
    const res: CloudSyncResult = { ok: false, countries: 0, directoryChannels: 0, localChannels: channels.length, matched: 0, ambiguous: 0, downloaded: 0, reused: 0, removed: 0, chars: 0, ms: 0 };
    const finish = function (ok: boolean, error?: CloudSyncError, r?: EpgResult): CloudSyncResult {
      res.ok = ok;
      if (error) { res.error = error; }
      if (r) { res.status = r.status; res.retryAfterMs = r.ok ? 0 : r.retryAfterMs; }
      res.ms = d.now() - t0;
      return res;
    };
    const stopWith = function (error: CloudSyncError, r?: EpgResult): never { const stop: Stop = { stopResult: finish(false, error, r) }; throw stop; };
    if (!d.activation.enabled()) { return Promise.resolve(finish(false, 'off')); }
    const old = meta();
    let auth = '';
    let total = 0;
    const get = function (path: string, etag: string, maxChars: number, long: boolean): Promise<EpgResult> {
      return d.client.request({ method: 'GET', path: path, authorization: auth, etag: etag || undefined, timeoutMs: long ? EPG_TIMEOUT_LONG_MS : EPG_TIMEOUT_SHORT_MS, maxChars: maxChars }).promise;
    };
    const getOk = function (path: string, maxChars: number): Promise<unknown> {
      return get(path, '', maxChars, true).then(function (r) {
        if (!r.ok) { return stopWith(r.kind, r); }
        if (r.notModified) { return stopWith('bad-data', r); }
        return r.json;
      });
    };
    const store = function (file: string, json: unknown): Promise<void> {
      const text = JSON.stringify(json);
      total += text.length;
      if (total > SYNC_LIMITS.maxTotalChars) { return Promise.resolve(stopWith('too-large')); }
      return d.files.write(file, text).then(function () { res.downloaded++; }, function () { stopWith('storage'); });
    };
    /** Cached copy (named by the index hash) or a fresh, validated download. */
    const cachedOrGet = function (file: string, path: string, max: number, valid: (j: unknown) => boolean): Promise<unknown> {
      return readJson(file).then(function (cached) {
        if (cached !== null && valid(cached)) { res.reused++; return cached; }
        return getOk(path, max).then(function (j) {
          if (!valid(j)) { return stopWith('bad-data'); }
          return store(file, j).then(function () { return j; });
        });
      });
    };

    return d.activation.deviceAuthorization().then(function (a): Promise<CloudSyncResult> | CloudSyncResult {
      if (!a) { return finish(false, 'no-key'); }
      auth = a;
      return cleanup(old).then(function (removed) {
        res.removed = removed;
        return get('/v1/index.json', old ? old.indexEtag : '', SYNC_LIMITS.maxIndexChars, false);
      }).then(function (ir): Promise<CloudSyncResult> {
        if (!ir.ok) { return Promise.resolve(stopWith(ir.kind, ir)); }
        let index: unknown = ir.json;
        if (ir.notModified) {
          if (!old) { return Promise.resolve(stopWith('bad-data', ir)); }
          // Index unchanged: the per-country hashes are those of the published meta.
          const cs: Record<string, { manifest: string; directory: string; channels: number }> = {};
          for (const cc in old.countries) { if (Object.prototype.hasOwnProperty.call(old.countries, cc)) { cs[cc] = { manifest: old.countries[cc].manifest, directory: old.countries[cc].directory, channels: 0 }; } }
          index = { v: 1, build: old.build, generatedAt: 0, countries: cs };
        }
        if (!validIndex(index)) { return Promise.resolve(stopWith('bad-data', ir)); }
        const idx = index;
        res.build = idx.build;
        const want: string[] = [];
        for (let i = 0; i < channels.length; i++) {
          const cc = (countryOf(channels[i]) || '').toLowerCase();
          if (cc && want.indexOf(cc) < 0 && Object.prototype.hasOwnProperty.call(idx.countries, cc)) { want.push(cc); }
        }
        const next: CloudMeta = { v: 1, build: idx.build, at: d.now(), indexEtag: ir.etag || (old ? old.indexEtag : ''), countries: {}, files: {}, map: {}, ambiguous: 0 };
        let chain: Promise<void> = Promise.resolve();
        for (let w = 0; w < want.length; w++) {
          const cc = want[w];
          chain = chain.then(function () { return syncCountry(cc, idx, next); });
        }
        return chain.then(function () {
          res.matched = Object.keys(next.map).length;
          res.ambiguous = next.ambiguous;
          res.chars = total;
          res.unchanged = !!ir.notModified && res.downloaded === 0;
          // Publish: ONE KV write switches to the new set; afterwards the files of the old set go.
          if (!d.kv.set(KV_EPG_CLOUD_META, next)) { return stopWith('storage'); }
          return cleanup(next).then(function (n) { res.removed += n; return finish(true); });
        });
      });
    }).then(null, function (e) {
      if (isStop(e)) { return e.stopResult; } // the previous published set is untouched
      return finish(false, 'storage');
    });

    function syncCountry(cc: string, idx: Index, next: CloudMeta): Promise<void> {
      const ent = idx.countries[cc];
      let dir: DirChannel[] | null = null;
      let man: Record<string, string> | null = null;
      return cachedOrGet(dirFile(cc, ent.directory), '/v1/countries/' + cc + '/directory.json', SYNC_LIMITS.maxDirectoryChars, function (j) { dir = validDirectory(j, cc, idx.build); return dir !== null; })
        .then(function () {
          return cachedOrGet(manFile(cc, ent.manifest), '/v1/countries/' + cc + '/manifest.json', SYNC_LIMITS.maxDirectoryChars, function (j) { man = validManifest(j, idx.build); return man !== null; });
        }).then(function () {
          const dd = dir as DirChannel[];
          const mm = man as Record<string, string>;
          res.countries++;
          res.directoryChannels += dd.length;
          next.countries[cc] = { directory: ent.directory, manifest: ent.manifest };
          const local = channels.filter(function (c) { return (countryOf(c) || '').toLowerCase() === cc; });
          const m = matchDirectory(local, dd);
          next.ambiguous += m.ambiguous.length;
          const gids: string[] = [];
          for (const id in m.map) {
            if (!Object.prototype.hasOwnProperty.call(m.map, id) || !Object.prototype.hasOwnProperty.call(mm, m.map[id])) { continue; }
            next.map[id] = m.map[id];
            if (gids.indexOf(m.map[id]) < 0) { gids.push(m.map[id]); }
          }
          if (gids.length + Object.keys(next.files).length > SYNC_LIMITS.maxGuideFiles) { return stopWith('too-large'); }
          let gi = 0;
          const worker = function (): Promise<void> {
            if (gi >= gids.length) { return Promise.resolve(); }
            const gid = gids[gi++];
            const hash = mm[gid];
            return cachedOrGet(guideFile(hash), '/v1/g/' + gid + '/' + hash + '.json', SYNC_LIMITS.maxGuideChars, function (j) { return validGuide(j, gid); })
              .then(function () { next.files[gid] = hash; }).then(worker);
          };
          const workers: Array<Promise<void>> = [];
          for (let w = 0; w < SYNC_LIMITS.parallel; w++) { workers.push(worker()); }
          return Promise.all(workers).then(function () { return undefined; });
        });
    }
  }

  return {
    sync: function (channels, countryOf) {
      if (running) { return running; }
      const p = run(channels, countryOf);
      running = p;
      const clear = function (): void { running = null; };
      p.then(clear, clear);
      return p;
    },
    meta: meta,
    programmes: function (channelId) {
      const m = meta();
      const gid = m && Object.prototype.hasOwnProperty.call(m.map, channelId) ? m.map[channelId] : '';
      if (!m || !gid || !m.files[gid]) { return Promise.resolve(null); }
      return readJson(guideFile(m.files[gid])).then(function (j) {
        if (!validGuide(j, gid)) { return null; }
        const rows = (j as { p: Array<[number, number, string, string]> }).p;
        return rows.map(function (r) { return { start: r[0] * 60000, end: (r[0] + r[1]) * 60000, title: r[2], desc: r[3] }; });
      });
    },
    usage: function () {
      return d.files.list().then(function (names) {
        const ours = names.filter(function (n) { return n.indexOf(PREFIX) === 0; });
        let chars = 0;
        let chain: Promise<void> = Promise.resolve();
        for (let i = 0; i < ours.length; i++) {
          const n = ours[i];
          chain = chain.then(function () { return d.files.read(n).then(function (t) { chars += t ? t.length : 0; }, function () { /* gone */ }); });
        }
        return chain.then(function () { return { files: ours.length, chars: chars }; });
      }, function () { return { files: 0, chars: 0 }; });
    }
  };
}
