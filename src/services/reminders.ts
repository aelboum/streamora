// Programme reminders (TV guide "Remind me"). Stored in KV `epg.reminders`:
//   [{ playlistId, channelId, channel, title, start, end }]   start / end in ms (UTC)
// At most MAX_REMINDERS; reminders whose programme has ended are dropped. due() returns the
// reminders whose start time has come (from 1 minute before), each only once: it is removed
// when returned. The app checks while it runs; there is no system alarm, so a reminder only
// appears while EliteStream is open (said in the guide's confirmation text).
import type { KeyValueStore } from '../storage/kv-store.ts';

export const KV_REMINDERS = 'epg.reminders';
export const MAX_REMINDERS = 50;
/** A reminder fires this long before the start. */
export const EARLY_MS = 60000;

export interface Reminder {
  playlistId: string;
  channelId: string;
  channel: string;
  title: string;
  start: number;
  end: number;
}

export interface ReminderStore {
  list(): Reminder[];
  has(playlistId: string, channelId: string, start: number): boolean;
  /** False when the programme has started already or the list is full. */
  add(r: Reminder): boolean;
  remove(playlistId: string, channelId: string, start: number): void;
  /** Reminders whose time has come; each is returned once and then removed. */
  due(): Reminder[];
}

function isReminder(x: unknown): x is Reminder {
  const r = x as Reminder;
  return !!r && typeof r === 'object' && typeof r.playlistId === 'string' && typeof r.channelId === 'string' &&
    typeof r.channel === 'string' && typeof r.title === 'string' && typeof r.start === 'number' && typeof r.end === 'number';
}

function isList(x: unknown): x is Reminder[] {
  if (Object.prototype.toString.call(x) !== '[object Array]') { return false; }
  const a = x as unknown[];
  for (let i = 0; i < a.length; i++) { if (!isReminder(a[i])) { return false; } }
  return true;
}

export function createReminderStore(kv: KeyValueStore, now: () => number): ReminderStore {
  function stored(): Reminder[] { return kv.get<Reminder[]>(KV_REMINDERS, isList, []); }
  function read(): Reminder[] {
    const all = stored();
    const t = now();
    const out: Reminder[] = [];
    for (let i = 0; i < all.length; i++) { if (all[i].end > t) { out.push(all[i]); } }
    return out;
  }
  function write(l: Reminder[]): void { kv.set(KV_REMINDERS, l); }
  function same(r: Reminder, p: string, c: string, s: number): boolean { return r.playlistId === p && r.channelId === c && r.start === s; }

  return {
    list: read,
    has: function (p, c, s) {
      const l = read();
      for (let i = 0; i < l.length; i++) { if (same(l[i], p, c, s)) { return true; } }
      return false;
    },
    add: function (r) {
      const l = read();
      for (let i = 0; i < l.length; i++) { if (same(l[i], r.playlistId, r.channelId, r.start)) { return true; } }
      if (r.start <= now() || l.length >= MAX_REMINDERS) { return false; }
      l.push({ playlistId: r.playlistId, channelId: r.channelId, channel: r.channel.substring(0, 120), title: r.title.substring(0, 200), start: r.start, end: r.end });
      l.sort(function (a, b) { return a.start - b.start; });
      write(l);
      return true;
    },
    remove: function (p, c, s) {
      const l = read();
      const out: Reminder[] = [];
      for (let i = 0; i < l.length; i++) { if (!same(l[i], p, c, s)) { out.push(l[i]); } }
      write(out);
    },
    due: function () {
      const all = stored();
      const l = read();
      const t = now();
      const due: Reminder[] = [];
      const keep: Reminder[] = [];
      for (let i = 0; i < l.length; i++) { if (l[i].start - EARLY_MS <= t) { due.push(l[i]); } else { keep.push(l[i]); } }
      if (due.length || keep.length !== all.length) { write(keep); }
      return due;
    }
  };
}
