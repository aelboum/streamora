// Start film (src/media/splash.mp4): a black layer over the app, which loads behind it. Samsung plays it with
// AVPlay (a <video> element did not show it there and can freeze AVPlay, STAGE-7E E3); Android with <video>.
// When it cannot be played the logo is shown for a moment. The TV has one decoder: whatever may play a
// stream at start waits for done(). Every way out (end, key, touch, error, hidden, time) releases it.
import type { PlaybackEngine } from '../player/engine.ts';

export interface SplashEvents { playing(): void; ended(): void; failed(): void }
/** Starts the film; returns what stops it and frees the decoder. */
export type SplashPlayer = (box: HTMLElement, on: SplashEvents) => () => void;

export interface SplashHandle {
  /** Runs fn once the film is gone and the decoder is free. */
  done(fn: () => void): void;
  finish(): void;
}

export interface SplashDeps {
  doc: Document;
  win: { addEventListener(t: string, f: (e: KeyboardEvent) => void, capture: boolean): void; removeEventListener(t: string, f: (e: KeyboardEvent) => void, capture: boolean): void };
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  /** null = no film (desktop browsers refuse autoplay with sound). */
  player: SplashPlayer | null;
  note?: (msg: string) => void;
}

/** The key press that opened the app must not skip the film. */
export const SKIP_AFTER_MS = 500;
/** No picture by then: the logo instead. */
export const START_MS = 4000;
export const LOGO_MS = 2500;
/** Longest time the film may show. */
export const MAX_MS = 8000;
/** Black (or logo) to app; the same time as the transition in base.css. */
export const FADE_MS = 800;
/** The app behind the layer is painted first, then the fade starts. */
const PAINT_MS = 60;
const RELEASE_MS = 150;
const HELD_MS = 1000;

/**
 * A film to try: an address, or one looked up at start (null = not there, try the next). `bad` is called
 * when it was there but did not play (a stored film, services/film-update.ts).
 */
export type FilmSource = string | { find(): Promise<string | null>; bad?(): void };

function sourceList(src: FilmSource | FilmSource[]): FilmSource[] {
  return Array.isArray(src) ? src.slice() : [src];
}

/** Plays the first film of the list that is there and plays; only when none does, failed. */
export function enginePlayer(engine: PlaybackEngine, src: FilmSource | FilmSource[]): SplashPlayer {
  const list = sourceList(src);
  return function (_box, on) {
    let gone = false;
    let at = -1;
    let failedAt = -1;
    function next(): void {
      if (gone) { return; }
      at++;
      if (at >= list.length) { on.failed(); return; }
      const s = list[at];
      const mine = at;
      const found: Promise<string | null> = typeof s === 'string' ? Promise.resolve(s) : s.find();
      found.then(function (u): Promise<void> | undefined {
        if (gone || mine !== at) { return undefined; }
        if (!u) { failedAt = mine; next(); return undefined; }
        engine.setRect(0, 0, 1920, 1080);
        return engine.load({ url: u, type: 'mp4', live: false }, { bufferSec: 0 }).then(undefined, function () { if (mine === at) { failed(); } });
      }, function () {
        if (!gone && mine === at) { failedAt = mine; next(); }
      });
    }
    // The engine may report one failure twice (an error event and the load promise).
    function failed(): void {
      if (gone || failedAt === at) { return; }
      failedAt = at;
      const s = list[at];
      if (s && typeof s !== 'string' && s.bad) { s.bad(); }
      next();
    }
    const off = engine.on(function (e) {
      if (gone) { return; }
      if (e.type === 'playing') { on.playing(); }
      if (e.type === 'ended') { on.ended(); }
      if (e.type === 'error') { failed(); }
    });
    next();
    return function () { gone = true; off(); engine.stop(); };
  };
}

/** Android's WebView draws a play sign in a video without a poster until its first picture. */
const NO_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * `src` may list several films: when one cannot be loaded the next is tried, and only the last one's
 * error counts as failed. (An app updated with "Update now" keeps the films of its last full
 * install: an APK without splash-portrait.mp4 then plays splash.mp4.)
 */
export function elementPlayer(doc: Document, src: FilmSource | FilmSource[]): SplashPlayer {
  const list = sourceList(src);
  return function (box, on) {
    const v = doc.createElement('video');
    let at = -1;
    let gone = false;
    let blob = '';
    function picture(): void { if (v.currentTime > 0) { on.playing(); } }
    function play(u: string): void {
      if (u.indexOf('blob:') === 0) { blob = u; }
      v.src = u;
    }
    function next(): void {
      if (gone) { return; }
      at++;
      if (at >= list.length) { on.failed(); return; }
      const s = list[at];
      if (typeof s === 'string') { play(s); return; }
      const mine = at;
      s.find().then(function (u) {
        if (gone || mine !== at) { return; }
        if (u) { play(u); } else { next(); }
      }, function () { if (!gone && mine === at) { next(); } });
    }
    function failed(): void {
      const s = list[at];
      if (s && typeof s !== 'string' && s.bad) { s.bad(); }
      next();
    }
    v.addEventListener('timeupdate', picture);
    v.addEventListener('ended', on.ended);
    v.addEventListener('error', failed);
    v.setAttribute('poster', NO_POSTER);
    v.setAttribute('autoplay', '');
    next();
    box.appendChild(v);
    return function () {
      gone = true;
      v.style.visibility = 'hidden';
      v.removeEventListener('error', failed);
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* already gone */ }
      if (blob && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        try { URL.revokeObjectURL(blob); } catch (e) { /* already gone */ }
      }
    };
  };
}

export function createSplash(d: SplashDeps): SplashHandle {
  const box = d.doc.getElementById('ss-splash');
  const waiting: Array<() => void> = [];
  let timer: unknown = null;
  let armTimer: unknown = null;
  let stop: (() => void) | null = null;
  let state: 'opening' | 'playing' | 'logo' | 'over' = 'opening';
  let free = false;
  let armed = false;
  let heldKey = -1;

  function note(m: string): void { if (d.note) { d.note('splash: ' + m); } }
  function limit(fn: () => void, ms: number): void {
    if (timer !== null) { d.clearTimer(timer); }
    timer = d.setTimer(fn, ms);
  }
  function detach(): void {
    d.win.removeEventListener('keydown', onKey, true);
    d.win.removeEventListener('keyup', onUp, true);
  }
  function onKey(e: KeyboardEvent): void {
    const over = state === 'over';
    if (over && e.keyCode !== heldKey) { return; }
    e.stopPropagation();
    e.preventDefault();
    if (over || !armed) { return; }
    heldKey = e.keyCode; // its repeats and its release do not reach the app either
    finish();
  }
  function onUp(e: KeyboardEvent): void {
    const over = state === 'over';
    if (over && e.keyCode !== heldKey) { return; }
    e.stopPropagation();
    if (over) { detach(); }
  }
  function onHidden(): void { if (d.doc.hidden) { end(true); } }
  function release(): void {
    const s = stop;
    stop = null;
    if (s) { s(); }
  }
  function ready(): void {
    free = true;
    const l = waiting.splice(0, waiting.length);
    for (let i = 0; i < l.length; i++) { l[i](); }
  }
  function finish(): void { end(false); }
  function remove(): void { if (box && box.parentNode) { box.parentNode.removeChild(box); } }
  /** The film is released at once; its black layer (or the logo) then fades to the app. */
  function end(now: boolean): void {
    if (state === 'over') { if (now) { remove(); } return; }
    const was = state;
    note('over after ' + state);
    state = 'over';
    if (timer !== null) { d.clearTimer(timer); }
    if (armTimer !== null) { d.clearTimer(armTimer); }
    const keep = was === 'logo' ? 'is-logo' : '';
    if (box) { box.className = keep; }
    release();
    d.doc.documentElement.className = d.doc.documentElement.className.replace(/\s*ss-splashing/, '');
    if (heldKey < 0) { detach(); } else { d.setTimer(detach, HELD_MS); }
    const fade = !now && !!d.player;
    if (fade) {
      d.setTimer(function () { if (box) { box.className = keep + ' is-out'; } }, PAINT_MS);
    } else {
      remove();
    }
    d.setTimer(function () {
      d.doc.removeEventListener('visibilitychange', onHidden);
      remove();
      ready();
    }, fade ? PAINT_MS + FADE_MS : RELEASE_MS);
  }
  function logo(why: string): void {
    if (state !== 'opening' && state !== 'playing') { return; }
    if (state === 'playing') { finish(); return; } // it was seen: no logo after it
    note('logo, ' + why);
    state = 'logo';
    release();
    if (box) { box.className = 'is-logo'; }
    limit(finish, LOGO_MS);
  }
  const events: SplashEvents = {
    playing: function () {
      if (state !== 'opening') { return; }
      note('playing');
      state = 'playing';
      if (box) { box.className = 'is-playing'; }
      limit(finish, MAX_MS);
    },
    ended: function () { finish(); },
    failed: function () { logo('failed'); }
  };

  if (!box) {
    state = 'over';
    free = true;
  } else if (!d.player) {
    finish();
  } else {
    d.doc.documentElement.className += ' ss-splashing';
    d.win.addEventListener('keydown', onKey, true);
    d.win.addEventListener('keyup', onUp, true);
    d.doc.addEventListener('visibilitychange', onHidden);
    box.addEventListener('click', finish);
    armTimer = d.setTimer(function () { armed = true; }, SKIP_AFTER_MS);
    limit(function () { logo('no picture'); }, START_MS);
    const s = d.player(box, events);
    if (state === 'opening' || state === 'playing') { stop = s; } else { s(); }
  }

  return {
    done: function (fn) { if (free) { fn(); } else { waiting.push(fn); } },
    finish: finish
  };
}
