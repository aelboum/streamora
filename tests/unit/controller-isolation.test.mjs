// 2026-12-03 (SB-01, SB-02, SB-05, SB-10, SB-11): players share one engine; a stopped, hidden or
// covered player never reacts to another one. Simulated (no TV involved).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveController, RECOVERED_MS } from '../../src/player/live-controller.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createPlayerScreen } from '../../src/screens/player-screen.ts';
import { createVodPlayerScreen } from '../../src/screens/vod-player-screen.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeClock } from '../fakes/fake-clock.mjs';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';

const tick = () => new Promise((r) => setImmediate(r));
const ch = (id) => ({ id, num: 1, name: 'Ch ' + id, categoryId: 'c', adult: false, streamRef: { kind: 'url', url: 'x' } });
const movie = { kind: 'xtream', type: 'movie', id: '1', ext: 'mkv' };

function setup() {
  const clock = createFakeClock();
  const fe = createFakeEngine();
  const pos = { ms: 0 };
  fe.engine.timing = () => ({ positionMs: pos.ms, durationMs: 3600000 });
  const base = { engine: fe.engine, setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, prepareTimeoutMs: 15000, log: createLogger(200) };
  const cleared = [];
  const slow = { sec: 6, has: () => true, mark() {}, clear: (id) => cleared.push(id) };
  const live = (o = {}) => createLiveController({ ...base, resolve: (c) => Promise.resolve({ url: 'live' + c.id, type: 'ts', live: true }), bufferSec: 2, zapDebounceMs: 400, retryDelaysMs: [2000, 5000], slow, ...o });
  const vod = (o = {}) => createVodController({ ...base, resolve: () => Promise.resolve({ url: 'film', type: 'mkv', live: false }), ...o });
  const run = async (ms, moving = true) => { for (let i = 0; i < ms / 500; i++) { if (moving) { pos.ms += 500; } clock.advance(500); await tick(); } };
  const up = async () => { await tick(); fe.prepared(); await tick(); fe.picture(); };
  return { clock, fe, pos, live, vod, run, up, cleared, urls: () => fe.loads().map((l) => l.url) };
}

test('a stopped live player ignores the next one, also while that one is paused', async () => {
  const e = setup();
  const a = e.live();
  a.selectNow(ch('1')); await e.up();
  const b = e.live();
  b.selectNow(ch('2')); // the new screen is mounted before the old one is hidden
  a.stop();
  await e.up();
  await e.run(6000);
  assert.deepEqual([a.state().phase, b.state().phase], ['idle', 'playing']);
  b.togglePause();
  const n = e.fe.calls.length;
  await e.run(60000, false);
  assert.equal(e.fe.calls.length, n, 'nobody stops the paused channel');
});

test('a stopped film does not reload on a live drop; hidden and back leaves the live player alone; the film can play again', async () => {
  const e = setup();
  const film = e.vod();
  film.play(movie); await e.up();
  await e.run(60000); film.tick();
  film.stop();
  const l = e.live();
  l.selectNow(ch('2')); await e.up();
  e.fe.emit({ type: 'error', code: 'connection' });
  await e.run(10000, false);
  assert.deepEqual(e.urls(), ['film', 'live2', 'live2']);
  await e.up();
  film.suspend();
  film.restore();
  assert.ok(!e.fe.calls.some((c) => c.op === 'suspend' || c.op === 'restore'));
  assert.equal(l.state().phase, 'playing');
  l.stop();
  film.reopen(film.resumePoint()); await e.up();
  assert.equal(film.state().phase, 'playing');
  assert.deepEqual(e.fe.calls.filter((c) => c.op === 'seek').map((c) => c.ms), [60000]);
  assert.equal(l.state().phase, 'idle');
});

test('film hidden while it loads: released, no time-out, opened again at its start position', async () => {
  const e = setup();
  for (const late of [false, true]) {
    const before = e.fe.loads().length;
    const f = e.vod();
    f.play(movie, 90000);
    if (late) { await tick(); } // hidden before the address is known / during prepare
    f.suspend();
    await e.run(60000, false);
    assert.equal(f.state().phase, 'loading');
    assert.equal(e.fe.loads().length, before + (late ? 1 : 0));
    f.restore(); await e.up();
    assert.equal(f.state().phase, 'playing');
    assert.equal(e.fe.loads().length, before + (late ? 2 : 1));
    assert.equal(e.fe.calls.filter((c) => c.op === 'seek').pop().ms, 90000);
    f.destroy();
  }
  assert.ok(!e.fe.calls.some((c) => c.op === 'suspend' || c.op === 'restore'));
});

test('film paused or dropped while hidden: engine suspend and restore once; a drop reopens only on return', async () => {
  const e = setup();
  const f = e.vod();
  f.play(movie); await e.up();
  await e.run(60000); f.tick();
  f.togglePause();
  f.suspend(); f.restore();
  assert.equal(f.state().phase, 'paused');
  assert.deepEqual(e.fe.calls.slice(-2).map((c) => c.op), ['suspend', 'restore']);
  f.togglePause();
  f.suspend();
  e.fe.emit({ type: 'error', code: 'connection' });
  await e.run(20000, false);
  assert.equal(e.fe.loads().length, 1);
  f.restore(); await e.up();
  assert.equal(f.state().phase, 'playing');
  assert.equal(e.fe.calls.filter((c) => c.op === 'restore').length, 1, 'no restore of a closed player');
});

test('nothing starts while hidden: zap, retry and an idle player are only remembered', async () => {
  const e = setup();
  const l = e.live();
  l.selectNow(ch('1')); await e.up();
  l.suspend();
  const n = e.fe.loads().length;
  l.retry(); l.select(ch('2')); l.selectNow(ch('3'));
  await e.run(30000, false);
  assert.equal(e.fe.loads().length, n);
  l.restore(); await e.up();
  assert.deepEqual(e.urls().slice(n), ['live3']);
  const i = e.live();
  i.suspend(); i.selectNow(ch('4')); await e.run(2000, false);
  assert.equal(e.fe.loads().length, n + 1);
  i.restore(); await tick();
  assert.equal(e.urls().pop(), 'live4');
});

test('background and paused time is not watching time', async () => {
  const e = setup();
  const l = e.live();
  l.selectNow(ch('1')); await e.up();
  await e.run(1000);
  l.suspend(); await e.run(RECOVERED_MS + 1000, false); l.restore(); await e.up();
  l.togglePause(); await e.run(RECOVERED_MS + 1000, false); l.togglePause();
  await e.run(1000);
  l.stop();
  assert.deepEqual(e.cleared, []);
  l.selectNow(ch('1')); await e.up();
  await e.run(RECOVERED_MS + 1000);
  l.stop();
  assert.deepEqual(e.cleared, ['1']);
});

const key = (s, k) => s.onKey({ key: k, code: 0, repeat: false, heldMs: 0 });
const t = (k) => k;
function lifecycle() { const l = []; return { on: (f) => { l.push(f); return () => {}; }, emit: (v) => l.forEach((f) => f(v)) }; }

test('a covered live player stops, ignores a half-typed number and plays again when shown', async () => {
  const e = setup();
  const doc = createFakeDocument();
  const life = lifecycle();
  let busy = false;
  const asks = [];
  const s = createPlayerScreen({
    doc, t, epg: { nowNext: () => ({ now: { title: 'x', start: 0, end: 1 }, next: null }) }, lifecycle: life,
    createController: () => e.live(), setTimer: e.clock.setTimer, clearTimer: e.clock.clearTimer,
    recLink: { session: () => '', busy: () => busy, ask: (r) => asks.push(r) }
  }, { playlistId: 'p', index: { channels: [ch('1'), { ...ch('2'), num: 2 }], all: () => [0, 1] }, list: [0, 1], pos: 0 }, {});
  s.mount({ element: doc.createElement('div') }); s.onShow();
  await e.up();
  assert.deepEqual(e.urls(), ['live1'], 'the first show does not tune again');
  s.onKey({ key: 'digit', digit: 2, code: 0, repeat: false, heldMs: 0 });
  s.onHide();
  await e.run(5000, false);
  assert.deepEqual(e.urls(), ['live1']);
  s.onShow(); await e.up();
  assert.deepEqual(e.urls(), ['live1', 'live1']);
  // Hidden without a "visible" event: a key press plays again.
  life.emit('hidden');
  key(s, 'info'); await e.up();
  assert.equal(e.urls().length, 3);
  // Shown while a recording needs the connection: asks, and OK asks again.
  s.onHide(); busy = true; s.onShow(); await tick();
  key(s, 'ok');
  assert.deepEqual([asks.length, e.urls().length], [2, 3]);
  busy = false; asks[0](); await e.up();
  assert.equal(s.controller().state().phase, 'playing');
  s.destroy();
});

test('a covered film saves once, keeps its progress, and plays on at its position when shown', async () => {
  const e = setup();
  const doc = createFakeDocument();
  const saves = [];
  let may = true;
  let run = null;
  const s = createVodPlayerScreen({
    doc, t, lifecycle: lifecycle(), setTimer: e.clock.setTimer, clearTimer: e.clock.clearTimer, now: e.clock.now,
    progress: { save: (p, v) => saves.push(v.pos), get: () => null }, createController: () => e.vod(),
    mayPlay: (p, r) => { run = r; return may; }
  }, { playlistId: 'p', title: 'Film', ref: movie, progress: { key: 'k', section: 'movie', title: 'Film', sub: '', poster: '', item: {} } }, { stack: () => [] });
  s.mount({ element: doc.createElement('div') }); s.onShow();
  await e.up();
  await e.run(65000);
  const at = s.controller().state().positionMs;
  s.onHide();
  const n = saves.length;
  assert.equal(saves[n - 1], at);
  e.pos.ms = 5; // another title plays
  await e.run(60000, false);
  s.onHide();
  assert.equal(saves.length, n, 'nothing saved while covered');
  may = false; s.onShow(); await tick();
  assert.equal(e.urls().length, 1, 'a recording keeps the connection');
  run(); await e.up();
  assert.equal(s.controller().state().phase, 'playing');
  assert.equal(e.fe.calls.filter((c) => c.op === 'seek').pop().ms, at);
  e.fe.failSeek();
  s.onBack();
  s.destroy();
});
