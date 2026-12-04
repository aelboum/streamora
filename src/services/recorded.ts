// Which programmes of the TV guide have been recorded: KV `rec.done` keeps programme → files. A programme counts
// only while one of its files is on the connected USB drive (asked with refresh(); deleting a file is enough).
import type { KeyValueStore } from '../storage/kv-store.ts';
import type { RecordDrive } from '../app/platform/platform.ts';

export const KV_RECORDED = 'rec.done';
export const MAX_RECORDED = 100;
/** The guide may move a programme a little after it was recorded. */
const SAME_MS = 5 * 60000;

export interface RecordedProgramme {
  playlistId: string;
  channelId: string;
  title: string;
  start: number;
  files: string[];
}

export interface RecordedIndex {
  add(r: RecordedProgramme): void;
  /** Reads the drive; true = another answer than before. */
  refresh(): Promise<boolean>;
  /** Files of this programme on the connected drive, in order. */
  files(playlistId: string, channelId: string, start: number): string[];
}

function isList(x: unknown): x is RecordedProgramme[] {
  if (Object.prototype.toString.call(x) !== '[object Array]') { return false; }
  const a = x as RecordedProgramme[];
  for (let i = 0; i < a.length; i++) {
    const r = a[i];
    if (!r || typeof r.playlistId !== 'string' || typeof r.channelId !== 'string' || typeof r.title !== 'string' || typeof r.start !== 'number' ||
      Object.prototype.toString.call(r.files) !== '[object Array]') { return false; }
  }
  return true;
}

export function createRecordedIndex(kv: KeyValueStore, drive: RecordDrive): RecordedIndex {
  let there: Record<string, boolean> = {};
  let sig = '';
  function read(): RecordedProgramme[] { return kv.get<RecordedProgramme[]>(KV_RECORDED, isList, []); }
  function find(l: RecordedProgramme[], p: string, c: string, s: number): RecordedProgramme | null {
    let best: RecordedProgramme | null = null;
    for (let i = 0; i < l.length; i++) {
      const r = l[i];
      const off = Math.abs(r.start - s);
      if (r.playlistId === p && r.channelId === c && off <= SAME_MS && (!best || off < Math.abs(best.start - s))) { best = r; }
    }
    return best;
  }
  function names(l: string[]): boolean {
    const n = l.slice().sort().join('|');
    const changed = n !== sig;
    sig = n;
    there = {};
    for (let i = 0; i < l.length; i++) { there[l[i]] = true; }
    return changed;
  }
  return {
    add: function (r) {
      const l = read();
      const old = find(l, r.playlistId, r.channelId, r.start);
      if (old && old.start === r.start) { old.files = old.files.concat(r.files); } else { l.push(r); }
      kv.set(KV_RECORDED, l.slice(-MAX_RECORDED));
      for (let i = 0; i < r.files.length; i++) { there[r.files[i]] = true; }
    },
    refresh: function () {
      return drive.check().then(function (c): Promise<boolean> | boolean {
        if (c !== 'ready') { return names([]); }
        return drive.list().then(function (f) { return names(f.map(function (x) { return x.name; })); });
      }).then(undefined, function () { return names([]); });
    },
    files: function (p, c, s) {
      const r = find(read(), p, c, s);
      return r ? r.files.filter(function (f) { return there[f] === true; }) : [];
    }
  };
}
