// The rows of Settings (multi-device Android, D10): shared by the TV Settings screen
// (settings-screen.ts) and the phone Settings (phone/phone-settings-screen.ts). Moved unchanged from
// the TV screen; every row does something real (see settings-screen.ts for the list).
import type { Router } from '../navigation/router.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { ProgressStore } from '../services/progress.ts';
import type { TrackPrefStore } from '../services/track-prefs.ts';
import { languageName, uiLanguage } from '../i18n/languages.ts';
import type { KeyValueStore } from '../storage/kv-store.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ConfirmParams } from './confirm-dialog.ts';
import type { Parental } from '../services/parental.ts';
import type { PinDialogParams, PinMode } from './pin-dialog.ts';
import { THEME_IDS, mapValue } from '../styles/themes.ts';
import type { ThemeId } from '../styles/themes.ts';

export type HomeLayout = 'original' | 'm3u';
export const HOME_LAYOUTS: HomeLayout[] = ['original', 'm3u'];

export type UiLanguage = 'en' | 'nl' | 'fr' | 'es' | 'de';
/** Each language is named in itself. */
const LANGUAGE_LABELS: Record<UiLanguage, string> = { en: 'English', nl: 'Nederlands', fr: 'Français', es: 'Español', de: 'Deutsch' };

export interface SettingsDeps {
  doc: Document;
  t: Translate;
  playlists: PlaylistService;
  progress: ProgressStore | null;
  trackPrefs: TrackPrefStore | null;
  kv: KeyValueStore;
  language: () => UiLanguage;
  /** Stores the choice and rebuilds the screens in the new language. */
  setLanguage: (l: UiLanguage) => void;
  about: () => Array<{ label: string; value: string }>;
  /** S3: "Play last channel on app startup" (off by default); absent where Live TV cannot play. */
  resumeLast?: { get(): boolean; set(on: boolean): void };
  /** EPG-2: free extra TV guides per country (on by default); absent without a guide service. */
  freeGuides?: { get(): boolean; set(on: boolean): void };
  /** C8-C2: EliteStream guide service (staging; off by default); `open` shows the activation screen. */
  epgCloud?: { get(): boolean; set(on: boolean): void; open(): void };
  /** Update check; `open` checks and shows the result, then calls done. */
  update?: { auto(): boolean; setAuto(on: boolean): void; open(done: () => void): void } | null;
  /** S2: subscription rows of a playlist (information only). */
  subscription?: (playlistId: string) => Array<{ label: string; value: string }>;
  /** Stage 7B.2 part 4 (null: no PIN support on this device). */
  parental?: Parental | null;
  /** Theme system: visual theme and Home layout (app-wide; stored with the language). */
  appearance?: {
    theme(): ThemeId;
    setTheme(id: ThemeId): void;
    layout(): HomeLayout;
    setLayout(id: HomeLayout): void;
    /** Android with a device choice (multi-device Android): TV or phone layout; null elsewhere. */
    device?: { title: string; label(id: 'tv' | 'phone'): string; current(): 'tv' | 'phone'; set(id: 'tv' | 'phone'): void } | null;
  } | null;
}

/** Languages offered for audio and subtitles (ISO 639-2); '' = stream default / subtitles off. */
export const TRACK_LANGS = ['', 'eng', 'nld', 'fra', 'deu', 'spa', 'ita', 'por', 'tur', 'ara', 'pol'];

export interface SettingsRow { id: string; label: string; value: string; act: (() => void) | null; swatch?: string }

/** A static preview of a theme: its ground and its focus colour (no catalogue, no screen needed). */
export function themeSwatch(id: ThemeId): string {
  const bg = mapValue(id, '#080C18');
  const fg = mapValue(id, '#4FA8FF');
  return 'linear-gradient(90deg, ' + bg + ' 0%, ' + bg + ' 58%, ' + fg + ' 58%, ' + fg + ' 100%)';
}

export interface SettingsGroup { title: string; from: number }

/** What a row action needs from the screen that shows it. */
export interface SettingsContext {
  /** Rebuild and repaint the rows (after a switch changed). */
  refresh(): void;
  /** "Check for updates" is running. */
  checking(): boolean;
  setChecking(on: boolean): void;
}

export function buildSettings(d: SettingsDeps, nav: Router, ctx: SettingsContext): { rows: SettingsRow[]; groups: SettingsGroup[] } {
  const t = d.t;
  function next(cur: string): string {
    const i = TRACK_LANGS.indexOf(cur);
    return TRACK_LANGS[(i + 1) % TRACK_LANGS.length];
  }

  function confirm(title: string, text: string, label: string, run: () => void): void {
    const cp: ConfirmParams = { title: title, paragraphs: [text], buttons: [{ label: label, run: run }, { label: t('common.cancel') }] };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }

  const rows: SettingsRow[] = [];
  const groups: SettingsGroup[] = [];
  const pid = d.playlists.activeId();
  const def = pid ? d.playlists.get(pid) : null;
  function group(title: string): void { groups.push({ title: title, from: rows.length }); }
  group(t('set.accounts'));
  rows.push({ id: 'accounts', label: t('set.accountsRow'), value: d.playlists.storageState().status === 'protected' ? t('set.storageProtected') : def ? def.name + ' · ' + t('set.accountCount', { n: d.playlists.list().length }) : t('home.noAccount'), act: function () {
    // The active account's info page; without an active account, the account list.
    if (pid && def) { nav.push('playlist-details', { id: pid, fromSettings: true }); } else { nav.push('playlists'); }
  } });
  if (pid && def && d.subscription) {
    const sub = d.subscription(pid);
    for (let i = 0; i < sub.length; i++) { rows.push({ id: i === 0 ? 'subscription' : 'subscription-' + i, label: sub[i].label, value: sub[i].value, act: null }); }
  }
  group(t('set.language'));
  const langs: UiLanguage[] = ['en', 'nl', 'fr', 'es', 'de'];
  for (let i = 0; i < langs.length; i++) {
    const l = langs[i];
    rows.push({ id: 'lang-' + l, label: LANGUAGE_LABELS[l], value: d.language() === l ? '✓' : '', act: function () { d.setLanguage(l); } });
  }
  const ap = d.appearance;
  if (ap) {
    group(t('set.appearance'));
    rows.push({ id: 'appearance-note', label: t('set.appearanceNote'), value: '', act: null });
    for (let i = 0; i < THEME_IDS.length; i++) {
      const id = THEME_IDS[i];
      rows.push({ id: 'theme-' + id, label: t('set.theme') + ': ' + t('theme.' + id), value: ap.theme() === id ? '✓' : '', swatch: themeSwatch(id), act: function () { if (ap.theme() !== id) { ap.setTheme(id); } } });
    }
    for (let i = 0; i < HOME_LAYOUTS.length; i++) {
      const id = HOME_LAYOUTS[i];
      rows.push({ id: 'layout-' + id, label: t('set.homeLayout') + ': ' + t('layout.' + id), value: ap.layout() === id ? '✓' : '', act: function () { if (ap.layout() !== id) { ap.setLayout(id); } } });
    }
    const dv = ap.device;
    if (dv) {
      const kinds: Array<'tv' | 'phone'> = ['tv', 'phone'];
      for (let i = 0; i < kinds.length; i++) {
        const k = kinds[i];
        rows.push({ id: 'device-' + k, label: dv.title + ': ' + dv.label(k), value: dv.current() === k ? '✓' : '', act: function () { if (dv.current() !== k) { dv.set(k); } } });
      }
    }
  }
  const prefs = d.trackPrefs;
  if (prefs) {
    group(t('set.playback'));
    const p = prefs.get();
    rows.push({ id: 'audio', label: t('set.audioLang'), value: p.audio ? languageName(p.audio, uiLanguage(t)) : t('set.streamDefault'), act: function () { prefs.set({ audio: next(prefs.get().audio) }); } });
    rows.push({ id: 'subs', label: t('set.subLang'), value: p.text ? languageName(p.text, uiLanguage(t)) : t('vod.subsOff'), act: function () { prefs.set({ text: next(prefs.get().text) }); } });
  }
  const resume = d.resumeLast;
  if (resume) {
    if (!prefs) { group(t('set.playback')); }
    rows.push({ id: 'resume-last', label: t('set.resumeLast'), value: resume.get() ? t('set.on') : t('set.off'), act: function () { resume.set(!resume.get()); ctx.refresh(); } });
  }
  group(t('set.parental'));
  const par = d.parental;
  function pinFlow(mode: PinMode, after?: () => void): () => void {
    return function () {
      const pp: PinDialogParams = { mode: mode, onDone: function () { if (after) { after(); } ctx.refresh(); } };
      nav.openOverlay('pin-dialog', pp as unknown as Record<string, unknown>);
    };
  }
  if (!par || !par.available()) {
    rows.push({ id: 'pin-none', label: t('set.pinUnavailable'), value: '', act: null });
  } else if (!par.hasPin()) {
    rows.push({ id: 'pin-set', label: t('set.pinSet'), value: t('set.off'), act: pinFlow('set', function () { par.setLockAdult(true); par.relock(); }) });
  } else {
    const on = par.lockAdult();
    rows.push({
      id: 'lock-adult', label: t('set.lockAdult'), value: on ? t('set.on') : t('set.off'),
      act: on ? pinFlow('verify', function () { par.setLockAdult(false); }) : function () { par.setLockAdult(true); par.relock(); }
    });
    if (on && !par.locked()) {
      rows.push({ id: 'pin-relock', label: t('set.relock'), value: t('set.unlockedNow'), act: function () { par.relock(); } });
    }
    rows.push({ id: 'pin-change', label: t('set.pinChange'), value: '', act: pinFlow('change') });
    rows.push({ id: 'pin-recovery', label: t('set.pinRecovery'), value: '', act: pinFlow('recovery') });
    rows.push({ id: 'pin-remove', label: t('set.pinRemove'), value: '', act: pinFlow('remove') });
  }
  group(t('set.history'));
  const progress = d.progress;
  const n = progress && pid ? progress.list(pid).length : 0;
  rows.push({
    id: 'clear-progress', label: t('set.clearProgress'), value: pid ? t('set.titles', { n: n }) : '',
    act: progress && pid ? function () {
      confirm(t('set.clearProgressTitle'), t('set.clearProgressText'), t('set.clear'), function () { progress.clear(pid); ctx.refresh(); });
    } : null
  });
  rows.push({
    id: 'clear-searches', label: t('set.clearSearches'), value: '',
    act: function () { confirm(t('set.clearSearchesTitle'), t('set.clearSearchesText'), t('set.clear'), function () { d.kv.remove('search.recent'); }); }
  });
  const fg = d.freeGuides;
  if (fg) {
    group(t('set.guideGroup'));
    rows.push({ id: 'free-guides', label: t('set.freeGuides'), value: fg.get() ? t('set.on') : t('set.off'), act: function () { fg.set(!fg.get()); ctx.refresh(); } });
  }
  // C8-C2: the switch only; nothing is contacted until the user opens "Activate this TV" and starts.
  const ec = d.epgCloud;
  if (ec) {
    group(t('set.epgCloudGroup'));
    rows.push({ id: 'epg-cloud', label: t('set.epgCloud'), value: ec.get() ? t('set.on') : t('set.off'), act: function () { ec.set(!ec.get()); ctx.refresh(); } });
    if (ec.get()) { rows.push({ id: 'epg-activate', label: t('set.epgActivate'), value: '', act: function () { ec.open(); } }); }
  }
  // AI-02: Settings → AI Intelligence (only where the screen is registered).
  if (nav.isRegistered('ai-settings')) {
    group(t('set.aiRow'));
    rows.push({ id: 'ai', label: t('set.aiRow'), value: '', act: function () { nav.push('ai-settings'); } });
  }
  group(t('set.about'));
  const up = d.update;
  if (up) {
    rows.push({ id: 'update', label: t('upd.check'), value: ctx.checking() ? t('upd.checking') : '', act: function () {
      if (ctx.checking()) { return; }
      ctx.setChecking(true);
      up.open(function () { ctx.setChecking(false); ctx.refresh(); });
    } });
    rows.push({ id: 'update-auto', label: t('upd.auto'), value: up.auto() ? t('set.on') : t('set.off'), act: function () { up.setAuto(!up.auto()); ctx.refresh(); } });
  }
  // S1: one focusable row opens the About screen (version shown as its value); the details moved there.
  const info = d.about();
  rows.push({
    id: 'about', label: t('set.aboutRow'), value: info.length ? info[0].value : '',
    act: nav.isRegistered('about') ? function () { nav.push('about'); } : null
  });
  if (nav.isRegistered('recordings')) {
    rows.push({ id: 'recordings', label: t('rec.title'), value: '', act: function () { nav.push('recordings'); } });
  }
  if (nav.isRegistered('diagnostics')) {
    rows.push({ id: 'diagnostics', label: t('set.diagnostics'), value: '', act: function () { nav.push('diagnostics'); } });
  }
  return { rows: rows, groups: groups };
}
