// C8-C2: network client for the EliteStream EPG service (staging). Deliberately separate from
// http-client.ts (playlists, public guides; never sends headers) and ai-http-client.ts (AI providers).
//
// Rules (docs/C8-C1-SAMSUNG-PROBE-REPORT.md, measured on the UE50MU6100):
//   1. XMLHttpRequest only (fetch() hides response headers such as ETag on Tizen 3.0).
//   2. https only, and only the one origin given at creation. Anything else is refused before a
//      request is made. No userinfo, no query string carrying a key.
//   3. No Origin header is added (the runtime decides) and no CORS handling: the Tizen widget runtime
//      sends no preflight and lets the app read every response.
//   4. Decisions use the numeric status only, never statusText ("OK" for every status on Tizen 3.0).
//      Status 0 = network or TLS failure.
//   5. Every request settles exactly once: own timeout timer (in addition to xhr.timeout), response
//      size cap, abort() supported, no redirect to another origin.
//   6. Nothing is logged here. The device key travels only in the Authorization header supplied by
//      the caller; results never contain request headers.
import { originOf } from './url.ts';
import type { XhrLike } from '../app/platform/platform.ts';

/** Staging service (C7). Production is not configured in C8-C2. */
export const EPG_CLOUD_STAGING_ORIGIN = 'https://epg-staging.elitestreamplayer.com';

/** Timeouts: short for registration calls, longer for (future) guide files. */
export const EPG_TIMEOUT_SHORT_MS = 10000;
export const EPG_TIMEOUT_LONG_MS = 45000;

export type EpgErrorKind =
  | 'invalid-request' | 'unavailable' | 'network' | 'timeout' | 'aborted' | 'redirect-blocked'
  | 'too-large' | 'parse' | 'unauthorized' | 'revoked' | 'not-found' | 'method' | 'rate-limited'
  | 'server' | 'http';

export interface EpgRequest {
  method: 'GET' | 'HEAD' | 'POST';
  /** Path on the service origin, e.g. "/v1/device/start". */
  path: string;
  /** Full value of the Authorization header ("Device <key>"), or absent. */
  authorization?: string;
  /** JSON body (POST only). */
  body?: unknown;
  /** Previous ETag for a conditional GET. */
  etag?: string;
  timeoutMs: number;
  maxChars: number;
}

export type EpgResult =
  | { ok: true; status: number; json: unknown; etag: string | null; notModified: boolean }
  | { ok: false; kind: EpgErrorKind; status: number; json: unknown; retryAfterMs: number };

export interface EpgHandle {
  promise: Promise<EpgResult>;
  abort(): void;
}

export interface EpgCloudClient {
  readonly origin: string;
  request(r: EpgRequest): EpgHandle;
}

export interface EpgCloudDeps {
  xhrFactory: (() => XhrLike) | null;
  origin: string;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
}

const PATH_RE = /^\/v1\/[A-Za-z0-9._\/-]{1,200}$/;
const AUTH_RE = /^Device [A-Za-z0-9_-]{20,100}$/;
const ETAG_RE = /^(W\/)?"[^"\r\n]{1,100}"$/;

/** Maps a non-2xx status to an error kind. */
export function epgErrorKind(status: number): EpgErrorKind {
  if (status === 0) { return 'network'; }
  if (status === 401) { return 'unauthorized'; }
  if (status === 403) { return 'revoked'; }
  if (status === 404) { return 'not-found'; }
  if (status === 405) { return 'method'; }
  if (status === 429) { return 'rate-limited'; }
  if (status >= 500) { return 'server'; }
  return 'http';
}

function header(x: XhrLike, name: string): string | null {
  try { return x.getResponseHeader ? x.getResponseHeader(name) : null; } catch (e) { return null; }
}

/** Retry-After (seconds) → ms; the rate limiter's JSON body also carries retry_after. */
function retryAfterMs(x: XhrLike, json: unknown): number {
  const v = header(x, 'Retry-After');
  let n = v ? parseInt(v, 10) : NaN;
  if (!(isFinite(n) && n > 0) && json && typeof json === 'object') {
    const r = (json as { retry_after?: unknown }).retry_after;
    n = typeof r === 'number' ? r : NaN;
  }
  return isFinite(n) && n > 0 ? Math.min(n, 3600) * 1000 : 0;
}

export function createEpgCloudClient(d: EpgCloudDeps): EpgCloudClient {
  const origin = originOf(d.origin) || '';
  const usable = /^https:\/\/[A-Za-z0-9.-]+$/.test(origin);

  return {
    origin: origin,
    request: function (r: EpgRequest): EpgHandle {
      let settle: (res: EpgResult) => void = function () { /* replaced below */ };
      const promise = new Promise<EpgResult>(function (resolve) { settle = resolve; });
      let done = false;
      let timer: unknown = null;
      let x: XhrLike | null = null;

      function finish(res: EpgResult): void {
        if (done) { return; }
        done = true;
        if (timer !== null) { d.clearTimer(timer); timer = null; }
        if (x) { x.onreadystatechange = null; x.onload = null; x.onerror = null; x.ontimeout = null; x.onabort = null; x.onprogress = null; }
        settle(res);
      }
      function fail(kind: EpgErrorKind, status: number, json: unknown, retryMs: number): void {
        finish({ ok: false, kind: kind, status: status, json: json, retryAfterMs: retryMs });
      }
      function stop(): void {
        if (x) { try { x.abort(); } catch (e) { /* already closed */ } }
      }
      function refused(kind: EpgErrorKind): EpgHandle {
        fail(kind, 0, null, 0);
        return { promise: promise, abort: function () { /* nothing started */ } };
      }

      if (!usable || typeof r.path !== 'string' || !PATH_RE.test(r.path) || r.path.indexOf('..') >= 0) { return refused('invalid-request'); }
      if (r.method !== 'GET' && r.method !== 'HEAD' && r.method !== 'POST') { return refused('invalid-request'); }
      if (r.method !== 'POST' && r.body !== undefined) { return refused('invalid-request'); }
      if (r.authorization !== undefined && !AUTH_RE.test(r.authorization)) { return refused('invalid-request'); }
      if (r.etag !== undefined && !ETAG_RE.test(r.etag)) { return refused('invalid-request'); }
      let body: string | null = null;
      if (r.method === 'POST') {
        try { body = JSON.stringify(r.body === undefined ? {} : r.body); } catch (e) { return refused('invalid-request'); }
      }
      if (!d.xhrFactory) { return refused('unavailable'); }

      const url = origin + r.path;
      const timeoutMs = Math.max(1000, r.timeoutMs);
      try {
        x = d.xhrFactory();
        const xx = x;
        xx.open(r.method, url, true);
        xx.withCredentials = false;
        try { xx.timeout = timeoutMs; } catch (e) { /* own timer below */ }
        if (r.authorization !== undefined) { xx.setRequestHeader('Authorization', r.authorization); }
        if (r.etag !== undefined) { xx.setRequestHeader('If-None-Match', r.etag); }
        if (body !== null) { xx.setRequestHeader('Content-Type', 'application/json'); }
        xx.onreadystatechange = function () {
          if (done) { return; }
          if (xx.readyState >= 2 && xx.responseURL && originOf(xx.responseURL) !== origin) {
            stop(); fail('redirect-blocked', 0, null, 0); return;
          }
          if (xx.readyState === 3 && xx.responseText && xx.responseText.length > r.maxChars) {
            stop(); fail('too-large', xx.status, null, 0); return;
          }
          if (xx.readyState !== 4) { return; }
          const status = xx.status;
          if (status === 0) { fail('network', 0, null, 0); return; }
          if (status === 304) { finish({ ok: true, status: 304, json: null, etag: header(xx, 'ETag'), notModified: true }); return; }
          const text = r.method === 'HEAD' ? '' : (xx.responseText || '');
          if (text.length > r.maxChars) { fail('too-large', status, null, 0); return; }
          let json: unknown = null;
          let parsed = true;
          if (text) { try { json = JSON.parse(text); } catch (e) { parsed = false; } }
          if (status >= 200 && status < 300) {
            // A successful response must be complete JSON (HEAD has no body).
            if (!parsed || (r.method !== 'HEAD' && !text)) { fail('parse', status, null, 0); return; }
            finish({ ok: true, status: status, json: json, etag: header(xx, 'ETag'), notModified: false });
          } else {
            const j = parsed ? json : null;
            fail(epgErrorKind(status), status, j, status === 429 ? retryAfterMs(xx, j) : 0);
          }
        };
        xx.onerror = function () { fail('network', 0, null, 0); };
        xx.ontimeout = function () { fail('timeout', 0, null, 0); };
        xx.onabort = function () { fail('aborted', 0, null, 0); };
        timer = d.setTimer(function () {
          timer = null;
          if (!done) { stop(); fail('timeout', 0, null, 0); }
        }, timeoutMs + 500);
        xx.send(body);
      } catch (e) {
        fail('network', 0, null, 0);
      }
      return {
        promise: promise,
        abort: function () { if (!done) { stop(); fail('aborted', 0, null, 0); } }
      };
    }
  };
}
