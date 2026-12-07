// Start film: every way out removes it and frees the decoder before a stream may open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSplash, elementPlayer, enginePlayer, SKIP_AFTER_MS, START_MS, LOGO_MS, MAX_MS, FADE_MS } from '../../src/app/splash.ts';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

function target() {
  const l = {};
  return {
    addEventListener(t, f) { (l[t] = l[t] || []).push(f); },
    removeEventListener(t, f) { l[t] = (l[t] || []).filter((x) => x !== f); },
    fire(t, e) { (l[t] || []).slice().forEach((f) => f(e)); }
  };
}
function setup(play = true, present = true) {
  const clock = createFakeClock(1000);
  const box = { ...target(), className: '', parentNode: { removeChild() { box.gone = true; } } };
  const doc = { ...target(), hidden: false, documentElement: { className: 'x' }, getElementById: () => (present ? box : null) };
  const win = target();
  const fe = createFakeEngine();
  const s = createSplash({ doc, win, player: play ? enginePlayer(fe.engine, { find: () => (play === 'nofile' ? Promise.reject(new Error('x')) : Promise.resolve('file:///p/splash.mp4')) }) : null, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  let done = 0;
  s.done(() => done++);
  const key = (type, keyCode) => { const e = { keyCode, stopped: false, stopPropagation() { e.stopped = true; }, preventDefault() {} }; win.fire(type, e); return e.stopped; };
  return { clock, box, doc, fe, key, done: () => done, stops: () => fe.calls.filter((c) => c.op === 'stop').length };
}
const tick = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); } };

test('splash: AVPlay plays it full screen; the layer opens at the first picture; the decoder is free before a stream may open', async () => {
  const e = setup(); await tick();
  assert.deepEqual(e.fe.calls, [{ op: 'load', url: 'file:///p/splash.mp4', bufferSec: 0 }]);
  assert.deepEqual(e.fe.rects, [[0, 0, 1920, 1080]]);
  assert.match(e.doc.documentElement.className, /ss-splashing/);
  assert.equal(e.box.className, '');
  e.fe.prepared(); e.fe.picture();
  assert.equal(e.box.className, 'is-playing');
  e.clock.advance(START_MS + 1000);
  assert.ok(!e.box.gone, 'the start limit no longer counts');
  e.fe.emit({ type: 'ended' });
  // Black layer, decoder released, the app shown behind it; only then the fade.
  assert.deepEqual([!!e.box.gone, e.box.className, e.stops(), e.done(), e.doc.documentElement.className], [false, '', 1, 0, 'x']);
  e.clock.advance(100);
  assert.match(e.box.className, /is-out/);
  assert.ok(!e.box.gone);
  e.clock.advance(FADE_MS);
  assert.deepEqual([e.box.gone, e.done()], [true, 1]);
  e.fe.emit({ type: 'error', code: 'unknown' }); e.clock.advance(20000);
  assert.deepEqual([e.done(), e.stops()], [1, 1], 'a later stream is never stopped');
  assert.equal(e.key('keydown', 13), false, 'keys go to the app again');
});

test('splash: a key skips it and never reaches the app; the key that opened the app does not skip', async () => {
  const e = setup(); await tick();
  assert.equal(e.key('keydown', 13), true);
  assert.ok(!e.box.gone);
  e.clock.advance(SKIP_AFTER_MS + 1);
  assert.equal(e.key('keydown', 13), true);
  assert.equal(e.stops(), 1);
  assert.equal(e.key('keydown', 13), true, 'held key');
  assert.equal(e.key('keydown', 40), false, 'another key works');
  assert.equal(e.key('keyup', 13), true);
  assert.equal(e.key('keydown', 13), false);
});

test('splash: no file, refused, no picture: the logo for a moment, decoder released at once', async () => {
  for (const [mode, out] of [['nofile', () => {}], [true, (e) => e.fe.failPrepare('format')], [true, (e) => e.clock.advance(START_MS + 1)]]) {
    const e = setup(mode); await tick(); out(e); await tick();
    assert.deepEqual([e.box.className, e.stops(), !!e.box.gone], ['is-logo', 1, false]);
    e.clock.advance(LOGO_MS + 1); e.clock.advance(100);
    assert.equal(e.box.className, 'is-logo is-out', 'the logo fades out');
    e.clock.advance(FADE_MS);
    assert.deepEqual([e.box.gone, e.done(), e.stops()], [true, 1, 1]);
  }
});

test('splash: too long, an error while it plays, hidden, touch, no film and no markup all go on', async () => {
  for (const out of [(e) => e.clock.advance(MAX_MS + 1), (e) => e.fe.emit({ type: 'error', code: 'unknown' }), (e) => { e.doc.hidden = true; e.doc.fire('visibilitychange'); }, (e) => e.box.fire('click')]) {
    const e = setup(); await tick(); e.fe.prepared(); e.fe.picture();
    out(e); e.clock.advance(1000);
    assert.deepEqual([e.box.gone, e.done(), e.stops()], [true, 1, 1]);
  }
  const b = setup(false); b.clock.advance(200);
  assert.deepEqual([b.box.gone, b.done()], [true, 1]);
  assert.equal(setup(true, false).done(), 1);
});

test('splash: hidden while it fades removes the layer at once', async () => {
  const e = setup(); await tick(); e.fe.prepared(); e.fe.picture();
  e.fe.emit({ type: 'ended' }); e.clock.advance(100);
  e.doc.hidden = true; e.doc.fire('visibilitychange');
  assert.ok(e.box.gone);
});

test('splash on Android: no play sign (placeholder poster), shown from the first picture', () => {
  const attrs = {};
  const v = { ...target(), currentTime: 0, style: {}, setAttribute(k, x) { attrs[k] = x; }, removeAttribute(k) { delete attrs[k]; }, pause() {}, load() {} };
  const seen = [];
  const stop = elementPlayer({ createElement: () => v }, 'splash.mp4')({ appendChild() {} }, { playing: () => seen.push('playing'), ended: () => seen.push('ended'), failed: () => seen.push('failed') });
  assert.match(attrs.poster, /^data:image\/gif/);
  v.fire('playing'); v.fire('timeupdate');
  assert.deepEqual(seen, [], 'playing without a picture does not show it');
  v.currentTime = 0.1; v.fire('timeupdate');
  v.fire('ended');
  assert.deepEqual(seen, ['playing', 'ended']);
  stop();
  assert.equal(v.style.visibility, 'hidden');
});

// 0.3.11: an app updated with "Update now" keeps the films of its last full install, so an older APK
// has no splash-portrait.mp4: the 16:9 film plays instead of the logo.
test('splash on Android: a missing film falls back to the next one; only the last error fails', () => {
  const attrs = {};
  const srcs = [];
  const v = { ...target(), currentTime: 0, style: {}, setAttribute(k, x) { attrs[k] = x; }, removeAttribute(k) { delete attrs[k]; }, pause() {}, load() {} };
  Object.defineProperty(v, 'src', { set(x) { srcs.push(x); }, get() { return srcs[srcs.length - 1]; } });
  const seen = [];
  const on = { playing: () => seen.push('playing'), ended: () => seen.push('ended'), failed: () => seen.push('failed') };
  elementPlayer({ createElement: () => v }, ['splash-portrait.mp4', 'splash.mp4'])({ appendChild() {} }, on);
  assert.deepEqual(srcs, ['splash-portrait.mp4']);
  v.fire('error');
  assert.deepEqual(srcs, ['splash-portrait.mp4', 'splash.mp4'], 'the 16:9 film is tried');
  assert.deepEqual(seen, [], 'not failed yet');
  v.currentTime = 0.1; v.fire('timeupdate'); v.fire('ended');
  assert.deepEqual(seen, ['playing', 'ended']);
  v.fire('error');
  assert.deepEqual(seen, ['playing', 'ended', 'failed'], 'the last film failing is reported');
});

// Film through "Update now" (services/film-update.ts): the stored film goes first; when it does not
// play it is marked bad and the installed film plays; only when none plays, the logo.
test('splash on Samsung: a stored film that fails is marked bad and the installed film plays', async () => {
  const fe = createFakeEngine();
  const seen = [];
  let bad = 0;
  const on = { playing: () => seen.push('playing'), ended: () => seen.push('ended'), failed: () => seen.push('failed') };
  const stop = enginePlayer(fe.engine, [
    { find: () => Promise.resolve('file:///private/film-splash.mp4'), bad: () => bad++ },
    { find: () => Promise.resolve('file:///package/splash.mp4') }
  ])({}, on);
  await tick();
  assert.deepEqual(fe.loads().map((c) => c.url), ['file:///private/film-splash.mp4']);
  fe.emit({ type: 'error', code: 'decode' });
  fe.failPrepare('decode'); // the same failure reported twice: tried once more, not twice
  await tick();
  assert.equal(bad, 1);
  assert.deepEqual(fe.loads().map((c) => c.url), ['file:///private/film-splash.mp4', 'file:///package/splash.mp4']);
  assert.deepEqual(seen, []);
  fe.picture();
  assert.deepEqual(seen, ['playing']);
  stop();
});

test('splash on Samsung: a film that is not there is skipped (not bad); none left = failed', async () => {
  const fe = createFakeEngine();
  const seen = [];
  let bad = 0;
  enginePlayer(fe.engine, [
    { find: () => Promise.resolve(null), bad: () => bad++ },
    { find: () => Promise.reject(new Error('no file')) }
  ])({}, { playing() {}, ended() {}, failed: () => seen.push('failed') });
  await tick();
  assert.equal(fe.loads().length, 0);
  assert.equal(bad, 0);
  assert.deepEqual(seen, ['failed']);
});

test('splash on Android: a stored film (looked up at start) goes first; an error marks it bad and the next plays', async () => {
  const srcs = [];
  const v = { ...target(), currentTime: 0, style: {}, setAttribute() {}, removeAttribute() {}, pause() {}, load() {} };
  Object.defineProperty(v, 'src', { set(x) { srcs.push(x); }, get() { return srcs[srcs.length - 1]; } });
  let bad = 0;
  const seen = [];
  const stop = elementPlayer({ createElement: () => v }, [
    { find: () => Promise.resolve('blob:film-1'), bad: () => bad++ },
    'splash-portrait.mp4'
  ])({ appendChild() {} }, { playing() {}, ended() {}, failed: () => seen.push('failed') });
  await tick();
  assert.deepEqual(srcs, ['blob:film-1']);
  v.fire('error');
  assert.equal(bad, 1);
  assert.deepEqual(srcs, ['blob:film-1', 'splash-portrait.mp4']);
  assert.deepEqual(seen, []);
  stop();
});

test('2026-12-04 regression: nothing of the app shows through the film, not even a focused card title', async () => {
  const { readFileSync } = await import('node:fs');
  const css = (name) => readFileSync(new URL('../../src/styles/' + name, import.meta.url), 'utf8');
  // The app is hidden with opacity, which no descendant can undo ("visibility: visible" on a child can).
  assert.match(css('base.css'), /html\.ss-splashing #ss-root \{[^}]*opacity: 0;/);
  // The rule that leaked the "Continue watching" title on the left during the film.
  assert.match(css('shell.css'), /\.ss-cont__item\.is-focused \.ss-cont__meta \{ visibility: visible; \}/, 'still there, so the opacity is needed');
});
