// Samsung Tizen TV implementation of the Platform interface.
import type { Platform, PlatformCapabilities, PlatformInfo, PlatformWindow } from './platform.ts';
import { createWebCrypto, createWebLocalStore, createXhrFactory, listenKeyEvents, listenNetwork, listenVisibility } from './common.ts';
import type { WebCryptoLike } from './common.ts';
import { createTizenFileStore, createTizenFilmFiles } from './tizen-file-store.ts';
import { createTizenKeyStore } from './tizen-key-store.ts';
import { createTizenUsbDrive } from './tizen-usb-drive.ts';
import { createTizenRecordDrive } from './tizen-record-drive.ts';

export function createTizenPlatform(win: PlatformWindow): Platform {
  const api = win.tizen as TizenApi;
  const fileStore = api.filesystem ? createTizenFileStore(api.filesystem) : null;
  const keyStore = api.keymanager ? createTizenKeyStore(api.keymanager) : null;
  // AI-05: USB drive for translated subtitles (EliteStream/Subtitles/).
  const externalDrive = api.filesystem && api.filesystem.listStorages ? createTizenUsbDrive(api.filesystem) : null;
  const recordDrive = api.filesystem && api.filesystem.listStorages ? createTizenRecordDrive(api.filesystem, function (fn, ms) { return setTimeout(fn, ms); }) : null;
  const crypto = createWebCrypto(win.crypto as unknown as WebCryptoLike);
  const localStore = win.localStorage ? createWebLocalStore(win.localStorage) : null;
  const xhr = createXhrFactory(win);

  function platformVersion(): string {
    try {
      return String(api.systeminfo.getCapability('http://tizen.org/feature/platform.version'));
    } catch (e) {
      return 'unknown';
    }
  }

  return {
    name: 'tizen',
    info: function (): PlatformInfo {
      return {
        name: 'tizen',
        platformVersion: platformVersion(),
        width: win.innerWidth,
        height: win.innerHeight,
        userAgent: win.navigator.userAgent,
        language: win.navigator.language || ''
      };
    },
    capabilities: function (): PlatformCapabilities {
      return {
        appLifecycle: !!(api.application && api.application.getCurrentApplication),
        keyRegistration: !!api.tvinputdevice,
        avplay: !!(win.webapis && win.webapis.avplay),
        fileStore: !!fileStore,
        secureKeyStore: !!keyStore,
        webCrypto: !!crypto
      };
    },
    memory: function () {
      const mb = function (fn: (() => number) | undefined): number {
        try { return fn ? Math.round(fn.call(api.systeminfo) / 1048576) : -1; } catch (e) { return -1; }
      };
      return { availableMB: mb(api.systeminfo.getAvailableMemory), totalMB: mb(api.systeminfo.getTotalMemory) };
    },
    storage: function () {
      return new Promise(function (resolve) {
        const si = api.systeminfo;
        if (!si.getPropertyValue) { resolve([]); return; }
        const mb = function (v: unknown): number { return typeof v === 'number' && v >= 0 ? Math.round(v / 1048576) : -1; };
        try {
          si.getPropertyValue('STORAGE', function (value: unknown) {
            const raw = value ? (value as { units?: unknown }).units : null;
            const units: unknown[] = raw instanceof Array ? raw : [];
            const out: Array<{ type: string; totalMB: number; availableMB: number }> = [];
            for (let i = 0; i < units.length; i++) {
              const u = units[i] as { type?: unknown; capacity?: unknown; availableCapacity?: unknown };
              out.push({ type: String(u.type || 'unknown'), totalMB: mb(u.capacity), availableMB: mb(u.availableCapacity) });
            }
            resolve(out);
          }, function () { resolve([]); });
        } catch (e) {
          resolve([]);
        }
      });
    },
    networkType: function () {
      return new Promise(function (resolve) {
        const si = api.systeminfo;
        if (!si.getPropertyValue) { resolve(''); return; }
        try {
          si.getPropertyValue('NETWORK', function (v: unknown) {
            const n = v ? (v as { networkType?: unknown }).networkType : '';
            resolve(typeof n === 'string' && /^[A-Z0-9_]{1,12}$/.test(n) && n !== 'UNKNOWN' && n !== 'NONE' ? n : '');
          }, function () { resolve(''); });
        } catch (e) {
          resolve('');
        }
      });
    },
    exit: function () {
      api.application.getCurrentApplication().exit();
    },
    onVisibilityChange: function (cb) { return listenVisibility(win, cb); },
    onNetworkChange: function (cb) { return listenNetwork(win, cb); },
    keys: {
      registerKeys: function (names) {
        const ok: string[] = [];
        if (!api.tvinputdevice) {
          return ok;
        }
        for (let i = 0; i < names.length; i++) {
          try {
            api.tvinputdevice.registerKey(names[i]);
            ok.push(names[i]);
          } catch (e) { /* key not supported on this model */ }
        }
        return ok;
      },
      onKeyDown: function (cb) { return listenKeyEvents(win, 'keydown', cb); },
      onKeyUp: function (cb) { return listenKeyEvents(win, 'keyup', cb); }
    },
    localStore: localStore,
    fileStore: fileStore,
    externalDrive: externalDrive,
    recordDrive: recordDrive,
    packageUri: function (name) {
      return new Promise<string>(function (resolve, reject) {
        const fs = api.filesystem;
        if (!fs) { reject(new Error('no filesystem')); return; }
        fs.resolve('wgt-package/' + name, function (f) {
          const u = f.toURI ? f.toURI() : '';
          if (u) { resolve(u); } else { reject(new Error('no address')); }
        }, function (e) { reject(new Error(String(e && e.name))); }, 'r');
      });
    },
    films: api.filesystem ? createTizenFilmFiles(api.filesystem) : null,
    keyStore: keyStore,
    crypto: crypto,
    xhrFactory: xhr
  };
}
