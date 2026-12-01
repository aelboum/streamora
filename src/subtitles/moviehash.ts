// File fingerprint for exact subtitle matching ("build 2", 2026-12-01).
//
// The OpenSubtitles movie hash: the file size plus the sum of all 64-bit little-endian words of the
// first and the last 64 KB, modulo 2^64, as 16 hex digits. Subtitles uploaded for exactly this file
// carry the same hash, so they are timed for it.
//
// Computed on the TV from two byte-range reads of the stream (the same reader the track-table probe
// uses: media-probe.xhrRangeFetch). Only the 16-digit hash leaves the TV; the stream URL and the IPTV
// credentials never do. 64-bit arithmetic is done with two 32-bit halves (ES5, Tizen 3.0).
import type { RangeFetch } from '../player/media-probe.ts';
import { xhrRangeFetch } from '../player/media-probe.ts';
import type { PlaybackSource } from '../models/content.ts';
import type { XhrLike } from '../app/platform/platform.ts';

export const HASH_CHUNK = 65536;

export interface Fingerprint {
  /** 16 lower-case hex digits. */
  hash: string;
  /** File size in bytes. */
  size: number;
}

function hex8(n: number): string {
  const s = (n >>> 0).toString(16);
  return '00000000'.substring(s.length) + s;
}

/** The hash of a file of `size` bytes, given its first and last 64 KB as binary strings. */
export function movieHash(first: string, last: string, size: number): string {
  // hi:lo = size (sizes up to 2^53 are exact in a double).
  let lo = size % 4294967296;
  let hi = Math.floor(size / 4294967296) % 4294967296;
  const parts = [first, last];
  for (let p = 0; p < parts.length; p++) {
    const s = parts[p];
    for (let i = 0; i + 8 <= s.length; i += 8) {
      const wlo = ((s.charCodeAt(i) & 0xff) | ((s.charCodeAt(i + 1) & 0xff) << 8) | ((s.charCodeAt(i + 2) & 0xff) << 16) | ((s.charCodeAt(i + 3) & 0xff) << 24)) >>> 0;
      const whi = ((s.charCodeAt(i + 4) & 0xff) | ((s.charCodeAt(i + 5) & 0xff) << 8) | ((s.charCodeAt(i + 6) & 0xff) << 16) | ((s.charCodeAt(i + 7) & 0xff) << 24)) >>> 0;
      const sum = lo + wlo;
      lo = sum % 4294967296;
      hi = (hi + whi + (sum >= 4294967296 ? 1 : 0)) % 4294967296;
    }
  }
  return hex8(hi) + hex8(lo);
}

/** Fingerprint of a VOD file over XHR byte ranges (as the track-table probe reads it); null for live / HLS. */
export function fingerprintSource(xhrFactory: () => XhrLike, src: PlaybackSource, timeoutMs: number): Promise<Fingerprint | null> {
  if (src.live || src.type === 'hls' || src.type === 'ts') { return Promise.resolve(null); }
  return fileFingerprint(xhrRangeFetch(xhrFactory, src.url, timeoutMs));
}

/**
 * Reads the first and last 64 KB and returns the fingerprint; null when the file is too small, the
 * server does not answer byte ranges (live streams, HLS) or a read fails.
 */
export function fileFingerprint(read: RangeFetch): Promise<Fingerprint | null> {
  return read(0, HASH_CHUNK - 1).then(function (a): Promise<Fingerprint | null> | null {
    if (!a || a.data.length !== HASH_CHUNK || !(a.total >= HASH_CHUNK * 2)) { return null; }
    const size = a.total;
    return read(size - HASH_CHUNK, size - 1).then(function (b): Fingerprint | null {
      if (!b || b.data.length !== HASH_CHUNK) { return null; }
      return { hash: movieHash(a.data, b.data, size), size: size };
    });
  }).then(function (x) { return x || null; }, function () { return null; });
}
