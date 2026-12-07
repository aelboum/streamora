// Movie / series details data (multi-device Android, D10): shared by the TV details screen
// (vod-details-screen.ts) and the phone details screen (phone/phone-details-screen.ts). Moved
// unchanged from the TV screen: what the player gets for a movie or an episode, episode labels and
// the "Play from start" question.
import type { VodService, VodSection, SeriesDetails } from '../services/vod-service.ts';
import type { Episode, MediaDetails, VodItem } from '../models/content.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ProgressEntry, ProgressStore } from '../services/progress.ts';
import { progressKey } from '../services/progress.ts';
import type { ConfirmParams } from './confirm-dialog.ts';
import type { OnlineTitle } from '../subtitles/opensubtitles.ts';
import type { VodPlayerParams } from './vod-details-screen.ts';
import { formatTime } from './vod-player-screen.ts';

export interface DetailsContext {
  t: Translate;
  vod: VodService;
  progress?: ProgressStore | null;
  playlistId: string;
  section: VodSection;
  item: VodItem;
}

/** Saved viewing progress of a movie or episode key; null = none. */
export function savedProgress(c: DetailsContext, key: string): ProgressEntry | null {
  return c.progress ? c.progress.get(c.playlistId, key) : null;
}

/** The player parameters of the movie; fromStart drops the saved position first. */
export function moviePlayParams(c: DetailsContext, details: MediaDetails | null, fromStart: boolean): VodPlayerParams {
  const item = c.item;
  const key = progressKey('movie', item.id);
  const e = savedProgress(c, key);
  if (fromStart && e && c.progress) { c.progress.remove(c.playlistId, key); }
  const meta = { key: key, section: 'movie' as const, title: item.name, sub: '', poster: item.poster || '', item: item };
  const subs: OnlineTitle = { kind: 'movie', tmdbId: (details && details.tmdbId) || null, title: item.name, year: (details && details.year) || item.year || null };
  return { playlistId: c.playlistId, ref: c.vod.movieRef(c.playlistId, item), title: item.name, progress: meta, startMs: !fromStart && e ? e.pos : 0, subs: subs };
}

/** The player parameters of an episode, with its series' episode list for the next-episode prompt. */
export function episodePlayParams(c: DetailsContext, series: SeriesDetails | null, e: Episode): VodPlayerParams {
  const t = c.t;
  const item = c.item;
  const key = progressKey('series', e.id);
  const part = savedProgress(c, key);
  // Stage 7F: "Series · S1 E3 · Episode title" in the player (the same text as Continue watching).
  const sub = t('vod.epSub', { s: e.season, e: e.episode }) + (e.title ? ' · ' + e.title : '');
  const meta = { key: key, section: 'series' as const, title: item.name, sub: sub, poster: e.image || item.poster || '', item: item };
  const sd = series ? series.details : null;
  const subs: OnlineTitle = {
    kind: 'episode', tmdbId: (sd && sd.tmdbId) || null, title: item.name, year: (sd && sd.year) || item.year || null, season: e.season, episode: e.episode
  };
  const pp: VodPlayerParams = { playlistId: c.playlistId, ref: e.streamRef, title: item.name + ' · ' + sub, progress: meta, startMs: part ? part.pos : 0, subs: subs };
  if (series && e.streamRef.kind === 'xtream') { pp.series = { item: item, seasons: series.seasons, episodeId: e.streamRef.id }; }
  return pp;
}

/** Episode name with a ✓ when watched. */
export function episodeName(c: DetailsContext, e: Episode): string {
  const t = c.t;
  const watched = !!c.progress && c.progress.isWatched(c.playlistId, progressKey('series', e.id));
  return (watched ? '✓ ' : '') + (e.title ? t('vod.episode', { e: e.episode, title: e.title }) : t('vod.episodeUntitled', { e: e.episode }));
}

/** Minutes left of a started episode, else its length; '' when unknown. */
export function episodeTime(c: DetailsContext, e: Episode): string {
  const t = c.t;
  const part = savedProgress(c, progressKey('series', e.id));
  return part && part.dur > 0 ? t('vod.minLeft', { m: Math.max(1, Math.round((part.dur - part.pos) / 60000)) })
    : e.durationSec ? t('vod.minutes', { m: Math.round(e.durationSec / 60) }) : '';
}

/** "Play from start" replaces saved progress: the question asked first (design P3 Details · Modal). */
export function fromStartQuestion(t: Translate, pos: number, fromStart: () => void, resume: () => void): ConfirmParams {
  return {
    title: t('vod.fromStartTitle'),
    paragraphs: [t('vod.fromStartText', { t: formatTime(pos) })],
    buttons: [
      { label: t('vod.fromStart'), run: fromStart },
      { label: t('vod.resume', { t: formatTime(pos) }), run: resume },
      { label: t('common.cancel') }
    ]
  };
}
