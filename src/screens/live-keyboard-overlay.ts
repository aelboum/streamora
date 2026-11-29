// Live keyboard overlay (2026-11-29): the docked search keyboard (search-keyboard.ts) as a side
// panel over the category column of Movies, Series and Live TV. The screen underneath stays
// visible and its results update while the user types: each key changes the text at once and
// `onChange` runs after a short pause (a newer key restarts the pause). ▶ at the keyboard's right
// edge closes the panel and moves to the results (`onDone`); Back closes it and keeps the results;
// "TV keyboard" hands over to the Samsung keyboard (`openTv`). Nothing is stored or logged here.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { Translate } from '../i18n/strings.ts';
import { createSearchKeyboard } from '../components/search-keyboard.ts';
import { h } from '../utils/dom.ts';

export const LIVE_KEYBOARD = 'live-keyboard';
/** Pause after the last key before `onChange` runs. */
export const LIVE_TYPE_PAUSE_MS = 300;

export interface LiveKeyboardParams {
  title: string;
  value: string;
  maxLength: number;
  /** The trimmed text after a typing pause (also '' when cleared). */
  onChange(q: string): void;
  /** ▶ from the keyboard: the panel is closed; move to the results. */
  onDone(q: string): void;
  /** "TV keyboard": the panel is closed; open the system keyboard with this text. */
  openTv?(value: string): void;
}

export interface LiveKeyboardDeps {
  doc: Document;
  t: Translate;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
}

export type OpenLiveText = (nav: Router, p: LiveKeyboardParams) => void;

export function openLiveText(nav: Router, p: LiveKeyboardParams): void {
  nav.openOverlay(LIVE_KEYBOARD, p as unknown as Record<string, unknown>);
}

function trim(s: string): string { return s.replace(/^\s+|\s+$/g, ''); }

export function createLiveKeyboardOverlay(d: LiveKeyboardDeps, p: LiveKeyboardParams, nav: Router): Screen {
  const t = d.t;
  const kb = createSearchKeyboard(d.doc, t);
  const box = h(d.doc, 'div', { className: 'ss-lkb__value' });
  let typed = typeof p.value === 'string' ? p.value : '';
  let sent = trim(typed);
  let timer: unknown = null;

  function render(): void { box.textContent = typed + '▏'; }

  /** Runs the pending change now (if any). */
  function flush(): void {
    if (timer !== null) { d.clearTimer(timer); timer = null; }
    const q = trim(typed);
    if (q !== sent) { sent = q; p.onChange(q); }
  }

  function changed(): void {
    render();
    if (timer !== null) { d.clearTimer(timer); }
    timer = d.setTimer(function () { timer = null; flush(); }, LIVE_TYPE_PAUSE_MS);
  }

  function press(): void {
    const key = kb.current();
    switch (key.action) {
      case 'char': if (key.text && typed.length < p.maxLength) { typed += key.text; } break;
      case 'space': if (typed && typed.charAt(typed.length - 1) !== ' ' && typed.length < p.maxLength) { typed += ' '; } break;
      case 'backspace': typed = typed.substring(0, typed.length - 1); break;
      case 'clear': typed = ''; break;
      case 'tv': {
        if (timer !== null) { d.clearTimer(timer); timer = null; }
        const v = typed;
        nav.closeOverlay();
        if (p.openTv) { p.openTv(v); }
        return;
      }
    }
    changed();
  }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-lkb' }, [
        h(d.doc, 'div', { className: 'ss-lkb__title', text: p.title }),
        box,
        kb.element,
        h(d.doc, 'div', { className: 'ss-lkb__hint', text: t('search.kb.hint') })
      ]));
      kb.setFocused(true);
      render();
    },
    onShow: function () { /* static */ },
    onHide: function () { /* static */ },
    onKey: function (e: RemoteKeyEvent) {
      const k = e.key;
      if (k === 'ok') { press(); return true; }
      if (k === 'digit' && e.digit !== undefined) {
        if (typed.length < p.maxLength) { typed += String(e.digit); }
        changed();
        return true;
      }
      if (k === 'left' || k === 'right' || k === 'up' || k === 'down') {
        const edge = kb.move(k);
        if (edge === 'right') {
          flush();
          const q = trim(typed);
          nav.closeOverlay();
          p.onDone(q);
        }
        return true;
      }
      return true; // modal
    },
    // Back: the router closes the panel; the typed text is applied first (results stay).
    onBack: function () { flush(); return false; },
    destroy: function () { if (timer !== null) { d.clearTimer(timer); timer = null; } }
  };
}
