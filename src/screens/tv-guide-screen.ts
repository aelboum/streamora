// TV guide grid (Stage 7B.2 part 4; design "EPG grid"). Opened from Live TV (Guide/Green key or the
// "TV guide" button) for the channel list shown there.
// Layout: header · info panel (focused programme: channel, title, time, description) · time ruler
// (every 30 min, 2 h 45 visible at 8 px/min) · 6 channel rows: number + name | programme cells.
// A vertical line marks the current time.
// Data: the stored XMLTV guide (EpgService.programmes); for Xtream channels without XMLTV data the
// provider's short EPG is fetched for the rows on screen only (cached by the service). A channel
// without data shows one "No programme information" cell; nothing is invented.
// Remote: ▲▼ channel (keeps the time position), ◀▶ previous / next programme (the window scrolls in
// 30-minute steps, from 2 h back to 24 h ahead), CH▲▼ page of channels, OK watches the channel
// (zapping over this list), Back returns to Live TV.
// AI-08: Red opens AI info for the focused programme. Without colour keys (design rule D6): ▲ on
// the first channel focuses the "AI info" button in the info panel, OK opens it, ▼ returns.
// OK on a programme: on now → watch the channel; upcoming → details with Remind me / Watch
// channel / AI info; ended → catch-up from the start when the channel has it (Xtream archive,
// within its days), otherwise the same details without Remind me. Reminded programmes are marked.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { EpgService } from '../services/epg-service.ts';
import type { Translate } from '../i18n/strings.ts';
import type { Channel, Programme } from '../models/content.ts';
import type { PlayerParams } from './live-tv-screen.ts';
import { clock } from './live-tv-screen.ts';
import { createButtonList } from '../components/button-list.ts';
import { ageBadge } from '../components/age-badge.ts';
import { AI_INFO_SCREEN } from './ai-info-overlay.ts';
import type { AiInfoParams } from './ai-info-overlay.ts';
import { PROGRAMME_SCREEN } from './programme-overlay.ts';
import type { ProgrammeParams } from './programme-overlay.ts';
import type { RecordedIndex } from '../services/recorded.ts';
import { RECORDING_PLAYER } from './recordings-screen.ts';
import type { Scheduler } from '../services/schedule.ts';
import type { ReminderStore } from '../services/reminders.ts';
import type { VodPlayerParams } from './vod-details-screen.ts';
import { clear, h } from '../utils/dom.ts';
import type { LivePreview } from './live-preview.ts';

export interface TvGuideDeps {
  doc: Document;
  t: Translate;
  epg: EpgService;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  /** Programme reminders (absent = no "Remind me"). */
  reminders?: ReminderStore | null;
  /** Scheduled recordings (absent = no "Record"). */
  schedule?: Scheduler | null;
  /** Recorded programmes on the USB drive (absent = none are marked). */
  recorded?: RecordedIndex | null;
  /**
   * 2026-11-30: a full-screen player for the channel the guide was opened on; it keeps playing
   * behind the semi-transparent guide (absent: no video, as before).
   */
  video?: (() => LivePreview) | null;
}

const DAY = 86400000;

/** True when a past programme of this channel can be played as catch-up (Xtream live archive). */
export function catchupAvailable(c: Channel, pr: Programme, now: number): boolean {
  const ref = c.streamRef;
  return ref.kind === 'xtream' && ref.type === 'live' && !c.adult && !!c.catchupDays && c.catchupDays > 0 &&
    pr.end <= now && pr.start >= now - c.catchupDays * DAY && pr.end > pr.start;
}

export const GUIDE_ROWS = 6; // 6 × 104 px under the info panel fits 1080
export const PX_PER_MIN = 8;
export const WINDOW_MIN = 165;
const STEP_MS = 30 * 60000;
const PAST_MS = 2 * 3600000;
const FUTURE_MS = 24 * 3600000;
const MIN = 60000;

function floorTo(ms: number, step: number): number { return Math.floor(ms / step) * step; }

export function createTvGuideScreen(d: TvGuideDeps, p: PlayerParams, nav: Router): Screen {
  const t = d.t;
  const idx = p.index;
  const list = p.list;
  let pos = Math.max(0, Math.min(list.length - 1, p.pos));
  let top = Math.max(0, Math.min(pos, list.length - GUIDE_ROWS));
  const start = d.now();
  let t0 = floorTo(start, STEP_MS) - STEP_MS;
  let focusTime = start;
  let alive = true;
  let timer: unknown = null;
  const short: Record<string, Programme[] | null | 'loading'> = {};
  /** D6: the "AI info" button in the info panel has the focus instead of the grid. */
  let aiFocus = false;
  const aiButton = createButtonList(d.doc, [t('aiinfo.button')], true);
  const aiBox = h(d.doc, 'div', { className: 'ss-guide__ai' }, [aiButton.element]);

  const infoChan = h(d.doc, 'div', { className: 'ss-guide__ichan' });
  const infoTitle = h(d.doc, 'div', { className: 'ss-guide__ititle' });
  const infoTime = h(d.doc, 'div', { className: 'ss-guide__itime' });
  const infoDesc = h(d.doc, 'div', { className: 'ss-guide__idesc' });
  const ruler = h(d.doc, 'div', { className: 'ss-guide__ruler' });
  const rowsBox = h(d.doc, 'div', { className: 'ss-guide__rows' });
  const nowLine = h(d.doc, 'div', { className: 'ss-guide__now' });
  const status = h(d.doc, 'div', { className: 'ss-live__status' });

  function channel(i: number): Channel { return idx.channels[list[i]]; }

  function programmes(c: Channel): Programme[] {
    const from = t0 - 6 * 3600000; // long programmes that began earlier still cover the window
    const own = d.epg.programmes(c, from, t0 + WINDOW_MIN * MIN, 60);
    if (own.length) { return own; }
    const s = short[c.id];
    if (s && s !== 'loading') { return s; }
    if (s === undefined && d.epg.status().shortEpg) {
      short[c.id] = 'loading';
      d.epg.shortEpg(c).then(function (l) {
        short[c.id] = l || [];
        if (alive) { paint(); }
      }, function () { short[c.id] = []; });
    }
    return [];
  }

  function at(list2: Programme[], ms: number): number {
    for (let i = 0; i < list2.length; i++) { if (list2[i].start <= ms && list2[i].end > ms) { return i; } }
    return -1;
  }

  function keepVisible(pr: Programme | null): void {
    // Shift the window in 30-minute steps so the focused moment is on screen.
    const lo = floorTo(start, STEP_MS) - PAST_MS;
    const hi = floorTo(start, STEP_MS) + FUTURE_MS;
    const ms = pr ? Math.max(pr.start, Math.min(focusTime, pr.end - 1)) : focusTime;
    while (ms < t0 && t0 > lo) { t0 -= STEP_MS; }
    while (ms >= t0 + (WINDOW_MIN - 15) * MIN && t0 < hi) { t0 += STEP_MS; }
  }

  function recordedFiles(c: Channel, pr: Programme): string[] { return d.recorded ? d.recorded.files(p.playlistId, c.id, pr.start) : []; }
  /** The drive may have been plugged in or out, or a recording ended. */
  function readDrive(): void {
    if (!d.recorded) { return; }
    d.recorded.refresh().then(function (changed) { if (alive && changed) { paint(); } });
  }

  function paint(): void {
    const now = d.now();
    clear(ruler);
    for (let m = 0; m < WINDOW_MIN; m += 30) {
      const mark = h(d.doc, 'div', { className: 'ss-guide__mark', text: clock(t0 + m * MIN) });
      mark.style.left = (m * PX_PER_MIN) + 'px';
      ruler.appendChild(mark);
    }
    clear(rowsBox);
    let focusedProg: Programme | null = null;
    const marked: Record<string, boolean> = {};
    if (d.reminders) {
      const rl = d.reminders.list();
      for (let k = 0; k < rl.length; k++) { if (rl[k].playlistId === p.playlistId) { marked[rl[k].channelId + '@' + rl[k].start] = true; } }
    }
    const taped: Record<string, boolean> = {};
    if (d.schedule) {
      const jl = d.schedule.list();
      for (let k = 0; k < jl.length; k++) { if (jl[k].state === 'set' && jl[k].playlistId === p.playlistId) { taped[jl[k].channelId + '@' + jl[k].start] = true; } }
    }
    for (let r = top; r < list.length && r < top + GUIDE_ROWS; r++) {
      const c = channel(r);
      const progs = programmes(c);
      const track = h(d.doc, 'div', { className: 'ss-guide__track' });
      const fi = r === pos ? at(progs, focusTime) : -2;
      let any = false;
      for (let i = 0; i < progs.length; i++) {
        const pr = progs[i];
        const x0 = Math.max(0, (pr.start - t0) / MIN * PX_PER_MIN);
        const x1 = Math.min(WINDOW_MIN * PX_PER_MIN, (pr.end - t0) / MIN * PX_PER_MIN);
        if (x1 <= x0 + 1) { continue; }
        any = true;
        const f = fi === i && !aiFocus;
        if (fi === i) { focusedProg = pr; }
        const live = pr.start <= now && pr.end > now;
        const cell = h(d.doc, 'div', { className: 'ss-guide__cell' + (f ? ' is-focused' : '') + (live ? ' is-live' : '') + (pr.end <= now ? ' is-past' : '') +
          (marked[c.id + '@' + pr.start] ? ' is-reminded' : '') + (taped[c.id + '@' + pr.start] ? ' is-taped' : '') + (pr.end <= now && catchupAvailable(c, pr, now) ? ' is-catchup' : '') + (recordedFiles(c, pr).length ? ' is-recorded' : '') }, [
          h(d.doc, 'div', { className: 'ss-guide__ptitle', text: pr.title }),
          h(d.doc, 'div', { className: 'ss-guide__ptime', text: clock(pr.start) + ' – ' + clock(pr.end) })
        ]);
        if (marked[c.id + '@' + pr.start]) { cell.appendChild(h(d.doc, 'div', { className: 'ss-guide__bell' })); }
        if (taped[c.id + '@' + pr.start]) { cell.appendChild(h(d.doc, 'div', { className: 'ss-guide__rec' })); }
        cell.style.left = Math.round(x0) + 'px';
        cell.style.width = Math.max(4, Math.round(x1 - x0) - 6) + 'px';
        track.appendChild(cell);
      }
      if (!any) {
        const loading = short[c.id] === 'loading';
        const cell = h(d.doc, 'div', { className: 'ss-guide__cell ss-guide__cell--empty' + (r === pos && !aiFocus ? ' is-focused' : ''), text: loading ? t('guide.loading') : t('guide.noInfo') });
        cell.style.left = '0px';
        cell.style.width = (WINDOW_MIN * PX_PER_MIN - 6) + 'px';
        track.appendChild(cell);
      }
      rowsBox.appendChild(h(d.doc, 'div', { className: 'ss-guide__row' + (r === pos ? ' is-current' : ''), attrs: { 'data-ch': c.id } }, [
        h(d.doc, 'div', { className: 'ss-guide__chan' }, [
          h(d.doc, 'div', { className: 'ss-guide__num', text: c.num ? String(c.num) : '' }),
          h(d.doc, 'div', { className: 'ss-guide__name', text: c.name })
        ]),
        track
      ]));
    }
    const nx = (now - t0) / MIN * PX_PER_MIN;
    nowLine.style.left = Math.round(nx) + 'px';
    nowLine.style.visibility = nx >= 0 && nx <= WINDOW_MIN * PX_PER_MIN ? 'visible' : 'hidden';
    const fc = list.length ? channel(pos) : null;
    infoChan.textContent = fc ? (fc.num ? fc.num + '  ' : '') + fc.name : '';
    infoTitle.textContent = focusedProg ? focusedProg.title : t('guide.noInfo');
    infoTime.textContent = focusedProg ? clock(focusedProg.start) + ' – ' + clock(focusedProg.end) + (focusedProg.start <= now && focusedProg.end > now ? ' · ' + t('guide.now') : '') : '';
    const age = focusedProg ? ageBadge(d.doc, focusedProg.rating) : null;
    if (age) { infoTime.appendChild(age); }
    infoDesc.textContent = focusedProg && focusedProg.desc ? focusedProg.desc : '';
    status.textContent = t('guide.day', { d: dayLabel(t0) });
    aiButton.setFocused(0, aiFocus);
  }

  function watch(): void {
    const pp: PlayerParams = { playlistId: p.playlistId, index: idx, list: list, pos: pos };
    nav.push('player', pp as unknown as Record<string, unknown>);
  }

  /** K: the programme title without repeats / episode marks ("Film (R)", "Serie S2 E5"). */
  function searchTitle(title: string): string {
    return String(title || '').replace(/\s*\((?:R|H|herh\.?|rerun|repeat|new|nieuw)\)\s*$/i, '')
      .replace(/\s+(?:S\d{1,2}\s*E\d{1,3}|\d{1,2}x\d{1,3})\b.*$/i, '').replace(/^\s+|\s+$/g, '').substring(0, 40);
  }

  /** OK on a programme that is not on now: catch-up, or the details dialog. */
  function selectProgramme(c: Channel, pr: Programme, now: number): void {
    const ref = c.streamRef;
    const taped = recordedFiles(c, pr);
    if (taped.length && pr.end <= now && nav.isRegistered(RECORDING_PLAYER)) {
      nav.push(RECORDING_PLAYER, { name: taped[0], title: c.name + ' · ' + pr.title });
      return;
    }
    if (catchupAvailable(c, pr, now) && ref.kind === 'xtream' && nav.isRegistered('vod-player')) {
      const vp: VodPlayerParams = {
        playlistId: p.playlistId, title: c.name + ' · ' + pr.title,
        ref: { kind: 'xtream', type: 'live', id: ref.id, shift: { start: pr.start, durMin: Math.ceil((pr.end - pr.start) / 60000) } }
      };
      nav.push('vod-player', vp as unknown as Record<string, unknown>);
      return;
    }
    const upcoming = pr.start > now;
    const rem = d.reminders;
    const sch = d.schedule;
    const pid = p.playlistId;
    const params: ProgrammeParams = {
      channel: c.name, title: pr.title, start: pr.start, end: pr.end, desc: pr.desc || '', rating: pr.rating || '', state: upcoming ? 'upcoming' : 'ended',
      reminded: upcoming && rem ? rem.has(pid, c.id, pr.start) : false,
      toggleReminder: upcoming && rem && !c.adult ? function () {
        if (rem.has(pid, c.id, pr.start)) { rem.remove(pid, c.id, pr.start); paint(); return false; }
        const ok = rem.add({ playlistId: pid, channelId: c.id, channel: c.name, title: pr.title, start: pr.start, end: pr.end });
        paint();
        return ok ? true : null;
      } : undefined,
      recorded: upcoming && sch ? sch.has(pid, c.id, pr.start) : false,
      toggleRecord: upcoming && sch && !c.adult && ref.kind === 'xtream' ? function () {
        if (sch.has(pid, c.id, pr.start)) { sch.remove(pid, c.id, pr.start); paint(); return false; }
        const r = sch.add(pid, c, pr.title, pr.start, pr.end);
        paint();
        return r === 'ok' ? true : 'prog.recordNo.' + r;
      } : undefined,
      watch: watch,
      ai: openAi,
      search: !upcoming && nav.isRegistered('search') ? function () {
        nav.push('search', { query: searchTitle(pr.title) });
      } : undefined
    };
    nav.openOverlay(PROGRAMME_SCREEN, params as unknown as Record<string, unknown>);
  }

  /** AI-08: AI info for the focused programme (an empty title shows "nothing to ask about"). */
  function openAi(): void {
    const c = list.length ? channel(pos) : null;
    const pr = currentProg();
    const ap: AiInfoParams = { channel: c ? c.name : '', title: pr ? pr.title : '', start: pr ? pr.start : 0, end: pr ? pr.end : 0, desc: pr && pr.desc ? pr.desc : '' };
    nav.openOverlay(AI_INFO_SCREEN, ap as unknown as Record<string, unknown>);
  }

  function dayLabel(ms: number): string {
    const a = new Date(ms);
    const b = new Date(start);
    if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()) { return t('guide.today'); }
    return t('day.' + a.getDay()) + ' ' + a.getDate() + ' ' + t('month.' + a.getMonth());
  }

  function currentProg(): Programme | null {
    if (!list.length) { return null; }
    const progs = programmes(channel(pos));
    const i = at(progs, focusTime);
    return i >= 0 ? progs[i] : null;
  }

  function moveTime(dir: number): void {
    const progs = list.length ? programmes(channel(pos)) : [];
    const i = at(progs, focusTime);
    if (i >= 0) {
      const target = dir > 0 ? progs[i].end : progs[i].start - 1;
      const j = at(progs, target);
      focusTime = j >= 0 ? progs[j].start : target; // a gap: the moment right after / before
    } else {
      focusTime += dir * STEP_MS;
    }
    const lo = floorTo(start, STEP_MS) - PAST_MS;
    const hi = floorTo(start, STEP_MS) + FUTURE_MS;
    focusTime = Math.max(lo, Math.min(hi, focusTime));
    keepVisible(currentProg());
  }

  function tick(): void {
    timer = null;
    if (!alive) { return; }
    paint();
    readDrive();
    timer = d.setTimer(tick, 60000);
  }

  // 2026-11-30: the channel the guide was opened on plays full screen behind the guide.
  const video = d.video ? d.video() : null;
  const playPos = pos;
  function startVideo(): void {
    if (!video || !list.length) { return; }
    const ch = idx.channels[list[playPos]];
    if (ch) { video.show(ch, !ch.adult); }
  }

  return {
    mount: function (layer: HostLayer) {
      const grid = h(d.doc, 'div', { className: 'ss-guide__grid' }, [rowsBox, nowLine]);
      if (video) {
        (layer.element as HTMLElement).appendChild(video.ground);
        (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-guide__video' }, [video.slot]));
      }
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-live ss-guide' + (video ? ' ss-guide--video' : '') }, [
        h(d.doc, 'div', { className: 'ss-live__header' }, [h(d.doc, 'div', { className: 'ss-live__title', text: t('guide.title') }), status]),
        h(d.doc, 'div', { className: 'ss-guide__info' }, [aiBox, infoChan, infoTitle, infoTime, infoDesc]),
        h(d.doc, 'div', { className: 'ss-guide__head' }, [h(d.doc, 'div', { className: 'ss-guide__corner' }), ruler]),
        grid,
        h(d.doc, 'div', { className: 'ss-guide__hint', text: t('guide.hint') })
      ]));
      const s = d.epg.status();
      if (s.playlistId !== p.playlistId || s.state === 'none') {
        d.epg.load(p.playlistId).then(function () { if (alive) { paint(); } });
      }
      paint();
      // The video starts in onShow: the router mounts a new screen before hiding the previous one,
      // whose preview would otherwise stop the TV's single decoder right after this one started it.
    },
    onShow: function () { if (timer === null) { tick(); } startVideo(); },
    onHide: function () {
      if (timer !== null) { d.clearTimer(timer); timer = null; }
      // The player / another screen takes the decoder.
      if (video) { video.stop(); }
    },
    onKey: function (e: RemoteKeyEvent) {
      if (!list.length) { return false; }
      if (e.key === 'red') {
        openAi();
        return true;
      }
      if (aiFocus) {
        if (e.key === 'ok') { openAi(); return true; }
        if (e.key === 'down') { aiFocus = false; paint(); return true; }
        return e.key === 'up' || e.key === 'left' || e.key === 'right';
      }
      if (e.key === 'up' && pos === 0) {
        aiFocus = true;
        paint();
        return true;
      }
      if (e.key === 'up' || e.key === 'down' || e.key === 'chUp' || e.key === 'chDown') {
        const step = e.key === 'up' ? -1 : e.key === 'down' ? 1 : e.key === 'chUp' ? -GUIDE_ROWS : GUIDE_ROWS;
        pos = Math.max(0, Math.min(list.length - 1, pos + step));
        if (pos < top) { top = pos; }
        if (pos >= top + GUIDE_ROWS) { top = pos - GUIDE_ROWS + 1; }
      } else if (e.key === 'left' || e.key === 'right') {
        moveTime(e.key === 'left' ? -1 : 1);
      } else if (e.key === 'ok') {
        const pr = currentProg();
        const now = d.now();
        if (pr && (pr.start > now || pr.end <= now)) {
          selectProgramme(channel(pos), pr, now);
        } else {
          watch();
        }
        return true;
      } else {
        return false;
      }
      paint();
      return true;
    },
    onBack: function () { return false; },
    destroy: function () {
      alive = false;
      if (timer !== null) { d.clearTimer(timer); timer = null; }
      if (video) { video.destroy(); }
    }
  };
}
