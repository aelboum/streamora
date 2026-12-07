// Phone search (multi-device Android, D10): takes over the 'search' screen in the Smartphone layout.
// A real text field (the Android keyboard types into it) with the same live search as the TV
// (search-engine.ts): channels, movies and series of the active account, requests understood locally
// or by "Ask AI", the recent searches as chips while nothing is typed. Channels are rows (a tap
// plays), movies / series / request results are poster strips (a tap opens Details). Long channel
// results are shown in steps ("Show more"), never all rows at once. Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { SearchEngineDeps, SearchRow } from '../search-engine.ts';
import { createSearchEngine, MAX_TYPED } from '../search-engine.ts';
import { createIcon } from '../../components/brand.ts';
import { formatCount } from '../format.ts';
import { clear, h } from '../../utils/dom.ts';
import { phoneButton, phoneTopBar } from './phone-ui.ts';

/** Channel rows added per step. */
export const CHANNEL_STEP = 20;

export interface PhoneSearchDeps extends SearchEngineDeps {
  doc: Document;
}

export function createPhoneSearchScreen(d: PhoneSearchDeps, nav: Router, initialQuery?: string): Screen {
  const doc = d.doc;
  const t = d.t;
  let alive = true;
  let shownLive = CHANNEL_STEP;
  // Horizontal scroll of each strip, kept while the results grow during a search.
  const scrollOf: Record<string, number> = {};

  const input = doc.createElement('input') as HTMLInputElement;
  input.className = 'ss-plive__search ss-psrch__input';
  input.type = 'search';
  input.placeholder = t('search.hint');
  input.maxLength = MAX_TYPED;
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('enterkeyhint', 'search');
  const message = h(doc, 'div', { className: 'ss-psrch__message' });
  const aiMsg = h(doc, 'div', { className: 'ss-psrch__message ss-psrch__ai' });
  const chips = h(doc, 'div', { className: 'ss-psrch__recent' });
  const results = h(doc, 'div', { className: 'ss-psrch__results' });

  const e = createSearchEngine(d, nav, {
    changed: function () { paint(); },
    message: function (s) { message.textContent = s; },
    aiMessage: function (s) { aiMsg.textContent = s; },
    runStarted: function () { shownLive = CHANNEL_STEP; },
    rowsReplacing: function () { /* taps need no focus to keep */ },
    resultsShown: function () { return false; },
    askEmpty: function () { aiMsg.textContent = t('search.ai.type'); }
  });

  function submit(q: string): void {
    if (!e.hasAccount()) { return; }
    if (input.value !== q) { input.value = q; }
    if (input.blur) { input.blur(); } // closes the Android keyboard: the results get the screen
    e.submit(q);
  }

  function open(c: { open: () => void }): void {
    // As on the TV: a query is added to the recent searches once one of its results is opened.
    if (e.query()) { e.remember(e.query()); }
    c.open();
  }

  function channelRows(row: SearchRow): HTMLElement {
    const box = h(doc, 'div', { className: 'ss-psrch__list' });
    const n = Math.min(row.cards.length, shownLive);
    for (let i = 0; i < n; i++) {
      const c = row.cards[i];
      const logo = h(doc, 'div', { className: 'ss-psrch-ch__logo' });
      if (c.img) {
        logo.appendChild(h(doc, 'img', { className: 'ss-psrch-ch__img', attrs: { src: c.img, alt: '', loading: 'lazy' } }));
      } else {
        logo.appendChild(createIcon(doc, 'live', '#3A4560', 'ss-psrch__ph'));
      }
      const el = h(doc, 'div', { className: 'ss-psrch-ch', attrs: { role: 'button', 'data-key': c.key } }, [
        h(doc, 'div', { className: 'ss-psrch-ch__num', text: c.sub }),
        logo,
        h(doc, 'div', { className: 'ss-psrch-ch__name', text: c.title })
      ]);
      el.addEventListener('click', function () { open(c); }, false);
      box.appendChild(el);
    }
    if (n < row.cards.length) {
      box.appendChild(phoneButton(doc, t('phone.showMore', { n: row.cards.length - n }), false, function () {
        shownLive += CHANNEL_STEP;
        paint();
      }));
    }
    return box;
  }

  function strip(row: SearchRow): HTMLElement {
    const box = h(doc, 'div', { className: 'ss-psrch__strip', attrs: { 'data-kind': row.kind } });
    for (let i = 0; i < row.cards.length; i++) {
      const c = row.cards[i];
      const kind = c.art || (row.kind === 'ai' ? 'movie' : row.kind);
      const art = h(doc, 'div', { className: 'ss-psrch__art' + (kind === 'live' ? ' ss-psrch__art--live' : '') });
      if (c.img) {
        art.appendChild(h(doc, 'img', { className: 'ss-psrch__img', attrs: { src: c.img, alt: '', loading: 'lazy' } }));
      } else {
        art.appendChild(createIcon(doc, kind === 'live' ? 'live' : kind === 'movie' ? 'movie' : 'series', '#3A4560', 'ss-psrch__ph'));
      }
      const el = h(doc, 'div', { className: 'ss-psrch__card', attrs: { role: 'button', 'data-key': c.key } }, [
        art,
        h(doc, 'div', { className: 'ss-psrch__title', text: c.title }),
        h(doc, 'div', { className: 'ss-psrch__sub', text: c.sub })
      ]);
      el.addEventListener('click', function () { open(c); }, false);
      box.appendChild(el);
    }
    box.addEventListener('scroll', function () { scrollOf[row.kind] = box.scrollLeft; }, false);
    return box;
  }

  function paint(): void {
    if (!alive) { return; }
    clear(chips);
    const recent = e.recent();
    if (!e.typed() && !e.query() && recent.length && e.hasAccount()) {
      chips.appendChild(h(doc, 'div', { className: 'ss-psrch__label', text: t('search.recent') }));
      const row = h(doc, 'div', { className: 'ss-plive__chips ss-psrch__chips' });
      for (let i = 0; i < recent.length; i++) {
        const q = recent[i];
        const el = h(doc, 'div', { className: 'ss-plive__chip', attrs: { role: 'button', 'data-recent': q } }, [h(doc, 'span', { text: q })]);
        el.addEventListener('click', function () { submit(q); }, false);
        row.appendChild(el);
      }
      chips.appendChild(row);
    }
    clear(results);
    const rows = e.rows();
    const strips: Array<{ el: HTMLElement; kind: string }> = [];
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      results.appendChild(h(doc, 'div', { className: 'ss-psrch__label', text: row.label || t('search.row.' + row.kind, { n: formatCount(row.total) }) }));
      if (row.kind === 'live') {
        results.appendChild(channelRows(row));
      } else {
        const s = strip(row);
        results.appendChild(s);
        strips.push({ el: s, kind: row.kind });
      }
    }
    for (let i = 0; i < strips.length; i++) {
      const at = scrollOf[strips[i].kind];
      if (at) { strips[i].el.scrollLeft = at; }
    }
  }

  // ---- typing: the live search runs after a short pause, as on the TV ----
  input.addEventListener('input', function () {
    if (!e.hasAccount()) { return; }
    const v = input.value.length > MAX_TYPED ? input.value.substring(0, MAX_TYPED) : input.value;
    for (const k in scrollOf) { if (Object.prototype.hasOwnProperty.call(scrollOf, k)) { delete scrollOf[k]; } }
    e.setTyped(v);
    e.typedChanged();
  }, false);
  // The keyboard's search / enter key: search at once and understand a request.
  input.addEventListener('keydown', function (ev: KeyboardEvent) {
    if (ev.keyCode === 13 || ev.key === 'Enter') {
      if (ev.preventDefault) { ev.preventDefault(); }
      submit(input.value);
    }
  }, false);

  const top: HTMLElement[] = [input];
  if (d.ai) {
    const ask = h(doc, 'div', { className: 'ss-psrch__askai', attrs: { role: 'button' }, text: t('search.kb.ai') });
    ask.addEventListener('click', function () {
      if (!e.hasAccount()) { return; }
      if (input.blur) { input.blur(); }
      e.setTyped(input.value);
      e.askAi();
    }, false);
    top.push(ask);
  }

  const root = h(doc, 'div', { className: 'ss-psrch', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, t('search.title'), function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-psrch__top' }, top),
    h(doc, 'div', { className: 'ss-psrch__body' }, [message, aiMsg, chips, results])
  ]);

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      if (!e.hasAccount()) {
        message.textContent = t('search.noAccount');
        input.disabled = true;
      }
      paint();
      if (e.hasAccount() && initialQuery) { submit(initialQuery); }
    },
    onShow: function () { paint(); },
    onHide: function () { /* a result is open on top */ },
    onKey: function (_ev: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () { alive = false; e.destroy(); clear(root); }
  };
}
