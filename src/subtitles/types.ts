// Universal Subtitle Engine, S1 (docs/UNIVERSAL-SUBTITLE-ENGINE-AUDIT.md §4).
// Shared types: timed cues, and the provider interface every subtitle source implements.
// Providers live on the server (the Worker keeps their keys); the TV talks to them through an
// adapter with the same shape, so a paid plan or another provider can be added without changes here.
//
// Privacy rule (owner, 2026-11-30): IPTV URLs and credentials never leave the TV. A query carries
// only public identifiers (TMDB / IMDb id, season, episode), a file hash and size, and languages.

/** One subtitle cue. Times in ms on the subtitle's own clock (before offset / rate correction). */
export interface Cue {
  startMs: number;
  endMs: number;
  /** Plain text, lines separated by '\n'. Never HTML: render with textContent only. */
  text: string;
}

export type SubtitleFormat = 'srt' | 'webvtt';

export interface ParseResult {
  ok: boolean;
  format: SubtitleFormat | null;
  cues: Cue[];
  /** Blocks skipped because they could not be read (bad timestamps, empty text). */
  skipped: number;
  /** Why parsing failed ('' when ok). */
  error: '' | 'empty' | 'too-large' | 'unknown-format' | 'no-cues';
}

export interface SubtitleQuery {
  kind: 'movie' | 'episode';
  tmdbId?: number;
  imdbId?: string;
  season?: number;
  episode?: number;
  /** Title and year, only as a weak fallback when no id is known. */
  title?: string;
  year?: number;
  /** Wanted languages, ISO 639-1, most preferred first. */
  languages: string[];
  /** OpenSubtitles-style file hash (16 hex) and size; both or neither. */
  movieHash?: string;
  fileSize?: number;
  /** File or release name for release matching (never a URL). */
  releaseName?: string;
}

/** A subtitle a provider can deliver ("retrieve metadata"). */
export interface SubtitleCandidate {
  provider: string;
  /** Provider's own id for the file. */
  id: string;
  language: string;
  format: string;
  forced: boolean;
  hearingImpaired: boolean;
  releaseName: string;
  /** Frame rate the subtitle was timed for, when stated. */
  fps: number | null;
  /** The provider matched the file hash (made for this exact file). */
  hashMatch: boolean;
  downloads: number;
  /** Internal match confidence 0–100 (ranking, S6). Never shown as "exact" below 90. */
  confidence: number;
  /** S3: the provider states the file is AI or machine translated (shown in the menu). */
  aiTranslated?: boolean;
  /** build 2: the film (or series) the subtitle belongs to, as the provider states it. */
  featureTitle?: string;
  featureYear?: number | null;
  /**
   * 2026-12-01 matching evidence: 'id' = the provider states the same TMDB film (or series id and the
   * same season / episode); 'title' = same title and year only; 'unknown' = the film is not stated.
   */
  identity?: 'id' | 'title-exact' | 'title' | 'unknown';
  /** The uploader is marked trusted by the provider. */
  trusted?: boolean;
}

export type ProviderErrorKind = 'network' | 'timeout' | 'rate-limited' | 'quota' | 'auth' | 'invalid' | 'not-found' | 'unavailable';

export interface ProviderError {
  kind: ProviderErrorKind;
  message: string;
  /** For 'rate-limited' / 'quota': when to try again (epoch ms), when known. */
  retryAt?: number;
}

export interface ProviderStatus {
  available: boolean;
  /** Downloads left in the current period, when the provider says (null = unknown). */
  quotaRemaining: number | null;
  /** Epoch ms when the quota resets, when known. */
  resetAt: number | null;
  lastError: ProviderError | null;
}

export type SearchOutcome = { ok: true; candidates: SubtitleCandidate[] } | { ok: false; error: ProviderError };
export type DownloadOutcome = { ok: true; text: string; format: SubtitleFormat } | { ok: false; error: ProviderError };

export interface Pending<T> {
  result: Promise<T>;
  cancel(): void;
}

/** Every subtitle source implements this (OpenSubtitles adapter in S3; embedded tracks in S2). */
export interface SubtitleProvider {
  id: string;
  /** ISO 639-1 codes it can search ([] = any). */
  languages(): string[];
  formats(): SubtitleFormat[];
  /** Availability, quota and the last error (rate-limit awareness). */
  status(): ProviderStatus;
  /** Never rejects: failures come back as { ok: false }. */
  search(q: SubtitleQuery): Pending<SearchOutcome>;
  download(c: SubtitleCandidate): Pending<DownloadOutcome>;
}
