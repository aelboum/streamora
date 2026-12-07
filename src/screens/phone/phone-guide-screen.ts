// Phone TV guide (multi-device Android, D10; owner's choice "channel schedule"): takes over the
// 'tv-guide' screen in the Smartphone layout. One channel at a time: its programmes from 2 hours
// back to 24 hours ahead as a list, the one on now marked with its progress. ‹ › and a strip of
// nearby channels change the channel (only a window of chips, never the whole list). A tap on the
// programme on now watches the channel (zapping over the same list); on another programme: its
// recording, catch-up, or the details with Remind me / Record / AI info, as on the TV
// (guide-data.ts). Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { Channel, Programme } from '../../models/content.ts';
import type { PlayerParams } from '../live-tv-screen.ts';
import { clock } from '../live-tv-screen.ts';
import type { TvGuideDeps } from '../tv-guide-screen.ts';
import type { GuideContext, ShortEpgCache } from '../guide-data.ts';
import { catchupAvailable, dayLabel, guideProgrammes, openProgrammeAi, programmeAt, recordedFiles, recordMarks, reminderMarks, selectProgramme } from '../guide-data.ts';
import { createIcon } from '../../components/brand.ts';
import { clear, h } from '../../utils/dom.ts';
import { phoneTopBar } from './phone-ui.ts';

/** Channel chips around the current one (each side). */
export const CHIP_SPAN = 10;
const PAST_MS = 2 * 3600000;
const FUTURE_MS = 24 * 3600000;

export function createPhoneGuideScreen(d: TvGuideDeps, p: PlayerParams, nav: Router): Screen {
  const doc = d.doc;
  const t = d.t;
  const idx = p.index;
  const list = p.list;
  let pos = Math.max(0, Math.min(list.length - 1, p.pos));
  let alive = true;
  let timer: unknown = null;
  let scrolled = -1;
  const short: ShortEpgCache = {};
  const g: GuideContext = { t: t, epg: d.epg, playlistId: p.playlistId, reminders: d.reminders, schedule: d.schedule, recorded: d.recorded };

  const name = h(doc, 'div', { className: 'ss-pguide__name' });
  const prev = h(doc, 'div', { className: 'ss-pguide__step ss-pguide__prev', attrs: { role: 'button', 'aria-label': 'Previous channel' } }, [createIcon(doc, 'chevron', '', 'ss-pguide__icon')]);
  const next = h(doc, 'div', { className: 'ss-pguide__step ss-pguide__next', attrs: { role: 'button', 'aria-label': 'Next channel' } }, [createIcon(doc, 'chevron', '', 'ss-pguide__icon')]);
  const chips = h(doc, 'div', { className: 'ss-plive__chips ss-pguide__chips' });
  const ai = h(doc, 'div', { className: 'ss-pguide__ai', attrs: { role: 'button' }, text: t('aiinfo.button') });
  const progs = h(doc, 'div', { className: 'ss-pguide__list' });

  function channel(i: number): Channel { return idx.channels[list[i]]; }

  function programmes(c: Channel): Programme[] {
    const now = d.now();
    // Long programmes that began earlier still reach into the shown span.
    const all = guideProgrammes(g, short, c, now - PAST_MS - 6 * 3600000, now + FUTURE_MS, function () { if (alive) { paint(); } });
    const out: Programme[] = [];
    for (let i = 0; i < all.length; i++) { if (all[i].end > now - PAST_MS && all[i].start < now + FUTURE_MS) { out.push(all[i]); } }
    return out;
  }

  function watch(): void {
    const pp: PlayerParams = { playlistId: p.playlistId, index: idx, list: list, pos: pos };
    nav.push('player', pp as unknown as Record<string, unknown>);
  }

  function nowProg(): Programme | null {
    if (!list.length) { return null; }
    const ps = programmes(channel(pos));
    const i = programmeAt(ps, d.now());
    return i >= 0 ? ps[i] : null;
  }

  function setPos(i: number): void {
    const n = Math.max(0, Math.min(list.length - 1, i));
    if (n === pos) { return; }
    pos = n;
    scrolled = -1;
    paint();
  }

  function paintChips(): void {
    clear(chips);
    const from = Math.max(0, pos - CHIP_SPAN);
    const to = Math.min(list.length, pos + CHIP_SPAN + 1);
    let current: HTMLElement | null = null;
    for (let i = from; i < to; i++) {
      const c = channel(i);
      const el = h(doc, 'div', { className: 'ss-plive__chip' + (i === pos ? ' is-on' : ''), attrs: { role: 'button', 'data-pos': String(i) } }, [
        h(doc, 'span', { text: (c.num ? c.num + ' ' : '') + c.name })
      ]);
      const at = i;
      el.addEventListener('click', function () { setPos(at); }, false);
      chips.appendChild(el);
      if (i === pos) { current = el; }
    }
    const cur = current as HTMLElement | null;
    if (cur && typeof cur.offsetLeft === 'number' && chips.clientWidth) {
      chips.scrollLeft = Math.max(0, cur.offsetLeft - (chips.clientWidth - cur.offsetWidth) / 2);
    }
  }

  function paint(): void {
    if (!alive) { return; }
    clear(progs);
    if (!list.length) {
      name.textContent = '';
      progs.appendChild(h(doc, 'div', { className: 'ss-pguide__empty', text: t('guide.noInfo') }));
      return;
    }
    const c = channel(pos);
    const now = d.now();
    name.textContent = (c.num ? c.num + '  ' : '') + c.name;
    prev.className = 'ss-pguide__step ss-pguide__prev' + (pos > 0 ? '' : ' is-disabled');
    next.className = 'ss-pguide__step ss-pguide__next' + (pos < list.length - 1 ? '' : ' is-disabled');
    paintChips();
    const ps = programmes(c);
    if (!ps.length) {
      progs.appendChild(h(doc, 'div', { className: 'ss-pguide__empty', text: short[c.id] === 'loading' ? t('guide.loading') : t('guide.noInfo') }));
      return;
    }
    const marked = reminderMarks(g);
    const taped = recordMarks(g);
    let day = '';
    let nowRow: HTMLElement | null = null;
    for (let i = 0; i < ps.length; i++) {
      const pr = ps[i];
      const dl = dayLabel(t, pr.start, now);
      if (dl !== day) {
        day = dl;
        progs.appendChild(h(doc, 'div', { className: 'ss-pguide__day', text: dl }));
      }
      const live = pr.start <= now && pr.end > now;
      const past = pr.end <= now;
      const key = c.id + '@' + pr.start;
      const marks: HTMLElement[] = [];
      if (live) { marks.push(h(doc, 'div', { className: 'ss-pguide__now', text: t('guide.now') })); }
      if (marked[key]) { marks.push(h(doc, 'div', { className: 'ss-pguide__bell', attrs: { 'aria-label': 'Reminder' } })); }
      if (taped[key]) { marks.push(h(doc, 'div', { className: 'ss-pguide__rec', attrs: { 'aria-label': 'Recording' } })); }
      if (past && (recordedFiles(g, c, pr).length || catchupAvailable(c, pr, now))) { marks.push(createIcon(doc, 'play', '', 'ss-pguide__replay')); }
      const text: HTMLElement[] = [
        h(doc, 'div', { className: 'ss-pguide__line' }, [h(doc, 'div', { className: 'ss-pguide__title', text: pr.title || t('live.noTitle') })].concat(marks))
      ];
      if (live && pr.end > pr.start) {
        const pct = Math.max(0, Math.min(100, (now - pr.start) * 100 / (pr.end - pr.start)));
        const bar = h(doc, 'div', { className: 'ss-pguide__bar' });
        bar.style.width = pct.toFixed(1) + '%';
        text.push(h(doc, 'div', { className: 'ss-pguide__track' }, [bar]));
      }
      if (pr.desc && live) { text.push(h(doc, 'div', { className: 'ss-pguide__desc', text: pr.desc })); }
      const row = h(doc, 'div', { className: 'ss-pguide__prog' + (live ? ' is-live' : '') + (past ? ' is-past' : ''), attrs: { role: 'button', 'data-start': String(pr.start) } }, [
        h(doc, 'div', { className: 'ss-pguide__time', text: clock(pr.start) }),
        h(doc, 'div', { className: 'ss-pguide__text' }, text)
      ]);
      const prog = pr;
      row.addEventListener('click', function () {
        const at = d.now();
        if (prog.start <= at && prog.end > at) { watch(); return; }
        selectProgramme(g, nav, c, prog, at, watch, function () { openProgrammeAi(nav, c, prog); }, paint);
      }, false);
      progs.appendChild(row);
      if (live) { nowRow = row; }
    }
    // The programme on now is brought into view once per channel (not on every minute's repaint).
    if (scrolled !== pos) {
      scrolled = pos;
      const r = nowRow as HTMLElement | null;
      if (r && r.scrollIntoView) { r.scrollIntoView(); }
    }
  }

  prev.addEventListener('click', function () { setPos(pos - 1); }, false);
  next.addEventListener('click', function () { setPos(pos + 1); }, false);
  ai.addEventListener('click', function () { openProgrammeAi(nav, list.length ? channel(pos) : null, nowProg()); }, false);

  function tick(): void {
    timer = null;
    if (!alive) { return; }
    paint();
    if (d.recorded) { d.recorded.refresh().then(function (changed) { if (alive && changed) { paint(); } }); }
    timer = d.setTimer(tick, 60000);
  }

  const root = h(doc, 'div', { className: 'ss-pguide', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, t('guide.title'), function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-pguide__head' }, [prev, name, next, ai]),
    chips,
    progs
  ]);

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      const s = d.epg.status();
      if (s.playlistId !== p.playlistId || s.state === 'none') {
        d.epg.load(p.playlistId).then(function () { if (alive) { paint(); } });
      }
      paint();
    },
    onShow: function () { if (timer === null) { tick(); } },
    onHide: function () { if (timer !== null) { d.clearTimer(timer); timer = null; } },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () {
      alive = false;
      if (timer !== null) { d.clearTimer(timer); timer = null; }
      clear(root);
    }
  };
}
