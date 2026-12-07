// Phone Home (multi-device Android, D7 / D11): one mobile Home whatever Home layout is chosen. A
// compact top card (the newest film, else the first title: poster, title, Play and My List), then the
// rows of Home (home-data.ts, the same rows as the TV Home M3U) that scroll sideways by finger, above
// the bottom tab bar. Taps open what the TV opens with OK; nothing is loaded that the TV Home does not
// load (at most 20 titles a row, stored data only). Android bundle only (app/device-features.ts).
//
// The page scrolls natively: the screen is marked data-touch="native", so the Android adapter leaves
// its taps and swipes to the WebView instead of turning them into remote keys.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { HomeM3uDeps } from '../home-m3u-screen.ts';
import { createHomeData, sectionOf } from '../home-data.ts';
import type { HomeCard, HomeRowData } from '../home-data.ts';
import { createIcon } from '../../components/brand.ts';
import { M3U_MARK_PNG } from '../../components/m3u-assets.ts';
import { clear, h } from '../../utils/dom.ts';

const TOAST_MS = 2800;

/** The card the top card shows: the first film, else series, My List, Continue, else any card. */
export function featuredCard(rows: HomeRowData[]): HomeCard | null {
  const order = ['movies', 'series', 'mylist', 'cont'];
  for (let k = 0; k < order.length; k++) {
    for (let i = 0; i < rows.length; i++) { if (rows[i].key === order[k] && rows[i].cards.length) { return rows[i].cards[0]; } }
  }
  for (let i = 0; i < rows.length; i++) { if (rows[i].cards.length) { return rows[i].cards[0]; } }
  return null;
}

/** Order of the rows on the phone: Continue, live, films, series, My List (only the rows that exist). */
export function phoneRowOrder(rows: HomeRowData[]): HomeRowData[] {
  const order = ['cont', 'live', 'movies', 'series', 'mylist'];
  const out: HomeRowData[] = [];
  for (let k = 0; k < order.length; k++) {
    for (let i = 0; i < rows.length; i++) { if (rows[i].key === order[k]) { out.push(rows[i]); } }
  }
  return out;
}

export function createPhoneHomeScreen(d: HomeM3uDeps, nav: Router): Screen {
  const t = d.t;
  const doc = d.doc;
  const data = createHomeData(d, nav);
  let alive = true;
  let loadSeq = 0;
  let loadedFor = '';
  let rows: HomeRowData[] = [];
  let featured: HomeCard | null = null;
  let toastTimer: unknown = null;
  // Cards on screen, by their data-card index (a tap finds its card through it).
  let cardList: HomeCard[] = [];

  const root = h(doc, 'div', { className: 'ss-ph', attrs: { 'data-touch': 'native' } });
  const head = h(doc, 'div', { className: 'ss-ph__head' }, [
    h(doc, 'img', { className: 'ss-ph__mark', attrs: { src: M3U_MARK_PNG, alt: '' } }),
    h(doc, 'div', { className: 'ss-ph__brand', text: 'EliteStream' })
  ]);
  const top = h(doc, 'div', { className: 'ss-ph__top is-hidden' });
  const list = h(doc, 'div', { className: 'ss-ph__rows' });
  const state = h(doc, 'div', { className: 'ss-ph__state' });
  const toast = h(doc, 'div', { className: 'ss-ph__toast is-hidden' });
  root.appendChild(head);
  root.appendChild(top);
  root.appendChild(list);
  root.appendChild(state);
  root.appendChild(toast);

  function isAlive(): boolean { return alive; }
  function showToast(msg: string, sub: string): void {
    toast.textContent = msg + (sub ? ' · ' + sub : '');
    toast.className = 'ss-ph__toast';
    if (toastTimer !== null) { d.clearTimer(toastTimer); }
    toastTimer = d.setTimer(function () { toastTimer = null; toast.className = 'ss-ph__toast is-hidden'; }, TOAST_MS);
  }

  /** Poster or logo as an <img> the WebView loads lazily; the title on a plate when there is none. */
  function art(c: HomeCard, cls: string): HTMLElement {
    const box = h(doc, 'div', { className: cls });
    if (c.poster) {
      box.appendChild(h(doc, 'img', { className: cls + '-img', attrs: { src: c.poster, alt: '', loading: 'lazy', decoding: 'async' } }));
    } else {
      box.appendChild(h(doc, 'div', { className: cls + '-none', text: c.title }));
    }
    return box;
  }

  function onCard(this: HTMLElement): void {
    const c = cardList[Number(this.getAttribute('data-card'))];
    if (c) { data.open(c, false, isAlive); }
  }
  function cardEl(c: HomeCard, compact: boolean): HTMLElement {
    const i = cardList.length;
    cardList.push(c);
    const pic = art(c, compact ? 'ss-ph-live__logo' : 'ss-ph-card__art');
    if (c.kind === 'cont' && c.cont && c.cont.dur > 0) {
      const fill = h(doc, 'div', { className: 'ss-ph-card__barfill' });
      fill.style.width = Math.max(2, Math.min(100, c.cont.pos * 100 / c.cont.dur)).toFixed(1) + '%';
      pic.appendChild(h(doc, 'div', { className: 'ss-ph-card__bar' }, [fill]));
    }
    const el = h(doc, 'div', { className: compact ? 'ss-ph-live' : 'ss-ph-card', attrs: { 'data-card': String(i), role: 'button' } }, [
      pic,
      h(doc, 'div', { className: compact ? 'ss-ph-live__text' : 'ss-ph-card__text' }, [
        h(doc, 'div', { className: compact ? 'ss-ph-live__name' : 'ss-ph-card__title', text: c.title }),
        h(doc, 'div', { className: compact ? 'ss-ph-live__sub' : 'ss-ph-card__sub', text: c.sub })
      ])
    ]);
    el.addEventListener('click', onCard, false);
    return el;
  }

  function button(icon: string, label: string, primary: boolean, act: () => void): HTMLElement {
    const b = h(doc, 'div', { className: 'ss-ph__btn' + (primary ? ' ss-ph__btn--primary' : ''), attrs: { role: 'button' } }, [
      createIcon(doc, icon, '', 'ss-ph__btnicon'), h(doc, 'span', { text: label })
    ]);
    b.addEventListener('click', act, false);
    return b;
  }

  function paintTop(): void {
    clear(top);
    const c = featured;
    if (!c) { top.className = 'ss-ph__top is-hidden'; return; }
    top.className = 'ss-ph__top';
    const live = c.kind === 'live';
    const buttons = h(doc, 'div', { className: 'ss-ph__btns' });
    buttons.appendChild(button('play', t(live ? 'm3u.watch' : c.kind === 'series' ? 'm3u.episodes' : 'm3u.play'), true, function () { data.play(c, isAlive); }));
    if (live ? !!d.lists : !!(d.myList && c.item && sectionOf(c))) {
      const on = live ? data.isFav(c) : data.inMyList(c);
      buttons.appendChild(button(on ? 'check' : 'add', t(live ? (on ? 'm3u.inFav' : 'm3u.fav') : (on ? 'm3u.inList' : 'm3u.list')), false, function () { toggle(c); }));
    }
    const poster = art(c, 'ss-ph__poster');
    poster.addEventListener('click', function () { data.open(c, false, isAlive); }, false);
    top.appendChild(poster);
    top.appendChild(h(doc, 'div', { className: 'ss-ph__info' }, [
      h(doc, 'div', { className: 'ss-ph__title', text: c.title }),
      h(doc, 'div', { className: 'ss-ph__meta', text: c.sub }),
      buttons
    ]));
  }

  function toggle(c: HomeCard): void {
    const res = data.toggle(c);
    if (res.message) { showToast(t(res.message), c.title); }
    const pid = d.playlists.activeId();
    if (res.myList && pid) {
      const m = data.myListRow(pid);
      rows = rows.filter(function (x) { return x.key !== 'mylist'; }).concat(m ? [m] : []);
      paintRows();
    }
    paintTop();
  }

  function paintRows(): void {
    clear(list);
    cardList = [];
    const ordered = phoneRowOrder(rows);
    for (let r = 0; r < ordered.length; r++) {
      const row = ordered[r];
      const compact = row.kind === 'compact';
      const strip = h(doc, 'div', { className: 'ss-ph-row__strip' + (compact ? ' ss-ph-row__strip--live' : '') });
      for (let i = 0; i < row.cards.length; i++) { strip.appendChild(cardEl(row.cards[i], compact)); }
      const headBits: HTMLElement[] = [h(doc, 'div', { className: 'ss-ph-row__title', text: row.title })];
      if (row.count) { headBits.push(h(doc, 'div', { className: 'ss-ph-row__count', text: row.count })); }
      list.appendChild(h(doc, 'div', { className: 'ss-ph-row', attrs: { 'data-row': row.key } }, [h(doc, 'div', { className: 'ss-ph-row__head' }, headBits), strip]));
    }
  }

  function paintState(kind: 'loading' | 'empty' | 'none' | 'norows'): void {
    clear(state);
    state.className = 'ss-ph__state' + (kind === 'none' ? ' is-hidden' : '');
    if (kind === 'loading') {
      for (let i = 0; i < 3; i++) { state.appendChild(h(doc, 'div', { className: 'ss-ph__sk' })); }
      return;
    }
    if (kind === 'norows') { state.appendChild(h(doc, 'div', { className: 'ss-ph__text', text: t('m3u.noRows') })); return; }
    if (kind !== 'empty') { return; }
    state.appendChild(h(doc, 'div', { className: 'ss-ph__emptytitle', text: t('m3u.emptyTitle') }));
    state.appendChild(h(doc, 'div', { className: 'ss-ph__text', text: t('m3u.emptyText') }));
    if (nav.isRegistered('playlist-form') && d.playlists.storageState().status === 'ok') {
      const btns = h(doc, 'div', { className: 'ss-ph__btns ss-ph__btns--column' });
      btns.appendChild(button('link', t('m3u.addM3u'), true, function () { nav.push('playlist-form', { mode: 'add-m3u' }); }));
      btns.appendChild(button('key', t('m3u.addXtream'), false, function () { nav.push('playlist-form', { mode: 'add-xtream' }); }));
      state.appendChild(btns);
    }
  }

  function setRows(next: HomeRowData[]): void {
    rows = next;
    featured = featuredCard(rows);
    paintTop();
    paintRows();
    paintState(rows.length ? 'none' : 'norows');
  }

  /** (Re)builds the rows for the active account, like the TV Home: stored data only. */
  function load(force: boolean): void {
    const pid = d.playlists.activeId();
    const def = pid ? d.playlists.get(pid) : null;
    if (!pid || !def) {
      loadSeq++;
      loadedFor = '';
      rows = [];
      featured = null;
      paintTop();
      paintRows();
      paintState('empty');
      if (d.playlists.storageState().status === 'checking') {
        const seq = loadSeq;
        d.playlists.whenChecked().then(function () { if (alive && seq === loadSeq) { load(false); } }, function () { /* nothing to add yet */ });
      }
      return;
    }
    if (!force && loadedFor === pid) {
      // Back on Home: Continue watching and My List may have changed; the catalogue rows have not.
      const next = rows.filter(function (x) { return x.key !== 'cont' && x.key !== 'mylist'; });
      const c = data.contRow(pid);
      const m = data.myListRow(pid);
      if (c) { next.push(c); }
      if (m) { next.push(m); }
      setRows(next);
      return;
    }
    loadedFor = pid;
    const seq = ++loadSeq;
    const stale = function (): boolean { return seq !== loadSeq || !alive; };
    rows = [];
    featured = null;
    paintTop();
    paintRows();
    paintState('loading');
    const got: HomeRowData[] = [];
    const c0 = data.contRow(pid);
    if (c0) { got.push(c0); }
    let pending = 3;
    const finish = function (row: HomeRowData | null): void {
      if (stale()) { return; }
      if (row) { got.push(row); }
      pending--;
      if (pending > 0) { return; }
      const m = data.myListRow(pid);
      if (m) { got.push(m); }
      setRows(got);
    };
    data.liveRow(pid, stale, finish);
    data.vodRow(pid, 'movie', stale, finish);
    data.vodRow(pid, 'series', stale, finish);
  }

  return {
    mount: function (layer: HostLayer) { (layer.element as HTMLElement).appendChild(root); },
    onShow: function () { load(false); },
    onHide: function () { /* static between visits */ },
    // A phone has no remote: keys (a hardware keyboard, a gamepad) are left to the app's defaults.
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () {
      alive = false;
      loadSeq++;
      if (toastTimer !== null) { d.clearTimer(toastTimer); toastTimer = null; }
      cardList = [];
      clear(root);
    }
  };
}
