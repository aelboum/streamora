// Playback reliability (2026-12-02): stalls after the picture, reconnect loops, reconnects that keep
// their stall check, VOD drops and early ends, tracks after a reopen. Simulated (no TV involved).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveController, STABLE_MS, BUFFER_STUCK_MS, FROZEN_MS, RECOVERED_MS } from '../../src/player/live-controller.ts';
import { createVodController, STALL_MS, RECONNECT_MS, STABLE_MS as VOD_STABLE_MS } from '../../src/player/vod-controller.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createSlowChannelStore, SLOW_DAYS_MS, MAX_SLOW, slowKey } from '../../src/content/slow-channels.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createFakeClock } from '../fakes/fake-clock.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';

const tick = () => new Promise((r) => setImmediate(r));
const ch = (id) => ({ id, num: 1, name: 'Ch ' + id, categoryId: 'c', adult: false, streamRef: { kind: 'url', url: 'x' } });

function live({ stall = 0, delays = [2000, 5000, 10000], slow } = {}) {
  const clock = createFakeClock();
  const fe = createFakeEngine();
  const log = createLogger(200);
  const pos = { ms: 0 };
  fe.engine.timing = () => ({ positionMs: pos.ms, durationMs: 0 });
  const ctl = createLiveController({
    engine: fe.engine, resolve: (c) => Promise.resolve({ url: 'http://s.example/secret9/' + c.id + '.ts', type: 'ts', live: true }),
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, bufferSec: 2, prepareTimeoutMs: 15000, prepareStallMs: stall,
    zapDebounceMs: 400, retryDelaysMs: delays, slow, log
  });
  /** Time passes with the stream moving (or not). */
  const run = async (ms, moving = true) => { for (let i = 0; i < ms / 500; i++) { if (moving) { pos.ms += 500; } clock.advance(500); await tick(); } };
  const up = async () => { await tick(); fe.prepared(); await tick(); fe.picture(); };
  return { ctl, fe, clock, log, pos, run, up };
}

test('live: buffering that never ends after the picture reconnects; a short one does not', async () => {
  const e = live();
  e.ctl.selectNow(ch('1')); await e.up();
  await e.run(3000);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await e.run(BUFFER_STUCK_MS - 1000, false);
  e.fe.emit({ type: 'buffering', percent: 100 });
  await e.run(3000);
  assert.equal(e.ctl.state().phase, 'playing');
  assert.equal(e.fe.loads().length, 1);
  e.fe.emit({ type: 'buffering', percent: 0 });
  e.fe.emit({ type: 'buffering', percent: 10 }); // progress does not extend the limit
  await e.run(BUFFER_STUCK_MS, false);
  assert.deepEqual([e.ctl.state().phase, e.ctl.state().attempt], ['retrying', 1]);
  await e.run(2000, false); await e.up();
  assert.equal(e.ctl.state().phase, 'playing');
  assert.equal(e.fe.loads().length, 2);
});

test('live: a frozen picture without any report reconnects; a moving one, a pause and an engine without positions never do', async () => {
  const e = live();
  e.ctl.selectNow(ch('1')); await e.up();
  await e.run(120000);
  assert.equal(e.fe.loads().length, 1);
  e.ctl.togglePause();
  await e.run(120000, false);
  assert.deepEqual([e.ctl.state().phase, e.fe.loads().length], ['paused', 1]);
  e.ctl.togglePause();
  await e.run(FROZEN_MS - 1000, false);
  assert.equal(e.ctl.state().phase, 'playing');
  await e.run(5000, false);
  assert.equal(e.ctl.state().phase, 'retrying');
  assert.ok(e.log.entries().some((x) => x.msg === 'live: stream dropped; reconnecting' && x.data.why === 'frozen'));
  const n = live();
  delete n.fe.engine.timing;
  n.ctl.selectNow(ch('1')); await n.up();
  await n.run(120000, false);
  assert.equal(n.fe.loads().length, 1);
  const z = live(); // a position that never moved since the picture is not evidence of a freeze
  z.ctl.selectNow(ch('1')); await z.up();
  await z.run(60000, false);
  assert.equal(z.fe.loads().length, 1);
});

test('live: a missed "buffering complete" is noticed by the moving position', async () => {
  const e = live();
  e.ctl.selectNow(ch('1')); await e.up();
  await e.run(3000);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await e.run(9000);
  assert.equal(e.ctl.state().phase, 'playing');
  await e.run(BUFFER_STUCK_MS * 2);
  assert.equal(e.fe.loads().length, 1, 'not reconnected later');
});

test('live: a stream that keeps dropping right after its picture ends in an error; stable playback starts the count again', async () => {
  const e = live();
  e.ctl.selectNow(ch('1')); await e.up();
  for (const wait of [2000, 5000, 10000]) {
    await e.run(1000);
    e.fe.emit({ type: 'ended' });
    assert.equal(e.ctl.state().phase, 'retrying');
    await e.run(wait, false); await e.up();
  }
  await e.run(1000);
  e.fe.emit({ type: 'ended' });
  assert.deepEqual([e.ctl.state().phase, e.ctl.state().error], ['error', 'connection']);
  assert.equal(e.fe.loads().length, 4);
  const s = live(); // the TV log of 2026-12-01: a drop every ~30 s keeps being recovered
  s.ctl.selectNow(ch('1')); await s.up();
  for (let i = 0; i < 6; i++) {
    await s.run(STABLE_MS + 1000);
    s.fe.emit({ type: 'error', code: 'connection' });
    assert.deepEqual([s.ctl.state().phase, s.ctl.state().attempt], ['retrying', 1]);
    await s.run(2000, false); await s.up();
  }
  assert.equal(s.ctl.state().phase, 'playing');
});

test('live: a reconnect has the prepare-stall reopen too and says "reconnecting" until the picture is back', async () => {
  const e = live({ stall: 3000 });
  e.ctl.selectNow(ch('1')); await e.up();
  await e.run(1000);
  e.fe.emit({ type: 'error', code: 'connection' });
  await e.run(2000, false);
  assert.equal(e.fe.loads().length, 2);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await e.run(3000, false);
  assert.equal(e.fe.loads().length, 3, 'stalled reconnect reopened');
  e.fe.prepared(); await tick();
  assert.equal(e.ctl.state().phase, 'retrying');
  e.fe.picture();
  assert.equal(e.ctl.state().phase, 'playing');
});

test('live: one summary per channel with rebuffers and drops, without a URL; nothing runs after destroy', async () => {
  const e = live();
  e.ctl.selectNow(ch('7')); await e.up();
  await e.run(3000);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await e.run(1000, false);
  e.fe.emit({ type: 'buffering', percent: 100 });
  await e.run(2000);
  e.ctl.destroy();
  const sums = e.log.entries().filter((x) => x.msg === 'live: watched');
  assert.equal(sums.length, 1);
  assert.deepEqual([sums[0].data.rebuffers, sums[0].data.rebufferMs, sums[0].data.drops], [1, 1000, 0]);
  assert.equal(JSON.stringify(e.log.entries()).includes('secret9'), false);
  await e.run(60000, false);
  assert.equal(e.fe.loads().length, 1);
});

function vod() {
  const clock = createFakeClock();
  const fe = createFakeEngine();
  const log = createLogger(200);
  const pos = { ms: 0, dur: 3600000 };
  fe.engine.timing = () => ({ positionMs: pos.ms, durationMs: pos.dur });
  let probes = 0;
  const ctl = createVodController({
    engine: fe.engine, resolve: () => Promise.resolve({ url: 'http://s.example/secret9/1.mkv', type: 'mkv', live: false }),
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, prepareTimeoutMs: 15000, log,
    probe: () => { probes++; return Promise.resolve({ tracks: [], requests: 1 }); }
  });
  const run = async (ms, moving = true) => { for (let i = 0; i < ms / 1000; i++) { if (moving) { pos.ms += 1000; } clock.advance(1000); ctl.tick(); await tick(); } };
  const up = async () => { await tick(); fe.prepared(); await tick(); fe.picture(); await tick(); };
  return { ctl, fe, clock, log, pos, run, up, probes: () => probes };
}
const movie = { kind: 'xtream', type: 'movie', id: '1', ext: 'mkv' };
const seeks = (e) => e.fe.calls.filter((c) => c.op === 'seek').map((c) => c.ms);

test('vod: an error during playback reopens at the position with the same tracks and without probing again', async () => {
  const e = vod();
  e.ctl.play(movie); await e.up();
  await e.run(60000);
  e.ctl.selectTrack('audio', 2);
  e.ctl.selectTrack('text', 5);
  e.fe.emit({ type: 'error', code: 'connection' });
  assert.equal(e.ctl.state().phase, 'loading');
  await e.run(RECONNECT_MS[0], false); await e.up();
  assert.equal(e.ctl.state().phase, 'playing');
  assert.deepEqual(seeks(e), [60000]);
  assert.deepEqual(e.fe.calls.filter((c) => c.op === 'track').map((c) => [c.kind, c.id]), [['audio', 2], ['text', 5], ['audio', 2], ['text', 5]]);
  assert.equal(e.probes(), 1);
  assert.equal(JSON.stringify(e.log.entries()).includes('secret9'), false);
});

test('vod: at most two reopens in a row, then the error as before and Retry at the position; a stable stretch starts the count again', async () => {
  const e = vod();
  e.ctl.play(movie); await e.up();
  await e.run(60000);
  e.fe.emit({ type: 'error', code: 'connection' });
  for (const w of RECONNECT_MS) {
    await e.run(w, false);
    e.fe.failPrepare('connection'); await tick();
  }
  assert.deepEqual([e.ctl.state().phase, e.ctl.state().error], ['error', 'connection']);
  assert.equal(e.fe.loads().length, 3);
  e.ctl.retry(); await e.up();
  assert.deepEqual(seeks(e), [60000], 'Retry resumes where it stopped');
  e.pos.ms = 60000;
  for (let i = 0; i < 4; i++) {
    await e.run(VOD_STABLE_MS + 1000);
    e.fe.emit({ type: 'error', code: 'connection' });
    await e.run(RECONNECT_MS[0], false); await e.up();
  }
  assert.equal(e.ctl.state().phase, 'playing');
});

test('vod: stuck buffering and a frozen position reopen; pause and hidden do not', async () => {
  const e = vod();
  e.ctl.play(movie); await e.up();
  await e.run(60000);
  e.ctl.togglePause();
  await e.run(120000, false);
  e.ctl.togglePause();
  await e.run(5000);
  e.ctl.suspend();
  await e.run(120000, false);
  e.ctl.restore();
  await e.run(5000);
  assert.equal(e.fe.loads().length, 1);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await e.run(STALL_MS + 2000, false);
  await e.run(RECONNECT_MS[0], false);
  assert.equal(e.fe.loads().length, 2);
  await e.up();
  await e.run(VOD_STABLE_MS + 1000);
  await e.run(STALL_MS + 2000 + RECONNECT_MS[0], false);
  assert.equal(e.fe.loads().length, 3, 'frozen without a report');
});

test('vod: an early "end" carries on once at that position; the same end again, the real end and titles that cannot seek end as before', async () => {
  const e = vod();
  e.ctl.play(movie); await e.up();
  await e.run(60000);
  e.fe.emit({ type: 'ended' });
  assert.equal(e.ctl.state().phase, 'loading');
  await e.run(RECONNECT_MS[0], false); await e.up();
  await e.run(2000);
  e.fe.emit({ type: 'ended' });
  assert.equal(e.ctl.state().phase, 'ended');
  const r = vod();
  r.ctl.play(movie); await r.up();
  r.pos.ms = 3590000;
  await r.run(2000);
  r.fe.emit({ type: 'ended' });
  assert.equal(r.ctl.state().phase, 'ended');
  const n = vod();
  n.ctl.play(movie); await n.up();
  await n.run(60000);
  n.fe.failSeek();
  n.fe.emit({ type: 'error', code: 'connection' });
  assert.equal(n.ctl.state().phase, 'error', 'never restarts a title at 0 by itself');
  const c = vod();
  c.ctl.play({ ...movie, type: 'live', shift: { start: 1, durMin: 60 } }); await c.up();
  await c.run(60000);
  c.fe.emit({ type: 'error', code: 'connection' });
  assert.equal(c.ctl.state().phase, 'error', 'catch-up is not reopened');
});

test('vod: leaving during the wait reopens nothing; hidden during the wait reopens on return; a format error is not retried', async () => {
  const e = vod();
  e.ctl.play(movie); await e.up();
  await e.run(60000);
  e.fe.emit({ type: 'error', code: 'connection' });
  e.ctl.stop();
  await e.run(20000, false);
  assert.equal(e.fe.loads().length, 1);
  const h = vod();
  h.ctl.play(movie); await h.up();
  await h.run(60000);
  h.fe.emit({ type: 'error', code: 'connection' });
  h.ctl.suspend();
  await h.run(20000, false);
  assert.equal(h.fe.loads().length, 1);
  h.ctl.restore(); await tick();
  assert.equal(h.fe.loads().length, 2);
  const f = vod();
  f.ctl.play(movie); await f.up();
  await f.run(60000);
  f.fe.emit({ type: 'error', code: 'format' });
  assert.equal(f.ctl.state().phase, 'error');
});

/** One rebuffer of 1 s after 1 s of playback. */
async function hiccup(e) {
  await e.run(1000);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await e.run(1000, false);
  e.fe.emit({ type: 'buffering', percent: 100 });
}
const bufs = (e) => e.fe.loads().map((l) => l.bufferSec);

test('live: three rebuffers in 30 s reopen the channel once with 6 s; it is remembered; still slow is shown, then never reopened', async () => {
  const marked = [];
  const slow = { sec: 6, has: (id) => marked.includes(id), mark: (id) => marked.push(id), clear: () => {} };
  const e = live({ slow });
  e.ctl.selectNow(ch('1')); await e.up();
  await e.run(20000);
  await hiccup(e); await hiccup(e);
  assert.deepEqual([bufs(e), marked], [[2], []]);
  await e.run(1000);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await tick();
  assert.deepEqual([e.ctl.state().phase, e.ctl.state().attempt], ['retrying', 0]);
  assert.deepEqual([bufs(e), marked], [[2, 6], ['1']]);
  await e.up();
  assert.equal(e.ctl.state().phase, 'playing');
  await hiccup(e); await hiccup(e);
  assert.ok(!e.ctl.state().slow);
  await e.run(1000);
  e.fe.emit({ type: 'buffering', percent: 0 });
  assert.deepEqual([e.ctl.state().phase, e.ctl.state().slow], ['buffering', true]);
  e.fe.emit({ type: 'buffering', percent: 100 });
  for (let i = 0; i < 6; i++) { await hiccup(e); }
  assert.deepEqual(bufs(e), [2, 6], 'not reopened again');
  e.ctl.selectNow(ch('2')); await e.up();
  e.ctl.selectNow(ch('1')); await e.up();
  assert.deepEqual(bufs(e), [2, 6, 2, 6], 'other channels keep 2 s; the slow one starts with 6 s');
  assert.ok(!e.ctl.state().slow);
});

test('live: a reopen with the larger buffer that fails reconnects like any drop, still with 6 s', async () => {
  const e = live({ slow: { sec: 6, has: () => false, mark() {} } });
  e.ctl.selectNow(ch('1')); await e.up();
  await hiccup(e); await hiccup(e);
  await e.run(1000);
  e.fe.emit({ type: 'buffering', percent: 0 });
  await tick();
  e.fe.failPrepare('connection'); await tick();
  assert.deepEqual([e.ctl.state().phase, e.ctl.state().attempt], ['retrying', 1]);
  await e.run(2000, false); await e.up();
  assert.equal(e.ctl.state().phase, 'playing');
  assert.deepEqual(bufs(e), [2, 6, 6]);
});

test('live: rebuffers spread out, a preview (no mark) and a pause in between never reopen; ten clean minutes clear the mark', async () => {
  const marked = []; const cleared = [];
  const slow = { sec: 6, has: () => false, mark: (id) => marked.push(id), clear: (id) => cleared.push(id) };
  const e = live({ slow });
  e.ctl.selectNow(ch('1')); await e.up();
  for (let i = 0; i < 4; i++) { await hiccup(e); await e.run(20000); }
  await hiccup(e);
  e.ctl.togglePause(); e.ctl.togglePause();
  await hiccup(e);
  assert.deepEqual([bufs(e), marked], [[2], []]);
  const p = live({ slow: { sec: 6, has: () => false } });
  p.ctl.selectNow(ch('1')); await p.up();
  for (let i = 0; i < 5; i++) { await hiccup(p); }
  assert.deepEqual(bufs(p), [2]);
  const c = live({ slow: { sec: 6, has: () => true, mark() {}, clear: (id) => cleared.push(id) } });
  c.ctl.selectNow(ch('1')); await c.up();
  await c.run(RECOVERED_MS);
  c.ctl.stop();
  assert.deepEqual(cleared, ['1']);
});

test('slow channels: kept per playlist for 7 days, capped, damaged data ignored', () => {
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(20));
  let now = 1e12;
  const st = createSlowChannelStore(kv, () => now);
  st.of('pl1').mark('a');
  assert.deepEqual([st.of('pl1').has('a'), st.of('pl2').has('a'), st.of('pl1').has('toString')], [true, false, false]);
  now += SLOW_DAYS_MS;
  assert.equal(st.of('pl1').has('a'), false);
  for (let i = 0; i < MAX_SLOW + 5; i++) { now++; st.of('pl1').mark('c' + i); }
  assert.deepEqual([st.of('pl1').has('c0'), st.of('pl1').has('c' + (MAX_SLOW + 4))], [false, true]);
  st.of('pl1').clear('c10');
  assert.equal(st.of('pl1').has('c10'), false);
  kv.set(slowKey('pl1'), { a: 'x' });
  assert.equal(st.of('pl1').has('a'), false);
});
