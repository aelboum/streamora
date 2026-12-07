// Entry point bundled into dist/<mode>/app.js. All logic lives in bootstrap.ts (tested on Windows);
// this file only wires the real window, document and timers.
import { buildInfo } from './build-info.ts';
import { detectPlatform } from './platform/detect.ts';
import type { PlatformWindow } from './platform/platform.ts';
import { createAppContext, startApp } from './bootstrap.ts';
import { createDomHost } from './dom-host.ts';
import { installErrorBoundary } from './errors.ts';
import type { ErrorTarget } from './errors.ts';
import { createSplash, elementPlayer, enginePlayer } from './splash.ts';
import type { SplashDeps, SplashPlayer } from './splash.ts';
import { filmSources } from '../services/film-update.ts';
import type { BootHooks } from './boot-core.ts';
import { clear } from '../utils/dom.ts';
// In release builds scripts/build.mjs swaps this module for dev-hooks.release.ts (a no-op).
import { installDevTools } from '../dev/dev-hooks.ts';
import { createAvplayEngine } from '../player/avplay-engine.ts';
import type { AvplayHost } from '../player/avplay-engine.ts';
import { createAndroidEngine } from '../player/android-engine.ts';
import type { AndroidPlayerHost } from '../player/android-engine.ts';

function showFatal(message: string): void {
  const layer = document.getElementById('ss-splash');
  if (layer && layer.parentNode) { layer.parentNode.removeChild(layer); document.documentElement.className = ''; } // never hide the error
  const el = document.getElementById('ss-boot-status');
  if (el) {
    el.className = 'ss-boot-status ss-status--error';
    el.textContent = 'EliteStream could not start: ' + message;
  }
}

/** The loader (boot.ts). */
function loader(): BootHooks | undefined { return (window as unknown as { __esBoot?: BootHooks }).__esBoot; }
/** An update counts as started when the app still runs after this time. */
const GOOD_START_MS = 5000;

function start(): void {
  const root = document.getElementById('ss-root');
  if (!root) {
    showFatal('missing #ss-root element');
    return;
  }
  try {
    const build = buildInfo();
    const platform = detectPlatform(window as unknown as PlatformWindow);
    const now = function () { return Date.now(); };
    const ctx = createAppContext({
      platform: platform,
      build: build,
      now: now,
      setTimer: function (fn, ms) { return setTimeout(fn, ms); },
      clearTimer: function (h) { clearTimeout(h as number); },
      restart: function () { location.reload(); },
      engineFactory: function (log) {
        return platform.name === 'android' ? createAndroidEngine(window as unknown as AndroidPlayerHost) : createAvplayEngine(window as unknown as AvplayHost, log);
      }
    });
    installErrorBoundary(window as unknown as ErrorTarget, ctx.log.child('global'), function () { /* logged; UI keeps running */ });
    let film: SplashPlayer | null = null;
    const packageUri = platform.packageUri;
    if (platform.name === 'android') {
      // A phone held upright gets the portrait cut of the film (same design laid out for a phone);
      // a TV or a turned phone the 16:9 film. An APK installed before 0.3.11 has no portrait film
      // (only app.js / app.css arrive with "Update now"): then the 16:9 film plays.
      // A film that came with "Update now" goes first (services/film-update.ts).
      const upright = window.innerHeight > window.innerWidth;
      film = elementPlayer(document, filmSources({
        local: platform.localStore, files: platform.films, films: build.films, version: build.version,
        installed: function (n) { return n; }
      }, upright ? ['splash-portrait.mp4', 'splash.mp4'] : ['splash.mp4']));
    } else if (ctx.engine && packageUri) {
      film = enginePlayer(ctx.engine, filmSources({
        local: platform.localStore, files: platform.films, films: build.films, version: build.version,
        installed: function (n) { return { find: function () { return packageUri(n); } }; }
      }, ['splash.mp4']));
    }
    const splash = createSplash({
      doc: document, win: window as unknown as SplashDeps['win'], player: film,
      note: function (m) { ctx.log.info(m); },
      setTimer: function (fn, ms) { return setTimeout(fn, ms); }, clearTimer: function (h) { clearTimeout(h as number); }
    });
    clear(root);
    const started = startApp(ctx, createDomHost(document, root), document, now, undefined, splash.done);
    const boot = loader();
    if (boot) { setTimeout(function () { boot.ok(); }, GOOD_START_MS); }
    installDevTools({ log: ctx.log, platform: platform, build: build, app: { ctx: ctx, started: started, root: root } });
  } catch (e) {
    const failed = loader();
    if (failed && failed.failed()) { return; } // an update: back to the installed app
    showFatal(e instanceof Error ? e.message : String(e));
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
