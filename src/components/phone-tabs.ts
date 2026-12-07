// Phone layout (multi-device Android, D7/D8 P1): the bottom tab bar. Shown only in the phone layout
// (device.css, html.ss-device-phone) and only over the main screens; a tap opens the section the same
// way the Home rail and tiles do (sections.ts). The bar is marked data-touch="native", so taps are
// ordinary clicks and not turned into remote keys (android-platform.ts installTouch).
import { createIcon } from './brand.ts';
import type { Translate } from '../i18n/strings.ts';
import type { SectionId } from '../screens/sections.ts';
import { h } from '../utils/dom.ts';

export interface PhoneTab { id: SectionId; icon: string; label: string }

export const PHONE_TABS: PhoneTab[] = [
  { id: 'home', icon: 'home', label: 'nav.home' },
  { id: 'live', icon: 'live', label: 'nav.live' },
  { id: 'movies', icon: 'movie', label: 'nav.movies' },
  { id: 'series', icon: 'series', label: 'nav.series' },
  { id: 'search', icon: 'search', label: 'nav.search' },
  { id: 'settings', icon: 'settings', label: 'nav.settings' }
];

/** Screens that show the bar (the tab that belongs to each); others (player, dialogs, forms) hide it. */
export function tabOfScreen(screen: string, lastTab: SectionId): SectionId | '' {
  if (screen === 'home') { return 'home'; }
  if (screen === 'search') { return 'search'; }
  if (screen === 'settings') { return 'settings'; }
  // P2: the phone Live TV is a list screen of its own (the TV one was full screen).
  if (screen === 'live-tv') { return 'live'; }
  if (screen === 'vod-browse') { return lastTab === 'series' ? 'series' : 'movies'; }
  return '';
}

export interface PhoneTabs {
  readonly element: HTMLElement;
  /** The screen now on top: shows or hides the bar and marks the tab. */
  setTop(screen: string): void;
  destroy(): void;
}

export function createPhoneTabs(doc: Document, t: Translate, open: (id: SectionId) => boolean, available: (id: SectionId) => boolean): PhoneTabs {
  let lastTab: SectionId = 'home';
  let top = '';
  const items: HTMLElement[] = [];
  const labels: HTMLElement[] = [];
  const bar = h(doc, 'nav', { className: 'ss-tabs', attrs: { 'data-touch': 'native' } });
  function paint(): void {
    const cur = tabOfScreen(top, lastTab);
    bar.className = 'ss-tabs' + (cur ? ' is-shown' : '');
    // The html class lets the screens leave room for the bar (device.css).
    const root = doc.documentElement;
    const cls = (' ' + (root.className || '') + ' ').replace(' ss-tabs-on ', ' ');
    root.className = (cls + (cur ? 'ss-tabs-on' : '')).replace(/^\s+|\s+$/g, '').replace(/\s+/g, ' ');
    for (let i = 0; i < items.length; i++) {
      const id = PHONE_TABS[i].id;
      items[i].className = 'ss-tabs__item' + (id === cur ? ' is-active' : '') + (available(id) ? '' : ' is-disabled');
      labels[i].textContent = t(PHONE_TABS[i].label); // follows a language change in Settings
    }
  }
  function onClick(this: HTMLElement): void {
    const id = this.getAttribute('data-tab') as SectionId;
    if (!id || !available(id)) { return; }
    const prev = lastTab;
    lastTab = id;
    if (!open(id)) { lastTab = prev; }
    paint();
  }
  for (let i = 0; i < PHONE_TABS.length; i++) {
    const tab = PHONE_TABS[i];
    const label = h(doc, 'div', { className: 'ss-tabs__label', text: t(tab.label) });
    labels.push(label);
    const el = h(doc, 'div', { className: 'ss-tabs__item', attrs: { 'data-tab': tab.id, role: 'button' } }, [
      createIcon(doc, tab.icon, '', 'ss-tabs__icon'), label
    ]);
    el.addEventListener('click', onClick, false);
    items.push(el);
    bar.appendChild(el);
  }
  return {
    element: bar,
    setTop: function (screen) {
      top = screen;
      if (screen === 'home' || screen === 'search' || screen === 'settings') { lastTab = tabOfScreen(screen, lastTab) as SectionId; }
      paint();
    },
    destroy: function () {
      for (let i = 0; i < items.length; i++) { items[i].removeEventListener('click', onClick, false); }
      items.length = 0;
      labels.length = 0;
      if (bar.parentNode) { bar.parentNode.removeChild(bar); }
      doc.documentElement.className = (' ' + (doc.documentElement.className || '') + ' ').replace(' ss-tabs-on ', ' ').replace(/^\s+|\s+$/g, '');
    }
  };
}
