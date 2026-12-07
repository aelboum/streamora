// Home data (multi-device Android, D10): the rows of Home and what their cards do, shared by the TV
// Home M3U (home-m3u-screen.ts) and the phone Home (phone/phone-home-screen.ts). Moved here
// unchanged from home-m3u-screen.ts; only the presentation differs between the two screens.
//
// Real data only, from what the app already has: Continue watching (progress), the stored film and
// series catalogues (their "new" categories, else the first titles; one index read and the pages for
// at most 20 titles per row, nothing downloaded), My List, and the live channel list through the
// shared live cache (favourites, then recently watched, else the first category). The programme comes
// from the guide only when it is already in memory.
import type { Router } from '../navigation/router.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { VodService } from '../services/vod-service.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ProgressEntry, ProgressStore } from '../services/progress.ts';
import { progressKey } from '../services/progress.ts';
import type { Parental } from '../services/parental.ts';
import type { MyList, MyListEntry } from '../services/my-list.ts';
import type { UserLists } from '../services/user-lists.ts';
import type { Channel, Programme, VodItem } from '../models/content.ts';
import type { VodPlayerParams } from './vod-details-screen.ts';
import { createChannelIndex } from '../content/channel-index.ts';
import { newestCategoryIds } from '../content/search-planner.ts';
import { isLocked, withParental } from './parental-gate.ts';
import { resumeEntry } from './resume-entry.ts';
import { formatCount } from './format.ts';

export interface HomeDataDeps {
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
}

export const ROW_MAX = 20;
export const CONT_MAX = 10;
const NEW_DAYS = 7;

export type RowKind = 'poster' | 'compact';
export type CardKind = 'movie' | 'series' | 'live' | 'cont';

export interface HomeCard {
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

export interface HomeRowData {
  key: string;
  kind: RowKind;
  title: string;
  live: boolean;
  count: string;
  cards: HomeCard[];
}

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

export function sectionOf(c: HomeCard): 'movie' | 'series' | null {
  if (c.kind === 'movie' || c.kind === 'series') { return c.kind; }
  if (c.kind === 'cont' && c.cont) { return c.cont.section; }
  return null;
}

export interface HomeData {
  vodRow(pid: string, section: 'movie' | 'series', stale: () => boolean, done: (row: HomeRowData | null) => void): void;
  liveRow(pid: string, stale: () => boolean, done: (row: HomeRowData | null) => void): void;
  contRow(pid: string): HomeRowData | null;
  myListRow(pid: string): HomeRowData | null;
  inMyList(c: HomeCard): boolean;
  isFav(c: HomeCard): boolean;
  /** Opens the card: Continue resumes, live opens the channel, films and series open Details. */
  open(c: HomeCard, info: boolean, alive: () => boolean): void;
  /** Play: a film plays at once from where it was left; anything else opens like open(). */
  play(c: HomeCard, alive: () => boolean): void;
  /** The second button: favourite (live) or My List (films, series). The message key to show ('' = none). */
  toggle(c: HomeCard): { message: string; myList: boolean };
}

export function createHomeData(d: HomeDataDeps, nav: Router): HomeData {
  const t = d.t;
  function locked(adult: boolean): boolean { return isLocked(d.parental, adult); }
  function row(key: string, kind: RowKind, title: string, count: string, cards: HomeCard[], live?: boolean): HomeRowData {
    return { key: key, kind: kind, title: title, live: !!live, count: count, cards: cards };
  }
  function vodCard(it: VodItem, section: 'movie' | 'series', nowS: number): HomeCard {
    const bits: string[] = [];
    if (it.year) { bits.push(String(it.year)); }
    if (section === 'movie' && typeof it.rating === 'number' && it.rating > 0) { bits.push('★ ' + it.rating.toFixed(1)); }
    if (section === 'series' && it.genre) { bits.push(it.genre.split(/[,/]/)[0].replace(/^\s+|\s+$/g, '')); }
    return {
      kind: section, title: it.name, sub: bits.join(' · '), poster: safeUrl(it.poster) ? it.poster as string : '', item: it,
      isNew: !!it.added && nowS - it.added >= 0 && nowS - it.added < NEW_DAYS * 86400, quality: qualityOf(it.name)
    };
  }
  function inMyList(c: HomeCard): boolean {
    const pid = d.playlists.activeId();
    const sec = sectionOf(c);
    return !!(pid && d.myList && c.item && sec && d.myList.has(pid, sec, c.item.id));
  }
  function isFav(c: HomeCard): boolean {
    const pid = d.playlists.activeId();
    return !!(pid && d.lists && c.channel && d.lists.isFavourite(pid, c.channel.id));
  }
  function myListRow(pid: string): HomeRowData | null {
    const ml = d.myList;
    if (!ml || !nav.isRegistered('vod-details')) { return null; }
    const both = ml.list(pid, 'movie').map(function (e): { e: MyListEntry; s: 'movie' | 'series' } { return { e: e, s: 'movie' }; })
      .concat(ml.list(pid, 'series').map(function (e): { e: MyListEntry; s: 'movie' | 'series' } { return { e: e, s: 'series' }; }));
    both.sort(function (a, b) { return b.e.at - a.e.at; });
    const nowS = Math.floor(d.now() / 1000);
    const cards: HomeCard[] = [];
    for (let i = 0; i < both.length && cards.length < ROW_MAX; i++) {
      if (!locked(both[i].e.item.adult)) { cards.push(vodCard(both[i].e.item, both[i].s, nowS)); }
    }
    return cards.length ? row('mylist', 'poster', t('m3u.myList'), t('home.countTitles', { n: formatCount(both.length) }), cards) : null;
  }
  function open(c: HomeCard, info: boolean, alive: () => boolean): void {
    const pid = d.playlists.activeId();
    if (!pid) { return; }
    if (c.kind === 'cont' && c.cont) {
      resumeEntry({ nav: nav, playlists: d.playlists, vod: d.vod, alive: alive }, c.cont, info);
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
  return {
    vodRow: function (pid, section, stale, done) {
      const vod = d.vod;
      if (!vod || !vod.supported(pid)) { done(null); return; }
      vod.load(pid, section).then(function (l) {
        if (stale() || l.status !== 'ok') { done(null); return null; }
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
          if (stale()) { done(null); return; }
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
          done(cards.length ? row(section === 'movie' ? 'movies' : 'series', 'poster', t(section === 'movie' ? 'm3u.movies' : 'm3u.series'),
            t(section === 'movie' ? 'home.countTitles' : 'home.countSeries', { n: formatCount(v.total) }), cards) : null);
        });
      }).then(null, function () { done(null); });
    },
    liveRow: function (pid, stale, done) {
      if (!nav.isRegistered('live-tv') || (d.memoryLow && d.memoryLow())) { done(null); return; }
      d.playlists.loadLive(pid).then(function (l) {
        if (stale() || l.status !== 'ok') { done(null); return; }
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
        const cards: HomeCard[] = [];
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
        done(cards.length ? row('live', 'compact', t('m3u.live'), t('home.countChannels', { n: formatCount(l.catalogue.channels.length) }), cards, guide) : null);
      }, function () { done(null); });
    },
    contRow: function (pid) {
      if (!d.progress || !nav.isRegistered('vod-player')) { return null; }
      const all = d.progress.list(pid);
      const cards: HomeCard[] = [];
      for (let i = 0; i < all.length && cards.length < CONT_MAX; i++) {
        const e = all[i];
        if (locked(!!(e.item && e.item.adult))) { continue; }
        const left = t('m3u.left', { m: Math.max(1, Math.round((e.dur - e.pos) / 60000)) });
        cards.push({ kind: 'cont', title: e.title, sub: (e.sub ? e.sub + ' · ' : '') + left, poster: safeUrl(e.poster) ? e.poster : '', item: e.item, cont: e, quality: qualityOf(e.title) });
      }
      return cards.length ? row('cont', 'poster', t('m3u.continue'), '', cards) : null;
    },
    myListRow: myListRow,
    inMyList: inMyList,
    isFav: isFav,
    open: open,
    play: function (c, alive) {
      const pid = d.playlists.activeId();
      const vod = d.vod;
      if (c.kind !== 'movie' || !pid || !vod || !c.item || !nav.isRegistered('vod-player')) { open(c, false, alive); return; }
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
    },
    toggle: function (c) {
      const pid = d.playlists.activeId();
      if (!pid) { return { message: '', myList: false }; }
      if (c.kind === 'live' && c.channel && d.lists) {
        const on = d.lists.toggleFavourite(pid, c.channel.id);
        return { message: on ? 'm3u.favAdded' : 'm3u.favRemoved', myList: false };
      }
      if (d.myList && c.item) {
        const sec = sectionOf(c);
        if (!sec) { return { message: '', myList: false }; }
        const res = d.myList.toggle(pid, sec, c.item);
        return { message: res === 'added' ? 'm3u.added' : res === 'removed' ? 'm3u.removed' : res === 'full' ? 'm3u.full' : 'm3u.notSaved', myList: true };
      }
      return { message: '', myList: false };
    }
  };
}
