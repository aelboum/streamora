// Phone Live TV (multi-device Android, D10): a search field, the groups as chips that scroll
// sideways (Favourites, Recently watched, All channels, then the categories in the user's order),
// and a finger-scrolled channel list that is windowed: only the rows in view (plus a few) exist in
// the page, whatever the size of the list (never the whole catalogue). A tap on a row plays the
// channel full screen in the same list (zapping works as on the TV); the star toggles a favourite.
// Groups and lists come from live-data.ts, shared with the TV screen. Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { LiveTvDeps, LiveTvParams, PlayerParams } from '../live-tv-screen.ts';
import { liveCategories, liveListFor } from '../live-data.ts';
import type { CatItem } from '../live-data.ts';
import { createChannelIndex } from '../../content/channel-index.ts';
import type { ChannelIndex } from '../../content/channel-index.ts';
import { emptyPrefs } from '../../content/category-prefs.ts';
import { askRestore, createPhoneCategorySheet, samePick } from './phone-category-sheet.ts';
import { isLocked, withParental } from '../parental-gate.ts';
import type { EpgJob } from '../../services/epg-service.ts';
import { formatCount } from '../format.ts';
import { phoneTopBar } from './phone-ui.ts';
import { clear, h } from '../../utils/dom.ts';
import { createIcon } from '../../components/brand.ts';

/** Row height in CSS px (= dp): must match .ss-plive-row in phone.css. */
export const PHONE_LIVE_ROW = 68;
/** Rows kept above and below the visible ones while scrolling. */
const OVERSCAN = 6;

/** The rows to show for a scroll position: [first, end) clamped to the list. */
export function windowOf(scrollTop: number, viewHeight: number, count: number, rowH: number, over: number): { first: number; end: number } {
  const first = Math.max(0, Math.floor(scrollTop / rowH) - over);
  const end = Math.min(count, Math.ceil((scrollTop + viewHeight) / rowH) + over);
  return { first: Math.min(first, Math.max(0, end)), end: Math.max(0, end) };
}

interface RowParts { root: HTMLElement; num: HTMLElement; logo: HTMLImageElement; name: HTMLElement; now: HTMLElement; bar: HTMLElement; track: HTMLElement; fav: HTMLElement; logoSrc: string; pos: number }

export function createPhoneLiveScreen(d: LiveTvDeps, p: LiveTvParams, nav: Router): Screen {
  const t = d.t;
  const doc = d.doc;
  const pid = p.playlistId;
  let idx: ChannelIndex | null = null;
  let cats: CatItem[] = [];
  let cat = p.start === 'fav' ? 1 : 3; // Favourites or All channels
  let list: number[] = [];
  let searchResults: number[] = [];
  let alive = true;
  let playing = false;
  let epgJob: EpgJob | null = null;
  let resumeDone = false;
  let tick: unknown = null;
  let prefs = d.catPrefs ? d.catPrefs.get(pid, 'live') : emptyPrefs();
  const manager = createPhoneCategorySheet(doc, t);

  const status = h(doc, 'div', { className: 'ss-plive__status' });
  const search = doc.createElement('input') as HTMLInputElement;
  search.className = 'ss-plive__search';
  search.type = 'search';
  search.placeholder = t('live.search');
  search.setAttribute('autocomplete', 'off');
  search.setAttribute('autocorrect', 'off');
  search.setAttribute('autocapitalize', 'off');
  search.setAttribute('spellcheck', 'false');
  const chips = h(doc, 'div', { className: 'ss-plive__chips' });
  const message = h(doc, 'div', { className: 'ss-plive__msg' });
  const spacer = h(doc, 'div', { className: 'ss-plive__spacer' });
  const scroller = h(doc, 'div', { className: 'ss-plive__list' }, [spacer, message]);
  const pool: RowParts[] = [];

  function setMessage(text: string): void { message.textContent = text; message.style.display = text ? 'block' : 'none'; }
  function rebuildCats(): void {
    if (idx) { cats = liveCategories({ idx: idx, t: t, lists: d.lists, pid: pid, prefs: prefs, searchCount: searchResults.length, manage: !!d.catPrefs }); }
  }
  function searching(): boolean { return search.value.replace(/^\s+|\s+$/g, '') !== ''; }

  // ---- groups ----
  function paintChips(): void {
    clear(chips);
    let manageName = '';
    for (let i = 0; i < cats.length; i++) {
      const c = cats[i];
      if (c.kind === 'search') { continue; }
      if (c.kind === 'manage') { manageName = c.name; continue; }
      const locked = isLocked(d.parental, !!c.adult);
      const el = h(doc, 'div', { className: 'ss-plive__chip' + (i === cat && !searching() ? ' is-on' : ''), attrs: { role: 'button', 'data-cat': String(i) } }, [
        h(doc, 'span', { text: (locked ? '🔒 ' : '') + c.name }),
        h(doc, 'span', { className: 'ss-plive__count', text: formatCount(c.count) })
      ]);
      const at = i;
      el.addEventListener('click', function () { pick(at); }, false);
      chips.appendChild(el);
    }
    // Manage categories: the last chip (the TV lists it after All).
    if (manageName) {
      const m = h(doc, 'div', { className: 'ss-plive__chip ss-plive__manage', attrs: { role: 'button' } }, [h(doc, 'span', { text: manageName })]);
      m.addEventListener('click', function () { openManager(); }, false);
      chips.appendChild(m);
    }
  }

  // ---- Manage categories (hide / show, order; saved at once) ----
  function openManager(): void {
    const cs = idx ? idx.categories : null;
    const store = d.catPrefs;
    if (!cs || !store) { return; }
    const names: string[] = [];
    const counts: number[] = [];
    const listed: number[] = [];
    for (let i = 0; i < cs.length; i++) {
      names.push(cs[i].name || t('live.uncategorised'));
      counts.push(cs[i].count);
      if (cs[i].count > 0) { listed.push(i); }
    }
    manager.open({
      section: t('live.title'), provider: cs, names: names, counts: counts, listed: listed, prefs: prefs,
      save: function (np) {
        prefs = np;
        const ok = store.set(pid, 'live', np);
        if (!ok) { d.log.warn('categories: not saved', { section: 'live' }); }
        return ok;
      },
      restore: function (done) {
        askRestore(nav, t, t('live.title'), function () {
          store.reset(pid, 'live');
          prefs = emptyPrefs();
          done(prefs);
        });
      },
      closed: function (changed) {
        if (!changed || !alive || !idx) { return; }
        const was = cats[cat];
        rebuildCats();
        cat = samePick(was, cats);
        show(true);
      }
    });
  }

  function pick(i: number): void {
    const c = cats[i];
    if (!c) { return; }
    withParental(nav, d.parental, !!c.adult, c.name, function () {
      if (!alive) { return; }
      search.value = '';
      searchResults = [];
      cat = i;
      show(true);
    });
  }

  function show(toTop: boolean): void {
    if (!idx) { return; }
    const c = searching() ? cats[0] : cats[cat];
    list = c ? liveListFor(idx, c, d.lists, pid, d.parental, searchResults) : [];
    paintChips();
    spacer.style.height = (list.length * PHONE_LIVE_ROW) + 'px';
    if (toTop) { scroller.scrollTop = 0; }
    setMessage(list.length ? '' : searching() ? t('live.noResults') : c && c.kind === 'fav' ? t('live.noFavourites') : c && c.kind === 'recent' ? t('live.noRecent') : t('live.noChannels'));
    paintRows(true);
  }

  // ---- windowed channel rows ----
  function makeRow(): RowParts {
    const num = h(doc, 'div', { className: 'ss-plive-row__num' });
    const logo = doc.createElement('img') as HTMLImageElement;
    logo.className = 'ss-plive-row__logo';
    logo.setAttribute('loading', 'lazy');
    logo.setAttribute('alt', '');
    const name = h(doc, 'div', { className: 'ss-plive-row__name' });
    const now = h(doc, 'div', { className: 'ss-plive-row__now' });
    const bar = h(doc, 'div', { className: 'ss-plive-row__bar' });
    const track = h(doc, 'div', { className: 'ss-plive-row__track' }, [bar]);
    const fav = h(doc, 'div', { className: 'ss-plive-row__fav', attrs: { role: 'button' } });
    const root = h(doc, 'div', { className: 'ss-plive-row', attrs: { role: 'button' } }, [
      num, h(doc, 'div', { className: 'ss-plive-row__logobox' }, [logo]),
      h(doc, 'div', { className: 'ss-plive-row__text' }, [name, now, track]),
      fav
    ]);
    const r: RowParts = { root: root, num: num, logo: logo, name: name, now: now, bar: bar, track: track, fav: fav, logoSrc: '', pos: -1 };
    root.addEventListener('click', function () { if (r.pos >= 0) { play(r.pos); } }, false);
    fav.addEventListener('click', function (e: Event) {
      if (e && e.stopPropagation) { e.stopPropagation(); }
      if (!idx || r.pos < 0 || r.pos >= list.length) { return; }
      d.lists.toggleFavourite(pid, idx.channels[list[r.pos]].id);
      const inFav = !searching() && cats[cat] && cats[cat].kind === 'fav';
      rebuildCats();
      if (inFav) { show(false); } else { paintChips(); paintRows(true); }
    }, false);
    scroller.appendChild(root);
    return r;
  }

  function bind(r: RowParts, pos: number): void {
    if (!idx) { return; }
    r.pos = pos;
    const c = idx.channels[list[pos]];
    r.root.style.top = (pos * PHONE_LIVE_ROW) + 'px';
    r.root.style.display = 'flex';
    r.num.textContent = String(c.num);
    r.name.textContent = c.name;
    const src = c.logo || '';
    if (src !== r.logoSrc) {
      r.logoSrc = src;
      r.logo.style.visibility = src ? 'visible' : 'hidden';
      if (src) { r.logo.setAttribute('src', src); } else { r.logo.removeAttribute('src'); }
    }
    const pr = d.epg.nowNext(c).now;
    r.now.textContent = pr ? pr.title : '';
    const span = pr ? pr.end - pr.start : 0;
    const done = pr && span > 0 ? Math.max(0, Math.min(1, (d.now() - pr.start) / span)) : 0;
    r.bar.style.width = Math.round(done * 100) + '%';
    r.track.style.visibility = pr ? 'visible' : 'hidden';
    const fav = d.lists.isFavourite(pid, c.id);
    r.fav.textContent = fav ? '★' : '☆';
    r.fav.className = 'ss-plive-row__fav' + (fav ? ' is-on' : '');
  }

  function paintRows(force: boolean): void {
    const w = windowOf(scroller.scrollTop || 0, scroller.clientHeight || 800, list.length, PHONE_LIVE_ROW, OVERSCAN);
    while (pool.length < w.end - w.first) { pool.push(makeRow()); }
    // Rows already showing a position inside the window keep it; the others take the free positions.
    const taken: Record<number, boolean> = {};
    const free: RowParts[] = [];
    for (let i = 0; i < pool.length; i++) {
      const r = pool[i];
      if (!force && r.pos >= w.first && r.pos < w.end && !taken[r.pos]) { taken[r.pos] = true; } else { free.push(r); }
    }
    for (let pos = w.first; pos < w.end; pos++) {
      if (taken[pos]) { continue; }
      const r = free.shift();
      if (r) { bind(r, pos); }
    }
    for (let i = 0; i < free.length; i++) { free[i].pos = -1; free[i].root.style.display = 'none'; }
  }

  scroller.addEventListener('scroll', function () { paintRows(false); }, false);

  // ---- search: as you type, in the same list ----
  search.addEventListener('input', function () {
    if (!idx) { return; }
    const q = search.value.replace(/^\s+|\s+$/g, '');
    searchResults = q ? idx.search(q, 2000) : [];
    rebuildCats();
    show(true);
  }, false);

  // ---- TV guide: the shown list, from its first channel (the phone channel schedule) ----
  const guideBtn = h(doc, 'div', { className: 'ss-plive__guide', attrs: { role: 'button', 'aria-label': t('guide.title') } }, [createIcon(doc, 'calendar', '', 'ss-plive__guideicon')]);
  guideBtn.addEventListener('click', function () {
    if (!idx || !list.length) { return; }
    const pp: PlayerParams = { playlistId: pid, index: idx, list: list.slice(), pos: 0 };
    nav.push('tv-guide', pp as unknown as Record<string, unknown>);
  }, false);

  // ---- play ----
  function play(pos: number): void {
    if (!idx || pos >= list.length) { return; }
    if (epgJob) { epgJob.abort(); epgJob = null; } // Rule R4: no large downloads during playback
    const ch = idx.channels[list[pos]];
    const pp: PlayerParams = { playlistId: pid, index: idx, list: list.slice(), pos: pos };
    withParental(nav, d.parental, !!ch.adult, ch.name, function () {
      if (!alive) { return; }
      playing = true;
      if (!nav.push('player', pp as unknown as Record<string, unknown>)) { playing = false; }
    });
  }

  /** S3: start-up resume, as on the TV: the channel in its own category (else All channels). */
  function resumeTo(id: string): void {
    if (!idx) { return; }
    const ci = idx.indexOfId(id);
    const ch = ci >= 0 ? idx.channels[ci] : null;
    if (!ch || isLocked(d.parental, !!ch.adult)) { status.textContent = t('resume.unavailable'); return; }
    let at = -1;
    for (let i = 0; i < cats.length && at < 0; i++) { if (cats[i].kind === 'cat' && cats[i].id === ch.categoryId && !isLocked(d.parental, !!cats[i].adult)) { at = i; } }
    for (let i = 0; i < cats.length && at < 0; i++) { if (cats[i].kind === 'all') { at = i; } }
    if (at < 0) { return; }
    cat = at;
    show(true);
    const pos = list.indexOf(ci);
    if (pos >= 0) { play(pos); }
  }

  // ---- guide: loaded as on the TV; a stale guide is updated in the background ----
  function refreshGuide(): void {
    if (!idx || epgJob) { return; }
    epgJob = d.epg.refresh(pid, idx.channels, function (chars, _p, n, of) {
      if (!alive) { return; }
      const mb = (Math.round(chars / 104857.6) / 10).toFixed(1);
      status.textContent = n && of && of > 1 ? t('live.guideReadingN', { n: n, of: of, mb: mb }) : t('live.guideReading', { mb: mb });
    }, idx.categories);
    epgJob.result.then(function () {
      epgJob = null;
      if (alive) { status.textContent = ''; paintRows(true); }
    });
  }

  function load(): void {
    setMessage(t('live.loading'));
    d.playlists.loadLive(pid).then(function (l) {
      if (!alive) { return false; }
      if (l.status !== 'ok') { setMessage(l.status === 'missing' ? t('live.notLoaded') : t('live.loadFailed')); return false; }
      idx = createChannelIndex(l.catalogue);
      rebuildCats();
      if (cat >= cats.length) { cat = 0; }
      show(true);
      if (p.resume && !resumeDone) { resumeDone = true; resumeTo(p.resume.channelId); }
      const st = d.epg.status();
      return (st.playlistId === pid && st.state !== 'loading' ? Promise.resolve(st) : d.epg.load(pid)).then(function () { return true; });
    }).then(function (ok) {
      if (!alive || !idx || !ok) { return; }
      paintRows(true);
      const last = d.epg.status().error;
      if (d.epg.isStale() && !playing && last !== 'low-memory' && last !== 'too-large') { refreshGuide(); }
    });
  }

  const def = d.playlists.get(pid);
  const root = h(doc, 'div', { className: 'ss-plive', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, def ? t('live.title') + ' · ' + def.name : t('live.title'), function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-plive__top' }, [h(doc, 'div', { className: 'ss-plive__searchrow' }, [search, guideBtn]), status]),
    chips,
    scroller,
    manager.element
  ]);

  function stopTick(): void { if (tick) { d.clearTimer(tick); tick = null; } }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      load();
    },
    onShow: function () {
      playing = false;
      if (idx) {
        // Favourites and Recently watched may have changed in the player.
        rebuildCats();
        show(false);
      }
      // The "now" line and its progress bar follow the clock.
      stopTick();
      tick = d.setTimer(function again() { if (alive) { paintRows(true); tick = d.setTimer(again, 60000); } }, 60000);
    },
    onHide: function () { stopTick(); },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () {
      if (manager.isOpen()) { manager.close(); return true; }
      return false;
    },
    destroy: function () {
      alive = false;
      stopTick();
      if (epgJob) { epgJob.abort(); epgJob = null; }
      clear(root);
    }
  };
}
