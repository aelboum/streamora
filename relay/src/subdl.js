// SubDL through the relay Worker, next to OpenSubtitles (owner decision 2026-12-04, "bouw het in de
// relay"; docs/SUBDL-AUDIT.md). Same pattern as subs.js: the TV never holds the key (Worker secret
// SUBDL_API_KEY), sends only public identifiers, and every provider call goes through the one gate
// (SubsGate, 5 requests per second in total).
//
//   GET /v1/subs/subdl/search?type=movie|episode&tmdb=<n>&season=<n>&episode=<n>&q=<title>&year=<n>&lang=nl,en&iid=<id>
//   GET /v1/subs/subdl/download?file=<n_id>.<file_id>&iid=<id>
//
// Answers (HTTP 200, JSON):
//   {v:1, sd:{status:true, results:[film], subtitles:[…]}, quota}   search, rebuilt without any key
//   {v:1, format:'srt'|'webvtt', text, quota}                        download, decoded to text
//   {v:1, error:<kind>, retryAt?, quota?}                            refusal or failure
//
// Terms (docs/SUBDL-AUDIT.md): one shared key for a commercial app needs a paid SubDL plan. The owner
// uses this alone for now and takes a plan before other viewers get it. Downloads are anonymous on
// the free plan (300 a day per IP: here the Worker's address); with a paid plan set
// SUBDL_KEYED_DOWNLOAD = "1" so they use the plan's allowance instead.
//
// Limits per UTC day (vars can lower them): searches 1800 (the free key allows 2000 requests),
// downloads 250 in total and 40 per installation; searches 120 per installation per hour. A SubDL 429
// or limit answer stops further calls until the time it gives. Nothing is stored except counters.
import { nextUtcDay, utcDay, subtitleFormatOf, searchFields } from './subs.js';

export const SD_API = 'https://api.subdl.com/api/v1/subtitles';
export const SD_DL = 'https://dl.subdl.com/subtitle/';
export const SD_SEARCH_DAY = 1800;
export const SD_DOWNLOAD_DAY = 250;
export const SD_DOWNLOAD_PER_INSTALL_DAY = 40;
export const SD_SEARCH_PER_INSTALL_HOUR = 120;
export const SD_MAX_ROWS = 30;
export const SD_MAX_BYTES = 2000000;
const SD_MAX_FILES = 60;
const MAX_DAY_ENTRIES = 20000;
const PART_RE = /^[A-Za-z0-9]{4,40}$/;
const LANGS = /^[a-z]{2}$/;

/** Search parameters → SubDL query (without the key). null = bad request. */
export function subdlSearchQuery(sp) {
  const f = searchFields(sp);
  if (!f) { return null; }
  for (let i = 0; i < f.langs.length; i++) { if (!LANGS.test(f.langs[i])) { return null; } }
  const p = [['type', f.type === 'episode' ? 'tv' : 'movie']];
  if (f.tmdb) { p.push(['tmdb_id', f.tmdb]); } else {
    p.push(['film_name', f.q]);
    if (f.year !== null) { p.push(['year', String(f.year)]); }
  }
  if (f.type === 'episode') { p.push(['season_number', String(f.season)], ['episode_number', String(f.episode)]); }
  p.push(['languages', f.langs.join(',').toUpperCase()], ['unpack', '1'], ['subs_per_page', String(SD_MAX_ROWS)]);
  return { qs: p.map(function (kv) { return kv[0] + '=' + encodeURIComponent(kv[1]); }).join('&'), iid: f.iid };
}

/** Download parameters: "<n_id>.<file_id>" and the installation id. */
export function subdlDownloadQuery(sp) {
  const m = /^([A-Za-z0-9]{4,40})\.([A-Za-z0-9]{4,40})$/.exec(sp.get('file') || '');
  const iid = sp.get('iid') || '';
  if (!m || !/^[A-Za-z0-9_-]{22}$/.test(iid)) { return null; }
  return { file: m[1] + '.' + m[2], n: m[1], f: m[2], iid: iid };
}

function str(x, max) { return typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''; }
function num(x) {
  const n = typeof x === 'number' ? x : typeof x === 'string' && /^\d{1,6}(\.\d{1,4})?$/.test(x) ? Number(x) : NaN;
  return isFinite(n) && n >= 0 ? n : null;
}

/** "/subtitle/<n_id>/<file_id>?api_key=…" → "/subtitle/<n_id>/<file_id>" (the key dropped); '' otherwise. */
export function cleanFileUrl(url) {
  const m = /^\/subtitle\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)(\?|$)/.exec(typeof url === 'string' ? url : '');
  return m && PART_RE.test(m[1]) && PART_RE.test(m[2]) ? '/subtitle/' + m[1] + '/' + m[2] : '';
}

/**
 * SubDL's search answer → the same shape, rebuilt from known fields only (no key, no other links).
 * {error} when SubDL refused; an empty answer when it found nothing.
 */
export function compactSubdl(json) {
  if (!json || typeof json !== 'object') { return { error: 'not-json' }; }
  if (json.status !== true) {
    const msg = str(typeof json.error === 'string' ? json.error : typeof json.message === 'string' ? json.message : '', 200);
    if (/not.?found|no.?(subtitle|result|movie|show)|can.?t.?find|could.?not.?find/i.test(msg)) { return { status: true, results: [], subtitles: [] }; }
    return { error: /limit|quota|exceed/i.test(msg) ? 'quota' : /key|auth/i.test(msg) ? 'auth' : 'provider' };
  }
  const r0 = json.results instanceof Array && json.results[0] && typeof json.results[0] === 'object' ? json.results[0] : null;
  const results = r0 ? [{ name: str(r0.name, 120), year: num(r0.year), tmdb_id: num(r0.tmdb_id) }] : [];
  const rows = json.subtitles instanceof Array ? json.subtitles : [];
  const subtitles = [];
  for (let i = 0; i < rows.length && subtitles.length < SD_MAX_ROWS; i++) {
    const r = rows[i];
    if (!r || typeof r !== 'object') { continue; }
    const files = [];
    const uf = r.unpack_files instanceof Array ? r.unpack_files : [];
    for (let j = 0; j < uf.length && files.length < SD_MAX_FILES; j++) {
      const f = uf[j];
      const url = f && typeof f === 'object' ? cleanFileUrl(f.url) : '';
      if (!url) { continue; }
      files.push({ url: url, format: str(f.format, 8).toLowerCase(), season: num(f.season), episode: num(f.episode) });
    }
    subtitles.push({
      release_name: str(r.release_name, 120), language: str(r.language, 8).toUpperCase(), hi: r.hi === true || r.hi === 1, fps: num(r.fps),
      season: num(r.season), episode: num(r.episode), episode_from: num(r.episode_from), episode_end: num(r.episode_end),
      full_season: r.full_season === true, unpack_files: files
    });
  }
  return { status: true, results: results, subtitles: subtitles };
}

const CP1252 = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178
};

/**
 * Subtitle file bytes to text: UTF-16 or UTF-8 by its BOM, UTF-8 when the bytes are valid UTF-8,
 * otherwise Windows-1252 (most older Dutch and English files). SubDL serves files as they were uploaded.
 */
export function decodeSubtitleBytes(b) {
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) {
    const le = b[0] === 0xff;
    const parts = [];
    for (let i = 2; i + 1 < b.length; i += 2) { parts.push(String.fromCharCode(le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1])); }
    return parts.join('');
  }
  const body = b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(body); } catch (e) { /* not UTF-8 */ }
  let out = '';
  for (let i = 0; i < body.length; i += 4096) {
    const chunk = [];
    const end = Math.min(body.length, i + 4096);
    for (let j = i; j < end; j++) { const c = body[j]; chunk.push(c >= 0x80 && c <= 0x9f && CP1252[c] ? CP1252[c] : c); }
    out += String.fromCharCode.apply(null, chunk);
  }
  return out;
}

function limit(env, name, dflt) {
  const n = Number(env[name] || dflt);
  return n > 0 && n <= dflt ? Math.floor(n) : dflt;
}

async function day(gate) {
  const today = utcDay(gate.now());
  let d = await gate.state.storage.get('sd');
  if (!d || d.day !== today) { d = { day: today, srch: 0, dl: 0, dlI: {}, srchI: {} }; }
  return d;
}

function quota(gate, d) {
  return { remaining: Math.max(0, limit(gate.env, 'SUBDL_DAILY_DOWNLOADS', SD_DOWNLOAD_DAY) - d.dl), resetAt: nextUtcDay(gate.now()) };
}

async function freshQuota(gate) { return quota(gate, await day(gate)); }

function retryAfter(gate, res, dflt) {
  const ra = Number(res.headers.get('Retry-After') || '0');
  return gate.now() + Math.max(1, Math.min(86400, ra > 0 ? ra : dflt)) * 1000;
}

/** SubDL says its allowance is used up: no call until the next UTC day. */
function blockDay(gate) { gate.sdBlockedUntil = nextUtcDay(gate.now()); return gate.sdBlockedUntil; }

export async function subdlSearch(gate, q) {
  const refusal = await gate.locked(async function () {
    const now = gate.now();
    const d = await day(gate);
    const hour = Math.floor(now / 3600000);
    const si = d.srchI[q.iid];
    const ni = si && si[0] === hour ? si[1] : 0;
    if (ni >= SD_SEARCH_PER_INSTALL_HOUR || (!si && Object.keys(d.srchI).length >= MAX_DAY_ENTRIES)) {
      return { v: 1, error: 'throttled', retryAt: (hour + 1) * 3600000, quota: quota(gate, d) };
    }
    if (d.srch >= limit(gate.env, 'SUBDL_DAILY_SEARCHES', SD_SEARCH_DAY)) { return { v: 1, error: 'quota', retryAt: nextUtcDay(now), quota: quota(gate, d) }; }
    if ((gate.sdBlockedUntil || 0) > now) { return { v: 1, error: 'rate-limited', retryAt: gate.sdBlockedUntil, quota: quota(gate, d) }; }
    d.srch++;
    d.srchI[q.iid] = [hour, ni + 1];
    await gate.state.storage.put('sd', d);
    return null;
  });
  if (refusal) { return refusal; }
  let res;
  try {
    res = await gate.upstream(SD_API + '?' + q.qs + '&api_key=' + encodeURIComponent(gate.env.SUBDL_API_KEY), { method: 'GET', headers: { 'Accept': 'application/json' } });
  } catch (e) {
    return { v: 1, error: 'provider', detail: 'throw', quota: await freshQuota(gate) };
  }
  if (res.status === 429) { gate.sdBlockedUntil = retryAfter(gate, res, 60); return { v: 1, error: 'rate-limited', retryAt: gate.sdBlockedUntil, quota: await freshQuota(gate) }; }
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  if (res.status === 401 || res.status === 403) { return { v: 1, error: 'auth', detail: 'http-' + res.status, quota: await freshQuota(gate) }; }
  const sd = compactSubdl(json);
  if (sd.error === 'quota') { return { v: 1, error: 'quota', retryAt: blockDay(gate), quota: await freshQuota(gate) }; }
  if (sd.error === 'auth') { return { v: 1, error: 'auth', quota: await freshQuota(gate) }; }
  if (sd.error) { return { v: 1, error: 'provider', detail: res.status === 200 ? sd.error : 'http-' + res.status, quota: await freshQuota(gate) }; }
  return { v: 1, sd: sd, quota: await freshQuota(gate) };
}

export async function subdlDownload(gate, q) {
  const st = gate.state.storage;
  const step = await gate.locked(async function () {
    const now = gate.now();
    const d = await day(gate);
    const qt = quota(gate, d);
    if (qt.remaining <= 0) { return { out: { v: 1, error: 'quota', retryAt: qt.resetAt, quota: qt } }; }
    const n = Object.prototype.hasOwnProperty.call(d.dlI, q.iid) ? d.dlI[q.iid] : 0;
    if (n >= SD_DOWNLOAD_PER_INSTALL_DAY || (!n && Object.keys(d.dlI).length >= MAX_DAY_ENTRIES)) {
      return { out: { v: 1, error: 'viewer-limit', retryAt: nextUtcDay(now), quota: qt } };
    }
    if ((gate.sdBlockedUntil || 0) > now) { return { out: { v: 1, error: 'rate-limited', retryAt: gate.sdBlockedUntil, quota: qt } }; }
    d.dl++;
    d.dlI[q.iid] = n + 1;
    await st.put('sd', d);
    return { day: d.day };
  });
  if (step.out) { return step.out; }
  const refund = function () {
    return gate.locked(async function () {
      const d = await day(gate);
      if (d.day !== step.day) { return; }
      if (d.dl > 0) { d.dl--; }
      if (d.dlI[q.iid] > 0) { d.dlI[q.iid]--; }
      await st.put('sd', d);
    });
  };
  const keyed = gate.env.SUBDL_KEYED_DOWNLOAD === '1' ? '?api_key=' + encodeURIComponent(gate.env.SUBDL_API_KEY) : '';
  let res;
  try {
    res = await gate.upstream(SD_DL + q.n + '/' + q.f + keyed, { method: 'GET' });
  } catch (e) {
    return { v: 1, error: 'transfer', quota: await freshQuota(gate) };
  }
  if (res.status === 429) {
    await refund();
    gate.sdBlockedUntil = retryAfter(gate, res, 3600);
    return { v: 1, error: 'quota', retryAt: gate.sdBlockedUntil, quota: await freshQuota(gate) };
  }
  if (res.status === 404 || res.status === 410) { await refund(); return { v: 1, error: 'not-found', quota: await freshQuota(gate) }; }
  if (res.status === 401 || res.status === 403) { await refund(); return { v: 1, error: 'auth', quota: await freshQuota(gate) }; }
  if (res.status !== 200) { return { v: 1, error: 'transfer', quota: await freshQuota(gate) }; }
  const len = Number(res.headers.get('Content-Length') || '0');
  if (len > SD_MAX_BYTES) { return { v: 1, error: 'invalid', quota: await freshQuota(gate) }; }
  let bytes;
  try { bytes = new Uint8Array(await res.arrayBuffer()); } catch (e) { return { v: 1, error: 'transfer', quota: await freshQuota(gate) }; }
  // A ZIP (PK) instead of the single file, or too big: not a subtitle the TV can use.
  if (bytes.length > SD_MAX_BYTES || (bytes[0] === 0x50 && bytes[1] === 0x4b)) { return { v: 1, error: 'invalid', quota: await freshQuota(gate) }; }
  const text = decodeSubtitleBytes(bytes).replace(/^﻿/, '');
  const format = subtitleFormatOf(text);
  if (!format) { return { v: 1, error: 'invalid', quota: await freshQuota(gate) }; }
  return { v: 1, format: format, text: text, quota: await freshQuota(gate) };
}
