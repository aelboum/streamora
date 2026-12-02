// Speed test (2026-12-02): pieces are downloaded for a limited time and dropped; speed, response time,
// failures and stopping; the speed test screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureSpeed, speedLevel, formatMbps, CHUNK, RUN_MS, IDLE_MS, SPEED_URL } from '../../src/services/speed-test.ts';
import { createSpeedScreen, meterAngle } from '../../src/screens/speed-screen.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createDiagnosticsScreen } from '../../src/screens/diagnostics-screen.ts';
import { createFakeClock, flush } from '../fakes/fake-clock.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';

/** Answers after `delay` ms, then `rate` bytes every 100 ms. */
function net(clock, { delay = 50, rate = 250000, status = 200, size = CHUNK, silent = false } = {}) {
  const log = { urls: [], ranges: [], aborted: 0 };
  const factory = () => {
    const x = {
      readyState: 0, status: 0, responseText: '', timeout: 0,
      open(m, u) { log.urls.push(u); }, setRequestHeader(k, v) { log.ranges.push(v); }, overrideMimeType() {},
      abort() { log.aborted++; x.dead = true; },
      send() {
        if (silent) { return; }
        clock.setTimer(() => {
          if (x.dead) { return; }
          x.status = status; x.readyState = 2;
          if (x.onreadystatechange) { x.onreadystatechange(); }
          let n = 0;
          const tick = () => {
            if (x.dead || !x.onprogress) { return; }
            n = Math.min(size, n + rate);
            x.onprogress({ loaded: n });
            if (n >= size) { x.readyState = 4; if (x.onreadystatechange) { x.onreadystatechange(); } return; }
            clock.setTimer(tick, 100);
          };
          clock.setTimer(tick, 100);
        }, delay);
      }
    };
    return x;
  };
  return { factory, log };
}
async function run(opts, range = false) {
  const clock = createFakeClock(1000);
  const n = net(clock, opts);
  const r = measureSpeed({ xhrFactory: n.factory, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer }, range ? 'http://example.invalid/m.mkv' : SPEED_URL, range);
  let out = null;
  r.result.then((v) => { out = v; });
  for (let i = 0; i < 400 && !out; i++) { clock.advance(50); await flush(); }
  return { out, log: n.log, clock };
}

test('speed: 250 kB per 100 ms is 20 Mbps; pieces follow each other for about 8 s; response time is separate', async () => {
  const { out, log, clock } = await run({});
  assert.equal(out.ok, true);
  assert.ok(Math.abs(out.mbps - 20) < 1, String(out.mbps));
  assert.equal(out.pingMs, 50);
  assert.equal(out.jitterMs, 0);
  assert.ok(out.peakMbps >= out.mbps && out.peakMbps < 21);
  assert.ok(out.ms >= 7500);
  assert.ok(log.urls.length >= 3);
  assert.ok(log.urls.every((u) => u.indexOf(SPEED_URL + CHUNK) === 0));
  assert.ok(clock.now() - 1000 <= RUN_MS + 500);
});

test('speed: the provider file is asked in byte ranges; a slow line is measured and ends in time', async () => {
  const { out, log } = await run({ rate: 12500 }, true);
  assert.equal(out.ok, true);
  assert.ok(Math.abs(out.mbps - 1) < 0.2, String(out.mbps));
  assert.deepEqual(log.ranges, ['bytes=0-' + (CHUNK - 1)]);
  assert.equal(log.aborted, 1, 'the piece that was running is stopped');
  const fast = await run({ rate: 2000000 }, true);
  assert.equal(fast.log.ranges[1], 'bytes=' + CHUNK + '-' + (2 * CHUNK - 1));
  assert.ok(fast.out.mbps > 100);
});

test('speed: an error status, a server that never answers and a stop give no result', async () => {
  assert.equal((await run({ status: 403 })).out.ok, false);
  const s = await run({ silent: true });
  assert.equal(s.out.ok, false);
  assert.ok(s.clock.now() - 1000 <= IDLE_MS + 500);
  const clock = createFakeClock(0);
  const n = net(clock, {});
  const r = measureSpeed({ xhrFactory: n.factory, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer }, SPEED_URL, false);
  clock.advance(600);
  r.stop();
  assert.equal((await r.result).ok, false);
  assert.equal(n.log.aborted, 1);
});

test('speed: levels and text', () => {
  assert.deepEqual([40, 25, 12, 6, 3, 1].map(speedLevel), ['4k', '4k', 'fhd', 'hd', 'sd', 'low']);
  assert.equal(formatMbps(7.04), '7.0 Mbps');
  assert.equal(formatMbps(143.6), '144 Mbps');
});

test('speed: the diagnostics button opens the speed test screen', () => {
  const doc = createFakeDocument();
  let opened = 0;
  const screen = createDiagnosticsScreen(doc, { title: 't', lines: () => [], recentLog: () => [], speed: { label: 'Speed test', open: () => { opened++; } } }, { openOverlay() {} });
  screen.mount({ element: doc.createElement('div') });
  screen.onKey({ key: 'right', repeat: false });
  screen.onKey({ key: 'ok', repeat: false });
  assert.equal(opened, 1);
  screen.destroy();
});

test('speed: meter scale', () => {
  assert.equal(meterAngle(0), -120);
  assert.equal(meterAngle(25), 0);
  assert.equal(meterAngle(500), 120);
  assert.equal(meterAngle(9000), 120);
  assert.ok(meterAngle(7) > meterAngle(5) && meterAngle(7) < meterAngle(10));
});

function speedScreen({ providerRate = 100000, url = 'http://example.invalid/secret/user/m.mkv' } = {}) {
  const doc = createFakeDocument();
  const clock = createFakeClock(1000);
  const fast = net(clock, { rate: 1000000 });
  const slow = net(clock, { rate: providerRate });
  let which = 0;
  const logs = [];
  const screen = createSpeedScreen({
    doc, t: createTranslator('en'),
    speed: { xhrFactory: () => (which ? slow : fast).factory(), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
    source: () => { which = 1; return Promise.resolve(url); },
    facts: () => Promise.resolve([{ label: 'Network', value: 'Wi-Fi' }, { label: 'Connections allowed', value: '1' }]),
    log: (a, b) => logs.push([a, b])
  }, {});
  const root = doc.createElement('div');
  screen.mount({ element: root });
  const go = async (ms) => { for (let i = 0; i < ms / 50; i++) { clock.advance(50); await flush(); } };
  return { screen, root, go, logs, fast, slow, ok: () => screen.onKey({ key: 'ok', repeat: false }) };
}

test('speed screen: nothing starts by itself; internet then provider, details, qualities, verdict and facts; the URL is not shown', async () => {
  const s = speedScreen();
  await s.go(2000);
  assert.equal(s.fast.log.urls.length, 0);
  s.ok();
  await s.go(1500);
  assert.equal(s.root.findAll('ss-meter__state')[0].textContent, 'Measuring…');
  assert.ok(s.root.findAll('ss-meter__mark').some((m) => /is-lit/.test(m.className)), 'the meter moves');
  await s.go(18000);
  const text = s.root.textContent;
  assert.deepEqual(s.root.findAll('ss-meter__state').map((x) => x.textContent), ['Done', 'Done']);
  assert.ok(Math.abs(parseFloat(s.root.findAll('ss-meter__value')[0].textContent) - 67) < 5, text); // 4 MiB in five steps of 100 ms
  assert.ok(Math.abs(parseFloat(s.root.findAll('ss-meter__value')[1].textContent) - 8) < 1, text);
  for (const w of ['Average', 'Peak', 'Response', 'Jitter', 'Data used', 'Duration', 'Network: Wi-Fi', 'Connections allowed: 1', 'the limit is at the provider']) { assert.ok(text.indexOf(w) >= 0, w + ' in ' + text); }
  assert.deepEqual(s.root.findAll('ss-speed__chip').map((c) => /is-yes/.test(c.className)), [true, true, false, false]);
  assert.equal(text.indexOf('secret'), -1);
  assert.equal(s.logs.length, 1);
  assert.equal(s.root.findAll('ss-button')[0].textContent, 'Test again');
  s.screen.destroy();
});

test('speed screen: OK stops a running test, leaving stops it too; without a movie only the internet is judged', async () => {
  const s = speedScreen();
  s.ok();
  await s.go(1000);
  s.ok();
  assert.equal(s.fast.log.aborted, 1);
  assert.equal(s.root.findAll('ss-button')[0].textContent, 'Start');
  s.ok();
  await s.go(1000);
  s.screen.onHide();
  assert.equal(s.fast.log.aborted, 2);
  await s.go(20000);
  assert.equal(s.logs.length, 0);
  s.screen.destroy();
  const m = speedScreen({ url: null });
  m.ok();
  await m.go(12000);
  assert.ok(m.root.textContent.indexOf('needs an Xtream playlist') >= 0);
  assert.equal(m.root.findAll('ss-speed__chip').length, 4);
  assert.deepEqual(m.logs[0][1], -1);
  m.screen.destroy();
});
