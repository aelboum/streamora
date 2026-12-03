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
      engineFactory: function (log) {
        return platform.name === 'android' ? createAndroidEngine(window as unknown as AndroidPlayerHost) : createAvplayEngine(window as unknown as AvplayHost, log);
      }
    });
    installErrorBoundary(window as unknown as ErrorTarget, ctx.log.child('global'), function () { /* logged; UI keeps running */ });
    let film: SplashPlayer | null = null;
    const packageUri = platform.packageUri;
    if (platform.name === 'android') {
      film = elementPlayer(document, 'splash.mp4');
    } else if (ctx.engine && packageUri) {
      film = enginePlayer(ctx.engine, function () { return packageUri('splash.mp4'); });
    }
    const splash = createSplash({
      doc: document, win: window as unknown as SplashDeps['win'], player: film,
      note: function (m) { ctx.log.info(m); },
      setTimer: function (fn, ms) { return setTimeout(fn, ms); }, clearTimer: function (h) { clearTimeout(h as number); }
    });
    clear(root);
    const started = startApp(ctx, createDomHost(document, root), document, now, undefined, splash.done);
    installDevTools({ log: ctx.log, platform: platform, build: build, app: { ctx: ctx, started: started, root: root } });
  } catch (e) {
    showFatal(e instanceof Error ? e.message : String(e));
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
