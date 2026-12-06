// EliteStream Home M3U (theme system, Phase D): the second Home layout, from the owner's Claude Design
// project "EliteStream Home M3U" (docs/THEME-DESIGN-AUDIT.md). Chosen in Settings → Theme & appearance;
// registered under the same 'home' name, so every flow that returns to Home keeps working.
//
//   Left rail (120, opens to 360 with labels): Search · Home · Live TV · Films · Series ·
//     Favourites & history · Profile & playlist · Settings · Refresh playlist (bottom).
//   Hero (top 612): the focused title — name, badges, date and clock, meta, synopsis, credits,
//     Play and My List (live: Watch live and Favourite), poster or channel art on the right.
//   Rows (below): Continue watching · On TV now · Recently added films · Newest series · My List.
//
// Real data only, from what the app already has: Continue watching (progress), the stored film and
// series catalogues (their "new" categories, else the first titles; one index read and the pages for
// at most 20 titles per row, nothing downloaded), My List, and the live channel list through the
// shared live cache (favourites, then recently watched, else the first category). The programme comes
// from the guide only when it is already in memory. Plot, cast and director of the focused title are
// asked for after the focus rests (ACTIVE_DETAILS_MS), one title at a time, like the Details page.
// Rows the design shows but the app has no data for (trending ranks, "featured" live events) are
// replaced or left out; see the implementation report.
//
// Remote: ◀▶▲▼ move; OK opens (films and series: Details, live: the channel, Continue: resume);
// Info = Details; Back from the hero or rows opens the rail, Back on the rail = exit confirm.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { VodService } from '../services/vod-service.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ProgressEntry, ProgressStore } from '../services/progress.ts';
import { progressKey } from '../services/progress.ts';
import type { Parental } from '../services/parental.ts';
import type { MyList, MyListEntry } from '../services/my-list.ts';
import type { UserLists } from '../services/user-lists.ts';
import type { Channel, MediaDetails, Programme, VodItem } from '../models/content.ts';
import type { VodPlayerParams } from './vod-details-screen.ts';
import { createChannelIndex } from '../content/channel-index.ts';
import { newestCategoryIds } from '../content/search-planner.ts';
import { isLocked, withParental } from './parental-gate.ts';
import { openSection, sectionAvailable } from './sections.ts';
import type { SectionId } from './sections.ts';
import { resumeEntry } from './resume-entry.ts';
import { createIcon } from '../components/brand.ts';
import { M3U_LOGO_PNG, M3U_MARK_PNG } from '../components/m3u-assets.ts';
import { themeColor } from '../styles/themes.ts';
import { formatCount } from './format.ts';
import { clear, h } from '../utils/dom.ts';

export interface HomeM3uDeps {
  doc: Document;
  t: Translate;
  playlists: PlaylistService;
  vod: VodService | null;
  progress?: ProgressStore | null;
  parental?: Parental | null;
  myList?: MyList | null;
  lists?: UserLists | null;
  /** The guide's now / next for a channel (in memory only; nothing is loaded for Home). */
  nowNext?: ((ch: Channel) => { now: Programme | null; next: Programme | null }) | null;
  /** True below the 150 MB working floor: the live row is then left out. */
  memoryLow?: () => boolean;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
}

const ROW_MAX = 20;
const CONT_MAX = 10;
const NEW_DAYS = 7;
const HERO_MS = 120;
export const ACTIVE_DETAILS_MS = 800;
const TOAST_MS = 2800;
/** Design DIMS: poster 200×372, compact live 340×120; cards 24 apart. */
const DIMS: Record<RowKind, { w: number; h: number }> = { poster: { w: 200, h: 372 }, compact: { w: 340, h: 120 } };
const ROW_EXTRA = 40 + 18 + 36; // heading, heading → cards, row gap

type RowKind = 'poster' | 'compact';
type CardKind = 'movie' | 'series' | 'live' | 'cont';
type Zone = 'side' | 'hero' | 'rows' | 'empty';

interface Card {
  kind: CardKind;
  title: string;
  sub: string;
  poster: string;
  item?: VodItem;
  cont?: ProgressEntry;
  channel?: Channel;
  group?: string;
  isNew?: boolean;
  quality?: string;
}

interface Row {
  key: string;
  kind: RowKind;
  title: string;
  live: boolean;
  count: string;
  cards: Card[];
  col: number;
  first: number;
  el: HTMLElement | null;
  strip: HTMLElement | null;
  shown: string;
}

type SideId = 'search' | 'home' | 'live' | 'movies' | 'series' | 'fav' | 'profile' | 'settings' | 'refresh';
const SIDE: Array<{ id: SideId; icon: string; label: string }> = [
  { id: 'search', icon: 'search', label: 'nav.search' },
  { id: 'home', icon: 'home', label: 'nav.home' },
  { id: 'live', icon: 'live', label: 'nav.live' },
  { id: 'movies', icon: 'movie', label: 'nav.movies' },
  { id: 'series', icon: 'series', label: 'nav.series' },
  { id: 'fav', icon: 'favorite', label: 'm3u.favHistory' },
  { id: 'profile', icon: 'account', label: 'm3u.profile' },
  { id: 'settings', icon: 'settings', label: 'nav.settings' },
  { id: 'refresh', icon: 'sync', label: 'm3u.refresh' }
];

/** Image URLs placed in an inline CSS background must not be able to break out of url("…"). */
export function safeUrl(u: string | undefined): boolean {
  return !!u && /^https?:\/\/[^"'()\\\s]+$/.test(u);
}

/** The design's quality badge, only when the title says so ("4K", "UHD", "FHD", "8K"). */
export function qualityOf(name: string): string {
  const m = /(?:^|[^A-Za-z0-9])(8K|4K|UHD|2160P|FHD|1080P)(?![A-Za-z0-9])/i.exec(name || '');
  if (!m) { return ''; }
  const q = m[1].toUpperCase();
  return q === '8K' ? '8K' : q === 'FHD' || q === '1080P' ? 'FHD' : '4K';
}

/** Design poster fallback colour: a hue from the title. */
function hueOf(s: string): number {
  let x = 0;
  for (let i = 0; i < s.length; i++) { x = (x * 33 + s.charCodeAt(i)) % 360; }
  return x;
}

function two(n: number): string { return (n < 10 ? '0' : '') + n; }
function clock(ts: number): string { const d = new Date(ts); return two(d.getHours()) + ':' + two(d.getMinutes()); }

/** Rows of the layout, in the order the design implies (the live row first while the guide has programmes). */
export function orderRows(rows: Row[]): Row[] {
  const live = rows.filter(function (r) { return r.key === 'live'; })[0];
  const out: Row[] = [];
  const cont = rows.filter(function (r) { return r.key === 'cont'; })[0];
  if (cont) { out.push(cont); }
  if (live && live.live) { out.push(live); }
  for (let i = 0; i < rows.length; i++) { if (rows[i].key !== 'cont' && rows[i].key !== 'live') { out.push(rows[i]); } }
  if (live && !live.live) { out.push(live); }
  return out;
}

export function visibleCards(kind: RowKind): number {
  const step = DIMS[kind].w + 24;
  return Math.max(1, Math.floor((1920 - 120 - 72 - 96 + 24) / step));
}

export function createHomeM3uScreen(d: HomeM3uDeps, nav: Router): Screen {
  const t = d.t;
  const doc = d.doc;
  let alive = true;
  let shown = false;
  let phase: 'loading' | 'empty' | 'loaded' = 'loading';
  let zone: Zone = 'hero';
  let last: Zone = 'rows';
  let side = 1;
  let heroBtn = 0;
  let emptyBtn = 0;
  let r = 0;
  let rows: Row[] = [];
  let loadedFor = '';
  let loadSeq = 0;
  let pending = 0;
  let clockTimer: unknown = null;
  let heroTimer: unknown = null;
  let detailsTimer: unknown = null;
  let toastTimer: unknown = null;
  let heroFor: Card | null = null;
  let details: { card: Card; d: MediaDetails | null } | null = null;
  const dateEls: HTMLElement[] = [];

  // ---- DOM ----
  const root = h(doc, 'div', { className: 'ss-m3u' });
  const backdrop = h(doc, 'div', { className: 'ss-m3u__backdrop' });
  const hero = h(doc, 'div', { className: 'ss-m3u__hero' });
  const rowsIn = h(doc, 'div', { className: 'ss-m3u__rowsin' });
  const rowsBox = h(doc, 'div', { className: 'ss-m3u__rows' }, [rowsIn]);
  const noRows = h(doc, 'div', { className: 'ss-m3u__norows is-hidden', text: t('m3u.noRows') });
  const loading = h(doc, 'div', { className: 'ss-m3u__loading' });
  const empty = h(doc, 'div', { className: 'ss-m3u__empty is-hidden' });
  const toastTitle = h(doc, 'div', { className: 'ss-m3u__toasttitle' });
  const toastSub = h(doc, 'div', { className: 'ss-m3u__toastsub' });
  const toast = h(doc, 'div', { className: 'ss-m3u__toast is-hidden' }, [toastTitle, toastSub]);
  const rail = h(doc, 'div', { className: 'ss-m3u-rail' });
  const sideEls: HTMLElement[] = [];
  const emptyBtns: HTMLElement[] = [];

  function dateEl(): HTMLElement {
    const el = h(doc, 'div', { className: 'ss-m3u__date' });
    dateEls.push(el);
    return el;
  }
  function dateText(): string {
    const now = new Date(d.now());
    return t('home.date', { day: t('day.' + now.getDay()), date: now.getDate(), month: t('month.' + now.getMonth()) }) + ' ' + clock(d.now());
  }

  function buildRail(): void {
    rail.appendChild(h(doc, 'div', { className: 'ss-m3u-rail__brand' }, [
      h(doc, 'img', { className: 'ss-m3u-rail__mark', attrs: { src: M3U_MARK_PNG, alt: '' } }),
      h(doc, 'div', { className: 'ss-m3u-rail__words' }, [
        h(doc, 'div', { className: 'ss-m3u-rail__elite', text: 'ELITE' }),
        h(doc, 'div', { className: 'ss-m3u-rail__player', text: 'STREAM PLAYER' })
      ])
    ]));
    for (let i = 0; i < SIDE.length; i++) {
      const s = SIDE[i];
      if (s.id === 'refresh') { rail.appendChild(h(doc, 'div', { className: 'ss-m3u-rail__fill' })); }
      const label = h(doc, 'div', { className: 'ss-m3u-rail__label', text: t(s.label) });
      if (s.id === 'refresh') { label.appendChild(h(doc, 'span', { className: 'ss-m3u-rail__hint', text: t('m3u.refreshHint') })); }
      const el = h(doc, 'div', { className: 'ss-m3u-rail__item', attrs: { 'data-side': s.id } }, [createIcon(doc, s.icon, '', 'ss-m3u-rail__icon'), label]);
      sideEls.push(el);
      rail.appendChild(el);
      if (s.id === 'search') { rail.appendChild(h(doc, 'div', { className: 'ss-m3u-rail__divider' })); }
    }
  }

  function sideOk(i: number): boolean {
    const id = SIDE[i].id;
    const pid = d.playlists.activeId();
    if (id === 'home') { return true; }
    if (id === 'fav') { return sectionAvailable(nav, d.playlists, 'favourites'); }
    if (id === 'profile') { return !!pid && nav.isRegistered('playlist-details'); }
    if (id === 'refresh') { return !!pid && nav.isRegistered('playlist-details') && d.playlists.storageState().status === 'ok'; }
    return sectionAvailable(nav, d.playlists, id as SectionId);
  }

  function paintRail(): void {
    rail.className = 'ss-m3u-rail' + (zone === 'side' ? ' is-open' : '');
    for (let i = 0; i < sideEls.length; i++) {
      sideEls[i].className = 'ss-m3u-rail__item' + (SIDE[i].id === 'refresh' ? ' ss-m3u-rail__item--bottom' : '') +
        (SIDE[i].id === 'home' ? ' is-current' : '') + (zone === 'side' && side === i ? ' is-focused' : '') + (sideOk(i) ? '' : ' is-disabled');
    }
  }

  function buildLoading(): void {
    function sk(w: number, hgt: number, extra?: string, radius?: number): HTMLElement {
      const el = h(doc, 'div', { className: 'ss-m3u__sk' + (extra ? ' ' + extra : '') });
      el.style.width = w + 'px';
      el.style.height = hgt + 'px';
      if (radius) { el.style.borderRadius = radius + 'px'; }
      return el;
    }
    function at(el: HTMLElement, top: number): HTMLElement { el.style.marginTop = top + 'px'; return el; }
    const top = h(doc, 'div', { className: 'ss-m3u__top' }, [sk(620, 70, '', 12), at(sk(70, 40, '', 8), 0), h(doc, 'div', { className: 'ss-m3u__spacer' }), dateEl()]);
    (top.childNodes[1] as HTMLElement).style.marginLeft = '22px';
    const cards = h(doc, 'div', { className: 'ss-m3u-row__strip' });
    cards.style.paddingLeft = '0';
    for (let i = 0; i < 7; i++) {
      const c = h(doc, 'div', { className: 'ss-m3u-card' }, [sk(200, 300, 'ss-m3u__sk--card', 14), at(sk(150, 20, 'ss-m3u__sk--card'), 14)]);
      cards.appendChild(c);
    }
    const rowsSk = h(doc, 'div', {}, [sk(280, 34, '', 8), at(cards, 18)]);
    rowsSk.style.position = 'absolute';
    rowsSk.style.left = '72px';
    rowsSk.style.top = '624px';
    loading.appendChild(top);
    loading.appendChild(at(sk(300, 22), 22));
    loading.appendChild(at(sk(520, 30), 22));
    loading.appendChild(at(sk(980, 26, 'ss-m3u__sk--soft'), 22));
    loading.appendChild(at(sk(940, 26, 'ss-m3u__sk--soft'), 12));
    loading.appendChild(at(sk(620, 26, 'ss-m3u__sk--soft'), 12));
    const btns = h(doc, 'div', { className: 'ss-m3u__buttons' }, [sk(220, 68, '', 34), sk(240, 68, '', 34)]);
    (btns.childNodes[1] as HTMLElement).style.marginLeft = '20px';
    loading.appendChild(at(btns, 62));
    loading.appendChild(h(doc, 'div', { className: 'ss-m3u__loadmark' }, [
      h(doc, 'img', { className: 'ss-m3u__sk', attrs: { src: M3U_MARK_PNG, alt: '' } }),
      h(doc, 'div', { className: 'ss-m3u__loadtext', text: t('m3u.loading') })
    ]));
    loading.appendChild(rowsSk);
  }

  function buildEmpty(): void {
    const btnBox = h(doc, 'div', { className: 'ss-m3u__emptybtns' });
    const defs: Array<[string, string]> = [['link', 'm3u.addM3u'], ['key', 'm3u.addXtream']];
    for (let i = 0; i < defs.length; i++) {
      const b = h(doc, 'div', { className: 'ss-m3u__btn' }, [createIcon(doc, defs[i][0], '', 'ss-m3u__btnicon'), h(doc, 'span', { text: t(defs[i][1]) })]);
      if (i) { b.style.marginLeft = '20px'; }
      emptyBtns.push(b);
      btnBox.appendChild(b);
    }
    empty.appendChild(dateEl());
    empty.appendChild(h(doc, 'div', { className: 'ss-m3u__emptybox' }, [
      h(doc, 'img', { className: 'ss-m3u__emptylogo', attrs: { src: M3U_LOGO_PNG, alt: 'Elite Stream Player' } }),
      h(doc, 'div', { className: 'ss-m3u__emptytitle', text: t('m3u.emptyTitle') }),
      h(doc, 'div', { className: 'ss-m3u__emptytext', text: t('m3u.emptyText') }),
      btnBox,
      h(doc, 'div', { className: 'ss-m3u__formats', text: t('m3u.formats') })
    ]));
  }

  function canAdd(): boolean {
    return nav.isRegistered('playlist-form') && d.playlists.storageState().status === 'ok';
  }

  // ---- data ----
  function locked(adult: boolean): boolean { return isLocked(d.parental, adult); }

  function vodCard(it: VodItem, section: 'movie' | 'series', nowS: number): Card {
    const bits: string[] = [];
    if (it.year) { bits.push(String(it.year)); }
    if (section === 'movie' && typeof it.rating === 'number' && it.rating > 0) { bits.push('★ ' + it.rating.toFixed(1)); }
    if (section === 'series' && it.genre) { bits.push(it.genre.split(/[,/]/)[0].replace(/^\s+|\s+$/g, '')); }
    return {
      kind: section, title: it.name, sub: bits.join(' · '), poster: safeUrl(it.poster) ? it.poster as string : '', item: it,
      isNew: !!it.added && nowS - it.added >= 0 && nowS - it.added < NEW_DAYS * 86400, quality: qualityOf(it.name)
    };
  }

  function makeRow(key: string, kind: RowKind, title: string, count: string, cards: Card[], live?: boolean): Row {
    return { key: key, kind: kind, title: title, live: !!live, count: count, cards: cards, col: 0, first: 0, el: null, strip: null, shown: '' };
  }

  function loadVod(pid: string, section: 'movie' | 'series', seq: number, done: (row: Row | null) => void): void {
    const vod = d.vod;
    if (!vod || !vod.supported(pid)) { done(null); return; }
    vod.load(pid, section).then(function (l) {
      if (seq !== loadSeq || !alive || l.status !== 'ok') { done(null); return null; }
      const v = l.view;
      // The provider's "new" categories first (their titles are the recently added ones), else the
      // first titles of the list. At most 2 × ROW_MAX positions are read.
      const want: number[] = [];
      const seen: Record<number, boolean> = {};
      const cats = newestCategoryIds(v.categories);
      for (let c = 0; c < cats.length && want.length < ROW_MAX * 2; c++) {
        const ref = v.byCategory(cats[c]);
        for (let i = 0; i < ref.length && want.length < ROW_MAX * 2; i++) { const p = ref.at(i); if (!seen[p]) { seen[p] = true; want.push(p); } }
      }
      const all = v.all();
      for (let i = 0; i < all.length && want.length < ROW_MAX; i++) { const p = all.at(i); if (!seen[p]) { seen[p] = true; want.push(p); } }
      return v.ensure(want).then(function () {
        if (seq !== loadSeq || !alive) { done(null); return; }
        const items: VodItem[] = [];
        for (let i = 0; i < want.length; i++) {
          const it = v.item(want[i]);
          if (it && !locked(it.adult)) { items.push(it); }
        }
        // Newest first when the date is known; otherwise (the stored catalogue pages keep no "added"
        // date) the provider's order. The position breaks ties: Array.sort is not stable on Tizen 3.
        const at: Record<string, number> = {};
        for (let i = 0; i < items.length; i++) { at[items[i].id] = i; }
        items.sort(function (a, b) { return ((b.added || 0) - (a.added || 0)) || (at[a.id] - at[b.id]); });
        const nowS = Math.floor(d.now() / 1000);
        const cards = items.slice(0, ROW_MAX).map(function (it) { return vodCard(it, section, nowS); });
        done(cards.length ? makeRow(section === 'movie' ? 'movies' : 'series', 'poster', t(section === 'movie' ? 'm3u.movies' : 'm3u.series'),
          t(section === 'movie' ? 'home.countTitles' : 'home.countSeries', { n: formatCount(v.total) }), cards) : null);
      });
    }).then(null, function () { done(null); });
  }

  function loadLive(pid: string, seq: number, done: (row: Row | null) => void): void {
    if (!nav.isRegistered('live-tv') || (d.memoryLow && d.memoryLow())) { done(null); return; }
    d.playlists.loadLive(pid).then(function (l) {
      if (seq !== loadSeq || !alive || l.status !== 'ok') { done(null); return; }
      const idx = createChannelIndex(l.catalogue);
      const lists = d.lists;
      let picks: number[] = [];
      if (lists) { picks = idx.resolve(lists.favourites(pid).concat(lists.recent(pid))); }
      // Favourites and recently watched first, then the channels of the first categories (no adult
      // categories) until the row is full; duplicates are skipped below.
      for (let c = 0; c < idx.categories.length && picks.length < ROW_MAX * 2; c++) {
        if (!idx.categories[c].adult) { picks = picks.concat(idx.byCategory(idx.categories[c].id).slice(0, ROW_MAX)); }
      }
      const catName: Record<string, string> = {};
      for (let c = 0; c < idx.categories.length; c++) { catName[idx.categories[c].id] = idx.categories[c].name; }
      const cards: Card[] = [];
      const seen: Record<string, boolean> = {};
      let guide = false;
      for (let i = 0; i < picks.length && cards.length < ROW_MAX; i++) {
        const ch = idx.channels[picks[i]];
        if (!ch || seen[ch.id] || locked(ch.adult)) { continue; }
        seen[ch.id] = true;
        const nn = d.nowNext ? d.nowNext(ch) : null;
        if (nn && nn.now) { guide = true; }
        cards.push({ kind: 'live', title: ch.name, sub: nn && nn.now ? nn.now.title : '', poster: safeUrl(ch.logo) ? ch.logo as string : '', channel: ch, group: catName[ch.categoryId] || '' });
      }
      done(cards.length ? makeRow('live', 'compact', t('m3u.live'), t('home.countChannels', { n: formatCount(l.catalogue.channels.length) }), cards, guide) : null);
    }, function () { done(null); });
  }

  function contRow(pid: string): Row | null {
    if (!d.progress || !nav.isRegistered('vod-player')) { return null; }
    const all = d.progress.list(pid);
    const cards: Card[] = [];
    for (let i = 0; i < all.length && cards.length < CONT_MAX; i++) {
      const e = all[i];
      if (locked(!!(e.item && e.item.adult))) { continue; }
      const left = t('m3u.left', { m: Math.max(1, Math.round((e.dur - e.pos) / 60000)) });
      cards.push({ kind: 'cont', title: e.title, sub: (e.sub ? e.sub + ' · ' : '') + left, poster: safeUrl(e.poster) ? e.poster : '', item: e.item, cont: e, quality: qualityOf(e.title) });
    }
    return cards.length ? makeRow('cont', 'poster', t('m3u.continue'), '', cards) : null;
  }

  function myListRow(pid: string): Row | null {
    const ml = d.myList;
    if (!ml || !nav.isRegistered('vod-details')) { return null; }
    const both = ml.list(pid, 'movie').map(function (e): { e: MyListEntry; s: 'movie' | 'series' } { return { e: e, s: 'movie' }; })
      .concat(ml.list(pid, 'series').map(function (e): { e: MyListEntry; s: 'movie' | 'series' } { return { e: e, s: 'series' }; }));
    both.sort(function (a, b) { return b.e.at - a.e.at; });
    const nowS = Math.floor(d.now() / 1000);
    const cards: Card[] = [];
    for (let i = 0; i < both.length && cards.length < ROW_MAX; i++) {
      if (!locked(both[i].e.item.adult)) { cards.push(vodCard(both[i].e.item, both[i].s, nowS)); }
    }
    return cards.length ? makeRow('mylist', 'poster', t('m3u.myList'), t('home.countTitles', { n: formatCount(both.length) }), cards) : null;
  }

  /** (Re)builds the rows for the active account. Stored data only; nothing is downloaded. */
  function load(force: boolean): void {
    const pid = d.playlists.activeId();
    const def = pid ? d.playlists.get(pid) : null;
    if (!pid || !def) {
      loadSeq++;
      loadedFor = '';
      rows = [];
      phase = 'empty';
      if (zone !== 'side') { zone = 'empty'; }
      render();
      // At the first start the stored list is still being checked: the Add buttons appear once it is.
      if (d.playlists.storageState().status === 'checking') {
        const seq = loadSeq;
        d.playlists.whenChecked().then(function () { if (alive && seq === loadSeq && phase === 'empty') { load(false); } }, function () { /* state stays; nothing to add */ });
      }
      return;
    }
    if (!force && loadedFor === pid) {
      // Back on Home: Continue watching and My List may have changed; the catalogue rows have not.
      const keep = rows.filter(function (x) { return x.key !== 'cont' && x.key !== 'mylist'; });
      const next = keep.slice();
      const c = contRow(pid);
      const m = myListRow(pid);
      if (c) { next.push(c); }
      if (m) { next.push(m); }
      setRows(next);
      return;
    }
    loadedFor = pid;
    const seq = ++loadSeq;
    phase = 'loading';
    render();
    const got: Row[] = [];
    const c0 = contRow(pid);
    if (c0) { got.push(c0); }
    pending = 3;
    const finish = function (row: Row | null): void {
      if (seq !== loadSeq || !alive) { return; }
      if (row) { got.push(row); }
      pending--;
      if (pending > 0) { return; }
      const m = myListRow(pid);
      if (m) { got.push(m); }
      phase = 'loaded';
      if (zone === 'empty') { zone = 'hero'; }
      setRows(got);
    };
    loadLive(pid, seq, finish);
    loadVod(pid, 'movie', seq, finish);
    loadVod(pid, 'series', seq, finish);
  }

  function setRows(next: Row[]): void {
    const before = rows[r] ? rows[r].key : '';
    const cols: Record<string, number> = {};
    for (let i = 0; i < rows.length; i++) { cols[rows[i].key] = rows[i].col; }
    rows = orderRows(next);
    for (let i = 0; i < rows.length; i++) {
      const c = cols[rows[i].key];
      if (c !== undefined) { rows[i].col = Math.min(c, rows[i].cards.length - 1); }
      if (rows[i].key === before) { r = i; }
    }
    if (r >= rows.length) { r = Math.max(0, rows.length - 1); }
    if (!rows.length && zone === 'rows') { zone = 'hero'; }
    clear(rowsIn);
    for (let i = 0; i < rows.length; i++) { rowsIn.appendChild(buildRow(rows[i])); }
    render();
  }

  // ---- rows ----
  function buildRow(row: Row): HTMLElement {
    const head = h(doc, 'div', { className: 'ss-m3u-row__head' }, [h(doc, 'div', { className: 'ss-m3u-row__title', text: row.title })]);
    if (row.live) {
      head.appendChild(h(doc, 'div', { className: 'ss-m3u-row__badge' }, [h(doc, 'div', { className: 'ss-m3u__dot' }), h(doc, 'span', { text: t('m3u.liveBadge') })]));
    }
    if (row.count) { head.appendChild(h(doc, 'div', { className: 'ss-m3u-row__count', text: row.count })); }
    row.strip = h(doc, 'div', { className: 'ss-m3u-row__strip ss-m3u-row__strip--' + row.kind });
    row.el = h(doc, 'div', { className: 'ss-m3u-row', attrs: { 'data-row': row.key } }, [head, row.strip]);
    row.shown = '';
    return row.el;
  }

  function progressPct(p: Programme | null): number {
    if (!p || p.end <= p.start) { return 0; }
    return Math.max(0, Math.min(100, (d.now() - p.start) * 100 / (p.end - p.start)));
  }

  function cardEl(c: Card, focused: boolean, i: number): HTMLElement {
    if (c.kind === 'live') {
      const plate = h(doc, 'div', { className: 'ss-m3u-live__plate' });
      if (c.poster) { const lg = h(doc, 'div', { className: 'ss-m3u__logo' }); lg.style.backgroundImage = 'url("' + c.poster + '")'; plate.appendChild(lg); }
      const nn = c.channel && d.nowNext ? d.nowNext(c.channel) : null;
      const fill = h(doc, 'div', { className: 'ss-m3u-live__fill' });
      fill.style.width = progressPct(nn ? nn.now : null).toFixed(1) + '%';
      return h(doc, 'div', { className: 'ss-m3u-live' + (focused ? ' is-focused' : ''), attrs: { 'data-card': String(i) } }, [plate, h(doc, 'div', { className: 'ss-m3u-live__info' }, [
        h(doc, 'div', { className: 'ss-m3u-live__ch' }, [h(doc, 'div', { className: 'ss-m3u-live__dot' }), h(doc, 'div', { className: 'ss-m3u-live__name', text: c.title })]),
        h(doc, 'div', { className: 'ss-m3u-live__prog', text: nn && nn.now ? nn.now.title : c.title }),
        h(doc, 'div', { className: 'ss-m3u-live__bar' }, [fill])
      ])]);
    }
    const art = h(doc, 'div', { className: 'ss-m3u-card__art' });
    const hue = hueOf(c.title);
    art.style.background = 'linear-gradient(165deg, hsl(' + hue + ', 42%, 30%) 0%, hsl(' + ((hue + 40) % 360) + ', 38%, 12%) 100%)';
    art.appendChild(h(doc, 'div', { className: 'ss-m3u-card__fallback' }, [
      createIcon(doc, c.kind === 'series' || (c.cont && c.cont.section === 'series') ? 'series' : 'movie', '', 'ss-m3u-card__ficon'),
      h(doc, 'div', { className: 'ss-m3u-card__ftitle', text: c.title })
    ]));
    if (c.poster) { const img = h(doc, 'div', { className: 'ss-m3u-card__img' }); img.style.backgroundImage = 'url("' + c.poster + '")'; art.appendChild(img); }
    if (c.quality) { art.appendChild(h(doc, 'div', { className: 'ss-m3u-card__q' + (c.quality === '4K' ? ' is-4k' : c.quality === '8K' ? ' is-8k' : ''), text: c.quality })); }
    if (c.isNew) { art.appendChild(h(doc, 'div', { className: 'ss-m3u-card__new', text: t('m3u.new') })); }
    if (c.cont && c.cont.dur > 0) {
      const f = h(doc, 'div', { className: 'ss-m3u-card__barfill' });
      f.style.width = Math.max(2, Math.min(100, c.cont.pos * 100 / c.cont.dur)).toFixed(1) + '%';
      art.appendChild(h(doc, 'div', { className: 'ss-m3u-card__bar' }, [f]));
    }
    return h(doc, 'div', { className: 'ss-m3u-card' + (focused ? ' is-focused' : ''), attrs: { 'data-card': String(i) } }, [art, h(doc, 'div', { className: 'ss-m3u-card__text' }, [
      h(doc, 'div', { className: 'ss-m3u-card__title', text: c.title }),
      h(doc, 'div', { className: 'ss-m3u-card__sub', text: c.sub })
    ])]);
  }

  /** Only the visible window of a row is in the DOM (7 posters / 4 live cards, plus one). */
  function paintRow(row: Row, ri: number): void {
    if (!row.strip) { return; }
    // Tizen 3 memory: one row fills the visible row area, so only the focused row and its two
    // neighbours keep cards (and their decoded posters); the others are emptied until reached.
    if (Math.abs(ri - r) > 1) {
      if (row.shown !== 'off') { row.shown = 'off'; clear(row.strip); }
      return;
    }
    const n = row.cards.length;
    const vis = visibleCards(row.kind);
    row.first = Math.max(0, Math.min(row.first, n - vis));
    const focusAt = zone === 'rows' && ri === r ? row.col : -1;
    const key = row.first + ':' + focusAt;
    if (row.shown === key) { return; }
    row.shown = key;
    clear(row.strip);
    for (let i = row.first; i < n && i < row.first + vis + 1; i++) { row.strip.appendChild(cardEl(row.cards[i], i === focusAt, i)); }
  }

  function moveCol(row: Row, c: number): void {
    const n = row.cards.length;
    const vis = visibleCards(row.kind);
    let f = row.first;
    if (c < f + 1) { f = c - 1; }
    if (c > f + vis - 2) { f = c - vis + 2; }
    row.first = Math.max(0, Math.min(f, n - vis));
    row.col = c;
  }

  // ---- hero ----
  function focusedCard(): Card | null {
    if (phase !== 'loaded') { return null; }
    const row = rows[r];
    return row ? row.cards[row.col] || null : null;
  }

  function inMyList(c: Card): boolean {
    const pid = d.playlists.activeId();
    const sec = sectionOf(c);
    return !!(pid && d.myList && c.item && sec && d.myList.has(pid, sec, c.item.id));
  }
  function isFav(c: Card): boolean {
    const pid = d.playlists.activeId();
    return !!(pid && d.lists && c.channel && d.lists.isFavourite(pid, c.channel.id));
  }
  function sectionOf(c: Card): 'movie' | 'series' | null {
    if (c.kind === 'movie' || c.kind === 'series') { return c.kind; }
    if (c.kind === 'cont' && c.cont) { return c.cont.section; }
    return null;
  }
  function buttonsFor(c: Card): Array<{ icon: string; label: string }> {
    if (c.kind === 'live') { return [{ icon: 'play', label: t('m3u.watch') }, { icon: isFav(c) ? 'check' : 'add', label: t(isFav(c) ? 'm3u.inFav' : 'm3u.fav') }]; }
    const out = [{ icon: 'play', label: t(c.kind === 'series' ? 'm3u.episodes' : 'm3u.play') }];
    if (d.myList && c.item && sectionOf(c)) { out.push({ icon: inMyList(c) ? 'check' : 'add', label: t(inMyList(c) ? 'm3u.inList' : 'm3u.list') }); }
    return out;
  }

  function paintHero(): void {
    clear(hero);
    const c = focusedCard();
    if (!c) {
      hero.appendChild(h(doc, 'div', { className: 'ss-m3u__top' }, [h(doc, 'div', { className: 'ss-m3u__spacer' }), dateEl()]));
      paintDates();
      return;
    }
    const live = c.kind === 'live';
    const nn = live && c.channel && d.nowNext ? d.nowNext(c.channel) : null;
    const prog = nn ? nn.now : null;
    const title = live ? (prog ? prog.title : c.title) : c.title;
    const top = h(doc, 'div', { className: 'ss-m3u__top' }, [h(doc, 'div', { className: 'ss-m3u__title' + (title.length > 32 ? ' ss-m3u__title--s' : title.length > 22 ? ' ss-m3u__title--m' : ''), text: title })]);
    if (live) { top.appendChild(h(doc, 'div', { className: 'ss-m3u__livebadge' }, [h(doc, 'div', { className: 'ss-m3u__dot' }), h(doc, 'span', { text: t('m3u.liveBadge') })])); }
    if (c.quality) { top.appendChild(h(doc, 'div', { className: 'ss-m3u__quality' + (c.quality === '4K' ? ' is-4k' : c.quality === '8K' ? ' is-8k' : ''), text: c.quality })); }
    top.appendChild(h(doc, 'div', { className: 'ss-m3u__spacer' }));
    top.appendChild(dateEl());
    const info = h(doc, 'div', { className: 'ss-m3u__info' });
    const det = details && details.card === c ? details.d : null;
    if (live) {
      const mini = h(doc, 'div', { className: 'ss-m3u__minilogo' });
      if (c.poster) { const lg = h(doc, 'div', { className: 'ss-m3u__logo' }); lg.style.backgroundImage = 'url("' + c.poster + '")'; mini.appendChild(lg); }
      info.appendChild(h(doc, 'div', { className: 'ss-m3u__source' }, [
        h(doc, 'div', { className: 'ss-m3u__sourcelabel', text: t('m3u.source') }), mini,
        h(doc, 'div', { className: 'ss-m3u__channel', text: c.title }),
        h(doc, 'div', { className: 'ss-m3u__group', text: c.group ? '· ' + c.group : '' })
      ]));
    } else {
      const sec = sectionOf(c);
      const group = c.kind === 'cont' ? t('m3u.continue') : c.kind === 'series' && c.item && c.item.genre ? c.item.genre : t('m3u.recent');
      info.appendChild(h(doc, 'div', { className: 'ss-m3u__eyebrow', text: t(sec === 'series' ? 'm3u.serie' : 'm3u.film') + ' · ' + group }));
    }
    const meta: string[] = [];
    if (live && prog) {
      meta.push(clock(prog.start) + ' – ' + clock(prog.end));
      meta.push(t('m3u.left', { m: Math.max(0, Math.round((prog.end - d.now()) / 60000)) }));
    } else if (!live) {
      const it = c.item;
      const year = (det && det.year) || (it && it.year);
      if (year) { meta.push(String(year)); }
      if (c.kind === 'cont' && c.cont) { meta.push(c.sub); }
      else if (det && det.durationSec) { const m = Math.round(det.durationSec / 60); meta.push(m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'); }
      const rating = (det && det.rating) || (it && it.rating);
      if (rating) { meta.push('★ ' + rating.toFixed(1)); }
    }
    const metaRow = h(doc, 'div', { className: 'ss-m3u__metarow' });
    if (meta.length) { metaRow.appendChild(h(doc, 'div', { className: 'ss-m3u__meta', text: meta.join('   ·   ') })); }
    const genres = (det && det.genre) || (c.item && c.item.genre) || '';
    const gl = genres ? genres.split(/[,/]/) : [];
    for (let i = 0; i < gl.length && i < 3; i++) {
      const g = gl[i].replace(/^\s+|\s+$/g, '');
      if (g) { metaRow.appendChild(h(doc, 'div', { className: 'ss-m3u__chip', text: g })); }
    }
    if (metaRow.childNodes.length) { info.appendChild(metaRow); }
    if (live && prog) {
      const fill = h(doc, 'div', { className: 'ss-m3u__progressfill' });
      fill.style.width = progressPct(prog).toFixed(1) + '%';
      info.appendChild(h(doc, 'div', { className: 'ss-m3u__progress' }, [fill]));
    }
    const syn = live ? (prog && prog.desc ? prog.desc : '') : det && det.plot ? det.plot : '';
    info.appendChild(h(doc, 'p', { className: 'ss-m3u__syn' + (syn ? '' : ' is-none'), text: syn || (live ? t('m3u.noGuide') : details && details.card === c ? t('m3u.noSyn') : '') }));
    if (det && (det.cast || det.director)) {
      const cr = h(doc, 'div', { className: 'ss-m3u__credits' });
      if (det.cast) { cr.appendChild(h(doc, 'div', { className: 'ss-m3u__credit' }, [h(doc, 'div', { className: 'ss-m3u__creditlabel', text: t('m3u.cast') }), h(doc, 'div', { className: 'ss-m3u__creditvalue', text: det.cast })])); }
      if (det.director) { cr.appendChild(h(doc, 'div', { className: 'ss-m3u__credit' }, [h(doc, 'div', { className: 'ss-m3u__creditlabel', text: t(sectionOf(c) === 'series' ? 'm3u.creators' : 'm3u.director') }), h(doc, 'div', { className: 'ss-m3u__creditvalue', text: det.director })])); }
      info.appendChild(cr);
    }
    const btns = buttonsFor(c);
    if (heroBtn >= btns.length) { heroBtn = 0; }
    const box = h(doc, 'div', { className: 'ss-m3u__buttons' });
    for (let i = 0; i < btns.length; i++) {
      box.appendChild(h(doc, 'div', { className: 'ss-m3u__btn' + (i === 0 ? ' ss-m3u__btn--primary' : '') + (zone === 'hero' && heroBtn === i ? ' is-focused' : ''), attrs: { 'data-hero-btn': String(i) } }, [
        createIcon(doc, btns[i].icon, '', 'ss-m3u__btnicon'), h(doc, 'span', { text: btns[i].label })
      ]));
    }
    info.appendChild(box);
    const body = h(doc, 'div', { className: 'ss-m3u__body' }, [info]);
    if (live) {
      const plate = h(doc, 'div', { className: 'ss-m3u__plate' });
      if (c.poster) { const lg = h(doc, 'div', { className: 'ss-m3u__logo' }); lg.style.backgroundImage = 'url("' + c.poster + '")'; plate.appendChild(lg); }
      const art = h(doc, 'div', { className: 'ss-m3u__liveart' }, [plate, h(doc, 'div', { className: 'ss-m3u__livetag', text: t('m3u.liveBadge') })]);
      if (prog) {
        art.appendChild(h(doc, 'div', { className: 'ss-m3u__times' }, [h(doc, 'span', { text: clock(prog.start) + ' – ' + clock(prog.end) }), h(doc, 'span', { text: t('m3u.left', { m: Math.max(0, Math.round((prog.end - d.now()) / 60000)) }) })]));
      }
      body.appendChild(art);
    } else {
      const p = h(doc, 'div', { className: 'ss-m3u__poster' });
      if (c.poster) { p.style.backgroundImage = 'url("' + c.poster + '")'; }
      body.appendChild(p);
    }
    hero.appendChild(top);
    hero.appendChild(body);
    paintDates();
  }

  function paintDates(): void {
    const txt = dateText();
    for (let i = dateEls.length - 1; i >= 0; i--) {
      if (!dateEls[i].parentNode) { dateEls.splice(i, 1); continue; }
      dateEls[i].textContent = txt;
    }
  }

  /** The backdrop (the poster, scaled up and dimmed) and the details request wait for the focus to rest. */
  function scheduleHero(): void {
    const c = focusedCard();
    if (c === heroFor) { return; }
    heroFor = c;
    if (heroTimer !== null) { d.clearTimer(heroTimer); }
    if (detailsTimer !== null) { d.clearTimer(detailsTimer); detailsTimer = null; }
    heroTimer = d.setTimer(function () {
      heroTimer = null;
      if (!alive) { return; }
      const cc = focusedCard();
      backdrop.style.backgroundImage = cc && cc.kind !== 'live' && cc.poster ? 'url("' + cc.poster + '")' : 'none';
    }, HERO_MS);
    if (c && c.item && sectionOf(c) && d.vod && !(details && details.card === c)) {
      detailsTimer = d.setTimer(function () {
        detailsTimer = null;
        fetchDetails(c);
      }, ACTIVE_DETAILS_MS);
    }
  }

  function fetchDetails(c: Card): void {
    const pid = d.playlists.activeId();
    const vod = d.vod;
    if (!alive || !shown || !pid || !vod || !c.item || focusedCard() !== c) { return; }
    const p: Promise<MediaDetails | null> = sectionOf(c) === 'movie' ? vod.movieDetails(pid, c.item)
      : vod.seriesDetails(pid, c.item).then(function (s) { return s ? s.details : null; });
    p.then(function (md) {
      if (!alive) { return; }
      details = { card: c, d: md };
      if (focusedCard() === c) { paintHero(); }
    }, function () {
      if (alive) { details = { card: c, d: null }; if (focusedCard() === c) { paintHero(); } }
    });
  }

  // ---- whole screen ----
  function render(): void {
    loading.className = 'ss-m3u__loading' + (phase === 'loading' ? '' : ' is-hidden');
    empty.className = 'ss-m3u__empty' + (phase === 'empty' ? '' : ' is-hidden');
    hero.className = 'ss-m3u__hero' + (phase === 'loaded' ? '' : ' is-hidden');
    rowsBox.className = 'ss-m3u__rows' + (phase === 'loaded' ? '' : ' is-hidden');
    noRows.className = 'ss-m3u__norows' + (phase === 'loaded' && !rows.length ? '' : ' is-hidden');
    if (phase === 'empty') {
      for (let i = 0; i < emptyBtns.length; i++) {
        emptyBtns[i].className = 'ss-m3u__btn' + (zone === 'empty' && emptyBtn === i ? ' is-focused' : '') + (canAdd() ? '' : ' is-hidden');
      }
    }
    if (phase === 'loaded') {
      let y = 0;
      for (let i = 0; i < r; i++) { y -= DIMS[rows[i].kind].h + ROW_EXTRA; }
      rowsIn.style.webkitTransform = 'translateY(' + y + 'px)';
      rowsIn.style.transform = 'translateY(' + y + 'px)';
      for (let i = 0; i < rows.length; i++) { paintRow(rows[i], i); }
      paintHero();
      scheduleHero();
    } else {
      backdrop.style.backgroundImage = 'none';
      paintDates();
    }
    paintRail();
  }

  function showToast(title: string, sub: string): void {
    toastTitle.textContent = title;
    toastSub.textContent = sub;
    toast.className = 'ss-m3u__toast';
    if (toastTimer !== null) { d.clearTimer(toastTimer); }
    toastTimer = d.setTimer(function () { toastTimer = null; toast.className = 'ss-m3u__toast is-hidden'; }, TOAST_MS);
  }

  // ---- actions (existing flows only) ----
  function openCard(c: Card, info: boolean): void {
    const pid = d.playlists.activeId();
    if (!pid) { return; }
    if (c.kind === 'cont' && c.cont) {
      resumeEntry({ nav: nav, playlists: d.playlists, vod: d.vod, alive: function () { return alive; } }, c.cont, info);
      return;
    }
    if (c.kind === 'live' && c.channel) {
      nav.push('live-tv', { playlistId: pid, resume: { channelId: c.channel.id } });
      return;
    }
    const it = c.item;
    if (!it) { return; }
    withParental(nav, d.parental, it.adult, it.name, function () { nav.push('vod-details', { playlistId: pid, section: c.kind, item: it }); });
  }

  function play(c: Card): void {
    const pid = d.playlists.activeId();
    const vod = d.vod;
    if (c.kind !== 'movie' || !pid || !vod || !c.item || !nav.isRegistered('vod-player')) { openCard(c, false); return; }
    // A film plays at once, from where it was left (the Details page's Play does the same).
    const it = c.item;
    const key = progressKey('movie', it.id);
    const e = d.progress ? d.progress.get(pid, key) : null;
    const pp: VodPlayerParams = {
      playlistId: pid, ref: vod.movieRef(pid, it), title: it.name, startMs: e ? e.pos : 0,
      progress: { key: key, section: 'movie', title: it.name, sub: '', poster: it.poster || '', item: it },
      subs: { kind: 'movie', tmdbId: null, title: it.name, year: it.year || null }
    };
    withParental(nav, d.parental, it.adult, it.name, function () { nav.push('vod-player', pp as unknown as Record<string, unknown>); });
  }

  function second(c: Card): void {
    const pid = d.playlists.activeId();
    if (!pid) { return; }
    if (c.kind === 'live' && c.channel && d.lists) {
      const on = d.lists.toggleFavourite(pid, c.channel.id);
      showToast(t(on ? 'm3u.favAdded' : 'm3u.favRemoved'), c.title);
    } else if (d.myList && c.item) {
      const sec = sectionOf(c);
      if (!sec) { return; }
      const res = d.myList.toggle(pid, sec, c.item);
      showToast(t(res === 'added' ? 'm3u.added' : res === 'removed' ? 'm3u.removed' : res === 'full' ? 'm3u.full' : 'm3u.notSaved'), c.title);
      const m = myListRow(pid);
      setRows(rows.filter(function (x) { return x.key !== 'mylist'; }).concat(m ? [m] : []));
      return;
    }
    paintHero();
  }

  function activateSide(i: number): void {
    const id = SIDE[i].id;
    if (!sideOk(i)) { return; }
    const pid = d.playlists.activeId();
    if (id === 'home') { leaveSide(); return; }
    if (id === 'fav') { openSection(nav, d.playlists, 'favourites', true); return; }
    if (id === 'profile' && pid) { nav.push('playlist-details', { id: pid, fromSettings: true }); return; }
    if (id === 'refresh' && pid) { nav.push('playlist-details', { id: pid, autoRefresh: true }); return; }
    openSection(nav, d.playlists, id as SectionId, true);
  }

  function leaveSide(): void {
    zone = phase === 'loaded' ? (last === 'rows' && rows.length ? 'rows' : 'hero') : phase === 'empty' ? 'empty' : 'hero';
    render();
  }

  function toSide(): void {
    if (zone !== 'side') { last = zone; }
    zone = 'side';
    if (!sideOk(side)) { side = 1; }
    render();
  }

  function stepSide(dir: number): void {
    let i = side + dir;
    while (i >= 0 && i < SIDE.length && !sideOk(i)) { i += dir; }
    if (i >= 0 && i < SIDE.length) { side = i; }
  }

  function tick(): void {
    clockTimer = null;
    if (!alive || !shown) { return; }
    paintDates();
    clockTimer = d.setTimer(tick, (60 - new Date(d.now()).getSeconds()) * 1000 + 50);
    const u = clockTimer as { unref?: () => void } | null;
    if (u && typeof u === 'object' && typeof u.unref === 'function') { u.unref(); }
  }

  return {
    mount: function (layer: HostLayer) {
      buildRail();
      buildLoading();
      buildEmpty();
      const main = h(doc, 'div', { className: 'ss-m3u__main' }, [hero, rowsBox, noRows, loading, empty, toast]);
      root.appendChild(h(doc, 'div', { className: 'ss-m3u__glow' }));
      root.appendChild(backdrop);
      root.appendChild(h(doc, 'div', { className: 'ss-m3u__shade' }));
      root.appendChild(main);
      root.appendChild(rail);
      (layer.element as HTMLElement).appendChild(root);
      // Inline colours of this screen follow the visual theme like the stylesheet.
      root.style.backgroundColor = themeColor('#080C18');
      zone = 'hero';
      render();
    },
    onShow: function () {
      shown = true;
      load(false);
      if (clockTimer === null) { tick(); }
    },
    onHide: function () {
      shown = false;
      if (clockTimer !== null) { d.clearTimer(clockTimer); clockTimer = null; }
      if (detailsTimer !== null) { d.clearTimer(detailsTimer); detailsTimer = null; }
      heroFor = null;
    },
    onKey: function (e: RemoteKeyEvent) {
      const k = e.key;
      if (zone === 'side') {
        if (k === 'up' || k === 'down') { stepSide(k === 'up' ? -1 : 1); }
        else if (k === 'right') { leaveSide(); return true; }
        else if (k === 'ok') { activateSide(side); return true; }
        else { return k === 'left'; }
        paintRail();
        return true;
      }
      if (zone === 'empty') {
        const n = canAdd() ? emptyBtns.length : 0;
        if (k === 'left') { if (emptyBtn > 0) { emptyBtn--; } else { toSide(); return true; } }
        else if (k === 'right') { emptyBtn = Math.min(Math.max(0, n - 1), emptyBtn + 1); }
        else if (k === 'ok') { if (n) { nav.push('playlist-form', { mode: emptyBtn === 0 ? 'add-m3u' : 'add-xtream' }); } return true; }
        else { return k === 'up' || k === 'down'; }
        render();
        return true;
      }
      if (phase !== 'loaded') {
        if (k === 'left') { toSide(); return true; }
        return k === 'up' || k === 'down' || k === 'right' || k === 'ok';
      }
      const c = focusedCard();
      if (zone === 'hero') {
        const nb = c ? buttonsFor(c).length : 0;
        if (k === 'left') { if (heroBtn > 0) { heroBtn = 0; } else { toSide(); return true; } }
        else if (k === 'right') { if (heroBtn + 1 < nb) { heroBtn++; } }
        else if (k === 'down') { if (rows.length) { zone = 'rows'; } }
        else if (k === 'up') { /* top of the screen */ }
        else if (k === 'ok') { if (c) { if (heroBtn === 0) { play(c); } else { second(c); } } return true; }
        else if (k === 'info') { if (c) { openCard(c, true); } return true; }
        else { return false; }
        render();
        return true;
      }
      // rows
      const row = rows[r];
      if (!row) { zone = 'hero'; render(); return true; }
      if (k === 'left') { if (row.col > 0) { moveCol(row, row.col - 1); } else { toSide(); return true; } }
      else if (k === 'right') { if (row.col < row.cards.length - 1) { moveCol(row, row.col + 1); } }
      else if (k === 'up') { if (r > 0) { r--; } else { zone = 'hero'; heroBtn = 0; } }
      else if (k === 'down') { if (r < rows.length - 1) { r++; } }
      else if (k === 'ok') { if (c) { openCard(c, false); } return true; }
      else if (k === 'info') { if (c) { openCard(c, true); } return true; }
      else { return false; }
      render();
      return true;
    },
    onBack: function () {
      if (zone !== 'side') { toSide(); return true; }
      return false; // the router's root Back handler asks whether to leave the app
    },
    destroy: function () {
      alive = false;
      loadSeq++;
      const timers = [clockTimer, heroTimer, detailsTimer, toastTimer];
      for (let i = 0; i < timers.length; i++) { if (timers[i] !== null) { d.clearTimer(timers[i]); } }
      clockTimer = heroTimer = detailsTimer = toastTimer = null;
      rows = [];
      details = null;
      heroFor = null;
      backdrop.style.backgroundImage = 'none';
    }
  };
}
