// Scheduled recordings: start, stop, back to back, conflicts, sleep, retries, limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler, KV_SCHEDULE, EARLY_MS, WARN_MS, MAX_JOBS } from '../../src/services/schedule.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const MIN = 60000;
const ch = (id, x = {}) => ({ id, num: 1, name: 'Ch ' + id, categoryId: '', adult: false, streamRef: { kind: 'xtream', type: 'live', id: 's' + id }, ...x });
function setup(kv = createKeyValueStore(createMemoryLocalStore(), createLogger(20)), clock = createFakeClock(1e12)) {
  const cbs = [];
  const r = {
    calls: [], s: { phase: 'idle', playlistId: '', channelId: '', channel: '', seconds: 0, bytes: 0, missing: 0, end: '' },
    state: () => r.s, active: () => r.s.phase !== 'idle',
    start(p, c, t, { until = 0 } = {}) { r.calls.push('start ' + c.id + ' ' + c.streamRef.id + ' ' + t); r.set({ phase: 'starting', channelId: c.id, channel: c.name, seconds: 0, bytes: 0, until, end: '' }); r.set({ phase: 'recording' }); },
    stop() { r.calls.push('stop'); r.set({ phase: 'stopping' }); r.set({ phase: 'idle', end: 'stopped' }); },
    onChange(cb) { cbs.push(cb); return () => cbs.splice(cbs.indexOf(cb), 1); },
    set(p) { r.s = { ...r.s, ...p }; cbs.slice().forEach((c) => c(r.s)); }
  };
  const seen = { warns: [], takes: 0, closes: false, free: true };
  const s = createScheduler({
    kv, recorder: r, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, log: createLogger(20),
    warn: (j, busy) => { if (!seen.free) { return false; } seen.warns.push([j.title, busy]); if (seen.breaks) { throw new Error('w'); } return true; },
    takeOver: () => { seen.takes++; if (seen.breaks) { throw new Error('t'); } return seen.closes; }
  });
  const at = (m) => 1e12 + m * MIN;
  const add = (id, title, a, b) => s.add('p', ch(id), title, at(a), at(b));
  return { s, r, kv, clock, seen, at, add, to: (m) => clock.advance(at(m) - clock.now()), states: () => s.list().map((j) => [j.title, j.state, j.reason]) };
}

test('schedule: warns, starts a minute early, stops at the end, then leaves the list', () => {
  const e = setup();
  e.seen.closes = true;
  assert.equal(e.add('1', 'News', 30, 60), 'ok');
  assert.equal(e.s.has('p', '1', e.at(30)), true);
  e.s.run();
  e.to(27.5);
  assert.equal(e.seen.warns.length, 0);
  e.to(28.5);
  assert.deepEqual(e.seen.warns, [['News', '']]);
  assert.deepEqual(e.r.calls, []);
  e.to(29.3);
  assert.deepEqual([e.r.calls, e.seen.takes], [['start 1 s1 News'], 1]);
  e.r.set({ seconds: 1860, bytes: 5 });
  assert.equal(e.r.s.until, e.at(60));
  e.to(59.9);
  assert.equal(e.r.calls.length, 1);
  e.to(60.1);
  assert.deepEqual(e.r.calls, ['start 1 s1 News', 'stop']);
  assert.deepEqual(e.states(), []);
  assert.equal(e.seen.warns.length, 1);
  assert.equal(e.clock.pending(), 0, 'no timer without jobs');
});

test('schedule: refuses the past, overlaps, adult and non-Xtream channels, and a full list', () => {
  const e = setup();
  assert.equal(e.add('1', 'a', -5, 10), 'past');
  assert.equal(e.add('1', 'a', 10, 40), 'ok');
  assert.equal(e.add('2', 'b', 30, 50), 'overlap');
  assert.equal(e.add('2', 'b', 40, 50), 'ok');
  assert.equal(e.add('1', 'a', 10, 40), 'ok', 'the same one again');
  assert.equal(e.s.list().length, 2);
  assert.equal(e.s.add('p', ch('3', { adult: true }), 'x', e.at(90), e.at(99)), 'channel');
  assert.equal(e.s.add('p', ch('3', { streamRef: { kind: 'url', url: 'http://h/' } }), 'x', e.at(90), e.at(99)), 'channel');
  for (let i = 2; i < MAX_JOBS; i++) { assert.equal(e.add('1', 'n' + i, 100 + i * 2, 101 + i * 2), 'ok'); }
  assert.equal(e.add('1', 'z', 900, 901), 'full');
});

test('schedule: back to back: the first ends at its end and the second starts at once', () => {
  const e = setup();
  e.add('1', 'A', 10, 40); e.add('2', 'B', 40, 60);
  e.s.run();
  e.to(20); e.r.set({ seconds: 1800, bytes: 9 });
  e.to(39.8);
  assert.deepEqual(e.r.calls, ['start 1 s1 A']);
  assert.deepEqual(e.seen.warns[1], ['B', ''], 'the running one is no conflict');
  e.to(40.3);
  assert.deepEqual(e.r.calls, ['start 1 s1 A', 'stop', 'start 2 s2 B']);
  assert.deepEqual(e.states(), [['B', 'set', '']]);
});

test('schedule: another recording is kept unless the viewer chose; it starts late when that one ends', () => {
  const keep = setup();
  keep.add('1', 'A', 10, 40); keep.s.run();
  keep.r.start('p', ch('9'), 'manual'); keep.r.calls.length = 0;
  keep.to(20);
  assert.deepEqual(keep.seen.warns, [['A', 'Ch 9']]);
  assert.deepEqual(keep.r.calls, []);
  keep.r.stop();
  keep.to(20.5);
  assert.deepEqual(keep.r.calls, ['stop', 'start 1 s1 A'], 'late');

  const missed = setup();
  missed.add('1', 'A', 10, 40); missed.s.run();
  missed.r.start('p', ch('9'), 'manual');
  missed.to(41);
  assert.deepEqual(missed.states(), [['A', 'missed', 'busy']]);

  const pref = setup();
  pref.add('1', 'A', 10, 40); pref.s.run();
  pref.r.start('p', ch('9'), 'manual'); pref.r.calls.length = 0;
  pref.to(8.5);
  pref.s.prefer(pref.s.list()[0]);
  pref.to(9.5);
  assert.deepEqual(pref.r.calls, ['stop', 'start 1 s1 A']);
});

test('schedule: standby: after waking the rest is recorded; asleep to the end it is partial or missed', () => {
  const e = setup();
  e.add('1', 'A', 10, 40); e.s.run();
  e.to(15); e.r.set({ seconds: 300, bytes: 4 });
  e.to(20); e.r.set({ phase: 'idle', end: 'connection' }); // the recorder after a freeze
  e.to(20.5);
  assert.equal(e.r.calls.length, 1, 'waits a minute');
  e.to(21.5);
  assert.deepEqual(e.r.calls, ['start 1 s1 A', 'start 1 s1 A']);
  e.r.set({ seconds: 600, bytes: 4 });
  e.to(44);
  assert.deepEqual(e.states(), [['A', 'partial', 'connection']]);

  const asleep = setup();
  asleep.add('1', 'A', 10, 40);
  asleep.to(50); asleep.s.run();
  assert.deepEqual(asleep.states(), [['A', 'missed', 'closed']]);

  // Closed while it was being recorded: opened again before and after the end.
  const a = setup();
  a.add('1', 'A', 10, 40); a.s.run(); a.to(15); a.r.set({ seconds: 300, bytes: 4 }); a.s.dispose();
  const b = setup(a.kv, a.clock); b.s.run();
  assert.deepEqual(b.r.calls, ['start 1 s1 A']);
  b.s.dispose(); a.to(60);
  const c = setup(a.kv, a.clock); c.s.run();
  assert.deepEqual(c.states(), [['A', 'partial', 'closed']]);
});

test('schedule: no drive is retried; a full drive is not; the viewer stopping ends it; delete stops it', () => {
  const e = setup();
  e.add('1', 'A', 10, 40); e.s.run();
  e.to(9.5); e.r.set({ phase: 'idle', end: 'no-usb' });
  e.to(11);
  assert.equal(e.r.calls.length, 2);
  e.r.set({ seconds: 60, bytes: 3 }); e.r.set({ phase: 'idle', end: 'write' });
  e.to(15);
  assert.equal(e.r.calls.length, 2);
  assert.deepEqual(e.states(), [['A', 'partial', 'write']]);

  const st = setup();
  st.add('1', 'A', 10, 40); st.s.run(); st.to(12); st.r.stop(); st.to(15);
  assert.deepEqual([st.states(), st.r.calls], [[], ['start 1 s1 A', 'stop']]);

  const del = setup();
  del.add('1', 'A', 10, 40); del.s.run(); del.to(12);
  del.s.remove('p', '1', del.at(10)); del.to(15);
  assert.deepEqual([del.states(), del.r.calls], [[], ['start 1 s1 A', 'stop']]);

  const early = setup();
  early.seen.closes = true;
  early.add('1', 'A', 10, 40); early.s.run(); early.to(9.05);
  early.s.remove('p', '1', early.at(10)); early.to(12);
  assert.ok(early.r.calls.length === 0 || early.r.calls[1] === 'stop');
});

test('schedule: the warning waits for an open dialog; bad stored data is ignored; old misses go after 7 days', () => {
  const e = setup();
  e.seen.free = false;
  e.add('1', 'A', 10, 40); e.s.run(); e.to(8.5);
  e.seen.free = true; e.to(8.8);
  assert.equal(e.seen.warns.length, 1);
  e.s.dispose();
  const b = setup(); b.kv.set(KV_SCHEDULE, [{ nonsense: 1 }]);
  assert.deepEqual(b.s.list(), []);
  const c = setup(); c.add('1', 'A', 10, 40); c.to(60 * 24 * 8); c.s.run();
  assert.deepEqual(c.states(), []);
  assert.ok(WARN_MS > EARLY_MS);
});

test('schedule: a failing message or switch never stops the checking: it starts and ends on time', () => {
  const e = setup();
  e.seen.breaks = true;
  e.add('1', 'A', 10, 40); e.s.run();
  e.to(9.5);
  assert.deepEqual(e.r.calls, ['start 1 s1 A']);
  e.r.set({ seconds: 1800, bytes: 4 });
  e.to(40.1);
  assert.deepEqual(e.r.calls, ['start 1 s1 A', 'stop']);
  assert.deepEqual(e.states(), []);
});

test('schedule: the recorder ending the programme by itself counts as done', () => {
  const e = setup();
  e.add('1', 'A', 10, 40); e.s.run(); e.to(12);
  e.r.set({ seconds: 1750, bytes: 4 }); e.r.set({ phase: 'idle', end: 'done' });
  assert.deepEqual(e.states(), []);
});

test('schedule: started late and ended by the recorder: the list keeps why it is partial', () => {
  const e = setup();
  e.add('1', 'A', 10, 40);
  e.to(25); e.s.run();
  assert.deepEqual(e.r.calls, ['start 1 s1 A']);
  e.r.set({ seconds: 900, bytes: 4 });
  e.r.set({ phase: 'idle', end: 'done' });
  assert.deepEqual(e.states(), [['A', 'partial', 'closed']]);
});
