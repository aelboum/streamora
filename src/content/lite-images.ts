// EliteStream Lite (owner 2026-12-08): a separate build for weak Android boxes (low-RAM, software
// drawing). A trace on a Bouygues Bbox 4K showed image decoding as the second cost after painting:
// providers often link posters at full size (TMDB "original"). Lite asks TMDB for a small size
// instead; other addresses are used as they are. The normal builds never change an address.

/** True only in the Lite bundle (scripts/build.mjs --lite); false in the other builds and in tests. */
export const LITE: boolean = typeof __SS_LITE__ !== 'undefined' && __SS_LITE__;

const TMDB = /^(https?:\/\/image\.tmdb\.org\/t\/p\/)(original|w(\d+))(\/[^?#]+)$/;

/** The TMDB address at `width` pixels when the linked one is larger; any other address unchanged. */
export function smallImage(url: string, width: number): string {
  const m = TMDB.exec(url);
  if (!m || (m[3] && Number(m[3]) <= width)) { return url; }
  return m[1] + 'w' + width + m[4];
}

/** Poster width for lists in Lite (a list card is at most about 340 pixels wide on a 1080p box). */
export const LIST_POSTER = 342;
/** Poster and backdrop widths for the details page in Lite. */
export const DETAIL_POSTER = 500;
export const DETAIL_BACKDROP = 780;
