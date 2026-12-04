// Playlists by MAC address (2026-12-03): the owner of a TV types its MAC address and device key on
// elitestreamplayer.com/add/ and sends a playlist. One Durable Object per MAC address holds the
// sealed playlists until the TV has taken them.
//
// Both the MAC address and the device key are derived from the TV's public key (macOf, keyOf), so the
// page can check the public key it gets here. The playlist is sealed to that key: the relay cannot
// read it. The device key is needed to get the public key and to send; the TV proves itself with a
// secret token, stored here as a SHA-256 hash, and is bound to the address by its public key.
//
//   POST /v1/d/<mac>/poll {pk, token}   TV: registers, → {items:[{id, env}]}
//   POST /v1/d/<mac>/ack  {token, ids}  TV: deletes items
//   POST /v1/d/<mac>/key  {key}         page: → {pk}
//   POST /v1/d/<mac>      {key, env}    page: leaves an envelope
export const MAX_ITEMS = 5;
export const ITEM_TTL_MS = 7 * 86400000;
export const DEVICE_TTL_MS = 180 * 86400000;
const DAY = 86400000;
export const MAC_RE = /^02(?::[0-9A-F]{2}){5}$/;
export const KEY_RE = /^[2-9A-HJ-NP-Z]{8}$/;
const PK_RE = /^[A-Za-z0-9_-]{43}$/;
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function bytesOf(b64) {
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '=');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
  return out;
}
async function tagged(tag, pk) {
  const t = new TextEncoder().encode(tag);
  const m = new Uint8Array(t.length + pk.length);
  m.set(t);
  m.set(pk, t.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-512', m));
}
const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');

export async function macOf(pk) {
  const d = await tagged('ES-DEV-MAC', bytesOf(pk));
  return '02:' + Array.from(d.subarray(0, 5)).map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase();
}
export async function keyOf(pk) {
  const d = await tagged('ES-DEV-KEY', bytesOf(pk));
  let s = '';
  for (let i = 0; i < 8; i++) { s += ALPHABET[d[i] & 31]; }
  return s;
}
async function hashOf(token) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}

/** Routes /v1/d/…; `json`, `headers` and `validEnvelope` come from worker.js. */
export async function deviceRoute(request, url, env, o) {
  if (request.method === 'OPTIONS') { return new Response(null, { status: 204, headers: o.headers }); }
  if (request.method !== 'POST') { return o.json(405, { error: 'method' }); }
  const m = /^\/v1\/d\/([^\/]+)(?:\/(poll|ack|key))?$/.exec(url.pathname);
  let mac = '';
  try { mac = m ? decodeURIComponent(m[1]) : ''; } catch (e) { mac = ''; }
  if (!MAC_RE.test(mac)) { return o.json(400, { error: 'bad-mac' }); }
  if (Number(request.headers.get('Content-Length') || '0') > o.maxBody) { return o.json(413, { error: 'too-large' }); }
  const text = await request.text();
  if (text.length > o.maxBody) { return o.json(413, { error: 'too-large' }); }
  let b = null;
  try { b = JSON.parse(text); } catch (e) { b = null; }
  if (!b || typeof b !== 'object') { return o.json(400, { error: 'bad-body' }); }
  const op = m[2] || 'put';
  // Checked before the object is touched, so a wrong request costs no storage.
  if (op === 'poll') {
    if (typeof b.pk !== 'string' || !PK_RE.test(b.pk) || typeof b.token !== 'string' || !PK_RE.test(b.token) || await macOf(b.pk) !== mac) { return o.json(400, { error: 'bad-device' }); }
  } else if (op === 'ack') {
    if (typeof b.token !== 'string' || !PK_RE.test(b.token) || !Array.isArray(b.ids)) { return o.json(400, { error: 'bad-body' }); }
  } else if (typeof b.key !== 'string' || !KEY_RE.test(b.key)) {
    return o.json(400, { error: 'bad-key' });
  } else if (op === 'put' && !o.validEnvelope(b.env)) {
    return o.json(400, { error: 'bad-envelope' });
  }
  const stub = env.DEVICE.get(env.DEVICE.idFromName(mac));
  return stub.fetch('https://device.internal/' + op, { method: 'POST', body: text });
}

/** When the oldest item expires (items are in order of arrival); without items the device itself is looked at now and then. */
function nextAlarm(items, now) { return items.length ? Math.max(now, items[0].at + ITEM_TTL_MS) : now + 30 * DAY; }

/** State: d = { pk, th, seen }, i = [{ id, at, env }]. */
export function createDeviceBox(json) {
  return class DeviceBox {
    constructor(state) { this.state = state; }

    async fetch(request) {
      const op = new URL(request.url).pathname.slice(1);
      const b = JSON.parse(await request.text());
      const st = this.state.storage;
      const now = Date.now();
      let d = (await st.get('d')) || null;

      if (op === 'poll') {
        const th = await hashOf(b.token);
        if (d && (d.th !== th || d.pk !== b.pk)) { return json(403, { error: 'other-device' }); }
        if (!d || now - d.seen > DAY) {
          d = { pk: b.pk, th: th, seen: now };
          await st.put('d', d);
          await st.setAlarm(nextAlarm((await st.get('i')) || [], now));
        }
        const all = (await st.get('i')) || [];
        const items = all.filter((x) => now - x.at < ITEM_TTL_MS);
        if (items.length !== all.length) { await st.put('i', items); }
        return json(200, { items: items.map((x) => ({ id: x.id, env: x.env })) });
      }
      if (!d) { return json(404, { error: 'not-found' }); }
      if (op === 'ack') {
        if (d.th !== await hashOf(b.token)) { return json(403, { error: 'other-device' }); }
        const items = (await st.get('i')) || [];
        const left = items.filter((x) => b.ids.indexOf(x.id) < 0);
        if (left.length !== items.length) { await st.put('i', left); }
        return json(200, { ok: true });
      }
      // The same answer for an unknown address and a wrong key.
      if (await keyOf(d.pk) !== b.key) { return json(404, { error: 'not-found' }); }
      if (op === 'key') { return json(200, { pk: d.pk }); }
      if (op === 'put') {
        const items = ((await st.get('i')) || []).filter((x) => now - x.at < ITEM_TTL_MS);
        if (items.length >= MAX_ITEMS) { return json(409, { error: 'full' }); }
        const e = b.env;
        items.push({ id: crypto.randomUUID(), at: now, env: { v: 1, epk: e.epk, n: e.n, c: e.c } });
        await st.put('i', items);
        await st.setAlarm(nextAlarm(items, now));
        return json(200, { ok: true });
      }
      return json(404, { error: 'not-found' });
    }

    async alarm() {
      const st = this.state.storage;
      const now = Date.now();
      const d = await st.get('d');
      if (!d || now - d.seen > DEVICE_TTL_MS) { await st.deleteAll(); return; }
      const items = (await st.get('i')) || [];
      const left = items.filter((x) => now - x.at < ITEM_TTL_MS);
      if (left.length !== items.length) { await st.put('i', left); }
      await st.setAlarm(nextAlarm(left, now));
    }
  };
}
