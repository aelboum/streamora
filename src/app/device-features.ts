// Multi-device Android (decisions D2-D7 in docs/ANDROID-MULTI-DEVICE-AUDIT.md): the TV or phone
// layout, the first-launch device choice and the phone tab bar, in one place. Only the Android bundle
// has this module; scripts/build.mjs swaps it for device-features.none.ts everywhere else, so the
// Samsung app carries none of it. Without a device control (an APK before 0.3.11, or not Android)
// it returns null and the app keeps the TV page.
import type { Router, Screen } from '../navigation/router.ts';
import type { Logger } from '../utils/log.ts';
import type { Translate } from '../i18n/strings.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { DeviceControl } from './platform/platform.ts';
import { deviceTranslator } from '../i18n/strings-device.ts';
import { createDeviceSetupScreen, DEVICE_SETUP } from '../screens/device-setup-screen.ts';
import type { DeviceLayout } from '../screens/device-setup-screen.ts';
import { createPhoneTabs } from '../components/phone-tabs.ts';
import type { PhoneTabs } from '../components/phone-tabs.ts';
import { openSection, sectionAvailable } from '../screens/sections.ts';
import type { HomeM3uDeps } from '../screens/home-m3u-screen.ts';
import { createPhoneHomeScreen } from '../screens/phone/phone-home-screen.ts';
import type { FormDeps, FormParams } from '../screens/playlist-form-screen.ts';
import { createPhonePlaylistForm } from '../screens/phone/phone-playlist-form.ts';
import type { SettingsDeps } from '../screens/settings-data.ts';
import { createPhoneSettingsScreen } from '../screens/phone/phone-settings-screen.ts';
import type { LiveTvDeps, LiveTvParams } from '../screens/live-tv-screen.ts';
import { createPhoneLiveScreen } from '../screens/phone/phone-live-screen.ts';
import type { VodBrowseDeps, VodBrowseParams } from '../screens/vod-browse-screen.ts';
import { createPhoneVodScreen } from '../screens/phone/phone-vod-screen.ts';
import type { VodDetailsDeps } from '../screens/vod-details-screen.ts';
import type { VodDetailsParams } from '../screens/vod-browse-screen.ts';
import { createPhoneDetailsScreen } from '../screens/phone/phone-details-screen.ts';
import type { TouchControls, TouchPlayerApi } from '../screens/player-touch.ts';
import { createPhonePlayerControls } from '../screens/phone/phone-player-controls.ts';
import type { SearchDeps } from '../screens/search-screen.ts';
import { createPhoneSearchScreen } from '../screens/phone/phone-search-screen.ts';
import type { PlaylistsDeps } from '../screens/playlists-screen.ts';
import { createPhoneAccountsScreen } from '../screens/phone/phone-accounts-screen.ts';
import type { DetailsDeps, DetailsParams } from '../screens/playlist-details-data.ts';
import { createPhoneAccountDetails } from '../screens/phone/phone-account-details.ts';
import type { TvGuideDeps } from '../screens/tv-guide-screen.ts';
import { createPhoneGuideScreen } from '../screens/phone/phone-guide-screen.ts';
import type { PlayerParams } from '../screens/live-tv-screen.ts';

/** The deps each phone screen takes: the same object bootstrap builds for the TV screen (D10). */
export interface PhoneScreenDeps {
  home: HomeM3uDeps;
  'playlist-form': FormDeps;
  settings: SettingsDeps;
  'live-tv': LiveTvDeps;
  'vod-browse': VodBrowseDeps;
  'vod-details': VodDetailsDeps;
  search: SearchDeps;
  playlists: PlaylistsDeps;
  'tv-guide': TvGuideDeps;
  'playlist-details': DetailsDeps;
}

export interface DeviceFeatureDeps {
  doc: Document;
  t: Translate;
  lang(): string;
  control: DeviceControl | null | undefined;
  /** ui.device from the config ('ask' until the first choice). */
  stored: 'ask' | 'tv' | 'phone';
  router: Router;
  playlists: PlaylistService | null;
  /** Stores ui.device; false = not saved (the choice still holds for this session). */
  save(layout: DeviceLayout): boolean;
  log: Logger;
}

/** The Settings rows (Theme & appearance → Device layout). */
export interface DeviceSettings {
  title: string;
  label(layout: DeviceLayout): string;
  current(): DeviceLayout;
  set(layout: DeviceLayout): void;
}

export interface DeviceFeatures {
  /** The screen to open first instead of Home ('' = Home as usual). */
  readonly firstScreen: string;
  /** Runs fn now, or once the first-launch choice is made (last channel, prompts). */
  afterChoice(fn: () => void): void;
  /** The screen now on top (phone tab bar). */
  watchTop(screen: string): void;
  /** Touch controls over a player in the phone layout; null = the TV controls. */
  playerControls(api: TouchPlayerApi): TouchControls | null;
  /** True in the Smartphone layout (P3, owner: phone pairing is hidden there). */
  phoneLayout(): boolean;
  settings(): DeviceSettings;
  /** In the phone layout, the phone version of a screen (D10); null = the TV screen as usual. */
  screen<K extends keyof PhoneScreenDeps>(id: K, deps: PhoneScreenDeps[K], params: Record<string, unknown>, nav: Router): Screen | null;
  dispose(): void;
}

export function createDeviceFeatures(d: DeviceFeatureDeps): DeviceFeatures | null {
  const ctl = d.control;
  if (!ctl) { return null; }
  const control: DeviceControl = ctl;
  const t = deviceTranslator(d.lang, d.t);
  let layout: DeviceLayout | 'ask' = d.stored;
  const waiting: Array<() => void> = [];
  // Until the first choice the page follows what the device reports, so the question itself fits
  // the screen (a phone in portrait gets the phone page); nothing is stored until the user confirms.
  control.apply(layout !== 'ask' ? layout : control.detected());

  function choose(next: DeviceLayout): void {
    const first = layout === 'ask';
    if (!d.save(next)) { d.log.warn('device layout not saved'); }
    layout = next;
    control.apply(next);
    d.log.info('device layout', { layout: next, detected: control.detected(), first: first });
    d.router.resetTo('home');
    if (!first) { d.router.push('settings', { row: 'device-' + next }); }
    const run = waiting.splice(0, waiting.length);
    for (let i = 0; i < run.length; i++) { run[i](); }
  }

  const pl = d.playlists;
  // Without playlists the app opens Diagnostics (a broken start): no choice and no tab bar there.
  const ask = layout === 'ask' && !!pl;
  if (ask) {
    d.router.register(DEVICE_SETUP, function (_p, nav) {
      return createDeviceSetupScreen({ doc: d.doc, t: t, recommended: control.detected(), choose: choose }, nav);
    });
  }
  let tabs: PhoneTabs | null = null;
  if (pl) {
    tabs = createPhoneTabs(d.doc, t, function (id) { return openSection(d.router, pl, id, false); }, function (id) { return sectionAvailable(d.router, pl, id); });
    if (d.doc.body) { d.doc.body.appendChild(tabs.element); }
  }

  return {
    firstScreen: ask ? DEVICE_SETUP : '',
    afterChoice: function (fn) { if (layout === 'ask' && ask) { waiting.push(fn); } else { fn(); } },
    watchTop: function (screen) { if (tabs) { tabs.setTop(screen); } },
    phoneLayout: function () { return control.current() === 'phone' && layout !== 'ask'; },
    playerControls: function (api) {
      if (control.current() !== 'phone' || layout === 'ask') { return null; }
      return createPhonePlayerControls(d.doc, t, api);
    },
    settings: function () {
      return {
        title: t('set.device'),
        label: function (l: DeviceLayout) { return t('devlayout.' + l); },
        current: function () { return control.current(); },
        set: choose
      };
    },
    screen: function (id, deps, params, nav) {
      if (control.current() !== 'phone' || layout === 'ask') { return null; }
      if (id === 'home') { return createPhoneHomeScreen(deps as PhoneScreenDeps['home'], nav); }
      if (id === 'vod-browse') { return createPhoneVodScreen(deps as VodBrowseDeps, params as unknown as VodBrowseParams, nav); }
      if (id === 'vod-details') {
        const dd = deps as VodDetailsDeps;
        // Phone strings ("Show more") come from the device table; every other key from the app's.
        return createPhoneDetailsScreen({ doc: dd.doc, t: deviceTranslator(d.lang, dd.t), vod: dd.vod, progress: dd.progress, parental: dd.parental, myList: dd.myList }, params as unknown as VodDetailsParams, nav);
      }
      if (id === 'tv-guide') { return createPhoneGuideScreen(deps as TvGuideDeps, params as unknown as PlayerParams, nav); }
      if (id === 'playlists') {
        const ld = deps as PlaylistsDeps;
        // Phone strings ("Details") come from the device table; every other key from the app's.
        return createPhoneAccountsScreen({ doc: ld.doc, playlists: ld.playlists, t: deviceTranslator(d.lang, ld.t), live: ld.live, vod: ld.vod }, nav);
      }
      if (id === 'playlist-details') { return createPhoneAccountDetails(deps as DetailsDeps, params as unknown as DetailsParams, nav); }
      if (id === 'search') {
        const sd = deps as SearchDeps;
        const q = params && typeof params.query === 'string' ? params.query : '';
        // Phone strings ("Show more") come from the device table; every other key from the app's.
        return createPhoneSearchScreen({
          doc: sd.doc, t: deviceTranslator(d.lang, sd.t), playlists: sd.playlists, vod: sd.vod, kv: sd.kv,
          memoryMB: sd.memoryMB, minFreeMB: sd.minFreeMB, setTimer: sd.setTimer, clearTimer: sd.clearTimer,
          ai: sd.ai, lang: sd.lang, now: sd.now, http: sd.http
        }, nav, q);
      }
      if (id === 'live-tv') { return createPhoneLiveScreen(deps as LiveTvDeps, params as unknown as LiveTvParams, nav); }
      if (id === 'settings') { return createPhoneSettingsScreen(deps as SettingsDeps, nav); }
      if (id === 'playlist-form') { return createPhonePlaylistForm(deps as FormDeps, params as unknown as FormParams, nav); }
      return null;
    },
    dispose: function () {
      if (tabs) { tabs.destroy(); tabs = null; }
      waiting.length = 0;
    }
  };
}
