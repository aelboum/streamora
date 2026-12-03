// TV guide OK on a programme that is not on now: details with Remind me / Watch channel / AI info,
// catch-up of ended programmes (Xtream timeshift), the reminder store and the reminder message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../../src/navigation/router.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createRecordedIndex } from '../../src/services/recorded.ts';
import { createReminderStore, KV_REMINDERS, MAX_REMINDERS } from '../../src/services/reminders.ts';
import { buildXtreamTimeshiftUrl } from '../../src/api/xtream/xtream-client.ts';
import { createTvGuideScreen, catchupAvailable } from '../../src/screens/tv-guide-screen.ts';
import { createProgrammeOverlay, PROGRAMME_SCREEN } from '../../src/screens/programme-overlay.ts';
import { createChannelIndex } from '../../src/content/channel-index.ts';
import { createAppContext, startApp } from '../../src/app/bootstrap.ts';
import { createFakePlatform } from '../fakes/fake-platform.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const H = 3600000;
const at = (hh, mm) => new Date(2026, 10, 24, hh, mm, 0).getTime();
const NOW = at(20, 10);

test('Reminders: add / has / remove; started programmes refused; at most 50; due once; ended ones dropped', () => {
  let now = NOW;
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const s = createReminderStore(kv, () => now);
  const r = { playlistId: 'p', channelId: 'a', channel: 'One', title: 'Late Movie', start: at(21, 0), end: at(23, 0) };
  assert.equal(s.add(r), true);
  assert.equal(s.add(r), true, 'adding twice keeps one');
  assert.equal(s.list().length, 1);
  assert.equal(s.has('p', 'a', at(21, 0)), true);
  assert.equal(s.has('p', 'b', at(21, 0)), false);
  assert.equal(s.add({ ...r, start: at(20, 0) }), false, 'already started');
  for (let i = 1; i < MAX_REMINDERS; i++) assert.equal(s.add({ ...r, channelId: 'c' + i }), true);
  assert.equal(s.add({ ...r, channelId: 'full' }), false, 'at most 50');
  for (let i = 1; i < MAX_REMINDERS; i++) s.remove('p', 'c' + i, at(21, 0));
  assert.deepEqual(s.due(), [], 'not yet');
  now = at(20, 59) + 1;
  assert.deepEqual(s.due().map((x) => x.title), ['Late Movie'], 'due from 1 minute before');
  assert.deepEqual(s.due(), [], 'only once');
  assert.equal(s.add({ ...r, start: at(22, 0), end: at(22, 30) }), true);
  now = at(23, 0);
  assert.equal(s.list().length, 0, 'ended programmes dropped');
  kv.set(KV_REMINDERS, [{ bad: true }]);
  assert.deepEqual(s.list(), [], 'unreadable data ignored');
});

test('Catch-up: Xtream timeshift URL (TV local time, minutes) and which programmes qualify', () => {
  const u = buildXtreamTimeshiftUrl('http://panel.example:8080', { username: 'us er', password: 'p/w' }, '123', at(19, 5), 85);
  assert.equal(u, 'http://panel.example:8080/timeshift/us%20er/p%2Fw/85/2026-11-24:19-05/123.ts');
  assert.throws(() => buildXtreamTimeshiftUrl('http://p', { username: 'u', password: 'p' }, '../x', at(19, 0), 30));
  assert.throws(() => buildXtreamTimeshiftUrl('http://p', { username: 'u', password: 'p' }, '1', at(19, 0), 0));
  const c = { id: 'a', num: 1, name: 'One', categoryId: '1', adult: false, catchupDays: 2, streamRef: { kind: 'xtream', type: 'live', id: '7' } };
  const ended = { start: at(18, 0), end: at(19, 0), title: 'News' };
  assert.equal(catchupAvailable(c, ended, NOW), true);
  assert.equal(catchupAvailable(c, { start: at(20, 0), end: at(21, 0), title: 'On now' }, NOW), false, 'not ended');
  assert.equal(catchupAvailable(c, { start: NOW - 3 * 24 * H, end: NOW - 3 * 24 * H + H, title: 'Old' }, NOW), false, 'older than the archive');
  assert.equal(catchupAvailable({ ...c, catchupDays: undefined }, ended, NOW), false, 'channel without archive');
  assert.equal(catchupAvailable({ ...c, adult: true }, ended, NOW), false, 'adult channels: no catch-up from the guide');
  assert.equal(catchupAvailable({ ...c, streamRef: { kind: 'url', url: 'http://x/1.ts' } }, ended, NOW), false, 'plain URL channels: no archive layout');
});

function guide(reminders, catchupDays, withSearch, schedule, recorded) {
  const doc = createFakeDocument();
  const t = createTranslator('en');
  const router = createRouter(createDomHost(doc, doc.body), createLogger(200).child('router'));
  const mk = (id, num, name, extra) => ({ id, num, name, categoryId: '1', adult: false, streamRef: { kind: 'xtream', type: 'live', id: String(num) }, ...extra });
  const idx = createChannelIndex({ categories: [{ id: '1', name: 'All', section: 'live', count: 1, adult: false }], channels: [mk('a', 7, 'One', catchupDays ? { catchupDays } : {})] });
  const data = { a: [{ start: at(19, 0), end: at(20, 0), title: 'Early News', desc: 'Earlier today.' }, { start: at(20, 0), end: at(20, 30), title: 'Evening News' }, { start: at(20, 30), end: at(21, 0), title: 'Weather', desc: 'The forecast.' }] };
  const epg = {
    status: () => ({ state: 'ready', playlistId: 'p1', builtAt: 0, channels: 1, programmes: 3, refreshing: false, shortEpg: false, mapped: 1, total: 1 }),
    load: () => Promise.resolve(),
    programmes: (c, from, to) => (data[c.id] || []).filter((p) => p.end > from && p.start < to),
    shortEpg: () => Promise.resolve([])
  };
  const pushed = [];
  router.register('tv-guide', (p, nav) => createTvGuideScreen({ doc, t, epg, now: () => NOW, setTimer: () => 0, clearTimer: () => {}, reminders, schedule, recorded }, p, nav));
  router.register(PROGRAMME_SCREEN, (p, nav) => createProgrammeOverlay({ doc, t }, p, nav));
  const stub = (name) => (p) => { pushed.push({ name, p }); return { mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => false, destroy() {} }; };
  router.register('player', stub('player'));
  router.register('vod-player', stub('vod-player'));
  router.register('ai-info', stub('ai-info'));
  if (withSearch) { router.register('search', stub('search')); }
  router.resetTo('tv-guide', { playlistId: 'p1', index: idx, list: [0], pos: 0 });
  const key = (k) => router.handleKey({ key: k, repeat: false, heldMs: 0, code: 0 });
  const dialog = () => doc.body.findAll('ss-dialog--programme')[0];
  const buttons = () => dialog().findAll('ss-button').map((b) => b.textContent);
  const cell = (title) => doc.body.findAll('ss-guide__cell').find((c) => c.textContent.includes(title));
  return { router, key, dialog, buttons, cell, pushed, doc };
}

test('Guide OK: upcoming → details with Remind me (toggles, marks the cell), Watch channel, AI info; on now → watch', () => {
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const rem = createReminderStore(kv, () => NOW);
  const g = guide(rem, 0);
  g.key('right'); // Weather 20:30
  g.key('ok');
  assert.equal(g.router.overlay(), PROGRAMME_SCREEN);
  assert.match(g.dialog().textContent, /Weather/);
  assert.match(g.dialog().textContent, /One · 20:30 – 21:00/);
  assert.match(g.dialog().textContent, /The forecast\./);
  assert.deepEqual(g.buttons(), ['Remind me', 'Watch channel', 'AI info']);
  g.key('ok');
  assert.deepEqual(g.buttons(), ['Cancel reminder', 'Watch channel', 'AI info']);
  assert.match(g.dialog().textContent, /Reminder set\. A message appears when it starts, while EliteStream is open\./);
  assert.equal(rem.has('p1', 'a', at(20, 30)), true);
  assert.match(g.cell('Weather').className, /is-reminded/, 'the cell is marked');
  assert.equal(g.cell('Weather').findAll('ss-guide__bell').length, 1, 'with a bell');
  assert.equal(g.cell('Evening News').findAll('ss-guide__bell').length, 0);
  g.key('ok');
  assert.equal(rem.has('p1', 'a', at(20, 30)), false, 'Cancel reminder removes it');
  assert.doesNotMatch(g.cell('Weather').className, /is-reminded/);
  assert.equal(g.cell('Weather').findAll('ss-guide__bell').length, 0);
  g.key('right');
  g.key('ok');
  assert.deepEqual(g.pushed.map((x) => x.name), ['player'], 'Watch channel plays what is on now');
  assert.equal(g.router.overlay(), null);
  g.router.pop();
  g.key('ok');
  g.key('right');
  g.key('right');
  g.key('ok');
  assert.equal(g.pushed[1].name, 'ai-info', 'AI info from the dialog');
  assert.equal(g.pushed[1].p.title, 'Weather');
  g.router.handleKey({ key: 'back', repeat: false, heldMs: 0, code: 0 });
  g.key('left'); // Evening News, on now
  g.key('ok');
  assert.equal(g.pushed[2].name, 'player', 'on now: OK watches at once');
});

test('Guide OK: ended with catch-up → plays from the start in the movie player; without → details, no Remind me', () => {
  const g = guide(null, 2);
  g.key('left'); // Early News 19:00–20:00, ended
  assert.match(g.cell('Early News').className, /is-catchup/);
  g.key('ok');
  assert.equal(g.pushed.length, 1);
  assert.equal(g.pushed[0].name, 'vod-player');
  assert.deepEqual(g.pushed[0].p.ref, { kind: 'xtream', type: 'live', id: '7', shift: { start: at(19, 0), durMin: 60 } });
  assert.equal(g.pushed[0].p.title, 'One · Early News');
  assert.equal(g.pushed[0].p.progress, undefined, 'catch-up is not tracked as viewing progress');

  const n = guide(null, 0);
  n.key('left');
  assert.doesNotMatch(n.cell('Early News').className, /is-catchup/);
  n.key('ok');
  assert.equal(n.router.overlay(), PROGRAMME_SCREEN);
  assert.deepEqual(n.buttons(), ['Watch channel', 'AI info'], 'ended: no reminder');
  assert.match(n.dialog().textContent, /This programme has ended\. This channel has no catch-up for it\./);
  assert.equal(n.pushed.length, 0);

  // K: with Search available, an ended programme without catch-up offers Search in Movies & Series.
  const s = guide(null, 0, true);
  s.key('left');
  s.key('ok');
  assert.deepEqual(s.buttons(), ['Watch channel', 'Search in Movies & Series', 'AI info']);
  s.key('right');
  s.key('ok');
  assert.equal(s.pushed.length, 1);
  assert.equal(s.pushed[0].name, 'search');
  assert.deepEqual(s.pushed[0].p, { query: 'Early News' });
});

test('Reminder message: due reminder opens "Starting now" with Watch and Close; no timer without reminders', () => {
  const fp = createFakePlatform();
  const clock = createFakeClock(NOW);
  const build = { mode: 'test', version: '0.0.0-test', devSinkUrl: '' };
  const ctx = createAppContext({ platform: fp.platform, build, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const doc = createFakeDocument();
  const app = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  clock.advance(60000);
  assert.equal(app.router.overlay(), null, 'nothing without reminders');
  app.stop();

  const ctx2 = createAppContext({ platform: fp.platform, build, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  ctx2.kv.set(KV_REMINDERS, [{ playlistId: 'p1', channelId: 'a', channel: 'One', title: 'Late Movie', start: clock.now() + 3 * 60000, end: clock.now() + H }]);
  const doc2 = createFakeDocument();
  const app2 = startApp(ctx2, createDomHost(doc2, doc2.body), doc2, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  clock.advance(60000);
  assert.equal(app2.router.overlay(), null, 'not yet (3 minutes before)');
  clock.advance(90000);
  assert.equal(app2.router.overlay(), 'confirm');
  assert.match(doc2.body.textContent, /Starting now/);
  assert.match(doc2.body.textContent, /Late Movie on One/);
  assert.match(doc2.body.textContent, /Watch/);
  assert.equal(ctx2.kv.get(KV_REMINDERS, (x) => Array.isArray(x), []).length, 0, 'shown once');
  app2.stop();
});

test('guide: Record schedules an upcoming programme, a red dot marks it, the second press cancels', () => {
  const calls = [];
  let on = false;
  let answer = 'ok';
  const schedule = {
    list: () => (on ? [{ playlistId: 'p1', channelId: 'a', start: at(20, 30), end: at(21, 0), state: 'set' }] : []),
    has: () => on,
    add: (p, c, title, start, end) => { calls.push([p, c.id, title, start, end]); on = answer === 'ok'; return answer; },
    remove: () => { on = false; }
  };
  const g = guide(createReminderStore(createKeyValueStore(createMemoryLocalStore(), createLogger(50)), () => NOW), 0, false, schedule);
  g.key('right');
  g.key('ok');
  assert.deepEqual(g.buttons(), ['Remind me', 'Record', 'Watch channel', 'AI info']);
  g.key('right');
  g.key('ok');
  assert.deepEqual(calls, [['p1', 'a', 'Weather', at(20, 30), at(21, 0)]]);
  assert.deepEqual(g.buttons(), ['Remind me', 'Cancel recording', 'Watch channel', 'AI info']);
  assert.match(g.dialog().textContent, /does not record in standby/);
  assert.equal(g.cell('Weather').findAll('ss-guide__rec').length, 1);
  g.key('ok');
  assert.equal(g.cell('Weather').findAll('ss-guide__rec').length, 0);
  answer = 'overlap';
  g.key('ok');
  assert.match(g.dialog().textContent, /at the same time/);
  assert.deepEqual(g.buttons()[1], 'Record');
});

test('app: a scheduled recording is announced with Cancel, starts by itself and shows its channel when one is watched', async () => {
  for (const mode of ['home', 'watching', 'cancel']) {
    const fp = createFakePlatform();
    const clock = createFakeClock(NOW);
    const urls = [];
    fp.platform.recordDrive = { check: () => Promise.resolve('absent'), list: () => Promise.resolve([]), create: () => Promise.resolve(), append: () => Promise.resolve(), remove: () => Promise.resolve(), uri: () => Promise.resolve(null) };
    const ctx = createAppContext({ platform: fp.platform, build: { mode: 'test', version: '0.0.0-test', devSinkUrl: '' }, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, engineFactory: () => createFakeEngine().engine });
    ctx.kv.set('rec.schedule', [{ playlistId: 'p1', channelId: 'a', streamId: '7', channel: 'One', title: 'Late Movie', start: clock.now() + 5 * 60000, end: clock.now() + H, state: 'set', reason: '', begun: false }]);
    const doc = createFakeDocument();
    const app = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    const stub = (id) => (p) => { urls.push([id, p]); return { mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => false, destroy() {} }; };
    if (mode === 'watching') {
      app.router.register('player', stub('player'));
      app.router.register('live-tv', stub('live-tv'));
      app.router.push('player', { playlistId: 'p1', index: { channels: [{ id: 'x' }] }, list: [0], pos: 0 });
    }
    const go = async (ms) => { for (let i = 0; i < ms / 5000; i++) { clock.advance(5000); for (let k = 0; k < 5; k++) { await Promise.resolve(); } } };
    await go(3 * 60000 + 10000);
    assert.equal(app.router.overlay(), 'confirm', mode);
    assert.match(doc.body.textContent, /A recording starts soon/);
    assert.match(doc.body.textContent, /Late Movie on One/);
    assert.match(doc.body.textContent, /No USB drive found/);
    assert.equal(/switches to this channel/.test(doc.body.textContent), mode === 'watching');
    if (mode === 'cancel') {
      app.router.handleKey({ key: 'right', code: 0, repeat: false, heldMs: 0 });
      app.router.handleKey({ key: 'ok', code: 0, repeat: false, heldMs: 0 });
    }
    await go(70000);
    const jobs = ctx.kv.get('rec.schedule', (x) => Array.isArray(x), []);
    assert.equal(jobs.length, mode === 'cancel' ? 0 : 1);
    const opened = urls.filter((u) => u[0] === 'live-tv');
    assert.deepEqual(opened.map((u) => u[1]), mode === 'watching' ? [{ playlistId: 'p1', resume: { channelId: 'a' } }] : []);
    assert.equal(ctx.log.entries().some((e) => e.msg === 'record: start'), mode !== 'cancel', mode);
    app.stop();
  }
});

test('recorded programmes: counted only while a file is on the drive; parts are kept together', async () => {
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  let state = 'ready';
  let files = ['a.ts', 'b.ts'];
  const drive = { check: () => Promise.resolve(state), list: () => Promise.resolve(files.map((name) => ({ name, size: 1 }))) };
  const x = createRecordedIndex(kv, drive);
  x.add({ playlistId: 'p1', channelId: 'a', title: 'T', start: 1e9, files: ['a.ts'] });
  x.add({ playlistId: 'p1', channelId: 'a', title: 'T', start: 1e9, files: ['b.ts'] });
  assert.deepEqual(x.files('p1', 'a', 1e9 + 120000), ['a.ts', 'b.ts'], 'the guide moved it by 2 minutes');
  assert.deepEqual(x.files('p1', 'a', 1e9 + 6 * 60000), []);
  assert.deepEqual([x.files('p2', 'a', 1e9), x.files('p1', 'b', 1e9)], [[], []]);
  const y = createRecordedIndex(kv, drive);
  assert.deepEqual(y.files('p1', 'a', 1e9), [], 'the drive is not read yet');
  assert.equal(await y.refresh(), true);
  assert.equal(await y.refresh(), false);
  files = ['b.ts'];
  assert.equal(await y.refresh(), true);
  assert.deepEqual(y.files('p1', 'a', 1e9), ['b.ts']);
  state = 'absent';
  await y.refresh();
  assert.deepEqual(y.files('p1', 'a', 1e9), []);
  drive.check = () => Promise.reject(new Error('x'));
  assert.equal(await y.refresh(), false);
  for (let i = 0; i < 150; i++) { y.add({ playlistId: 'p1', channelId: 'z', title: '', start: 2e9 + i * 1e6, files: ['f' + i] }); }
  assert.equal(kv.get('rec.done', (v) => Array.isArray(v), []).length, 100);
});

test('guide: a recorded programme has the dotted line while the drive is there; OK plays the recording', async () => {
  let there = ['f.ts'];
  let first = true;
  const recorded = { add() {}, refresh: () => { const c = first; first = false; return Promise.resolve(c); }, files: (p, c, start) => (p === 'p1' && c === 'a' && start === at(19, 0) ? there : []) };
  const g = guide(createReminderStore(createKeyValueStore(createMemoryLocalStore(), createLogger(50)), () => NOW), 0, false, null, recorded);
  for (let i = 0; i < 5; i++) { await Promise.resolve(); }
  assert.match(g.cell('Early News').className, /is-recorded/);
  assert.doesNotMatch(g.cell('Evening News').className, /is-recorded/);
  g.router.register('recording-player', (p) => { g.pushed.push({ name: 'recording-player', p }); return { mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => true, destroy() {} }; });
  g.key('left');
  g.key('ok');
  assert.deepEqual(g.pushed, [{ name: 'recording-player', p: { name: 'f.ts', title: 'One · Early News' } }]);
});
