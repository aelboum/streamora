// The extra EN → NL translator: app client, translation job, relay route and limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOwnTranslator } from '../../src/subtitles/own-translate.ts';
import { createTranslationJob, createTranslationStore, parseBatchAnswer, sourceHash, PACE_MS } from '../../src/subtitles/ai-translate.ts';
import { createMemoryExternalDrive } from '../../src/app/platform/memory-stores.ts';
import { OWN_TRANSLATE } from '../../src/ai/ai-config.ts';
import worker, { TranslateGate } from '../../relay/src/worker.js';
import { cleanRequest, LINES_INSTALL_DAY, MAX_ACTIVE } from '../../relay/src/translate.js';
import { createFakeClock, flush } from '../fakes/fake-clock.mjs';

const IID = 'abcdefghijklmnopqrstuv';
const lines = (n, at = 0) => Array.from({ length: n }, (_, k) => ({ i: at + k, t: 'Line ' + (at + k) }));
const bodyOf = (n) => ({ v: 1, from: 'en', to: 'nl', iid: IID, lines: lines(n) });

function client(answer, seen = []) {
  return createOwnTranslator({
    base: 'https://relay.invalid', now: () => 1000, installId: () => IID,
    http: { request: (r) => { seen.push(r); return { promise: Promise.resolve(answer(r)), abort() {} }; } }
  });
}

test('own: on in the build (relay route live since 2026-12-04)', () => { assert.equal(OWN_TRANSLATE, true); });

test('own: only en → nl; sends cue numbers and texts, no times', async () => {
  const seen = [];
  const c = client((r) => ({ ok: true, status: 200, retryAfterMs: 0, json: { v: 1, model: 'pilot-1', lines: r.body.lines } }), seen);
  const r = await c.translate(lines(2), 'en', 'nl');
  assert.equal(r.ok, true);
  assert.equal(r.model, 'pilot-1');
  assert.equal(parseBatchAnswer(r.text, lines(2)).ok, true);
  assert.deepEqual(Object.keys(seen[0].body).sort(), ['from', 'iid', 'lines', 'to', 'v']);
  assert.equal((await c.translate(lines(1), 'fr', 'nl')).ok, false);
  assert.equal(seen.length, 1, 'an unsupported language is never sent');
});

test('own: refusals and failures become reasons the menu knows', async () => {
  const code = async (a) => { const r = await client(() => a).translate(lines(1), 'en', 'nl'); return [r.code, r.retryAfterMs]; };
  const ok = (json) => ({ ok: true, status: 200, retryAfterMs: 0, json });
  assert.deepEqual(await code(ok({ v: 1, error: 'limit', retryAt: 61000 })), ['user-quota', 60000]);
  assert.deepEqual(await code(ok({ v: 1, error: 'off' })), ['unavailable', 0]);
  assert.deepEqual(await code(ok({ hello: 1 })), ['bad-response', 0]);
  assert.deepEqual(await code({ ok: false, kind: 'http', status: 404, json: null, retryAfterMs: 0 }), ['unavailable', 0]);
  assert.deepEqual(await code({ ok: false, kind: 'network', status: 0, json: null, retryAfterMs: 0 }), ['network', 0]);
});

function job(own, drive, clock, done, n = 300) {
  const cues = [];
  for (let i = 0; i < n; i++) { cues.push({ startMs: i * 1000, endMs: i * 1000 + 900, text: 'Line ' + i }); }
  return createTranslationJob({
    cues, hash: 'own' + sourceHash(cues), from: 'en', to: 'nl', own, run: () => { throw new Error('AI must not be called'); },
    store: createTranslationStore(drive), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onChange() {}, onDone: (t) => done.push(t)
  });
}
async function settle(clock, j) {
  for (let r = 0; r < 60 && !['done', 'failed'].includes(j.state().phase) && !(j.state().phase === 'paused' && !j.state().resumeAt); r++) {
    for (let k = 0; k < 8; k++) { await flush(); }
    clock.advance(PACE_MS);
  }
}

test('own: a job never calls the AI layer, keeps every cue and records its provider', async () => {
  const clock = createFakeClock();
  const drive = createMemoryExternalDrive();
  const done = [];
  const c = client((r) => ({ ok: true, status: 200, retryAfterMs: 0, json: { v: 1, model: 'pilot-1', lines: r.body.lines.map((l) => ({ i: l.i, t: l.t.replace('Line', 'Regel') })) } }));
  const j = job(c, drive, clock, done);
  j.start();
  await settle(clock, j);
  assert.equal(j.state().phase, 'done');
  assert.equal(done[0].length, 300);
  assert.equal(done[0][299], 'Regel 299');
  const items = Object.values(JSON.parse(drive.peek('index.json')).items);
  assert.deepEqual([items[0].provider, items[0].model, items[0].status], ['own', 'pilot-1', 'complete']);
});

test('own: busy pauses the job; it does not switch to a Gemini model', async () => {
  const clock = createFakeClock();
  const seen = [];
  const j = job(client(() => ({ ok: true, status: 200, retryAfterMs: 0, json: { v: 1, error: 'busy', retryAt: 16000 } }), seen), createMemoryExternalDrive(), clock, []);
  j.start();
  for (let k = 0; k < 30; k++) { await flush(); }
  assert.equal(j.state().phase, 'paused');
  assert.equal(j.state().reason, 'busy');
  assert.equal(seen.length, 1);
});

function relay(answer, over = {}) {
  const map = new Map();
  const calls = [];
  const env = Object.assign({
    TRANSLATE_URL: 'https://mt.example.com', TRANSLATE_TOKEN: 'tok', ACCESS_CLIENT_ID: 'id', ACCESS_CLIENT_SECRET: 'sec', TRANSLATE_NOW: () => Date.UTC(2026, 11, 3, 12),
    TRANSLATE_FETCH: (url, init) => { calls.push({ url, init }); return Promise.resolve(answer(JSON.parse(init.body))); }
  }, over);
  const gate = new TranslateGate({ storage: { get: async (k) => structuredClone(map.get(k)), put: async (k, v) => { map.set(k, structuredClone(v)); } } }, env);
  env.TRANSLATE = { idFromName: (n) => n, get: () => ({ fetch: (u, i) => gate.fetch(new Request(u, i)) }) };
  const post = async (b, ip = '1.2.3.4', method = 'POST') => {
    const r = await worker.fetch(new Request('https://pair.example.com/v1/translate', { method, body: method === 'POST' ? (typeof b === 'string' ? b : JSON.stringify(b)) : undefined, headers: { 'CF-Connecting-IP': ip } }), env);
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { post, calls, map };
}
const echo = (b) => Response.json({ model: 'pilot-1', lines: b.lines.map((l) => ({ i: l.i, t: 'NL ' + l.t, extra: 1 })) });

test('relay: passes clean lines on with the server secrets and returns only the lines', async () => {
  const r = relay(echo);
  const a = await r.post(bodyOf(2));
  assert.deepEqual(a, { status: 200, json: { v: 1, model: 'pilot-1', lines: [{ i: 0, t: 'NL Line 0' }, { i: 1, t: 'NL Line 1' }] } });
  assert.equal(r.calls[0].url, 'https://mt.example.com/lines');
  assert.equal(r.calls[0].init.headers['X-Token'], 'tok');
  assert.equal(r.calls[0].init.headers['CF-Access-Client-Secret'], 'sec');
  assert.equal(r.calls[0].init.body.includes(IID), false, 'the installation id stays in the relay');
  const kept = JSON.stringify(r.map.get('d'));
  assert.equal(/Line|1\.2\.3\.4/.test(kept), false, 'no text or address is stored');
});

test('relay: off without its settings; bad requests never reach the server', async () => {
  for (const k of ['TRANSLATE_URL', 'TRANSLATE_TOKEN', 'ACCESS_CLIENT_ID', 'ACCESS_CLIENT_SECRET']) {
    assert.deepEqual((await relay(echo, { [k]: '' }).post(bodyOf(1))).json, { v: 1, error: 'off' });
  }
  const r = relay(echo);
  for (const b of ['{', 'null', '[]', { ...bodyOf(1), to: 'fr' }, { ...bodyOf(1), iid: 'x' }, bodyOf(241), { ...bodyOf(1), lines: [] }, { ...bodyOf(1), lines: [{ i: 1, t: 'a' }, { i: 1, t: 'b' }] }, { ...bodyOf(1), lines: [{ i: 0, t: 'x'.repeat(1001) }] }]) {
    assert.equal((await r.post(b)).status, 400, JSON.stringify(b).slice(0, 60));
  }
  assert.equal((await r.post('x'.repeat(130000))).status, 413);
  assert.equal((await r.post(null, '1.1.1.1', 'GET')).status, 405);
  assert.equal(r.calls.length, 0);
  assert.equal(cleanRequest(bodyOf(240)).lines.length, 240);
});

test('relay: per-installation limit, refused before the server is asked', async () => {
  const r = relay(echo);
  for (let k = 0; k < Math.floor(LINES_INSTALL_DAY / 240); k++) { assert.equal((await r.post(bodyOf(240), '9.9.9.' + k)).json.error, undefined); }
  const n = r.calls.length;
  const a = await r.post(bodyOf(240), '8.8.8.8');
  assert.equal(a.json.error, 'limit');
  assert.equal(a.json.retryAt, Date.UTC(2026, 11, 4));
  assert.equal(r.calls.length, n);
});

test('relay: a wrong or failing server answer is never passed on; too many at once are refused', async () => {
  assert.equal((await relay((b) => Response.json({ lines: b.lines.slice(1) })).post(bodyOf(2))).json.error, 'upstream');
  assert.equal((await relay(() => new Response('<html>', { status: 200 })).post(bodyOf(1))).json.error, 'upstream');
  assert.equal((await relay(() => new Response('', { status: 302 })).post(bodyOf(1))).json.error, 'upstream');
  assert.equal((await relay(() => new Response('', { status: 503 })).post(bodyOf(1))).json.error, 'busy');
  let free;
  const wait = new Promise((r) => { free = r; });
  const r = relay(echo, { TRANSLATE_FETCH: async (u, i) => { await wait; return echo(JSON.parse(i.body)); } });
  const open = [];
  for (let k = 0; k < MAX_ACTIVE; k++) { open.push(r.post(bodyOf(1))); }
  await new Promise((x) => setTimeout(x, 30));
  assert.equal((await r.post(bodyOf(1))).json.error, 'busy');
  free();
  for (const a of await Promise.all(open)) { assert.equal(a.json.v, 1); assert.equal(a.json.error, undefined); }
});
