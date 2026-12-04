// A signed app update (update B, 2026-12-03). The package is JSON {sig, payload}: `payload` is an
// ASCII JSON text {v, app, version, shell, js, css} and `sig` the Ed25519 signature (hex) over
// SHA-512 of PREFIX + payload. Shared by the loader (boot.ts) and the app, so this file must stay
// compatible: a loader is only replaced by a full installation.
// @ts-ignore -- CommonJS module (`export =`); esbuild and Node provide it as the default import.
import naclLib from 'tweetnacl';
import type { LocalStore } from '../app/platform/platform.ts';

interface SignLike { hash(m: Uint8Array): Uint8Array; sign: { detached: { verify(m: Uint8Array, s: Uint8Array, pk: Uint8Array): boolean } } }
const nacl = naclLib as unknown as SignLike;

export const UPDATE_FILE = 'update.json';
export const PREFIX = 'EliteStream update 1\n';
/** What a full installation provides besides app.js and app.css; an update that needs more is refused. */
export const SHELL = 1;
export const MAX_CHARS = 6000000;
const STATE_KEY = 'es:update';
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;

export interface UpdatePackage { version: string; js: string; css: string }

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

export function isVersion(v: unknown): v is string { return typeof v === 'string' && VERSION_RE.test(v); }

function unhex(s: unknown, bytes: number): Uint8Array | null {
  if (typeof s !== 'string' || s.length !== bytes * 2 || !/^[0-9a-f]+$/.test(s)) { return null; }
  const out = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) { out[i] = parseInt(s.substr(i * 2, 2), 16); }
  return out;
}

/** null unless signed with the key, for this device type, and runnable by this installation. */
export function openPackage(pkg: unknown, keyHex: string, app: string): UpdatePackage | null {
  const p = pkg as { sig?: unknown; payload?: unknown } | null;
  if (!p || typeof p !== 'object' || typeof p.payload !== 'string' || p.payload.length > MAX_CHARS) { return null; }
  const key = unhex(keyHex, 32);
  const sig = unhex(p.sig, 64);
  if (!key || !sig) { return null; }
  const text = PREFIX + p.payload;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 127) { return null; }
    bytes[i] = c;
  }
  try {
    if (!nacl.sign.detached.verify(nacl.hash(bytes), sig, key)) { return null; }
    const d = JSON.parse(p.payload) as { v?: unknown; app?: unknown; version?: unknown; shell?: unknown; js?: unknown; css?: unknown };
    if (d.v !== 1 || d.app !== app || !isVersion(d.version) || typeof d.shell !== 'number' || d.shell > SHELL) { return null; }
    if (typeof d.js !== 'string' || !d.js || typeof d.css !== 'string' || !d.css) { return null; }
    return { version: d.version, js: d.js, css: d.css };
  } catch (e) { return null; }
}

/** What the loader knows about the stored update. */
export interface UpdateState {
  version: string;
  /** It started properly once. */
  ok: boolean;
  /** Starts without that. */
  tries: number;
  /** Version that did not start on this device. */
  bad: string;
}

export function readState(l: LocalStore): UpdateState {
  try {
    const s = JSON.parse(l.getItem(STATE_KEY) || '') as UpdateState;
    if (s && typeof s === 'object' && (s.version === '' || isVersion(s.version)) && typeof s.ok === 'boolean' && typeof s.tries === 'number' && typeof s.bad === 'string') { return s; }
  } catch (e) { /* none */ }
  return { version: '', ok: false, tries: 0, bad: '' };
}

/** False when it could not be saved. */
export function writeState(l: LocalStore, s: UpdateState): boolean {
  try { l.setItem(STATE_KEY, JSON.stringify(s)); return true; } catch (e) { return false; }
}
