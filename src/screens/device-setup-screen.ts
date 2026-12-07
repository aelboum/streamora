// First-launch device choice on Android (multi-device Android support, D4): "How will you use
// EliteStream?" with TV and Smartphone. The device's own report picks the recommended card, which is
// also selected at the start; nothing is stored until the user confirms with the button below the
// cards. Shown in the layout the device reports (device-features.ts): the TV page with the remote,
// or the phone page with taps, where the cards stack (device.css).
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import { createFocusManager } from '../navigation/focus.ts';
import type { Translate } from '../i18n/strings.ts';
import { h } from '../utils/dom.ts';
import { createIcon } from '../components/brand.ts';

export type DeviceLayout = 'tv' | 'phone';
export const DEVICE_SETUP = 'device-setup';
export const DEVICE_LAYOUTS: DeviceLayout[] = ['tv', 'phone'];

export interface DeviceSetupDeps {
  doc: Document;
  t: Translate;
  /** What the device reports (DeviceControl.detected). */
  recommended: DeviceLayout;
  /** Stores and applies the choice, then opens Home. */
  choose(layout: DeviceLayout): void;
}

export function createDeviceSetupScreen(d: DeviceSetupDeps, _nav: Router): Screen {
  const t = d.t;
  let chosen: DeviceLayout = d.recommended;
  const cards: HTMLElement[] = [];
  const marks: HTMLElement[] = [];
  let confirm: HTMLElement | null = null;
  const focusAt = { zone: '', index: -1 };

  function name(l: DeviceLayout): string { return t(l === 'tv' ? 'devsel.tv' : 'devsel.phone'); }
  function paint(): void {
    for (let i = 0; i < cards.length; i++) {
      const on = focusAt.zone === 'cards' && focusAt.index === i;
      cards[i].className = 'ss-devsel-card' + (DEVICE_LAYOUTS[i] === chosen ? ' is-chosen' : '') + (on ? ' is-focused' : '');
      marks[i].textContent = DEVICE_LAYOUTS[i] === chosen ? '✓' : '';
    }
    if (confirm) {
      confirm.className = 'ss-button ss-devsel-confirm' + (focusAt.zone === 'confirm' ? ' is-focused' : '');
      confirm.textContent = t('devsel.use', { name: name(chosen) });
    }
  }
  const focus = createFocusManager(function (zone, index, focused) {
    if (focused) { focusAt.zone = zone; focusAt.index = index; } else if (focusAt.zone === zone) { focusAt.zone = ''; }
    paint();
  });
  focus.register({
    id: 'cards', kind: 'row', size: function () { return cards.length; }, neighbours: { down: 'confirm' },
    onSelect: function (i) { chosen = DEVICE_LAYOUTS[i]; focus.focus('confirm', 0); paint(); }
  });
  focus.register({
    id: 'confirm', kind: 'row', size: function () { return 1; }, neighbours: { up: 'cards' },
    onSelect: function () { d.choose(chosen); }
  });

  function card(l: DeviceLayout, i: number): HTMLElement {
    const lines = l === 'tv' ? ['devsel.tv1', 'devsel.tv2', 'devsel.tv3'] : ['devsel.phone1', 'devsel.phone2', 'devsel.phone3'];
    const items: HTMLElement[] = [];
    for (let k = 0; k < lines.length; k++) { items.push(h(d.doc, 'li', { text: t(lines[k]) })); }
    const mark = h(d.doc, 'span', { className: 'ss-devsel-card__mark' });
    marks.push(mark);
    const kids: HTMLElement[] = [
      h(d.doc, 'div', { className: 'ss-devsel-card__head' }, [
        createIcon(d.doc, l === 'tv' ? 'tv' : 'smartphone', '', 'ss-devsel-card__icon'),
        h(d.doc, 'span', { className: 'ss-devsel-card__name', text: name(l) }),
        mark
      ]),
      h(d.doc, 'ul', { className: 'ss-devsel-card__lines' }, items)
    ];
    if (l === d.recommended) { kids.push(h(d.doc, 'div', { className: 'ss-devsel-card__rec', text: t('devsel.recommended') })); }
    const el = h(d.doc, 'div', { className: 'ss-devsel-card', attrs: { 'data-index': String(i) } }, kids);
    cards.push(el);
    return el;
  }

  return {
    mount: function (layer: HostLayer) {
      const row: HTMLElement[] = [];
      for (let i = 0; i < DEVICE_LAYOUTS.length; i++) { row.push(card(DEVICE_LAYOUTS[i], i)); }
      confirm = h(d.doc, 'div', { className: 'ss-button ss-devsel-confirm', attrs: { 'data-index': 'confirm' } });
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-devsel' }, [
        h(d.doc, 'div', { className: 'ss-devsel__title', text: t('devsel.title') }),
        h(d.doc, 'div', { className: 'ss-devsel__cards' }, row),
        h(d.doc, 'div', { className: 'ss-devsel__actions' }, [confirm]),
        h(d.doc, 'div', { className: 'ss-devsel__note', text: t('devsel.later') })
      ]));
      focus.remember('cards', DEVICE_LAYOUTS.indexOf(d.recommended));
      focus.focus('confirm', 0);
      paint();
    },
    onShow: function () { /* static */ },
    onHide: function () { /* static */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'left' || e.key === 'right' || e.key === 'up' || e.key === 'down') { focus.move(e.key); return true; }
      if (e.key === 'ok') { return focus.select(); }
      return true;
    },
    // Back does not skip the choice: the app needs a layout. It returns to the cards.
    onBack: function () { if (focusAt.zone !== 'cards') { focus.focus('cards', DEVICE_LAYOUTS.indexOf(chosen)); } return true; },
    destroy: function () { cards.length = 0; marks.length = 0; confirm = null; }
  };
}
