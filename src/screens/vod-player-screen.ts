// Full-screen movie / episode player (Stage 6; Stage 7B.2 controls, seeking and resume, design 12).
// The layer is transparent so the video plane shows (AVPlay on Tizen, ExoPlayer on Android).
// Remote:
//   ◀ ▶ (scrubber)       move the seek cursor −/+10 s (held: 30 s steps after 1.5 s, 60 s after 4 s);
//                        the title keeps playing; OK jumps to the cursor, Back cancels (Stage 7E)
//   Rewind / FF          the same
//   OK (scrubber)        pause / resume (on an error: try again)
//   −10 / +10 buttons    jump at once
//   ▼ / ▲                to the button row (−10 s · play/pause · +10 s) and back
//   Play/Pause keys      pause / resume
//   Info, any arrow      show the controls
//   OK on [CC] (4th button) audio & subtitles side sheet (track-sheet.ts); Back closes it
//   Back                 save the position, stop, return
// The controls (title band included) hide 3 s after the last key while playing (Stage 7F: the timer
// is armed by keys and by the start of playback only, never by the 1 s position updates); they stay
// while paused, while the seek cursor is shown and while the Audio & subtitles sheet is open. Resume: when started with startMs, a toast
// "Resuming at 1:12:40 · ◀ to start over" shows for 5 s; ◀ during the toast restarts from 0.
// Progress is saved every 10 s while playing, and on Back, Home and the end of the title.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { VodController, VodState } from '../player/vod-controller.ts';
import type { Lifecycle } from '../app/lifecycle.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ProgressStore } from '../services/progress.ts';
import type { VodPlayerParams } from './vod-details-screen.ts';
import type { TrackPrefStore } from '../services/track-prefs.ts';
import { subStyleClass, SUB_SIZES, SUB_COLORS, SUB_BGS, SUB_POSITIONS } from '../services/track-prefs.ts';
import { preferredText } from '../services/track-prefs.ts';
import { autoAudio } from '../player/track-info.ts';
import { createTrackSheet } from './track-sheet.ts';
import { OFF_KEY, createSubtitleService, embeddedKey } from '../subtitles/service.ts';
import type { SubtitleService } from '../subtitles/service.ts';
import type { ChoiceStore } from '../subtitles/memory.ts';
import type { SubtitleProvider } from '../subtitles/types.ts';
import { LAST_KEY, SEARCH_KEY, SHOW_ALL_KEY, candidateKey, createOnlineSubtitles, preferenceAfterPick, searchLanguages } from '../subtitles/online.ts';
import type { OnlineDeps } from '../subtitles/online.ts';
import { OPENSUBTITLES_ID, OPENSUBTITLES_NAME } from '../subtitles/opensubtitles.ts';
import { SUBDL_ID, SUBDL_NAME } from '../subtitles/subdl.ts';
import { onlineRows, aiRows, aiAutoRows, aiOtherRows, lookRows, LOOK_PREFIX } from './track-sheet.ts';
import { syncRows, SYNC_PREFIX, SYNC_AUTO_KEY, SYNC_SHIFT_KEY, SYNC_RESET_KEY, SYNC_LINE_PREFIX } from './track-sheet.ts';
import type { SyncView, TrackRow } from './track-sheet.ts';
import { REACTION_MS, SYNC_STEPS, addSyncPoint, pickLines } from '../subtitles/sync.ts';
import type { PickLine, SyncKind } from '../subtitles/sync.ts';
import { correctionAt, shifted, toVideoMs } from '../subtitles/timing.ts';
import type { Timing } from '../subtitles/timing.ts';
import type { RangeFetch } from '../player/media-probe.ts';
import type { MediaTrack } from '../player/engine.ts';
import type { PlaybackSource } from '../models/content.ts';
import { createEmbeddedTranslation } from '../subtitles/embedded-translate.ts';
import type { AiTextRequest, AiTextResult } from '../ai/types.ts';
import type { Cue, SubtitleCandidate } from '../subtitles/types.ts';
import type { TranslationJob, TranslationStore } from '../subtitles/ai-translate.ts';
import type { OwnTranslator } from '../subtitles/own-translate.ts';
import { AI_LANGUAGES, AI_NOTE_KEY, AI_OTHER_KEY, AI_TO_PREFIX, OWN_KEY, TRANSLATE_KEY, createTranslationJob, hashHex, sourceHash } from '../subtitles/ai-translate.ts';
import { buildTrack } from '../subtitles/scheduler.ts';
import type { SheetAction } from './track-sheet.ts';
import { iso639_1, languageName, normLangLoose, uiLanguage } from '../i18n/languages.ts';
import { createIcon, setIcon } from '../components/brand.ts';
import { clear, h } from '../utils/dom.ts';
import { nextEpisode } from '../content/next-episode.ts';
import type { Episode, VodItem } from '../models/content.ts';
import { progressKey } from '../services/progress.ts';
import type { TouchControls, TouchControlsFactory, TouchPlayerApi } from './player-touch.ts';

export interface VodPlayerDeps {
  doc: Document;
  t: Translate;
  lifecycle: Lifecycle;
  /** False = playing this would break a recording (run is called when the viewer stops it). */
  mayPlay?: (playlistId: string, run: () => void) => boolean;
  createController: (playlistId: string) => VodController;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  progress?: ProgressStore | null;
  /** Stage 7B.2: preferred audio / subtitle language. */
  trackPrefs?: TrackPrefStore | null;
  /** S2: clock for the external subtitle scheduler (ms). Absent: Date.now. */
  now?: () => number;
  /** S3: online subtitle sources (OpenSubtitles through the relay). Absent or empty: no online part in the menu. */
  subtitleProviders?: SubtitleProvider[];
  /** Diagnosis of online subtitle searches (public metadata only). Absent: nothing logged. */
  subtitleLog?: (summary: Record<string, unknown>) => void;
  /** 2026-12-01 (S6 part): remembered online subtitle choice per title (no subtitle text). */
  subtitleChoices?: ChoiceStore | null;
  /** AI-05: AI translation of the online subtitle on screen (absent: no translate row). */
  subtitleTranslate?: SubtitleTranslateDeps | null;
  /** Lupin B: downloaded online subtitles kept on the USB drive (absent: always downloaded). */
  subtitleCache?: OnlineDeps['cache'] | null;
  /** Multi-device Android: touch controls over the picture in the phone layout (null = the TV bar). */
  touchControls?: TouchControlsFactory | null;
}

/** AI-05 wiring from the app: one AI request, the USB store, whether AI is switched on. */
export interface SubtitleTranslateDeps {
  run(req: AiTextRequest, model: string): Promise<AiTextResult>;
  store: TranslationStore;
  /** The extra (own) translator; absent or null: no extra row. */
  own?: OwnTranslator | null;
  enabled(): boolean;
  log?: (msg: string, data?: Record<string, unknown>) => void;
  /** Section 8: byte ranges of the playing file (to read an embedded subtitle); null / absent = not possible. */
  readRange?: (src: PlaybackSource) => RangeFetch | null;
}

/** Two-letter language of a track code ('fre', 'fr', AVPlay's cut 'fr'); '' when unknown. */
function lang2(code: string): string {
  const c = String(code || '');
  return iso639_1(c) || iso639_1(normLangLoose(c)) || '';
}

/** Cue text from the engine may carry markup (<i>, <font …>): draw plain lines only. */
export function subtitleLines(text: string): string[] {
  const plain = String(text || '').replace(/<[^>]*>/g, '').replace(/\{[^}]*\}/g, '').replace(/\r/g, '');
  const out: string[] = [];
  const parts = plain.split('\n');
  for (let i = 0; i < parts.length && out.length < 4; i++) {
    const l = parts[i].replace(/^\s+|\s+$/g, '');
    if (l) { out.push(l); }
  }
  return out;
}

export const BAR_MS = 3000;
const TOAST_MS = 5000;
const SAVE_EVERY_TICKS = 10;

/** The name of an online subtitle source, shown next to each result. */
function sourceName(id: string): string { return id === OPENSUBTITLES_ID ? OPENSUBTITLES_NAME : id === SUBDL_ID ? SUBDL_NAME : id; }

function two(n: number): string { return (n < 10 ? '0' : '') + n; }
export function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return (hh > 0 ? hh + ':' + two(mm) : String(mm)) + ':' + two(s % 60);
}

/** Seek step for a held key: 10 s, then 30 s after 1.5 s, 60 s after 4 s. */
export function seekStep(heldMs: number): number {
  return heldMs >= 4000 ? 60000 : heldMs >= 1500 ? 30000 : 10000;
}

export function createVodPlayerScreen(d: VodPlayerDeps, p: VodPlayerParams, nav: Router): Screen & { controller(): VodController; subtitles(): SubtitleService } {
  const t = d.t;
  const ctl = d.createController(p.playlistId);
  let barTimer: unknown = null;
  let tickTimer: unknown = null;
  let toastTimer: unknown = null;
  let offState: (() => void) | null = null;
  let offLife: (() => void) | null = null;
  let alive = true;
  let ticks = 0;
  let zone: 'scrub' | 'buttons' = 'scrub';
  let btn = 1;
  let resumeToast = false;
  let finished = false; // ended: watched mark stored, later saves must not bring the title back
  // Stage 11: next-episode prompt (series only), shown once per episode: NEXT_LEAD_MS before the end
  // while the episode keeps playing (your TV check: the end credits can't be detected here, so
  // 2 minutes before the end), or when the stream ended by itself, whichever comes first. Never on
  // Back or an error. Nothing starts until OK on "Play next" (your decision: no countdown).
  let nextChecked = false;
  let nextEp: Episode | null = null;
  let promptOpen = false;
  let promptBtn = 0;
  const nTitle = h(d.doc, 'div', { className: 'ss-nextep__title', text: t('vod.nextEpisode') });
  const nName = h(d.doc, 'div', { className: 'ss-nextep__name' });
  const nPlay = h(d.doc, 'div', { className: 'ss-nextep__button', text: t('vod.playNext') });
  const nCancel = h(d.doc, 'div', { className: 'ss-nextep__button', text: t('common.cancel') });
  const NEXT_LEAD_MS = 120000;
  const NEXT_MIN_DURATION_MS = 300000; // short items (trailers, extras): only at the real end
  const prompt = h(d.doc, 'div', { className: 'ss-nextep is-hidden' }, [nTitle, nName, h(d.doc, 'div', { className: 'ss-nextep__buttons' }, [nPlay, nCancel])]);
  const bar = h(d.doc, 'div', { className: 'ss-vbar' });
  const bTitle = h(d.doc, 'div', { className: 'ss-vbar__title', text: p.title });
  const bState = h(d.doc, 'div', { className: 'ss-vbar__state' });
  const bFill = h(d.doc, 'div', { className: 'ss-vbar__fill' });
  const bKnob = h(d.doc, 'div', { className: 'ss-vbar__knob' });
  // Stage 7E: seek cursor + time bubble (no preview picture on this TV, see the report).
  const bCursor = h(d.doc, 'div', { className: 'ss-vbar__cursor is-hidden' });
  const bBubbleTime = h(d.doc, 'div', { className: 'ss-vbar__bubble-time' });
  const bBubble = h(d.doc, 'div', { className: 'ss-vbar__bubble is-hidden' }, [bBubbleTime, h(d.doc, 'div', { className: 'ss-vbar__bubble-hint', text: t('vod.scrubHint') })]);
  const bTrack = h(d.doc, 'div', { className: 'ss-vbar__track' }, [bFill, bKnob, bCursor, bBubble]);
  let scrubbing = false;
  let scrubMs = 0;
  const bTime = h(d.doc, 'div', { className: 'ss-vbar__time' });
  const bLeft = h(d.doc, 'div', { className: 'ss-vbar__time ss-vbar__time--left' });
  const icons = [createIcon(d.doc, 'replay10', '', 'ss-vbar__icon ss-vbar__icon--small'), createIcon(d.doc, 'pause', '', 'ss-vbar__icon'), createIcon(d.doc, 'forward10', '', 'ss-vbar__icon ss-vbar__icon--small'), createIcon(d.doc, 'subtitles', '', 'ss-vbar__icon ss-vbar__icon--small'), createIcon(d.doc, 'list', '', 'ss-vbar__icon ss-vbar__icon--small')];
  const buttons = [
    h(d.doc, 'div', { className: 'ss-vbar__button ss-vbar__button--small' }, [icons[0]]),
    h(d.doc, 'div', { className: 'ss-vbar__button' }, [icons[1]]),
    h(d.doc, 'div', { className: 'ss-vbar__button ss-vbar__button--small' }, [icons[2]]),
    h(d.doc, 'div', { className: 'ss-vbar__button ss-vbar__button--small' }, [icons[3]]),
    h(d.doc, 'div', { className: 'ss-vbar__button ss-vbar__button--small' }, [icons[4]])
  ];
  /** The series of the episode on screen (null for a movie): the Episodes button opens its page. */
  function seriesItem(): VodItem | null {
    if (p.series) { return p.series.item; }
    return p.progress && p.progress.section === 'series' && p.progress.item ? p.progress.item : null;
  }
  const hasEpisodes = !!seriesItem();
  const lastBtn = hasEpisodes ? 4 : 3;
  /** Episodes button: back to the series page (the one this episode came from, or a new one on it). */
  function openEpisodes(): void {
    const item = seriesItem();
    if (!item) { return; }
    const st = nav.stack();
    if (st.length >= 2 && st[st.length - 2] === 'vod-details') { nav.pop(); return; }
    const ep = p.series ? p.series.episodeId : (p.ref.kind === 'xtream' ? p.ref.id : '');
    nav.replace('vod-details', { playlistId: p.playlistId, section: 'series', item: item, episodeId: ep });
  }
  const sheet = createTrackSheet(d.doc, t);
  const subs = h(d.doc, 'div', { className: 'ss-subs' });
  // Settings > Playback: the subtitle look (size, colour, background, position) for this title.
  let subLook = d.trackPrefs ? subStyleClass(d.trackPrefs.style()) : '';
  // A look row was changed in the sheet while no subtitle was on screen: a sample line shows it.
  let lookSample = false;
  /** Sheet "Subtitle look" row: the next choice, saved (Settings shows it too) and drawn at once. */
  function lookStep(key: string): void {
    const tp = d.trackPrefs;
    if (!tp) { return; }
    const s = tp.style();
    const what = key.substring(LOOK_PREFIX.length);
    if (what === 'size') { tp.setStyle({ size: nextOf(SUB_SIZES, s.size) }); }
    if (what === 'color') { tp.setStyle({ color: nextOf(SUB_COLORS, s.color) }); }
    if (what === 'bg') { tp.setStyle({ bg: nextOf(SUB_BGS, s.bg) }); }
    if (what === 'pos') { tp.setStyle({ pos: nextOf(SUB_POSITIONS, s.pos) }); }
    subLook = subStyleClass(tp.style());
    lookSample = true;
    paintFocus();
    drawSample();
  }
  function nextOf<T>(list: T[], cur: T): T { return list[(list.indexOf(cur) + 1) % list.length]; }
  function lookList(): SheetAction[] { return d.trackPrefs ? lookRows(t, d.trackPrefs.style()) : []; }
  /** The sample line while the sheet is open and no real subtitle is on screen. */
  function drawSample(): void {
    if (subsText) { return; }
    clear(subs);
    if (lookSample && sheet.isOpen()) { subs.appendChild(h(d.doc, 'div', { className: 'ss-subs__line', text: t('vod.lookSample') })); }
  }
  let subsText = '';
  // S2: one owner for the subtitle choice (embedded track or external file), so only one source is
  // ever drawn. Embedded tracks behave as before; external subtitles arrive in S3.
  const subtitles = createSubtitleService({
    selectEmbedded: function (id: number) { ctl.selectTrack('text', id); },
    onText: function () { renderSubs(subtitles.text(ctl.state().subtitle)); },
    now: d.now || function () { return Date.now(); },
    setTimer: d.setTimer,
    clearTimer: d.clearTimer
  });
  // S3: online subtitles (OpenSubtitles through the relay), only on the viewer's request.
  const nowFn = d.now || function () { return Date.now(); };
  const online = createOnlineSubtitles({
    providers: d.subtitleProviders || [],
    service: subtitles,
    title: function () { return p.subs || null; },
    // The saved subtitle language (or the interface language) plus English; one request.
    languages: function () {
      return searchLanguages(d.trackPrefs ? iso639_1(d.trackPrefs.get().text) : '', uiLanguage(t));
    },
    durationMs: function () { return ctl.state().durationMs; },
    tracks: function () { return ctl.tracks(); },
    now: nowFn,
    setTimer: d.setTimer,
    clearTimer: d.clearTimer,
    onChange: function () { aiAutoCheck(); refreshSheet(); },
    // An online pick never replaces a saved subtitle language (picking English keeps NL).
    onSelected: function (language: string) {
      textApplied = true;
      if (!d.trackPrefs) { return; }
      const next = preferenceAfterPick(d.trackPrefs.get().text, language);
      if (next) { d.trackPrefs.set({ text: next }); }
    },
    providerName: sourceName,
    // build 2: the playing file's fingerprint for exact matches (read on the first search only).
    fingerprint: function () { return ctl.fingerprint(); },
    // 2026-12-01: what is known about the video for ranking. The catalogue name may carry a quality
    // tag ("4K", "FHD"); the frame rate and picture height are not reported by the players yet.
    video: function () { return { name: p.title, fps: null, height: null }; },
    report: d.subtitleLog,
    // The choice made for this title before, and remembering a new choice and its timing shift.
    remembered: function () { return d.subtitleChoices ? d.subtitleChoices.get(choiceKey()) : null; },
    onPicked: function (c) { if (d.subtitleChoices) { d.subtitleChoices.set(choiceKey(), c); } },
    onTiming: function (offsetMs) {
      if (!d.subtitleChoices) { return; }
      // AUTO SYNC: the whole timing (shift and reference points) of the subtitle on screen.
      const tm = subtitles.externalTiming();
      if (tm) { d.subtitleChoices.setTiming(choiceKey(), tm); } else { d.subtitleChoices.setOffset(choiceKey(), offsetMs); }
    },
    cache: d.subtitleCache || undefined,
    fileTitle: function () { return p.title; },
    // AI-05: what the translate row works on; every download of this title is kept (A, 2026-12-02).
    onShown: function (c, cues, key) {
      aiSrcs = aiSrcs.filter(function (s) { return s.key !== key; }).concat([{ c: c, cues: cues, key: key }]);
      // Section 8.3: the subtitle the automatic order fetched is translated at once.
      if (aiAuto === 'translate' && candidateKey(c) === aiAutoKey) {
        aiAuto = 'idle';
        aiAutoKey = '';
        aiStart();
        return;
      }
      aiFollow();
    }
  });
  // AI-05: translation of the subtitle on screen (online, or embedded: section 8), only on the
  // viewer's request. With no subtitle on, the row follows the order of section 8.3.
  type Downloaded = { c: SubtitleCandidate; cues: Cue[]; key: string };
  /** Downloaded subtitles of this title, the latest last. */
  let aiSrcs: Downloaded[] = [];
  /** Translated subtitles added to the menu: what they were made from, and their language. */
  let aiMade: Record<string, { base: string; to: string }> = {};
  /** B: the language picked for this viewing ('' = the saved one); its list is open. */
  let aiTo = '';
  let aiOpen = false;
  /** D: the remembered download was asked for / could not be fetched (the film's own subtitle is used). */
  let aiLastTry = false;
  let aiLastFailed = false;
  let aiJob: TranslationJob | null = null;
  /** The translator of the current job: the AI layer or the own one. */
  let aiEngine: 'ai' | 'own' = 'ai';
  let aiFor = '';
  /** Key of the translated subtitle added to the menu (its rows stay while it is on). */
  let aiShownKey = '';
  /** Section 8.3: 'searching' online, 'translate' = fetching the chosen subtitle, 'nothing' found. */
  let aiAuto: 'idle' | 'searching' | 'translate' | 'nothing' = 'idle';
  let aiAutoKey = '';
  /** No USB drive: the translate row asks before a translation that would not be kept. */
  let aiAsk = false;
  /** D4: the saved subtitle language, Dutch when none is saved. */
  function aiTarget(): string {
    if (aiTo) { return aiTo; }
    const pref = d.trackPrefs ? iso639_1(d.trackPrefs.get().text) : '';
    return /^[a-z]{2}$/.test(pref) ? pref : 'nl';
  }
  type AiSource =
    | { kind: 'online'; key: string; on: Downloaded }
    | { kind: 'embedded'; key: string; track: MediaTrack; ordinal: number; count: number }
    | { kind: 'auto'; key: string };
  function textTracks(tracks: MediaTrack[]): MediaTrack[] { return tracks.filter(function (x) { return x.kind === 'text'; }); }
  /** Picture subtitles (PGS, VobSub) are never read or translated. */
  function isImage(tracks: MediaTrack[], tr: MediaTrack): boolean {
    const o = subtitles.options(tracks).filter(function (x) { return x.key === embeddedKey(tr.id); })[0];
    return !!(o && o.image);
  }
  function canRead(): boolean {
    const x = d.subtitleTranslate;
    const src = ctl.source ? ctl.source() : null;
    return !!(x && x.readRange && src && x.readRange(src));
  }
  /** The subtitle on screen as a source; null = nothing to translate. */
  function aiActiveSource(to: string): AiSource | null {
    const x = d.subtitleTranslate;
    if (!x || !x.enabled()) { return null; }
    const tracks = ctl.tracks();
    const act = subtitles.active(tracks);
    let key = act.key;
    if (act.source === 'external' && Object.prototype.hasOwnProperty.call(aiMade, key)) {
      // A translation on screen: another language is made from its source, never from the translation.
      if (aiMade[key].to === to) { return null; }
      key = aiMade[key].base;
    } else if (act.source !== 'external' && act.source !== 'embedded') {
      return { kind: 'auto', key: 'auto|' + to };
    }
    for (let i = 0; i < aiSrcs.length; i++) {
      if (aiSrcs[i].key === key) { return lang2(aiSrcs[i].c.language) === to ? null : { kind: 'online', key: key + '|' + to, on: aiSrcs[i] }; }
    }
    const texts = textTracks(tracks);
    let k = -1;
    for (let i = 0; i < texts.length; i++) { if (embeddedKey(texts[i].id) === key) { k = i; } }
    if (k < 0 || !canRead() || isImage(tracks, texts[k]) || lang2(texts[k].language) === to) { return null; }
    return { kind: 'embedded', key: 'e:' + texts[k].id + '|' + to, track: texts[k], ordinal: k, count: texts.length };
  }
  /** The download remembered for this title and not fetched in this viewing yet. */
  function aiRemembered(): SubtitleCandidate | null {
    if (aiLastFailed || aiSrcs.length || !online.available()) { return null; }
    const st = online.state();
    return st.last && !st.busyKey ? st.last : null;
  }
  /**
   * What the translate row works on now; null = no row. D (2026-12-02): a downloaded subtitle comes
   * before one that must first be read from the film.
   */
  function aiSource(lang?: string): AiSource | null {
    const to = lang || aiTarget();
    const own = aiActiveSource(to);
    if (own && own.kind === 'online') { return own; }
    if (!own) {
      // A film subtitle that cannot be read (pictures): a download is still usable.
      const act = subtitles.active(ctl.tracks());
      const x = d.subtitleTranslate;
      if (!x || !x.enabled() || act.source !== 'embedded') { return null; }
      const on = textTracks(ctl.tracks()).filter(function (k) { return embeddedKey(k.id) === act.key; })[0];
      if (on && lang2(on.language) === to) { return null; }
    }
    let use: Downloaded | null = null;
    for (let i = 0; i < aiSrcs.length; i++) {
      // Already there in the wanted language: the automatic row simply shows it.
      if (lang2(aiSrcs[i].c.language) === to) { return { kind: 'auto', key: 'auto|' + to }; }
      use = aiSrcs[i];
    }
    if (use) { return { kind: 'online', key: use.key + '|' + to, on: use }; }
    // While the film's subtitle is being read or translated, that job stays the one shown.
    if (own && aiJob && aiFor === own.key) { return own; }
    return aiRemembered() ? { kind: 'auto', key: 'auto|' + to } : own;
  }
  /** Section 8.3: something the automatic order can use (an embedded text track or an online search). */
  function autoPossible(): boolean {
    const tracks = ctl.tracks();
    const texts = textTracks(tracks);
    for (let i = 0; i < texts.length; i++) { if (!isImage(tracks, texts[i])) { return true; } }
    return aiSrcs.length > 0 || online.available();
  }
  function aiListBase(): SheetAction[] {
    const x = d.subtitleTranslate;
    if (!x || !x.enabled()) { return []; }
    const to = aiTarget();
    const act = subtitles.active(ctl.tracks());
    // The finished translation on screen keeps its note (saved / reused / not kept).
    if (aiJob && aiShownKey && act.key === aiShownKey) { return aiRows(t, to, aiJob.state(), nowFn()); }
    const src = aiSource();
    if (!src) { return []; }
    if (src.kind === 'auto') {
      if (!autoPossible() && aiAuto === 'idle') { return []; }
      return aiAutoRows(t, to, aiAuto === 'searching' || aiAuto === 'translate' ? 'searching' : aiAuto === 'nothing' ? 'nothing' : 'idle');
    }
    const state = aiJob && aiFor === src.key ? aiJob.state() : null;
    const rows = aiRows(t, to, state, nowFn());
    if (!ownOk(src, to)) { return rows; }
    const other = !state || state.phase === 'idle' || state.phase === 'paused' || state.phase === 'failed' || state.phase === 'done';
    const ownRow: SheetAction = { key: OWN_KEY, label: t('vod.ownTranslate', { l: languageName(to, uiLanguage(t), true) || to }), language: '' };
    if (state && aiEngine === 'own') {
      for (let i = 0; i < rows.length; i++) { if (rows[i].key === TRANSLATE_KEY) { rows[i] = { key: OWN_KEY, label: rows[i].label, language: '' }; } }
      return other ? rows.concat(aiRows(t, to, null, nowFn())) : rows;
    }
    return other ? rows.concat([ownRow]) : rows;
  }
  /** The own translator can work on this source. */
  function ownOk(src: AiSource, to: string): boolean {
    const x = d.subtitleTranslate;
    const from = src.kind === 'online' ? lang2(src.on.c.language) : src.kind === 'embedded' ? lang2(src.track.language) : '';
    return !!(x && x.own && from && x.own.supports(from, to));
  }
  /** A translator's row was pressed: a job of the other one stops (its finished lines stay on the drive). */
  function aiPick(engine: 'ai' | 'own'): void {
    if (engine !== aiEngine) { aiUse(engine); }
    aiPress();
  }
  function aiUse(engine: 'ai' | 'own'): void {
    if (engine === aiEngine) { return; }
    if (aiJob) { aiJob.cancel(); }
    aiJob = null;
    aiFor = '';
    aiAsk = false;
    aiEngine = engine;
  }
  /** No USB drive: the translate row first asks (the translation would not be kept); a second OK starts it. */
  function aiList(): SheetAction[] {
    const rows = aiListBase();
    if (!aiAsk) { return rows.concat(aiOthers()); }
    for (let i = 0; i < rows.length; i++) { if (rows[i].key === (aiEngine === 'own' ? OWN_KEY : TRANSLATE_KEY)) { rows[i] = { key: rows[i].key, label: t('vod.aiNoUsbAsk'), language: '' }; } }
    return rows.concat(aiOthers());
  }
  /** B: the other languages the subtitle can be translated into. */
  function aiOthers(): SheetAction[] {
    const now = aiTarget();
    const langs = AI_LANGUAGES.filter(function (l) {
      if (l === now) { return false; }
      const s = aiSource(l);
      return !!s && (s.kind !== 'auto' || autoPossible());
    });
    return aiOtherRows(t, langs, aiOpen);
  }
  function aiPickLanguage(l: string): void {
    aiUse('ai');
    aiTo = l;
    aiOpen = false;
    aiAsk = false;
    aiAuto = 'idle';
    aiAutoKey = '';
    aiPress();
  }
  /** The translate row was pressed: a new translation without a USB drive is asked first. */
  function aiPress(): void {
    const x = d.subtitleTranslate;
    const src = aiSource();
    if (!x || !src) { return; }
    // Resuming a started job, or OK on the question: no (further) question.
    if (aiAsk || (aiJob && aiFor === src.key)) { aiAsk = false; aiStart(); return; }
    x.store.state().then(function (s) {
      if (!alive) { return; }
      if (s === 'ready') { aiStart(); } else { aiAsk = true; }
      refreshSheet();
    }, function () { if (alive) { aiAsk = true; refreshSheet(); } });
  }
  /** Another subtitle was chosen: a translation of the previous one stops (it can be resumed later). */
  function aiFollow(): void {
    aiAsk = false;
    aiAuto = 'idle';
    aiAutoKey = '';
    if (!aiJob || !aiFor) { return; }
    const act = subtitles.active(ctl.tracks());
    if (aiShownKey && act.key === aiShownKey) { return; }
    const src = aiActiveSource(aiTarget());
    if (src && src.key === aiFor) { return; }
    aiJob.cancel();
    aiJob = null;
    aiFor = '';
  }
  function aiStop(): void {
    aiAsk = false;
    if (aiJob) { aiJob.cancel(); }
    aiJob = null;
    aiFor = '';
    aiSrcs = [];
    aiMade = {};
    aiEngine = 'ai';
    aiOpen = false;
    aiLastTry = false;
    aiLastFailed = false;
    aiShownKey = '';
    aiAuto = 'idle';
    aiAutoKey = '';
  }
  function aiStart(): void {
    const x = d.subtitleTranslate;
    const src = aiSource();
    if (!x || !src) { return; }
    if (src.kind === 'auto') { aiAutoStart(); return; }
    const to = aiTarget();
    if (aiEngine === 'own' && !ownOk(src, to)) { aiUse('ai'); return; }
    const own = aiEngine === 'own' && x.own ? x.own : undefined;
    if (!aiJob || aiFor !== src.key) {
      if (aiJob) { aiJob.cancel(); }
      const key = src.key;
      aiFor = key;
      if (src.kind === 'online') {
        const on = src.on;
        if (subtitles.active(ctl.tracks()).key !== on.key) { subtitles.select(on.key, ctl.tracks()); textApplied = true; }
        const from = lang2(on.c.language) || on.c.language;
        aiJob = createTranslationJob({
          cues: on.cues, hash: own ? hashHex('own|' + sourceHash(on.cues)) : sourceHash(on.cues), from: from, to: to, own: own, run: x.run, store: x.store, name: p.title,
          now: nowFn, setTimer: d.setTimer, clearTimer: d.clearTimer, log: x.log,
          onChange: function () { refreshSheet(); },
          onDone: function (texts) {
            const cues: Cue[] = [];
            for (let i = 0; i < on.cues.length; i++) { cues.push({ startMs: on.cues[i].startMs, endMs: on.cues[i].endMs, text: texts[i] }); }
            if (aiFor === key) { aiShow(on.key, from, to, cues, on.c.forced, on.c.hearingImpaired, !!own); }
          }
        });
      } else if (src.kind === 'embedded') {
        const opened = ctl.source ? ctl.source() : null;
        const read = opened && x.readRange ? x.readRange(opened) : null;
        if (!read) { aiFor = ''; return; }
        const tr = src.track;
        if (subtitles.active(ctl.tracks()).key !== embeddedKey(tr.id)) { subtitles.select(embeddedKey(tr.id), ctl.tracks()); textApplied = true; }
        aiJob = createEmbeddedTranslation({
          read: read, ordinal: src.ordinal, count: src.count, language: tr.language, title: choiceKey(), name: p.title, to: to,
          own: own, run: x.run, store: x.store, now: nowFn, setTimer: d.setTimer, clearTimer: d.clearTimer, log: x.log,
          onChange: function () { refreshSheet(); },
          onDone: function (cues, from) { if (aiFor === key) { aiShow(embeddedKey(tr.id), from, to, cues, !!tr.forced, !!tr.sdh, !!own); } }
        });
      } else {
        aiFor = '';
        return;
      }
    }
    aiJob.start();
  }
  /** The validated translation as its own subtitle, same times as the source; switched on. */
  function aiShow(base: string, from: string, to: string, cues: Cue[], forced: boolean, hi: boolean, own: boolean): void {
    if (!alive) { return; }
    const key = (own ? 'ext:own:' : 'ext:ai:') + to + ':' + base;
    const timing = base.indexOf('ext:') === 0 ? subtitles.externalTiming() : null;
    const reset = base.indexOf('ext:') === 0 ? subtitles.externalResetTiming() : null;
    subtitles.addExternal({
      key: key, provider: own ? 'EliteStream' : 'AI', language: to, format: 'srt', forced: forced, hearingImpaired: hi,
      name: t(own ? 'vod.ownFrom' : 'vod.aiFrom', { l: languageName(from, uiLanguage(t), true) || from }), track: buildTrack(cues), timing: timing || undefined,
      resetTiming: reset || undefined
    });
    aiMade[key] = { base: base, to: to };
    subtitles.select(key, ctl.tracks());
    aiShownKey = key;
    textApplied = true;
    refreshSheet();
  }
  /**
   * Section 8.3, no subtitle on: a subtitle in the wanted language is simply shown; D (2026-12-02): else
   * the download remembered for this title is fetched and translated. Without one: an embedded track in the wanted language is simply shown; else an
   * embedded text track (English first) is shown and translated; else an online subtitle is looked for.
   */
  function aiAutoStart(): void {
    const tracks = ctl.tracks();
    const texts = textTracks(tracks).filter(function (x) { return !isImage(tracks, x); });
    const to = aiTarget();
    for (let i = aiSrcs.length - 1; i >= 0; i--) {
      if (lang2(aiSrcs[i].c.language) === to) { subtitles.select(aiSrcs[i].key, tracks); textApplied = true; refreshSheet(); return; }
    }
    for (let i = 0; i < texts.length; i++) {
      if (lang2(texts[i].language) === to) { subtitles.select(embeddedKey(texts[i].id), tracks); textApplied = true; refreshSheet(); return; }
    }
    const last = aiRemembered();
    if (last) {
      aiLastTry = true;
      if (lang2(last.language) === to) { online.activate(LAST_KEY); refreshSheet(); return; }
      aiAuto = 'translate';
      aiAutoKey = candidateKey(last);
      online.activate(LAST_KEY);
      refreshSheet();
      return;
    }
    if (texts.length && canRead()) {
      let pick = texts[0];
      for (let i = 0; i < texts.length; i++) { if (lang2(texts[i].language) === 'en') { pick = texts[i]; break; } }
      subtitles.select(embeddedKey(pick.id), tracks);
      textApplied = true;
      aiStart();
      refreshSheet();
      return;
    }
    if (online.available()) {
      aiAuto = 'searching';
      const st = online.state();
      if (st.phase === 'results' || st.phase === 'empty' || st.phase === 'error') { aiAutoCheck(); } else if (st.phase !== 'searching') { online.activate(SEARCH_KEY); }
      refreshSheet();
      return;
    }
    aiAuto = 'nothing';
    refreshSheet();
  }
  /** Section 8.3: the online search answered: a subtitle in the wanted language is shown, else one is translated. */
  function aiAutoCheck(): void {
    if (aiAuto !== 'searching' && aiAuto !== 'translate') { return; }
    const st = online.state();
    if (aiAuto === 'translate') {
      if (st.failedKey === aiAutoKey && st.failed) {
        aiAutoKey = '';
        aiAuto = 'nothing';
        // The remembered download is not available: the film's own subtitle, else a search (once).
        if (aiLastTry && !aiLastFailed) { aiLastFailed = true; aiAuto = 'idle'; aiStart(); }
      }
      return;
    }
    if (st.phase === 'searching' || st.phase === 'idle') { return; }
    const list = st.candidates;
    if (st.phase !== 'results' || !list.length) { aiAuto = 'nothing'; return; }
    const to = aiTarget();
    for (let i = 0; i < list.length; i++) {
      if (lang2(list[i].language) === to) { aiAuto = 'idle'; online.activate(candidateKey(list[i])); return; }
    }
    let c = list[0];
    for (let i = 0; i < list.length; i++) { if (candidateKey(list[i]) === st.bestKey) { c = list[i]; } }
    aiAuto = 'translate';
    aiAutoKey = candidateKey(c);
    online.activate(aiAutoKey);
  }
  /** The title the subtitle choice is remembered for (playlist + progress key: movie or episode). */
  function choiceKey(): string { return p.progress ? p.playlistId + '|' + p.progress.key : ''; }
  /** Owner, 2026-12-04: the online results start closed each time the sheet opens. */
  function closeResults(): void { if (online.state().showAll) { online.activate(SHOW_ALL_KEY); } }
  function onlineList(): SheetAction[] {
    const rows = online.available() ? onlineRows(t, online.state(), nowFn(), sourceName, null) : [];
    // AUTO SYNC: the earlier / later rows moved to the "Sync" part (syncList).
    return aiList().concat(rows);
  }
  function refreshSheet(): void {
    const cur = ctl.tracks();
    sheet.update(cur, subtitles.options(cur), onlineList(), lookList(), syncList());
  }
  // AUTO SYNC (2026-12-04, phase 1): timing of the external subtitle on screen, see subtitles/sync.ts.
  let syncStep = 500;
  let syncLast: SyncKind | '' = '';
  let syncLines: PickLine[] = [];
  function syncClock(): number {
    const x = subtitles.externalTrack();
    return x && x.clockMs >= 0 ? x.clockMs : ctl.state().positionMs;
  }
  function syncView(): SyncView | null {
    const tm = subtitles.externalTiming();
    return tm ? { shiftMs: correctionAt(syncClock(), tm), stepMs: syncStep, points: tm.points ? tm.points.length : 0, last: syncLast } : null;
  }
  function syncList(): SheetAction[] { return syncRows(t, syncView()); }
  /** Applies a new timing at once (no restart) and remembers it with the online choice of this title. */
  function syncApply(tm: Timing): void {
    if (!subtitles.setExternalTiming(tm)) { return; }
    const key = subtitles.active(ctl.tracks()).key;
    // A translation (ext:ai:) is not the remembered online choice; its timing lasts for this viewing.
    if (d.subtitleChoices && key.indexOf('ext:ai:') !== 0) { d.subtitleChoices.setTiming(choiceKey(), tm); }
  }
  function syncOpenNormal(focus: string): void {
    const cur = ctl.tracks();
    closeResults(); sheet.open(cur, subtitles.options(cur), onlineList(), lookList(), syncList());
    sheet.focusKey(focus);
  }
  /** The AUTO SYNC list: the lines around now; OK on one = "this line is spoken now". */
  function syncOpenPick(): void {
    const x = subtitles.externalTrack();
    const tm = subtitles.externalTiming();
    if (!x || !tm) { return; }
    const pl = pickLines(x.track, syncClock(), tm);
    syncLines = pl.lines;
    const labels = syncPickLabels();
    const rows: SheetAction[] = [];
    for (let i = 0; i < labels.length; i++) { rows.push({ key: SYNC_LINE_PREFIX + i, label: labels[i], language: '' }); }
    sheet.openList(t('vod.syncPickTitle'), t('vod.syncPickHint'), rows, pl.focus, t('vod.syncNone'));
    paintFocus();
  }
  /**
   * Round 1: each line with where the subtitle shows it now, counted from the playback position
   * ("+9 s", "−3 s"); the line on screen says "now". Called again on every position update.
   */
  function syncPickLabels(): string[] {
    const tm = subtitles.externalTiming();
    const out: string[] = [];
    if (!tm) { return out; }
    const pos = syncClock();
    let cur = -1;
    for (let i = 0; i < syncLines.length; i++) { if (toVideoMs(syncLines[i].subMs, tm) <= pos) { cur = i; } }
    for (let i = 0; i < syncLines.length; i++) {
      const s = Math.round((toVideoMs(syncLines[i].subMs, tm) - pos) / 1000);
      const when = i === cur && s > -8 ? t('vod.syncNow') : (s > 0 ? '+' : s < 0 ? '−' : '') + Math.abs(s) + ' s';
      out.push(when + ' · ' + syncLines[i].text);
    }
    return out;
  }
  function syncKey(r: TrackRow): void {
    const tm = subtitles.externalTiming();
    if (r.key.indexOf(SYNC_LINE_PREFIX) === 0) {
      const line = syncLines[+r.key.substring(SYNC_LINE_PREFIX.length)];
      // The press moment, less the time it takes to hear the line and press OK.
      const res = line && tm ? addSyncPoint(tm, line.subMs, syncClock() - REACTION_MS) : null;
      if (res) { syncApply(res.timing); syncLast = res.kind; }
      syncLines = [];
      syncOpenNormal(SYNC_SHIFT_KEY);
      return;
    }
    if (!tm) { refreshSheet(); return; }
    if (r.move) { syncApply(shifted(tm, r.move * syncStep)); syncLast = ''; } else if (r.key === SYNC_SHIFT_KEY) {
      syncStep = SYNC_STEPS[(SYNC_STEPS.indexOf(syncStep) + 1) % SYNC_STEPS.length];
    } else if (r.key === SYNC_RESET_KEY) {
      const rt = subtitles.externalResetTiming();
      if (rt) { syncApply(rt); }
      syncLast = '';
    } else if (r.key === SYNC_AUTO_KEY) {
      syncOpenPick();
      return;
    }
    refreshSheet();
  }
  let tracksRev = 0;
  // Stage 7E: automatic audio (best quality of the chosen language) and subtitle choice, once per
  // title, after the file's track table is known; a manual pick before that cancels it.
  let audioApplied = false;
  let textApplied = false;
  let seekableShown = true;
  /** The audio and subtitle sheet (the subtitles button). */
  function openTracks(): void {
    online.retryKeep();
    const cur = ctl.tracks();
    closeResults();
    sheet.open(cur, subtitles.options(cur), onlineList(), lookList(), syncList());
    sheet.focusKey(subtitles.active(cur).key);
    paintFocus();
  }
  let touch: TouchControls | null = null;
  const toast = h(d.doc, 'div', { className: 'ss-toast is-hidden' });
  const status = h(d.doc, 'div', { className: 'ss-player__status is-empty' });

  /** Phase seen by the last render: the hide timer reacts to phase changes, not to position updates. */
  let lastPhase = '';

  function setPlaying(on: boolean): void {
    const els: Array<HTMLElement | null> = [d.doc.documentElement || null, d.doc.body || null];
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (el) {
        el.className = el.className.replace(/ ?ss-playing/g, '') + (on ? ' ss-playing' : '');
      }
    }
  }

  function stateText(s: VodState): string {
    switch (s.phase) {
      case 'loading': return t('player.loading');
      case 'buffering': return t('player.buffering', { pct: Math.round(s.bufferPercent) });
      case 'paused': return t('player.paused');
      case 'ended': return t('vod.player.ended');
      case 'error': return t('vod.player.err.' + (s.error || 'unknown'));
      default: return '';
    }
  }

  function paintFocus(): void {
    const seekable = ctl.state().seekable;
    bTrack.className = 'ss-vbar__track' + (zone === 'scrub' && seekable ? ' is-focused' : '');
    for (let i = 0; i < buttons.length; i++) {
      buttons[i].className = 'ss-vbar__button' + (i === 1 ? '' : ' ss-vbar__button--small') + (zone === 'buttons' && btn === i ? ' is-focused' : '') +
        (!seekable && (i === 0 || i === 2) ? ' is-disabled' : '');
    }
    subs.className = 'ss-subs' + subLook + (bar.className.indexOf('is-hidden') < 0 ? ' ss-subs--raised' : '') + (sheet.isOpen() ? ' ss-subs--sheet' : '');
  }

  function renderSubs(text: string): void {
    if (text === subsText) { return; }
    subsText = text;
    clear(subs);
    const lines = subtitleLines(text);
    for (let i = 0; i < lines.length; i++) { subs.appendChild(h(d.doc, 'div', { className: 'ss-subs__line', text: lines[i] })); }
    if (!text) { drawSample(); }
  }

  function onTracks(): void {
    const list = ctl.tracks();
    subtitles.syncTracks(list);
    if (list.length && ctl.tracksFinal()) {
      const prefs = d.trackPrefs ? d.trackPrefs.get() : { audio: '', text: '' };
      if (!audioApplied) {
        audioApplied = true;
        const a = autoAudio(list, prefs.audio);
        if (a >= 0) { ctl.selectTrack('audio', a); }
      }
      if (!textApplied) {
        // Subtitles stay off unless a subtitle language was chosen before.
        textApplied = true;
        const x = preferredText(list, prefs);
        if (x) { subtitles.select(embeddedKey(x.id), list); }
      }
    }
    refreshSheet();
  }

  function render(s: VodState): void {
    subtitles.position(s.positionMs, s.phase === 'playing');
    renderSubs(subtitles.text(s.subtitle));
    if (syncLines.length && sheet.isList()) { sheet.relabel(syncPickLabels()); }
    if (!s.seekable && seekableShown) {
      // TV test (Stage 7B.2): some providers' streams cannot be seeked by AVPlay. Say so once.
      seekableShown = false;
      if (s.startFailed && !s.noSeekIndex) { notice(t('vod.resumeFailedTitle'), t('vod.resumeFailedText')); } else { noSeekNotice(s); }
    }
    if (s.tracksRev !== tracksRev) {
      tracksRev = s.tracksRev;
      onTracks();
    }
    const txt = stateText(s);
    bState.textContent = txt;
    const pct = s.durationMs > 0 ? Math.max(0, Math.min(100, s.positionMs * 100 / s.durationMs)) : 0;
    bFill.style.width = pct.toFixed(1) + '%';
    bKnob.style.left = pct.toFixed(1) + '%';
    // Stage 7F: "elapsed / total" on the left, "−remaining" on the right.
    bLeft.textContent = s.durationMs > 0 ? formatTime(s.positionMs) + ' / ' + formatTime(s.durationMs) : (s.positionMs > 0 ? formatTime(s.positionMs) : '');
    bTime.textContent = s.durationMs > 0 ? '−' + formatTime(Math.max(0, s.durationMs - s.positionMs)) : '';
    setIcon(icons[1], s.phase === 'paused' || s.phase === 'ended' ? 'play' : 'pause');
    status.textContent = s.phase === 'error' ? txt + ' ' + t('vod.player.errorHint') : (s.phase === 'loading' || s.phase === 'buffering' ? txt : '');
    status.className = 'ss-player__status' + (s.phase === 'error' ? ' ss-player__status--error' : '') + (status.textContent ? '' : ' is-empty');
    if (s.phase === 'ended') {
      save(true);
      checkNext();
    } else if (s.phase === 'playing' && p.series && !nextChecked && s.durationMs >= NEXT_MIN_DURATION_MS && s.durationMs - s.positionMs <= NEXT_LEAD_MS) {
      checkNext(); // the episode keeps playing behind the prompt
    }
    if (s.phase === 'error' || s.phase === 'ended' || !s.seekable) { endScrub(); } else if (scrubbing) { paintScrub(); }
    if (s.phase !== lastPhase) {
      const was = lastPhase;
      lastPhase = s.phase;
      if (s.phase === 'playing') {
        // Picture started, playback resumed or buffering ended: hide after BAR_MS from now.
        if (bar.className.indexOf('is-hidden') < 0) { armHide(); }
      } else if (s.phase === 'buffering' && was === 'playing') {
        // A short stall during playback: only the status text shows, the controls stay as they are.
      } else {
        // Loading, paused, ended, error: controls stay until playback runs again.
        showBar(false);
      }
    }
    paintFocus();
  }

  // Another screen lies over this one (a reminder opened live TV); playback stopped at coveredAt.
  let covered = false;
  let coveredAt = 0;
  /** Plays on where the player was covered, unless a recording needs the connection. */
  function playOn(): void {
    if (d.mayPlay && !d.mayPlay(p.playlistId, function () { if (alive && !covered) { ctl.reopen(coveredAt); } })) { return; }
    ctl.reopen(coveredAt);
  }

  // Viewing progress (Stage 7B.2). `end` = the title finished (counts as watched).
  function save(end: boolean): void {
    // Covered: the position is old; it was saved when the player was covered.
    if (!d.progress || !p.progress || finished || covered) {
      return;
    }
    const s = ctl.state();
    if (s.durationMs <= 0) {
      return;
    }
    // The file could not start where the player was covered: the better position stays.
    if (!end && s.startFailed && s.positionMs < coveredAt) { return; }
    const m = p.progress;
    d.progress.save(p.playlistId, {
      key: m.key, section: m.section, title: m.title, sub: m.sub, poster: m.poster, item: m.item, ref: p.ref,
      pos: end ? s.durationMs : s.positionMs, dur: s.durationMs, at: 0
    });
    if (end) { finished = true; }
  }

  function armHide(): void {
    if (barTimer !== null) {
      d.clearTimer(barTimer);
    }
    barTimer = d.setTimer(function () {
      barTimer = null;
      if (ctl.state().phase === 'playing' && !sheet.isOpen() && !scrubbing) {
        bar.className = 'ss-vbar is-hidden';
        zone = 'scrub';
        paintFocus();
      }
    }, BAR_MS);
  }

  /** Shows the controls. autoHide: (re)start the one hide timer; false: keep them up (timer cleared). */
  function showBar(autoHide: boolean): void {
    bar.className = 'ss-vbar';
    paintFocus();
    if (autoHide) {
      armHide();
    } else if (barTimer !== null) {
      d.clearTimer(barTimer);
      barTimer = null;
    }
  }

  function paintScrub(): void {
    const s = ctl.state();
    if (!scrubbing) {
      bCursor.className = 'ss-vbar__cursor is-hidden';
      bBubble.className = 'ss-vbar__bubble is-hidden';
      return;
    }
    const pct = s.durationMs > 0 ? Math.max(0, Math.min(100, scrubMs * 100 / s.durationMs)) : 0;
    bCursor.className = 'ss-vbar__cursor';
    bBubble.className = 'ss-vbar__bubble';
    bCursor.style.left = pct.toFixed(1) + '%';
    // The bubble stays inside the bar near its ends.
    bBubble.style.left = Math.max(12, Math.min(88, pct)).toFixed(1) + '%';
    const delta = scrubMs - s.positionMs;
    bBubbleTime.textContent = formatTime(scrubMs) + '  (' + (delta >= 0 ? '+' : '−') + formatTime(Math.abs(delta)) + ')';
  }

  function endScrub(): void {
    if (!scrubbing) { return; }
    scrubbing = false;
    paintScrub();
  }

  function hideToast(): void {
    resumeToast = false;
    toast.className = 'ss-toast is-hidden';
    if (toastTimer !== null) { d.clearTimer(toastTimer); toastTimer = null; }
  }

  /** 2026-12-01: the reason when known (the file has no seek index), else the provider-stream text. */
  function noSeekNotice(s: VodState): void {
    notice(t('vod.noSeekTitle'), t(s.noSeekIndex ? 'vod.noSeekIndexText' : 'vod.noSeekText'));
  }

  function seekBy(delta: number): void {
    const s = ctl.state();
    if (!s.seekable) {
      noSeekNotice(s);
      showBar(true);
      return;
    }
    ctl.seekTo(s.positionMs + delta);
    showBar(true);
  }

  /** Stage 7E: ◀▶ move the cursor only; playback is not touched until OK. */
  function scrubBy(delta: number): void {
    const s = ctl.state();
    if (!s.seekable) {
      noSeekNotice(s);
      showBar(true);
      return;
    }
    const max = s.durationMs > 1000 ? s.durationMs - 1000 : Math.max(0, s.positionMs + delta);
    scrubMs = Math.max(0, Math.min(max, (scrubbing ? scrubMs : s.positionMs) + delta));
    scrubbing = true;
    paintScrub();
    showBar(false);
  }

  /** Toast for 5 s (replaces the resume toast). */
  function notice(title: string, body: string): void {
    hideToast();
    clear(toast);
    toast.className = 'ss-toast';
    toast.appendChild(createIcon(d.doc, 'info', '#4FA8FF', 'ss-toast__icon'));
    toast.appendChild(h(d.doc, 'div', { className: 'ss-toast__text' }, [
      h(d.doc, 'div', { className: 'ss-toast__title', text: title }),
      h(d.doc, 'div', { className: 'ss-toast__body', text: body })
    ]));
    toastTimer = d.setTimer(function () { toastTimer = null; hideToast(); }, TOAST_MS);
  }

  function tick(): void {
    tickTimer = null;
    if (!alive || covered) {
      return;
    }
    ctl.tick();
    if (++ticks % SAVE_EVERY_TICKS === 0 && ctl.state().phase === 'playing') {
      save(false);
    }
    tickTimer = d.setTimer(tick, 1000);
  }

  function paintPrompt(): void {
    prompt.className = 'ss-nextep' + (promptOpen ? '' : ' is-hidden');
    nPlay.className = 'ss-nextep__button' + (promptBtn === 0 ? ' is-focused' : '');
    nCancel.className = 'ss-nextep__button' + (promptBtn === 1 ? ' is-focused' : '');
  }
  function episodeSub(e: Episode): string { return t('vod.epSub', { s: e.season, e: e.episode }) + (e.title ? ' · ' + e.title : ''); }
  /** The stream ended by itself: offer the next episode once, when it is known for sure. */
  function checkNext(): void {
    if (nextChecked || !p.series) { return; }
    nextChecked = true;
    const r = nextEpisode(p.series.seasons, p.series.episodeId);
    if (!('episode' in r)) { return; } // last episode, or numbers missing / ambiguous: no prompt
    nextEp = r.episode;
    nName.textContent = episodeSub(r.episode);
    promptOpen = true;
    promptBtn = 0;
    paintPrompt();
  }
  function closePrompt(): void { promptOpen = false; paintPrompt(); }
  /** Plays the next episode in this screen, on the same controller (no second player). */
  function playNext(): void {
    const e = nextEp;
    const ser = p.series;
    closePrompt();
    if (!e || !ser) { return; }
    const sub = episodeSub(e);
    const key = progressKey('series', e.id);
    const part = d.progress ? d.progress.get(p.playlistId, key) : null;
    p.ref = e.streamRef;
    p.title = ser.item.name + ' · ' + sub;
    p.progress = { key: key, section: 'series', title: ser.item.name, sub: sub, poster: e.image || ser.item.poster || '', item: ser.item };
    ser.episodeId = e.id;
    bTitle.textContent = p.title;
    finished = false;
    nextChecked = false;
    nextEp = null;
    audioApplied = false;
    textApplied = false;
    aiStop();
    subtitles.reset();
    online.reset();
    // S3: the online search follows the episode (same series id, new season / episode).
    if (p.subs && p.subs.kind === 'episode') {
      p.subs = { kind: 'episode', tmdbId: p.subs.tmdbId, title: p.subs.title, year: p.subs.year, season: e.season, episode: e.episode };
    }
    ticks = 0;
    coveredAt = 0;
    ctl.play(e.streamRef, part ? part.pos : 0);
    showBar(false);
  }

  /** The interface the phone touch controls call (player-touch.ts): the same actions as the remote. */
  function touchApi(): TouchPlayerApi {
    function key(k: RemoteKeyEvent['key']): void { screen.onKey({ key: k, repeat: false, heldMs: 0, code: 0 }); }
    return {
      live: false,
      title: function () { return p.title; },
      sub: function () { return ''; },
      state: function () { const s = ctl.state(); return { phase: s.phase, positionMs: s.positionMs, durationMs: s.durationMs, seekable: s.seekable }; },
      onChange: function (fn) { return ctl.onChange(function () { fn(); }); },
      key: key,
      back: function () { nav.handleKey({ key: 'back', repeat: false, heldMs: 0, code: 0 }); },
      seekBy: function (ms) { endScrub(); seekBy(ms); },
      seekTo: function (ms) {
        const s = ctl.state();
        endScrub();
        if (!s.seekable) { noSeekNotice(s); return; }
        ctl.seekTo(ms);
      },
      tracks: openTracks,
      episodes: hasEpisodes ? openEpisodes : null,
      busy: function () { return sheet.isOpen() || promptOpen; },
      tapCloses: function () { return sheet.isOpen(); },
      setTimer: d.setTimer,
      clearTimer: d.clearTimer
    };
  }

  const screen = {
    mount: function (layer: HostLayer) {
      const root = layer.element as HTMLElement;
      root.className += ' ss-layer--video';
      setPlaying(true);
      // Stage 7F: no time-of-day clock while watching.
      bar.appendChild(h(d.doc, 'div', { className: 'ss-vbar__top' }, [bTitle]));
      bar.appendChild(h(d.doc, 'div', { className: 'ss-vbar__bottom' }, [
        bTrack,
        h(d.doc, 'div', { className: 'ss-vbar__line' }, [bLeft, h(d.doc, 'div', { className: 'ss-vod__spacer' }), bTime]),
        h(d.doc, 'div', { className: 'ss-vbar__controls' }, [buttons[0], buttons[1], buttons[2], bState, h(d.doc, 'div', { className: 'ss-vod__spacer' }), buttons[3]].concat(hasEpisodes ? [buttons[4]] : []))
      ]));
      // Phone layout: touch controls over the picture instead of the TV bar; sheets and the
      // next-episode prompt stay above them.
      touch = d.touchControls ? d.touchControls(touchApi()) : null;
      const kids: HTMLElement[] = [subs, status, bar, toast];
      if (touch) {
        kids.push(touch.element);
        // Phone: a tap on a sheet row does what OK does (the same path as the remote).
        sheet.setTap(function () { screen.onKey({ key: 'ok', repeat: false, heldMs: 0, code: 0 }); });
      }
      kids.push(sheet.element, prompt);
      root.appendChild(h(d.doc, 'div', { className: 'ss-player' + (touch ? ' ss-player--touch' : '') }, kids));
      paintFocus();
      offState = ctl.onChange(render);
      offLife = d.lifecycle.on(function (e) {
        if (e === 'hidden') { save(false); ctl.suspend(); }
        if (e === 'visible') { ctl.restore(); }
      });
      showBar(false);
      const start = p.startMs && p.startMs > 0 ? p.startMs : 0;
      ctl.play(p.ref, start);
      if (start > 0) {
        resumeToast = true;
        toast.className = 'ss-toast';
        toast.appendChild(createIcon(d.doc, 'history', '#4FA8FF', 'ss-toast__icon'));
        toast.appendChild(h(d.doc, 'div', { className: 'ss-toast__text' }, [
          h(d.doc, 'div', { className: 'ss-toast__title', text: t('vod.resumingAt', { t: formatTime(start) }) }),
          h(d.doc, 'div', { className: 'ss-toast__body', text: t('vod.resumeRestart') })
        ]));
        toastTimer = d.setTimer(function () { toastTimer = null; hideToast(); }, TOAST_MS);
      }
      tickTimer = d.setTimer(tick, 1000);
    },
    // The router hides the previous screen after this one is mounted: the TV guide's video (catch-up
    // from the guide) then stops and makes the page opaque again. Shown = transparent again.
    onShow: function () {
      setPlaying(true);
      if (!covered) { return; }
      covered = false;
      playOn();
      tickTimer = d.setTimer(tick, 1000);
    },
    onHide: function () {
      if (covered) { return; }
      save(false);
      coveredAt = ctl.resumePoint();
      covered = true;
      if (tickTimer !== null) { d.clearTimer(tickTimer); tickTimer = null; }
      ctl.stop();
    },
    onKey: function (e: RemoteKeyEvent) {
      const phase = ctl.state().phase;
      if (phase === 'idle' && (e.key === 'ok' || e.key === 'play' || e.key === 'playPause')) { playOn(); showBar(true); return true; }
      if (promptOpen && (e.key === 'left' || e.key === 'right' || e.key === 'ok')) {
        // The prompt takes ←/→/OK; other keys (pause, ▲▼, info) still work on the playing episode.
        if (e.key === 'ok') { if (promptBtn === 0) { playNext(); } else { closePrompt(); showBar(true); } } else { promptBtn = e.key === 'left' ? 0 : 1; paintPrompt(); }
        return true;
      }
      if (sheet.isOpen()) {
        const r = sheet.key(e.key);
        if (r === 'close' && sheet.isList()) {
          // Back from the AUTO SYNC list: to the sheet, nothing changed.
          syncLines = [];
          syncOpenNormal(SYNC_AUTO_KEY);
        } else if (r && r !== 'close' && r.key.indexOf(SYNC_PREFIX) === 0) {
          syncKey(r);
        } else if (r === 'close') {
          sheet.close();
          lookSample = false;
          drawSample();
          showBar(true);
        } else if (r && r.key.indexOf(LOOK_PREFIX) === 0) {
          lookStep(r.key);
          refreshSheet();
        } else if (r && (r.key === TRANSLATE_KEY || r.key === OWN_KEY || r.key === AI_NOTE_KEY)) {
          // AI-05: the viewer starts (or resumes) the translation; the note row does nothing.
          if (r.key === TRANSLATE_KEY) { aiPick('ai'); } else if (r.key === OWN_KEY) { aiPick('own'); }
          refreshSheet();
        } else if (r && r.key === AI_OTHER_KEY) {
          aiOpen = !aiOpen;
          refreshSheet();
        } else if (r && r.key.indexOf(AI_TO_PREFIX) === 0) {
          aiPickLanguage(r.key.substring(AI_TO_PREFIX.length));
          refreshSheet();
        } else if (r && online.activate(r.key)) {
          // S3: search / download rows; the preference is set once a download is on screen.
          refreshSheet();
        } else if (r) {
          // Subtitles go through the subtitle service (S2): it turns the other source off first.
          if (r.kind === 'audio') { ctl.selectTrack('audio', r.id); } else { subtitles.select(r.key, ctl.tracks()); }
          // A subtitle from the file or Off for this title: the remembered online choice is dropped.
          if (r.kind === 'text' && d.subtitleChoices && r.key.indexOf('ext:') !== 0) { d.subtitleChoices.forget(choiceKey()); }
          if (r.kind === 'audio') { audioApplied = true; } else { textApplied = true; syncLast = ''; aiFollow(); }
          if (d.trackPrefs) {
            if (r.kind === 'audio') { d.trackPrefs.set({ audio: r.language }); } else if (r.key === OFF_KEY) { d.trackPrefs.set({ text: '' }); } else {
              // AI-05 section 8 (D4): a saved subtitle language is the translation target, so picking a
              // track in another language keeps it (as online picks always did); set only when none is saved.
              const next = preferenceAfterPick(d.trackPrefs.get().text, r.language);
              if (next) { d.trackPrefs.set({ text: next }); }
            }
          }
          refreshSheet();
        }
        return true;
      }
      switch (e.key) {
        case 'ok':
          if (phase === 'error') {
            ctl.retry();
          } else if (zone === 'buttons') {
            if (btn === 0) { seekBy(-10000); } else if (btn === 2) { seekBy(10000); } else if (btn === 3) { openTracks(); } else if (btn === 4) { openEpisodes(); return true; } else { ctl.togglePause(); }
          } else if (scrubbing) {
            // Jump to the cursor.
            const to = scrubMs;
            endScrub();
            ctl.seekTo(to);
          } else {
            ctl.togglePause();
          }
          showBar(true);
          return true;
        case 'play':
        case 'pause':
        case 'playPause':
          ctl.togglePause();
          showBar(true);
          return true;
        case 'left':
        case 'right':
          if (zone === 'buttons') {
            btn = Math.max(0, Math.min(lastBtn, btn + (e.key === 'left' ? -1 : 1)));
            paintFocus();
            showBar(true);
            return true;
          }
          if (e.key === 'left' && resumeToast) {
            hideToast();
            // Start over: a seek where the stream allows it, else the title is opened again from 0.
            if (ctl.state().seekable) { ctl.seekTo(0); } else { ctl.play(p.ref, 0); }
            showBar(true);
            return true;
          }
          scrubBy((e.key === 'left' ? -1 : 1) * seekStep(e.heldMs));
          return true;
        case 'rewind':
        case 'fastForward':
          scrubBy((e.key === 'rewind' ? -1 : 1) * seekStep(e.heldMs));
          return true;
        case 'down':
          endScrub();
          if (bar.className.indexOf('is-hidden') < 0) { zone = 'buttons'; btn = 1; paintFocus(); }
          showBar(true);
          return true;
        case 'up':
          zone = 'scrub';
          paintFocus();
          showBar(true);
          return true;
        case 'info':
          showBar(true);
          return true;
        default:
          return false;
      }
    },
    onBack: function () {
      if (promptOpen) {
        closePrompt(); // Cancel: stays on the ended episode; Back again returns to the series
        showBar(true);
        return true;
      }
      if (scrubbing) {
        // Cancel: playback was never changed.
        endScrub();
        showBar(true);
        return true;
      }
      if (sheet.isOpen()) {
        sheet.close();
        lookSample = false;
        drawSample();
        showBar(true);
        return true;
      }
      save(false);
      ctl.stop();
      return false; // router pops back to the details screen
    },
    destroy: function () {
      alive = false;
      setPlaying(false);
      if (barTimer !== null) { d.clearTimer(barTimer); }
      if (tickTimer !== null) { d.clearTimer(tickTimer); }
      if (toastTimer !== null) { d.clearTimer(toastTimer); }
      if (offState) { offState(); }
      if (offLife) { offLife(); }
      aiStop();
      online.destroy();
      subtitles.destroy();
      if (touch) { touch.destroy(); touch = null; }
      ctl.destroy();
    },
    controller: function () { return ctl; },
    /** S2: the subtitle service of this player (S3 adds external subtitles through it). */
    subtitles: function () { return subtitles; }
  };
  return screen;
}
