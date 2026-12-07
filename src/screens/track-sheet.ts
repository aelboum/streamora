// Audio & subtitles side sheet in the VOD player (Stage 7B.2; design P3 "Player · Audio & subtitles").
// Right-hand panel over the video: "Audio" rows, then "Subtitles" with "Off" first. ▲▼ move over the
// rows, OK picks (the chosen row gets a ✓), Back closes. Rows come from the engine's track list, so a
// title with one audio track and no subtitles shows that honestly instead of fake options.
// S2: the subtitle rows come from the subtitle service (subtitles/service.ts): the file's own tracks
// first, external subtitles after them, and one check mark at most.
// S3: an "Online subtitles" part after them (search row, results, what went wrong); the list scrolls
// so the focused row stays visible.
// AUTO SYNC (2026-12-04): a "Sync" part after the subtitle rows while an external subtitle is on
// (AUTO SYNC, the shift with ◀ ▶, reset), and a plain list mode for picking the line (openList).
import type { MediaTrack } from '../player/engine.ts';
import type { Translate } from '../i18n/strings.ts';
import { languageName, uiLanguage } from '../i18n/languages.ts';
import { bestAudioIds } from '../player/track-info.ts';
import { createIcon } from '../components/brand.ts';
import { clear, h } from '../utils/dom.ts';
import type { SubtitleOption } from '../subtitles/service.ts';
import { OFF_KEY, embeddedKey } from '../subtitles/service.ts';
import type { OnlineState } from '../subtitles/online.ts';
import { SEARCH_KEY, EARLIER_KEY, LATER_KEY, SHOW_ALL_KEY, UNCERTAIN_KEY, LAST_KEY, blockedUntil, candidateKey, visibleCandidates } from '../subtitles/online.ts';
import type { Timing } from '../subtitles/timing.ts';
import type { ProviderError, SubtitleCandidate } from '../subtitles/types.ts';
import type { JobState } from '../subtitles/ai-translate.ts';
import { TRANSLATE_KEY, AI_NOTE_KEY, AI_OTHER_KEY, AI_TO_PREFIX } from '../subtitles/ai-translate.ts';
import type { SubStyle } from '../services/track-prefs.ts';
import type { SyncKind } from '../subtitles/sync.ts';
import { formatShift } from '../subtitles/sync.ts';

/** AUTO SYNC rows: ◀ ▶ on a row with this prefix come back from key() with `move`. */
export const SYNC_PREFIX = 'sync:';
export const SYNC_AUTO_KEY = 'sync:auto';
export const SYNC_SHIFT_KEY = 'sync:shift';
export const SYNC_RESET_KEY = 'sync:reset';
export const SYNC_NOTE_KEY = 'sync:note';
/** Rows of the AUTO SYNC list: SYNC_LINE_PREFIX + index in the list. */
export const SYNC_LINE_PREFIX = 'sync:line:';

/** Rows that only tell something (OK does nothing): drawn as plain text, never focused. */
const NOTE_KEYS: Record<string, boolean> = {};
NOTE_KEYS[UNCERTAIN_KEY] = true;
NOTE_KEYS[AI_NOTE_KEY] = true;
NOTE_KEYS[SYNC_NOTE_KEY] = true;
export function isNoteKey(key: string): boolean { return NOTE_KEYS[key] === true; }

/**
 * What the "Sync" part shows: the correction of the external subtitle on screen. Subtitles from the
 * file are drawn by the player at its own moments, so the part is left out for them (phase 1).
 */
export interface SyncView {
  /** Correction at the playback position (ms, + = later). */
  shiftMs: number;
  /** Manual step (ms). */
  stepMs: number;
  /** Reference points in use. */
  points: number;
  /** Result of the last AUTO SYNC press ('' = none yet). */
  last: SyncKind | '';
}

/** The rows of the "Sync" part (none while no external subtitle is on). */
export function syncRows(t: Translate, v: SyncView | null): SheetAction[] {
  if (!v) { return []; }
  const dec = t('num.dec');
  const step = (v.stepMs / 1000).toFixed(1).replace('.', dec) + ' s';
  const out: SheetAction[] = [
    { key: SYNC_AUTO_KEY, label: t('vod.syncAuto'), language: '' },
    { key: SYNC_SHIFT_KEY, label: t('vod.syncShift', { s: formatShift(v.shiftMs, dec) }), language: '', hint: t('vod.syncStep', { step: step }),
      summary: v.shiftMs ? formatShift(v.shiftMs, dec) : '' }
  ];
  if (v.last === 'restart') { out.push({ key: SYNC_NOTE_KEY, label: t('vod.syncRestart'), language: '' }); } else if (v.points > 1) {
    out.push({ key: SYNC_NOTE_KEY, label: t('vod.syncDrift', { n: v.points }), language: '' });
  }
  out.push({ key: SYNC_RESET_KEY, label: t('vod.syncReset'), language: '' });
  return out;
}

/** Row keys of the "Subtitle look" part: OK steps to the next choice (shown at once in the player). */
export const LOOK_PREFIX = 'look:';
export const SIZE_KEYS: Record<SubStyle['size'], string> = { s: 'set.subSizeS', m: 'set.subSizeM', l: 'set.subSizeL', xl: 'set.subSizeXL' };
export const COLOR_KEYS: Record<SubStyle['color'], string> = { white: 'set.subColorWhite', yellow: 'set.subColorYellow' };
export const BG_KEYS: Record<SubStyle['bg'], string> = { box: 'set.subBgBox', shadow: 'set.subBgShadow', none: 'set.subBgNone' };
export const POS_KEYS: Record<SubStyle['pos'], string> = { low: 'set.subPosLow', high: 'set.subPosHigh' };

/** The four rows of the "Subtitle look" part ("Size: Large"), keys LOOK_PREFIX + size / color / bg / pos. */
export function lookRows(t: Translate, s: SubStyle): SheetAction[] {
  return [
    { key: LOOK_PREFIX + 'size', label: t('vod.lookSize') + ': ' + t(SIZE_KEYS[s.size]), language: '' },
    { key: LOOK_PREFIX + 'color', label: t('vod.lookColor') + ': ' + t(COLOR_KEYS[s.color]), language: '' },
    { key: LOOK_PREFIX + 'bg', label: t('vod.lookBg') + ': ' + t(BG_KEYS[s.bg]), language: '' },
    { key: LOOK_PREFIX + 'pos', label: t('vod.lookPos') + ': ' + t(POS_KEYS[s.pos]), language: '' }
  ];
}

/** S3: a row of the "Online subtitles" part (search, a result). */
export interface SheetAction {
  key: string; label: string; language: string;
  /** A smaller second line under the label (round 1, 2026-12-04). */
  hint?: string;
  /** A smaller second line shown only while the row has the focus (e.g. the release name). */
  detail?: string;
  /** Shown next to the closed part's name (e.g. the sync shift "+0.5 s"). */
  summary?: string;
}

/** A part of the sheet that opens and closes with OK on its name row (closed each time the sheet opens). */
export const FOLD_PREFIX = 'fold:';

/** Source names in result rows: short. */
function shortSource(s: string): string { return s === 'OpenSubtitles' ? 'OS' : s; }

/** "NL", "PT-BR"; "??" when unknown. */
function langCode(l: string): string { return l ? l.toUpperCase() : '??'; }

/** S3: online results shown at most (best first); a new search can be run from the search row. */
export const MAX_ONLINE_ROWS = 15;
/** Rows kept for alternatives (English) when the preferred language alone would fill the list. */
export const ONLINE_RESERVE = 5;

/**
 * A row of the sheet. Subtitle rows (S2) also carry the subtitle service's option key
 * (subtitles/service.ts: OFF_KEY, 'e:<id>' for a track in the file, the key of an external subtitle);
 * `id` is the engine track id, −1 for Off and for external subtitles.
 */
export interface TrackRow {
  kind: 'audio' | 'text'; id: number; language: string; key: string;
  /** AUTO SYNC: ◀ (−1) or ▶ (+1) on a row whose key starts with SYNC_PREFIX. */
  move?: number;
}

export interface TrackSheet {
  element: HTMLElement;
  isOpen(): boolean;
  /**
   * `subs`: the subtitle service's rows (S2); without it the subtitle rows come from `tracks`.
   * `online`: S3 rows of the "Online subtitles" part (none: the part is left out).
   * `look`: rows of the "Subtitle look" part at the end (lookRows; none: left out).
   */
  open(tracks: MediaTrack[], subs?: SubtitleOption[], online?: SheetAction[], look?: SheetAction[], sync?: SheetAction[]): void;
  /** Re-reads the list while open (selection changed); keeps the focused row. Ignored in list mode. */
  update(tracks: MediaTrack[], subs?: SubtitleOption[], online?: SheetAction[], look?: SheetAction[], sync?: SheetAction[]): void;
  /** AUTO SYNC: a plain list (title, a short hint, rows) instead of the tracks; `focus` = row index. */
  openList(title: string, hint: string, rows: SheetAction[], focus: number, empty: string): void;
  /** New labels for the rows of openList's list (same rows, same order); the focus stays. */
  relabel(labels: string[]): void;
  /** true while openList's list is shown. */
  isList(): boolean;
  /** Moves the focus to the row with this key (if it is there). */
  focusKey(key: string): void;
  close(): void;
  /** Returns the picked row on OK, 'close' on Back, null for other keys (consumed while open). */
  key(k: string): TrackRow | 'close' | null;
  /**
   * Multi-device Android P3 (phone layout): a tap on a row focuses it and runs `ok` (the player's
   * OK path, so a tap does what OK does); the sheet becomes a bottom sheet (ss-tracks--touch).
   * Never set on Samsung or in the TV layout.
   */
  setTap(ok: () => void): void;
}

const CODEC: Record<string, string> = {
  aac: 'AAC', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', dts: 'DTS', truehd: 'Dolby TrueHD', mp3: 'MP3', mp2: 'MP2',
  opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', pcm: 'PCM', alac: 'ALAC'
};
const IMAGE_SUBS: Record<string, boolean> = { pgs: true, vobsub: true, dvbsub: true };
/** Stage 7F-E: subtitle formats named in the row (only when the file states the codec). */
const SUB_FORMAT: Record<string, string> = {
  srt: 'SRT', ass: 'ASS', webvtt: 'WebVTT', ttml: 'TTML', tx3g: 'MP4 Timed Text', pgs: 'PGS', vobsub: 'VobSub', dvbsub: 'DVB'
};

function channelText(t: Translate, n: number): string {
  return n === 1 ? t('vod.mono') : n === 2 ? t('vod.stereo') : n === 6 ? '5.1' : n === 8 ? '7.1' : n > 0 ? t('vod.channels', { n: n }) : '';
}

/**
 * Row text: language name in the UI language (or "Unknown language" when neither the file nor the
 * player states one; "Unknown language 1", "… 2" when several tracks of the list have none — Stage 7F),
 * then what is known about the track: channels, codec, bitrate, "Best quality", forced,
 * the track's own name. `dup` numbers rows whose text would otherwise be identical.
 */
export function trackLabel(t: Translate, tr: MediaTrack, _n: number, opts?: { best?: boolean; dup?: number; unknownN?: number }): string {
  const ui = uiLanguage(t);
  const lang = languageName(tr.language, ui, tr.langExact);
  // `_n` (position in the list) is kept for callers; a missing language is never guessed.
  let main = lang || (opts && opts.unknownN ? t('vod.unknownLangN', { n: opts.unknownN }) : t('vod.unknownLang'));
  if (opts && opts.dup) { main += ' (' + opts.dup + ')'; }
  const parts: string[] = [];
  if (tr.kind === 'audio') {
    const ch = channelText(t, tr.channels || 0);
    if (ch) { parts.push(ch); }
    if (tr.codec && CODEC[tr.codec]) { parts.push(CODEC[tr.codec]); }
    if (tr.bitrate && tr.bitrate >= 8000) { parts.push(t('vod.kbps', { n: Math.round(tr.bitrate / 1000) })); }
  } else {
    // Stage 7F-E: flags only as the file states them (FlagForced, FlagHearingImpaired, a CEA-608 track).
    if (tr.forced) { parts.push(t('vod.forced')); }
    if (tr.sdh) { parts.push(t('vod.sdh')); }
    if (tr.codec === 'cea608') { parts.push(t('vod.cc')); }
    if (tr.codec && IMAGE_SUBS[tr.codec]) { parts.push(t('vod.imageSubs')); }
    const f = tr.codec && SUB_FORMAT[tr.codec] ? SUB_FORMAT[tr.codec] : '';
    if (f && (tr.name || '').toLowerCase().indexOf(f.toLowerCase()) < 0) { parts.push(f); }
  }
  const nm = tr.name || '';
  if (nm && nm.toLowerCase() !== lang.toLowerCase() && nm.toLowerCase() !== languageName(tr.language, 'en', tr.langExact).toLowerCase() &&
    nm.toLowerCase() !== (tr.language || '').toLowerCase() &&
    !(tr.forced && /^forced$/i.test(nm)) && !(tr.sdh && /^sdh$/i.test(nm))) {
    parts.push(nm);
  }
  if (tr.kind === 'audio' && opts && opts.best) { parts.push(t('vod.best')); }
  if (!parts.length && tr.label && tr.channels === undefined) { parts.push(tr.label); }
  return parts.length ? main + ' · ' + parts.join(' · ') : main;
}

/** Row texts for one kind, numbering rows that would read the same. */
export function trackLabels(t: Translate, list: MediaTrack[], best: number[]): string[] {
  const ui = uiLanguage(t);
  // Tracks without a language are numbered among themselves when there are several.
  const unknown: number[] = [];
  let unknownCount = 0;
  for (let i = 0; i < list.length; i++) {
    if (!languageName(list[i].language, ui, list[i].langExact)) { unknownCount++; unknown.push(unknownCount); } else { unknown.push(0); }
  }
  if (unknownCount < 2) { for (let i = 0; i < unknown.length; i++) { unknown[i] = 0; } }
  const plain: string[] = [];
  const count: Record<string, number> = {};
  for (let i = 0; i < list.length; i++) {
    const b = best.indexOf(list[i].id) >= 0;
    plain.push(trackLabel(t, list[i], i + 1, { best: b, unknownN: unknown[i] }));
    count[plain[i]] = (count[plain[i]] || 0) + 1;
  }
  const seen: Record<string, number> = {};
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    if (count[plain[i]] > 1) {
      seen[plain[i]] = (seen[plain[i]] || 0) + 1;
      out.push(trackLabel(t, list[i], i + 1, { best: best.indexOf(list[i].id) >= 0, dup: seen[plain[i]], unknownN: unknown[i] }));
    } else {
      out.push(plain[i]);
    }
  }
  return out;
}

/**
 * S2: row text of an external subtitle (S3 onwards): language, then what the source states (forced,
 * SDH, format), the release name and the provider. Never guessed.
 */
export function externalLabel(t: Translate, o: SubtitleOption): string {
  // A downloaded online subtitle: the same short form as its result row ("NL-Film (2026) · SubDL").
  if (/^ext:(opensubtitles|subdl):/.test(o.key) && o.name) {
    const flags: string[] = [];
    if (o.forced) { flags.push(t('vod.forced')); }
    if (o.hearingImpaired) { flags.push(t('vod.sdh')); }
    if (o.provider) { flags.push(shortSource(o.provider)); }
    return langCode(o.language) + '-' + o.name + (flags.length ? ' · ' + flags.join(' · ') : '');
  }
  const lang = languageName(o.language, uiLanguage(t), true);
  const parts: string[] = [];
  if (o.forced) { parts.push(t('vod.forced')); }
  if (o.hearingImpaired) { parts.push(t('vod.sdh')); }
  if (o.format && SUB_FORMAT[o.format]) { parts.push(SUB_FORMAT[o.format]); }
  if (o.name) { parts.push(o.name); }
  if (o.provider) { parts.push(o.provider); }
  const main = lang || t('vod.unknownLang');
  return parts.length ? main + ' · ' + parts.join(' · ') : main;
}

/** Local time "HH:MM" of an epoch ms (Tizen 3.0: no padStart). */
function clock(ms: number): string {
  const d = new Date(ms);
  const hh = d.getHours();
  const mm = d.getMinutes();
  return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
}

/** What a refusal or failure means for the viewer (one short line). */
export function onlineProblem(t: Translate, e: ProviderError, now: number): string {
  const until = blockedUntil(e, now);
  if (e.kind === 'quota') { return until ? t('vod.subsQuotaAt', { t: clock(until) }) : t('vod.subsQuota'); }
  // A wait longer than a moment says until when (e.g. the hourly search limit), not "a moment".
  if (e.kind === 'rate-limited') { return until && until - now > 90000 ? t('vod.subsBusyAt', { t: clock(until) }) : t('vod.subsBusy'); }
  if (e.kind === 'unavailable' || e.kind === 'auth') { return t('vod.subsUnavailable'); }
  if (e.kind === 'invalid') { return t('vod.subsInvalid'); }
  return t('vod.subsFailed');
}

/** S3: row text of an online result (not downloaded yet): language, forced, SDH, AI, release, source. */
/** The film a result belongs to, "The Ghost and The Gun (2026)"; the release name when not known. */
export function candidateTitle(t: Translate, c: SubtitleCandidate): string {
  if (c.featureTitle) { return c.featureTitle + (c.featureYear ? ' (' + c.featureYear + ')' : ''); }
  return c.releaseName || languageName(c.language, uiLanguage(t), true) || t('vod.unknownLang');
}

/**
 * Owner, 2026-12-04: short result rows, "NL-The Ghost and The Gun (2026) · SDH · SubDL". The release
 * name is shown under the focused row only (onlineRows, `detail`).
 */
export function candidateLabel(t: Translate, c: SubtitleCandidate, source: string): string {
  const parts: string[] = [];
  // build 2: made for exactly this file (fingerprint).
  if (c.hashMatch) { parts.push(t('vod.subsExact')); }
  if (c.forced) { parts.push(t('vod.forced')); }
  if (c.hearingImpaired) { parts.push(t('vod.sdh')); }
  if (c.aiTranslated) { parts.push(t('vod.subsAi')); }
  parts.push(shortSource(source));
  return langCode(c.language) + '-' + candidateTitle(t, c) + ' · ' + parts.join(' · ');
}

/**
 * S3: the "Online subtitles" rows: the search row (its text says what is going on), then the
 * results (at most MAX_ONLINE_ROWS). `source` names the provider.
 */
export function onlineRows(t: Translate, s: OnlineState, now: number, source: (provider: string) => string, timing?: Timing | null): SheetAction[] {
  let search = t('vod.subsSearch');
  if (s.phase === 'searching') { search = t('vod.subsSearching'); } else if (s.phase === 'empty') { search = t('vod.subsNone'); } else if (s.phase === 'error' && s.error) {
    search = onlineProblem(t, s.error, now);
  }
  const out: SheetAction[] = [];
  // build 2: while an online subtitle is on, two rows move it 0.5 s earlier / later.
  if (timing) {
    const o = timing.offsetMs / 1000;
    const shift = (o > 0 ? '+' : o < 0 ? '−' : '') + Math.abs(o).toFixed(1) + ' s';
    out.push({ key: EARLIER_KEY, label: t('vod.subsEarlier', { s: shift }), language: '' });
    out.push({ key: LATER_KEY, label: t('vod.subsLater', { s: shift }), language: '' });
  }
  // E (2026-12-02): whether the subtitle on screen is kept on the USB drive (a note; OK does nothing).
  if (s.kept) { out.push({ key: AI_NOTE_KEY, label: t(s.kept === 'kept' ? 'vod.subsKept' : s.kept === 'absent' ? 'vod.subsNotKept' : 'vod.subsKeepError'), language: '' }); }
  // 2026-12-01: the subtitle chosen for this title before — one OK, no search (a normal download).
  if (s.last) {
    const lk = candidateKey(s.last);
    let label = t('vod.subsLast', { s: candidateLabel(t, s.last, source(s.last.provider)) });
    if (s.busyKey === lk) { label = t('vod.subsDownloading') + ' · ' + label; } else if (s.failedKey === lk && s.failed) { label = onlineProblem(t, s.failed, now) + ' · ' + label; }
    out.push({ key: LAST_KEY, label: label, language: s.last.language });
  }
  out.push({ key: SEARCH_KEY, label: search, language: '' });
  // 2026-12-01: one result when the evidence is strong enough (the others behind "show all");
  // otherwise all of them, under a clear "not verified" warning.
  // Owner, 2026-12-04: the results are closed by default (the menu got long): the best one (or the
  // first) stays, "Show all" opens the rest.
  const collapsed = !s.showAll;
  let shown: SubtitleCandidate[];
  if (collapsed) {
    shown = [];
    for (let i = 0; i < s.candidates.length; i++) { if (candidateKey(s.candidates[i]) === s.bestKey) { shown.push(s.candidates[i]); } }
    if (!shown.length && s.candidates.length) { shown.push(s.candidates[0]); }
  } else {
    // The preferred language first; English alternatives keep at least ONLINE_RESERVE rows.
    shown = visibleCandidates(s.candidates, MAX_ONLINE_ROWS, ONLINE_RESERVE);
  }
  if (s.mode === 'uncertain' && shown.length) { out.push({ key: UNCERTAIN_KEY, label: t('vod.subsUncertain'), language: '' }); }
  // Rows that would read the same get a number: "(2)", "(3)".
  const seen: Record<string, number> = {};
  for (let i = 0; i < shown.length; i++) {
    const c = shown[i];
    const k = candidateKey(c);
    let label = candidateLabel(t, c, source(c.provider));
    seen[label] = (seen[label] || 0) + 1;
    if (seen[label] > 1) { label = label.replace(' · ', ' (' + seen[label] + ') · '); }
    // The best one of a reliable (not fingerprint-verified) match says so, never "exact".
    if (k === s.bestKey && !c.hashMatch) { label = label.replace(' · ', ' · ' + t('vod.subsBestMatch') + ' · '); }
    if (s.busyKey === k) { label = t('vod.subsDownloading') + ' · ' + label; } else if (s.failedKey === k && s.failed) { label = onlineProblem(t, s.failed, now) + ' · ' + label; }
    const detail = c.releaseName && c.releaseName !== candidateTitle(t, c) ? c.releaseName : '';
    out.push({ key: k, label: label, language: c.language, detail: detail || undefined });
  }
  if (s.showAll || s.candidates.length > shown.length) {
    out.push({ key: SHOW_ALL_KEY, label: s.showAll ? t('vod.subsShowLess') + ' ▾' : t('vod.subsShowAll', { n: s.candidates.length }) + ' ▸', language: '' });
  }
  return out;
}

/**
 * AI-05: the translate row (and a note row) for the online subtitle on screen. `job` null = not
 * started for this subtitle and language. The row never starts anything by itself.
 */
export function aiRows(t: Translate, target: string, job: JobState | null, now: number): SheetAction[] {
  const l = languageName(target, uiLanguage(t), true) || target;
  if (!job || job.phase === 'idle') { return [{ key: TRANSLATE_KEY, label: t('vod.aiTranslate', { l: l }), language: '' }]; }
  const out: SheetAction[] = [];
  const pct = job.total ? Math.floor(job.done * 100 / job.total) : 0;
  function why(r: string): string {
    return r === 'quota' ? t('vod.aiWhyQuota') : r === 'busy' ? t('vod.aiWhyBusy') : r === 'network' ? t('vod.aiWhyNetwork') : r === 'invalid' ? t('vod.aiWhyInvalid') : t('vod.aiWhyError');
  }
  if (job.phase === 'checking') {
    out.push({ key: TRANSLATE_KEY, label: t('vod.aiChecking'), language: '' });
  } else if (job.phase === 'extracting') {
    // Section 8: the embedded subtitle is read from the film first.
    out.push({ key: TRANSLATE_KEY, label: job.total ? t('vod.aiExtracting', { d: job.done, n: job.total }) : t('vod.aiChecking'), language: '' });
  } else if (job.phase === 'failed' && job.reason === 'unusable') {
    out.push({ key: AI_NOTE_KEY, label: t('vod.aiUnusable'), language: '' });
    return out;
  } else if (job.phase === 'running') {
    out.push({ key: TRANSLATE_KEY, label: t('vod.aiProgress', { l: l, d: job.done, n: job.total, p: pct }), language: '' });
  } else if (job.phase === 'paused') {
    const when = job.resumeAt > now ? t('vod.aiResumeAt', { time: clock(job.resumeAt) }) : t('vod.aiResumeOk');
    out.push({ key: TRANSLATE_KEY, label: t('vod.aiPaused', { p: pct, why: (job.reason ? why(job.reason) + ' · ' : '') + when }), language: '' });
  } else if (job.phase === 'failed') {
    const label = job.reason === 'no-ai' ? t('vod.aiNoAi') : job.reason === 'disabled' ? t('vod.aiDisabled') : t('vod.aiPaused', { p: pct, why: why(job.reason) + ' · ' + t('vod.aiResumeOk') });
    out.push({ key: TRANSLATE_KEY, label: label, language: '' });
  } else if (job.phase === 'done') {
    out.push({ key: AI_NOTE_KEY, label: job.reused ? t('vod.aiReused') : job.saved ? t('vod.aiSaved') : t('vod.aiNoUsb'), language: '' });
    return out;
  }
  // D9: without a drive nothing is kept for next time, and the viewer is told so.
  if (job.usb === 'absent' || job.usb === 'error') { out.push({ key: AI_NOTE_KEY, label: t('vod.aiNoUsb'), language: '' }); }
  return out;
}

/**
 * Section 8.3: the translate row while no subtitle is on: 'idle' (OK picks a source), 'searching'
 * (an online subtitle is being looked for), 'nothing' (no subtitle to translate was found).
 */
export function aiAutoRows(t: Translate, target: string, phase: 'idle' | 'searching' | 'nothing'): SheetAction[] {
  const l = languageName(target, uiLanguage(t), true) || target;
  if (phase === 'searching') { return [{ key: AI_NOTE_KEY, label: t('vod.aiSearching'), language: '' }]; }
  const out: SheetAction[] = [{ key: TRANSLATE_KEY, label: t('vod.aiTranslate', { l: l }), language: '' }];
  if (phase === 'nothing') { out.push({ key: AI_NOTE_KEY, label: t('vod.aiNothing'), language: '' }); }
  return out;
}

/** B (2026-12-02): "Translate into another language…"; open, the languages that can be chosen. */
export function aiOtherRows(t: Translate, langs: string[], open: boolean): SheetAction[] {
  if (!langs.length) { return []; }
  const out: SheetAction[] = [{ key: AI_OTHER_KEY, label: t('vod.aiOther'), language: '' }];
  for (let i = 0; open && i < langs.length; i++) {
    out.push({ key: AI_TO_PREFIX + langs[i], label: t('vod.aiInto', { l: languageName(langs[i], uiLanguage(t), true) || langs[i] }), language: '' });
  }
  return out;
}

/** Subtitle rows from the engine's list alone (callers without a subtitle service). */
function plainOptions(tracks: MediaTrack[]): SubtitleOption[] {
  const out: SubtitleOption[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    if (tr.kind !== 'text') { continue; }
    out.push({
      source: 'embedded', key: embeddedKey(tr.id), trackId: tr.id, language: tr.language, langExact: tr.langExact !== false, format: tr.codec || '',
      forced: !!tr.forced, hearingImpaired: !!tr.sdh, image: false, name: tr.name || '', provider: '', selected: tr.selected, track: tr
    });
  }
  return out;
}

export function createTrackSheet(doc: Document, t: Translate): TrackSheet {
  const list = h(doc, 'div', { className: 'ss-tracks__list' });
  const title = h(doc, 'div', { className: 'ss-tracks__title', text: t('vod.tracks') });
  const titleHint = h(doc, 'div', { className: 'ss-tracks__lead is-hidden' });
  const root = h(doc, 'div', { className: 'ss-tracks is-hidden' }, [title, titleHint, list]);
  let rows: TrackRow[] = [];
  let els: HTMLElement[] = [];
  let focus = 0;
  let open = false;
  let listMode = false;
  /** Parts opened with OK on their name row (FOLD_PREFIX); all closed again when the sheet opens. */
  let folds: Record<string, boolean> = {};
  let last: { tracks: MediaTrack[]; given?: SubtitleOption[]; online?: SheetAction[]; look?: SheetAction[]; sync?: SheetAction[] } | null = null;
  /** The label elements of openList's rows (relabel). */
  let listNames: HTMLElement[] = [];
  let tapOk: (() => void) | null = null;
  let rootClass = 'ss-tracks';
  /** Phone layout: a tap on row `at` focuses it and runs OK. */
  function tappable(el: HTMLElement, at: number): void {
    if (!tapOk) { return; }
    el.addEventListener('click', function () {
      if (!tapOk || !open || els[at] !== el) { return; }
      focus = at;
      paint();
      tapOk();
    }, false);
  }

  function build(tracks: MediaTrack[], given?: SubtitleOption[], online?: SheetAction[], look?: SheetAction[], sync?: SheetAction[]): void {
    last = { tracks: tracks, given: given, online: online, look: look, sync: sync };
    clear(list);
    rows = [];
    els = [];
    title.textContent = t('vod.tracks');
    titleHint.className = 'ss-tracks__lead is-hidden';
    const audio: MediaTrack[] = [];
    for (let i = 0; i < tracks.length; i++) { if (tracks[i].kind === 'audio') { audio.push(tracks[i]); } }
    // Embedded subtitle rows first (file order), then external ones (S2: subtitles/service.ts).
    const subs = given || plainOptions(tracks);
    const text: MediaTrack[] = [];
    for (let i = 0; i < subs.length; i++) { const tr = subs[i].track; if (subs[i].source === 'embedded' && tr) { text.push(tr); } }
    function row(r: TrackRow, label: string, selected: boolean, hint?: string, detail?: string, cls?: string): void {
      const name = h(doc, 'div', { className: 'ss-tracks__name', text: label });
      const lines: HTMLElement[] = [name];
      if (hint) { lines.push(h(doc, 'div', { className: 'ss-tracks__hint', text: hint })); }
      if (detail) { lines.push(h(doc, 'div', { className: 'ss-tracks__hint is-detail', text: detail })); }
      const body = lines.length > 1 ? h(doc, 'div', { className: 'ss-tracks__body' }, lines) : name;
      const el = h(doc, 'div', { className: 'ss-tracks__row' + (selected ? ' is-selected' : '') + (cls ? ' ' + cls : '') }, [
        body,
        selected ? createIcon(doc, 'check', '#4FA8FF', 'ss-tracks__check') : h(doc, 'div', { className: 'ss-tracks__check' })
      ]);
      rows.push(r);
      els.push(el);
      tappable(el, els.length - 1);
      list.appendChild(el);
    }
    /** A row that only tells something: plain text, skipped by ▲▼. */
    function action(a: SheetAction): void {
      if (isNoteKey(a.key)) {
        list.appendChild(h(doc, 'div', { className: 'ss-tracks__row is-note' }, [h(doc, 'div', { className: 'ss-tracks__name', text: a.label })]));
        return;
      }
      row({ kind: 'text', id: -1, language: a.language, key: a.key }, a.label, false, a.hint, a.detail);
    }
    /** The name row of a part that opens and closes (closed: "Sync (+0.5 s) ▸"). true = open. */
    function fold(id: string, name: string, summary: string): boolean {
      const isOpen = folds[id] === true;
      row({ kind: 'text', id: -1, language: '', key: FOLD_PREFIX + id }, name + (summary && !isOpen ? ' (' + summary + ')' : '') + (isOpen ? ' ▾' : ' ▸'), false, undefined, undefined, 'is-fold');
      return isOpen;
    }
    function onlinePart(): void {
      if (!online || !online.length) { return; }
      list.appendChild(h(doc, 'div', { className: 'ss-tracks__head', text: t('vod.subsOnline') }));
      for (let i = 0; i < online.length; i++) { action(online[i]); }
    }
    function syncPart(): void {
      if (!sync || !sync.length) { return; }
      let summary = '';
      for (let i = 0; i < sync.length; i++) { if (sync[i].summary) { summary = sync[i].summary as string; } }
      if (!fold('sync', t('vod.sync'), summary)) { return; }
      for (let i = 0; i < sync.length; i++) { action(sync[i]); }
    }
    function lookPart(): void {
      if (!look || !look.length) { return; }
      if (!fold('look', t('vod.subLook'), '')) { return; }
      for (let i = 0; i < look.length; i++) { row({ kind: 'text', id: -1, language: '', key: look[i].key }, look[i].label, false); }
    }
    if (!audio.length && !subs.length) {
      list.appendChild(h(doc, 'div', { className: 'ss-tracks__empty', text: t('vod.noTracks') }));
      onlinePart();
      lookPart();
      return;
    }
    if (audio.length) {
      list.appendChild(h(doc, 'div', { className: 'ss-tracks__head', text: t('vod.audio') }));
      const al = trackLabels(t, audio, bestAudioIds(audio));
      for (let i = 0; i < audio.length; i++) {
        row({ kind: 'audio', id: audio[i].id, language: audio[i].language, key: '' }, al[i], audio[i].selected);
      }
    }
    list.appendChild(h(doc, 'div', { className: 'ss-tracks__head', text: t('vod.subs') }));
    // One check mark at most among the subtitle rows: the service marks one source only.
    let anyOn = false;
    for (let i = 0; i < subs.length; i++) { if (subs[i].selected) { anyOn = true; } }
    row({ kind: 'text', id: -1, language: '', key: OFF_KEY }, t('vod.subsOff'), !anyOn);
    const tl = trackLabels(t, text, []);
    let n = 0;
    for (let i = 0; i < subs.length; i++) {
      const o = subs[i];
      const label = o.source === 'embedded' && o.track ? tl[n++] : externalLabel(t, o);
      row({ kind: 'text', id: o.trackId, language: o.language, key: o.key }, label, o.selected);
    }
    syncPart();
    onlinePart();
    lookPart();
  }

  function paint(): void {
    for (let i = 0; i < els.length; i++) {
      els[i].className = els[i].className.replace(/ ?is-focused/g, '') + (i === focus ? ' is-focused' : '');
    }
    // S3: keep the focused row in view (the list can be longer than the panel).
    const el = els[focus];
    if (!el || typeof el.offsetTop !== 'number' || typeof list.clientHeight !== 'number' || !list.clientHeight) { return; }
    // The list is position: relative (vod.css), so a row's offsetTop is measured from the list.
    const top = el.offsetTop;
    const margin = 90;
    if (top - margin < list.scrollTop) { list.scrollTop = Math.max(0, top - margin); } else if (top + el.offsetHeight + margin > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + el.offsetHeight + margin - list.clientHeight;
    }
  }

  return {
    element: root,
    isOpen: function () { return open; },
    open: function (tracks, subs, online, look, sync) {
      // Closed parts again when the sheet opens; not when it comes back from the AUTO SYNC list.
      if (!open) { folds = {}; }
      listMode = false;
      build(tracks, subs, online, look, sync);
      if (typeof list.scrollTop === 'number') { list.scrollTop = 0; }
      focus = 0;
      for (let i = 0; i < els.length; i++) { if (/is-selected/.test(els[i].className)) { focus = i; break; } }
      open = true;
      root.className = rootClass;
      paint();
    },
    update: function (tracks, subs, online, look, sync) {
      if (!open || listMode) { return; }
      const f = focus;
      build(tracks, subs, online, look, sync);
      focus = Math.max(0, Math.min(els.length - 1, f));
      paint();
    },
    openList: function (head, hint, items, at, empty) {
      clear(list);
      rows = [];
      els = [];
      title.textContent = head;
      titleHint.textContent = hint;
      titleHint.className = 'ss-tracks__lead' + (hint ? '' : ' is-hidden');
      listNames = [];
      for (let i = 0; i < items.length; i++) {
        const nm = h(doc, 'div', { className: 'ss-tracks__name', text: items[i].label });
        listNames.push(nm);
        const el = h(doc, 'div', { className: 'ss-tracks__row' }, [nm, h(doc, 'div', { className: 'ss-tracks__check' })]);
        rows.push({ kind: 'text', id: -1, language: items[i].language, key: items[i].key });
        els.push(el);
        tappable(el, els.length - 1);
        list.appendChild(el);
      }
      if (!items.length) { list.appendChild(h(doc, 'div', { className: 'ss-tracks__empty', text: empty })); }
      if (typeof list.scrollTop === 'number') { list.scrollTop = 0; }
      focus = Math.max(0, Math.min(els.length - 1, at));
      listMode = true;
      open = true;
      root.className = rootClass;
      paint();
    },
    isList: function () { return open && listMode; },
    relabel: function (labels) {
      if (!listMode) { return; }
      for (let i = 0; i < listNames.length && i < labels.length; i++) {
        if (listNames[i].textContent !== labels[i]) { listNames[i].textContent = labels[i]; }
      }
    },
    focusKey: function (key) {
      for (let i = 0; i < rows.length; i++) { if (rows[i].key === key) { focus = i; paint(); return; } }
    },
    close: function () {
      open = false;
      listMode = false;
      root.className = rootClass + ' is-hidden';
    },
    setTap: function (ok) {
      tapOk = ok;
      root.setAttribute('data-touch', 'native');
      rootClass = 'ss-tracks ss-tracks--touch';
      root.className = rootClass + (open ? '' : ' is-hidden');
    },
    key: function (k) {
      if (k === 'back') { return 'close'; }
      if (k === 'up' || k === 'down') {
        if (els.length) {
          focus = Math.max(0, Math.min(els.length - 1, focus + (k === 'up' ? -1 : 1)));
          paint();
        }
        return null;
      }
      if (k === 'ok') {
        const r = rows[focus];
        if (r && !listMode && r.key.indexOf(FOLD_PREFIX) === 0 && last) {
          const id = r.key.slice(FOLD_PREFIX.length);
          folds[id] = !folds[id];
          build(last.tracks, last.given, last.online, last.look, last.sync);
          for (let i = 0; i < rows.length; i++) { if (rows[i].key === r.key) { focus = i; } }
          paint();
          return null;
        }
        return r || null;
      }
      if ((k === 'left' || k === 'right') && !listMode) {
        const r = rows[focus];
        if (r && r.key.indexOf(SYNC_PREFIX) === 0) { return { kind: r.kind, id: r.id, language: r.language, key: r.key, move: k === 'left' ? -1 : 1 }; }
      }
      return null;
    }
  };
}
