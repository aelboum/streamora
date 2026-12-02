// Where the viewer was in Live TV (group and channel), per playlist, so the screen opens there again,
// also after a restart of the app (owner, 2026-12-02).
//   KV "liveplace.<playlistId>": { kind, id, channelId } (ids only, never names)
// The caller never stores an adult category or channel.
import type { KeyValueStore } from '../storage/kv-store.ts';
import { isPlaylistId } from '../models/content.ts';

export interface LivePlace {
  kind: 'fav' | 'recent' | 'all' | 'cat';
  /** Category id for 'cat', else ''. */
  id: string;
  /** '' = the top of the list. */
  channelId: string;
}

export interface LivePlaceStore {
  get(playlistId: string): LivePlace | null;
  set(playlistId: string, p: LivePlace): void;
}

export function livePlaceKey(playlistId: string): string { return 'liveplace.' + playlistId; }

function isPlace(x: unknown): x is LivePlace | null {
  const p = x as LivePlace;
  return !!p && typeof p === 'object' && (p.kind === 'fav' || p.kind === 'recent' || p.kind === 'all' || p.kind === 'cat')
    && typeof p.id === 'string' && p.id.length <= 80 && typeof p.channelId === 'string' && p.channelId.length <= 80;
}

export function createLivePlaceStore(kv: KeyValueStore): LivePlaceStore {
  return {
    get: function (pid) { return isPlaylistId(pid) ? kv.get<LivePlace | null>(livePlaceKey(pid), isPlace, null) : null; },
    set: function (pid, p) {
      if (!isPlaylistId(pid)) { return; }
      const was = kv.get<LivePlace | null>(livePlaceKey(pid), isPlace, null);
      if (was && was.kind === p.kind && was.id === p.id && was.channelId === p.channelId) { return; }
      kv.set(livePlaceKey(pid), { kind: p.kind, id: p.id, channelId: p.channelId });
    }
  };
}
