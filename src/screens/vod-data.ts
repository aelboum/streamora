// The Movies / Series groups (multi-device Android, D10): shared by the TV browse screen
// (vod-browse-screen.ts) and the phone browse screen (phone/phone-vod-screen.ts). Moved unchanged
// from the TV screen. Titles are never copied: groups are counts and ids over the stored index.
import type { Translate } from '../i18n/strings.ts';
import type { Category } from '../models/content.ts';
import type { CategoryPrefs } from '../content/category-prefs.ts';
import { arrange } from '../content/category-prefs.ts';

export type VodCatKind = 'search' | 'find' | 'update' | 'all' | 'mylist' | 'manage' | 'sort' | 'cat';
export interface VodCatItem { kind: VodCatKind; id: string; name: string; count: number; adult?: boolean }

export interface VodCategoryInput {
  /** The stored index: total titles and the provider's categories. */
  view: { total: number; categories: Category[] };
  t: Translate;
  movies: boolean;
  /** Results of the current search. */
  searchCount: number;
  /** Titles in My List; null = no My List. */
  myListCount: number | null;
  /** "Manage categories" is offered (TV only). */
  manage: boolean;
  prefs: CategoryPrefs;
}

/** Search, Find, Update, All, (My List), (Manage), then the non-empty categories in the user's order. */
export function vodCategories(i: VodCategoryInput): VodCatItem[] {
  const t = i.t;
  const out: VodCatItem[] = [
    { kind: 'search', id: '', name: t('vod.search'), count: i.searchCount },
    { kind: 'find', id: '', name: t('vod.find'), count: 0 },
    { kind: 'update', id: '', name: t('vod.update'), count: 0 },
    { kind: 'all', id: '', name: i.movies ? t('vod.allMovies') : t('vod.allSeries'), count: i.view.total }
  ];
  // Stage 11: My List after All (the sort order is a button above the grid, see sortBtn).
  if (i.myListCount !== null) { out.push({ kind: 'mylist', id: '', name: t('vod.myList'), count: i.myListCount }); }
  if (i.manage) { out.push({ kind: 'manage', id: '', name: t('cat.manage'), count: 0 }); }
  const cs = i.view.categories;
  // Stage 14: the user's order without the hidden categories (index list; titles untouched).
  const order = arrange(cs, i.prefs);
  for (let j = 0; j < order.length; j++) {
    const k = order[j];
    if (cs[k].count > 0) {
      out.push({ kind: 'cat', id: cs[k].id, name: cs[k].name || t('vod.uncategorised'), count: cs[k].count, adult: cs[k].adult });
    }
  }
  return out;
}
