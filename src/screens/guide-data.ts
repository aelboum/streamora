// TV guide data (multi-device Android, D10): shared by the TV guide grid (tv-guide-screen.ts) and
// the phone channel schedule (phone/phone-guide-screen.ts). Moved unchanged from the TV screen: the
// programmes of a channel (stored XMLTV, else the provider's short EPG, fetched once per channel),
// reminder / recording / recorded marks, catch-up, and what selecting a programme does.
import type { Router } from '../navigation/router.ts';
import type { EpgService } from '../services/epg-service.ts';
import type { Translate } from '../i18n/strings.ts';
import type { Channel, Programme } from '../models/content.ts';
import type { RecordedIndex } from '../services/recorded.ts';
import { RECORDING_PLAYER } from './recordings-screen.ts';
import type { Scheduler } from '../services/schedule.ts';
import type { ReminderStore } from '../services/reminders.ts';
import type { VodPlayerParams } from './vod-details-screen.ts';
import { AI_INFO_SCREEN } from './ai-info-overlay.ts';
import type { AiInfoParams } from './ai-info-overlay.ts';
import { PROGRAMME_SCREEN } from './programme-overlay.ts';
import type { ProgrammeParams } from './programme-overlay.ts';

const DAY = 86400000;

/** True when a past programme of this channel can be played as catch-up (Xtream live archive). */
export function catchupAvailable(c: Channel, pr: Programme, now: number): boolean {
  const ref = c.streamRef;
  return ref.kind === 'xtream' && ref.type === 'live' && !c.adult && !!c.catchupDays && c.catchupDays > 0 &&
    pr.end <= now && pr.start >= now - c.catchupDays * DAY && pr.end > pr.start;
}

export interface GuideContext {
  t: Translate;
  epg: EpgService;
  playlistId: string;
  reminders?: ReminderStore | null;
  schedule?: Scheduler | null;
  recorded?: RecordedIndex | null;
}

/** The provider's short EPG per channel id: the list, null / [] for none, or still loading. */
export type ShortEpgCache = Record<string, Programme[] | null | 'loading'>;

/**
 * The channel's programmes from `from` to `to` (stored guide); without stored data the provider's
 * short EPG is fetched once (cached in `short`) and `loaded` runs when it arrives.
 */
export function guideProgrammes(g: GuideContext, short: ShortEpgCache, c: Channel, from: number, to: number, loaded: () => void): Programme[] {
  const own = g.epg.programmes(c, from, to, 60);
  if (own.length) { return own; }
  const s = short[c.id];
  if (s && s !== 'loading') { return s; }
  if (s === undefined && g.epg.status().shortEpg) {
    short[c.id] = 'loading';
    g.epg.shortEpg(c).then(function (l) {
      short[c.id] = l || [];
      loaded();
    }, function () { short[c.id] = []; });
  }
  return [];
}

/** Index of the programme running at `ms`, or −1. */
export function programmeAt(list: Programme[], ms: number): number {
  for (let i = 0; i < list.length; i++) { if (list[i].start <= ms && list[i].end > ms) { return i; } }
  return -1;
}

/** Programmes with a reminder ("channelId@start"). */
export function reminderMarks(g: GuideContext): Record<string, boolean> {
  const marked: Record<string, boolean> = {};
  if (g.reminders) {
    const rl = g.reminders.list();
    for (let k = 0; k < rl.length; k++) { if (rl[k].playlistId === g.playlistId) { marked[rl[k].channelId + '@' + rl[k].start] = true; } }
  }
  return marked;
}

/** Programmes set to record ("channelId@start"). */
export function recordMarks(g: GuideContext): Record<string, boolean> {
  const taped: Record<string, boolean> = {};
  if (g.schedule) {
    const jl = g.schedule.list();
    for (let k = 0; k < jl.length; k++) { if (jl[k].state === 'set' && jl[k].playlistId === g.playlistId) { taped[jl[k].channelId + '@' + jl[k].start] = true; } }
  }
  return taped;
}

/** Recorded files of a programme on the USB drive. */
export function recordedFiles(g: GuideContext, c: Channel, pr: Programme): string[] {
  return g.recorded ? g.recorded.files(g.playlistId, c.id, pr.start) : [];
}

/** K: the programme title without repeats / episode marks ("Film (R)", "Serie S2 E5"). */
export function searchTitle(title: string): string {
  return String(title || '').replace(/\s*\((?:R|H|herh\.?|rerun|repeat|new|nieuw)\)\s*$/i, '')
    .replace(/\s+(?:S\d{1,2}\s*E\d{1,3}|\d{1,2}x\d{1,3})\b.*$/i, '').replace(/^\s+|\s+$/g, '').substring(0, 40);
}

/** "Today", else "Tue 2 Dec": the day of `ms` seen from `today`. */
export function dayLabel(t: Translate, ms: number, today: number): string {
  const a = new Date(ms);
  const b = new Date(today);
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()) { return t('guide.today'); }
  return t('day.' + a.getDay()) + ' ' + a.getDate() + ' ' + t('month.' + a.getMonth());
}

/** AI-08: AI info about a programme (an empty title shows "nothing to ask about"). */
export function openProgrammeAi(nav: Router, c: Channel | null, pr: Programme | null): void {
  const ap: AiInfoParams = { channel: c ? c.name : '', title: pr ? pr.title : '', start: pr ? pr.start : 0, end: pr ? pr.end : 0, desc: pr && pr.desc ? pr.desc : '' };
  nav.openOverlay(AI_INFO_SCREEN, ap as unknown as Record<string, unknown>);
}

/**
 * A programme that is not on now: its recording, catch-up, or the details dialog (Remind me /
 * Record / Watch channel / AI info / Search). `repaint` runs after a mark changed.
 */
export function selectProgramme(g: GuideContext, nav: Router, c: Channel, pr: Programme, now: number, watch: () => void, ai: () => void, repaint: () => void): void {
  const ref = c.streamRef;
  const taped = recordedFiles(g, c, pr);
  if (taped.length && pr.end <= now && nav.isRegistered(RECORDING_PLAYER)) {
    nav.push(RECORDING_PLAYER, { name: taped[0], title: c.name + ' · ' + pr.title });
    return;
  }
  if (catchupAvailable(c, pr, now) && ref.kind === 'xtream' && nav.isRegistered('vod-player')) {
    const vp: VodPlayerParams = {
      playlistId: g.playlistId, title: c.name + ' · ' + pr.title,
      ref: { kind: 'xtream', type: 'live', id: ref.id, shift: { start: pr.start, durMin: Math.ceil((pr.end - pr.start) / 60000) } }
    };
    nav.push('vod-player', vp as unknown as Record<string, unknown>);
    return;
  }
  const upcoming = pr.start > now;
  const rem = g.reminders;
  const sch = g.schedule;
  const pid = g.playlistId;
  const params: ProgrammeParams = {
    channel: c.name, title: pr.title, start: pr.start, end: pr.end, desc: pr.desc || '', rating: pr.rating || '', state: upcoming ? 'upcoming' : 'ended',
    reminded: upcoming && rem ? rem.has(pid, c.id, pr.start) : false,
    toggleReminder: upcoming && rem && !c.adult ? function () {
      if (rem.has(pid, c.id, pr.start)) { rem.remove(pid, c.id, pr.start); repaint(); return false; }
      const ok = rem.add({ playlistId: pid, channelId: c.id, channel: c.name, title: pr.title, start: pr.start, end: pr.end });
      repaint();
      return ok ? true : null;
    } : undefined,
    recorded: upcoming && sch ? sch.has(pid, c.id, pr.start) : false,
    toggleRecord: upcoming && sch && !c.adult && ref.kind === 'xtream' ? function () {
      if (sch.has(pid, c.id, pr.start)) { sch.remove(pid, c.id, pr.start); repaint(); return false; }
      const r = sch.add(pid, c, pr.title, pr.start, pr.end);
      repaint();
      return r === 'ok' ? true : 'prog.recordNo.' + r;
    } : undefined,
    watch: watch,
    ai: ai,
    search: !upcoming && nav.isRegistered('search') ? function () {
      nav.push('search', { query: searchTitle(pr.title) });
    } : undefined
  };
  nav.openOverlay(PROGRAMME_SCREEN, params as unknown as Record<string, unknown>);
}
