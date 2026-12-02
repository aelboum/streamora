// Registers the Stage 5 screens: Live TV, the player, the TV guide, AI info (AI-08) and the
// system-keyboard text entry, and
// provides the text-entry choice (Samsung IME preferred, app keyboard as fallback).
import type { Router } from '../navigation/router.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { EpgService } from '../services/epg-service.ts';
import type { UserLists } from '../services/user-lists.ts';
import type { Lifecycle } from '../app/lifecycle.ts';
import type { PlaybackEngine } from '../player/engine.ts';
import { createLiveController } from '../player/live-controller.ts';
import type { LiveControllerOptions } from '../player/live-controller.ts';
import type { Translate } from '../i18n/strings.ts';
import type { Logger } from '../utils/log.ts';
import type { KeyboardParams } from './keyboard-overlay.ts';
import { createLiveTvScreen } from './live-tv-screen.ts';
import { createLivePreview } from './live-preview.ts';
import type { LiveTvParams, PlayerParams } from './live-tv-screen.ts';
import { createTvGuideScreen } from './tv-guide-screen.ts';
import { createPlayerScreen } from './player-screen.ts';
import { createZapHistory } from './live-controls.ts';
import { createTextEntryOverlay } from './text-entry-overlay.ts';
import type { TextInputState } from './text-entry-overlay.ts';
import { AI_INFO_SCREEN, createAiInfoOverlay } from './ai-info-overlay.ts';
import type { AiInfoAi, AiInfoParams } from './ai-info-overlay.ts';
import { PROGRAMME_SCREEN, createProgrammeOverlay } from './programme-overlay.ts';
import type { ProgrammeParams } from './programme-overlay.ts';
import type { ReminderStore } from '../services/reminders.ts';

import type { CategoryPrefsStore } from '../content/category-prefs.ts';

export interface LiveScreenDeps {
  doc: Document;
  t: Translate;
  playlists: PlaylistService;
  epg: EpgService;
  lists: UserLists;
  lifecycle: Lifecycle;
  engine: PlaybackEngine | null;
  textInput: TextInputState;
  /** True when the system IME should be used (TV, keyboard setting 'auto'). */
  preferIme: boolean;
  /** Live search keyboard panel for the Live TV search (optional). */
  openLiveText?: OpenLiveText;
  /** Touch screen (Android): text entry hints say "tap". */
  touch?: boolean;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  log: Logger;
  player: { bufferSec: number; prepareTimeoutMs: number; prepareStallMs: number; zapDebounceMs: number; retryDelaysMs: number[]; numberEntryMs?: number; zapQuietMs?: number };
  parental?: Parental | null;
  /** Stage 7E: miniature live preview in Live TV (needs an engine); tune delay after the focus rests. */
  preview?: { debounceMs: number } | null;
  /** Stage 14: category order / hidden categories, and the memory floor for the manager. */
  catPrefs?: CategoryPrefsStore | null;
  /** Channels that deliver too slowly open with a larger buffer. */
  slow?: SlowChannelStore | null;
  /** Live TV opens where it was left. */
  place?: LivePlaceStore | null;
  memoryMB?: () => number;
  minFreeMB?: number;
  /** AI-08: AI programme information (absent = the dialog says AI is not set up). */
  ai?: AiInfoAi | null;
  /** TV guide "Remind me" (absent = no reminders). */
  reminders?: ReminderStore | null;
}

import type { SlowChannelStore } from '../content/slow-channels.ts';
import type { LivePlaceStore } from '../content/live-place.ts';
import type { Parental } from '../services/parental.ts';
import type { OpenLiveText } from './live-keyboard-overlay.ts';

export type OpenText = (nav: Router, p: KeyboardParams) => void;

export function textOpener(preferIme: boolean): OpenText {
  return function (nav, p) {
    nav.openOverlay(preferIme ? 'text-entry' : 'keyboard', p as unknown as Record<string, unknown>);
  };
}

/** Larger buffer (s) for slow channels: 6 s gave 4-10 times fewer stops than 2 s on the TV (2026-12-02). */
const SLOW_BUFFER_SEC = 6;

export function registerLiveScreens(router: Router, d: LiveScreenDeps): void {
  function slowOf(playlistId: string, watch: boolean): LiveControllerOptions['slow'] {
    if (!d.slow) { return undefined; }
    const c = d.slow.of(playlistId);
    return watch ? { sec: SLOW_BUFFER_SEC, has: c.has, mark: c.mark, clear: c.clear } : { sec: SLOW_BUFFER_SEC, has: c.has };
  }
  const openText = textOpener(d.preferIme);
  router.register('live-tv', function (p, nav) {
    const lp = p as unknown as LiveTvParams;
    const engine = d.engine;
    const pv = d.preview;
    return createLiveTvScreen({
      doc: d.doc, t: d.t, playlists: d.playlists, epg: d.epg, lists: d.lists, now: d.now,
      setTimer: d.setTimer, clearTimer: d.clearTimer, openText: openText, openLiveText: d.openLiveText, log: d.log.child('live'), parental: d.parental,
      catPrefs: d.catPrefs, place: d.place, memoryMB: d.memoryMB, minFreeMB: d.minFreeMB,
      preview: engine && pv ? function () {
        return createLivePreview({
          doc: d.doc, t: d.t, engine: engine, lifecycle: d.lifecycle,
          createController: function () {
            // Same rules as the full-screen player, but no reconnect loop while browsing.
            return createLiveController({
              engine: engine,
              resolve: function (ch) { return d.playlists.resolvePlayback(lp.playlistId, ch); },
              setTimer: d.setTimer, clearTimer: d.clearTimer, now: d.now,
              bufferSec: d.player.bufferSec, prepareTimeoutMs: d.player.prepareTimeoutMs, prepareStallMs: d.player.prepareStallMs,
              zapDebounceMs: pv.debounceMs, retryDelaysMs: [], slow: slowOf(lp.playlistId, false), log: d.log.child('preview')
            });
          }
        });
      } : null
    }, lp, nav);
  });
  // Stage 10: channels whose picture started, kept across player screens for previous-channel.
  const zapHistory = createZapHistory();
  router.register('player', function (p, nav) {
    return createPlayerScreen({
      doc: d.doc, t: d.t, epg: d.epg, lifecycle: d.lifecycle, setTimer: d.setTimer, clearTimer: d.clearTimer,
      history: zapHistory, numberEntryMs: d.player.numberEntryMs,
      createController: function (playlistId) {
        return createLiveController({
          engine: d.engine,
          resolve: function (ch) { return d.playlists.resolvePlayback(playlistId, ch); },
          setTimer: d.setTimer, clearTimer: d.clearTimer, now: d.now,
          bufferSec: d.player.bufferSec, prepareTimeoutMs: d.player.prepareTimeoutMs, prepareStallMs: d.player.prepareStallMs, zapDebounceMs: d.player.zapDebounceMs,
          zapQuietMs: d.player.zapQuietMs, retryDelaysMs: d.player.retryDelaysMs, slow: slowOf(playlistId, true), log: d.log.child('player'),
          onPlaying: function (ch) { d.lists.markWatched(playlistId, ch.id); zapHistory.tuned(playlistId, ch.id); }
        });
      }
    }, p as unknown as PlayerParams, nav);
  });
  router.register('tv-guide', function (p, nav) {
    const gp = p as unknown as PlayerParams;
    const engine = d.engine;
    const pv = d.preview;
    return createTvGuideScreen({
      doc: d.doc, t: d.t, epg: d.epg, now: d.now, setTimer: d.setTimer, clearTimer: d.clearTimer, reminders: d.reminders || null,
      // 2026-11-30: the channel keeps playing full screen behind the (semi-transparent) guide.
      video: engine && pv ? function () {
        return createLivePreview({
          doc: d.doc, t: d.t, engine: engine, lifecycle: d.lifecycle, fullScreen: true,
          createController: function () {
            return createLiveController({
              engine: engine,
              resolve: function (ch) { return d.playlists.resolvePlayback(gp.playlistId, ch); },
              setTimer: d.setTimer, clearTimer: d.clearTimer, now: d.now,
              bufferSec: d.player.bufferSec, prepareTimeoutMs: d.player.prepareTimeoutMs, prepareStallMs: d.player.prepareStallMs,
              zapDebounceMs: 0, retryDelaysMs: [], slow: slowOf(gp.playlistId, false), log: d.log.child('guide-video')
            });
          }
        });
      } : null
    }, gp, nav);
  });
  router.register(PROGRAMME_SCREEN, function (p, nav) {
    return createProgrammeOverlay({ doc: d.doc, t: d.t }, p as unknown as ProgrammeParams, nav);
  });
  router.register(AI_INFO_SCREEN, function (p, nav) {
    return createAiInfoOverlay({ doc: d.doc, t: d.t, ai: d.ai || null }, p as unknown as AiInfoParams, nav);
  });
  router.register('text-entry', function (p, nav) {
    return createTextEntryOverlay({ doc: d.doc, t: d.t, textInput: d.textInput, setTimer: d.setTimer, touch: !!d.touch }, p as unknown as KeyboardParams, nav);
  });
}
