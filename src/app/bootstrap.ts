// Application bootstrap: builds the AppContext from a Platform (manual dependency injection,
// one context object, no globals) and starts navigation. Runs unchanged under Node tests with
// the platform doubles, so start-up logic is tested on Windows.
import type { Platform } from './platform/platform.ts';
import type { BuildInfo } from './build-info.ts';
import type { AppConfig } from './config.ts';
import { loadConfig } from './config.ts';
import { createLifecycle } from './lifecycle.ts';
import type { Lifecycle } from './lifecycle.ts';
import { createMemoryKeyStore, createMemoryLocalStore } from './platform/memory-stores.ts';
import { createMemoryPolicy } from './memory-policy.ts';
import type { MemoryPolicy } from './memory-policy.ts';
import { engineCapabilities } from '../player/engine.ts';
import { createLogger } from '../utils/log.ts';
import type { Logger } from '../utils/log.ts';
import { createKeyValueStore } from '../storage/kv-store.ts';
import type { KeyValueStore } from '../storage/kv-store.ts';
import { createCatalogueStore } from '../storage/catalogue-store.ts';
import type { CatalogueStore } from '../storage/catalogue-store.ts';
import { createSecretStore } from '../storage/secret-store.ts';
import type { SecretStore } from '../storage/secret-store.ts';
import { createPinService } from '../security/pin.ts';
import type { PinService } from '../security/pin.ts';
import { createHttpClient } from '../api/http-client.ts';
import type { HttpClient } from '../api/http-client.ts';
import { DEFAULT_RETRY } from '../api/retry.ts';
import { createPlaylistService } from '../services/playlist-service.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import { createRouter } from '../navigation/router.ts';
import type { Router, ScreenHost } from '../navigation/router.ts';
import { createKeyRouter } from '../navigation/key-router.ts';
import { createInputQuiet } from './input-quiet.ts';
import type { InputQuiet } from './input-quiet.ts';
import type { KeyRouter } from '../navigation/key-router.ts';
import { TIZEN_KEY_NAMES } from '../navigation/keys.ts';
import { createDiagnosticsScreen } from '../screens/diagnostics-screen.ts';
import { createSpeedScreen } from '../screens/speed-screen.ts';
import { createAboutScreen } from '../screens/about-screen.ts';
import { createAiSettingsScreen } from '../screens/ai-settings-screen.ts';
import { createPhonePairScreen, keyPurpose, PHONE_PAIR_SCREEN } from '../screens/ai-phone-pair-screen.ts';
import type { PairPurpose } from '../screens/ai-phone-pair-screen.ts';
import { createEpgCloudClient, EPG_CLOUD_STAGING_ORIGIN } from '../api/epg-cloud-client.ts';
import { createEpgActivation } from '../services/epg-activation.ts';
import { createEpgActivateScreen, EPG_ACTIVATE_SCREEN } from '../screens/epg-activate-screen.ts';
import { createPairPanel } from '../components/pair-panel.ts';
import type { PairPanelEvents } from '../components/pair-panel.ts';
import { m3uPurpose, M3U_PAIR_KIND, xtreamPurpose, XTREAM_PAIR_KIND } from '../screens/playlist-pair.ts';
import type { M3uDetails, XtreamDetails } from '../screens/playlist-pair.ts';
import { pairingCryptoAvailable } from '../ai/pairing/pair-crypto.ts';
import { createTranslationStore, createOnlineCache } from '../subtitles/ai-translate.ts';
import { createAiEngine } from '../ai/ai-engine.ts';
import type { AiEngine } from '../ai/ai-engine.ts';
import { createResumeToast } from '../screens/resume-toast.ts';
import type { ResumeToastParams } from '../screens/resume-toast.ts';
import { createResumeLive } from '../services/resume-live.ts';
import { createReminderStore } from '../services/reminders.ts';
import type { Reminder, ReminderStore } from '../services/reminders.ts';
import type { ConfirmParams, DialogButton } from '../screens/confirm-dialog.ts';
import type { DiagnosticsSection } from '../screens/diagnostics-screen.ts';
import type { StorageReport } from '../services/playlist-service.ts';
import { formatDateTime } from '../screens/format.ts';
import { createExitDialog } from '../screens/exit-dialog.ts';
import { registerPlaylistScreens } from '../screens/playlist-screens.ts';
import { createTranslator } from '../i18n/strings.ts';
import { createEpgService } from '../services/epg-service.ts';
import { LANGUAGE_COUNTRY, channelCountryFn } from '../content/guide-countries.ts';
import { createEpgCloudSync } from '../services/epg-cloud-sync.ts';
import type { CloudSyncResult } from '../services/epg-cloud-sync.ts';

/** EPG-2: free extra TV guides per country, on unless switched off in Settings. */
const KV_FREE_GUIDES = 'epg.free-guides';
/** The UI language as saved in Settings (config override), else the start-up default. */
/** B: country of the TV's own language setting ("nl-NL" → "NL"), '' when unknown. */
function deviceCountry(platform: { info(): { language?: string } }): string {
  let lang = '';
  try { lang = platform.info().language || ''; } catch (e) { lang = ''; }
  const m = /^([a-z]{2,3})(?:[-_]([A-Za-z]{2}))?/i.exec(lang);
  if (!m) { return ''; }
  return m[2] ? m[2].toUpperCase() : (LANGUAGE_COUNTRY[m[1].toLowerCase()] || '');
}

function uiLangNow(kv: KeyValueStore, fallback: string): string {
  const c = kv.get<Record<string, unknown> | null>('config', function (x): x is Record<string, unknown> | null { return !!x && typeof x === 'object'; }, null);
  const ui = c && typeof c.ui === 'object' && c.ui ? (c.ui as Record<string, unknown>) : null;
  return ui && typeof ui.language === 'string' ? ui.language : fallback;
}
function freeGuidesOn(kv: KeyValueStore): boolean {
  return kv.get<boolean>(KV_FREE_GUIDES, function (x): x is boolean { return typeof x === 'boolean'; }, true);
}
import { createVodService } from '../services/vod-service.ts';
import type { VodService } from '../services/vod-service.ts';
import { registerVodScreens } from '../screens/vod-screens.ts';
import { probeSource, xhrRangeFetch } from '../player/media-probe.ts';
import { createOpenSubtitlesProvider, installId } from '../subtitles/opensubtitles.ts';
import { createSubdlProvider } from '../subtitles/subdl.ts';
import { fingerprintSource } from '../subtitles/moviehash.ts';
import { createChoiceStore } from '../subtitles/memory.ts';
import { AI_PAIRING_URL, OWN_TRANSLATE } from '../ai/ai-config.ts';
import { createOwnTranslator } from '../subtitles/own-translate.ts';
import { createHomeScreen } from '../screens/home-screen.ts';
import { createSearchScreen } from '../screens/search-screen.ts';
import type { SearchDeps } from '../screens/search-screen.ts';
import { createSettingsScreen } from '../screens/settings-screen.ts';
import type { HomeLayout, SettingsDeps, UiLanguage } from '../screens/settings-screen.ts';
import { createHomeM3uScreen } from '../screens/home-m3u-screen.ts';
import type { HomeM3uDeps } from '../screens/home-m3u-screen.ts';
import type { Channel } from '../models/content.ts';
import { applyThemeClass, normalizeTheme, setActiveTheme } from '../styles/themes.ts';
import type { ThemeId } from '../styles/themes.ts';
import { saveConfigOverride } from './config.ts';
import type { Translate } from '../i18n/strings.ts';
import { createProgressStore } from '../services/progress.ts';
import type { ProgressStore } from '../services/progress.ts';
import { createTrackPrefs } from '../services/track-prefs.ts';
import { createParental } from '../services/parental.ts';
import type { Parental } from '../services/parental.ts';
import { createPinDialog } from '../screens/pin-dialog.ts';
import type { PinDialogParams } from '../screens/pin-dialog.ts';
import type { TrackPrefStore } from '../services/track-prefs.ts';
import type { EpgService } from '../services/epg-service.ts';
import { createUserLists } from '../services/user-lists.ts';
import type { UserLists } from '../services/user-lists.ts';
import { createMyList } from '../services/my-list.ts';
import type { MyList } from '../services/my-list.ts';
import { MAX_PLAYLISTS } from '../services/playlist-service.ts';
import { xtreamFromLink } from '../content/credential-template.ts';
import type { PlaylistInput } from '../services/playlist-service.ts';
import { createDeviceLink } from '../services/device-link.ts';
import type { ReceivedPlaylist } from '../services/device-link.ts';
import { createDevicePanel } from '../components/device-panel.ts';
import { createUpdateChecker, DOWNLOAD_PAGE } from '../services/update-check.ts';
import type { InstallResult } from '../services/update-install.ts';
import type { UpdateInfo, UpdateResult } from '../services/update-check.ts';
import { createUpdateInstaller } from '../services/update-install.ts';
import { readState } from '../services/update-package.ts';
import { fetchFilms, runsUpdate } from '../services/film-update.ts';
import { addLinkAsXtream } from '../screens/playlist-form-save.ts';
import { LITE } from '../content/lite-images.ts';
import { UPDATE_PUBLIC_KEY } from './update-key.ts';
import { createConfirmDialog } from '../screens/confirm-dialog.ts';
// Multi-device Android: the real module in the Android bundle, device-features.none.ts elsewhere.
import { createDeviceFeatures } from './device-features.ts';
import type { DeviceFeatures } from './device-features.ts';
import { createRecordedIndex } from '../services/recorded.ts';
import { createScheduler } from '../services/schedule.ts';
import type { Scheduler } from '../services/schedule.ts';
import { createRecorder } from '../services/recorder.ts';
import type { PlayerParams } from '../screens/live-tv-screen.ts';
import type { RecordLink } from '../services/recorder.ts';
import { createRecordingsScreen, RECORDINGS_SCREEN, RECORDING_PLAYER } from '../screens/recordings-screen.ts';
import { createRecordingPlayer } from '../screens/recording-player.ts';
import { createVodController } from '../player/vod-controller.ts';
import { createSlowChannelStore } from '../content/slow-channels.ts';
import { createLivePlaceStore } from '../content/live-place.ts';
import { createCategoryPrefsStore } from '../content/category-prefs.ts';
import type { CategoryPrefsStore } from '../content/category-prefs.ts';
import type { PlaybackEngine } from '../player/engine.ts';
import { createDiagLog } from '../storage/diag-log.ts';
import { createAccountInfoStore } from '../services/account-info.ts';
import type { AccountInfo, AccountInfoStore } from '../services/account-info.ts';
import { subscriptionLines } from '../screens/subscription-text.ts';
import type { DiagLog } from '../storage/diag-log.ts';
import { registerLiveScreens, textOpener } from '../screens/live-screens.ts';
import { createLiveKeyboardOverlay, LIVE_KEYBOARD, openLiveText } from '../screens/live-keyboard-overlay.ts';
import type { LiveKeyboardParams, OpenLiveText } from '../screens/live-keyboard-overlay.ts';
import { uiLanguage } from '../i18n/languages.ts';
import type { TextInputState } from '../screens/text-entry-overlay.ts';

/** A stored update downloads its start-up films this long after the start (services/film-update.ts). */
const FILM_WAIT_MS = 60000;

export interface AppDeps {
  platform: Platform;
  build: BuildInfo;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** Creates the playback engine (AVPlay on the TV); absent or null = no playback. */
  engineFactory?: (log: Logger) => PlaybackEngine | null;
  /** Starts the app again (update installed); absent = updates are only announced. */
  restart?: () => void;
  /** Tests: another update key. */
  updateKey?: string;
}

export interface AppContext {
  platform: Platform;
  build: BuildInfo;
  log: Logger;
  config: AppConfig;
  kv: KeyValueStore;
  /** null when the platform has no file storage. */
  catalogue: CatalogueStore | null;
  /** null when the platform has no secure key store: credentials must then not be saved. */
  secrets: SecretStore | null;
  /** null when WebCrypto PBKDF2 is unavailable: the PIN feature is then disabled. */
  pin: PinService | null;
  http: HttpClient;
  /** null when file storage or the secure key store is missing (no plaintext credential fallback). */
  playlists: PlaylistService | null;
  /** null without playlists. */
  epg: EpgService | null;
  /** Movies and series (Stage 6). */
  vod: VodService | null;
  lists: UserLists;
  /** Stage 11: My List (movies and series per account). */
  myList: MyList;
  /** Stage 14: hidden / reordered categories per account and type. */
  catPrefs: CategoryPrefsStore;
  /** CP1: measured floors (Tizen, Android) or limits (platforms without a memory API). */
  memory: MemoryPolicy;
  /** DI-1: persistent storage-integrity log (file store; survives restarts, release builds too). */
  diag: DiagLog;
  /** S2: Xtream account metadata per playlist (KV account.<id>). */
  accounts: AccountInfoStore;
  /** Stage 7B.2: viewing progress and watched marks. */
  progress: ProgressStore;
  /** Stage 7B.2: preferred audio / subtitle language. */
  trackPrefs: TrackPrefStore;
  /** Stage 7B.2 part 4: adult-content lock over the PIN service (null without PIN support). */
  parental: Parental | null;
  engine: PlaybackEngine | null;
  /** True while a text field owns the remote keys (system IME). */
  textInput: TextInputState;
  lifecycle: Lifecycle;
  /** AI-02: AI Intelligence Engine (idle until the user enables it; nothing depends on it). */
  ai: AiEngine;
  /** Start-up findings for diagnostics (capabilities missing, config fixes). */
  warnings: string[];
  startedAt: number;
  restart: (() => void) | null;
  updateKey: string;
}

/**
 * Stage 7E: free memory (MB) below which a guide download is stopped on the TV. Measured on the
 * UE50MU6100: about 420 MB free at Live TV start; the app stopped responding at about 120 MB.
 */
// CP1: guide floor in memory-policy.ts (Samsung 120 MB since A, Android 200 MB; measured platforms only).

/**
 * Stage 9: the decoded live catalogue of the active playlist stays in memory after Live TV closes,
 * so reopening it skips the 2.5–2.8 s file read and decode (TV, 21,986 channels). It is released
 * when free memory falls below WORK_FLOOR_MB (memory-policy.ts, 150 MB): above the ≈ 120 MB at which the app stopped
 * responding (Stage 7E) and below the 200 MB guide floor, which guards a download that keeps growing;
 * the cache does not grow. Channel files above memory-policy.ts LIVE_CACHE_MAX_CHARS (≈ 50,000 channels) are not kept;
 * without a memory measurement (CP1) the limit is lower and no floor is checked.
 */
const LIVE_CACHE_CHECK_MS = 10000;

/**
 * Stage 9: blocking file writes (catalogue updates) wait until no key was pressed for
 * WRITE_QUIET_MS, at most WRITE_MAX_WAIT_MS per call, and never while free memory is below
 * WORK_FLOOR_MB (pending pages would otherwise pile up). TV run 1: with the 200 MB guide
 * floor the gate was bypassed for 83 of 84 waits, because this TV usually has 156–200 MB free. See input-quiet.ts.
 */
const WRITE_QUIET_MS = 1500;
const WRITE_MAX_WAIT_MS = 5000;

export function createAppContext(deps: AppDeps): AppContext {
  const startedAt = deps.now();
  const log = createLogger(200, deps.now);
  const boot = log.child('boot');
  const warnings: string[] = [];
  const platform = deps.platform;

  let local = platform.localStore;
  if (!local) {
    local = createMemoryLocalStore();
    warnings.push('settings storage unavailable: settings are not saved');
  }
  // DI-1: storage-integrity events go to a small persistent log in the file store.
  const diag = createDiagLog(platform.fileStore, deps.now);
  const kv = createKeyValueStore(local, log.child('kv'), function (e, d) { diag.record(e, d); });
  const accounts = createAccountInfoStore(kv); // S2
  const cfg = loadConfig(kv);
  for (let i = 0; i < cfg.warnings.length; i++) {
    warnings.push('config: ' + cfg.warnings[i]);
  }
  const config = cfg.config;
  log.setLevel(config.logging.level);

  const catalogue = platform.fileStore
    ? createCatalogueStore(platform.fileStore,
      { budgetChars: config.storage.sectionBudgetChars, maxChars: config.storage.sectionMaxChars }, deps.now, log.child('catalogue'))
    : null;
  if (!catalogue) {
    warnings.push('file storage unavailable: catalogues cannot be cached');
  }

  // CP1 (R0 decision 4): without a secure store logins are kept in memory for this session only and
  // asked for again after a restart (Home, playlist form); never stored in plain text.
  const secrets = createSecretStore(platform.keyStore || createMemoryKeyStore());
  if (!secrets.persistent) {
    warnings.push('no secure key store: logins are kept for this session only');
  }
  const memory = createMemoryPolicy(platform);


  const http = createHttpClient({ xhrFactory: platform.xhrFactory, setTimer: deps.setTimer, clearTimer: deps.clearTimer });
  const lifecycle = createLifecycle(platform, log.child('lifecycle'));

  const playlists = catalogue && secrets
    ? createPlaylistService({
      kv: kv, catalogue: catalogue, secrets: secrets, http: http, now: deps.now, log: log.child('playlists'),
      // DI-1: list backup in the file store; without localStorage the list is protected, never empty.
      files: platform.fileStore, diag: diag, storagePersistent: !!platform.localStore,
      accounts: accounts,
      timers: { setTimer: deps.setTimer, clearTimer: deps.clearTimer },
      retry: { attempts: config.network.retryAttempts, delaysMs: DEFAULT_RETRY.delaysMs },
      limits: {
        requestTimeoutMs: config.network.requestTimeoutMs, maxResponseChars: config.network.maxResponseChars,
        maxPlaylistChars: config.network.maxPlaylistChars, idleTimeoutMs: config.network.streamIdleTimeoutMs,
        totalTimeoutMs: config.network.streamTotalTimeoutMs
      },
      liveCache: {
        maxChars: memory.liveCacheMaxChars, minFreeMB: memory.workFloorMB,
        memoryMB: memory.freeMB, checkMs: LIVE_CACHE_CHECK_MS
      }
    })
    : null;
  if (!playlists) {
    warnings.push('playlists unavailable: file storage is required');
  } else {
    // Interrupted-import detection and catalogue cleanup; runs in the background.
    playlists.recover().then(function (r) {
      if (r.interrupted || r.removedFiles) {
        boot.info('playlist recovery', { interrupted: r.interrupted, removedFiles: r.removedFiles });
      }
    }, function (e) { boot.warn('playlist recovery failed', undefined, e); });
  }

  const lists = createUserLists(kv);
  const myList = createMyList(kv, deps.now);
  const catPrefs = createCategoryPrefsStore(kv);
  const progress = createProgressStore(kv, deps.now);
  const trackPrefs = createTrackPrefs(kv);
  const epg = playlists && catalogue
    ? createEpgService({
      playlists: playlists, catalogue: catalogue, http: http, now: deps.now, log: log.child('epg'),
      timers: { setTimer: deps.setTimer, clearTimer: deps.clearTimer, now: deps.now },
      limits: {
        maxChars: config.network.maxPlaylistChars, idleTimeoutMs: config.network.streamIdleTimeoutMs,
        totalTimeoutMs: config.network.streamTotalTimeoutMs, pastHours: config.epg.pastHours, futureHours: config.epg.futureHours,
        maxPerChannel: config.epg.maxPerChannel, maxTotal: config.epg.maxProgrammes, staleMs: config.epg.staleHours * 3600000,
        defaultOffsetMin: config.epg.defaultOffsetMin, maxGzipBytes: config.epg.maxGzipMB * 1000000,
        // Stage 7E: stop a guide download before the TV runs out of memory (see epg-service.ts).
        minFreeMB: memory.guideFloorMB
      },
      memoryMB: memory.freeMB,
      // EPG-2: free country guides (epgshare01) for the channels the playlist's guides leave empty.
      freeGuides: function () { return freeGuidesOn(kv); },
      // EPG-3: the app language's country guide first (Dutch app → Dutch guide with Kijkwijzer).
      preferCountry: function () { return (LANGUAGE_COUNTRY[uiLangNow(kv, config.ui.language)] || '') + ',' + deviceCountry(platform); },
      // F: hidden Live TV categories get no guide (trimmed on hide, refreshed when shown again).
      hiddenOf: function (pid: string) { return createCategoryPrefsStore(kv).get(pid, 'live').hidden; },
      // L: with few channels shown, the panel guide per channel instead of its huge full export.
      perChannel: true,
      // O-app: official Moroccan schedules (Medi 1 TV, SNRT, Chada) when Moroccan channels are shown.
      officialGuides: true
    })
    : null;
  const vod = playlists && catalogue ? createVodService({ playlists: playlists, catalogue: catalogue, kv: kv, now: deps.now, log: log.child('vod') }) : null;
  let engine: PlaybackEngine | null = null;
  try {
    engine = deps.engineFactory ? deps.engineFactory(log.child('avplay')) : null;
  } catch (e) {
    boot.warn('playback engine could not be created', undefined, e);
  }
  if (!engine) {
    warnings.push('video playback unavailable on this platform');
  } else {
    boot.info('player capabilities', engineCapabilities(engine) as unknown as Record<string, unknown>); // CP1
  }

  // PIN record in the key manager (Stage 4B P4); without WebCrypto or a key store the feature is off.
  const pinKeys = platform.keyStore;
  const pin = platform.crypto && pinKeys
    ? createPinService(platform.crypto, pinKeys, kv, {
      iterations: config.security.pinIterations,
      maxAttempts: config.security.pinMaxAttempts,
      lockoutMs: config.security.pinLockoutMs
    }, deps.now, log.child('parental'), {
      wipeContent: function () { return playlists ? playlists.removeAll() : Promise.resolve(); }
    })
    : null;
  if (!pin) {
    warnings.push(platform.crypto ? 'secure key store unavailable: parental PIN disabled' : 'WebCrypto PBKDF2 unavailable: parental PIN disabled');
  } else {
    pin.load().then(function (st) {
      boot.info('parental state', { state: st });
    }, function () { /* load never rejects */ });
  }

  for (let j = 0; j < warnings.length; j++) {
    boot.warn(warnings[j]);
  }
  boot.info('context ready', { platform: platform.name, capabilities: platform.capabilities(), build: deps.build.mode });

  return {
    platform: platform, build: deps.build, log: log, config: config, kv: kv,
    catalogue: catalogue, secrets: secrets, pin: pin, parental: pin ? createParental(pin, kv, deps.now) : null, http: http, playlists: playlists, epg: epg, vod: vod, lists: lists, myList: myList, catPrefs: catPrefs, memory: memory, diag: diag, accounts: accounts, progress: progress, trackPrefs: trackPrefs, engine: engine,
    textInput: { active: false }, lifecycle: lifecycle,
    // AI-02: created idle; provider credentials live in the platform key store (ai_key_* /
    // ai_session_*), switches, consent and routes in KV ai.settings, the cache in the file store
    // (ai-cache.json). All off by default.
    ai: createAiEngine({
      kv: kv, keyStore: platform.keyStore, files: platform.fileStore, xhrFactory: platform.xhrFactory,
      log: log.child('ai'), now: deps.now, setTimer: deps.setTimer, clearTimer: deps.clearTimer
    }),
    warnings: warnings, startedAt: startedAt,
    restart: deps.restart || null, updateKey: deps.updateKey === undefined ? UPDATE_PUBLIC_KEY : deps.updateKey
  };
}

/**
 * DI-1.1: read-only "Playlist storage" and "Recent storage events" sections of the diagnostics
 * screen. Uses only the measured StorageReport and the privacy-filtered persistent log; anything
 * not verified is shown as UNKNOWN.
 */
export function storageDiagnostics(ctx: AppContext, rep: StorageReport | null, t: Translate): DiagnosticsSection[] {
  const unknown = t('diag.unknown');
  const lines: Array<{ label: string; value: string }> = [];
  if (!ctx.playlists) {
    lines.push({ label: t('diag.state'), value: t('diag.state.unavailable', { problem: 'no-service' }) });
  } else if (!rep) {
    lines.push({ label: t('diag.state'), value: unknown });
    lines.push({ label: t('diag.listCount'), value: unknown });
    lines.push({ label: t('diag.backup'), value: unknown });
    lines.push({ label: t('diag.backupCount'), value: unknown });
    lines.push({ label: t('diag.integrity'), value: unknown });
  } else {
    const st = rep.state === 'healthy' ? t('diag.state.healthy') : rep.state === 'unknown' ? unknown : t('diag.state.' + rep.state, { problem: rep.problem || '' });
    lines.push({ label: t('diag.state'), value: st });
    lines.push({ label: t('diag.listCount'), value: rep.listEntries === null ? unknown : String(rep.listEntries) });
    lines.push({ label: t('diag.backup'), value: rep.backup === 'unknown' ? unknown : t('diag.backup.' + rep.backup) });
    lines.push({ label: t('diag.backupCount'), value: rep.backupEntries === null ? unknown : String(rep.backupEntries) });
    lines.push({ label: t('diag.integrity'), value: rep.integrity === 'unknown' ? unknown : t('diag.integrity.' + rep.integrity) });
  }
  const ev = ctx.diag.entries();
  let last = '';
  for (let i = ev.length - 1; i >= 0 && !last; i--) {
    if (ev[i].e === 'backup-written') { last = formatDateTime(ev[i].t); }
  }
  lines.push({ label: t('diag.lastBackup'), value: last || unknown });
  const rows: string[] = [];
  for (let j = ev.length - 1; j >= 0; j--) {
    const d = ev[j].d;
    const parts: string[] = [];
    if (d) { for (const k in d) { if (Object.prototype.hasOwnProperty.call(d, k)) { parts.push(k + '=' + String(d[k])); } } }
    rows.push(formatDateTime(ev[j].t) + '  ' + ev[j].e + (parts.length ? '  ' + parts.join(' ') : ''));
  }
  return [
    { title: t('diag.storage'), lines: lines, position: 'top' }, // DI-1.1: always visible
    { title: t('diag.events', { n: ev.length }), lines: [], rows: rows.length ? rows : [t('diag.noEvents')] }
  ];
}

export interface StartedApp {
  router: Router;
  keyRouter: KeyRouter;
  /** Stage 9: gate that holds blocking file writes back while keys are pressed (diagnostics). */
  writeGate: InputQuiet;
  registeredKeys: string[];
  stop(): void;
}

function yesNo(v: boolean): string {
  return v ? 'yes' : 'no';
}

/** Registers screens and keys and shows the root screen. */
export interface StartTimers {
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export function startApp(ctx: AppContext, host: ScreenHost, doc: Document, now: () => number, timers?: StartTimers, whenFree?: (fn: () => void) => void): StartedApp {
  const log = ctx.log.child('app');
  // The screen on top, for the phone tab bar (multi-device Android): told whenever a screen is shown.
  const topWatch: { fn: ((id: string) => void) | null } = { fn: null };
  const watchedHost: ScreenHost = {
    createLayer: function (id: string, overlay: boolean) {
      const layer = host.createLayer(id, overlay);
      if (overlay) { return layer; }
      const screen = id.replace(/-\d+$/, ''); // the router names layers <screen>-<n>
      return {
        element: layer.element,
        show: function () { layer.show(); if (topWatch.fn) { topWatch.fn(screen); } },
        hide: function () { layer.hide(); },
        remove: function () { layer.remove(); }
      };
    }
  };
  const router = createRouter(watchedHost, ctx.log.child('router'));

  router.register('diagnostics', function (_params, nav) {
    let storageRep: StorageReport | null = null; // DI-1.1: last read-only report for this screen
    let disk: string = ctx.platform.storage ? 'reading…' : 'unknown'; // device storage (free of total)
    return createDiagnosticsScreen(doc, {
      title: 'Diagnostics · build ' + ctx.build.version + ' (' + ctx.build.mode + ')',
      lines: function () {
        const info = ctx.platform.info();
        const caps = ctx.platform.capabilities();
        const mem = ctx.platform.memory();
        return [
          { label: 'Platform', value: info.name + ' ' + info.platformVersion },
          { label: 'Viewport', value: info.width + ' × ' + info.height },
          { label: 'Video (AVPlay)', value: yesNo(caps.avplay) },
          { label: 'File storage', value: yesNo(caps.fileStore) },
          { label: 'Secure key store', value: yesNo(caps.secureKeyStore) },
          { label: 'WebCrypto', value: yesNo(caps.webCrypto) },
          { label: 'Remote keys', value: yesNo(caps.keyRegistration) },
          { label: 'Free memory', value: mem.availableMB >= 0 ? mem.availableMB + ' MB of ' + mem.totalMB + ' MB' : 'unknown' },
          { label: 'Free storage', value: disk },
          { label: 'Network', value: ctx.lifecycle.online() ? 'online' : 'offline' },
          { label: 'Warnings', value: ctx.warnings.length ? ctx.warnings.join('; ') : 'none' }
        ];
      },
      recentLog: function () {
        const entries = ctx.log.entries().slice(-8);
        const out: string[] = [];
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          out.push(e.level.toUpperCase() + ' ' + (e.component ? e.component + ': ' : '') + e.msg);
        }
        return out;
      },
      // DI-1.1: read-only storage report (fresh reads only; see PlaylistService.storageReport).
      refresh: function () {
        const diskRead = ctx.platform.storage ? ctx.platform.storage().then(function (units) {
          const parts: string[] = [];
          for (let i = 0; i < units.length; i++) {
            const u = units[i];
            parts.push(u.type.toLowerCase() + ' ' + (u.availableMB >= 0 ? u.availableMB + ' MB' : '?') + ' of ' + (u.totalMB >= 0 ? u.totalMB + ' MB' : '?'));
          }
          disk = parts.length ? parts.join('; ') : 'unknown';
          ctx.log.info('diagnostics: storage', { units: parts.join('; '), memory: ctx.platform.memory().availableMB + ' of ' + ctx.platform.memory().totalMB + ' MB' });
        }, function () { disk = 'unknown'; }) : Promise.resolve();
        if (!ctx.playlists) { return diskRead; }
        return Promise.all([diskRead, ctx.playlists.storageReport().then(function (r) { storageRep = r; }, function () { storageRep = null; })]).then(function () { /* both read */ });
      },
      speed: { label: t('speed.title'), open: function () { nav.push('speed-test'); } },
      sections: function () { return storageDiagnostics(ctx, storageRep, t); }
    }, nav);
  });
  /** A recording uses the account's only connection (set below where recording exists). */
  let recBusy: (playlistId: string) => boolean = function () { return false; };
  // Speed test (owner, 2026-12-02): internet (Cloudflare) and the provider; only when the viewer starts it.
  router.register('speed-test', function (_params, nav) {
    const pid = ctx.playlists ? ctx.playlists.activeId() : null;
    return createSpeedScreen({
      doc: doc, t: t,
      speed: { xhrFactory: ctx.platform.xhrFactory, now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer },
      /** A movie from the middle of the list (no adult title). */
      source: function () {
        const vod = ctx.vod;
        if (!vod || !pid || !vod.supported(pid) || recBusy(pid)) { return Promise.resolve(null); }
        // A running list or guide update would share the line.
        vod.abortRefresh();
        return vod.load(pid, 'movie').then(function (l): Promise<string | null> | null {
          if (l.status !== 'ok' || !l.view.total) { return null; }
          const pos: number[] = [];
          const mid = Math.floor(l.view.total / 2);
          for (let i = 0; i < 20 && mid + i < l.view.total; i++) { pos.push(mid + i); }
          return l.view.ensure(pos).then(function (): Promise<string | null> | null {
            for (let i = 0; i < pos.length; i++) {
              const it = l.view.item(pos[i]);
              if (it && !it.adult) { return vod.resolve(pid, vod.movieRef(pid, it)).then(function (s) { return s ? s.url : null; }); }
            }
            return null;
          });
        });
      },
      facts: function () {
        const kind = ctx.platform.networkType ? ctx.platform.networkType() : Promise.resolve('');
        return kind.then(function (k) {
          const out: Array<{ label: string; value: string }> = [];
          if (k) { out.push({ label: t('speed.network'), value: k === 'ETHERNET' ? t('speed.cable') : k === 'WIFI' ? 'Wi-Fi' : k }); }
          const acc = pid ? ctx.accounts.get(pid) : null;
          if (acc && acc.maxConnections) { out.push({ label: t('speed.connections'), value: String(acc.maxConnections) }); }
          return out;
        });
      },
      log: function (n, p) { ctx.log.info('speed test', { netMbps: n, providerMbps: p }); }
    }, nav);
  });
  router.register('exit-dialog', function (_params, nav) {
    return createExitDialog(doc, nav, function () { ctx.lifecycle.exit(); });
  });
  router.setRootBackHandler(function () { router.openOverlay('exit-dialog'); });
  const tm = timers || { setTimer: function (fn: () => void, ms: number) { return setTimeout(fn, ms); }, clearTimer: function (h: unknown) { clearTimeout(h as number); } };
  // Stage 7B.2: the language can change at run time (Settings); every screen calls through `t`.
  let lang: UiLanguage = ctx.config.ui.language;
  let table = createTranslator(lang);
  // Theme system: the visual theme (a class on <html>; inline colours follow through themeColor) and
  // the Home layout, both app-wide, stored in the config override next to the language. Missing or
  // invalid values fall back to the original look (the config check already did so).
  let theme: ThemeId = normalizeTheme(ctx.config.ui.theme);
  let homeLayout: HomeLayout = ctx.config.ui.homeLayout === 'm3u' ? 'm3u' : 'original';
  setActiveTheme(theme);
  applyThemeClass(doc.documentElement, theme);
  const t: Translate = function (key, params) { return table(key, params); };
  // Multi-device Android (D2-D7): TV or phone layout, chosen once at the first launch, and the phone
  // tab bar. Null outside the Android bundle, and on an APK that cannot turn the screen (before
  // 0.3.11), which keeps the TV page. Created early so the stored layout applies before any screen.
  let devices: DeviceFeatures | null = createDeviceFeatures({
    doc: doc, t: t, lang: function () { return lang; },
    control: ctx.platform.device, stored: ctx.config.ui.device, router: router, playlists: ctx.playlists,
    save: function (l) { return saveUi('device', l); }, log: log
  });
  if (devices) { topWatch.fn = devices.watchTop; }
  /**
   * S2: subscription rows for one playlist. The stored account record; for playlists imported
   * before S2, the expiry from the last update (TV clock; no status). M3U: not available.
   */
  function subscriptionFor(playlistId: string, detailed: boolean): Array<{ label: string; value: string }> {
    const pl = ctx.playlists;
    const def = pl ? pl.get(playlistId) : null;
    if (!def) { return []; }
    let info: AccountInfo | null = ctx.accounts.get(playlistId);
    const ls = def.lastStatus;
    if (!info && def.kind === 'xtream' && ls && typeof ls.expiresAt === 'number' && ls.expiresAt >= 946684800000 && ls.expiresAt < 4102444800000) {
      info = { expiry: { kind: 'date', at: ls.expiresAt }, status: '', trial: !!ls.trial, maxConnections: ls.maxConnections || null, checkedAt: ls.at, clock: { source: 'device', offsetMs: 0, reason: 'no-server-time' } };
    }
    return subscriptionLines(def.kind, info, now(), t, detailed);
  }
  /** TV guide reminders: stored in KV, checked every 30 s while any is set (no timer otherwise). */
  const reminderStore = ctx.playlists && ctx.epg ? createReminderStore(ctx.kv, now) : null;
  const reminders: ReminderStore | null = reminderStore ? {
    list: reminderStore.list, has: reminderStore.has, remove: reminderStore.remove, due: reminderStore.due,
    add: function (r: Reminder) { const ok = reminderStore.add(r); if (ok) { armReminders(); } return ok; }
  } : null;
  // Assigned once the router and dialogs exist (below); until then adding a reminder only stores it.
  let armReminders: () => void = function () { /* not started yet */ };
  /** S3: the last-channel start-up option, where Live TV can play (engine + Live TV screens). */
  const resumePlaylists = ctx.playlists;
  const resume = resumePlaylists && ctx.engine && ctx.epg ? createResumeLive({
    kv: ctx.kv, playlists: resumePlaylists, lists: ctx.lists, parental: ctx.parental,
    memoryLow: function () { return ctx.memory.low(); }, hasPlayer: true,
    now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, log: ctx.log.child('resume'),
    text: function (name: string) { return { title: t('resume.title', { name: name }), body: t('resume.cancel') }; },
    rootScreen: 'home',
    ui: {
      top: function () { const s = router.stack(); return s.length ? s[s.length - 1] : null; },
      overlay: function () { return router.overlay(); },
      openToast: function (title: string, body: string, cancel: () => void) {
        const tp: ResumeToastParams = { title: title, body: body, cancel: cancel };
        router.openOverlay('resume-toast', tp as unknown as Record<string, unknown>);
      },
      closeToast: function () { if (router.overlay() === 'resume-toast') { router.closeOverlay(); } },
      openLive: function (playlistId: string, channelId: string) { router.push('live-tv', { playlistId: playlistId, resume: { channelId: channelId } }); }
    }
  }) : null;
  /** Settings → About: version, platform, screen, storage (S1: shown on the About screen). */
  function aboutLines(): Array<{ label: string; value: string }> {
    const info = ctx.platform.info();
    const caps = ctx.platform.capabilities();
    return [
      { label: t('set.version'), value: ctx.build.version + (ctx.build.mode === 'release' ? '' : ' (' + ctx.build.mode + ')') },
      { label: t('set.platform'), value: info.name + ' ' + info.platformVersion },
      { label: t('set.screen'), value: info.width + ' × ' + info.height },
      { label: t('set.storage'), value: caps.fileStore ? t('set.storageFiles') : t('set.storageNone') }
    ];
  }
  /** Stores one ui setting in the config override (the other stored settings are kept). False = not saved. */
  function saveUi(key: string, value: string): boolean {
    try {
      const cur = ctx.kv.get<Record<string, unknown> | null>('config', function (x): x is Record<string, unknown> | null { return !!x && typeof x === 'object'; }, null) || {};
      const ui = cur.ui && typeof cur.ui === 'object' ? cur.ui as Record<string, unknown> : {};
      const next: Record<string, unknown> = {};
      for (const k in cur) { if (Object.prototype.hasOwnProperty.call(cur, k)) { next[k] = cur[k]; } }
      const nui: Record<string, unknown> = {};
      for (const k in ui) { if (Object.prototype.hasOwnProperty.call(ui, k)) { nui[k] = ui[k]; } }
      nui[key] = value;
      next.ui = nui;
      return saveConfigOverride(ctx.kv, next).length === 0;
    } catch (e) {
      return false; // storage errors never stop the change for this session
    }
  }
  function setLanguage(l: UiLanguage): void {
    if (l === lang) { return; }
    if (!saveUi('language', l)) { log.warn('language not saved'); }
    lang = l;
    table = createTranslator(l);
    router.resetTo('home');
    router.push('settings');
  }
  /** Visual theme: one class on <html>; the screens are rebuilt so inline colours follow (no restart). */
  function setTheme(id: ThemeId): void {
    if (id === theme) { return; }
    if (!saveUi('theme', id)) { log.warn('theme not saved'); }
    theme = id;
    setActiveTheme(id);
    applyThemeClass(doc.documentElement, id);
    log.info('visual theme', { theme: id });
    router.resetTo('home');
    router.push('settings', { row: 'theme-' + id });
  }
  /** Home layout: Home is rebuilt in the other layout; account, playlists and player are untouched. */
  function setHomeLayout(id: HomeLayout): void {
    if (id === homeLayout) { return; }
    if (!saveUi('homeLayout', id)) { log.warn('home layout not saved'); }
    homeLayout = id;
    log.info('home layout', { layout: id });
    router.resetTo('home');
    router.push('settings', { row: 'layout-' + id });
  }
  // Stage 5 keyboard strategy: the system keyboard where available (Samsung IME on Tizen, the
  // Android keyboard, which also offers Paste), the app keyboard otherwise.
  const preferIme = (ctx.platform.name === 'tizen' || ctx.platform.name === 'android') && ctx.config.ui.keyboard === 'auto';
  // Playlists by MAC address: asked for when the app starts, when it comes back and on the Add forms.
  const linkStore = ctx.platform.keyStore;
  const device = ctx.playlists && ctx.ai.pairing && linkStore && linkStore.persistent && pairingCryptoAvailable()
    ? createDeviceLink({ http: ctx.ai.pairing.http, baseUrl: ctx.ai.pairing.baseUrl, keyStore: linkStore }) : null;
  // Update check against the website's version file (Settings → About; automatically once a day).
  // EliteStream Lite (weak Android boxes) updates from its own channel, with the light look.
  const updateApp = ctx.platform.name === 'tizen' ? 'samsung' : ctx.platform.name === 'android' ? (LITE ? 'lite' : 'android') : '';
  const updates = ctx.ai.pairing && updateApp ? createUpdateChecker({
    http: ctx.ai.pairing.http, baseUrl: ctx.ai.pairing.baseUrl, kv: ctx.kv, now: now, version: ctx.build.version, app: updateApp, lang: function () { return lang; }
  }) : null;
  function updateDialog(title: string, paragraphs: string[], buttons: DialogButton[]): void {
    router.openOverlay('confirm', { title: title, paragraphs: paragraphs, buttons: buttons, variant: 'ss-dialog--programme' } as unknown as Record<string, unknown>);
  }
  function updateText(i: UpdateInfo, current: string): string[] {
    return [t('upd.yours', { version: current })].concat(i.notes.map(function (n) { return '• ' + n; })).concat(canInstall(i) ? [] : [t('upd.where', { page: DOWNLOAD_PAGE })]);
  }
  // "Update now": the signed package is stored, then the app starts again with it.
  const local = ctx.platform.localStore;
  const restart = ctx.restart;
  const installer = updates && ctx.ai.pairing && restart && local && ctx.platform.fileStore && /^[0-9a-f]{64}$/.test(ctx.updateKey) ? createUpdateInstaller({
    http: ctx.ai.pairing.http, baseUrl: ctx.ai.pairing.baseUrl, files: ctx.platform.fileStore, local: local, key: ctx.updateKey, app: updateApp, current: ctx.build.version
  }) : null;
  const UPDATE_PROGRESS = 'update-progress';
  router.register(UPDATE_PROGRESS, function (p, nav) { return createConfirmDialog(doc, p as unknown as ConfirmParams, nav); });
  function canInstall(i: UpdateInfo): boolean { return !!installer && i.direct; }
  function updateNow(i: UpdateInfo): DialogButton[] {
    const inst = installer;
    if (!inst || !i.direct) { return []; }
    return [{ label: t('upd.now'), run: function () {
      const title = t('upd.new', { version: i.version });
      const close = [{ label: t('common.close') }];
      if (recorder && recorder.active()) { updateDialog(title, [t('upd.recording')], close); return; }
      router.openOverlay(UPDATE_PROGRESS, { title: title, paragraphs: [t('upd.loading'), t('upd.loadingHint')], buttons: close });
      inst.install(i.version).then(undefined, function (): InstallResult { return 'offline'; }).then(function (r) {
        // Message closed (or another one opened): the viewer went on; a stored update waits for the next start.
        if (router.overlay() !== UPDATE_PROGRESS) { return; }
        router.closeOverlay();
        if (r !== 'ok') { updateDialog(title, [t(r === 'offline' ? 'upd.offline' : 'upd.failed')], close); return; }
        if (recorder && recorder.active()) { updateDialog(title, [t('upd.next')], close); return; }
        if (ctx.engine) { ctx.engine.stop(); }
        if (restart) { restart(); }
      });
    } }];
  }
  const updateRows = updates ? {
    auto: updates.auto, setAuto: updates.setAuto,
    open: function (done: () => void): void {
      updates.check().then(undefined, function (): UpdateResult { return { state: 'offline' }; }).then(function (r) {
        done();
        const st = router.stack();
        if (router.overlay() || st[st.length - 1] !== 'settings') { return; } // the viewer went on
        const close = [{ label: t('common.close') }];
        if (r.state === 'new') { updateDialog(t('upd.new', { version: r.info.version }), updateText(r.info, updates.current), updateNow(r.info).concat(close)); return; }
        updateDialog(t('upd.check'), [r.state === 'latest' ? t('upd.latest', { version: updates.current }) : r.state === 'none' ? t('upd.none') : t('upd.offline')], close);
      });
    }
  } : null;
  let askAgain = false;
  let deviceLook: () => Promise<'offline' | 'none' | 'found'> = function () { return Promise.resolve('none'); };
  if (device && ctx.playlists) {
    const link = device;
    const store = ctx.playlists;
    const later: Record<string, boolean> = {};
    const offer = function (r: ReceivedPlaylist): void {
      let saving = false;
      // An M3U link that is an Xtream login: many providers answer such a download with HTTP 884.
      const x = r.input.kind === 'm3u' ? xtreamFromLink(r.input.url || '') : null;
      const asXtream: PlaylistInput | null = x
        ? { name: r.input.name, kind: 'xtream', server: x.server, username: x.username, password: x.password, epgUrl: r.input.epgUrl, liveFormat: r.input.liveFormat } : null;
      // `m3u`: with "Add as Xtream account", the link itself when the server does not speak Xtream.
      const add = function (input: PlaylistInput, m3u?: PlaylistInput): void {
        if (saving) { return; }
        saving = true;
        (m3u ? addLinkAsXtream(store, input, m3u) : store.add(input)).then(function (res) {
          if (!res.ok) { failed(t('form.err.' + res.code, { max: MAX_PLAYLISTS })); return; }
          link.done(r.id);
          const st = router.stack();
          const go = { id: res.playlist.id, autoRefresh: true };
          if (st[st.length - 1] === 'playlist-form') { router.replace('playlist-details', go); } else { router.push('playlist-details', go); }
        }, function () { failed(t('form.err.storage')); });
      };
      const cp: ConfirmParams = {
        title: t('device.received'),
        variant: 'ss-dialog--programme',
        paragraphs: [r.input.name + (r.host && r.host !== r.input.name ? ' · ' + r.host : ''), t('kind.' + r.input.kind)].concat(asXtream ? [t('form.xtLinkText')] : []),
        buttons: ((asXtream ? [
          { label: t('form.xtLinkUse'), run: function () { add(asXtream, r.input); } },
          { label: t('form.xtLinkKeep'), run: function () { add(r.input); } }
        ] : [{ label: t('device.add'), run: function () { add(r.input); } }]) as DialogButton[]).concat([
          { label: t('device.later') },
          { label: t('pair.discard'), run: function () { link.done(r.id); } }
        ])
      };
      later[r.id] = true; // asked once per session, unless it could not be saved
      router.openOverlay('confirm', cp as unknown as Record<string, unknown>);
      function failed(text: string): void {
        later[r.id] = false;
        if (!router.overlay()) { router.openOverlay('confirm', { title: t('device.received'), paragraphs: [text], buttons: [{ label: t('common.close') }] } as unknown as Record<string, unknown>); }
      }
    };
    deviceLook = function () {
      return link.check().then(function (l) {
        if (!l) { return 'offline'; }
        const st = router.stack();
        const top = st[st.length - 1];
        // Never over something that is being watched or another dialog.
        if (router.overlay() || top === 'player' || top === 'vod-player' || top === 'live-tv') { return 'none'; }
        const inForm = top === 'playlist-form';
        for (let i = 0; i < l.length; i++) { if (!later[l[i].id] || (inForm && askAgain)) { askAgain = false; offer(l[i]); return 'found'; } }
        return 'none';
      });
    };
  }
  if (ctx.playlists) {
    // AI-02: the Add M3U / Add Xtream forms show the phone pairing QR code next to the fields.
    const formPairing = ctx.ai.pairing && pairingCryptoAvailable() ? ctx.ai.pairing : null;
    registerPlaylistScreens(router, {
      phoneScreen: function (id, deps, p, nav) { return devices ? devices.screen(id, deps, p, nav) : null; },
      doc: doc, playlists: ctx.playlists, t: t, now: now,
      setTimer: tm.setTimer, clearTimer: tm.clearTimer, openText: textOpener(preferIme), live: !!ctx.epg, vod: !!ctx.vod,
      epgService: ctx.epg, vodService: ctx.vod,
      subscription: function (pid: string) { return subscriptionFor(pid, true); },
      devicePanel: device ? function (ev: PairPanelEvents) {
        askAgain = true; // opening the form asks once more for what was put off
        return createDevicePanel({ doc: doc, t: t, link: device, look: function () { return deviceLook(); }, now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, qrMaxPx: 300 }, ev);
      } : undefined,
      pairPanel: formPairing ? function (purpose: PairPurpose, ev: PairPanelEvents) {
        return createPairPanel({
          doc: doc, t: t, http: formPairing.http, baseUrl: formPairing.baseUrl, purpose: purpose, now: now,
          setTimer: tm.setTimer, clearTimer: tm.clearTimer, qrMaxPx: 420, embedded: true
        }, ev);
      } : undefined
    });
  }
  // Live search (2026-11-29): the docked keyboard panel for the Movies / Series / Live TV search.
  // Remote-driven; touch screens (Android) keep the text keyboard.
  const liveText: OpenLiveText | undefined = ctx.platform.name === 'android' ? undefined : openLiveText;
  if (liveText) {
    router.register(LIVE_KEYBOARD, function (p, nav) {
      return createLiveKeyboardOverlay({ doc: doc, t: t, setTimer: tm.setTimer, clearTimer: tm.clearTimer }, p as unknown as LiveKeyboardParams, nav);
    });
  }
  // Recording a live channel to a USB drive (Samsung only): its own HLS connection, so zapping goes on.
  const recPlaylists = ctx.playlists;
  const recDrive = ctx.platform.recordDrive || null;
  const recorded = recDrive ? createRecordedIndex(ctx.kv, recDrive) : null;
  const recorder = recPlaylists && recDrive && ctx.engine ? createRecorder({
    drive: recDrive, xhrFactory: ctx.platform.xhrFactory,
    resolve: function (pid, ch) {
      const ref = ch.streamRef;
      return ref.kind === 'xtream' ? recPlaylists.resolveStream(pid, { kind: 'xtream', type: 'live', id: ref.id, ext: 'm3u8' }) : Promise.resolve(null);
    },
    memoryLow: function () { return ctx.memory.low(); },
    saved: function (r) { if (recorded) { recorded.add(r); } },
    now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, log: ctx.log.child('record')
  }) : null;
  // Start-up film through "Update now" (services/film-update.ts): an app that runs as a stored update
  // downloads the films it expects a while after the start, never while recording. Played from the
  // next start; until then (and on any failure) the installed film plays.
  const filmFiles = ctx.platform.films;
  const filmLocal = ctx.platform.localStore;
  const filmPairing = ctx.ai.pairing;
  if (filmFiles && filmLocal && filmPairing && runsUpdate(filmLocal, ctx.build.version)) {
    tm.setTimer(function () {
      fetchFilms({
        http: filmPairing.http, baseUrl: filmPairing.baseUrl, local: filmLocal, files: filmFiles, films: ctx.build.films,
        quiet: function () { return !(recorder && recorder.active()); }
      }).then(function (stored) {
        if (stored.length) { ctx.log.info('films stored', { films: stored.join(' ') }); }
      }, function () { /* the installed film stays */ });
    }, FILM_WAIT_MS);
  }
  let recLink: RecordLink | null = null;
  let schedule: Scheduler | null = null;
  if (recorder) {
    const rec = recorder;
    // Unknown counts as one: a second stream would drop the first (TV, 2026-12-03).
    const single = function (playlistId: string): boolean {
      const acc = ctx.accounts.get(playlistId);
      const def = recPlaylists ? recPlaylists.get(playlistId) : null;
      const max = acc && acc.maxConnections !== null ? acc.maxConnections : def && def.lastStatus ? def.lastStatus.maxConnections : 0;
      return !max || max < 2;
    };
    let watched = '';
    const link: RecordLink = {
      watching: function (playlistId, channelId) { watched = channelId ? playlistId + '@' + channelId : ''; },
      session: function (playlistId, channelId) { return single(playlistId) ? rec.session(playlistId, channelId) : ''; },
      busy: function (playlistId, channelId) {
        const s = rec.state();
        return (s.phase === 'starting' || s.phase === 'recording') && s.playlistId === playlistId && s.channelId !== channelId && single(playlistId);
      },
      ask: function (run) {
        const cp: ConfirmParams = {
          title: t('rec.switchTitle'), paragraphs: [t('rec.switchText', { name: rec.state().channel })],
          buttons: [{ label: t('rec.keep') }, { label: t('rec.stop'), run: function () { rec.stop(); run(); } }]
        };
        router.openOverlay('confirm', cp as unknown as Record<string, unknown>);
      }
    };
    recLink = link;
    recBusy = function (playlistId) { return link.busy(playlistId, ''); };
    router.setPushGuard(function (id, params) {
      let cid = '';
      if (id === 'player') {
        const pp = params as unknown as PlayerParams;
        const c = pp.index.channels[pp.list[pp.pos]];
        cid = c ? c.id : '';
      } else if (id !== 'vod-player') { return true; }
      if (!link.busy(String(params.playlistId), cid)) { return true; }
      link.ask(function () { router.push(id, params); });
      return false;
    });
    // What is on screen now and uses the account's only connection.
    const inTheWay = function (playlistId: string, channelId: string): boolean {
      const st = router.stack();
      const top = st[st.length - 1];
      return single(playlistId) && ctx.lifecycle.visible() && (top === 'player' || top === 'vod-player' || top === 'live-tv' || top === 'tv-guide') &&
        !(top === 'player' && watched === playlistId + '@' + channelId);
    };
    const sched = createScheduler({
      kv: ctx.kv, recorder: rec, now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, log: ctx.log.child('schedule'),
      warn: function (job, busy) {
        if (router.overlay()) { return false; }
        const show = function (noDrive: boolean): void {
          if (router.overlay() || !sched.has(job.playlistId, job.channelId, job.start)) { return; }
          const text = [t('rem.text', { title: job.title || job.channel, channel: job.channel })];
          if (noDrive) { text.push(t('rec.end.no-usb')); }
          if (busy) { text.push(t('sched.busy', { name: busy })); } else if (inTheWay(job.playlistId, job.channelId)) { text.push(t('sched.switch')); }
          const cancel = { label: t('prog.unrecord'), run: function () { sched.remove(job.playlistId, job.channelId, job.start); } };
          const cp: ConfirmParams = {
            title: t('sched.soon'), paragraphs: text,
            buttons: busy ? [{ label: t('rec.keep') }, { label: t('sched.prefer'), run: function () { sched.prefer(job); } }] : [{ label: t('common.close') }, cancel]
          };
          router.openOverlay('confirm', cp as unknown as Record<string, unknown>);
        };
        rec.drive.check().then(function (c) { show(c !== 'ready'); }, function () { show(true); });
        return true;
      },
      takeOver: function (job) {
        if (!inTheWay(job.playlistId, job.channelId)) { return false; }
        return router.push('live-tv', { playlistId: job.playlistId, resume: { channelId: job.channelId } });
      }
    });
    schedule = sched;
    router.register(RECORDINGS_SCREEN, function (_p, nav) { return createRecordingsScreen({ doc: doc, t: t, recorder: rec, schedule: sched }, nav); });
    router.register(RECORDING_PLAYER, function (p, nav) {
      return createRecordingPlayer({
        doc: doc, t: t, lifecycle: ctx.lifecycle, setTimer: tm.setTimer, clearTimer: tm.clearTimer,
        createController: function (name) {
          return createVodController({
            engine: ctx.engine, now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer,
            prepareTimeoutMs: ctx.config.player.prepareTimeoutMs, log: ctx.log.child('recording'),
            resolve: function () { return rec.drive.uri(name).then(function (u) { return u ? { url: u, type: 'ts' as const, live: false } : null; }); }
          });
        }
      }, p as unknown as { name: string; title: string }, nav);
    });
  }
  if (ctx.playlists && ctx.epg) {
    registerLiveScreens(router, {
      phoneScreen: function (id, deps, p, nav) { return devices ? devices.screen(id, deps, p, nav) : null; },
      touchControls: function (api) { return devices ? devices.playerControls(api) : null; },
      doc: doc, t: t, playlists: ctx.playlists, epg: ctx.epg, lists: ctx.lists, lifecycle: ctx.lifecycle, engine: ctx.engine,
      textInput: ctx.textInput, preferIme: preferIme, openLiveText: liveText, touch: ctx.platform.name === 'android',
      phoneLayout: function () { return !!devices && devices.phoneLayout(); }, now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, log: ctx.log, parental: ctx.parental,
      // Stage 14: Manage categories (not opened below the 150 MB floor).
      catPrefs: ctx.catPrefs, place: createLivePlaceStore(ctx.kv), slow: createSlowChannelStore(ctx.kv, now), memoryMB: ctx.memory.freeMB, minFreeMB: ctx.memory.workFloorMB,
      // AI-08: AI info in the TV guide and Live TV (Red key / "AI info"); off until set up.
      ai: ctx.ai,
      reminders: reminders,
      schedule: schedule,
      recorded: recorder ? recorded : null,
      recorder: recorder,
      recLink: recLink,
      // Stage 7E: the focused channel plays in the details column once the focus rested 0.7 s
      // (+0.12 s info delay); the TV's single decoder, so nothing else plays meanwhile.
      preview: { debounceMs: 350, quietMs: 600 },
      player: {
        bufferSec: ctx.config.player.liveBufferSec, prepareTimeoutMs: ctx.config.player.prepareTimeoutMs, prepareStallMs: ctx.config.player.prepareStallMs,
        zapDebounceMs: ctx.config.player.zapDebounceMs, retryDelaysMs: [2000, 5000, 10000], numberEntryMs: ctx.config.player.numberEntryMs,
        // A single CH+/CH−/▲▼ tunes at once; presses closer than this keep the zap debounce.
        zapQuietMs: 600
      }
    });
  }
  if (ctx.playlists && ctx.vod) {
    registerVodScreens(router, {
      phoneScreen: function (id, deps, p, nav) { return devices ? devices.screen(id, deps, p, nav) : null; },
      touchControls: function (api) { return devices ? devices.playerControls(api) : null; },
      doc: doc, t: t, playlists: ctx.playlists, vod: ctx.vod, progress: ctx.progress, trackPrefs: ctx.trackPrefs, parental: ctx.parental, myList: ctx.myList, catPrefs: ctx.catPrefs,
      memoryMB: ctx.memory.freeMB, minFreeMB: ctx.memory.workFloorMB,
      lifecycle: ctx.lifecycle, engine: ctx.engine, openText: textOpener(preferIme), openLiveText: liveText,
      mayPlay: function (playlistId, run) {
        if (!recLink || !recLink.busy(playlistId, '')) { return true; }
        recLink.ask(run);
        return false;
      },
      now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, log: ctx.log, prepareTimeoutMs: ctx.config.player.prepareTimeoutMs,
      // Stage 7E: real track languages / codecs / bitrates from the file (a few small range requests).
      probe: function (src) { return probeSource(ctx.platform.xhrFactory, src, 8000); },
      // build 2: file fingerprint (two 64 KB range reads, only when an online search asks for it).
      fingerprint: function (src) { return fingerprintSource(ctx.platform.xhrFactory, src, 8000); },
      // S3: OpenSubtitles through the relay Worker (the key stays there; the TV sends public ids only).
      subtitleChoices: createChoiceStore(ctx.kv, now),
      // Lupin B (owner decision 2026-12-01): a downloaded online subtitle is kept on the USB drive
      // (EliteStream/Subtitles/o-*.json, and a readable .srt) and used again without a download; nothing in a cloud store.
      subtitleCache: createOnlineCache(ctx.platform.externalDrive || null),
      // AI-05: the viewer's own Gemini key through the AI layer (its limits apply); translations are
      // kept only on a USB drive (EliteStream/Subtitles/), never in a cloud store.
      subtitleTranslate: {
        run: function (req, model) { return ctx.ai.manager.runTask('subtitle.translate', req, { model: model || undefined, noRetry: true }); },
        store: createTranslationStore(ctx.platform.externalDrive || null),
        own: OWN_TRANSLATE && ctx.ai.pairing ? createOwnTranslator({ http: ctx.ai.pairing.http, base: ctx.ai.pairing.baseUrl, installId: function () { return installId(ctx.kv); }, now: now }) : null,
        enabled: function () { return ctx.ai.settings.get().enabled; },
        // Section 8: byte ranges of the playing VOD file (MKV / MP4), to read an embedded subtitle.
        readRange: function (src) {
          return !src.live && /^(mkv|webm|mp4|m4v|mov)$/i.test(String(src.type || '')) ? xhrRangeFetch(ctx.platform.xhrFactory, src.url, 10000) : null;
        },
        log: function (msg, data) { ctx.log.child('ai05').info(msg, data); }
      },
      subtitleProviders: [createOpenSubtitlesProvider({
        http: ctx.http, base: AI_PAIRING_URL, now: now, installId: function () { return installId(ctx.kv); }
      }), createSubdlProvider({
        // SubDL through the same relay as OpenSubtitles (owner, 2026-12-04; docs/SUBDL-AUDIT.md).
        http: ctx.http, base: AI_PAIRING_URL, now: now, installId: function () { return installId(ctx.kv); }
      })]
    });
  }
  if (ctx.playlists) {
    // Stage 7B.1: the Home hub (design 01) is the root; the playlist list is reached from Settings.
    const pl = ctx.playlists;
    // CP1: asked once per app run for each playlist (session-only logins).
    const signIn = { asked: {} as Record<string, boolean> };
    router.register('home', function (_p, nav) {
      const epg = ctx.epg;
      const m3uDeps: HomeM3uDeps = {
        doc: doc, t: t, playlists: pl, vod: ctx.vod, progress: ctx.progress, parental: ctx.parental, myList: ctx.myList, lists: ctx.lists,
        nowNext: epg ? function (ch: Channel) { return epg.nowNext(ch); } : null,
        memoryLow: function () { return ctx.memory.low(); },
        now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer
      };
      // Phone layout (multi-device Android, D11): one phone Home whatever Home layout is chosen.
      const phone = devices ? devices.screen('home', m3uDeps, _p, nav) : null;
      if (phone) { return phone; }
      if (homeLayout === 'm3u') { return createHomeM3uScreen(m3uDeps, nav); }
      return createHomeScreen({ doc: doc, t: t, playlists: pl, vod: ctx.vod, progress: ctx.progress, parental: ctx.parental, now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, signIn: signIn }, nav);
    });
  }
  if (ctx.playlists) {
    const pl2 = ctx.playlists;
    router.register('search', function (sp, nav) {
      const sd: SearchDeps = {
        doc: doc, t: t, playlists: pl2, vod: ctx.vod, kv: ctx.kv, openText: textOpener(preferIme),
        // Stage 10: below the live-cache floor the stored lists load one after another.
        memoryMB: ctx.memory.freeMB,
        minFreeMB: ctx.memory.workFloorMB,
        // Live search: the typing pause uses the app's timers.
        setTimer: tm.setTimer, clearTimer: tm.clearTimer,
        // 2026-11-30: actor search without AI (Wikidata lookup).
        http: ctx.http,
        // AI-09-D: "Ask AI" (only the typed request is sent; off until AI is set up and consented).
        ai: ctx.ai, lang: uiLanguage(t), now: now
      };
      // Smartphone layout (multi-device Android, D10): the phone search with a real text field.
      const phone = devices ? devices.screen('search', sd, sp, nav) : null;
      if (phone) { return phone; }
      return createSearchScreen(sd, nav, sp && typeof sp.query === 'string' ? sp.query : '');
    });
    // S1: About screen (read-only): the Settings About rows plus the font licences.
    router.register('about', function (_p, nav) {
      return createAboutScreen({
        doc: doc, t: t,
        lines: function () {
          return aboutLines().concat([{ label: t('about.fonts'), value: t('about.fontsValue') }]);
        }
      }, nav);
    });
    // AI-02: Settings → AI Intelligence.
    router.register('ai-settings', function (_p, nav) {
      return createAiSettingsScreen({
        doc: doc, t: t, ai: ctx.ai, openText: textOpener(preferIme),
        // Smartphone layout: the key is typed on the phone itself (no QR pairing row).
        phonePairing: function () { return !devices || !devices.phoneLayout(); },
        touch: function () { return !!devices && devices.phoneLayout(); }
      }, nav);
    });
    // AI-02: details with the phone (QR, end-to-end encrypted): an AI provider API key, or an Xtream
    // login / M3U link for the playlist form (params { kind: 'xtream' | 'm3u', fill }). Only with a
    // configured relay and a cryptographic random source.
    const pairing = ctx.ai.pairing;
    if (pairing && pairingCryptoAvailable()) {
      router.register(PHONE_PAIR_SCREEN, function (p, nav) {
        let purpose: PairPurpose;
        if (p && p.kind === XTREAM_PAIR_KIND) {
          const fill = typeof p.fill === 'function' ? p.fill as (v: XtreamDetails) => void : function () { /* none */ };
          purpose = xtreamPurpose(t, fill);
        } else if (p && p.kind === M3U_PAIR_KIND) {
          const fillM3u = typeof p.fill === 'function' ? p.fill as (v: M3uDetails) => void : function () { /* none */ };
          purpose = m3uPurpose(t, fillM3u);
        } else {
          const provider = String(p && p.provider || '');
          const adapter = ctx.ai.registry.adapter(provider);
          const desc = ctx.ai.registry.descriptor(provider);
          const valid = adapter && adapter.validKey ? adapter.validKey : function () { return false; };
          purpose = keyPurpose(t, {
            provider: provider, providerName: desc ? desc.name : provider, validKey: valid,
            saveKey: function (key: string) { return ctx.ai.settings.setCredential(provider, 'api-key', key, valid); },
            onSaved: p && typeof p.onSaved === 'function' ? p.onSaved as () => void : function () { /* none */ }
          });
        }
        return createPhonePairScreen({
          doc: doc, t: t, http: pairing.http, baseUrl: pairing.baseUrl, purpose: purpose,
          now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer
        }, nav);
      });
    }
    // C8-C2: EliteStream guide service activation (staging), Samsung only (tizen.keymanager is the
    // verified secure store). Creating the client and service makes no request; the switch is OFF by
    // default and the service refuses every request while it is OFF. Not connected to the TV guide.
    const epgClient = ctx.platform.name === 'tizen'
      ? createEpgCloudClient({ xhrFactory: ctx.platform.xhrFactory, origin: EPG_CLOUD_STAGING_ORIGIN, setTimer: tm.setTimer, clearTimer: tm.clearTimer })
      : null;
    const epgActivation = epgClient
      ? createEpgActivation({ client: epgClient, keyStore: ctx.platform.keyStore, kv: ctx.kv, now: now })
      : null;
    // C8-C3: guide data download + cache (test button on the activation screen only; not connected
    // to the TV guide). Needs the file store; matching against the visible channels happens on the TV.
    const epgSync = epgClient && epgActivation && ctx.platform.fileStore
      ? createEpgCloudSync({ client: epgClient, activation: epgActivation, files: ctx.platform.fileStore, kv: ctx.kv, now: now })
      : null;
    if (epgActivation) {
      const ea = epgActivation;
      const es = epgSync;
      const download = es ? function (): Promise<CloudSyncResult> {
        const pid = pl2.activeId();
        const empty: CloudSyncResult = { ok: false, error: 'bad-data', countries: 0, directoryChannels: 0, localChannels: 0, matched: 0, ambiguous: 0, downloaded: 0, reused: 0, removed: 0, chars: 0, ms: 0 };
        if (!pid) { return Promise.resolve(empty); }
        return pl2.loadLive(pid).then(function (l) {
          if (l.status !== 'ok') { return empty; }
          const r = es.sync(l.catalogue.channels, channelCountryFn(l.catalogue.categories));
          return r.then(function (res) {
            log.info('epg cloud sync', { ok: res.ok, error: res.error || '', status: res.status || 0, countries: res.countries, dir: res.directoryChannels, local: res.localChannels, matched: res.matched, ambiguous: res.ambiguous, downloaded: res.downloaded, reused: res.reused, removed: res.removed, chars: res.chars, ms: res.ms });
            return res;
          });
        });
      } : undefined;
      router.register(EPG_ACTIVATE_SCREEN, function (_p, nav) {
        return createEpgActivateScreen({ doc: doc, t: t, activation: ea, now: now, setTimer: tm.setTimer, clearTimer: tm.clearTimer, download: download }, nav);
      });
    }
    router.register('settings', function (sp, nav) {
      const ea = epgActivation;
      const sd: SettingsDeps = {
        appearance: {
          theme: function () { return theme; }, setTheme: setTheme,
          layout: function () { return homeLayout; }, setLayout: setHomeLayout,
          device: devices ? devices.settings() : null
        },
        resumeLast: resume ? { get: function () { return resume.enabled(); }, set: function (on: boolean) { resume.setEnabled(on); } } : undefined,
        freeGuides: ctx.epg ? { get: function () { return freeGuidesOn(ctx.kv); }, set: function (on: boolean) { ctx.kv.set(KV_FREE_GUIDES, on); } } : undefined,
        epgCloud: ea ? { get: function () { return ea.enabled(); }, set: function (on: boolean) { ea.setEnabled(on); }, open: function () { nav.push(EPG_ACTIVATE_SCREEN); } } : undefined,
        doc: doc, t: t, playlists: pl2, progress: ctx.progress, trackPrefs: ctx.trackPrefs, kv: ctx.kv, parental: ctx.parental,
        language: function () { return lang; }, setLanguage: setLanguage,
        about: aboutLines,
        update: updateRows,
        subscription: function (pid: string) { return subscriptionFor(pid, false); }
      };
      const phone = devices ? devices.screen('settings', sd, sp, nav) : null;
      if (phone) { return phone; }
      return createSettingsScreen(sd, nav, sp && typeof sp.row === 'string' ? sp.row : undefined);
    });
  }
  if (ctx.parental) {
    const par = ctx.parental;
    router.register('pin-dialog', function (p, nav) {
      return createPinDialog({
        doc: doc, t: t, parental: par, openText: textOpener(preferIme),
        // Smartphone layout: real taps on the pad (no steered focus).
        touch: function () { return !!devices && devices.phoneLayout(); }
      }, p as unknown as PinDialogParams, nav);
    });
  }
  const rootScreen = devices && devices.firstScreen ? devices.firstScreen : ctx.playlists ? 'home' : 'diagnostics';
  /** Waits for the device choice when it is still to be made (last channel, recordings, prompts). */
  function afterDevice(fn: () => void): void { if (devices) { devices.afterChoice(fn); } else { fn(); } }
  // S3: "Play last channel on app startup" (off by default; one attempt per app session).
  router.register('resume-toast', function (p, nav) {
    return createResumeToast(doc, p as unknown as ResumeToastParams, nav);
  });

  const registeredKeys = ctx.platform.keys.registerKeys(TIZEN_KEY_NAMES);
  // Stage 9: file writes of catalogue updates wait while the remote is in use.
  const quiet = createInputQuiet({
    now: now, setTimer: tm.setTimer, quietMs: WRITE_QUIET_MS, maxWaitMs: WRITE_MAX_WAIT_MS,
    pressure: function () { return ctx.memory.low(); }
  });
  const files = ctx.platform.fileStore;
  if (files && files.setWriteGate) { files.setWriteGate(quiet.wait); }
  const keyRouter = createKeyRouter({
    now: now,
    throttleMs: ctx.config.ui.keyRepeatThrottleMs,
    allowBrowserKeys: ctx.platform.name === 'browser',
    platform: ctx.platform.name, // CP1: the platform's key table (Samsung: unchanged)
    dispatch: function (e) { quiet.note(); return router.handleKey(e); },
    // While the system IME owns a text field, only Back is routed (the rest goes to the IME).
    textInputActive: function () { return ctx.textInput.active; }
  });
  const detachKeys = keyRouter.attach(ctx.platform.keys);

  if (!router.resetTo(rootScreen)) {
    log.error('root screen could not be opened');
  }
  if (resume) {
    // The start film holds the only decoder: the last channel waits for it (and for the device choice).
    const rr = resume.run;
    if (whenFree) { whenFree(function () { afterDevice(rr); }); } else { afterDevice(rr); }
  }
  if (schedule) {
    const sc: Scheduler = schedule;
    if (whenFree) { whenFree(function () { afterDevice(sc.run); }); } else { afterDevice(sc.run); }
  }
  let updateTimer: unknown = null;
  let offUpdate: (() => void) | null = null;
  if (updates) {
    const look = function (): void {
      updateTimer = null;
      if (!updates.due()) { return; }
      updates.check().then(function (r) {
        if (r.state === 'offline') { return; } // again at the next start
        if (r.state !== 'new' || updates.skipped(r.info.version) || (local && readState(local).bad === r.info.version)) { updates.checked(); return; }
        const st = router.stack();
        const top = st[st.length - 1];
        // Never over something that is being watched or recorded, or another dialog: asked the next time.
        if (router.overlay() || top === 'player' || top === 'vod-player' || top === 'live-tv' || (recorder && recorder.active())) { return; }
        updates.checked();
        const v = r.info.version;
        updateDialog(t('upd.new', { version: v }), updateText(r.info, updates.current), updateNow(r.info).concat([
          { label: t('device.later') }, { label: t('upd.skip'), run: function () { updates.skip(v); } }]));
      }, function () { /* next time */ });
    };
    const soon = function (): void {
      if (updateTimer !== null) { tm.clearTimer(updateTimer); }
      updateTimer = tm.setTimer(look, 10000);
    };
    if (whenFree) { whenFree(function () { afterDevice(soon); }); } else { afterDevice(soon); }
    offUpdate = ctx.platform.onVisibilityChange(function (visible: boolean) { if (visible) { soon(); } });
  }
  // A moment after the start (and again when the app comes back): playlists sent by MAC address.
  let deviceTimer: unknown = null;
  let offVisible: (() => void) | null = null;
  if (device) {
    const ask = function (): void {
      if (deviceTimer !== null) { tm.clearTimer(deviceTimer); }
      deviceTimer = tm.setTimer(function () { deviceTimer = null; deviceLook().then(undefined, function () { /* next time */ }); }, 4000);
    };
    if (whenFree) { whenFree(function () { afterDevice(ask); }); } else { afterDevice(ask); }
    offVisible = ctx.platform.onVisibilityChange(function (visible: boolean) { if (visible) { ask(); } });
  }
  // Reminders: when one is due and no dialog is open, "Starting now: <title> on <channel>" with
  // Watch (Live TV tunes the channel) and Close. Due reminders wait while another dialog is open.
  let reminderTimer: unknown = null;
  const pendingReminders: Reminder[] = [];
  function checkReminders(): void {
    reminderTimer = null;
    if (!reminders) { return; }
    if (!router.overlay()) {
      const due = reminders.due();
      for (let i = 0; i < due.length; i++) { pendingReminders.push(due[i]); }
      const r = pendingReminders.shift();
      if (r) {
        log.info('reminder due', { at: r.start });
        const cp: ConfirmParams = {
          title: t('rem.title'), paragraphs: [t('rem.text', { title: r.title, channel: r.channel })],
          buttons: [
            { label: t('rem.watch'), run: function () { router.push('live-tv', { playlistId: r.playlistId, resume: { channelId: r.channelId } }); } },
            { label: t('common.close') }
          ]
        };
        router.openOverlay('confirm', cp as unknown as Record<string, unknown>);
      }
    }
    if (pendingReminders.length || reminders.list().length) {
      reminderTimer = tm.setTimer(checkReminders, pendingReminders.length ? 2000 : 30000);
    }
  }
  if (reminders && router.isRegistered('live-tv') && router.isRegistered('confirm')) {
    armReminders = function () { if (reminderTimer === null) { reminderTimer = tm.setTimer(checkReminders, 5000); } };
    if (reminders.list().length) { armReminders(); }
  }
  log.info('started', { ms: now() - ctx.startedAt, keys: registeredKeys.length });

  return {
    router: router,
    keyRouter: keyRouter,
    writeGate: quiet,
    registeredKeys: registeredKeys,
    stop: function () {
      if (reminderTimer !== null) { tm.clearTimer(reminderTimer); reminderTimer = null; }
      if (updateTimer !== null) { tm.clearTimer(updateTimer); }
      if (offUpdate) { offUpdate(); }
      if (deviceTimer !== null) { tm.clearTimer(deviceTimer); }
      if (offVisible) { offVisible(); }
      if (schedule) { schedule.dispose(); }
      if (devices) { devices.dispose(); devices = null; }
      topWatch.fn = null;
      if (files && files.setWriteGate) { files.setWriteGate(null); }
      detachKeys();
      ctx.lifecycle.dispose();
    }
  };
}
