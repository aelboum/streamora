// Registers the playlist management screens (Stage 4B) with the router. Screens receive only
// what they need: the document, the PlaylistService, the translator and the clock.
import type { Router, Screen } from '../navigation/router.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { EpgService } from '../services/epg-service.ts';
import type { VodService } from '../services/vod-service.ts';
import type { Translate } from '../i18n/strings.ts';
import { createPlaylistsScreen } from './playlists-screen.ts';
import type { PlaylistsDeps } from './playlists-screen.ts';
import { createPlaylistForm } from './playlist-form-screen.ts';
import type { FormDeps, FormParams } from './playlist-form-screen.ts';
import { createPlaylistDetails } from './playlist-details-screen.ts';
import type { DetailsDeps, DetailsParams } from './playlist-details-screen.ts';
import { createImportDialog } from './import-dialog.ts';
import type { ImportDialogParams } from './import-dialog.ts';
import { createConfirmDialog } from './confirm-dialog.ts';
import type { ConfirmParams } from './confirm-dialog.ts';
import { createKeyboardOverlay } from './keyboard-overlay.ts';
import type { KeyboardParams } from './keyboard-overlay.ts';
import type { PairPanel, PairPanelEvents, PairPurpose } from '../components/pair-panel.ts';

export interface PlaylistScreenDeps {
  doc: Document;
  playlists: PlaylistService;
  t: Translate;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  openText?: (nav: Router, p: KeyboardParams) => void;
  live?: boolean;
  /** S2: subscription rows (expiry, status, checked, time basis) of a playlist. */
  subscription?: (playlistId: string) => Array<{ label: string; value: string }>;
  vod?: boolean;
  /** A new account loads its guide, movies and series in the import window (import-dialog.ts). */
  epgService?: EpgService | null;
  vodService?: VodService | null;
  /** Phone pairing panel for the Add M3U / Add Xtream forms (absent: no relay or no crypto source). */
  pairPanel?: (purpose: PairPurpose, ev: PairPanelEvents) => PairPanel;
  devicePanel?: (ev: PairPanelEvents) => PairPanel;
  /** Phone layout (multi-device Android, D10): the phone version of a screen, or null for the TV one. */
  phoneScreen?: (id: 'playlist-form' | 'playlists' | 'playlist-details', deps: FormDeps | PlaylistsDeps | DetailsDeps, params: Record<string, unknown>, nav: Router) => Screen | null;
}

export const PLAYLIST_SCREENS = ['playlists', 'playlist-form', 'playlist-details', 'import-dialog', 'confirm', 'keyboard'];

export function registerPlaylistScreens(router: Router, d: PlaylistScreenDeps): void {
  router.register('playlists', function (p, nav) {
    const ld: PlaylistsDeps = { doc: d.doc, playlists: d.playlists, t: d.t, live: d.live, vod: d.vod };
    const phone = d.phoneScreen ? d.phoneScreen('playlists', ld, p, nav) : null;
    if (phone) { return phone; }
    return createPlaylistsScreen(ld, nav);
  });
  router.register('playlist-form', function (p, nav) {
    const fd: FormDeps = { doc: d.doc, playlists: d.playlists, t: d.t, openText: d.openText, pairPanel: d.pairPanel, devicePanel: d.devicePanel };
    const phone = d.phoneScreen ? d.phoneScreen('playlist-form', fd, p, nav) : null;
    if (phone) { return phone; }
    return createPlaylistForm(fd, p as unknown as FormParams, nav);
  });
  router.register('playlist-details', function (p, nav) {
    const dd: DetailsDeps = { doc: d.doc, playlists: d.playlists, t: d.t, subscription: d.subscription };
    const phone = d.phoneScreen ? d.phoneScreen('playlist-details', dd, p, nav) : null;
    if (phone) { return phone; }
    return createPlaylistDetails(dd, p as unknown as DetailsParams, nav);
  });
  router.register('import-dialog', function (p, nav) {
    return createImportDialog(d, p as unknown as ImportDialogParams, nav);
  });
  router.register('confirm', function (p, nav) {
    return createConfirmDialog(d.doc, p as unknown as ConfirmParams, nav);
  });
  router.register('keyboard', function (p, nav) {
    return createKeyboardOverlay(d.doc, p as unknown as KeyboardParams, nav, d.t);
  });
}
