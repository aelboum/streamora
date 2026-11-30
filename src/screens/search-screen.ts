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
import type { PlaylistService } from '../services/playlist-service.ts';
import type { VodService, VodSection } from '../services/vod-service.ts';
import type { KeyValueStore } from '../storage/kv-store.ts';
import type { Translate } from '../i18n/strings.ts';
import type { OpenText } from './live-screens.ts';
import type { PlayerParams } from './live-tv-screen.ts';
import type { ChannelIndex } from '../content/channel-index.ts';
import { createChannelIndex } from '../content/channel-index.ts';
import type { SearchJob, VodView } from '../content/vod-pages.ts';
import type { MediaDetails, VodItem } from '../models/content.ts';
import { searchKey } from '../content/search-text.ts';
import { createRail } from '../components/rail.ts';
import { createSearchKeyboard } from '../components/search-keyboard.ts';
import { createIcon } from '../components/brand.ts';
import { formatCount } from './format.ts';
import { clear, h } from '../utils/dom.ts';
import type { AiSearchAi } from '../content/ai-search.ts';
import { AI_SEARCH_SETUP, askAiSearch, titleQueries, titleStartsWith, titleWords } from '../content/ai-search.ts';
import type { SearchIntent } from '../content/search-intent.ts';
import { hasFilters } from '../content/search-intent.ts';
import { parseSearchQuery } from '../content/search-parser.ts';
import { runRequest } from '../content/search-planner.ts';
import { lookupCast, yearAgrees } from '../content/wikidata-cast.ts';
import type { HttpClient } from '../api/http-client.ts';

export interface SearchDeps {
  doc: Document;
  t: Translate;
  playlists: PlaylistService;
  vod: VodService | null;
  kv: KeyValueStore;
  openText: OpenText;
  /**
   * Stage 10 (Search memory audit): free memory in MB (−1 unknown) and the floor below which the
   * stored lists are loaded one after another instead of all at once (TV: 135 MB low while three
   * loaded together). Optional; without it the lists load in parallel as before.
   */
  memoryMB?: () => number;
  minFreeMB?: number;
  /** Live search: timers for the typing pause (defaults to setTimeout / clearTimeout). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  /** AI-09-D: the AI engine for "Ask AI" (absent: no Ask AI key). */
  ai?: AiSearchAi | null;
  /** UI language code (en, nl, fr, es, de) sent with an AI request. */
  lang?: string;
  /** Clock (tests); defaults to Date.now. */
  now?: () => number;
  /** 2026-11-30: web requests for the Wikidata actor lookup (search without AI); absent: no lookup. */
  http?: HttpClient | null;
}

// Live search (2026-11-29): four cards per row fit beside the docked keyboard (was five).
export const SEARCH_VISIBLE = 4;
/** Pause after the last key before the search runs (each new key restarts it and cancels the scan). */
export const TYPE_PAUSE_MS = 300;
/** Longer pause after which a typed request ("latest movies") is understood automatically. */
export const AUTO_ASK_MS = 1000;
/** Catalogue matches of Wikidata titles read from item pages, at most (TV speed). */
const WIKIDATA_MAX_READ = 120;
const MAX_LIVE = 200;
const MAX_VOD = 40;
const MAX_RECENT = 8;
const MAX_TYPED = 40;
const RECENT_KEY = 'search.recent';

// `art`: the card's own kind in a mixed row (the AI row holds movies, series or channels).
interface Card { key: string; title: string; sub: string; img: string; open: () => void; art?: 'live' | 'movie' | 'series' }
interface Row { kind: 'live' | 'movie' | 'series' | 'ai'; cards: Card[]; total: number; top: number; label?: string }
/** AI row + Channels, Movies, Series. */
const MAX_ROWS = 4;
/** The screen has room for three rows; with more, a window of three follows the focused row. */
const VISIBLE_ROWS = 3;
/** Titles the AI suggests: at most this many catalogue matches per suggested title. */
const AI_TITLE_MATCHES = 2;
const AI_MAX_CARDS = 40;
/** Series found through their cast, per named person. */
const AI_CAST_MATCHES = 20;
/** AI-suggested titles checked against their cast (details request each, 3 at a time). */
const AI_CAST_CHECKS = 16;

function isQueries(x: unknown): x is string[] {
  if (Object.prototype.toString.call(x) !== '[object Array]') { return false; }
  const a = x as unknown[];
  for (let i = 0; i < a.length; i++) { if (typeof a[i] !== 'string' || (a[i] as string).length > 40) { return false; } }
  return true;
}

function safeImg(u: string | undefined): string {
  return u && /^https?:\/\/[^"'()\\\s]+$/.test(u) ? u : '';
}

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
  const now = d.now || function (): number { return Date.now(); };
  // AI-09-D: the AI row belongs to `aiQuery`; a newer query or a typed key drops it (aiGen++).
  let aiRow: Row | null = null;
  let aiQuery = '';
  let aiGen = 0;
  let titleRows: Row[] = [];
  let rowTop = 0;
  const setTimer = d.setTimer || function (fn: () => void, ms: number): unknown { return setTimeout(fn, ms); };
  const clearTimer = d.clearTimer || function (hd: unknown): void { clearTimeout(hd as number); };
  let typeTimer: unknown = null;
  let askTimer: unknown = null;
  // `typed`: the text in the box (live, per key); `query`: the text the shown results are for.
  let typed = '';
  let query = '';
  let gen = 0;
  let rows: Row[] = [];
  let recent: string[] = d.kv.get<string[]>(RECENT_KEY, isQueries, []);
  // Focus: 'rail' | 'box' | 'kb' (docked keyboard) | 'chips' | 'row' (row index + card index per row).
  let zone: 'rail' | 'box' | 'kb' | 'chips' | 'row' = 'kb';
  let railIdx = rail.currentIndex();
  let chipIdx = 0;
  let rowIdx = 0;
  const cardIdx: number[] = [0, 0, 0, 0];
  let alive = true;
  let idx: ChannelIndex | null = null;
  const views: Record<string, VodView | null | 'missing'> = {};
  const notes: string[] = [];

  function remember(q: string): void {
    const next = [q];
    for (let i = 0; i < recent.length && next.length < MAX_RECENT; i++) {
      if (recent[i].toLowerCase() !== q.toLowerCase()) { next.push(recent[i]); }
    }
    recent = next;
    d.kv.set(RECENT_KEY, recent);
  }

  function paint(): void {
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

  function setMessage(s: string): void { message.textContent = s; }

  function liveRow(q: string): Row | null {
    if (!idx) { return null; }
    const ix = idx;
    const hits = ix.search(q, MAX_LIVE);
    const list: number[] = [];
    for (let i = 0; i < hits.length; i++) { if (!ix.channels[hits[i]].adult) { list.push(hits[i]); } }
    if (!list.length) { return null; }
    const cards: Card[] = [];
    for (let i = 0; i < list.length; i++) {
      const c = ix.channels[list[i]];
      const pos = i;
      cards.push({
        key: c.id, title: c.name, sub: c.num ? String(c.num) : '', img: safeImg(c.logo),
        open: function () {
          const pp: PlayerParams = { playlistId: pid, index: ix, list: list, pos: pos };
          nav.push('player', pp as unknown as Record<string, unknown>);
        }
      });
    }
    return { kind: 'live', cards: cards, total: list.length, top: 0 };
  }

  function vodRow(section: VodSection, view: VodView, positions: number[]): Row | null {
    const cards: Card[] = [];
    for (let i = 0; i < positions.length; i++) {
      const it = view.item(positions[i]);
      if (!it || it.adult) { continue; }
      const item: VodItem = it;
      cards.push({
        key: item.id, title: item.name, sub: item.year ? String(item.year) : '', img: safeImg(item.poster),
        open: function () { nav.push('vod-details', { playlistId: pid, section: section, item: item }); }
      });
    }
    return cards.length ? { kind: section, cards: cards, total: cards.length, top: 0 } : null;
  }

  // Stored lists, loaded once per screen (no network). Stage 9: each list has its own load, shared
  // by every query, so a slow one (the channel file after the cache was released) delays only itself.
  let liveLoad: Promise<void> | null = null;
  const viewLoad: Record<string, Promise<void>> = {};
  // Loads queued one after another while memory is low (each starts when the previous one ended).
  let loadChain: Promise<void> = Promise.resolve();
  function memoryLow(): boolean {
    if (!d.memoryMB || !d.minFreeMB) { return false; }
    const mb = d.memoryMB();
    return mb >= 0 && mb < d.minFreeMB;
  }
  function queued(start: () => Promise<void>): Promise<void> {
    if (!memoryLow()) { return start(); }
    const p = loadChain.then(start, start);
    loadChain = p.then(null, function () { /* next load still runs */ });
    return p;
  }
  function liveReady(): Promise<void> {
    if (idx || !pid) { return Promise.resolve(); }
    if (!liveLoad) {
      liveLoad = queued(function () {
        return d.playlists.loadLive(pid).then(function (l) {
          if (l.status === 'ok' && alive) { idx = createChannelIndex(l.catalogue); }
        }, function () { /* no channels */ });
      });
      liveLoad.then(function () { liveLoad = null; });
    }
    return liveLoad;
  }
  function viewReady(sec: VodSection): Promise<void> {
    const vod = d.vod;
    if (views[sec] !== undefined || !vod) { return Promise.resolve(); }
    if (!Object.prototype.hasOwnProperty.call(viewLoad, sec)) {
      viewLoad[sec] = queued(function () {
        return vod.load(pid, sec).then(function (l) {
          views[sec] = l.status === 'ok' ? l.view : l.status === 'missing' ? 'missing' : null;
        }, function () { views[sec] = null; });
      });
      viewLoad[sec].then(function () { delete viewLoad[sec]; });
    }
    return viewLoad[sec];
  }

  // Stage 9: the running movie/series scans of the current query (cancelled by a newer query).
  let jobs: SearchJob[] = [];
  let running = false;

  function cancelJobs(): void {
    for (let i = 0; i < jobs.length; i++) { jobs[i].cancel(); }
    jobs = [];
  }

  /** Replaces the rows, keeping the focused card on the same title when it is still listed. */
  function setRows(out: Row[]): void {
    const cur = zone === 'row' && rows[rowIdx] ? rows[rowIdx] : null;
    const curKey = cur && cur.cards[cardIdx[rowIdx]] ? cur.cards[cardIdx[rowIdx]].key : '';
    const curKind = cur ? cur.kind : '';
    titleRows = out;
    rows = aiRow ? [aiRow].concat(out) : out;
    for (let r = 0; r < MAX_ROWS; r++) { if (!rows[r] || cardIdx[r] >= rows[r].cards.length) { cardIdx[r] = 0; } }
    if (curKind) {
      let ri = -1;
      for (let r = 0; r < rows.length; r++) { if (rows[r].kind === curKind) { ri = r; } }
      if (ri < 0) { rowIdx = 0; if (!rows.length) { zone = 'box'; } return; }
      rowIdx = ri;
      for (let i = 0; i < rows[ri].cards.length; i++) { if (rows[ri].cards[i].key === curKey) { cardIdx[ri] = i; break; } }
    }
  }

  /**
   * `live` (typing on the docked keyboard): the focus stays on the keyboard, the query is not added
   * to the recent searches (that happens when a result is opened), and the previous results stay on
   * screen until the new ones arrive (no blank flash between keys).
   */
  function run(q: string, live?: boolean): void {
    // A repeated identical query while it is still running is not started twice.
    if (q && q === query && running) { return; }
    const my = ++gen;
    cancelJobs();
    query = q;
    if (!live) { typed = q; }
    if (q !== aiQuery) { dropAi(); }
    if (!live || !q) { titleRows = []; rows = aiRow ? [aiRow] : []; }
    for (let r = 0; r < MAX_ROWS; r++) { cardIdx[r] = 0; }
    if (!q) { running = false; setMessage(''); paint(); return; }
    running = true;
    if (!live) { remember(q); }
    setMessage(t('search.searching'));
    paint();
    let replaced = !live;
    let lr: Row | null = null;
    const vodRows: Record<string, Row | null> = { movie: null, series: null };
    const failed: string[] = [];
    let pending = 0;
    let moved = false;
    notes.length = 0;
    // Channels, movies and series each appear as soon as their own list is ready; movies and series
    // also grow while their name pages are scanned (Stage 9: no blank screen until all are done).
    function publish(): void {
      if (!alive || my !== gen) { return; }
      const out: Row[] = [];
      if (lr) { out.push(lr); }
      if (vodRows.movie) { out.push(vodRows.movie); }
      if (vodRows.series) { out.push(vodRows.series); }
      // Live: keep the previous query's rows until this one has something to show (or is done).
      if (!replaced && !out.length && pending > 0) { return; }
      replaced = true;
      setRows(out);
      if (pending > 0) {
        setMessage(t('search.searching'));
      } else {
        running = false;
        const tail = notes.concat(failed).join(' ');
        // 2026-11-30: a name that matches no title ("robert de niro") is asked as a person.
        const asName = !out.length && !failed.length && !isRequest(q) && nameLike(q);
        // A request ("movies 1999") is answered by the request row: no "Nothing found" for its words.
        const none = out.length || failed.length || isRequest(q) || asName ? '' : t('search.none', { q: q });
        setMessage(none + (tail ? (none ? ' ' : '') + tail : ''));
        // While typing, the name is asked only after the longer pause (autoAsk), not mid-word.
        if (asName) { nameMiss = q; if (askTimer === null) { askName(q); } }
      }
      // Results from the TV keyboard / a chip take the focus; live typing keeps it on the keyboard.
      if (out.length && !moved && (zone === 'box' || (zone === 'kb' && !live))) { zone = 'row'; rowIdx = 0; moved = true; }
      paint();
    }
    function scan(sec: VodSection, view: VodView): void {
      let finished = false;
      let shown = '';
      let step = 0;
      const job = view.search(q, MAX_VOD, function (sofar) {
        // Interim results: only the first cards that fit on screen are read from their pages.
        const key = sofar.join(',');
        if (finished || key === shown) { return; }
        shown = key;
        const mine = ++step;
        const head = sofar.slice(0, SEARCH_VISIBLE * 2);
        view.ensure(head).then(function () {
          if (finished || mine !== step || my !== gen) { return; }
          vodRows[sec] = vodRow(sec, view, head);
          publish();
        }, function () { /* the final result decides */ });
      });
      jobs.push(job);
      job.result.then(function (pos): Promise<void> | undefined {
        // A replaced query reads no more title pages (Stage 10 audit).
        if (my !== gen || !alive) { finished = true; return undefined; }
        return view.ensure(pos).then(function () {
          finished = true;
          vodRows[sec] = vodRow(sec, view, pos);
        });
      }).then(null, function () {
        finished = true;
        vodRows[sec] = null;
        failed.push(t('search.failed.' + sec));
      }).then(function () {
        pending--;
        publish();
      });
    }
    if (pid) {
      pending++;
      liveReady().then(function () {
        if (my === gen) { lr = liveRow(q); }
      }).then(function () { pending--; publish(); });
    }
    const vod = d.vod;
    if (pid && vod && vod.supported(pid)) {
      const secs: VodSection[] = ['movie', 'series'];
      for (let s = 0; s < secs.length; s++) {
        const sec = secs[s];
        if (views[sec] === undefined && !vod.state(pid, sec)) { views[sec] = 'missing'; }
        if (views[sec] === 'missing') { notes.push(t('search.notLoaded.' + sec)); continue; }
        pending++;
        viewReady(sec).then(function () {
          if (!alive || my !== gen) { return; }
          const v = views[sec];
          if (v && v !== 'missing') { scan(sec, v); return; } // its completion counts it down
          if (v === 'missing') { notes.push(t('search.notLoaded.' + sec)); } else { failed.push(t('search.failed.' + sec)); }
          pending--;
          publish();
        });
      }
    }
    publish();
  }

  function openKeyboard(): void {
    d.openText(nav, {
      title: t('search.title'), value: typed || query, mode: 'text', maxLength: 40,
      onDone: function (q) {
        if (!alive) { return; }
        stopTyping();
        const v = q.replace(/^\s+|\s+$/g, '');
        run(v);
        autoAsk(v); // a request typed / spoken on the TV keyboard is understood at once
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
        typed = q;
        askAi();
      }
    });
  }

  /** "AI understood: …" — what the AI made of the request (shown with the results). */
  function understood(it: SearchIntent): string {
    const p: string[] = [];
    if (it.type !== 'any') { p.push(t('search.ai.u.' + it.type)); }
    if (it.genres.length) { p.push(it.genres.join(', ')); }
    if (it.countries.length) { p.push(it.countries.join(', ')); }
    if (it.languages.length) { p.push(it.languages.join(', ')); }
    if (it.yearFrom !== null || it.yearTo !== null) {
      p.push(it.yearFrom === it.yearTo ? String(it.yearFrom) : (it.yearFrom !== null ? it.yearFrom : '…') + '–' + (it.yearTo !== null ? it.yearTo : '…'));
    }
    if (it.minRating !== null) { p.push('★ ' + it.minRating + '+'); }
    if (it.people.length) { p.push(it.people.join(', ')); }
    if (it.words.length) { p.push('“' + it.words.join(' ') + '”'); }
    if (it.titles.length) { p.push(it.titles.slice(0, 4).join(', ') + (it.titles.length > 4 ? ' …' : '')); }
    if (it.sort === 'newest' || it.sort === 'rating') { p.push(t('search.ai.u.' + it.sort)); }
    return p.length ? t('search.ai.understood', { s: p.join(' · ') }) : '';
  }

  /** Drops the AI row and note (and ignores a running AI request). */
  function dropAi(): void {
    aiGen++;
    aiQuery = '';
    aiRow = null;
    aiMsg.textContent = '';
  }

  /**
   * "Ask AI": sends the typed request (only that text) to the AI, then searches locally.
   * `local` (automatic requests from the normal search): the local parser's reading of the same
   * text; when the AI is not set up or fails, it is used instead (offline), without an error note.
   */
  function askAi(local?: SearchIntent | null): void {
    const ai = d.ai;
    if (!def) { return; }
    const q = typed.replace(/^\s+|\s+$/g, '');
    // Empty box: the TV keyboard opens for the request — its microphone key (Samsung remote) lets
    // the user say it; Done sends the spoken / typed text to the AI.
    if (!q) { if (ai) { openVoice(); } return; }
    stopTyping();
    if (q !== query) { run(q, true); }
    dropAi();
    const my = aiGen;
    aiQuery = q;
    if (!ai) {
      if (local) { showAi(local, my, true); }
      return;
    }
    aiMsg.textContent = t('search.ai.asking');
    setRows(titleRows);
    paint();
    askAiSearch(ai, q, d.lang || 'en', now(), { setTimer: setTimer, clearTimer: clearTimer }).then(function (r) {
      if (!alive || my !== aiGen) { return; }
      if (!r.ok) {
        if (local) { showAi(local, my, true); return; }
        aiMsg.textContent = AI_SEARCH_SETUP.indexOf(r.code) >= 0 ? t('search.ai.off')
          : t('search.ai.failed', { reason: t(r.code === 'bad-answer' ? 'ai.err.bad-response' : 'ai.err.' + r.code) });
        return;
      }
      showAi(r.intent, my);
    });
  }

  /**
   * 2026-11-29: the normal search understands requests ("omar sy movies", "latest movies", "action
   * movies"): after a typing pause, on Done or on a chip, a text the local parser reads as a request
   * (type, genre, country, year, newest / best, "with" + name …) is asked automatically — AI when set
   * up, else the local planner. Plain titles and channel names are not sent anywhere.
   */
  /** True when the local parser reads the text as a request (not a plain title / channel name). */
  let reqMemo = '';
  let reqMemoIs = false;
  function isRequest(q: string): boolean {
    if (!q) { return false; }
    if (q === reqMemo) { return reqMemoIs; }
    let is = false;
    try { is = hasFilters(parseSearchQuery(q, { now: now() })); } catch (e) { is = false; }
    reqMemo = q;
    reqMemoIs = is;
    return is;
  }

  /** Two to four words without digits ("robert de niro", "omar sy"): could be a person's name. */
  function nameLike(q: string): boolean {
    if (/\d/.test(q) || q.replace(/\s+/g, '').length < 5) { return false; }
    const n = q.split(/\s+/).length;
    return n >= 2 && n <= 4;
  }

  /**
   * 2026-11-30: a name with no title match is searched as a person: the AI suggests their titles
   * (cast-checked) when set up; otherwise the series cast pages are searched for it (movie lists
   * carry no cast).
   */
  let nameMiss = '';
  function askName(q: string): void {
    if (!def || q === aiQuery || typed.replace(/^\s+|\s+$/g, '') !== q) { return; }
    let it: SearchIntent | null = null;
    try { it = parseSearchQuery(q, { now: now() }); } catch (e) { it = null; }
    if (!it) { return; }
    const person: SearchIntent = JSON.parse(JSON.stringify(it)) as SearchIntent;
    person.people = [q];
    person.words = [];
    aiMsg.textContent = t('search.local.searching');
    askAi(person);
  }

  function autoAsk(q: string): void {
    if (!def || !q || q === aiQuery) { return; }
    if (q === nameMiss) { askName(q); return; }
    let local: SearchIntent | null = null;
    try { local = parseSearchQuery(q, { now: now() }); } catch (e) { local = null; }
    if (!local || !hasFilters(local)) { return; }
    askAi(local);
  }

  /**
   * Runs the AI's request locally: suggested titles first (only those found in the catalogue), then
   * the filters through the planner. One section after the other (no parallel page passes).
   */
  function showAi(it: SearchIntent, my: number, local?: boolean): void {
    const stale = function (): boolean { return !alive || my !== aiGen; };
    if (it.type === 'guide' || it.timeframe) { aiMsg.textContent = t('search.ai.guide'); return; }
    aiMsg.textContent = t(local ? 'search.local.searching' : 'search.ai.searching');
    const titleCards: Card[] = [];
    const filterCards: Card[] = [];
    const seen: Record<string, boolean> = {};
    let capped = false;
    // What Wikidata said, for the note when nothing is found: '' not asked, 'failed', or 'n:<count>'.
    let wd = '';
    const person0 = it.people.length ? it.people[0] : '';
    // Cards of AI-suggested titles still to be checked against the cast (named people only).
    const toCheck: Array<{ card: Card; sec: VodSection; item: VodItem }> = [];
    function add(list: Card[], sec: VodSection, item: VodItem | null, castOf?: string): Card | null {
      if (!item || item.adult || seen[sec + ':' + item.id]) { return null; }
      seen[sec + ':' + item.id] = true;
      const it2: VodItem = item;
      const year = item.year ? String(item.year) : '';
      const card: Card = {
        key: sec + ':' + item.id, title: item.name, sub: castOf ? (year ? year + ' · ' : '') + '✓ ' + castOf : year, img: safeImg(item.poster), art: sec,
        open: function () { remember(aiQuery || query); nav.push('vod-details', { playlistId: pid, section: sec, item: it2 }); }
      };
      list.push(card);
      return card;
    }
    // "newest" alone ("latest movies") is answered from the provider's "new" categories (planner).
    const filters = it.genres.length > 0 || it.countries.length > 0 || it.languages.length > 0 || it.yearFrom !== null ||
      it.yearTo !== null || it.minRating !== null || it.words.length > 0 || it.sort === 'newest';
    let chain: Promise<void> = Promise.resolve();
    if (it.type === 'live') {
      chain = liveReady().then(function () {
        if (stale() || !idx || !it.words.length) { return; }
        const ix = idx;
        const hits = ix.search(it.words.join(' '), MAX_LIVE);
        const list: number[] = [];
        for (let i = 0; i < hits.length; i++) { if (!ix.channels[hits[i]].adult) { list.push(hits[i]); } }
        for (let i = 0; i < list.length; i++) {
          const c = ix.channels[list[i]];
          const pos = i;
          filterCards.push({
            key: 'live:' + c.id, title: c.name, sub: c.num ? String(c.num) : '', img: safeImg(c.logo), art: 'live',
            open: function () { nav.push('player', { playlistId: pid, index: ix, list: list, pos: pos } as unknown as Record<string, unknown>); }
          });
        }
      });
    } else {
      const secs: VodSection[] = it.type === 'movie' ? ['movie'] : it.type === 'series' ? ['series'] : ['movie', 'series'];
      const vod = d.vod;
      const usable = function (): boolean { return !!vod && !!pid && vod.supported(pid); };
      // Pass 1: the titles the AI suggested. A catalogue title must start with the suggested title
      // (a short tag in front, "NL - Rabat", is allowed); articles, punctuation and accents ignored.
      const queries = it.titles.length ? titleQueries(it.titles) : [];
      for (let s = 0; s < secs.length && queries.length && usable(); s++) {
        const sec = secs[s];
        chain = chain.then(function () { return viewReady(sec); }).then(function (): Promise<void> | undefined {
          const v = views[sec];
          if (stale() || !v || v === 'missing') { return undefined; }
          const view = v;
          return view.searchMany(queries, AI_TITLE_MATCHES * 3).result.then(function (lists) {
            const pos: number[] = [];
            for (let i = 0; i < lists.length; i++) { for (let j = 0; j < lists[i].length; j++) { pos.push(lists[i][j]); } }
            return view.ensure(pos).then(function () {
              for (let i = 0; i < lists.length; i++) {
                let kept = 0;
                for (let j = 0; j < lists[i].length && kept < AI_TITLE_MATCHES; j++) {
                  const item = view.item(lists[i][j]);
                  if (item && titleStartsWith(item.name, queries[i])) {
                    const card = add(titleCards, sec, item);
                    if (card && it.people.length) { toCheck.push({ card: card, sec: sec, item: item }); }
                    kept++;
                  }
                }
              }
            });
          });
        });
      }
      // Pass 1a (2026-11-30, without AI): the person's works from Wikidata (movie lists have no
      // cast), matched by title like the AI's titles, and by year (±1) when both are known.
      const http = d.http;
      if (local && http && it.people.length && usable()) {
        const person = it.people[0];
        chain = chain.then(function (): Promise<void> | undefined {
          if (stale()) { return undefined; }
          aiMsg.textContent = t('search.wd.looking', { name: person });
          return lookupCast(http, person).result.then(function (lk): Promise<void> | undefined {
            if (stale()) { return undefined; }
            aiMsg.textContent = t('search.local.searching');
            if (!lk.ok) { wd = 'failed'; return undefined; }
            wd = 'n:' + lk.works.length;
            if (!lk.works.length) { return undefined; }
            const works = lk.works;
            const qs: string[] = [];
            const qWork: number[] = [];
            for (let i = 0; i < works.length; i++) {
              const tq = titleQueries(works[i].titles);
              for (let j = 0; j < tq.length && j < 3; j++) {
                if (tq[j].length >= 2 && qs.indexOf(tq[j]) < 0) { qs.push(tq[j]); qWork.push(i); }
              }
            }
            let p: Promise<void> = Promise.resolve();
            for (let s = 0; s < secs.length; s++) {
              const sec = secs[s];
              p = p.then(function () { return viewReady(sec); }).then(function (): Promise<void> | undefined {
                const v = views[sec];
                if (stale() || !v || v === 'missing') { return undefined; }
                const view = v;
                const job = view.startsMany ? view.startsMany(qs, titleWords, 2) : view.searchMany(qs, 2);
                return job.result.then(function (lists) {
                  const pos: number[] = [];
                  for (let i = 0; i < lists.length; i++) {
                    for (let j = 0; j < lists[i].length && pos.length < WIKIDATA_MAX_READ; j++) { pos.push(lists[i][j]); }
                  }
                  return view.ensure(pos).then(function () {
                    for (let i = 0; i < lists.length; i++) {
                      for (let j = 0; j < lists[i].length; j++) {
                        const item = view.item(lists[i][j]);
                        // Year check only for one-word titles ("Heat"): longer titles are specific enough, and
                        // provider years are sometimes off.
                        if (item && titleStartsWith(item.name, qs[i]) && (qs[i].indexOf(' ') > 0 || yearAgrees(item.year, works[qWork[i]].year))) { add(titleCards, sec, item, person); }
                      }
                    }
                  });
                });
              });
            }
            return p;
          });
        });
      }
      // Pass 1b (2026-11-29): named people in the series cast (lists saved with cast pages).
      for (let s = 0; s < secs.length && it.people.length && usable(); s++) {
        const sec = secs[s];
        chain = chain.then(function () { return viewReady(sec); }).then(function (): Promise<void> | undefined {
          const v = views[sec];
          if (stale() || !v || v === 'missing' || typeof v.hasCast !== 'function' || !v.hasCast()) { return undefined; }
          const view = v;
          let p: Promise<void> = Promise.resolve();
          for (let k = 0; k < it.people.length; k++) {
            const person = it.people[k];
            p = p.then(function () {
              if (stale()) { return undefined; }
              return view.searchCast(person, AI_CAST_MATCHES).result.then(function (pos) {
                return view.ensure(pos).then(function () {
                  for (let i = 0; i < pos.length; i++) { add(titleCards, sec, view.item(pos[i]), person); }
                });
              });
            });
          }
          return p;
        });
      }
      // Pass 2: the filters — only when the AI suggested no titles, or none of them is in the
      // catalogue (then the row says it shows the closest results instead).
      for (let s = 0; s < secs.length && filters && usable(); s++) {
        const sec = secs[s];
        chain = chain.then(function () { return titleCards.length ? undefined : viewReady(sec); }).then(function (): Promise<void> | undefined {
          if (titleCards.length) { return undefined; }
          const v = views[sec];
          if (stale() || !v || v === 'missing') { return undefined; }
          const view = v;
          let p: Promise<void> = Promise.resolve();
          {
            p = p.then(function () {
              if (stale()) { return undefined; }
              return runRequest(view, it, stale).then(function (r): Promise<void> | undefined {
                if (r.capped || r.unread > 0) { capped = true; }
                for (let i = 0; i < r.hits.length; i++) { add(filterCards, sec, r.hits[i].item); }
                // Nothing because of the title words while other filters exist: once more without them.
                if (!r.hits.length && it.words.length && r.pick.wanted && r.pick.ids.length && !stale()) {
                  const loose: SearchIntent = JSON.parse(JSON.stringify(it)) as SearchIntent;
                  loose.words = [];
                  return runRequest(view, loose, stale).then(function (r2) {
                    if (r2.capped || r2.unread > 0) { capped = true; }
                    for (let i = 0; i < r2.hits.length; i++) { add(filterCards, sec, r2.hits[i].item); }
                  });
                }
                return undefined;
              });
            });
          }
          return p;
        });
      }
    }
    chain.then(function () {
      if (stale()) { return; }
      const cards = titleCards.concat(filterCards).slice(0, AI_MAX_CARDS);
      const said = local ? '' : understood(it);
      // Offline reading found nothing either: one "Nothing found" (the title rows left it out).
      if (local && !cards.length) {
        // Person lookups say what Wikidata answered (unreachable / titles not in the catalogue).
        if (wd === 'failed') { aiMsg.textContent = t('search.wd.failed', { name: person0 }); return; }
        if (wd.indexOf('n:') === 0 && wd !== 'n:0') { aiMsg.textContent = t('search.wd.none', { name: person0, n: wd.substring(2) }); return; }
        aiMsg.textContent = titleRows.length ? '' : t('search.none', { q: aiQuery });
        return;
      }
      if (!cards.length) {
        aiMsg.textContent = (it.people.length && !it.titles.length ? t('search.ai.people') : t('search.ai.none')) + (said ? ' ' + said : '');
        return;
      }
      // Offline (local planner, no AI): the row is "Matches for your request".
      aiRow = { kind: 'ai', cards: cards, total: cards.length, top: 0, label: t(local ? 'search.row.smart' : 'search.row.ai', { n: formatCount(cards.length) }) };
      // Titles were suggested but none is in the catalogue: the filters' results are only the closest.
      const closest = it.titles.length > 0 && !titleCards.length;
      const extra: string[] = [];
      if (closest) { extra.push(t('search.ai.closest')); }
      if (capped) { extra.push(t('search.ai.partial')); }
      aiMsg.textContent = [said].concat(extra).filter(function (x) { return !!x; }).join(' ');
      // The title rows' "Nothing found for …" does not apply once the request row has results.
      if (!titleRows.length && !running) { setMessage(''); }
      setRows(titleRows);
      paint();
      if (toCheck.length && d.vod && it.people.length) { checkCast(it.people, toCheck.slice(0, AI_CAST_CHECKS), stale, said); }
    }, function () { if (!stale()) { aiMsg.textContent = t('search.ai.failed', { reason: t('ai.err.unknown') }); } });
  }

  /**
   * 2026-11-29: AI-suggested titles are checked against their cast (the same details request as
   * opening Details, cached per session; 3 at a time). A title with the person is marked "✓ name";
   * a title whose cast is known and lacks every named person is removed; unknown cast keeps it.
   */
  function checkCast(people: string[], list: Array<{ card: Card; sec: VodSection; item: VodItem }>, stale: () => boolean, said: string): void {
    const vod = d.vod;
    if (!vod) { return; }
    const keys: string[][] = [];
    for (let i = 0; i < people.length; i++) {
      keys.push(searchKey(people[i]).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 1; }));
    }
    aiMsg.textContent = (said ? said + ' ' : '') + t('search.ai.castChecking');
    const drop: Record<string, boolean> = {};
    let checked = 0;
    let next = 0;
    function one(): Promise<void> {
      if (stale() || next >= list.length) { return Promise.resolve(); }
      const e = list[next++];
      let p: Promise<MediaDetails | null>;
      try {
        p = e.sec === 'movie' ? vod!.movieDetails(pid, e.item)
          : vod!.seriesDetails(pid, e.item).then(function (s) { return s ? s.details : null; });
      } catch (err) {
        p = Promise.resolve(null);
      }
      return p.then(function (det) {
        if (stale()) { return; }
        const text = det ? searchKey((det.cast || '') + ' ' + (det.director || '')) : '';
        if (!text.replace(/\s+/g, '')) { return; } // cast unknown: keep, unmarked
        checked++;
        for (let k = 0; k < keys.length; k++) {
          let all = keys[k].length > 0;
          for (let w = 0; w < keys[k].length && all; w++) { if (text.indexOf(keys[k][w]) < 0) { all = false; } }
          if (all) {
            e.card.sub = (e.item.year ? e.item.year + ' · ' : '') + '✓ ' + people[k];
            return;
          }
        }
        drop[e.card.key] = true;
      }, function () { /* details failed: keep unmarked */ }).then(one);
    }
    Promise.all([one(), one(), one()]).then(function () {
      if (stale() || !aiRow) { return; }
      const kept: Card[] = [];
      for (let i = 0; i < aiRow.cards.length; i++) { if (!drop[aiRow.cards[i].key]) { kept.push(aiRow.cards[i]); } }
      if (!kept.length) {
        aiRow = null;
        aiMsg.textContent = t('search.ai.people') + (said ? ' ' + said : '');
      } else {
        aiRow = { kind: 'ai', cards: kept, total: kept.length, top: 0, label: t('search.row.ai', { n: formatCount(kept.length) }) };
        aiMsg.textContent = (said ? said + ' ' : '') + t('search.ai.castChecked', { n: formatCount(checked) });
      }
      setRows(titleRows);
      paint();
    });
  }

  function stopTyping(): void {
    if (typeTimer !== null) { clearTimer(typeTimer); typeTimer = null; }
    if (askTimer !== null) { clearTimer(askTimer); askTimer = null; }
  }

  /** Live search: every key changes `typed`; the search runs after a short pause. */
  function typedChanged(): void {
    stopTyping();
    const q = typed.replace(/^\s+|\s+$/g, '');
    if (!q) { run('', true); return; }
    paint();
    typeTimer = setTimer(function () {
      typeTimer = null;
      if (!alive) { return; }
      run(q, true);
      // A request is answered by the request row shortly: say so at once (one search, not two).
      if (isRequest(q) && q !== aiQuery) { aiMsg.textContent = t('search.local.searching'); }
    }, TYPE_PAUSE_MS);
    // A longer pause: a request ("latest movies") is understood automatically.
    askTimer = setTimer(function () {
      askTimer = null;
      if (alive && typed.replace(/^\s+|\s+$/g, '') === q) { autoAsk(q); }
    }, AUTO_ASK_MS);
  }

  function pressKey(): void {
    const key = kb.current();
    if (key.action === 'tv') { if (def) { openKeyboard(); } return; }
    if (key.action === 'ai') { askAi(); return; }
    if (!def) { return; }
    if (key.action === 'char' && key.text) { if (typed.length < MAX_TYPED) { typed += key.text; } }
    else if (key.action === 'space') { if (typed && typed.charAt(typed.length - 1) !== ' ' && typed.length < MAX_TYPED) { typed += ' '; } }
    else if (key.action === 'backspace') { typed = typed.substring(0, typed.length - 1); }
    else if (key.action === 'clear') { typed = ''; }
    typedChanged();
  }

  /** The zone to the right of the keyboard: the results, else the recent searches. */
  function enterResults(): boolean {
    if (rows.length) { zone = 'row'; rowIdx = Math.min(rowIdx, rows.length - 1); return true; }
    if (!typed && !query && recent.length) { zone = 'chips'; chipIdx = 0; return true; }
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
      if (!def) { setMessage(t('search.noAccount')); }
      paint();
      if (def && initialQuery) { run(initialQuery); }
    },
    onShow: function () { paint(); },
    onHide: function () { /* nothing running */ },
    onKey: function (e: RemoteKeyEvent) {
      const k = e.key;
      if (k === 'ok') {
        if (zone === 'rail') { if (!rail.select(railIdx)) { zone = 'kb'; paint(); } return true; }
        if (zone === 'box') { if (def) { openKeyboard(); } return true; }
        if (zone === 'kb') { pressKey(); return true; }
        if (zone === 'chips') { stopTyping(); run(recent[chipIdx]); autoAsk(recent[chipIdx]); return true; }
        const row = rows[rowIdx];
        const c = row ? row.cards[cardIdx[rowIdx]] : null;
        // Live search: a query is added to the recent searches once one of its results is opened.
        if (c) { if (query) { remember(query); } c.open(); }
        return true;
      }
      if (k === 'digit' && e.digit !== undefined && (zone === 'kb' || zone === 'box') && def) {
        if (typed.length < MAX_TYPED) { typed += String(e.digit); }
        typedChanged();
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
        if (zone === 'chips') { chipIdx = Math.min(recent.length - 1, chipIdx + 1); }
        else if (zone === 'row') { cardIdx[rowIdx] = Math.min(rows[rowIdx].cards.length - 1, cardIdx[rowIdx] + 1); }
        else if (zone === 'box') { enterResults(); }
      } else if (k === 'down') {
        if (zone === 'box') { zone = 'kb'; }
        else if (zone === 'row' && rowIdx < rows.length - 1) { rowIdx++; }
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
    destroy: function () { alive = false; gen++; aiGen++; stopTyping(); cancelJobs(); }
  };
}
