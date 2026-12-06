// The Live TV groups and channel lists (multi-device Android, D10): shared by the TV Live TV screen
// (live-tv-screen.ts) and the phone Live TV (phone/phone-live-screen.ts). Moved unchanged from the
// TV screen. Lists are index arrays into the channel index: channels are never copied.
import type { ChannelIndex } from '../content/channel-index.ts';
import type { UserLists } from '../services/user-lists.ts';
import type { Parental } from '../services/parental.ts';
import type { Translate } from '../i18n/strings.ts';
import type { CategoryPrefs } from '../content/category-prefs.ts';
import { arrange } from '../content/category-prefs.ts';
import { isLocked } from './parental-gate.ts';

export type CatKind = 'search' | 'fav' | 'recent' | 'all' | 'manage' | 'cat';
export interface CatItem { kind: CatKind; id: string; name: string; count: number; adult?: boolean }

export interface LiveCategoryInput {
  idx: ChannelIndex;
  t: Translate;
  lists: UserLists;
  pid: string;
  /** The user's category order and hidden categories (Stage 14). */
  prefs: CategoryPrefs;
  /** Results of the current search (the Search entry shows the count). */
  searchCount: number;
  /** "Manage categories" is offered (TV only). */
  manage: boolean;
}

/** Search, Favourites, Recently watched, All channels, (Manage), then the non-empty categories. */
export function liveCategories(i: LiveCategoryInput): CatItem[] {
  const idx = i.idx;
  const t = i.t;
  const out: CatItem[] = [
    { kind: 'search', id: '', name: t('live.search'), count: i.searchCount },
    { kind: 'fav', id: '', name: t('live.favourites'), count: idx.resolve(i.lists.favourites(i.pid)).length },
    { kind: 'recent', id: '', name: t('live.recent'), count: idx.resolve(i.lists.recent(i.pid)).length },
    { kind: 'all', id: '', name: t('live.all'), count: idx.channels.length }
  ];
  if (i.manage) { out.push({ kind: 'manage', id: '', name: t('cat.manage'), count: 0 }); }
  // Stage 14: the user's order without the hidden categories (index list; channels untouched).
  const order = arrange(idx.categories, i.prefs);
  for (let k = 0; k < order.length; k++) {
    const c = idx.categories[order[k]];
    if (c.count > 0) {
      out.push({ kind: 'cat', id: c.id, name: c.name || t('live.uncategorised'), count: c.count, adult: c.adult });
    }
  }
  return out;
}

/** The channels (indexes) of a group; adult ones are left out while the parental lock is on. */
export function liveListFor(idx: ChannelIndex, c: CatItem, lists: UserLists, pid: string, parental: Parental | null | undefined, searchResults: number[]): number[] {
  if (c.kind === 'manage') {
    return [];
  }
  if (c.kind === 'cat') {
    // A locked adult category shows nothing until the PIN is entered (OK on the category).
    return isLocked(parental, !!c.adult) ? [] : idx.byCategory(c.id);
  }
  const raw = c.kind === 'search' ? searchResults : c.kind === 'fav' ? idx.resolve(lists.favourites(pid))
    : c.kind === 'recent' ? idx.resolve(lists.recent(pid)) : idx.all();
  if (!isLocked(parental, true)) {
    return raw;
  }
  // Locked: adult channels are left out of the mixed lists (All, Favourites, Recent, Search).
  const out: number[] = [];
  for (let k = 0; k < raw.length; k++) { if (!idx.channels[raw[k]].adult) { out.push(raw[k]); } }
  return out;
}
