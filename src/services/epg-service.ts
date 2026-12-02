// EpgService (ARCHITECTURE.md rev 3 §2 Services, §7 "EPG window"; Stage 5).
//
// - load(id): reads the cached EPG index of a playlist (catalogue section 'epg') into memory.
//   Only one playlist's EPG is in memory at a time.
// - refresh(id, channels): downloads every XMLTV source of the playlist (PlaylistService.
//   resolveEpgSources: user EPG URL, M3U header url-tvg, Xtream xmltv.php), parses it incrementally
//   in time slices, keeps only programmes of mapped channels inside the window
//   [now − pastHours, now + futureHours], and stores the compact index. The previous index stays
//   in use until the new one is saved.
// - nowNext / programmes: synchronous lookups from memory.
// - shortEpg: Xtream get_short_epg for one channel when the XMLTV index has nothing for it.
// EPG-2: after the playlist's own guides (provider, then the user's guide addresses), the free
// country guides for the countries detected in the playlist (guide-countries.ts) fill the channels
// still without data, when that setting is on. Each refresh stores the coverage: how many of the
// playlist's channels have a guide.
// Missing EPG is a normal state ('none'): screens show "No guide information".
// Credentialed EPG URLs are requested with credentialOrigin = their own origin (the provider that
// wrote them) and are never logged.
import type { HttpClient } from '../api/http-client.ts';
import { carriesCredentials } from '../api/http-client.ts';
import { originOf } from '../api/url.ts';
import type { CatalogueStore } from '../storage/catalogue-store.ts';
import type { PlaylistService } from './playlist-service.ts';
import type { Channel, EpgTime, Programme } from '../models/content.ts';
import { epgTimeKey, epgTimeOf } from '../models/content.ts';
import type { Logger } from '../utils/log.ts';
import { createXmltvParser } from '../content/xmltv-parser.ts';
import { createByteTextDecoder, gzipByName, startsLikeGzip } from '../content/gzip.ts';
import type { GzipErrorCode } from '../content/gzip.ts';
import { createSlicer } from '../content/slicer.ts';
import type { SliceTimers } from '../content/slicer.ts';
import { createEpgBuilder, epgKeyFor, guideCoverage, isEpgPayload, nowNext, programmesBetween } from '../content/epg-index.ts';
import { channelCountryFn, detectCountries, freeGuideUrls, hasOwnGuide } from '../content/guide-countries.ts';
import { CHADA_CHANNEL, MEDI1_CHANNELS, OFFICIAL_HOSTS, SNRT_CHANNELS, medi1Date, parseChada, parseMedi1, parseSnrt } from '../content/official-guides.ts';
import type { OfficialChannel, OfficialProgramme } from '../content/official-guides.ts';
import { GUIDE_BUILD_VERSION, hiddenSubset, prunePayload, sameHidden } from '../content/epg-index.ts';
import type { EpgBuilder, EpgPayload, EpgRow, NowNext } from '../content/epg-index.ts';

export type EpgState = 'none' | 'loading' | 'ready';

export type EpgErrorCode = 'no-source' | 'not-xmltv' | 'network' | 'timeout' | 'http' | 'too-large' | 'redirect-blocked' |
  'aborted' | 'storage' | 'invalid-url' | 'bad-gzip' | 'gzip-unsupported' | 'low-memory';

export interface EpgStatus {
  state: EpgState;
  playlistId: string;
  builtAt: number;
  channels: number;
  programmes: number;
  refreshing: boolean;
  /** Last refresh error code, if any. */
  error?: EpgErrorCode;
  /** True for Xtream playlists: per-channel short EPG is available as a fallback. */
  shortEpg: boolean;
  /** EPG-2: playlist channels with a guide / playlist channels at the last refresh (0 / 0 = unknown). */
  mapped: number;
  total: number;
}

export interface EpgRefreshResult {
  ok: boolean;
  code?: EpgErrorCode;
  sources: number;
  channels: number;
  programmes: number;
  ms: number;
  /** EPG-2: playlist channels with a guide after this refresh, and the free-guide countries used. */
  mapped?: number;
  countries?: string[];
}

export interface EpgJob {
  result: Promise<EpgRefreshResult>;
  abort(): void;
}

export interface EpgServiceOptions {
  playlists: PlaylistService;
  catalogue: CatalogueStore;
  http: HttpClient;
  now: () => number;
  timers: SliceTimers;
  log: Logger;
  limits: {
    maxChars: number;
    idleTimeoutMs: number;
    totalTimeoutMs: number;
    pastHours: number;
    futureHours: number;
    maxPerChannel: number;
    maxTotal: number;
    /** An index older than this is stale (refresh suggested). */
    staleMs: number;
    /** Offset (minutes) for XMLTV times without an explicit offset. */
    defaultOffsetMin: number;
    /** Largest compressed (.gz) download in bytes. */
    maxGzipBytes: number;
    /**
     * Stage 7E: a download is stopped ('low-memory') when the device's free memory falls below this
     * many MB. The XHR engine keeps the whole response text while it streams, so a very large guide
     * used up the TV's memory and the app stopped responding (TV, 419 → 121 MB in 15 s). 0 = off.
     */
    minFreeMB?: number;
  };
  /** Stage 7E: free device memory in MB (−1 unknown), for minFreeMB. */
  memoryMB?: () => number;
  /** EPG-2: add the free country guides (absent = off). */
  freeGuides?: () => boolean;
  /** EPG-3: countries whose free guides go first, comma separated (app language, TV language). */
  preferCountry?: () => string;
  /** F: the playlist's hidden Live TV categories (their channels get no guide). */
  hiddenOf?: (playlistId: string) => string[];
  /** L: fetch the panel guide per channel when few channels are shown (absent = off). */
  perChannel?: boolean;
  /** O-app: read the official Moroccan channel sites when Moroccan channels are shown (absent = off). */
  officialGuides?: boolean;
}

export interface EpgService {
  load(playlistId: string): Promise<EpgStatus>;
  status(): EpgStatus;
  isStale(): boolean;
  /** `categories` (EPG-3) helps detect the playlist's countries for the free guides. */
  /** I: onProgress also says which guide is being read (`n` of `of`). */
  refresh(playlistId: string, channels: Channel[], onProgress?: (chars: number, programmes: number, n?: number, of?: number, chDone?: number, chTotal?: number) => void, categories?: Array<{ id: string; name: string }>): EpgJob;
  nowNext(channel: Channel): NowNext;
  programmes(channel: Channel, from: number, to: number, max: number): Programme[];
  /** Xtream short EPG for a channel without XMLTV data; cached per channel for 15 minutes. */
  shortEpg(channel: Channel): Promise<Programme[] | null>;
  /**
   * F: after categories were hidden, drops the guide data of their channels (stored guide and
   * memory; nothing downloaded). `channels` = the visible channels. Resolves true when trimmed.
   * Showing a category again instead makes isStale() true (its channels need a new download).
   */
  syncHidden(playlistId: string, channels: Channel[]): Promise<boolean>;
}

const SHORT_TTL = 15 * 60000;
/** H: up to this many shown channels the panel's full guide (xmltv.php) is read first. */
export const PANEL_FIRST_MAX_CHANNELS = 3000;
/**
 * L: up to this many shown channels the panel's guide is fetched per channel
 * (get_simple_data_table, a few KB each) instead of its full export (xmltv.php, hundreds of MB
 * that a 2017 TV cannot hold). PER_CHANNEL_PARALLEL requests at a time.
 */
export const PER_CHANNEL_MAX = 2000;
export const PER_CHANNEL_PARALLEL = 6;
/** Compressed-download cap when the caller sets none (config epg.maxGzipMB default). */
const DEFAULT_MAX_GZIP = 30000000;

/** `parsed`: programmes kept from this download (0 = nothing taken, safe to try again). */
type FetchResult = { ok: boolean; code?: EpgErrorCode; parsed?: number; detail?: string };

export function createEpgService(o: EpgServiceOptions): EpgService {
  let index: EpgPayload | null = null;
  let status: EpgStatus = { state: 'none', playlistId: '', builtAt: 0, channels: 0, programmes: 0, refreshing: false, shortEpg: false, mapped: 0, total: 0 };
  let shortCache: Record<string, { at: number; list: Programme[] | null }> = {};
  let running: EpgJob | null = null;

  /**
   * L: the panel's guide for each of these channels, PER_CHANNEL_PARALLEL at a time, into the
   * builder. Stops when aborted or when free memory falls below the guide floor. ok when any
   * channel had programmes.
   */
  function perChannelGuide(playlistId: string, list: Channel[], builder: EpgBuilder, stopped: () => boolean,
    progress?: (done: number, of: number, kept: number) => void): Promise<FetchResult> {
    const t0 = o.now();
    const table = o.playlists.epgTable;
    // The panel table carries absolute timestamps: only the playlist's shift applies.
    const sh = epgTimeOf(o.playlists.get(playlistId)).shiftMin * 60000;
    let next = 0;
    let finished = 0;
    let withData = 0;
    let failed = 0;
    let kept = 0;
    let lowMemory = false;
    return new Promise<FetchResult>(function (resolve) {
      let running = 0;
      function end(): void {
        o.log.info('epg per-channel', { channels: list.length, withData: withData, failed: failed, programmes: kept, lowMemory: lowMemory, ms: o.now() - t0 });
        resolve(lowMemory && !withData ? { ok: false, code: 'low-memory' } : withData ? { ok: true, parsed: kept } : { ok: false, code: 'network', parsed: 0 });
      }
      function pump(): void {
        const floor = o.limits.minFreeMB || 0;
        if (!lowMemory && floor > 0 && o.memoryMB) {
          const free = o.memoryMB();
          if (free >= 0 && free < floor) {
            lowMemory = true;
            o.log.warn('epg: per-channel guide stopped, device memory low', { freeMB: free, floorMB: floor, done: finished, of: list.length });
          }
        }
        while (running < PER_CHANNEL_PARALLEL && next < list.length && !stopped() && !lowMemory && table) {
          const c = list[next++];
          running++;
          table.call(o.playlists, playlistId, c).then(function (rows) {
            if (rows === null) { failed++; }
            let any = false;
            for (let i = 0; rows && i < rows.length; i++) {
              if (builder.addOwn(c, rows[i].start + sh, rows[i].end + sh, rows[i].title, rows[i].desc || '')) { kept++; any = true; }
            }
            if (any) { withData++; }
          }, function () { failed++; }).then(function () {
            running--;
            finished++;
            if (progress) { progress(finished, list.length, kept); }
            pump();
          });
        }
        if (running === 0) { end(); }
      }
      pump();
    });
  }

  /**
   * O-app: the official Moroccan schedules (Medi 1 TV feed for today and tomorrow, SNRT pages,
   * Chada's weekly template), one download at a time, each dropped after reading. Only these
   * hosts are allowed. ok when any channel got programmes.
   */
  function officialGuide(builder: EpgBuilder, stopped: () => boolean, progress?: (chars: number, kept: number) => void): Promise<FetchResult> {
    const t0 = o.now();
    type Job = { ch: OfficialChannel; url: string; json: boolean; parse: (x: unknown) => OfficialProgramme[] };
    const jobs: Job[] = [];
    for (let i = 0; i < MEDI1_CHANNELS.length; i++) {
      for (let d = 0; d < 2; d++) {
        jobs.push({ ch: MEDI1_CHANNELS[i], url: MEDI1_CHANNELS[i].url + '&date=' + medi1Date(t0, d), json: true, parse: parseMedi1 });
      }
    }
    for (let i = 0; i < SNRT_CHANNELS.length; i++) {
      jobs.push({ ch: SNRT_CHANNELS[i], url: SNRT_CHANNELS[i].url, json: false, parse: function (x) { return parseSnrt(String(x || '')); } });
    }
    jobs.push({ ch: CHADA_CHANNEL, url: CHADA_CHANNEL.url, json: false, parse: function (x) { return parseChada(String(x || ''), t0); } });
    let chars = 0;
    let kept = 0;
    const per: Record<string, number> = {};
    const declared: Record<string, boolean> = {};
    let failed = 0;
    let lowMemory = false;
    let chain: Promise<void> = Promise.resolve();
    for (let j = 0; j < jobs.length; j++) {
      const job = jobs[j];
      chain = chain.then(function (): Promise<void> | undefined {
        if (stopped() || lowMemory) { return undefined; }
        const floor = o.limits.minFreeMB || 0;
        const free = o.memoryMB ? o.memoryMB() : -1;
        if (floor > 0 && free >= 0 && free < floor) { lowMemory = true; return undefined; }
        const h = o.http.request<unknown>({ url: job.url, policy: { kind: 'strict', allowedHosts: OFFICIAL_HOSTS }, responseType: job.json ? 'json' : 'text', timeoutMs: 20000, maxChars: 3000000,
          // "/fr/node/1208" looks like a login path to the URL check; these public pages carry none.
          credentialOrigin: carriesCredentials(job.url) ? originOf(job.url) : undefined });
        return h.result.then(function (r) {
          if (!r.ok) { failed++; return; }
          if (!job.json && typeof r.data === 'string') { chars += r.data.length; }
          const list = job.parse(r.data);
          if (!declared[job.ch.id]) { declared[job.ch.id] = true; builder.addChannel(job.ch.id, job.ch.names); }
          for (let i = 0; i < list.length; i++) {
            if (builder.addProgramme(job.ch.id, list[i].start, list[i].end, list[i].title, list[i].desc)) { kept++; per[job.ch.id] = (per[job.ch.id] || 0) + 1; }
          }
          if (progress) { progress(chars, kept); }
        }, function () { failed++; });
      });
    }
    return chain.then(function (): FetchResult {
      const got: string[] = [];
      for (const k in per) { if (Object.prototype.hasOwnProperty.call(per, k)) { got.push(k + ' ' + per[k]); } }
      o.log.info('epg official', { requests: jobs.length, failed: failed, programmes: kept, lowMemory: lowMemory, channels: got.join(', '), ms: o.now() - t0 });
      return kept ? { ok: true, parsed: kept } : { ok: false, code: lowMemory ? 'low-memory' : 'network', parsed: 0 };
    });
  }

  function setIndex(playlistId: string, p: EpgPayload | null, isXtream: boolean): void {
    index = p;
    let c = 0;
    let n = 0;
    if (p) {
      for (const k in p.ch) {
        if (Object.prototype.hasOwnProperty.call(p.ch, k)) {
          c++;
          n += p.ch[k].length;
        }
      }
    }
    status = {
      state: p ? 'ready' : 'none', playlistId: playlistId, builtAt: p ? p.builtAt : 0,
      channels: c, programmes: n, refreshing: status.playlistId === playlistId ? status.refreshing : false, shortEpg: isXtream,
      mapped: p && p.cov && p.cov.length === 2 ? p.cov[0] : 0, total: p && p.cov && p.cov.length === 2 ? p.cov[1] : 0
    };
  }

  function rowsFor(channel: Channel): EpgRow[] | undefined {
    if (!index) {
      return undefined;
    }
    const k = epgKeyFor(index, channel);
    return k === null ? undefined : index.ch[k];
  }

  /**
   * Downloads and parses one XMLTV URL into the builder (Stage 5.1: plain or gzip).
   * Compression detection, most reliable first:
   *   1. a .gz/.gzip URL path → binary download from the start;
   *   2. a text download whose Content-Type says gzip, or whose first byte is 0x1f (the gzip magic;
   *      never the start of XML) → aborted at once and restarted as a binary download;
   *   3. in binary mode the decoder checks the magic bytes itself: data without them (a .gz URL
   *      served uncompressed, or decoded by the browser because of Content-Encoding) is read as
   *      plain UTF-8.
   * Binary pieces go through the streaming gzip decoder inside the time-sliced consumer, so
   * decompression and parsing share the 16 ms slices and the decompressed guide is never held
   * as a whole. Limits: compressed bytes ≤ maxGzipBytes, decompressed bytes ≤ maxChars.
   */
  function fetchOne(url: string, builder: EpgBuilder, onProgress: ((c: number, p: number) => void) | undefined,
    register: (abort: () => void) => void, binary: boolean, time?: EpgTime): Promise<FetchResult> {
    let parsed = 0;
    let kept = 0;
    let lastReport = 0;
    let notXml = false;
    let restartBinary = false;
    let gzError: GzipErrorCode | null = null;
    let first = true;
    let lowMemory = false;
    let memCheckedAt = 0;
    const decoder = binary ? createByteTextDecoder({ maxOutputBytes: o.limits.maxChars }) : null;
    const parser = createXmltvParser(function (c) {
      builder.addChannel(c.id, c.names);
    }, function (p) {
      if (builder.addProgramme(p.channel, p.start, p.stop, p.title || p.subTitle, p.desc, p.rating)) {
        kept++;
      }
    }, { defaultOffsetMin: o.limits.defaultOffsetMin, localTime: !!time && time.local, shiftMin: time ? time.shiftMin : 0 });
    function feed(text: string): boolean {
      if (!text) {
        return true;
      }
      const floor = o.limits.minFreeMB || 0;
      if (floor > 0 && o.memoryMB && o.now() - memCheckedAt >= 300) {
        memCheckedAt = o.now();
        const free = o.memoryMB();
        if (free >= 0 && free < floor) {
          lowMemory = true;
          o.log.warn('epg: download stopped, device memory low', { freeMB: free, floorMB: floor, chars: parsed });
          h.abort();
          return false;
        }
      }
      parsed += text.length;
      if (!parser.push(text)) {
        notXml = true;
        h.abort();
        return false;
      }
      if (onProgress && parsed - lastReport > 524288) {
        lastReport = parsed;
        onProgress(parsed, kept);
      }
      return true;
    }
    const slicer = createSlicer(function (piece) {
      if (decoder) {
        const text = decoder.push(piece);
        if (decoder.error()) {
          gzError = decoder.error();
          h.abort();
          return false;
        }
        return feed(text);
      }
      if (first) {
        first = false;
        if (startsLikeGzip(piece)) {
          restartBinary = true;
          h.abort();
          return false;
        }
      }
      return feed(piece);
      // EPG-3: 40 ms of parsing per slice (was 16): far fewer yields on large guides; keys still
      // answer within a frame or two.
    }, o.timers, decoder ? { pieceChars: 2048, budgetMs: 40 } : { budgetMs: 40 });
    const h = o.http.stream({
      url: url, policy: { kind: 'userSource' }, credentialOrigin: carriesCredentials(url) ? originOf(url) : undefined,
      maxChars: binary ? (o.limits.maxGzipBytes > 0 ? o.limits.maxGzipBytes : DEFAULT_MAX_GZIP) : o.limits.maxChars, idleTimeoutMs: o.limits.idleTimeoutMs, totalTimeoutMs: o.limits.totalTimeoutMs,
      binary: binary,
      onHeaders: binary ? undefined : function (contentType) {
        if (/gzip/i.test(contentType)) {
          restartBinary = true;
          h.abort();
        }
      },
      onChunk: function (t) { slicer.push(t); }
    });
    register(function () { slicer.cancel(); h.abort(); });
    return h.result.then(function (r): FetchResult | Promise<FetchResult> {
      if (lowMemory) {
        slicer.cancel();
        return { ok: false, code: 'low-memory' };
      }
      if (restartBinary) {
        slicer.cancel();
        return fetchOne(url, builder, onProgress, register, true, time);
      }
      if (gzError) {
        return { ok: false, code: gzError === 'too-large' ? 'too-large' : 'bad-gzip', parsed: kept, detail: gzError };
      }
      if (notXml) {
        return { ok: false, code: 'not-xmltv', parsed: kept };
      }
      if (!r.ok) {
        slicer.cancel();
        const k = r.error.kind;
        if (binary && k === 'parse') {
          return { ok: false, code: 'gzip-unsupported' };
        }
        const code: EpgErrorCode = k === 'timeout' || k === 'http' || k === 'too-large' || k === 'redirect-blocked' || k === 'aborted' || k === 'invalid-url'
          ? k : 'network';
        return { ok: false, code: code, parsed: kept, detail: k === 'http' ? String((r.error as { status?: number }).status || '') : undefined };
      }
      return slicer.drained().then(function (): FetchResult | Promise<FetchResult> {
        if (restartBinary) {
          // The whole (small) body arrived before the first slice saw the gzip magic.
          return fetchOne(url, builder, onProgress, register, true, time);
        }
        if (gzError) {
          return { ok: false, code: gzError === 'too-large' ? 'too-large' : 'bad-gzip', parsed: kept, detail: gzError };
        }
        if (notXml) {
          return { ok: false, code: 'not-xmltv', parsed: kept };
        }
        if (decoder) {
          const tail = decoder.end();
          const e = decoder.error();
          if (e) {
            return { ok: false, code: e === 'too-large' ? 'too-large' : 'bad-gzip', parsed: kept, detail: e };
          }
          if (!feed(tail)) {
            return { ok: false, code: 'not-xmltv' };
          }
        }
        const sum = parser.end();
        return sum.verdict === 'xmltv' ? { ok: true } : { ok: false, code: 'not-xmltv' };
      });
    });
  }

  return {
    load: function (playlistId) {
      const def = o.playlists.get(playlistId);
      // EPG-3: the panel's short EPG also serves M3U playlists from Xtream panels (their channels
      // are stored as Xtream references); other channels simply get no answer.
      const isXtream = !!def;
      shortCache = {};
      index = null;
      status = { state: 'loading', playlistId: playlistId, builtAt: 0, channels: 0, programmes: 0, refreshing: false, shortEpg: isXtream, mapped: 0, total: 0 };
      return o.catalogue.load<EpgPayload>(playlistId, 'epg', isEpgPayload).then(function (r) {
        if (status.playlistId === playlistId) {
          setIndex(playlistId, r.status === 'ok' ? r.data : null, isXtream);
        }
        return status;
      }, function () {
        setIndex(playlistId, null, isXtream);
        return status;
      });
    },

    status: function () { return status; },

    isStale: function () {
      // Stale when missing, older than staleMs, or the stored window ends within 2 hours.
      // EPG-3: a guide built the old way (no country-aware map) is rebuilt once.
      // F: a category hidden when the guide was built is shown again: its channels need a download.
      // Owner 2026-12-02: a guide built with another guide time setting is rebuilt once.
      const timeChanged = !!index && !!status.playlistId && (index.tm || 'auto|0') !== epgTimeKey(epgTimeOf(o.playlists.get(status.playlistId)));
      return !index || timeChanged || o.now() - index.builtAt > o.limits.staleMs || o.now() + 2 * 3600000 > index.to || index.gv !== GUIDE_BUILD_VERSION ||
        (!!o.hiddenOf && !!status.playlistId && !hiddenSubset(index.vh, o.hiddenOf(status.playlistId)));
    },

    syncHidden: function (playlistId, channels) {
      if (!index || !o.hiddenOf || status.playlistId !== playlistId) { return Promise.resolve(false); }
      const hidden = o.hiddenOf(playlistId);
      if (sameHidden(index.vh, hidden) || !hiddenSubset(index.vh, hidden)) { return Promise.resolve(false); }
      const before = status.channels;
      const pruned = prunePayload(index, channels, hidden);
      const def = o.playlists.get(playlistId);
      setIndex(playlistId, pruned, !!def);
      shortCache = {};
      o.log.info('epg trimmed to visible channels', { guideChannels: status.channels, before: before, mapped: status.mapped, of: status.total });
      return o.catalogue.save(playlistId, 'epg', pruned).then(function (s) { return s.ok; }, function () { return false; });
    },

    refresh: function (playlistId, channels, onProgress, categories) {
      if (running) {
        running.abort();
      }
      const t0 = o.now();
      let aborted = false;
      let current: (() => void) | null = null;
      if (status.playlistId === playlistId) {
        status.refreshing = true;
      }
      const countryOf = channelCountryFn(categories);
      const builder = createEpgBuilder(channels, t0 - o.limits.pastHours * 3600000, t0 + o.limits.futureHours * 3600000,
        o.limits.maxPerChannel, o.limits.maxTotal, countryOf, function (cc) { return !hasOwnGuide(cc); });
      const def = o.playlists.get(playlistId);
      // Owner 2026-12-02: the playlist's own guides follow its guide time setting; free guides do not.
      const time = epgTimeOf(def);
      const ownUrl: Record<string, boolean> = {};
      let countries: string[] = [];
      function done(r: Partial<EpgRefreshResult> & { ok: boolean }, sources: number): EpgRefreshResult {
        return { ok: r.ok, code: r.code, sources: sources, channels: r.channels || 0, programmes: r.programmes || 0, ms: o.now() - t0, mapped: r.mapped || 0, countries: countries };
      }
      const result = o.playlists.resolveEpgSources(playlistId).then(function (sources): Promise<EpgRefreshResult> | EpgRefreshResult {
        const urls: string[] = [];
        for (let i = 0; i < sources.length; i++) {
          const s = sources[i];
          if (s.kind === 'xmltv' && urls.indexOf(s.url) < 0) {
            urls.push(s.url);
            ownUrl[s.url] = true;
          }
        }
        if (o.freeGuides && o.freeGuides()) {
          countries = detectCountries(channels, categories, o.preferCountry ? o.preferCountry() : '');
          const free = freeGuideUrls(countries);
          for (let f = 0; f < free.length; f++) { if (urls.indexOf(free[f]) < 0) { urls.push(free[f]); } }
        }
        // EPG-3: a panel's full export (xmltv.php) covers every channel of the panel and is by far
        // the largest download; on a TV with a big playlist it often stops for low memory, and the
        // memory stays low for a while after. It goes last, so the other guides load first.
        // H: with few channels shown (hidden categories) there is room for it, and it is the only
        // guide for countries without a free one: then it goes first, while memory is freest.
        const big: string[] = [];
        const rest: string[] = [];
        for (let b = 0; b < urls.length; b++) { (urls[b].indexOf('/xmltv.php') >= 0 ? big : rest).push(urls[b]); }
        urls.length = 0;
        // L: few Xtream channels shown: the panel guide per channel replaces its full export.
        const own: Channel[] = [];
        if (o.perChannel && def && o.playlists.epgTable && channels.length <= PER_CHANNEL_MAX) {
          for (let c = 0; c < channels.length; c++) {
            const ref = channels[c].streamRef;
            if (ref.kind === 'xtream' && ref.type === 'live') { own.push(channels[c]); }
          }
        }
        const perChannel = own.length > 0;
        const panelFirst = channels.length <= PANEL_FIRST_MAX_CHANNELS;
        if (panelFirst && !perChannel) { for (let b = 0; b < big.length; b++) { urls.push(big[b]); } }
        for (let b = 0; b < rest.length; b++) { urls.push(rest[b]); }
        if (!panelFirst && !perChannel) { for (let b = 0; b < big.length; b++) { urls.push(big[b]); } }
        // O-app: Moroccan channels shown → their official sites (after the provider, before the free guides).
        let official = false;
        if (o.officialGuides) {
          for (let c = 0; c < channels.length && !official; c++) { if (countryOf(channels[c]) === 'ma') { official = true; } }
        }
        if (urls.length === 0 && !perChannel && !official) {
          return done({ ok: false, code: 'no-source' }, 0);
        }
        const lead = (perChannel ? 1 : 0) + (official ? 1 : 0);
        const total = urls.length + lead;
        let chain: Promise<FetchResult[]> = perChannel ? perChannelGuide(playlistId, own, builder, function () { return aborted; }, onProgress ? function (n2: number, of2: number, kept: number) {
          onProgress(0, kept, 1, total, n2, of2);
        } : undefined).then(function (r) {
          builder.nextSource();
          return [r];
        }) : Promise.resolve([]);
        if (official) {
          chain = chain.then(function (acc) {
            if (aborted) { return acc; }
            return officialGuide(builder, function () { return aborted; }, onProgress ? function (chars: number, kept: number) {
              onProgress(chars, kept, perChannel ? 2 : 1, total);
            } : undefined).then(function (r) {
              builder.nextSource();
              return acc.concat([r]);
            });
          });
        }
        for (let j = 0; j < urls.length; j++) {
          const u = urls[j];
          chain = chain.then(function (acc) {
            if (aborted) {
              return acc.concat([{ ok: false, code: 'aborted' }]);
            }
            const ts = o.now();
            const progress = onProgress ? function (c: number, p: number) { onProgress(c, p, j + 1 + lead, total); } : undefined;
            const once = function (): Promise<FetchResult> { return fetchOne(u, builder, progress, function (a) { current = a; }, gzipByName(u), ownUrl[u] ? time : undefined); };
            let retried = false;
            return once().then(function (r): FetchResult | Promise<FetchResult> {
              // C: a download that failed before any guide data was read (refused, cut off, bad
              // start) is tried once more after 3 s; a partly read one is not (no duplicates).
              const again = !r.ok && !aborted && !r.parsed && (r.code === 'bad-gzip' || r.code === 'network' || r.code === 'timeout' || r.code === 'not-xmltv');
              if (!again) { return r; }
              retried = true;
              o.log.info('epg source retry', { n: j + 1, code: r.code, detail: r.detail });
              return new Promise<void>(function (resolve) { o.timers.setTimer(resolve, 3000); }).then(function () {
                return aborted ? r : once();
              });
            }).then(function (r) {
              builder.nextSource();
              // Per source: time and outcome only (the address may carry the login: never logged).
              o.log.info('epg source', { n: j + 1 + lead, of: total, ok: r.ok, code: r.code, detail: r.detail, retried: retried, ms: o.now() - ts, free: u.indexOf('epgshare01') >= 0 });
              return acc.concat([r]);
            });
          });
        }
        return chain.then(function (results): Promise<EpgRefreshResult> | EpgRefreshResult {
          if (aborted) {
            return done({ ok: false, code: 'aborted' }, urls.length);
          }
          let anyOk = false;
          let firstCode: EpgErrorCode | undefined;
          for (let k = 0; k < results.length; k++) {
            if (results[k].ok) { anyOk = true; } else if (!firstCode) { firstCode = results[k].code; }
          }
          // A low-memory stop is what the viewer needs to know about (it says what to do).
          for (let k = 0; k < results.length; k++) { if (results[k].code === 'low-memory') { firstCode = 'low-memory'; } }
          if (!anyOk) {
            return done({ ok: false, code: firstCode || 'network' }, urls.length);
          }
          const built = builder.finish(o.now());
          built.payload.tm = epgTimeKey(time);
          const mapped = guideCoverage(built.payload, channels);
          built.payload.cov = [mapped, channels.length];
          // M: with few channels shown, which ones found no guide (names and tvg-ids only; helps
          // improve the name matching). At most 150, in batches of 30 per log line.
          if (channels.length <= PER_CHANNEL_MAX) {
            const miss: string[] = [];
            for (let q = 0; q < channels.length && miss.length < 150; q++) {
              const c = channels[q];
              if (epgKeyFor(built.payload, c) === null) { miss.push(c.name.substring(0, 60) + (c.epgKey ? ' [' + c.epgKey.substring(0, 40) + ']' : '')); }
            }
            for (let q = 0; q < miss.length; q += 30) {
              o.log.info('epg no guide', { part: q / 30 + 1, names: miss.slice(q, q + 30).join(' | ') });
            }
          }
          if (o.hiddenOf) { built.payload.vh = o.hiddenOf(playlistId).slice(); }
          return o.catalogue.save(playlistId, 'epg', built.payload).then(function (saved): EpgRefreshResult {
            if (!saved.ok) {
              return done({ ok: false, code: 'storage' }, urls.length);
            }
            if (status.playlistId === playlistId) {
              setIndex(playlistId, built.payload, !!def);
              shortCache = {};
            }
            return done({ ok: true, channels: built.channels, programmes: built.programmes, mapped: mapped }, urls.length);
          });
        });
      }).then(function (r) {
        if (running === job) {
          running = null;
        }
        if (status.playlistId === playlistId) {
          status.refreshing = false;
          if (r.ok) { delete status.error; } else { status.error = r.code; }
        }
        o.log.info('epg refresh', { playlist: playlistId, ok: r.ok, code: r.code, sources: r.sources, channels: r.channels, programmes: r.programmes, mapped: r.mapped, of: channels.length, countries: (r.countries || []).join(','), ms: r.ms });
        return r;
      });
      const job: EpgJob = {
        result: result,
        abort: function () {
          aborted = true;
          if (current) {
            current();
          }
        }
      };
      running = job;
      return job;
    },

    nowNext: function (channel) {
      return nowNext(rowsFor(channel), o.now());
    },

    programmes: function (channel, from, to, max) {
      return programmesBetween(rowsFor(channel), from, to, max);
    },

    shortEpg: function (channel) {
      if (!status.shortEpg || !status.playlistId) {
        return Promise.resolve(null);
      }
      const k = 'k' + channel.id;
      const c = shortCache[k];
      if (c && o.now() - c.at < SHORT_TTL) {
        return Promise.resolve(c.list);
      }
      const pid = status.playlistId;
      return o.playlists.shortEpg(pid, channel, 4).then(function (raw) {
        // Absolute timestamps: only the playlist's shift applies.
        const sh = epgTimeOf(o.playlists.get(pid)).shiftMin * 60000;
        const list = raw && sh ? raw.map(function (x) { return { start: x.start + sh, end: x.end + sh, title: x.title, desc: x.desc, rating: x.rating }; }) : raw;
        if (status.playlistId === pid) {
          shortCache[k] = { at: o.now(), list: list };
        }
        return list;
      });
    }
  };
}
