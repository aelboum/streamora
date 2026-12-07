// Registers the Stage 6 screens: movie/series browse, details and the VOD player.
// The player uses the shared playback engine (the same AVPlay instance as Live TV).
import type { TouchControlsFactory } from './player-touch.ts';
import type { Router, Screen } from '../navigation/router.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { VodService } from '../services/vod-service.ts';
import type { Lifecycle } from '../app/lifecycle.ts';
import type { PlaybackEngine } from '../player/engine.ts';
import { createVodController } from '../player/vod-controller.ts';
import type { Translate } from '../i18n/strings.ts';
import type { Logger } from '../utils/log.ts';
import type { OpenText } from './live-screens.ts';
import { createVodBrowseScreen } from './vod-browse-screen.ts';
import type { VodBrowseDeps, VodBrowseParams, VodDetailsParams } from './vod-browse-screen.ts';
import { createVodDetailsScreen } from './vod-details-screen.ts';
import type { VodDetailsDeps, VodPlayerParams } from './vod-details-screen.ts';
import { createVodPlayerScreen } from './vod-player-screen.ts';
import type { ProgressStore } from '../services/progress.ts';
import type { TrackPrefStore } from '../services/track-prefs.ts';
import type { Parental } from '../services/parental.ts';
import type { MyList } from '../services/my-list.ts';
import type { PlaybackSource } from '../models/content.ts';
import type { ProbeResult } from '../player/media-probe.ts';
import type { SubtitleProvider } from '../subtitles/types.ts';
import type { SubtitleTranslateDeps, VodPlayerDeps } from './vod-player-screen.ts';
import type { ChoiceStore } from '../subtitles/memory.ts';
import type { Fingerprint } from '../subtitles/moviehash.ts';

export interface VodScreenDeps {
  /** Phone layout (multi-device Android, D10): the phone version of a screen, or null for the TV one. */
  /** Multi-device Android: touch controls over the player in the phone layout. */
  touchControls?: TouchControlsFactory | null;
  phoneScreen?: (id: 'vod-browse' | 'vod-details', deps: VodBrowseDeps | VodDetailsDeps, params: Record<string, unknown>, nav: Router) => Screen | null;
  doc: Document;
  t: Translate;
  playlists: PlaylistService;
  vod: VodService;
  progress?: ProgressStore | null;
  trackPrefs?: TrackPrefStore | null;
  parental?: Parental | null;
  /** Stage 11: My List. */
  myList?: MyList | null;
  /** Stage 11: free memory and the floor for sorting (see vod-browse-screen.ts). */
  memoryMB?: () => number;
  minFreeMB?: number;
  /** Stage 14: category order / hidden categories. */
  catPrefs?: CategoryPrefsStore | null;
  lifecycle: Lifecycle;
  engine: PlaybackEngine | null;
  openText: OpenText;
  /** Live search keyboard panel for the Movies / Series search (optional). */
  openLiveText?: OpenLiveText;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  log: Logger;
  prepareTimeoutMs: number;
  mayPlay?: VodPlayerDeps['mayPlay'];
  /** Stage 7E: reads a movie's track table (media-probe.ts); absent = engine track info only. */
  probe?: (src: PlaybackSource) => Promise<ProbeResult | null>;
  /** build 2: file fingerprint for exact online subtitle matches (absent = none). */
  fingerprint?: (src: PlaybackSource) => Promise<Fingerprint | null>;
  /** S3: online subtitle sources for the player's subtitle menu (absent = none). */
  subtitleProviders?: SubtitleProvider[];
  /** 2026-12-01: remembered online subtitle choice per title. */
  subtitleChoices?: ChoiceStore | null;
  /** Lupin B: downloaded online subtitles kept on the USB drive. */
  subtitleCache?: VodPlayerDeps['subtitleCache'];
  /** AI-05: AI translation of the online subtitle on screen (absent = no translate row). */
  subtitleTranslate?: SubtitleTranslateDeps | null;
}

import type { CategoryPrefsStore } from '../content/category-prefs.ts';
import type { OpenLiveText } from './live-keyboard-overlay.ts';

export function registerVodScreens(router: Router, d: VodScreenDeps): void {
  router.register('vod-browse', function (p, nav) {
    const bd: VodBrowseDeps = {
      doc: d.doc, t: d.t, playlists: d.playlists, vod: d.vod, now: d.now, setTimer: d.setTimer, clearTimer: d.clearTimer,
      openText: d.openText, openLiveText: d.openLiveText, log: d.log.child('vod'), parental: d.parental, myList: d.myList, memoryMB: d.memoryMB, minFreeMB: d.minFreeMB, catPrefs: d.catPrefs
    };
    const phone = d.phoneScreen ? d.phoneScreen('vod-browse', bd, p, nav) : null;
    if (phone) { return phone; }
    return createVodBrowseScreen(bd, p as unknown as VodBrowseParams, nav);
  });
  router.register('vod-details', function (p, nav) {
    const dd: VodDetailsDeps = { doc: d.doc, t: d.t, vod: d.vod, progress: d.progress, parental: d.parental, myList: d.myList };
    const phone = d.phoneScreen ? d.phoneScreen('vod-details', dd, p, nav) : null;
    if (phone) { return phone; }
    return createVodDetailsScreen(dd, p as unknown as VodDetailsParams, nav);
  });
  router.register('vod-player', function (p, nav) {
    return createVodPlayerScreen({
      touchControls: d.touchControls,
      doc: d.doc, t: d.t, lifecycle: d.lifecycle, setTimer: d.setTimer, clearTimer: d.clearTimer, now: d.now, progress: d.progress, trackPrefs: d.trackPrefs, subtitleProviders: d.subtitleProviders,
      subtitleLog: function (s) { d.log.child('subs').info('subs: search', s); },
      subtitleChoices: d.subtitleChoices,
      subtitleCache: d.subtitleCache,
      mayPlay: d.mayPlay,
      subtitleTranslate: d.subtitleTranslate,
      createController: function (playlistId) {
        // Playback has priority: a running movie/series list update is stopped (previous list kept).
        d.vod.abortRefresh();
        return createVodController({
          engine: d.engine,
          resolve: function (ref) { return d.vod.resolve(playlistId, ref); },
          setTimer: d.setTimer, clearTimer: d.clearTimer, now: d.now, prepareTimeoutMs: d.prepareTimeoutMs, log: d.log.child('player'), probe: d.probe, fingerprint: d.fingerprint
        });
      }
    }, p as unknown as VodPlayerParams, nav);
  });
}
