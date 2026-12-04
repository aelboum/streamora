// Subtitle translation for the TV: POST /v1/translate → the owner's model server.
//
// Body:   {v:1, from:'en', to:'nl', iid:'<installation id>', lines:[{i, t}, …]}
// Answer: {v:1, model, lines:[{i, t}, …]} or {v:1, error:'off'|'limit'|'busy'|'upstream', retryAt?} (HTTP 200).
// Bad requests use 400 / 405 / 413. The installation id is not a login, so every limit below also
// counts per address and in total. Nothing is stored except counters: no text, no IP addresses (a
// salted daily hash only).
//
// Off unless TRANSLATE_URL and the secrets TRANSLATE_TOKEN, ACCESS_CLIENT_ID and ACCESS_CLIENT_SECRET
// are all set. TRANSLATE_URL is the https origin of the Cloudflare Tunnel (behind Access).
import { nextUtcDay, utcDay } from './subs.js';

export const MAX_LINES = 240;
export const MAX_LINE_CHARS = 1000;
export const MAX_CHARS = 20000;
export const MAX_BODY_BYTES = 120000;
export const LINES_INSTALL_DAY = 10000;
export const LINES_IP_DAY = 20000;
export const LINES_DAY = 100000;
/** The model server handles one batch at a time; more than this at once is refused, not queued. */
export const MAX_ACTIVE = 4;
export const MAX_ENTRIES = 20000;
export const TIMEOUT_MS = 80000;

const IID_RE = /^[A-Za-z0-9_-]{22}$/;
const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', 'Strict-Transport-Security': 'max-age=31536000', 'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600'
};
function reply(status, obj) { return new Response(JSON.stringify(obj), { status: status, headers: HEADERS }); }

/** The request without anything unknown in it; null = bad request. */
export function cleanRequest(o) {
  if (!o || typeof o !== 'object' || o.v !== 1 || o.from !== 'en' || o.to !== 'nl' || typeof o.iid !== 'string' || !IID_RE.test(o.iid)) { return null; }
  if (!Array.isArray(o.lines) || !o.lines.length || o.lines.length > MAX_LINES) { return null; }
  let chars = 0;
  let last = -1;
  const lines = [];
  for (const l of o.lines) {
    if (!l || typeof l !== 'object' || !Number.isInteger(l.i) || l.i <= last || l.i > 100000 || typeof l.t !== 'string' || l.t.length > MAX_LINE_CHARS) { return null; }
    last = l.i;
    chars += l.t.length;
    lines.push({ i: l.i, t: l.t });
  }
  return chars > MAX_CHARS ? null : { iid: o.iid, lines: lines };
}

/** The model server's answer when it has exactly the asked lines; otherwise null. */
export function cleanAnswer(o, lines) {
  if (!o || typeof o !== 'object' || !Array.isArray(o.lines) || o.lines.length !== lines.length) { return null; }
  const out = [];
  for (let k = 0; k < lines.length; k++) {
    const a = o.lines[k];
    if (!a || a.i !== lines[k].i || typeof a.t !== 'string' || a.t.length > 4 * MAX_LINE_CHARS) { return null; }
    out.push({ i: a.i, t: a.t });
  }
  return { v: 1, model: typeof o.model === 'string' ? o.model.slice(0, 40) : 'own', lines: out };
}

function configured(env) {
  return /^https:\/\/[a-z0-9.-]+$/.test((env && env.TRANSLATE_URL) || '') && !!env.TRANSLATE_TOKEN && !!env.ACCESS_CLIENT_ID && !!env.ACCESS_CLIENT_SECRET && !!env.TRANSLATE;
}

export async function translateRoute(request, env) {
  if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: HEADERS }); }
  if (request.method !== 'POST') { return reply(405, { error: 'method' }); }
  if (!configured(env)) { return reply(200, { v: 1, error: 'off' }); }
  if (Number(request.headers.get('Content-Length') || '0') > MAX_BODY_BYTES) { return reply(413, { error: 'too-large' }); }
  let q = null;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) { return reply(413, { error: 'too-large' }); }
    q = cleanRequest(JSON.parse(text));
  } catch (e) { q = null; }
  if (!q) { return reply(400, { error: 'bad-request' }); }
  const stub = env.TRANSLATE.get(env.TRANSLATE.idFromName('global'));
  const res = await stub.fetch('https://translate.internal/', {
    method: 'POST', body: JSON.stringify({ q: q, ip: request.headers.get('CF-Connecting-IP') || '' })
  });
  return reply(200, await res.json());
}

async function ipHash(ip, salt) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '|' + ip)));
  return Array.from(d.slice(0, 8), function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
}

/** Counters of the day: d = { day, used, inst:{iid:lines}, ip:{hash:lines}, salt }. */
export class TranslateGate {
  constructor(state, env) {
    this.state = state;
    this.env = env || {};
    this.fetcher = this.env.TRANSLATE_FETCH || function (url, init) { return fetch(url, init); };
    this.now = this.env.TRANSLATE_NOW || Date.now;
    this.active = 0;
    this.chain = Promise.resolve();
  }

  locked(fn) {
    const p = this.chain.then(fn, fn);
    this.chain = p.then(function () {}, function () {});
    return p;
  }

  async fetch(request) {
    const { q, ip } = await request.json();
    if (this.active >= MAX_ACTIVE) { return reply(200, { v: 1, error: 'busy', retryAt: this.now() + 15000 }); }
    this.active++;
    try { return reply(200, await this.run(q, ip)); } finally { this.active--; }
  }

  async run(q, ip) {
    const self = this;
    const n = q.lines.length;
    const refused = await this.locked(async function () {
      const now = self.now();
      let d = await self.state.storage.get('d');
      if (!d || d.day !== utcDay(now)) { d = { day: utcDay(now), used: 0, inst: {}, ip: {}, salt: crypto.randomUUID() }; }
      const h = await ipHash(ip, d.salt);
      const a = d.inst[q.iid] || 0;
      const b = d.ip[h] || 0;
      if (d.used + n > LINES_DAY || a + n > LINES_INSTALL_DAY || b + n > LINES_IP_DAY ||
        (!a && Object.keys(d.inst).length >= MAX_ENTRIES) || (!b && Object.keys(d.ip).length >= MAX_ENTRIES)) {
        return { v: 1, error: 'limit', retryAt: nextUtcDay(now) };
      }
      d.used += n;
      d.inst[q.iid] = a + n;
      d.ip[h] = b + n;
      await self.state.storage.put('d', d);
      return null;
    });
    if (refused) { return refused; }
    try {
      const res = await this.fetcher(this.env.TRANSLATE_URL + '/lines', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'Content-Type': 'application/json', 'X-Token': this.env.TRANSLATE_TOKEN,
          'CF-Access-Client-Id': this.env.ACCESS_CLIENT_ID, 'CF-Access-Client-Secret': this.env.ACCESS_CLIENT_SECRET
        },
        body: JSON.stringify({ lines: q.lines })
      });
      if (res.status === 503) { return { v: 1, error: 'busy', retryAt: this.now() + 15000 }; }
      if (res.status !== 200) { return { v: 1, error: 'upstream', retryAt: this.now() + 60000 }; }
      return cleanAnswer(await res.json(), q.lines) || { v: 1, error: 'upstream', retryAt: this.now() + 60000 };
    } catch (e) {
      return { v: 1, error: 'upstream', retryAt: this.now() + 60000 };
    }
  }
}
