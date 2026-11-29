// Docked search keyboard (live search, 2026-11-29): a compact 6-column letter / digit grid that
// sits on the Search screen beside the results, so results update while the user types (the
// overlay keyboards hand the text over only on "Done"). Arrows move the focus; the screen decides
// what happens at the grid's edges (rail on the left, results on the right, query box above).
// The typed text lives in the search screen; this component only renders keys and reports presses.
import type { Translate } from '../i18n/strings.ts';
import { h } from '../utils/dom.ts';

export type SearchKeyAction = 'char' | 'space' | 'backspace' | 'clear' | 'tv' | 'ai';
export interface SearchKey { label: string; action: SearchKeyAction; text?: string }

export const SEARCH_KB_COLUMNS = 6;

/**
 * a–z, 0–9, then space, delete, clear, apostrophe, hyphen and "TV keyboard" (7 rows of 6);
 * with `ai` (AI-09-D) an eighth row holds one wide "Ask AI" key.
 */
export function searchKeyLayout(t: Translate, opts?: { ai?: boolean }): SearchKey[] {
  const keys: SearchKey[] = [];
  const chars = 'abcdefghijklmnopqrstuvwxyz1234567890';
  for (let i = 0; i < chars.length; i++) { keys.push({ label: chars.charAt(i), action: 'char', text: chars.charAt(i) }); }
  keys.push({ label: t('kb.space'), action: 'space' });
  keys.push({ label: t('kb.delete'), action: 'backspace' });
  keys.push({ label: t('kb.clear'), action: 'clear' });
  keys.push({ label: '\'', action: 'char', text: '\'' });
  keys.push({ label: '-', action: 'char', text: '-' });
  keys.push({ label: t('search.kb.tv'), action: 'tv' });
  if (opts && opts.ai) { keys.push({ label: t('search.kb.ai'), action: 'ai' }); }
  return keys;
}

export type EdgeMove = 'left' | 'right' | 'up' | 'down' | null;

export interface SearchKeyboard {
  readonly element: HTMLElement;
  readonly keys: SearchKey[];
  index(): number;
  /** Moves the focus; returns the edge that was hit (the focus stays) or null. */
  move(dir: 'left' | 'right' | 'up' | 'down'): EdgeMove;
  setFocused(on: boolean): void;
  current(): SearchKey;
}

export function createSearchKeyboard(doc: Document, t: Translate, opts?: { ai?: boolean }): SearchKeyboard {
  const keys = searchKeyLayout(t, opts);
  const els: HTMLElement[] = [];
  const grid = h(doc, 'div', { className: 'ss-skb' });
  function cls(i: number): string {
    const a = keys[i].action;
    return 'ss-skb__key' + (a === 'char' ? '' : ' ss-skb__key--action') + (a === 'ai' ? ' ss-skb__key--ai' : '') + (focused && i === at ? ' is-focused' : '');
  }
  let at = 0;
  let focused = false;
  for (let i = 0; i < keys.length; i++) {
    const el = h(doc, 'div', { className: cls(i), text: keys[i].label });
    els.push(el);
    grid.appendChild(el);
  }
  function paint(): void {
    for (let i = 0; i < els.length; i++) { els[i].className = cls(i); }
  }
  return {
    element: grid,
    keys: keys,
    index: function () { return at; },
    current: function () { return keys[at]; },
    setFocused: function (on) { focused = on; paint(); },
    move: function (dir) {
      const col = at % SEARCH_KB_COLUMNS;
      const row = Math.floor(at / SEARCH_KB_COLUMNS);
      const lastRow = Math.floor((keys.length - 1) / SEARCH_KB_COLUMNS);
      let next = at;
      if (dir === 'left') { if (col === 0) { return 'left'; } next = at - 1; }
      if (dir === 'right') { if (col === SEARCH_KB_COLUMNS - 1 || at === keys.length - 1) { return 'right'; } next = at + 1; }
      if (dir === 'up') { if (row === 0) { return 'up'; } next = at - SEARCH_KB_COLUMNS; }
      // A short last row (the wide "Ask AI" key): ▼ from any key of the row above lands on it.
      if (dir === 'down') { if (row === lastRow) { return 'down'; } next = Math.min(at + SEARCH_KB_COLUMNS, keys.length - 1); }
      at = next;
      paint();
      return null;
    }
  };
}
