// Phone Movies / Series (multi-device Android, D10): a search field, the groups as chips that
// scroll sideways (All, My List, then the categories in the user's order), and a poster grid that
// fits the phone's width (3 columns in portrait, more in landscape). The grid is windowed: only
// the cards in view (plus half a screen above and below) exist in the page, and their titles are
// read page by page from the stored list, as on the TV; the catalogue is never loaded whole.
// A tap on a poster opens its details. The first open of a playlist without a stored list
// downloads it; "Update" downloads it again. Sort orders stay on the TV for now.
// Groups come from vod-data.ts, shared with the TV screen. Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { VodBrowseDeps, VodBrowseParams, VodDetailsParams } from '../vod-browse-screen.ts';
import { vodCategories } from '../vod-data.ts';
import type { VodCatItem } from '../vod-data.ts';
import type { ListRef, SearchJob, VodView } from '../../content/vod-pages.ts';
import type { VodJob } from '../../services/vod-service.ts';
import type { VodItem } from '../../models/content.ts';
import { emptyPrefs } from '../../content/category-prefs.ts';
import { askRestore, createPhoneCategorySheet, samePick } from './phone-category-sheet.ts';
import { isLocked, withParental } from '../parental-gate.ts';
import { formatCount, formatDateTime } from '../format.ts';
import { phoneTopBar } from './phone-ui.ts';
import { clear, h } from '../../utils/dom.ts';

const GAP = 8;
const SIDE = 12;
/** Minimum card width in CSS px (= dp): 3 columns on a 360–430 px wide phone. */
const MIN_CARD = 104;
const TITLE_H = 36;
const SEARCH_MAX = 2000;
const EMPTY: ListRef = { length: 0, at: function (i) { return i; } };

/** Grid geometry for a width: columns, card width, row height. */
export function gridFor(width: number): { cols: number; cardW: number; rowH: number } {
  const inner = Math.max(200, width) - 2 * SIDE;
  const cols = Math.max(3, Math.floor((inner + GAP) / (MIN_CARD + GAP)));
  const cardW = Math.floor((inner - (cols - 1) * GAP) / cols);
  return { cols: cols, cardW: cardW, rowH: Math.round(cardW * 1.5) + TITLE_H + GAP };
}

interface Card { root: HTMLElement; art: HTMLElement; img: HTMLElement; ph: HTMLElement; title: HTMLElement; src: string; pos: number }

export function createPhoneVodScreen(d: VodBrowseDeps, p: VodBrowseParams, nav: Router): Screen {
  const t = d.t;
  const doc = d.doc;
  const pid = p.playlistId;
  const movies = p.section === 'movie';
  let prefs = d.catPrefs ? d.catPrefs.get(pid, p.section) : emptyPrefs();
  const manager = createPhoneCategorySheet(doc, t);
  let view: VodView | null = null;
  let cats: VodCatItem[] = [];
  let cat = -1; // index into cats; -1 until loaded ("All")
  let list: ListRef = EMPTY;
  let myItems: VodItem[] | null = null;
  let listGen = 0;
  let results: number[] = [];
  let searchJob: SearchJob | null = null;
  let job: VodJob | null = null;
  let alive = true;
  let ensuring = false;
  let ensureAgain = false;
  let geo = gridFor(393);

  const status = h(doc, 'div', { className: 'ss-pvod__status' });
  const updateBtn = h(doc, 'div', { className: 'ss-pvod__update', attrs: { role: 'button' }, text: t('vod.update') });
  const search = doc.createElement('input') as HTMLInputElement;
  search.className = 'ss-plive__search';
  search.type = 'search';
  search.placeholder = t('vod.search');
  search.setAttribute('autocomplete', 'off');
  search.setAttribute('autocorrect', 'off');
  search.setAttribute('autocapitalize', 'off');
  search.setAttribute('spellcheck', 'false');
  const chips = h(doc, 'div', { className: 'ss-plive__chips' });
  const message = h(doc, 'div', { className: 'ss-plive__msg' });
  const spacer = h(doc, 'div', { className: 'ss-plive__spacer' });
  const scroller = h(doc, 'div', { className: 'ss-plive__list ss-pvod__grid' }, [spacer, message]);
  const pool: Card[] = [];

  function setMessage(text: string): void { message.textContent = text; message.style.display = text ? 'block' : 'none'; }
  function searching(): boolean { return search.value.replace(/^\s+|\s+$/g, '') !== ''; }
  function myCount(): number | null { return d.myList ? d.myList.list(pid, p.section).length : null; }
  function rebuildCats(): void {
    if (view) { cats = vodCategories({ view: view, t: t, movies: movies, searchCount: results.length, myListCount: myCount(), manage: !!d.catPrefs, prefs: prefs }); }
  }
  function indexOfKind(kind: string): number {
    for (let i = 0; i < cats.length; i++) { if (cats[i].kind === kind) { return i; } }
    return -1;
  }
  function itemAt(pos: number): VodItem | null {
    if (myItems) { return pos >= 0 && pos < myItems.length ? myItems[pos] : null; }
    return view && pos >= 0 && pos < list.length ? view.item(list.at(pos)) : null;
  }

  // ---- groups ----
  function paintChips(): void {
    clear(chips);
    let manageName = '';
    for (let i = 0; i < cats.length; i++) {
      const c = cats[i];
      if (c.kind === 'manage') { manageName = c.name; continue; }
      if (c.kind !== 'all' && c.kind !== 'mylist' && c.kind !== 'cat') { continue; }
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
    const cs = view ? view.categories : null;
    const store = d.catPrefs;
    if (!cs || !store) { return; }
    const names: string[] = [];
    const counts: number[] = [];
    const listed: number[] = [];
    for (let i = 0; i < cs.length; i++) {
      names.push(cs[i].name || t('vod.uncategorised'));
      counts.push(cs[i].count);
      if (cs[i].count > 0) { listed.push(i); }
    }
    const section = movies ? t('vod.movies') : t('vod.series');
    manager.open({
      section: section, provider: cs, names: names, counts: counts, listed: listed, prefs: prefs,
      save: function (np) {
        prefs = np;
        const ok = store.set(pid, p.section, np);
        if (!ok) { d.log.warn('categories: not saved', { section: 'vod' }); }
        return ok;
      },
      restore: function (done) {
        askRestore(nav, t, section, function () {
          store.reset(pid, p.section);
          prefs = emptyPrefs();
          done(prefs);
        });
      },
      closed: function (changed) {
        if (!changed || !alive || !view) { return; }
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
      if (searchJob) { searchJob.cancel(); searchJob = null; }
      search.value = '';
      results = [];
      cat = i;
      show(true);
    });
  }

  function show(toTop: boolean): void {
    if (!view) { return; }
    const c = searching() ? null : cats[cat];
    myItems = c && c.kind === 'mylist' && d.myList ? d.myList.list(pid, p.section).map(function (e) { return e.item; }) : null;
    const lockedCat = !!c && c.kind === 'cat' && isLocked(d.parental, !!c.adult);
    list = searching() ? { length: results.length, at: function (i) { return results[i]; } }
      : !c || lockedCat ? EMPTY
      : myItems ? { length: myItems.length, at: function () { return -1; } }
      : c.kind === 'cat' ? view.byCategory(c.id) : view.all();
    listGen++;
    paintChips();
    layout();
    if (toTop) { scroller.scrollTop = 0; }
    setMessage(list.length ? '' : searching() ? (searchJob ? t('vod.searching', { n: '0' }) : t('vod.noResults'))
      : lockedCat ? t('pin.lockedCategory') : c && c.kind === 'mylist' ? t('vod.myListEmpty') : t('vod.emptyCategory'));
    paint(true);
  }

  // ---- windowed poster grid ----
  function layout(): void {
    geo = gridFor(scroller.clientWidth || 393);
    spacer.style.height = (Math.ceil(list.length / geo.cols) * geo.rowH + GAP) + 'px';
  }

  function makeCard(): Card {
    const img = h(doc, 'img', { className: 'ss-pvod-card__img', attrs: { alt: '', loading: 'lazy' } });
    const ph = h(doc, 'div', { className: 'ss-pvod-card__ph' });
    const title = h(doc, 'div', { className: 'ss-pvod-card__title' });
    const art = h(doc, 'div', { className: 'ss-pvod-card__art' }, [ph, img]);
    const root = h(doc, 'div', { className: 'ss-pvod-card', attrs: { role: 'button' } }, [art, title]);
    const c: Card = { root: root, art: art, img: img, ph: ph, title: title, src: '', pos: -1 };
    img.style.visibility = 'hidden';
    img.addEventListener('error', function () { img.style.visibility = 'hidden'; ph.style.visibility = 'visible'; }, false);
    img.addEventListener('load', function () { ph.style.visibility = 'hidden'; }, false);
    root.addEventListener('click', function () { if (c.pos >= 0) { open(c.pos); } }, false);
    scroller.appendChild(root);
    return c;
  }

  function bind(c: Card, pos: number): void {
    c.pos = pos;
    const row = Math.floor(pos / geo.cols);
    const col = pos % geo.cols;
    c.root.style.left = (SIDE + col * (geo.cardW + GAP)) + 'px';
    c.root.style.top = (GAP + row * geo.rowH) + 'px';
    c.root.style.width = geo.cardW + 'px';
    c.root.style.display = 'block';
    c.art.style.height = Math.round(geo.cardW * 1.5) + 'px';
    const it = itemAt(pos);
    if (!it) {
      // Not read yet (filled in when its page arrives) or unreadable ("—").
      const bad = !!view && !myItems && view.failed(list.at(pos));
      c.title.textContent = bad ? '—' : '';
      c.ph.textContent = '';
      c.ph.style.visibility = 'visible';
      if (c.src) { c.src = ''; c.img.style.visibility = 'hidden'; c.img.removeAttribute('src'); }
      return;
    }
    // Locked adult title in a mixed list: no name, no poster.
    const hide = isLocked(d.parental, it.adult);
    c.title.textContent = hide ? t('pin.lockedTitle') : it.name;
    c.ph.textContent = hide ? t('pin.lockedTitle') : it.name;
    const src = hide ? '' : it.poster || '';
    if (src !== c.src) {
      c.src = src;
      c.ph.style.visibility = 'visible';
      if (src) { c.img.style.visibility = 'visible'; c.img.setAttribute('src', src); } else { c.img.style.visibility = 'hidden'; c.img.removeAttribute('src'); }
    }
  }

  function windowRange(extraScreens: number): { first: number; end: number } {
    const top = scroller.scrollTop || 0;
    const vh = scroller.clientHeight || 700;
    const r0 = Math.max(0, Math.floor((top - extraScreens * vh) / geo.rowH));
    const r1 = Math.ceil((top + vh + extraScreens * vh) / geo.rowH);
    return { first: Math.min(list.length, r0 * geo.cols), end: Math.min(list.length, r1 * geo.cols) };
  }

  function paint(force: boolean): void {
    const w = windowRange(0.5);
    while (pool.length < w.end - w.first) { pool.push(makeCard()); }
    const taken: Record<number, boolean> = {};
    const free: Card[] = [];
    for (let i = 0; i < pool.length; i++) {
      const c = pool[i];
      if (!force && c.pos >= w.first && c.pos < w.end && !taken[c.pos]) { taken[c.pos] = true; } else { free.push(c); }
    }
    for (let pos = w.first; pos < w.end; pos++) {
      if (taken[pos]) { continue; }
      const c = free.shift();
      if (c) { bind(c, pos); }
    }
    for (let i = 0; i < free.length; i++) { free[i].pos = -1; free[i].root.style.display = 'none'; }
    ensure();
  }

  /** Titles of the cards in view plus one screen above and below, read in the background. */
  function ensure(): void {
    if (!alive || !view || myItems) { return; }
    if (ensuring) { ensureAgain = true; return; }
    const v = view;
    const w = windowRange(1);
    const want: number[] = [];
    for (let i = w.first; i < w.end; i++) {
      const g = list.at(i);
      if (!v.item(g) && !v.failed(g)) { want.push(g); }
    }
    if (!want.length) { return; }
    const gen = listGen;
    ensuring = true;
    v.ensure(want).then(function () {
      ensuring = false;
      if (!alive || v !== view) { return; }
      if (gen === listGen) { refreshCards(); }
      if (ensureAgain || gen !== listGen) { ensureAgain = false; ensure(); }
    });
  }

  function refreshCards(): void {
    for (let i = 0; i < pool.length; i++) { if (pool[i].pos >= 0 && pool[i].pos < list.length) { bind(pool[i], pool[i].pos); } }
  }

  scroller.addEventListener('scroll', function () { paint(false); }, false);

  // ---- open ----
  function open(pos: number): void {
    const it = itemAt(pos);
    if (!it) {
      // Tapped before the card's page arrived: open it once read (unless the list changed meanwhile).
      const v = view;
      const gen = listGen;
      if (v && !myItems && pos < list.length && !v.failed(list.at(pos))) {
        v.ensure([list.at(pos)]).then(function () {
          if (alive && v === view && gen === listGen && itemAt(pos)) { open(pos); }
        });
      }
      return;
    }
    const dp: VodDetailsParams = { playlistId: pid, section: p.section, item: it };
    withParental(nav, d.parental, it.adult, t('pin.lockedTitle'), function () {
      if (alive) { nav.push('vod-details', dp as unknown as Record<string, unknown>); }
    });
  }

  // ---- search: results grow while the stored names are scanned ----
  search.addEventListener('input', function () {
    if (!view) { return; }
    const v = view;
    if (searchJob) { searchJob.cancel(); searchJob = null; }
    const q = search.value.replace(/^\s+|\s+$/g, '');
    results = [];
    if (!q) { rebuildCats(); show(true); return; }
    const sj = v.search(q, SEARCH_MAX, function (sofar) {
      if (searchJob === sj && alive) { results = sofar; show(false); }
    });
    searchJob = sj;
    show(true);
    sj.result.then(function (r) {
      if (searchJob !== sj || !alive) { return; }
      searchJob = null;
      results = r;
      show(false);
    });
  }, false);

  // ---- loading and updating the stored list ----
  function renderStatus(): void {
    if (job) { return; }
    const st = d.vod.state(pid, p.section);
    status.textContent = st ? t('vod.updated', { when: formatDateTime(st.at), n: formatCount(st.items) }) : '';
  }

  function applyView(next: VodView): void {
    if (searchJob) { searchJob.cancel(); searchJob = null; }
    view = next;
    results = [];
    search.value = '';
    rebuildCats();
    if (cat < 0 || cat >= cats.length) { cat = indexOfKind('all'); }
    show(true);
  }

  function load(): void {
    setMessage(t('vod.loading'));
    d.vod.load(pid, p.section).then(function (l) {
      if (!alive) { return; }
      if (l.status === 'ok') { applyView(l.view); renderStatus(); return; }
      if (l.status === 'missing') { update(); return; }
      setMessage(t('vod.failed', { reason: t('vod.err.' + l.code) }));
    });
  }

  function update(): void {
    if (job) { return; }
    if (!d.vod.supported(pid)) { setMessage(t('vod.notSupported')); return; }
    status.textContent = t('vod.downloadingStart');
    if (!view) { setMessage(t('vod.downloadingStart')); }
    job = d.vod.refresh(pid, p.section, function (n) {
      if (alive) { status.textContent = t('vod.downloading', { n: formatCount(n) }); }
    });
    job.result.then(function (r) {
      job = null;
      if (!alive) { return; }
      if (!r.ok) {
        // The stored list stays in use (Stage 6.1 commit rule).
        status.textContent = t('vod.failed', { reason: t('vod.err.' + (r.code || 'network')) });
        if (!view) { setMessage(status.textContent); }
        return;
      }
      d.vod.load(pid, p.section).then(function (l) {
        if (!alive) { return; }
        if (l.status === 'ok') { applyView(l.view); } else { setMessage(t('vod.failed', { reason: t('vod.err.' + (l.status === 'error' ? l.code : 'storage')) })); }
        renderStatus();
      });
    });
  }
  updateBtn.addEventListener('click', function () { update(); }, false);

  const def = d.playlists.get(pid);
  const title = movies ? t('nav.movies') : t('nav.series');
  const root = h(doc, 'div', { className: 'ss-plive ss-pvod', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, def ? title + ' · ' + def.name : title, function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-plive__top' }, [search, h(doc, 'div', { className: 'ss-pvod__statusrow' }, [status, updateBtn])]),
    chips,
    scroller,
    manager.element
  ]);

  function onResize(): void { if (view) { layout(); paint(true); } }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      const win = doc.defaultView;
      if (win && win.addEventListener) { win.addEventListener('resize', onResize, false); }
      load();
    },
    onShow: function () {
      // My List may have changed in the details screen.
      if (view) { rebuildCats(); show(false); }
    },
    onHide: function () { /* nothing running but the background reads */ },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () {
      if (manager.isOpen()) { manager.close(); return true; }
      return false;
    },
    destroy: function () {
      alive = false;
      const win = doc.defaultView;
      if (win && win.removeEventListener) { win.removeEventListener('resize', onResize, false); }
      if (searchJob) { searchJob.cancel(); searchJob = null; }
      clear(root);
    }
  };
}
