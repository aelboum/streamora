// Speed test on the diagnostics screen (owner, 2026-12-02). Runs only when the viewer starts it:
//   internet  Cloudflare's public speed test files (no account, no user data in the request)
//   provider  byte ranges of one movie of the active Xtream playlist: the route films really take
// Pieces of at most CHUNK bytes are downloaded one after another and dropped; nothing is stored and no
// URL is logged or returned. Download speed only (an upload says nothing about watching).
import type { XhrLike } from '../app/platform/platform.ts';

export const SPEED_URL = 'https://speed.cloudflare.com/__down?bytes=';
/** Small pieces: the TV keeps a whole response in memory (about 165 MB is free on the UE50MU6100). */
export const CHUNK = 4194304;
export const RUN_MS = 8000;
/** No data at all for this long: the attempt has failed. */
export const IDLE_MS = 10000;

/** jitterMs / pingMs: -1 = not known. ms = how long the test took. */
export interface SpeedResult { ok: boolean; mbps: number; peakMbps: number; pingMs: number; jitterMs: number; bytes: number; ms: number }

/** Speed one stream needs, with a margin. */
export const QUALITIES = [{ name: 'SD', min: 3 }, { name: 'HD 720p', min: 6 }, { name: 'Full HD', min: 12 }, { name: '4K', min: 25 }];
/** The peak is the best stretch of this length. */
const WINDOW_MS = 500;

export interface SpeedDeps {
  xhrFactory: () => XhrLike;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
}

export interface SpeedRun { result: Promise<SpeedResult>; stop(): void }

/** Picture quality the speed is enough for (one stream, with a margin). */
export function speedLevel(mbps: number): '4k' | 'fhd' | 'hd' | 'sd' | 'low' {
  return mbps >= 25 ? '4k' : mbps >= 12 ? 'fhd' : mbps >= 6 ? 'hd' : mbps >= 3 ? 'sd' : 'low';
}

export function formatMbps(mbps: number): string {
  return (mbps >= 100 ? String(Math.round(mbps)) : (Math.round(mbps * 10) / 10).toFixed(1)) + ' Mbps';
}

/**
 * Downloads pieces from `url` for RUN_MS. `range`: the piece is asked as a byte range (provider file);
 * otherwise its size is appended to the URL. Speed = bytes ÷ the time since each piece's headers, so
 * waiting for the server counts as response time, not as speed.
 */
export function measureSpeed(d: SpeedDeps, url: string, range: boolean, onProgress?: (mbps: number) => void): SpeedRun {
  let stopped = false;
  let cancel: (() => void) | null = null;
  const t0 = d.now();
  let bytes = 0;
  let dataMs = 0;
  const waits: number[] = [];
  let peak = 0;
  let winBytes = 0;
  let winMs = 0;
  let offset = 0;

  function rate(): number { return dataMs > 0 ? bytes * 8 / 1000 / dataMs : 0; }

  /** One piece; resolves false when it failed (no more pieces). */
  function piece(): Promise<boolean> {
    return new Promise<boolean>(function (resolve) {
      let x: XhrLike;
      try { x = d.xhrFactory(); } catch (e) { resolve(false); return; }
      const sent = d.now();
      let last = 0;
      let loaded = 0;
      let done = false;
      let idle: unknown = null;
      const left = Math.max(1, RUN_MS - (sent - t0));
      function arm(): void {
        if (idle !== null) { d.clearTimer(idle); }
        idle = d.setTimer(function () { finish(false); }, IDLE_MS);
      }
      function finish(ok: boolean): void {
        if (done) { return; }
        done = true;
        if (idle !== null) { d.clearTimer(idle); }
        x.onreadystatechange = x.onprogress = x.onload = x.onerror = x.ontimeout = x.onabort = null;
        if (x.readyState !== 4) { try { x.abort(); } catch (e) { /* ignore */ } }
        cancel = null;
        resolve(ok);
      }
      cancel = function () { finish(false); };
      x.onreadystatechange = function () {
        if (done) { return; }
        if (x.readyState >= 2 && !last) {
          if (x.status !== 200 && x.status !== 206) { finish(false); return; }
          last = d.now();
          waits.push(last - sent);
        }
        if (x.readyState === 4) { finish(loaded > 0); }
      };
      x.onprogress = function (ev) {
        const n = ev && typeof (ev as { loaded?: number }).loaded === 'number' ? (ev as { loaded: number }).loaded : 0;
        const at = d.now();
        if (done || n <= loaded) { return; }
        // Added piece by piece, so a download that is stopped half-way counts too.
        bytes += n - loaded;
        const took = Math.max(0, at - (last || sent));
        dataMs += took;
        winBytes += n - loaded;
        winMs += took;
        if (winMs >= WINDOW_MS) { peak = Math.max(peak, winBytes * 8 / 1000 / winMs); winBytes = winMs = 0; }
        loaded = n;
        last = at;
        arm();
        if (onProgress && dataMs > 300) { onProgress(rate()); }
        // A complete piece ends by itself (an abort would close the connection); more than a piece means
        // that the server ignored the range.
        if (at - t0 >= RUN_MS || n > CHUNK) { finish(true); }
      };
      x.onerror = function () { finish(false); };
      x.ontimeout = function () { finish(false); };
      x.onabort = function () { finish(false); };
      try {
        x.open('GET', range ? url : url + CHUNK + '&r=' + sent, true);
        x.timeout = left + IDLE_MS;
        x.withCredentials = false;
        // One byte is one character: no text decoding of binary data.
        if (x.overrideMimeType) { x.overrideMimeType('text/plain; charset=x-user-defined'); }
        if (range) { x.setRequestHeader('Range', 'bytes=' + offset + '-' + (offset + CHUNK - 1)); }
        arm();
        offset += CHUNK;
        x.send(null);
      } catch (e) { finish(false); }
    });
  }

  function loop(): Promise<SpeedResult> {
    return piece().then(function (ok): SpeedResult | Promise<SpeedResult> {
      if (ok && !stopped && d.now() - t0 < RUN_MS) { return loop(); }
      // A failure after some data (end of a short file) still has a usable figure.
      // The first wait includes setting up the connection; it only counts when it is the only one.
      const w = waits.length > 1 ? waits.slice(1) : waits;
      let sum = 0;
      let diff = 0;
      for (let i = 0; i < w.length; i++) { sum += w[i]; if (i) { diff += Math.abs(w[i] - w[i - 1]); } }
      return {
        ok: !stopped && dataMs >= 200, mbps: rate(), peakMbps: Math.max(peak, rate()), pingMs: w.length ? sum / w.length : -1,
        jitterMs: w.length > 1 ? diff / (w.length - 1) : -1, bytes: bytes, ms: d.now() - t0
      };
    });
  }

  return {
    result: loop(),
    stop: function () { stopped = true; if (cancel) { cancel(); } }
  };
}
