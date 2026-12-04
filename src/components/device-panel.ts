// "Add by MAC address" next to the Add M3U / Add Xtream fields: the web address, the device's MAC
// address and key, and a QR code of that page with both filled in. While it is shown it asks the relay
// every POLL_MS (for LOOK_MS, then on "Check now") and hands a received playlist to the app.
import type { Translate } from '../i18n/strings.ts';
import type { PairPanel, PairPanelEvents } from './pair-panel.ts';
import type { DeviceLink } from '../services/device-link.ts';
import { ADD_PAGE, addPageUrl } from '../services/device-link.ts';
import { createButtonList } from './button-list.ts';
import { qrImage } from './qr-code.ts';
import { h } from '../utils/dom.ts';

export const POLL_MS = 5000;
export const LOOK_MS = 15 * 60000;

export interface DevicePanelDeps {
  doc: Document;
  t: Translate;
  link: DeviceLink;
  /** Asks the relay and offers what came in. Resolves 'offline', 'none' or 'found'. */
  look: () => Promise<'offline' | 'none' | 'found'>;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  qrMaxPx: number;
}

export function createDevicePanel(d: DevicePanelDeps, ev: PairPanelEvents): PairPanel {
  const t = d.t;
  let alive = true;
  let timer: unknown = null;
  let until = 0;
  let busy = false;
  const img = h(d.doc, 'img', { className: 'ss-pair__qr', attrs: { alt: '' } }) as HTMLImageElement;
  img.style.display = 'none';
  const mac = h(d.doc, 'div', { className: 'ss-device__value' });
  const key = h(d.doc, 'div', { className: 'ss-device__value' });
  const status = h(d.doc, 'div', { className: 'ss-message ss-pair__status' });
  const buttons = createButtonList(d.doc, [t('device.check')], true);
  const row = function (label: string, value: HTMLElement): HTMLElement {
    return h(d.doc, 'div', { className: 'ss-device__row' }, [h(d.doc, 'div', { className: 'ss-device__label', text: label }), value]);
  };
  const element = h(d.doc, 'div', { className: 'ss-pair__panel ss-device' }, [
    h(d.doc, 'div', { className: 'ss-device__url', text: ADD_PAGE.replace('https://', '').replace(/\/$/, '') }),
    row(t('device.mac'), mac), row(t('device.key'), key), img, status, buttons.element
  ]);

  function stop(): void { if (timer !== null) { d.clearTimer(timer); timer = null; } }
  function look(): void {
    stop();
    if (!alive || busy) { return; }
    busy = true;
    d.look().then(function (r) {
      busy = false;
      if (!alive) { return; }
      const on = d.now() < until;
      status.textContent = r === 'offline' ? t('device.offline') : r === 'found' ? '' : on ? t('device.waiting') : t('device.paused');
      if (on) { timer = d.setTimer(look, POLL_MS); }
    }, function () { busy = false; });
  }
  function start(): void {
    until = d.now() + LOOK_MS;
    status.textContent = t('device.waiting');
    d.link.identity().then(function (i) {
      if (!alive) { return; }
      if (!i) { status.textContent = t('device.none'); return; }
      mac.textContent = i.mac;
      key.textContent = i.key;
      const q = qrImage(addPageUrl(i), d.qrMaxPx, 'L');
      img.style.display = 'block';
      img.style.width = q.px + 'px';
      img.style.height = q.px + 'px';
      img.style.margin = '12px auto';
      img.setAttribute('src', q.uri);
      look();
    });
  }
  return {
    element: element,
    start: function () { start(); ev.buttonsChanged(false); },
    shutdown: stop,
    destroy: function () { alive = false; stop(); },
    size: function () { return buttons.size(); },
    setFocused: function (i, f) { buttons.setFocused(i, f); },
    select: function () { start(); }
  };
}
