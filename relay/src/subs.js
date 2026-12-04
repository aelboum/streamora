// Universal Subtitle Engine, S3: OpenSubtitles through the relay Worker
// (docs/UNIVERSAL-SUBTITLE-ENGINE-IMPLEMENTATION.md, owner decisions 10–17 and the S3 approval).
//
// The TV never talks to OpenSubtitles and never holds the API key (Worker secret
// OPENSUBTITLES_API_KEY). It sends only public identifiers (TMDB id, season, episode, or a title and
// year), languages and an anonymous installation id. IPTV URLs and credentials never reach here.
//
//   GET /v1/subs/search?type=movie|episode&tmdb=<n>&season=<n>&episode=<n>&q=<title>&year=<n>&lang=en,nl&iid=<id>
//   GET /v1/subs/download?file=<file_id>&iid=<id>
//   GET /v1/subs/subdl/search, /v1/subs/subdl/download   SubDL, same pattern (see subdl.js)
//
// Every answer is JSON with HTTP 200, so the TV can read the reason of a refusal:
//   {v:1, rows:[…], quota}                       search
//   {v:1, format:'srt'|'webvtt', text, quota}    download
//   {v:1, error:<kind>, retryAt?, quota?}        refusal or failure
// Only a bad request (400 / 405) or a missing route uses another status.
//
// All provider calls go through ONE Durable Object (SubsGate, name 'global'):
//   - at most 5 provider requests per second in total (one every 200 ms);
//   - one global download allowance per UTC day (100 by default; OpenSubtitles renews at 23:59:59
//     UTC), plus per-installation and per-IP shares so one viewer cannot use it all;
//   - a provider 429 or quota answer blocks further calls until the time it gives; never retried;
//   - a download is counted BEFORE the provider is asked (no overshoot with parallel requests) and
//     handed back only when the provider clearly refused it;
//   - duplicate protection: the same installation asking for the same file again (a retry after a
//     lost answer) reuses the download link for an hour instead of spending another download, and
//     identical requests in flight share one provider call.
// Nothing is stored except counters and those short-lived links: no subtitle text, no search
// answers, no IP addresses (only a salted daily hash). Nothing is shared between installations.

import { subdlSearchQuery, subdlDownloadQuery, subdlSearch, subdlDownload } from './subdl.js';

export const OS_API = 'https://api.opensubtitles.com/api/v1';
export const DEFAULT_UA = 'EliteStream v0.3.5';
/** Downloads per UTC day for all viewers together (verified free allowance, owner decisions 11/12). */
export const DAILY_LIMIT = 100;
/** Per-viewer shares of the global allowance per UTC day (2026-12-01: 10/20 ran out while trying several subtitles). */
export const PER_INSTALL_DAY = 20;
export const PER_IP_DAY = 40;
/** Searches per hour per address and per installation (2026-11-30: 60 per address blocked a household). */
export const SEARCH_PER_IP_HOUR = 600;
export const SEARCH_PER_INSTALL_HOUR = 120;
/** 5 provider requests per second, globally. */
export const MIN_GAP_MS = 200;
/** A download link is reused for a retry by the same installation for this long (expiry unverified). */
export const LINK_TTL_MS = 60 * 60000;
export const MAX_LINKS = 300;
export const MAX_FILE_CHARS = 2000000;
export const MAX_ROWS = 40;
export const UPSTREAM_TIMEOUT_MS = 12000;
/** Per-day maps are capped so the state stays small; beyond it a newcomer is refused. */
export const MAX_DAY_ENTRIES = 20000;

const IID_RE = /^[A-Za-z0-9_-]{22}$/;
const LANG_RE = /^[a-z]{2}(-[a-z]{2})?$/;
const TITLE_RE = /^[\p{L}\p{M}\p{N} .,'&:!?()-]+$/u;
const DIGITS_RE = /^\d{1,9}$/;

export const SUBS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '600'
};

function reply(status, obj) {
  return new Response(JSON.stringify(obj), { status: status, headers: SUBS_HEADERS });
}

/** Start of the next UTC day (epoch ms): when the daily allowance renews. */
export function nextUtcDay(now) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function intIn(s, min, max) {
  if (s === null || s === undefined || s === '' || !/^\d{1,4}$/.test(s)) { return null; }
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

/**
 * Validates the TV's search parameters and builds the provider query (keys sorted, lower case, as
 * OpenSubtitles asks). null = bad request. Only these fields reach the provider.
 */
export function subsSearchQuery(sp) {
  const f = searchFields(sp);
  if (!f) { return null; }
  const p = [];
  if (f.hash) { p.push(['moviehash', f.hash]); }
  if (f.tmdb) {
    if (f.type === 'movie') { p.push(['tmdb_id', f.tmdb]); } else { p.push(['parent_tmdb_id', f.tmdb], ['season_number', String(f.season)], ['episode_number', String(f.episode)]); }
  } else {
    p.push(['query', f.q.toLowerCase()]);
    if (f.year !== null) { p.push(['year', String(f.year)]); }
    if (f.type === 'episode') { p.push(['season_number', String(f.season)], ['episode_number', String(f.episode)]); }
  }
  p.push(['languages', f.langs.join(',')], ['type', f.type]);
  p.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
  const qs = p.map(function (kv) { return kv[0] + '=' + encodeURIComponent(kv[1]); }).join('&');
  return { qs: qs, iid: f.iid, by: f.tmdb ? 'id' : 'query' };
}

/**
 * The TV's search parameters, validated (shared by every source the relay serves). null = bad
 * request. Languages lower case, sorted, at most 3.
 */
export function searchFields(sp) {
  const type = sp.get('type');
  if (type !== 'movie' && type !== 'episode') { return null; }
  const iid = sp.get('iid') || '';
  if (!IID_RE.test(iid)) { return null; }
  const tmdb = sp.get('tmdb') || '';
  if (tmdb && (!DIGITS_RE.test(tmdb) || Number(tmdb) === 0)) { return null; }
  const q = (sp.get('q') || '').replace(/\s+/g, ' ').trim();
  if (q && (q.length > 100 || !TITLE_RE.test(q))) { return null; }
  if (!tmdb && !q) { return null; }
  const yearRaw = sp.get('year');
  const year = yearRaw ? intIn(yearRaw, 1900, 2100) : null;
  if (yearRaw && year === null) { return null; }
  let season = null;
  let episode = null;
  if (type === 'episode') {
    season = intIn(sp.get('season'), 0, 999);
    episode = intIn(sp.get('episode'), 1, 9999);
    if (season === null || episode === null) { return null; }
  }
  const langs = [];
  const raw = (sp.get('lang') || '').toLowerCase().split(',');
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i].trim();
    if (!l) { continue; }
    if (!LANG_RE.test(l)) { return null; }
    if (langs.indexOf(l) < 0) { langs.push(l); }
  }
  if (!langs.length || langs.length > 3) { return null; }
  langs.sort();
  // File fingerprint (OpenSubtitles movie hash, 16 hex digits), computed on the TV. Optional.
  const hash = (sp.get('hash') || '').toLowerCase();
  if (hash && !/^[0-9a-f]{16}$/.test(hash)) { return null; }
  return { type: type, iid: iid, tmdb: tmdb, q: q, year: year, season: season, episode: episode, langs: langs, hash: hash };
}

/** Download parameters: a numeric file id and the installation id. */
export function subsDownloadQuery(sp) {
  const file = sp.get('file') || '';
  const iid = sp.get('iid') || '';
  if (!DIGITS_RE.test(file) || Number(file) === 0 || !IID_RE.test(iid)) { return null; }
  return { file: Number(file), iid: iid };
}

function str(x, max) { return typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''; }

function posInt(x) { return typeof x === 'number' && x > 0 && x < 1e10 && Math.floor(x) === x ? x : null; }

/** The film a result belongs to: title, year, TMDB id; for episodes the series title / id and S/E. */
export function featureOf(f) {
  if (!f || typeof f !== 'object') { return null; }
  const ep = f.feature_type === 'Episode';
  return {
    title: str(ep ? f.parent_title : f.title, 120),
    year: posInt(f.year),
    tmdb: posInt(ep ? f.parent_tmdb_id : f.tmdb_id),
    season: ep ? posInt(f.season_number) : null,
    episode: ep ? posInt(f.episode_number) : null
  };
}

/** Provider search answer → compact rows. Multi-part (CD1/CD2) subtitles are left out. */
export function compactSearch(json) {
  const rows = [];
  const data = json && Array.isArray(json.data) ? json.data : [];
  for (let i = 0; i < data.length && rows.length < MAX_ROWS; i++) {
    const a = data[i] && data[i].attributes;
    if (!a || typeof a !== 'object') { continue; }
    const files = Array.isArray(a.files) ? a.files : [];
    if (files.length !== 1 || (a.nb_cd && a.nb_cd > 1)) { continue; }
    const id = files[0] && files[0].file_id;
    if (typeof id !== 'number' || !(id > 0) || Math.floor(id) !== id) { continue; }
    const lang = str(a.language, 8).toLowerCase();
    if (!LANG_RE.test(lang)) { continue; }
    rows.push({
      id: id,
      lang: lang,
      hi: a.hearing_impaired === true,
      forced: a.foreign_parts_only === true,
      fps: typeof a.fps === 'number' && a.fps > 0 && a.fps < 200 ? a.fps : null,
      release: str(a.release, 120),
      dl: typeof a.download_count === 'number' && a.download_count > 0 ? Math.floor(a.download_count) : 0,
      trusted: a.from_trusted === true,
      ai: a.ai_translated === true || a.machine_translated === true,
      // build 2: exact file match, and the film the subtitle belongs to (so the TV can drop other films).
      hash: a.moviehash_match === true,
      film: featureOf(a.feature_details)
    });
  }
  return rows;
}

/** 'srt' | 'webvtt' when the text is a readable subtitle file, else null (HTML, binary, empty). */
export function subtitleFormatOf(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_FILE_CHARS) { return null; }
  const head = text.replace(/^﻿/, '').slice(0, 4000);
  if (/^\s*<(!doctype|html|\?xml)/i.test(head)) { return null; }
  if (/\u0000/.test(head)) { return null; }
  if (/^WEBVTT(?:[ \t].*)?(?:\r?\n|\r|$)/.test(head)) { return 'webvtt'; }
  if (/\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}[ \t]*-->[ \t]*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(head)) { return 'srt'; }
  return null;
}

/** Edge route: validates and hands the request to the global gate. */
export async function subsRoute(request, url, env) {
  if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: SUBS_HEADERS }); }
  if (request.method !== 'GET') { return reply(405, { v: 1, error: 'method' }); }
  const path = url.pathname;
  const op = path === '/v1/subs/search' ? 'search' : path === '/v1/subs/download' ? 'download'
    : path === '/v1/subs/subdl/search' ? 'subdl-search' : path === '/v1/subs/subdl/download' ? 'subdl-download' : '';
  if (!op) { return reply(404, { v: 1, error: 'not-found' }); }
  const sp = url.searchParams;
  const q = op === 'search' ? subsSearchQuery(sp) : op === 'download' ? subsDownloadQuery(sp) : op === 'subdl-search' ? subdlSearchQuery(sp) : subdlDownloadQuery(sp);
  if (!q) { return reply(400, { v: 1, error: 'bad-request' }); }
  const key = op.indexOf('subdl-') === 0 ? env && env.SUBDL_API_KEY : env && env.OPENSUBTITLES_API_KEY;
  if (!key || !env.SUBS) { return reply(200, { v: 1, error: 'unavailable' }); }
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const stub = env.SUBS.get(env.SUBS.idFromName('global'));
  return stub.fetch('https://subs.internal/' + op, { method: 'POST', headers: { 'x-ip': ip }, body: JSON.stringify(q) });
}

async function ipHash(ip, salt) {
  const data = new TextEncoder().encode(salt + '|' + ip);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  let s = '';
  for (let i = 0; i < 8; i++) { s += (d[i] < 16 ? '0' : '') + d[i].toString(16); }
  return s;
}

function randomSalt() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  let s = '';
  for (let i = 0; i < b.length; i++) { s += (b[i] < 16 ? '0' : '') + b[i].toString(16); }
  return s;
}

/** Short reason for a failed provider call (error type only; never a URL, header or key). */
function failure(e) {
  const name = e && typeof e.name === 'string' ? e.name : 'Error';
  return 'throw-' + name.replace(/[^A-Za-z]/g, '').slice(0, 30);
}

function count(map, key) { return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 0; }

/**
 * The single gate in front of OpenSubtitles. Storage:
 *   d     = { day, used, inst:{iid:n}, ip:{hash:n}, srch:{hash:[hour, n]}, srchI:{iid:[hour, n]},
 *             files:{fileId:1} (files counted today), salt, prov:{remaining, resetAt}|null }
 *   links = { '<iid>:<file>': { link, at } }   download links only, never the subtitle text
 * Every read-modify-write of either runs under locked(): handlers interleave at each await.
 */
export class SubsGate {
  constructor(state, env) {
    this.state = state;
    this.env = env || {};
    // The runtime's fetch must not be called as a method of this object ("Illegal invocation" in
    // Workers): wrap it. Found in the first production check (2026-11-30).
    this.fetcher = this.env.SUBS_FETCH || function (url, init) { return fetch(url, init); };
    this.now = this.env.SUBS_NOW || Date.now;
    this.sleep = this.env.SUBS_SLEEP || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    this.nextAt = 0;
    this.blockedUntil = 0;
    this.inflight = new Map();
    this.chain = Promise.resolve();
  }

  limit() {
    const n = Number(this.env.OPENSUBTITLES_DAILY_LIMIT || DAILY_LIMIT);
    return n > 0 && n <= DAILY_LIMIT ? Math.floor(n) : DAILY_LIMIT;
  }

  headers() {
    return {
      'Api-Key': this.env.OPENSUBTITLES_API_KEY,
      'User-Agent': this.env.OPENSUBTITLES_USER_AGENT || DEFAULT_UA,
      'Accept': 'application/json'
    };
  }

  /** Runs fn alone: counter and link updates never interleave. */
  locked(fn) {
    const run = this.chain.then(fn);
    this.chain = run.then(function () {}, function () {});
    return run;
  }

  async day() {
    const today = utcDay(this.now());
    let d = await this.state.storage.get('d');
    if (!d || d.day !== today) { d = { day: today, used: 0, inst: {}, ip: {}, srch: {}, salt: randomSalt(), prov: null }; }
    return d;
  }

  quota(d) {
    const now = this.now();
    let remaining = Math.max(0, this.limit() - d.used);
    let resetAt = nextUtcDay(now);
    if (d.prov && d.prov.resetAt > now && typeof d.prov.remaining === 'number') {
      remaining = Math.min(remaining, Math.max(0, d.prov.remaining));
      if (d.prov.remaining <= 0) { resetAt = d.prov.resetAt; }
    }
    return { remaining: remaining, resetAt: resetAt };
  }

  async freshQuota() {
    return this.quota(await this.day());
  }

  /** Waits for this request's slot: one provider request every MIN_GAP_MS in total. */
  async slot() {
    const now = this.now();
    const at = Math.max(now, this.nextAt);
    this.nextAt = at + MIN_GAP_MS;
    if (at > now) { await this.sleep(at - now); }
  }

  async upstream(url, init) {
    await this.slot();
    let timer = null;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (ctl) { timer = setTimeout(function () { ctl.abort(); }, UPSTREAM_TIMEOUT_MS); }
    try {
      return await this.fetcher(url, Object.assign({}, init, ctl ? { signal: ctl.signal } : {}));
    } finally {
      if (timer) { clearTimeout(timer); }
    }
  }

  /** A provider 429: no provider call until the time it gives (at least 1 s, at most 1 h). */
  rateLimited(res) {
    const ra = Number(res.headers.get('Retry-After') || res.headers.get('ratelimit-reset') || '1');
    this.blockedUntil = this.now() + Math.max(1, Math.min(3600, ra > 0 ? ra : 1)) * 1000;
    return { v: 1, error: 'rate-limited', retryAt: this.blockedUntil };
  }

  async fetch(request) {
    const op = new URL(request.url).pathname.slice(1);
    let q = null;
    try { q = JSON.parse(await request.text()); } catch (e) { q = null; }
    if (!q) { return reply(400, { v: 1, error: 'bad-request' }); }
    const ip = request.headers.get('x-ip') || '';
    if (op === 'search') { return reply(200, await this.search(q, ip)); }
    if (op === 'subdl-search') { return reply(200, await subdlSearch(this, q)); }
    if (op === 'subdl-download') {
      const key = 'sd:' + q.iid + ':' + q.file;
      let p = this.inflight.get(key);
      if (!p) {
        const self = this;
        p = subdlDownload(this, q).finally(function () { self.inflight.delete(key); });
        this.inflight.set(key, p);
      }
      return reply(200, await p);
    }
    if (op === 'download') {
      const key = q.iid + ':' + q.file;
      // Identical requests in flight share one provider call (a double press, a quick retry).
      let p = this.inflight.get(key);
      if (!p) {
        const self = this;
        p = this.download(q, ip).finally(function () { self.inflight.delete(key); });
        this.inflight.set(key, p);
      }
      return reply(200, await p);
    }
    return reply(404, { v: 1, error: 'not-found' });
  }

  async search(q, ip) {
    const self = this;
    const st = this.state.storage;
    // Throttle check and count, atomically.
    const refusal = await this.locked(async function () {
      const now = self.now();
      const d = await self.day();
      const h = await ipHash(ip, d.salt);
      const hour = Math.floor(now / 3600000);
      // Per address (a household or a provider's shared address) and per installation, per hour.
      // Searches never use the download allowance; the global 5 requests/s is enforced in upstream().
      if (!d.srchI) { d.srchI = {}; }
      const s = d.srch[h];
      const n = s && s[0] === hour ? s[1] : 0;
      const si = d.srchI[q.iid];
      const ni = si && si[0] === hour ? si[1] : 0;
      if (n >= SEARCH_PER_IP_HOUR || ni >= SEARCH_PER_INSTALL_HOUR) { return { v: 1, error: 'throttled', retryAt: (hour + 1) * 3600000, quota: self.quota(d) }; }
      if ((!s && Object.keys(d.srch).length >= MAX_DAY_ENTRIES) || (!si && Object.keys(d.srchI).length >= MAX_DAY_ENTRIES)) {
        return { v: 1, error: 'throttled', retryAt: nextUtcDay(now), quota: self.quota(d) };
      }
      if (self.blockedUntil > now) { return { v: 1, error: 'rate-limited', retryAt: self.blockedUntil, quota: self.quota(d) }; }
      d.srch[h] = [hour, n + 1];
      d.srchI[q.iid] = [hour, ni + 1];
      await st.put('d', d);
      return null;
    });
    if (refusal) { return refusal; }
    let res;
    try {
      res = await this.upstream(OS_API + '/subtitles?' + q.qs, { method: 'GET', headers: this.headers() });
    } catch (e) {
      return { v: 1, error: 'provider', detail: failure(e), quota: await this.freshQuota() };
    }
    if (res.status === 429) { return Object.assign(this.rateLimited(res), { quota: await this.freshQuota() }); }
    if (res.status === 401 || res.status === 403) { return { v: 1, error: 'auth', detail: 'http-' + res.status, quota: await this.freshQuota() }; }
    if (res.status !== 200) { return { v: 1, error: 'provider', detail: 'http-' + res.status, quota: await this.freshQuota() }; }
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    if (!json) { return { v: 1, error: 'provider', detail: 'not-json', quota: await this.freshQuota() }; }
    return { v: 1, by: q.by, rows: compactSearch(json), quota: await this.freshQuota() };
  }

  async loadLinks() {
    const now = this.now();
    const links = (await this.state.storage.get('links')) || {};
    const keys = Object.keys(links);
    for (let i = 0; i < keys.length; i++) { if (now - links[keys[i]].at > LINK_TTL_MS) { delete links[keys[i]]; } }
    return links;
  }

  async saveLinks(links) {
    const keys = Object.keys(links);
    if (keys.length > MAX_LINKS) {
      keys.sort(function (a, b) { return links[a].at - links[b].at; });
      for (let i = 0; i < keys.length - MAX_LINKS; i++) { delete links[keys[i]]; }
    }
    await this.state.storage.put('links', links);
  }

  async download(q, ip) {
    const self = this;
    const st = this.state.storage;
    const key = q.iid + ':' + q.file;
    // Step 1 (atomic): reuse a recent link of this installation, or check every limit and count the
    // download before the provider is asked.
    const step = await this.locked(async function () {
      const now = self.now();
      const links = await self.loadLinks();
      if (links[key]) { return { link: links[key].link }; }
      const d = await self.day();
      if (!d.files) { d.files = {}; }
      const quota = self.quota(d);
      // OpenSubtitles does not count the same file twice in its day (verified 2026-11-30), so neither
      // does the global counter: a file already counted today costs nothing more. Each installation
      // still gets its own copy (nothing is shared or stored) and its per-viewer shares still apply.
      const repeat = d.files[q.file] === 1;
      const provBlocked = !!(d.prov && d.prov.remaining <= 0 && d.prov.resetAt > now);
      if (provBlocked || (!repeat && quota.remaining <= 0)) { return { out: { v: 1, error: 'quota', retryAt: quota.resetAt, quota: quota } }; }
      const h = await ipHash(ip, d.salt);
      if (count(d.inst, q.iid) >= PER_INSTALL_DAY || count(d.ip, h) >= PER_IP_DAY ||
        (!count(d.inst, q.iid) && Object.keys(d.inst).length >= MAX_DAY_ENTRIES) || (!count(d.ip, h) && Object.keys(d.ip).length >= MAX_DAY_ENTRIES)) {
        return { out: { v: 1, error: 'viewer-limit', retryAt: nextUtcDay(now), quota: quota } };
      }
      if (self.blockedUntil > now) { return { out: { v: 1, error: 'rate-limited', retryAt: self.blockedUntil, quota: quota } }; }
      let counted = false;
      if (!repeat) {
        d.used++;
        counted = true;
        if (Object.keys(d.files).length < MAX_DAY_ENTRIES) { d.files[q.file] = 1; }
      }
      d.inst[q.iid] = count(d.inst, q.iid) + 1;
      d.ip[h] = count(d.ip, h) + 1;
      await st.put('d', d);
      return { hash: h, day: d.day, counted: counted };
    });
    if (step.out) { return step.out; }
    let link = step.link || '';
    if (!link) {
      const refund = function () {
        return self.locked(async function () {
          const d = await self.day();
          if (d.day !== step.day) { return; }
          if (step.counted) {
            if (d.used > 0) { d.used--; }
            if (d.files) { delete d.files[q.file]; }
          }
          if (count(d.inst, q.iid) > 0) { d.inst[q.iid]--; }
          if (count(d.ip, step.hash) > 0) { d.ip[step.hash]--; }
          await st.put('d', d);
        });
      };
      let res;
      try {
        res = await this.upstream(OS_API + '/download', {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/json' }, this.headers()),
          body: JSON.stringify({ file_id: q.file, sub_format: 'srt' })
        });
      } catch (e) {
        // No answer: the provider may have counted it, so it stays counted (never over the limit).
        return { v: 1, error: 'provider', quota: await this.freshQuota() };
      }
      let j = null;
      try { j = await res.json(); } catch (e) { j = null; }
      if (res.status === 429) {
        await refund();
        return Object.assign(this.rateLimited(res), { quota: await this.freshQuota() });
      }
      if (res.status === 406 || (j && typeof j.remaining === 'number' && j.remaining < 0)) {
        // The provider's own allowance is used up: blocked until it says it renews.
        await refund();
        const resetAt = await this.locked(async function () {
          const now = self.now();
          const d = await self.day();
          const reset = j ? Date.parse(j.reset_time_utc) : NaN;
          d.prov = { remaining: 0, resetAt: reset > now ? reset : nextUtcDay(now) };
          await st.put('d', d);
          return d.prov.resetAt;
        });
        return { v: 1, error: 'quota', retryAt: resetAt, quota: await this.freshQuota() };
      }
      if (res.status === 401 || res.status === 403) { await refund(); return { v: 1, error: 'auth', quota: await this.freshQuota() }; }
      if (res.status === 404 || res.status === 400) { await refund(); return { v: 1, error: 'not-found', quota: await this.freshQuota() }; }
      // 5xx or an unreadable answer: the provider may have counted it, so it stays counted.
      if (res.status !== 200 || !j) { return { v: 1, error: 'provider', quota: await this.freshQuota() }; }
      let u = null;
      try { u = new URL(j.link); } catch (e) { u = null; }
      // Only the provider's own https hosts are fetched (never an open proxy).
      const okLink = !!u && u.protocol === 'https:' && (u.hostname === 'opensubtitles.com' || /\.opensubtitles\.com$/.test(u.hostname));
      await this.locked(async function () {
        const now = self.now();
        if (typeof j.remaining === 'number') {
          const d = await self.day();
          const reset = Date.parse(j.reset_time_utc);
          d.prov = { remaining: j.remaining, resetAt: reset > now ? reset : nextUtcDay(now) };
          await st.put('d', d);
        }
        if (okLink) {
          const links = await self.loadLinks();
          links[key] = { link: u.href, at: now };
          await self.saveLinks(links);
        }
      });
      if (!okLink) { return { v: 1, error: 'provider', quota: await this.freshQuota() }; }
      link = u.href;
    }
    return this.transfer(key, link);
  }

  /** Fetches the file behind a download link; no download is counted here. */
  async transfer(key, link) {
    const self = this;
    let res;
    try {
      res = await this.upstream(link, { method: 'GET', headers: { 'User-Agent': this.env.OPENSUBTITLES_USER_AGENT || DEFAULT_UA } });
    } catch (e) {
      return { v: 1, error: 'transfer', quota: await this.freshQuota() };
    }
    if (res.status === 429) { return Object.assign(this.rateLimited(res), { quota: await this.freshQuota() }); }
    if (res.status === 404 || res.status === 410 || res.status === 403) {
      // The link no longer works: forget it. A new request then counts as a new download.
      await this.locked(async function () {
        const links = await self.loadLinks();
        delete links[key];
        await self.saveLinks(links);
      });
      return { v: 1, error: 'expired', quota: await this.freshQuota() };
    }
    if (res.status !== 200) { return { v: 1, error: 'transfer', quota: await this.freshQuota() }; }
    const len = Number(res.headers.get('Content-Length') || '0');
    if (len > MAX_FILE_CHARS * 4) { return { v: 1, error: 'invalid', quota: await this.freshQuota() }; }
    let text = '';
    try { text = await res.text(); } catch (e) { return { v: 1, error: 'transfer', quota: await this.freshQuota() }; }
    const format = subtitleFormatOf(text);
    if (!format) { return { v: 1, error: 'invalid', quota: await this.freshQuota() }; }
    return { v: 1, format: format, text: text.replace(/^﻿/, ''), quota: await this.freshQuota() };
  }
}
