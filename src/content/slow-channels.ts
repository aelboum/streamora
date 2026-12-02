// Live channels that kept rebuffering (owner "bouw 1+2+3", 2026-12-02; measured on the TV): they open with
// a larger buffer for 7 days, so playback pauses a few times instead of stopping and starting all the time.
//   KV "slowch.<playlistId>": { channelId: time marked } (ids only)
import type { KeyValueStore } from '../storage/kv-store.ts';
import { isPlaylistId } from '../models/content.ts';

export const SLOW_DAYS_MS = 7 * 86400000;
export const MAX_SLOW = 50;

export interface SlowChannels {
  has(channelId: string): boolean;
  mark(channelId: string): void;
  clear(channelId: string): void;
}

export interface SlowChannelStore { of(playlistId: string): SlowChannels }

export function slowKey(playlistId: string): string { return 'slowch.' + playlistId; }

type Marks = Record<string, number>;
const own = Object.prototype.hasOwnProperty;

function isMarks(x: unknown): x is Marks {
  if (!x || typeof x !== 'object' || Array.isArray(x)) { return false; }
  for (const k in x) { if (own.call(x, k) && typeof (x as Marks)[k] !== 'number') { return false; } }
  return true;
}

export function createSlowChannelStore(kv: KeyValueStore, now: () => number): SlowChannelStore {
  return {
    of: function (pid) {
      const key = isPlaylistId(pid) ? slowKey(pid) : '';
      function read(): Marks {
        const all = key ? kv.get<Marks>(key, isMarks, {}) : {};
        const out: Marks = {};
        // A clock that went back must not keep a mark for ever.
        for (const k in all) { if (own.call(all, k) && Math.abs(now() - all[k]) < SLOW_DAYS_MS) { out[k] = all[k]; } }
        return out;
      }
      return {
        has: function (id) { return own.call(read(), id); },
        mark: function (id) {
          if (!key || !id || id.length > 80) { return; }
          const m = read();
          m[id] = now();
          const ids = Object.keys(m).sort(function (a, b) { return m[b] - m[a]; });
          for (let i = MAX_SLOW; i < ids.length; i++) { delete m[ids[i]]; }
          kv.set(key, m);
        },
        clear: function (id) {
          const m = read();
          if (!key || !own.call(m, id)) { return; }
          delete m[id];
          if (Object.keys(m).length) { kv.set(key, m); } else { kv.remove(key); }
        }
      };
    }
  };
}
