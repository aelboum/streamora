// Live TV (Stage 5): categories | channels | channel details.
//   Left:   Search, Favourites, Recently watched, All channels, then the playlist's categories.
//   Middle: virtualised channel list (number, logo, name, current programme, ★ favourite).
//   Right:  details of the focused channel (now/next with times and description) and actions
//           Watch / Favourite / TV guide / Update guide / AI info (AI-08; also the Red key).
// Remote: ↑↓ move, ←→ change column, OK selects (category → channels, channel → watch),
// CH+/CH− page through the channel list, Back steps left and finally leaves the screen.
// Data comes from PlaylistService (catalogue), EpgService (guide), UserLists (favourites, recent);
// the screen only arranges and renders it. Category changes rebind index arrays, never channels.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import type { ButtonList } from '../components/button-list.ts';
import { createVirtualList } from '../components/virtual-list.ts';
import type { VirtualList } from '../components/virtual-list.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { EpgJob, EpgService } from '../services/epg-service.ts';
import type { UserLists } from '../services/user-lists.ts';
import { createChannelIndex } from '../content/channel-index.ts';
import type { Parental } from '../services/parental.ts';
import { isLocked, withParental } from './parental-gate.ts';
import type { ChannelIndex } from '../content/channel-index.ts';
import type { Channel, Programme } from '../models/content.ts';
import type { Translate } from '../i18n/strings.ts';
import type { KeyboardParams } from './keyboard-overlay.ts';
import type { OpenLiveText } from './live-keyboard-overlay.ts';
import type { Logger } from '../utils/log.ts';
import { formatCount } from './format.ts';
import { createRail } from '../components/rail.ts';
import { clear, h } from '../utils/dom.ts';
import type { LivePreview } from './live-preview.ts';
import { arrange, emptyPrefs } from '../content/category-prefs.ts';
import { sameHidden } from '../content/epg-index.ts';
import { channelCountryFn } from '../content/guide-countries.ts';
import type { CategoryPrefs, CategoryPrefsStore } from '../content/category-prefs.ts';
import type { LivePlaceStore } from '../content/live-place.ts';
import { createCategoryManager } from './category-manager.ts';
import type { ManagerResult } from './category-manager.ts';
import type { ConfirmParams } from './confirm-dialog.ts';
import { AI_INFO_SCREEN } from './ai-info-overlay.ts';
import { ageBadge } from '../components/age-badge.ts';
import type { AiInfoParams } from './ai-info-overlay.ts';

export interface LiveTvDeps {
  doc: Document;
  t: Translate;
  playlists: PlaylistService;
  epg: EpgService;
  lists: UserLists;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  /** Opens the preferred text entry (system IME or the app keyboard). */
  openText: (nav: Router, p: KeyboardParams) => void;
  /** Live search: docked keyboard panel with results while typing (optional; else openText). */
  openLiveText?: OpenLiveText;
  log: Logger;
  /** Stage 7B.2: adult categories and channels need the PIN while locked. */
  parental?: Parental | null;
  /** Stage 7E: miniature live preview of the focused channel (absent = logo only). */
  preview?: (() => LivePreview) | null;
  /** Stage 14: hidden / reordered categories (absent = provider order, no "Manage categories"). */
  catPrefs?: CategoryPrefsStore | null;
  /** Opens on the group and channel of last time (absent = always All channels). */
  place?: LivePlaceStore | null;
  /** Stage 14: free memory (MB, −1 unknown) and the floor below which the manager does not open. */
  memoryMB?: () => number;
  minFreeMB?: number;
}

export interface LiveTvParams {
  playlistId: string;
  /** 'fav' opens on the Favourites category (Home bar / rail "Favourites"). */
  start?: 'fav';
  /** S3: start-up resume — tune this channel in its own category once the list is loaded. */
  resume?: { channelId: string };
}

/** What the player screen receives to zap within the current list. */
export interface PlayerParams {
  playlistId: string;
  index: ChannelIndex;
  list: number[];
  pos: number;
}

type CatKind = 'search' | 'fav' | 'recent' | 'all' | 'manage' | 'cat';
interface CatItem { kind: CatKind; id: string; name: string; count: number; adult?: boolean }

// Stage 7B.1 layout (design 02): channel rows 100 high in an 870 panel (8 visible, CH pages 8);
// category rows 68 (12 visible).
const CHANNEL_ROWS = 8;
const CATEGORY_ROWS = 12;
const PAGE = 8;

function two(n: number): string { return (n < 10 ? '0' : '') + n; }
export function clock(ms: number): string {
  const d = new Date(ms);
  return two(d.getHours()) + ':' + two(d.getMinutes());
}

interface ChanRow { num: HTMLElement; logo: HTMLElement; name: HTMLElement; now: HTMLElement; fav: HTMLElement; logoSrc: string }
interface CatRow { root: HTMLElement; name: HTMLElement; count: HTMLElement }

export function createLiveTvScreen(d: LiveTvDeps, p: LiveTvParams, nav: Router): Screen & { perf(): Record<string, number> } {
  const t = d.t;
  const pid = p.playlistId;
  let idx: ChannelIndex | null = null;
  let cats: CatItem[] = [];
  let catPos = p.start === 'fav' ? 1 : 3; // "Favourites" or "All channels"
  let placeDone = p.start === 'fav' || !!p.resume; // the remembered place is used once, on a plain open
  let resumeDone = false; // S3: the resume request is handled once
  const rail = createRail(d.doc, t, p.start === 'fav' ? 'favourites' : 'live', nav, d.playlists);
  let list: number[] = [];
  let query = '';
  let searchResults: number[] = [];
  let alive = true;
  let epgJob: EpgJob | null = null;
  let infoTimer: unknown = null;
  let catTimer: unknown = null;
  let shortFor = '';
  let shortList: Programme[] | null = null;
  let playing = false;
  const perf: Record<string, number> = {};
  const preview: LivePreview | null = d.preview ? d.preview() : null;
  /** Stage 14: this account's Live TV category order and hidden categories. */
  let prefs: CategoryPrefs = d.catPrefs ? d.catPrefs.get(pid, 'live') : emptyPrefs();
  /** F: hidden categories when the channel list was loaded (their channels are not in it). */
  let loadedHidden: string[] = prefs.hidden.slice();

  const header = h(d.doc, 'div', { className: 'ss-live__status' });
  const message = h(d.doc, 'div', { className: 'ss-live__message' });
  const info = h(d.doc, 'div', { className: 'ss-live__info' });
  let actions: ButtonList = createButtonList(d.doc, [t('live.watch'), t('live.favAdd'), t('guide.open'), t('live.updateGuide'), t('aiinfo.button')], true);
  const actionsBox = h(d.doc, 'div', { className: 'ss-live__actions' }, [actions.element]);

  const catList: VirtualList = createVirtualList<CatRow>(d.doc, {
    rows: CATEGORY_ROWS, className: 'ss-live__cats',
    createRow: function () {
      const name = h(d.doc, 'div', { className: 'ss-cat__name' });
      const count = h(d.doc, 'div', { className: 'ss-cat__count' });
      const root = h(d.doc, 'div', { className: 'ss-cat' }, [name, count]);
      return { root: root, parts: { root: root, name: name, count: count } };
    },
    bind: function (r, i, focused) {
      const c = cats[i];
      if (i === catPos && !focused) { r.root.className += ' is-selected'; }
      r.name.textContent = c.kind === 'search' && query ? t('live.searchFor', { q: query }) : c.name;
      r.count.textContent = c.kind === 'manage' || (c.kind === 'search' && !query) ? '' : formatCount(c.count);
    }
  });

  const chanList: VirtualList = createVirtualList<ChanRow>(d.doc, {
    rows: CHANNEL_ROWS, className: 'ss-live__chans',
    createRow: function () {
      const num = h(d.doc, 'div', { className: 'ss-ch__num' });
      const logo = h(d.doc, 'img', { className: 'ss-ch__logo', attrs: { alt: '' } });
      logo.addEventListener('error', function () { logo.style.visibility = 'hidden'; });
      const name = h(d.doc, 'div', { className: 'ss-ch__name' });
      const now = h(d.doc, 'div', { className: 'ss-ch__now' });
      const fav = h(d.doc, 'div', { className: 'ss-ch__fav' });
      const text = h(d.doc, 'div', { className: 'ss-ch__text' }, [name, now]);
      return { root: h(d.doc, 'div', { className: 'ss-ch' }, [num, logo, text, fav]), parts: { num: num, logo: logo, name: name, now: now, fav: fav, logoSrc: '' } };
    },
    bind: function (r, i) {
      if (!idx) {
        return;
      }
      const c = idx.channels[list[i]];
      r.num.textContent = String(c.num);
      r.name.textContent = c.name;
      const src = c.logo || '';
      if (src !== r.logoSrc) {
        r.logoSrc = src;
        r.logo.style.visibility = src ? 'visible' : 'hidden';
        if (src) { r.logo.setAttribute('src', src); } else { r.logo.removeAttribute('src'); }
      }
      const nn = d.epg.nowNext(c);
      r.now.textContent = nn.now ? nn.now.title : '';
      r.fav.textContent = d.lists.isFavourite(pid, c.id) ? '★' : '';
    }
  });

  function focusedChannel(): Channel | null {
    const cur = focus.current();
    if (!idx || !cur || cur.zone === 'cats' || list.length === 0) {
      return null;
    }
    const pos = focus.memory('chans');
    return pos < list.length ? idx.channels[list[pos]] : null;
  }

  function catItems(): CatItem[] {
    if (!idx) {
      return [];
    }
    const out: CatItem[] = [
      { kind: 'search', id: '', name: t('live.search'), count: searchResults.length },
      { kind: 'fav', id: '', name: t('live.favourites'), count: idx.resolve(d.lists.favourites(pid)).length },
      { kind: 'recent', id: '', name: t('live.recent'), count: idx.resolve(d.lists.recent(pid)).length },
      { kind: 'all', id: '', name: t('live.all'), count: idx.channels.length }
    ];
    if (d.catPrefs) { out.push({ kind: 'manage', id: '', name: t('cat.manage'), count: 0 }); }
    // Stage 14: the user's order without the hidden categories (index list; channels untouched).
    const order = arrange(idx.categories, prefs);
    for (let i = 0; i < order.length; i++) {
      const c = idx.categories[order[i]];
      if (c.count > 0) {
        out.push({ kind: 'cat', id: c.id, name: c.name || t('live.uncategorised'), count: c.count, adult: c.adult });
      }
    }
    return out;
  }

  function listFor(c: CatItem): number[] {
    if (!idx) {
      return [];
    }
    if (c.kind === 'manage') {
      return [];
    }
    if (c.kind === 'cat') {
      // A locked adult category shows nothing until the PIN is entered (OK on the category).
      return isLocked(d.parental, !!c.adult) ? [] : idx.byCategory(c.id);
    }
    const raw = c.kind === 'search' ? searchResults : c.kind === 'fav' ? idx.resolve(d.lists.favourites(pid))
      : c.kind === 'recent' ? idx.resolve(d.lists.recent(pid)) : idx.all();
    if (!isLocked(d.parental, true)) {
      return raw;
    }
    // Locked: adult channels are left out of the mixed lists (All, Favourites, Recent, Search).
    const out: number[] = [];
    for (let i = 0; i < raw.length; i++) { if (!idx.channels[raw[i]].adult) { out.push(raw[i]); } }
    return out;
  }

  /** Remembers the shown group and channel; search results and adult content are never stored. */
  function savePlace(): void {
    const c = cats[catPos];
    if (!d.place || !idx || !list.length || !c || c.adult || c.kind === 'search' || c.kind === 'manage') { return; }
    if (c.kind === 'fav' && p.start === 'fav') { return; } // opened from the menu: not a place in Live TV
    const ci = list[focus.memory('chans')];
    const ch = ci === undefined ? null : idx.channels[ci];
    d.place.set(pid, { kind: c.kind, id: c.id, channelId: ch && !ch.adult ? ch.id : '' });
  }

  /** The remembered group when it is still listed and not locked; returns the channel to focus. */
  function restorePlace(): string {
    if (placeDone || !d.place) { return ''; }
    placeDone = true;
    const pl = d.place.get(pid);
    if (!pl) { return ''; }
    for (let i = 0; i < cats.length; i++) {
      if (cats[i].kind === pl.kind && cats[i].id === pl.id && !cats[i].adult && listFor(cats[i]).length) {
        catPos = i;
        return pl.channelId;
      }
    }
    return '';
  }

  function showCategory(pos: number, keepChannelPos: boolean): void {
    const t0 = d.now();
    const moved = catPos !== pos;
    catPos = pos;
    if (moved) { catList.refresh(); } // selected tint follows the shown category
    list = listFor(cats[pos]);
    message.textContent = list.length ? '' : cats[pos].kind === 'cat' && isLocked(d.parental, !!cats[pos].adult) ? t('pin.lockedCategory') : cats[pos].kind === 'fav' ? t('live.noFavourites') : cats[pos].kind === 'recent' ? t('live.noRecent')
      : cats[pos].kind === 'search' ? (query ? t('live.noResults') : t('live.searchHint'))
      : idx && !idx.channels.length && loadedHidden.length ? t('live.allHidden') : t('live.noChannels');
    if (!keepChannelPos) {
      // A new list starts at its top; the focus itself stays where it is (usually the categories).
      focus.remember('chans', 0);
      const cur = focus.current();
      chanList.reset();
      chanList.setCount(list.length);
      if (cur && cur.zone === 'chans') {
        chanList.setFocused(0, true);
      }
    } else {
      chanList.setCount(list.length);
    }
    focus.refresh('chans');
    if (moved) { savePlace(); }
    perf.lastCategoryMs = d.now() - t0;
  }

  function renderStatus(): void {
    // S3: a note shown with flashNote stays for its 4 s (the guide status used to replace it at once).
    if (noteTimer !== null) { return; }
    const s = d.epg.status();
    let text: string;
    if (s.refreshing) {
      text = t('live.guideUpdating');
    } else if (s.state === 'ready') {
      // EPG-2: coverage of this playlist when known ("412 of 2,000 channels").
      text = s.total > 0 ? t('live.guideCoverage', { when: clock(s.builtAt), mapped: formatCount(s.mapped), total: formatCount(s.total) })
        : t('live.guideUpdated', { when: clock(s.builtAt), channels: formatCount(s.channels) });
    } else if (s.error === 'no-source') {
      text = s.shortEpg ? t('live.guideShortOnly') : t('live.guideNone');
    } else if (s.error) {
      text = t('live.guideFailed', { reason: t('epg.err.' + s.error) });
    } else {
      text = s.shortEpg ? t('live.guideShortOnly') : t('live.guideNone');
    }
    header.textContent = text;
  }

  function progLine(pr: Programme): string {
    return clock(pr.start) + '–' + clock(pr.end) + '  ' + (pr.title || t('live.noTitle'));
  }

  function renderInfo(): void {
    clear(info);
    const c = focusedChannel() || (idx && list.length ? idx.channels[list[Math.min(focus.memory('chans'), list.length - 1)]] : null);
    if (!c || !idx) {
      if (preview) { preview.show(null, false); }
      return;
    }
    if (preview) {
      // Locked adult channels show their logo only; no preview while the guide downloads (R4).
      preview.show(c, !isLocked(d.parental, !!c.adult) && !epgJob && !playing);
    }
    const cat = c.categoryId;
    let catName = '';
    for (let i = 0; i < idx.categories.length; i++) {
      if (idx.categories[i].id === cat) { catName = idx.categories[i].name; break; }
    }
    if (c.logo && !preview) {
      const img = h(d.doc, 'img', { className: 'ss-info__logo', attrs: { src: c.logo, alt: '' } });
      img.addEventListener('error', function () { img.style.visibility = 'hidden'; });
      info.appendChild(img);
    }
    info.appendChild(h(d.doc, 'div', { className: 'ss-info__name', text: c.name }));
    info.appendChild(h(d.doc, 'div', { className: 'ss-info__meta', text: t('live.channelMeta', { num: c.num, category: catName || t('live.uncategorised') }) +
      (c.catchupDays ? ' · ' + t('live.catchup', { days: c.catchupDays }) : '') }));
    const nn = nowNext(c);
    if (nn.now) {
      const tn = d.now();
      const pct = Math.max(0, Math.min(100, Math.round((tn - nn.now.start) * 100 / Math.max(1, nn.now.end - nn.now.start))));
      info.appendChild(h(d.doc, 'div', { className: 'ss-info__label', text: t('live.now') }));
      const nowLine = h(d.doc, 'div', { className: 'ss-info__prog', text: progLine(nn.now) });
      const nowAge = ageBadge(d.doc, nn.now.rating);
      if (nowAge) { nowLine.appendChild(nowAge); }
      info.appendChild(nowLine);
      const bar = h(d.doc, 'div', { className: 'ss-info__bar' }, [h(d.doc, 'div', { className: 'ss-info__barfill' })]);
      (bar.firstChild as HTMLElement).style.width = pct + '%';
      info.appendChild(bar);
      if (nn.now.desc) {
        info.appendChild(h(d.doc, 'div', { className: 'ss-info__desc', text: nn.now.desc }));
      }
    }
    if (nn.next) {
      info.appendChild(h(d.doc, 'div', { className: 'ss-info__label', text: t('live.next') }));
      info.appendChild(h(d.doc, 'div', { className: 'ss-info__prog', text: progLine(nn.next) }));
    }
    if (!nn.now && !nn.next) {
      info.appendChild(h(d.doc, 'div', { className: 'ss-info__none', text: t('live.noGuide') }));
      if (d.epg.status().shortEpg && shortFor !== c.id) {
        // Xtream fallback: ask the panel for this channel only (debounced by the caller).
        shortFor = c.id;
        shortList = null;
        const want = c.id;
        d.epg.shortEpg(c).then(function (l) {
          if (alive && shortFor === want) {
            shortList = l;
            if (l && l.length) { renderInfo(); }
          }
        });
      }
    }
    setFavLabel(c);
  }

  /** Now / next from the stored guide, or from the Xtream short guide fetched for this channel. */
  function nowNext(c: Channel): { now: Programme | null; next: Programme | null } {
    let nn = d.epg.nowNext(c);
    if (!nn.now && !nn.next && shortFor === c.id && shortList && shortList.length) {
      const tn = d.now();
      let nowP: Programme | null = null;
      let nextP: Programme | null = null;
      for (let j = 0; j < shortList.length; j++) {
        if (shortList[j].start <= tn && shortList[j].end > tn) { nowP = shortList[j]; } else if (shortList[j].start > tn && !nextP) { nextP = shortList[j]; }
      }
      nn = { now: nowP, next: nextP };
    }
    return nn;
  }

  /** AI-08: AI info for the programme on now on the focused channel (Red key or "AI info"). */
  function openAi(): void {
    if (!idx || !list.length) { return; }
    const c = focusedChannel() || idx.channels[list[Math.min(focus.memory('chans'), list.length - 1)]];
    if (!c) { return; }
    // A locked adult channel shows nothing about its programmes, so it sends nothing either.
    const pr = isLocked(d.parental, !!c.adult) ? null : nowNext(c).now;
    const ap: AiInfoParams = { channel: c.name, title: pr ? pr.title : '', start: pr ? pr.start : 0, end: pr ? pr.end : 0, desc: pr && pr.desc ? pr.desc : '' };
    nav.openOverlay(AI_INFO_SCREEN, ap as unknown as Record<string, unknown>);
  }

  function setFavLabel(c: Channel): void {
    const fav = d.lists.isFavourite(pid, c.id);
    const labels = [t('live.watch'), fav ? t('live.favRemove') : t('live.favAdd'), t('guide.open'), t('live.updateGuide'), t('aiinfo.button')];
    const cur = focus.current();
    const focusedIdx = cur && cur.zone === 'actions' ? cur.index : -1;
    clear(actionsBox);
    actions = createButtonList(d.doc, labels, true);
    actionsBox.appendChild(actions.element);
    if (focusedIdx >= 0) {
      actions.setFocused(focusedIdx, true);
    }
  }

  function scheduleInfo(): void {
    if (infoTimer !== null) {
      d.clearTimer(infoTimer);
    }
    infoTimer = d.setTimer(function () { infoTimer = null; if (alive) { renderInfo(); } }, 120);
  }

  function play(pos: number): void {
    if (!idx || pos >= list.length) {
      return;
    }
    if (epgJob) {
      // Rule R4: no large downloads during playback.
      epgJob.abort();
      epgJob = null;
    }
    const ix = idx;
    const ch = ix.channels[list[pos]];
    // One decoder: the preview lets go before the full-screen player (or the PIN dialog) opens it.
    if (preview) { preview.stop(); }
    const pp: PlayerParams = { playlistId: pid, index: ix, list: list.slice(), pos: pos };
    withParental(nav, d.parental, !!ch.adult, ch.name, function () {
      if (!alive) { return; }
      playing = true;
      savePlace();
      if (!nav.push('player', pp as unknown as Record<string, unknown>)) { playing = false; } // a recording keeps the connection
    });
  }

  /**
   * S3: start-up resume. Shows the channel's own category (so CH± stays in it; "All channels" when
   * that category is hidden or locked) and opens the channel through play(), the normal path.
   * A missing channel, or an adult one while locked, is not opened and no PIN is asked.
   */
  function resumeTo(id: string): void {
    if (!idx) { return; }
    const ci = idx.indexOfId(id);
    const ch = ci >= 0 ? idx.channels[ci] : null;
    if (!ch || isLocked(d.parental, !!ch.adult)) {
      d.log.info('resume: channel not opened', { reason: ch ? 'parental' : 'missing' });
      flashNote(t('resume.unavailable'));
      return;
    }
    let pos = -1;
    for (let i = 0; i < cats.length && pos < 0; i++) {
      if (cats[i].kind === 'cat' && cats[i].id === ch.categoryId && !isLocked(d.parental, !!cats[i].adult)) { pos = i; }
    }
    for (let i = 0; i < cats.length && pos < 0; i++) {
      if (cats[i].kind === 'all') { pos = i; }
    }
    if (pos < 0) { flashNote(t('resume.unavailable')); return; }
    showCategory(pos, false);
    focus.focus('cats', pos);
    const at = list.indexOf(ci);
    if (at < 0) { flashNote(t('resume.unavailable')); return; }
    focus.focus('chans', at);
    play(at);
  }

  /** TV guide grid for the shown list, starting at the focused channel (Guide / Green key). */
  function openGuide(): void {
    if (!idx || !list.length) { return; }
    const cur = focus.current();
    const at = cur && cur.zone === 'chans' ? cur.index : focus.memory('chans');
    const pp: PlayerParams = { playlistId: pid, index: idx, list: list.slice(), pos: Math.min(at, list.length - 1) };
    nav.push('tv-guide', pp as unknown as Record<string, unknown>);
  }

  function toggleFavourite(): void {
    const c = focusedChannel() || (idx && list.length ? idx.channels[list[focus.memory('chans')]] : null);
    if (!c) {
      return;
    }
    d.lists.toggleFavourite(pid, c.id);
    cats = catItems();
    catList.refresh();
    if (cats[catPos].kind === 'fav') {
      showCategory(catPos, true);
    }
    chanList.refresh();
    renderInfo();
  }

  function refreshGuide(): void {
    if (!idx || epgJob) {
      return;
    }
    if (preview) { preview.stop(); }
    epgJob = d.epg.refresh(pid, idx.channels, function (chars, _p, n, of, chDone, chTotal) {
      if (!alive) { return; }
      if (chTotal) { header.textContent = t('live.guideChannels', { n: n || 1, of: of || 1, done: chDone || 0, total: chTotal }); return; }
      const mb = (Math.round(chars / 104857.6) / 10).toFixed(1);
      // I: "guide 2 of 3" so the counter starting again at 0 is not taken for a restart.
      header.textContent = n && of && of > 1 ? t('live.guideReadingN', { n: n, of: of, mb: mb }) : t('live.guideReading', { mb: mb });
    }, idx.categories);
    renderStatus();
    epgJob.result.then(function () {
      epgJob = null;
      if (alive) {
        renderStatus();
        chanList.refresh();
        renderInfo();
      }
    });
  }

  function openSearch(): void {
    // Live search (2026-11-29): with the docked keyboard panel the channel list updates while typing.
    if (d.openLiveText) {
      d.openLiveText(nav, {
        title: t('live.search'), value: query, maxLength: 40,
        onChange: function (q) { runSearch(q, false); },
        onDone: function (q) { runSearch(q, true); },
        openTv: function (v) { openTextSearch(v); }
      });
      return;
    }
    openTextSearch(query);
  }

  function openTextSearch(value: string): void {
    d.openText(nav, {
      title: t('live.search'), value: value, mode: 'text', maxLength: 40,
      onDone: function (q) { runSearch(q, true); }
    });
  }

  /** `focusResults`: move to the first channel (Done); live typing keeps the focus on the keyboard. */
  function runSearch(q: string, focusResults: boolean): void {
    if (!idx || !alive) {
      return;
    }
    const t0 = d.now();
    query = q.replace(/^\s+|\s+$/g, '');
    searchResults = idx.search(query, 2000);
    perf.lastSearchMs = d.now() - t0;
    cats = catItems();
    catList.refresh();
    showCategory(0, false);
    if (focusResults && searchResults.length) {
      focus.focus('chans', 0);
    }
  }


  // Stage 14: "Manage categories" (category-manager.ts). Changes are saved at once; the category
  // column is rebuilt from the saved prefs when the sheet closes (ids only, no catalogue copies).
  const manager = createCategoryManager(d.doc, t);
  let noteTimer: unknown = null;
  function flashNote(text: string): void {
    header.textContent = text;
    if (noteTimer !== null) { d.clearTimer(noteTimer); }
    noteTimer = d.setTimer(function () { noteTimer = null; if (alive) { renderStatus(); } }, 4000);
  }
  function openManager(): void {
    const cs = idx ? idx.categories : null;
    if (!cs || !d.catPrefs) { return; }
    const free = d.memoryMB ? d.memoryMB() : -1;
    if (d.minFreeMB && free >= 0 && free < d.minFreeMB) {
      d.log.warn('categories: manager not opened, memory low', { section: 'live', freeMB: free, minFreeMB: d.minFreeMB });
      flashNote(t('cat.lowMemory'));
      return;
    }
    if (catTimer !== null) { d.clearTimer(catTimer); catTimer = null; }
    const names: string[] = [];
    const counts: number[] = [];
    const listed: number[] = [];
    for (let i = 0; i < cs.length; i++) {
      names.push(cs[i].name || t('live.uncategorised'));
      counts.push(cs[i].count);
      if (cs[i].count > 0) { listed.push(i); }
    }
    manager.open({ section: t('live.title'), provider: cs, names: names, counts: counts, listed: listed, prefs: prefs });
    d.log.info('categories: manager opened', { section: 'live', categories: listed.length, hidden: prefs.hidden.length, ordered: prefs.order.length > 0, freeMB: free });
  }
  function saveManager(): void {
    if (!d.catPrefs) { return; }
    prefs = manager.prefs();
    const ok = d.catPrefs.set(pid, 'live', prefs);
    manager.note(ok ? t('cat.saved') : t('cat.notSaved'), !ok);
    if (!ok) { d.log.warn('categories: not saved', { section: 'live' }); }
  }
  function confirmRestore(): void {
    const cp: ConfirmParams = {
      title: t('cat.restoreTitle'), paragraphs: [t('cat.restoreText', { section: t('live.title') })],
      buttons: [{ label: t('common.cancel') }, {
        label: t('cat.restoreOk'), run: function () {
          if (!alive || !d.catPrefs || !manager.isOpen()) { return; }
          d.catPrefs.reset(pid, 'live');
          prefs = emptyPrefs();
          manager.reload(prefs);
          manager.note(t('cat.saved'), false);
          d.log.info('categories: defaults restored', { section: 'live' });
        }
      }]
    };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }
  /** Category column from the saved prefs; the shown category stays shown unless it was hidden. */
  function applyPrefs(): void {
    if (!idx) { return; }
    const was = cats[catPos];
    cats = catItems();
    let at = -1;
    let manageAt = -1;
    for (let i = 0; i < cats.length; i++) {
      if (was && at < 0 && cats[i].kind === was.kind && cats[i].id === was.id) { at = i; }
      if (cats[i].kind === 'manage') { manageAt = i; }
    }
    catList.setCount(cats.length);
    if (at < 0) {
      catList.refresh();
      showCategory(3, false); // the shown category was hidden: All channels
    } else {
      catPos = at;
      catList.refresh();
    }
    
    focus.focus('cats', manageAt >= 0 ? manageAt : catPos);
  }
  function managerResult(r: ManagerResult): void {
    if (r === 'changed') { saveManager(); }
    if (r === 'restore') { confirmRestore(); }
    if (r === 'close') {
      manager.close();
      if (sameHidden(loadedHidden, prefs.hidden)) { applyPrefs(); } else { reloadForHidden(); }
    }
  }
  /**
   * F: the hidden set changed: the channel list is loaded again (hidden channels left out, so
   * their memory is freed). Shown at "All channels"; the guide follows in loadAll (trimmed, or
   * updated when a category was shown again).
   */
  let afterManage = false; // F: after the reload the focus goes back to "Manage categories"
  function reloadForHidden(): void {
    afterManage = true;
    if (preview) { preview.stop(); }
    if (epgJob) { epgJob.abort(); epgJob = null; }
    d.log.info('categories: hidden changed, reloading channels', { hidden: prefs.hidden.length, before: loadedHidden.length });
    idx = null;
    list = [];
    searchResults = [];
    query = '';
    cats = [];
    catList.setCount(0);
    chanList.setCount(0);
    catPos = 3;
    loadAll();
  }

  const focus = createFocusManager(function (zone, index, focused) {
    if (zone === 'rail') {
      rail.setFocused(index, focused);
      rail.setOpen(focused);
    } else if (zone === 'cats') {
      catList.setFocused(index, focused);
    } else if (zone === 'chans') {
      chanList.setFocused(index, focused);
      if (focused) { scheduleInfo(); }
    } else {
      actions.setFocused(index, focused);
    }
  });
  focus.register({
    id: 'rail', kind: 'column', size: function () { return rail.size(); }, neighbours: { right: 'cats' },
    onSelect: function (i) {
      if (!rail.select(i)) { focus.focus('cats', catPos); }
    }
  });
  focus.remember('rail', rail.currentIndex());
  focus.register({
    id: 'cats', kind: 'column', size: function () { return cats.length; }, neighbours: { left: 'rail', right: 'chans' },
    onFocus: function (i) {
      // Stage 14: a category passed on the way (or left again within 150 ms) is not shown later.
      if (catTimer !== null) { d.clearTimer(catTimer); catTimer = null; }
      if (i === catPos || !idx || (cats[i] && cats[i].kind === 'manage')) {
        return;
      }
      // Debounced so that holding ↑/↓ doesn't rebuild the list on every step.
      catTimer = d.setTimer(function () { catTimer = null; if (alive) { showCategory(i, false); } }, 150);
    },
    onSelect: function (i) {
      if (cats[i] && cats[i].kind === 'search') {
        openSearch();
        return;
      }
      if (cats[i] && cats[i].kind === 'manage') {
        openManager();
        return;
      }
      if (catTimer !== null) { d.clearTimer(catTimer); catTimer = null; }
      const c = cats[i];
      if (c && c.kind === 'cat' && isLocked(d.parental, !!c.adult)) {
        withParental(nav, d.parental, true, c.name, function () {
          if (!alive) { return; }
          cats = catItems();
          catList.refresh();
          showCategory(i, false);
          if (list.length) { focus.focus('chans', 0); }
        });
        return;
      }
      if (i !== catPos) { showCategory(i, false); }
      if (list.length) { focus.focus('chans', 0); }
    }
  });
  focus.register({
    id: 'chans', kind: 'column', size: function () { return list.length; }, neighbours: { left: 'cats', right: 'actions' }, fallback: 'cats',
    onSelect: play
  });
  focus.register({
    id: 'actions', kind: 'row', size: function () { return list.length ? 5 : 0; }, neighbours: { left: 'chans' },
    onSelect: function (i) {
      if (i === 0) { play(focus.memory('chans')); }
      if (i === 1) { toggleFavourite(); }
      if (i === 2) { openGuide(); }
      if (i === 3) { refreshGuide(); }
      if (i === 4) { openAi(); }
    }
  });

  /** J: how many shown channels the provider marks for catch-up, per country (diagnostics only). */
  function logCatchup(ix: ChannelIndex): void {
    if (ix.channels.length > 5000) { return; } // only for a trimmed list: cheap, and readable
    const countryOf = channelCountryFn(ix.categories);
    const per: Record<string, number[]> = {};
    let withCu = 0;
    for (let i = 0; i < ix.channels.length; i++) {
      const c = ix.channels[i];
      const k = countryOf(c) || '?';
      const e = per[k] || (per[k] = [0, 0]);
      e[1]++;
      if (c.catchupDays && c.catchupDays > 0 && c.streamRef.kind === 'xtream') { e[0]++; withCu++; }
    }
    const parts: string[] = [];
    for (const k in per) { if (Object.prototype.hasOwnProperty.call(per, k)) { parts.push(k + ' ' + per[k][0] + '/' + per[k][1]); } }
    d.log.info('live catch-up', { channels: ix.channels.length, withCatchup: withCu, byCountry: parts.join(', ') });
  }

  function loadAll(): void {
    const t0 = d.now();
    message.textContent = t('live.loading');
    loadedHidden = prefs.hidden.slice();
    d.playlists.loadLive(pid).then(function (l) {
      if (!alive) {
        return;
      }
      perf.loadMs = d.now() - t0;
      if (l.status !== 'ok') {
        message.textContent = l.status === 'missing' ? t('live.notLoaded') : t('live.loadFailed');
        return;
      }
      const t1 = d.now();
      idx = createChannelIndex(l.catalogue);
      cats = catItems();
      catList.setCount(cats.length);
      const placeId = restorePlace();
      showCategory(catPos, false);
      focus.focus('cats', catPos);
      if (list.length) {
        focus.focus('chans', placeId ? Math.max(0, list.indexOf(idx.indexOfId(placeId))) : 0);
      }
      if (afterManage) {
        afterManage = false;
        for (let m = 0; m < cats.length; m++) { if (cats[m].kind === 'manage') { focus.focus('cats', m); break; } }
      }
      if (p.resume && !resumeDone) {
        resumeDone = true;
        resumeTo(p.resume.channelId);
      }
      perf.renderMs = d.now() - t1;
      perf.channels = idx.channels.length;
      d.log.info('live tv ready', { channels: idx.channels.length, categories: cats.length, loadMs: perf.loadMs, renderMs: perf.renderMs, cached: !!l.cached });
      logCatchup(idx);
      return (d.epg.status().playlistId === pid && d.epg.status().state !== 'loading' ? Promise.resolve(d.epg.status()) : d.epg.load(pid)).then(function () {
        // F: guide data of channels hidden since the guide was built is dropped (no download).
        return idx && d.epg.syncHidden ? d.epg.syncHidden(pid, idx.channels) : false;
      });
    }).then(function () {
      if (!alive || !idx) {
        return;
      }
      perf.epgLoadMs = d.now() - t0 - (perf.loadMs || 0) - (perf.renderMs || 0);
      renderStatus();
      chanList.refresh();
      renderInfo();
      // Stage 7E: a guide that already failed for its size (too large / device memory low) is not
      // downloaded again automatically on every visit; "Update guide" still tries on request.
      const last = d.epg.status().error;
      if (d.epg.isStale() && !playing && last !== 'low-memory' && last !== 'too-large') {
        refreshGuide();
      }
    });
  }

  return {
    mount: function (layer: HostLayer) {
      const def = d.playlists.get(pid);
      if (preview) { (layer.element as HTMLElement).appendChild(preview.ground); }
      (layer.element as HTMLElement).appendChild(rail.element);
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-live' }, [
        h(d.doc, 'div', { className: 'ss-live__header' }, [
          h(d.doc, 'div', { className: 'ss-live__title', text: t('live.title') }),
          h(d.doc, 'div', { className: 'ss-live__account', text: def ? def.name : '' }),
          header
        ]),
        h(d.doc, 'div', { className: 'ss-live__columns' }, [
          catList.element,
          h(d.doc, 'div', { className: 'ss-live__middle' }, [chanList.element, message]),
          h(d.doc, 'div', { className: 'ss-live__side' + (preview ? ' has-preview' : '') }, preview ? [preview.slot, info, actionsBox] : [info, actionsBox])
        ])
      ]));
      (layer.element as HTMLElement).appendChild(manager.element);
      renderStatus();
      loadAll();
    },
    onShow: function () {
      if (!idx) {
        return;
      }
      playing = false;
      // Back from the player: recent list and favourites may have changed.
      cats = catItems();
      catList.refresh();
      if (cats[catPos] && (cats[catPos].kind === 'recent' || cats[catPos].kind === 'fav')) {
        showCategory(catPos, true);
      }
      chanList.refresh();
      renderStatus();
      renderInfo();
    },
    onHide: function () {
      // Player, guide or another screen on top; EPG refresh already aborted in play().
      if (preview) { preview.stop(); }
    },
    onKey: function (e: RemoteKeyEvent) {
      if (manager.isOpen()) {
        managerResult(manager.key(e.key)); // the sheet is modal while open
        return true;
      }
      const cur = focus.current();
      if (e.key === 'up' || e.key === 'down' || e.key === 'left' || e.key === 'right') {
        return focus.move(e.key);
      }
      if (e.key === 'ok') {
        return focus.select();
      }
      if ((e.key === 'guide' || e.key === 'green') && list.length) {
        openGuide();
        return true;
      }
      if (e.key === 'red' && list.length) {
        openAi();
        return true;
      }
      if ((e.key === 'chUp' || e.key === 'chDown') && cur && cur.zone === 'chans' && list.length) {
        const next = Math.max(0, Math.min(list.length - 1, cur.index + (e.key === 'chDown' ? PAGE : -PAGE)));
        focus.focus('chans', next);
        return true;
      }
      return false;
    },
    onBack: function () {
      if (manager.isOpen()) {
        managerResult(manager.back());
        return true;
      }
      const cur = focus.current();
      if (cur && (cur.zone === 'chans' || cur.zone === 'actions' || cur.zone === 'rail')) {
        focus.focus('cats', catPos);
        return true;
      }
      return false; // leave Live TV
    },
    destroy: function () {
      savePlace();
      alive = false;
      if (preview) { preview.destroy(); }
      if (epgJob) { epgJob.abort(); epgJob = null; }
      if (infoTimer !== null) { d.clearTimer(infoTimer); }
      if (catTimer !== null) { d.clearTimer(catTimer); }
      if (noteTimer !== null) { d.clearTimer(noteTimer); noteTimer = null; }
      if (manager.isOpen()) { manager.close(); }
      idx = null;
    },
    perf: function () {
      perf.binds = chanList.binds();
      return perf;
    }
  };
}
