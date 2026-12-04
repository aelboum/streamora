// Update check (2026-12-03): asks the website's version file which version is newest for this platform
// and tells the viewer. Nothing is downloaded or installed. The file comes from the relay host
// (GET /v1/release), whose certificate old TVs are known to accept. No identifiers are sent.
import type { KeyValueStore } from '../storage/kv-store.ts';
import type { AiHttpClient } from '../api/ai-http-client.ts';

export const KV_UPDATE = 'update';
export const CHECK_EVERY_MS = 86400000;
/** Shown to the viewer: where to get an update. */
export const DOWNLOAD_PAGE = 'elitestreamplayer.com/downloads';
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
const MAX_NOTES = 6;
const MAX_NOTE = 160;

export interface UpdateInfo { version: string; notes: string[] }
export type UpdateResult =
  | { state: 'new'; info: UpdateInfo }
  | { state: 'latest' }
  | { state: 'none' }
  | { state: 'offline' };

interface Saved { auto: boolean; last: number; skip: string }
function isSaved(x: unknown): x is Saved {
  const s = x as Saved;
  return !!s && typeof s === 'object' && typeof s.auto === 'boolean' && typeof s.last === 'number' && typeof s.skip === 'string';
}

/** > 0 when a is newer than b ("0.3.10" > "0.3.9"). */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.');
  const y = b.split('.');
  for (let i = 0; i < 3; i++) {
    const n = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0);
    if (n) { return n; }
  }
  return 0;
}

export function parseRelease(json: unknown, app: string, lang: string): UpdateInfo | null | undefined {
  const j = json as { v?: unknown; apps?: Record<string, unknown> };
  if (!j || typeof j !== 'object' || j.v !== 1 || !j.apps || typeof j.apps !== 'object') { return undefined; }
  const a = j.apps[app] as { version?: unknown; notes?: Record<string, unknown> } | null | undefined;
  if (!a) { return null; }
  if (typeof a !== 'object' || typeof a.version !== 'string' || !VERSION_RE.test(a.version)) { return undefined; }
  const all = a.notes && typeof a.notes === 'object' ? a.notes : {};
  const raw = all[lang] || all.en;
  const notes: string[] = [];
  if (Object.prototype.toString.call(raw) === '[object Array]') {
    const l = raw as unknown[];
    for (let i = 0; i < l.length && notes.length < MAX_NOTES; i++) { if (typeof l[i] === 'string') { notes.push((l[i] as string).substring(0, MAX_NOTE)); } }
  }
  return { version: a.version, notes: notes };
}

export interface UpdateChecker {
  readonly current: string;
  check(): Promise<UpdateResult>;
  auto(): boolean;
  setAuto(on: boolean): void;
  /** An automatic check is due. */
  due(): boolean;
  skipped(version: string): boolean;
  skip(version: string): void;
  /** The automatic check is done for today. */
  checked(): void;
}

export function createUpdateChecker(d: { http: AiHttpClient; baseUrl: string; kv: KeyValueStore; now: () => number; version: string; app: string; lang: () => string }): UpdateChecker {
  function read(): Saved { return d.kv.get<Saved>(KV_UPDATE, isSaved, { auto: true, last: 0, skip: '' }); }
  function change(fn: (s: Saved) => void): void {
    const s = read();
    const n: Saved = { auto: s.auto, last: s.last, skip: s.skip };
    fn(n);
    d.kv.set(KV_UPDATE, n);
  }
  return {
    current: d.version,
    check: function () {
      return d.http.request({ method: 'GET', url: d.baseUrl + '/v1/release', timeoutMs: 10000, maxChars: 20000 }).promise.then(function (r): UpdateResult {
        const info = r.ok ? parseRelease(r.json, d.app, d.lang()) : undefined;
        if (info === undefined) { return { state: 'offline' }; }
        if (info === null) { return { state: 'none' }; }
        return compareVersions(info.version, d.version) > 0 ? { state: 'new', info: info } : { state: 'latest' };
      });
    },
    auto: function () { return read().auto; },
    setAuto: function (on) { change(function (s) { s.auto = on; }); },
    due: function () {
      const s = read();
      const age = d.now() - s.last;
      return s.auto && (age >= CHECK_EVERY_MS || age < 0); // a clock set back never stops the check
    },
    skipped: function (v) { return read().skip === v; },
    skip: function (v) { change(function (s) { s.skip = v; }); },
    checked: function () { change(function (s) { s.last = d.now(); }); }
  };
}
