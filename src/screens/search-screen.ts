// Global search (Stage 7B.2 part 3): channels, movies and series of the active account in one place.
// Layout: rail | "SEARCH" header, query box, then result rows "Channels", "Movies", "Series"
// (horizontal cards, 5 visible). With an empty query the last searches are offered as chips.
// Data: channels from the stored live catalogue (channel-index search), movies/series from the stored
// paged lists (VodView.search). Nothing is downloaded: a list that was never opened is reported as
// such ("Open Movies once …") instead of being searched. Adult entries are left out here; their
// categories stay reachable in their own sections (PIN lock: part 4).
// Remote: ▲▼ between box, chips/rows; ◀▶ within a row (◀ from the first card → rail); OK on the box
// opens the keyboard, on a chip repeats that search, on a channel plays it (zapping over the channel
// results), on a movie/series opens Details. Back leaves (to Home).
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { OpenText } from './live-screens.ts';
import { createRail } from '../components/rail.ts';
import { createSearchKeyboard } from '../components/search-keyboard.ts';
import { createIcon } from '../components/brand.ts';
import { formatCount } from './format.ts';
import { clear, h } from '../utils/dom.ts';
import type { SearchEngineDeps, SearchRow } from './search-engine.ts';
import { createSearchEngine, MAX_ROWS, MAX_TYPED, SEARCH_VISIBLE } from './search-engine.ts';

// The search logic moved to search-engine.ts (multi-device Android, D10); these stay importable here.
export { AUTO_ASK_MS, SEARCH_VISIBLE, TYPE_PAUSE_MS } from './search-engine.ts';

export interface SearchDeps extends SearchEngineDeps {
  doc: Document;
  openText: OpenText;
}

/** The screen has room for three rows; with more, a window of three follows the focused row. */
const VISIBLE_ROWS = 3;

/** K: `initialQuery` starts a search at once (TV guide: "Search in Movies & Series"). */
export function createSearchScreen(d: SearchDeps, nav: Router, initialQuery?: string): Screen {
  const t = d.t;
  const pid = d.playlists.activeId() || '';
  const def = pid ? d.playlists.get(pid) : null;
  const rail = createRail(d.doc, t, 'search', nav, d.playlists);
  const boxText = h(d.doc, 'div', { className: 'ss-srch__query' });
  const box = h(d.doc, 'div', { className: 'ss-srch__box' }, [createIcon(d.doc, 'search', '#4FA8FF', 'ss-srch__icon'), boxText]);
  const chips = h(d.doc, 'div', { className: 'ss-srch__chips' });
  const rowsBox = h(d.doc, 'div', { className: 'ss-srch__rows' });
  const message = h(d.doc, 'div', { className: 'ss-srch__message' });
  const kb = createSearchKeyboard(d.doc, t, { ai: !!d.ai });
  const aiMsg = h(d.doc, 'div', { className: 'ss-srch__message ss-srch__ai' });
  let rowTop = 0;
  // Focus: 'rail' | 'box' | 'kb' (docked keyboard) | 'chips' | 'row' (row index + card index per row).
  let zone: 'rail' | 'box' | 'kb' | 'chips' | 'row' = 'kb';
  let railIdx = rail.currentIndex();
  let chipIdx = 0;
  let rowIdx = 0;
  const cardIdx: number[] = [0, 0, 0, 0];
  let alive = true;

  const e = createSearchEngine(d, nav, {
    changed: function () { paint(); },
    message: function (s) { message.textContent = s; },
    aiMessage: function (s) { aiMsg.textContent = s; },
    runStarted: function () { for (let r = 0; r < MAX_ROWS; r++) { cardIdx[r] = 0; } },
    // Keeps the focused card on the same title when it is still listed.
    rowsReplacing: function (prev: SearchRow[], next: SearchRow[]) {
      const cur = zone === 'row' && prev[rowIdx] ? prev[rowIdx] : null;
      const curKey = cur && cur.cards[cardIdx[rowIdx]] ? cur.cards[cardIdx[rowIdx]].key : '';
      const curKind = cur ? cur.kind : '';
      for (let r = 0; r < MAX_ROWS; r++) { if (!next[r] || cardIdx[r] >= next[r].cards.length) { cardIdx[r] = 0; } }
      if (curKind) {
        let ri = -1;
        for (let r = 0; r < next.length; r++) { if (next[r].kind === curKind) { ri = r; } }
        if (ri < 0) { rowIdx = 0; if (!next.length) { zone = 'box'; } return; }
        rowIdx = ri;
        for (let i = 0; i < next[ri].cards.length; i++) { if (next[ri].cards[i].key === curKey) { cardIdx[ri] = i; break; } }
      }
    },
    // Results from the TV keyboard / a chip take the focus; live typing keeps it on the keyboard.
    resultsShown: function (live: boolean) {
      if (zone === 'box' || (zone === 'kb' && !live)) { zone = 'row'; rowIdx = 0; return true; }
      return false;
    },
    askEmpty: function () { openVoice(); }
  });

  function paint(): void {
    const rows = e.rows();
    const typed = e.typed();
    const query = e.query();
    const recent = e.recent();
    rail.setFocused(railIdx, zone === 'rail');
    rail.setOpen(zone === 'rail');
    box.className = 'ss-srch__box' + (zone === 'box' ? ' is-focused' : '');
    boxText.textContent = typed ? typed + (zone === 'kb' ? '▏' : '') : t('search.hint');
    boxText.className = 'ss-srch__query' + (typed ? '' : ' is-hint');
    kb.setFocused(zone === 'kb');
    clear(chips);
    if (!typed && !query && recent.length) {
      chips.appendChild(h(d.doc, 'div', { className: 'ss-srch__label', text: t('search.recent') }));
      for (let i = 0; i < recent.length; i++) {
        chips.appendChild(h(d.doc, 'div', { className: 'ss-srch__chip' + (zone === 'chips' && chipIdx === i ? ' is-focused' : ''), text: recent[i] }));
      }
    }
    clear(rowsBox);
    // AI-09-D: with the AI row there can be four rows; three fit, the window follows the focus.
    if (zone !== 'row') { rowTop = 0; }
    if (rowIdx < rowTop) { rowTop = rowIdx; }
    if (rowIdx >= rowTop + VISIBLE_ROWS) { rowTop = rowIdx - VISIBLE_ROWS + 1; }
    if (rowTop > Math.max(0, rows.length - VISIBLE_ROWS)) { rowTop = Math.max(0, rows.length - VISIBLE_ROWS); }
    if (rowTop > 0) { rowsBox.appendChild(h(d.doc, 'div', { className: 'ss-srch__more', text: t('search.moreAbove') })); }
    for (let r = rowTop; r < rows.length && r < rowTop + VISIBLE_ROWS; r++) {
      const row = rows[r];
      const ci = cardIdx[r];
      if (ci < row.top) { row.top = ci; }
      if (ci >= row.top + SEARCH_VISIBLE) { row.top = ci - SEARCH_VISIBLE + 1; }
      const cards = h(d.doc, 'div', { className: 'ss-srch__cards' });
      for (let i = row.top; i < row.cards.length && i < row.top + SEARCH_VISIBLE; i++) {
        const c = row.cards[i];
        const f = zone === 'row' && rowIdx === r && ci === i;
        const kind = c.art || (row.kind === 'ai' ? 'movie' : row.kind);
        const art = h(d.doc, 'div', { className: 'ss-srch__art' });
        if (c.img) {
          art.style.background = 'url("' + c.img + '") center / ' + (kind === 'live' ? 'contain' : 'cover') + ' no-repeat, #121A2E';
        } else {
          art.appendChild(createIcon(d.doc, kind === 'live' ? 'live' : kind === 'movie' ? 'movie' : 'series', '#3A4560', 'ss-srch__ph'));
        }
        cards.appendChild(h(d.doc, 'div', { className: 'ss-srch__card ss-srch__card--' + kind + (f ? ' is-focused' : '') }, [
          art,
          h(d.doc, 'div', { className: 'ss-srch__title', text: c.title }),
          h(d.doc, 'div', { className: 'ss-srch__sub', text: c.sub })
        ]));
      }
      rowsBox.appendChild(h(d.doc, 'div', { className: 'ss-srch__row', attrs: { 'data-kind': row.kind } }, [
        h(d.doc, 'div', { className: 'ss-srch__label', text: row.label || t('search.row.' + row.kind, { n: formatCount(row.total) }) }),
        cards
      ]));
    }
    if (rows.length > rowTop + VISIBLE_ROWS) { rowsBox.appendChild(h(d.doc, 'div', { className: 'ss-srch__more', text: t('search.moreBelow') })); }
  }

  function openKeyboard(): void {
    d.openText(nav, {
      title: t('search.title'), value: e.typed() || e.query(), mode: 'text', maxLength: 40,
      onDone: function (q) {
        if (!alive) { return; }
        e.submit(q); // a request typed / spoken on the TV keyboard is understood at once
      }
    });
  }

  // ---------------------------------------------------------------- AI-09-D: Ask AI
  /** The TV keyboard for a spoken (or typed) AI request; Done asks the AI. */
  function openVoice(): void {
    d.openText(nav, {
      title: t('search.ai.voiceTitle'), value: '', mode: 'text', maxLength: 120,
      onDone: function (v) {
        if (!alive) { return; }
        const q = v.replace(/^\s+|\s+$/g, '');
        if (!q) { aiMsg.textContent = t('search.ai.type'); return; }
        e.setTyped(q);
        e.askAi();
      }
    });
  }

  function pressKey(): void {
    const key = kb.current();
    let typed = e.typed();
    if (key.action === 'tv') { if (def) { openKeyboard(); } return; }
    if (key.action === 'ai') { e.askAi(); return; }
    if (!def) { return; }
    if (key.action === 'char' && key.text) { if (typed.length < MAX_TYPED) { typed += key.text; } }
    else if (key.action === 'space') { if (typed && typed.charAt(typed.length - 1) !== ' ' && typed.length < MAX_TYPED) { typed += ' '; } }
    else if (key.action === 'backspace') { typed = typed.substring(0, typed.length - 1); }
    else if (key.action === 'clear') { typed = ''; }
    e.setTyped(typed);
    e.typedChanged();
  }

  /** The zone to the right of the keyboard: the results, else the recent searches. */
  function enterResults(): boolean {
    const rows = e.rows();
    if (rows.length) { zone = 'row'; rowIdx = Math.min(rowIdx, rows.length - 1); return true; }
    if (!e.typed() && !e.query() && e.recent().length) { zone = 'chips'; chipIdx = 0; return true; }
    return false;
  }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(rail.element);
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-live ss-srch' }, [
        h(d.doc, 'div', { className: 'ss-live__header' }, [
          h(d.doc, 'div', { className: 'ss-live__title', text: t('search.title') }),
          h(d.doc, 'div', { className: 'ss-live__account', text: def ? def.name : '' })
        ]),
        h(d.doc, 'div', { className: 'ss-srch__body' }, [
          h(d.doc, 'div', { className: 'ss-srch__left' }, [box, kb.element]),
          h(d.doc, 'div', { className: 'ss-srch__right' }, [chips, message, aiMsg, rowsBox])
        ])
      ]));
      if (!def) { message.textContent = t('search.noAccount'); }
      paint();
      if (def && initialQuery) { e.run(initialQuery); }
    },
    onShow: function () { paint(); },
    onHide: function () { /* nothing running */ },
    onKey: function (ev: RemoteKeyEvent) {
      const k = ev.key;
      if (k === 'ok') {
        if (zone === 'rail') { if (!rail.select(railIdx)) { zone = 'kb'; paint(); } return true; }
        if (zone === 'box') { if (def) { openKeyboard(); } return true; }
        if (zone === 'kb') { pressKey(); return true; }
        if (zone === 'chips') { e.submit(e.recent()[chipIdx]); return true; }
        const row = e.rows()[rowIdx];
        const c = row ? row.cards[cardIdx[rowIdx]] : null;
        // Live search: a query is added to the recent searches once one of its results is opened.
        if (c) { if (e.query()) { e.remember(e.query()); } c.open(); }
        return true;
      }
      if (k === 'digit' && ev.digit !== undefined && (zone === 'kb' || zone === 'box') && def) {
        if (e.typed().length < MAX_TYPED) { e.setTyped(e.typed() + String(ev.digit)); }
        e.typedChanged();
        return true;
      }
      if (zone === 'rail') {
        if (k === 'up' || k === 'down') { railIdx = Math.max(0, Math.min(rail.size() - 1, railIdx + (k === 'up' ? -1 : 1))); }
        else if (k === 'right') { zone = 'kb'; }
        else { return false; }
      } else if (zone === 'kb') {
        if (k !== 'left' && k !== 'right' && k !== 'up' && k !== 'down') { return false; }
        const edge = kb.move(k);
        if (edge === 'left') { zone = 'rail'; railIdx = rail.currentIndex(); }
        else if (edge === 'right') { enterResults(); }
        else if (edge === 'up') { zone = 'box'; }
      } else if (k === 'left') {
        if (zone === 'chips' && chipIdx > 0) { chipIdx--; }
        else if (zone === 'row' && cardIdx[rowIdx] > 0) { cardIdx[rowIdx]--; }
        else if (zone === 'box') { zone = 'rail'; railIdx = rail.currentIndex(); }
        else { zone = 'kb'; }
      } else if (k === 'right') {
        if (zone === 'chips') { chipIdx = Math.min(e.recent().length - 1, chipIdx + 1); }
        else if (zone === 'row') { cardIdx[rowIdx] = Math.min(e.rows()[rowIdx].cards.length - 1, cardIdx[rowIdx] + 1); }
        else if (zone === 'box') { enterResults(); }
      } else if (k === 'down') {
        if (zone === 'box') { zone = 'kb'; }
        else if (zone === 'row' && rowIdx < e.rows().length - 1) { rowIdx++; }
      } else if (k === 'up') {
        if (zone === 'chips') { zone = 'box'; }
        else if (zone === 'row') { if (rowIdx > 0) { rowIdx--; } else { zone = 'box'; } }
      } else {
        return false;
      }
      paint();
      return true;
    },
    onBack: function () {
      // Back from the rail or the results returns to the keyboard; from the keyboard it leaves.
      if (zone === 'rail' || zone === 'row' || zone === 'chips') { zone = 'kb'; paint(); return true; }
      return false;
    },
    destroy: function () { alive = false; e.destroy(); }
  };
}
