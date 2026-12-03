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

function guide(reminders, catchupDays, withSearch) {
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
  router.register('tv-guide', (p, nav) => createTvGuideScreen({ doc, t, epg, now: () => NOW, setTimer: () => 0, clearTimer: () => {}, reminders }, p, nav));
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
