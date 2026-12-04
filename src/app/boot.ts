// Loader bundled into dist/<mode>/boot.js: starts app.js, or a newer signed update kept on the device
// (decisions: boot-core.ts). Scripts and styles of an update run from blob: addresses, the only
// addition to the content security policy.
import { boot } from './boot-core.ts';
import type { BootHooks } from './boot-core.ts';
import { bootDevice } from './platform/boot-device.ts';
import type { PlatformWindow } from './platform/platform.ts';
import { UPDATE_PUBLIC_KEY } from './update-key.ts';

function blobUrl(text: string, type: string): string {
  return URL.createObjectURL(new Blob([text], { type: type }));
}

function addScript(src: string, loaded: () => void, failed: () => void): void {
  const s = document.createElement('script');
  s.onload = loaded;
  s.onerror = failed;
  s.src = src;
  document.body.appendChild(s);
}

(function () {
  const w = window as unknown as { __esBoot?: BootHooks };
  let device: ReturnType<typeof bootDevice> = { app: '', files: null, local: null };
  try { device = bootDevice(window as unknown as PlatformWindow); } catch (e) { /* the installed app */ }
  w.__esBoot = boot({
    local: device.local, files: device.files, app: device.app, installed: __SS_VERSION__, key: UPDATE_PUBLIC_KEY,
    launchInstalled: function () {
      addScript('app.js', function () { /* runs */ }, function () {
        const el = document.getElementById('ss-boot-status');
        if (el) { el.textContent = 'EliteStream could not start.'; }
      });
    },
    launchUpdate: function (p, failed) {
      const base = location.href.replace(/[?#].*$/, '').replace(/[^\/]*$/, '');
      // Addresses in a blob: style sheet have no folder of their own.
      const css = p.css.replace(/url\((['"]?)(?!data:|[a-z]+:|\/)/g, function (_m, q) { return 'url(' + q + base; });
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      const old = document.querySelector('link[rel="stylesheet"]');
      let gone = false;
      link.onerror = function () { if (!gone) { gone = true; failed(); } };
      link.onload = function () {
        if (gone) { return; }
        gone = true;
        if (old && old.parentNode) { old.parentNode.removeChild(old); }
        addScript(blobUrl(p.js, 'text/javascript'), function () { /* reports itself */ }, failed);
      };
      link.href = blobUrl(css, 'text/css');
      document.head.appendChild(link);
    },
    reload: function () { location.reload(); },
    setTimer: function (fn, ms) { setTimeout(fn, ms); }
  });
})();
