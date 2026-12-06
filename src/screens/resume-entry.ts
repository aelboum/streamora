// Continue watching: opening an unfinished title (shared by both Home layouts; moved unchanged out of
// home-screen.ts for the EliteStream Home M3U layout). Details = the title's page; otherwise the
// player at the saved position.
import type { Router } from '../navigation/router.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { VodService } from '../services/vod-service.ts';
import type { ProgressEntry } from '../services/progress.ts';
import type { VodPlayerParams } from './vod-details-screen.ts';

export interface ResumeDeps {
  nav: Router;
  playlists: PlaylistService;
  vod: VodService | null;
  /** False once the calling screen is gone (a late series lookup then opens nothing). */
  alive: () => boolean;
}

export function resumeEntry(d: ResumeDeps, e: ProgressEntry, details: boolean): void {
  const nav = d.nav;
  const pid = d.playlists.activeId();
  if (!pid) { return; }
  if (details) {
    nav.push('vod-details', { playlistId: pid, section: e.section, item: e.item });
    return;
  }
  const pp: VodPlayerParams = {
    playlistId: pid, ref: e.ref, title: e.title + (e.sub ? ' · ' + e.sub : ''), startMs: e.pos,
    progress: { key: e.key, section: e.section, title: e.title, sub: e.sub, poster: e.poster, item: e.item }
  };
  // S3: a movie resumed from here can still search online subtitles by title and year.
  if (e.section === 'movie' && e.item) { pp.subs = { kind: 'movie', tmdbId: null, title: e.item.name, year: e.item.year || null }; }
  // Lupin A (2026-12-01): an episode gets its series first (cached per session): season and episode
  // for the online subtitle search, and the episode list for "next episode". Not found: plays as before.
  if (e.section === 'series' && e.item && d.vod && e.ref.kind === 'xtream') {
    const item = e.item;
    const epId = e.ref.id;
    const go = function (): void { if (d.alive()) { nav.push('vod-player', pp as unknown as Record<string, unknown>); } };
    d.vod.seriesDetails(pid, item).then(function (s) {
      if (s) {
        for (let a = 0; a < s.seasons.length; a++) {
          const eps = s.seasons[a].episodes;
          for (let b = 0; b < eps.length; b++) {
            if (eps[b].id !== epId) { continue; }
            pp.subs = { kind: 'episode', tmdbId: (s.details && s.details.tmdbId) || null, title: item.name, year: (s.details && s.details.year) || item.year || null, season: eps[b].season, episode: eps[b].episode };
            pp.series = { item: item, seasons: s.seasons, episodeId: epId };
          }
        }
      }
      go();
    }, go);
    return;
  }
  nav.push('vod-player', pp as unknown as Record<string, unknown>);
}
