// EliteStream phone-pairing relay (Cloudflare Worker + one Durable Object per pairing session).
// docs/AI-02-PHONE-PAIRING.md.
//
// The relay is a blind mailbox. It stores ONE sealed envelope per session for at most 5 minutes
// and hands it to the TV once. It never receives the TV public key (that stays in the QR fragment),
// so it cannot decrypt an envelope or forge one the TV would accept. It keeps no logs of bodies.
//
// API (session id = 22 base64url characters, chosen by the TV):
//   GET  /v1/s/<sid>          TV poll. First call opens the session. → {state:"waiting"} |
//                             {state:"ready", env:{…}} (the envelope is deleted as it is returned) |
//                             {state:"delivered"|"cancelled"|"expired"}
//   GET  /v1/s/<sid>/status   phone: state only, never the envelope
//   POST /v1/s/<sid>          phone: body = envelope {v:1, epk, n, c} (≤ 2048 bytes), once per session
//   POST /v1/s/<sid>/cancel   TV cancel
//   POST /v1/d/<mac>…         playlists by MAC address (device.js)
//   GET  /v1/release          newest version per platform (release.js)
//   GET  /v1/update/<app>      signed update package (public/updates/<app>.json)
//   GET  /v1/film/<id>         start-up film for an updated app (public/films/<id>.json)
//   GET  /v1/cast?name=<p>    actor search (works of a person, from Wikidata; see below)
//   POST /v1/translate        subtitle lines to the owner's model server (translate.js; off unless set up)
//   GET  /v1/subs/search, /v1/subs/download   OpenSubtitles for the TV (S3, see subs.js)
//   GET  /v1/subs/subdl/search, …/download    SubDL for the TV (see subdl.js)
// Everything else is served from ./public (the phone page) by the static-assets binding.
import { subsRoute, SubsGate } from './subs.js';
import { translateRoute, TranslateGate } from './translate.js';
import { RELEASE } from './release.js';
import { createDeviceBox, deviceRoute } from './device.js';

export { SubsGate, TranslateGate };
export const DeviceBox = createDeviceBox(json);

export const TTL_MS = 5 * 60000;
/** The session record is removed this long after it was opened (alarm). */
export const PURGE_MS = 10 * 60000;
export const MAX_BODY = 2048;
export const MAX_FAILED_POSTS = 5;
const SID_RE = /^[A-Za-z0-9_-]{22}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

const API_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  // The TV app runs from a packaged origin (file:// / null): any origin may call the API, never
  // with credentials. Envelopes are end-to-end encrypted, so reading one gains nothing.
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '600'
};

function json(status, obj) {
  return new Response(JSON.stringify(obj), { status: status, headers: API_HEADERS });
}

/** Strict envelope check: exactly {v, epk, n, c} with the right sizes. */
export function validEnvelope(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) { return false; }
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'c,epk,n,v' || o.v !== 1) { return false; }
  if (typeof o.epk !== 'string' || o.epk.length !== 43 || !B64URL_RE.test(o.epk)) { return false; }
  if (typeof o.n !== 'string' || o.n.length !== 32 || !B64URL_RE.test(o.n)) { return false; }
  return typeof o.c === 'string' && o.c.length >= 24 && o.c.length <= 1600 && B64URL_RE.test(o.c);
}

// 2026-11-30: actor search for the TV. Older TVs (Tizen 3.0) do not trust the certificate chain
// query.wikidata.org now uses (Let's Encrypt via ISRG Root YE/X2/X1), so the TV asks here instead:
//   GET /v1/cast?name=<person>  → {v:1, rows:[[workId, title, date], …]}
// Only a person's name is accepted; the Worker builds the fixed query itself (it is not an open
// proxy). Answers are cached at the edge for a day.
export const CAST_MAX_NAME = 60;
const CAST_LANGS = ['en', 'fr', 'nl', 'de', 'es'];
const CAST_UA = 'EliteStreamCastLookup/1.0 (https://pair.elitestreamplayer.com)';

/** The name for the query: letters, spaces, dots, apostrophes and hyphens only; '' when unusable. */
export function castName(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!s || s.length > CAST_MAX_NAME || !/^[\p{L}\p{M} .'-]+$/u.test(s)) { return ''; }
  return s;
}

export function castSparql(name) {
  return 'SELECT ?w ?l ?d WHERE { ' +
    'SERVICE wikibase:mwapi { bd:serviceParam wikibase:endpoint "www.wikidata.org"; wikibase:api "EntitySearch"; ' +
    'mwapi:search "' + name + '"; mwapi:language "en"; mwapi:limit "3". ?p wikibase:apiOutputItem mwapi:item. } ' +
    '?p wdt:P31 wd:Q5. ?w wdt:P161 ?p. ?w rdfs:label ?l. ' +
    'FILTER(LANG(?l) IN ("' + CAST_LANGS.join('","') + '")) OPTIONAL { ?w wdt:P577 ?d. } } LIMIT 4000';
}

/** SPARQL JSON → compact rows [workId, title, date]. */
export function compactCast(json) {
  const b = json && json.results && Array.isArray(json.results.bindings) ? json.results.bindings : [];
  const rows = [];
  const seen = {};
  for (let i = 0; i < b.length; i++) {
    const w = b[i].w && b[i].w.value, l = b[i].l && b[i].l.value, d = b[i].d && b[i].d.value;
    if (typeof w !== 'string' || typeof l !== 'string') { continue; }
    const row = [w.replace(/^.*\//, ''), l.substring(0, 120), typeof d === 'string' ? d.substring(0, 10) : ''];
    const k = row.join('\u0001');
    if (seen[k]) { continue; }
    seen[k] = true;
    rows.push(row);
  }
  return { v: 1, rows: rows };
}

async function cast(request, url, fetcher, cache) {
  if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: API_HEADERS }); }
  if (request.method !== 'GET') { return json(405, { error: 'method' }); }
  const name = castName(url.searchParams.get('name'));
  if (!name) { return json(400, { error: 'bad-name' }); }
  const key = new Request('https://pair.internal/v1/cast?name=' + encodeURIComponent(name));
  if (cache) {
    const hit = await cache.match(key);
    if (hit) { return hit; }
  }
  let r;
  try {
    r = await fetcher('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(castSparql(name)), {
      headers: { 'Accept': 'application/sparql-results+json', 'User-Agent': CAST_UA }
    });
  } catch (e) {
    return json(502, { error: 'upstream' });
  }
  if (!r.ok) { return json(502, { error: 'upstream', status: r.status }); }
  let data;
  try { data = await r.json(); } catch (e) { return json(502, { error: 'upstream-json' }); }
  const headers = Object.assign({}, API_HEADERS, { 'Cache-Control': 'public, max-age=86400' });
  const res = new Response(JSON.stringify(compactCast(data)), { status: 200, headers: headers });
  if (cache) { await cache.put(key, res.clone()); }
  return res;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/v1/cast') {
      const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
      return cast(request, url, (env && env.CAST_FETCH) || fetch, cache);
    }
    if (url.pathname === '/v1/translate') {
      return translateRoute(request, env);
    }
    if (url.pathname.indexOf('/v1/subs/') === 0) {
      return subsRoute(request, url, env);
    }
    if (url.pathname === '/v1/release') {
      if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: API_HEADERS }); }
      return request.method === 'GET' ? json(200, RELEASE) : json(405, { error: 'method' });
    }
    const up = /^\/v1\/update\/([a-z]{2,10})$/.exec(url.pathname);
    if (up) {
      if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: API_HEADERS }); }
      if (request.method !== 'GET') { return json(405, { error: 'method' }); }
      const rel = RELEASE.apps[up[1]];
      if (!rel || !rel.direct || !env.ASSETS) { return json(404, { error: 'not-found' }); }
      const file = await env.ASSETS.fetch(new Request(url.origin + '/updates/' + up[1] + '.json'));
      if (file.status !== 200) { return json(404, { error: 'not-found' }); }
      return new Response(file.body, { status: 200, headers: Object.assign({}, API_HEADERS, { 'Content-Type': 'application/json; charset=utf-8' }) });
    }
    // Start-up film for an app updated with "Update now" (services/film-update.ts): written by
    // scripts/update.mjs sign as public/films/<id>.json; the app checks it against the hash in its app.js.
    const film = /^\/v1\/film\/([0-9a-f]{32})$/.exec(url.pathname);
    if (film) {
      if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: API_HEADERS }); }
      if (request.method !== 'GET') { return json(405, { error: 'method' }); }
      if (!env.ASSETS) { return json(404, { error: 'not-found' }); }
      const file = await env.ASSETS.fetch(new Request(url.origin + '/films/' + film[1] + '.json'));
      if (file.status !== 200) { return json(404, { error: 'not-found' }); }
      return new Response(file.body, { status: 200, headers: Object.assign({}, API_HEADERS, { 'Content-Type': 'application/json; charset=utf-8' }) });
    }
    if (url.pathname.indexOf('/v1/d/') === 0) {
      return deviceRoute(request, url, env, { json: json, headers: API_HEADERS, validEnvelope: validEnvelope, maxBody: MAX_BODY + 200 });
    }
    const m =/^\/v1\/s\/([^\/]+)(\/status|\/cancel)?$/.exec(url.pathname);
    if (!m) {
      if (url.pathname.indexOf('/v1/') === 0) { return json(404, { error: 'not-found' }); }
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('not found', { status: 404 });
    }
    if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: API_HEADERS }); }
    const sid = m[1];
    if (!SID_RE.test(sid)) { return json(400, { error: 'bad-session' }); }
    const op = m[2] === '/status' ? 'status' : m[2] === '/cancel' ? 'cancel' : request.method === 'POST' ? 'put' : 'take';
    if ((op === 'status' || op === 'take') && request.method !== 'GET') { return json(405, { error: 'method' }); }
    if ((op === 'cancel' || op === 'put') && request.method !== 'POST') { return json(405, { error: 'method' }); }
    let body = '';
    if (op === 'put') {
      const len = Number(request.headers.get('Content-Length') || '0');
      if (len > MAX_BODY) { return json(413, { error: 'too-large' }); }
      body = await request.text();
      if (body.length > MAX_BODY) { return json(413, { error: 'too-large' }); }
    }
    const stub = env.PAIR.get(env.PAIR.idFromName(sid));
    return stub.fetch('https://pair.internal/' + op, { method: 'POST', body: body });
  }
};

/**
 * One pairing session. State in Durable Object storage:
 *   s = { created, state: 'waiting'|'ready'|'delivered'|'cancelled'|'expired', failed }
 *   e = envelope (only while state is 'ready')
 */
export class PairSession {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const op = new URL(request.url).pathname.slice(1);
    const now = Date.now();
    const st = this.state.storage;
    let s = (await st.get('s')) || null;
    if (s && (s.state === 'waiting' || s.state === 'ready') && now - s.created > TTL_MS) {
      s.state = 'expired';
      await st.delete('e');
      await st.put('s', s);
    }

    if (op === 'take') {
      if (!s) {
        s = { created: now, state: 'waiting', failed: 0 };
        await st.put('s', s);
        await st.setAlarm(now + PURGE_MS);
        return json(200, { state: 'waiting' });
      }
      if (s.state === 'ready') {
        const e = await st.get('e');
        s.state = 'delivered';
        await st.delete('e');
        await st.put('s', s);
        return json(200, { state: 'ready', env: e });
      }
      return json(200, { state: s.state });
    }
    if (op === 'status') {
      return json(200, { state: s ? s.state : 'unknown' });
    }
    if (op === 'cancel') {
      if (s && (s.state === 'waiting' || s.state === 'ready')) { s.state = 'cancelled'; await st.delete('e'); await st.put('s', s); }
      return json(200, { ok: true });
    }
    if (op === 'put') {
      if (!s) { return json(404, { error: 'unknown-session' }); }
      if (s.failed >= MAX_FAILED_POSTS) { return json(429, { error: 'locked' }); }
      if (s.state !== 'waiting') { return json(409, { error: s.state }); }
      let o = null;
      try { o = JSON.parse(await request.text()); } catch (x) { o = null; }
      if (!validEnvelope(o)) {
        s.failed++;
        await st.put('s', s);
        return json(400, { error: 'bad-envelope' });
      }
      s.state = 'ready';
      await st.put('e', { v: 1, epk: o.epk, n: o.n, c: o.c });
      await st.put('s', s);
      return json(200, { ok: true });
    }
    return json(404, { error: 'not-found' });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}
