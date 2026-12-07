// Android (TV and phone) implementation of the Platform interface (Stage 8). The app runs in a
// WebView of the android/ project; the native side injects two bridges (platform.ts):
//   ElitePlatform: private files, Android-Keystore-encrypted secrets, memory, exit, device type;
//   ElitePlayer:   Media3 ExoPlayer on a surface behind the transparent WebView (android-engine.ts).
// Keys: the activity turns remote/D-pad/back/media keys into the TV key codes the app already uses
// (keys.ts) and calls window.__eliteKey(code, down); the WebView never sees them, so there are no
// duplicates. Visibility: window.__eliteVisible(visible) from onPause/onResume.
// Touch (phones, touch TVs): a tap moves the focus to the tapped item with arrow keys and presses
// OK; a swipe sends arrow keys (one per ~120 px). Every screen keeps its remote navigation, so
// touch adds no second navigation model.
import type { AndroidPlatformBridge, DeviceControl, FileStore, KeyStore, Platform, PlatformWindow, RawKeyEvent } from './platform.ts';
import { checkAlias, checkFileName, createWebCrypto, createWebLocalStore, createXhrFactory, listenNetwork } from './common.ts';
import type { WebCryptoLike } from './common.ts';
import { createMemoryKeyStore } from './memory-stores.ts';
import { textFilmFiles } from '../../services/film-update.ts';

/** API level from the bridge's version string "Android 9 (API 28)"; 0 when unknown. */
export function androidApiLevel(version: string): number {
  const m = /\(API (\d+)\)/.exec(version || '');
  return m ? parseInt(m[1], 10) : 0;
}

interface EliteWindow {
  __eliteKey?: (code: number, down: boolean) => void;
  __eliteVisible?: (visible: boolean) => void;
}

/**
 * CP2 F11: a Java @JavascriptInterface method that returns a null String reaches JavaScript as
 * `undefined`, not `null` (seen on the Philips QM164E, WebView 119). FileStore.read and
 * KeyStore.load promise `null` for "absent", so the bridge results are normalised here.
 */
export function bridgeString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

export function bridgeFileStore(b: AndroidPlatformBridge): FileStore {
  function call<T>(fn: () => T): Promise<T> {
    try { return Promise.resolve(fn()); } catch (e) { return Promise.reject(e instanceof Error ? e : new Error(String(e))); }
  }
  return {
    atomicReplace: true, // PlatformBridge.fileWrite writes a temp file and renames it
    read: function (name) { checkFileName(name); return call(function () { return bridgeString(b.fileRead(name)); }); },
    write: function (name, text) {
      checkFileName(name);
      return call(function () { if (!b.fileWrite(name, text)) { throw new Error('write failed'); } });
    },
    remove: function (name) { checkFileName(name); return call(function () { b.fileRemove(name); }); },
    list: function () { return call(function () { return JSON.parse(b.fileList()) as string[]; }); }
  };
}

export function bridgeKeyStore(b: AndroidPlatformBridge): KeyStore {
  return {
    persistent: true,
    save: function (alias, value) {
      checkAlias(alias);
      try { if (!b.keySave(alias, value)) { return Promise.reject(new Error('key save failed')); } } catch (e) { return Promise.reject(e); }
      return Promise.resolve();
    },
    load: function (alias) {
      checkAlias(alias);
      try { return Promise.resolve(bridgeString(b.keyLoad(alias))); } catch (e) { return Promise.reject(e); }
    },
    remove: function (alias) {
      checkAlias(alias);
      try { b.keyRemove(alias); } catch (e) { return Promise.reject(e); }
      return Promise.resolve();
    }
  };
}

/**
 * Elements the focus engines mark with is-focused (tap targets). A test checks that every class
 * a screen renders with is-focused is listed here (the seek bar track is left out on purpose:
 * a tap there must not press OK).
 */
export const FOCUSABLE = ['ss-tile', 'ss-bar__item', 'ss-rail__item', 'ss-cat', 'ss-ch', 'ss-card', 'ss-button', 'ss-row', 'ss-ep',
  'ss-key', 'ss-find__row', 'ss-find__field', 'ss-ime__field',
  // Settings and AI settings rows, Continue watching, TV guide, PIN pad, search, category manager,
  // next-episode prompt and the Sort button (missing before 0.3.5: taps on them did nothing).
  'ss-set__row', 'ss-cont__card', 'ss-cont__item', 'ss-guide__cell', 'ss-pin__key', 'ss-srch__chip', 'ss-srch__box',
  'ss-catman__restore', 'ss-catman__all', 'ss-nextep__button', 'ss-vod__sortbtn',
  // EliteStream Home M3U (theme system): cards, live cards, hero and empty-state buttons, rail items.
  'ss-m3u-card', 'ss-m3u-live', 'ss-m3u__btn', 'ss-m3u-rail__item',
  // Multi-device Android: the first-launch device cards; in the phone player, the channel list and
  // the audio & subtitles sheet rows (the touch controls open them).
  'ss-devsel-card', 'ss-chlist__row', 'ss-tracks__row'];

function focusableOf(el: Element | null): HTMLElement | null {
  let n: Element | null = el;
  while (n && n.nodeType === 1) {
    const cls = ' ' + (n.className && typeof n.className === 'string' ? n.className : '') + ' ';
    for (let i = 0; i < FOCUSABLE.length; i++) {
      if (cls.indexOf(' ' + FOCUSABLE[i] + ' ') >= 0) { return n as HTMLElement; }
    }
    n = n.parentNode as Element | null;
  }
  return null;
}

function centre(el: HTMLElement): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

const ID_ATTRS = ['data-row', 'data-key', 'data-index', 'data-tile', 'data-section', 'data-cont', 'data-ch', 'data-bar', 'data-kind'];

/** A selector that finds the same item again after its screen re-rendered it ('' when it has no id). */
export function identity(el: Element): string {
  const base = String(el.className || '').split(' ')[0];
  for (let i = 0; i < ID_ATTRS.length; i++) {
    const v = el.getAttribute(ID_ATTRS[i]);
    if (v !== null && base) { return '.' + base + '[' + ID_ATTRS[i] + '="' + v.replace(/["\\]/g, '\\$&') + '"]'; }
  }
  return '';
}

/** The focused element (last visible one in DOM order = the top-most layer). */
function focusedElement(doc: Document): HTMLElement | null {
  const all = doc.querySelectorAll('.is-focused');
  for (let i = all.length - 1; i >= 0; i--) {
    const el = all[i] as HTMLElement;
    if (el.offsetParent !== null) { return el; }
  }
  return null;
}

/** An <input> or <textarea>: touches on it are left to the WebView. */
export function isTextField(t: EventTarget | null): boolean {
  const n = t as { nodeName?: string } | null;
  const name = n && typeof n.nodeName === 'string' ? n.nodeName.toUpperCase() : '';
  return name === 'INPUT' || name === 'TEXTAREA';
}

/** Inside an element marked data-touch="native" (phone layout parts built for touch: the tab bar,
 *  scrolling lists): taps and swipes there are left to the WebView, as on any web page. */
export function isNativeTouch(t: EventTarget | null): boolean {
  let n = t as { getAttribute?: (a: string) => string | null; parentNode?: unknown } | null;
  for (let i = 0; n && i < 40; i++) {
    if (typeof n.getAttribute === 'function' && n.getAttribute('data-touch') === 'native') { return true; }
    n = n.parentNode as typeof n;
  }
  return false;
}

export function installTouch(doc: Document, press: (code: number) => void): () => void {
  let sx = 0, sy = 0, st = 0, active = false;
  const STEP = 120;

  function tap(x: number, y: number): void {
    const first = focusableOf(doc.elementFromPoint(x, y));
    if (!first) {
      return;
    }
    let target: HTMLElement = first;
    const sel = identity(first);
    // While a text field has the focus the key router lets only Back through, so the steps
    // below would be swallowed (Done / Cancel next to the field did nothing). Leave the field
    // first; the text entry dialog then hands the focus to its buttons.
    const field = doc.activeElement as (HTMLElement & { blur?: () => void }) | null;
    if (field && isTextField(field) && typeof field.blur === 'function') {
      try { field.blur(); } catch (e) { /* ignore */ }
    }
    // Some screens (Settings) rebuild their rows on every focus move: find the tapped item again
    // by its data attribute, or stop rather than steer towards a detached element (whose
    // centre is 0,0 and pulled the focus into the side menu).
    function resolve(): boolean {
      if (target.isConnected) { return true; }
      const again = sel ? doc.querySelector(sel) as HTMLElement | null : null;
      if (!again) { return false; }
      target = again;
      return true;
    }
    function distance(el: HTMLElement): number {
      const p = centre(el), q = centre(target);
      return Math.sqrt((p.x - q.x) * (p.x - q.x) + (p.y - q.y) * (p.y - q.y));
    }
    function stepCloser(code: number): boolean {
      const from = focusedElement(doc);
      if (!from) { return false; }
      const before = distance(from);
      press(code);
      const now = focusedElement(doc);
      if (!now || now === from) { return false; } // blocked: nothing moved
      if (!resolve()) { return false; }
      if (distance(now) < before - 1) { return true; }
      press(code === 37 ? 39 : code === 39 ? 37 : code === 38 ? 40 : 38); // undo
      return false;
    }
    for (let guard = 0; guard < 40; guard++) {
      if (!resolve()) { return; }
      const f = focusedElement(doc);
      if (!f) { return; }
      const a = centre(f), b = centre(target);
      if (f === target || (Math.abs(a.x - b.x) < 4 && Math.abs(a.y - b.y) < 4)) {
        press(13); // OK
        return;
      }
      const dx = b.x - a.x, dy = b.y - a.y;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      const main = horizontal ? (dx > 0 ? 39 : 37) : (dy > 0 ? 40 : 38);
      const other = horizontal ? (dy > 0 ? 40 : dy < 0 ? 38 : 0) : (dx > 0 ? 39 : dx < 0 ? 37 : 0);
      // A step counts only when it brings the focus closer to the target. Otherwise it is undone
      // and the other axis is tried: Save below the form fields is down-left of them, and "left"
      // jumped to the QR panel and back for ever (0.3.5 phone finding).
      if (!stepCloser(main) && (!other || !stepCloser(other))) { return; }
    }
  }

  function onStart(e: TouchEvent): void {
    // Text fields keep the native behaviour: a tap places the cursor and raises the Android
    // keyboard, a long press opens the Paste menu.
    if (!e.touches || e.touches.length !== 1 || isTextField(e.target) || isNativeTouch(e.target)) { active = false; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); active = true;
  }
  function onEnd(e: TouchEvent): void {
    if (!active || !e.changedTouches || !e.changedTouches.length) { return; }
    active = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    e.preventDefault();
    // Distances are in CSS px of the 1920-wide page (the WebView scales the whole page).
    if (Math.abs(dx) < 30 && Math.abs(dy) < 30 && Date.now() - st < 600) {
      tap(t.clientX, t.clientY);
      return;
    }
    const horizontal = Math.abs(dx) > Math.abs(dy);
    const n = Math.max(1, Math.min(30, Math.round((horizontal ? Math.abs(dx) : Math.abs(dy)) / STEP)));
    // Swipe up moves the content up = focus moves down (like scrolling a list).
    const code = horizontal ? (dx < 0 ? 39 : 37) : (dy < 0 ? 40 : 38);
    for (let i = 0; i < n; i++) { press(code); }
  }
  function onMove(e: TouchEvent): void { if (active) { e.preventDefault(); } }

  doc.addEventListener('touchstart', onStart as EventListener, false);
  doc.addEventListener('touchmove', onMove as EventListener, false);
  doc.addEventListener('touchend', onEnd as EventListener, false);
  return function () {
    doc.removeEventListener('touchstart', onStart as EventListener, false);
    doc.removeEventListener('touchmove', onMove as EventListener, false);
    doc.removeEventListener('touchend', onEnd as EventListener, false);
  };
}

/** The WebView lays the page out 1920 wide (index.html viewport) and scales it to the screen width.
 *  On screens wider than 16:9 (most phones in landscape) the 1080-high page would be cut off, so
 *  the body is scaled down further and centred. PlayerBridge.setRect uses the same formula. */
export function pageScale(innerWidth: number, innerHeight: number): { k: number; dx: number } {
  const k = innerHeight > 0 ? Math.min(1, innerHeight / 1080, innerWidth / 1920) : 1;
  return { k: k, dx: Math.max(0, (innerWidth - 1920 * k) / 2) };
}

/** index.html's viewport (TV layout) and the phone layout's: the page is as wide as the screen. */
export const TV_VIEWPORT = 'width=1920, height=1080';
export const PHONE_VIEWPORT = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no';
/** html class of the phone layout; phone styles (src/styles/phone.css) are scoped under it. */
export const PHONE_CLASS = 'ss-device-phone';

/** The page fit: TV layout scales the 1920x1080 page; phone layout leaves the page alone. */
function fitPage(win: PlatformWindow, phone: () => boolean): () => void {
  const body = win.document.body;
  function apply(): void {
    if (!body) { return; }
    const s = pageScale(win.innerWidth, win.innerHeight);
    const tf = !phone() && s.k < 1 ? 'translateX(' + s.dx.toFixed(1) + 'px) scale(' + s.k.toFixed(4) + ')' : '';
    body.style.webkitTransformOrigin = '0 0';
    body.style.transformOrigin = '0 0';
    body.style.webkitTransform = tf;
    body.style.transform = tf;
  }
  apply();
  if (win.addEventListener) { win.addEventListener('resize', apply); }
  return apply;
}

/** The device class as the APK reports it; anything else counts as a phone. */
export function detectedLayout(b: AndroidPlatformBridge): 'tv' | 'phone' {
  let v = '';
  try { v = b.deviceType(); } catch (e) { v = ''; }
  return v === 'tv' ? 'tv' : 'phone';
}

/**
 * Device layout (Multi-device Android support, D2 / D5). Only with an APK that can turn the screen
 * (setOrientation, 0.3.11+): an older APK keeps today's TV page, also after an app update.
 */
export function deviceControl(win: PlatformWindow, b: AndroidPlatformBridge, refit: () => void, state: { phone: boolean }): DeviceControl | null {
  if (typeof b.setOrientation !== 'function') { return null; }
  const doc = win.document;
  const player = win.ElitePlayer;
  return {
    detected: function () { return detectedLayout(b); },
    current: function () { return state.phone ? 'phone' : 'tv'; },
    apply: function (layout) {
      state.phone = layout === 'phone';
      const meta = doc.querySelector ? doc.querySelector('meta[name="viewport"]') : null;
      if (meta) { meta.setAttribute('content', state.phone ? PHONE_VIEWPORT : TV_VIEWPORT); }
      const root = doc.documentElement;
      const cls = (' ' + (root.className || '') + ' ').replace(' ' + PHONE_CLASS + ' ', ' ');
      root.className = (cls + (state.phone ? PHONE_CLASS : '')).replace(/^\s+|\s+$/g, '').replace(/\s+/g, ' ');
      refit();
      try { if (b.setOrientation) { b.setOrientation(layout); } } catch (e) { /* the screen stays as it is */ }
      try { if (player && player.setPhoneLayout) { player.setPhoneLayout(state.phone); } } catch (e) { /* video keeps the TV mapping */ }
    }
  };
}

/** Text fields: while one has focus the activity hands keys to the Android keyboard (APK 0.3.11+). */
function watchTextFields(doc: Document, b: AndroidPlatformBridge): void {
  if (typeof b.setTextInput !== 'function' || !doc.addEventListener) { return; }
  function tell(on: boolean): void { try { if (b.setTextInput) { b.setTextInput(on); } } catch (e) { /* keys stay with the app */ } }
  doc.addEventListener('focusin', function (e: Event) { if (isTextField(e.target)) { tell(true); } }, false);
  doc.addEventListener('focusout', function (e: Event) { if (isTextField(e.target)) { tell(false); } }, false);
}

export function createAndroidPlatform(win: PlatformWindow): Platform {
  const b = win.ElitePlatform as AndroidPlatformBridge;
  const ew = win as unknown as EliteWindow;
  const downCbs: Array<(e: RawKeyEvent) => void> = [];
  const upCbs: Array<(e: RawKeyEvent) => void> = [];
  const visCbs: Array<(v: boolean) => void> = [];

  function fire(list: Array<(e: RawKeyEvent) => void>, code: number): void {
    const ev: RawKeyEvent = { keyCode: code, preventDefault: function () { /* native already consumed it */ } };
    const copy = list.slice();
    for (let i = 0; i < copy.length; i++) { copy[i](ev); }
  }
  function press(code: number): void {
    fire(downCbs, code);
    fire(upCbs, code);
  }
  ew.__eliteKey = function (code, down) { fire(down ? downCbs : upCbs, code); };
  ew.__eliteVisible = function (v) {
    const copy = visCbs.slice();
    for (let i = 0; i < copy.length; i++) { copy[i](v); }
  };
  installTouch(win.document, press);
  const layoutState = { phone: false };
  const refit = fitPage(win, function () { return layoutState.phone; });
  watchTextFields(win.document, b);

  const crypto = createWebCrypto(win.crypto as unknown as WebCryptoLike);
  // CP1 (R0 decision 4): the bridge encrypts secrets with an Android Keystore key, which exists from
  // Android 6.0 (API 23). Before that nothing is stored: passwords stay in memory for this session.
  let api = 0;
  try { api = androidApiLevel(b.version()); } catch (e) { api = 0; }
  const secure = api >= 23;
  const keyStore: KeyStore = secure ? bridgeKeyStore(b) : createMemoryKeyStore();
  function add<T>(list: T[], cb: T): () => void {
    list.push(cb);
    return function () { const i = list.indexOf(cb); if (i >= 0) { list.splice(i, 1); } };
  }

  return {
    name: 'android',
    info: function () {
      return { name: 'android', platformVersion: b.version() + ' (' + b.deviceType() + ')', width: win.innerWidth, height: win.innerHeight, userAgent: win.navigator.userAgent, language: win.navigator.language || '' };
    },
    capabilities: function () {
      return { appLifecycle: true, keyRegistration: true, avplay: false, fileStore: true, secureKeyStore: secure, webCrypto: !!crypto };
    },
    memory: function () {
      try { return { availableMB: b.availableMemoryMB(), totalMB: b.totalMemoryMB() }; } catch (e) { return { availableMB: -1, totalMB: -1 }; }
    },
    exit: function () { b.exit(); },
    onVisibilityChange: function (cb) { return add(visCbs, cb); },
    onNetworkChange: function (cb) { return listenNetwork(win, cb); },
    keys: {
      registerKeys: function (names) { return names.slice(); }, // the activity maps every key itself
      onKeyDown: function (cb) { return add(downCbs, cb); },
      onKeyUp: function (cb) { return add(upCbs, cb); }
    },
    localStore: win.localStorage ? createWebLocalStore(win.localStorage) : null,
    fileStore: bridgeFileStore(b),
    films: textFilmFiles(bridgeFileStore(b), win as unknown as { Blob?: typeof Blob; URL?: { createObjectURL?(b: Blob): string } }),
    keyStore: keyStore,
    crypto: crypto,
    xhrFactory: createXhrFactory(win),
    device: deviceControl(win, b, refit, layoutState)
  };
}
