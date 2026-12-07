// Start-up film through "Update now" (2026-12-07). "Update now" carries only app.js and app.css, so a
// device keeps the films of its last full install. The build writes each film's SHA-512 into app.js
// (__SS_FILMS__), which is signed with the update. An app that runs as a stored update downloads a
// film it does not have yet from the relay (GET /v1/film/<id>), checks it against that hash and keeps
// it; from the next start the splash plays the stored film. Anything missing, unchecked or unplayable
// means the installed film, as before. The loader (boot.ts) never reads films.
// @ts-ignore -- CommonJS module (`export =`); esbuild and Node provide it as the default import.
import naclLib from 'tweetnacl';
import type { AiHttpClient } from '../api/ai-http-client.ts';
import type { FileStore, FilmFiles, LocalStore } from '../app/platform/platform.ts';
import type { FilmSource } from '../app/splash.ts';
import { readState } from './update-package.ts';

interface HashLike { hash(m: Uint8Array): Uint8Array }
const nacl = naclLib as unknown as HashLike;

/** name → hash of the stored film; '' while it is written, '-' + hash when it did not play. */
const KEY = 'es:films';
/** Largest film download, in characters (base64 in JSON). */
export const FILM_MAX_CHARS = 8000000;
const HASH_RE = /^[0-9a-f]{128}$/;

/** Film file name → SHA-512 (hex) of the film this build expects. */
export type FilmHashes = Record<string, string>;

/** The relay's name for a film: the first 32 hex characters of its hash. */
export function filmId(hash: string): string { return hash.substr(0, 32); }

export function hex(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) { s += (b[i] < 16 ? '0' : '') + b[i].toString(16); }
  return s;
}

/** null when the text is not base64. */
export function decodeBase64(s: string): Uint8Array | null {
  let bin: string;
  try { bin = atob(s); } catch (e) { return null; }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
  return out;
}

function readMeta(l: LocalStore): Record<string, string> {
  try {
    const m = JSON.parse(l.getItem(KEY) || '') as Record<string, string>;
    if (m && typeof m === 'object') { return m; }
  } catch (e) { /* none */ }
  return {};
}

function setMeta(l: LocalStore, name: string, value: string): boolean {
  const m = readMeta(l);
  m[name] = value;
  try { l.setItem(KEY, JSON.stringify(m)); return true; } catch (e) { return false; }
}

/** The app runs as the stored update `version` (the loader starts only that one). */
export function runsUpdate(l: LocalStore | null, version: string): boolean {
  return !!l && !!version && readState(l).version === version;
}

/** The stored film `name` is the one this build expects. */
export function filmStored(l: LocalStore, name: string, hash: string): boolean {
  return HASH_RE.test(hash) && readMeta(l)[name] === hash;
}

export interface FilmSourceDeps {
  local: LocalStore | null;
  files: FilmFiles | null | undefined;
  films: FilmHashes;
  version: string;
  /** The film of the installation. */
  installed(name: string): FilmSource;
}

/**
 * What the splash tries, in order: for each name the stored film (only in an update that expects it),
 * then the installed one. A stored film that does not play is never tried or downloaded again.
 */
export function filmSources(d: FilmSourceDeps, names: string[]): FilmSource[] {
  const out: FilmSource[] = [];
  const update = runsUpdate(d.local, d.version);
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const want = d.films[name];
    const local = d.local;
    const files = d.files;
    if (update && local && files && want && filmStored(local, name, want)) {
      out.push({
        find: function () { return files.address(name); },
        bad: function () { setMeta(local, name, '-' + want); }
      });
    }
    out.push(d.installed(name));
  }
  return out;
}

export interface FilmFetchDeps {
  http: AiHttpClient;
  baseUrl: string;
  local: LocalStore;
  files: FilmFiles;
  films: FilmHashes;
  /** False = stop before the next download (a recording started, say). */
  quiet?: () => boolean;
}

/** Downloads, checks and stores each expected film that is not stored yet; resolves the names stored. */
export function fetchFilms(d: FilmFetchDeps): Promise<string[]> {
  const names = Object.keys(d.films).sort();
  const done: string[] = [];
  function one(i: number): Promise<string[]> {
    if (i >= names.length) { return Promise.resolve(done); }
    const name = names[i];
    const want = d.films[name];
    const has = readMeta(d.local)[name];
    if (!HASH_RE.test(want) || has === want || has === '-' + want) { return one(i + 1); }
    if (d.quiet && !d.quiet()) { return Promise.resolve(done); }
    return d.http.request({ method: 'GET', url: d.baseUrl + '/v1/film/' + filmId(want), timeoutMs: 180000, maxChars: FILM_MAX_CHARS }).promise.then(function (r): Promise<void> | undefined {
      const j = r.ok ? r.json as { b64?: unknown } | null : null;
      const b64 = j && typeof j.b64 === 'string' ? j.b64 : '';
      const bytes = b64 ? decodeBase64(b64) : null;
      if (!bytes || !bytes.length || hex(nacl.hash(bytes)) !== want) { return undefined; }
      // Not played while it is written: a torn file is never taken for the film.
      if (!setMeta(d.local, name, '')) { return undefined; }
      return d.files.save(name, b64).then(function () {
        if (setMeta(d.local, name, want)) { done.push(name); }
      }, function () { /* the installed film stays */ });
    }).then(function () { return one(i + 1); }, function () { return one(i + 1); });
  }
  return one(0);
}

/**
 * Films kept as base64 text in a FileStore (Android: PlatformBridge files, no new Android code); the
 * splash gets a blob: address. `w` gives Blob and URL (the page's window).
 */
export function textFilmFiles(files: FileStore, w: { Blob?: typeof Blob; URL?: { createObjectURL?(b: Blob): string } }): FilmFiles {
  function fileName(name: string): string { return 'film-' + name + '.b64'; }
  return {
    save: function (name, b64) { return files.write(fileName(name), b64); },
    address: function (name) {
      return files.read(fileName(name)).then(function (text): string | null {
        const bytes = text ? decodeBase64(text) : null;
        const B = w.Blob;
        const U = w.URL;
        if (!bytes || !B || !U || !U.createObjectURL) { return null; }
        return U.createObjectURL(new B([bytes], { type: 'video/mp4' }));
      }, function (): null { return null; });
    }
  };
}
