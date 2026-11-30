// C8-C2: EliteStream EPG service activation (device-code flow against the C7 staging service).
//
//   TV  POST /v1/device/start            → device_code (secret, stays on the TV), user_code, verification_uri
//   owner opens verification_uri (Cloudflare Access, owner e-mail only) and approves the user code
//   TV  POST /v1/device/token {device_code} → authorization_pending | slow_down | expired_token |
//                                           { access_token, token_type: "Device" }
//   TV  HEAD /v1/index.json  Authorization: Device <key>  → 200 active, 401 unknown, 403 revoked
//
// Rules:
//   - Feature switch (KV "epg.cloud.enabled") is OFF by default. While OFF nothing here touches the
//     network: every network call is refused before a request is made.
//   - The device key is kept only in the platform KeyStore (tizen.keymanager on the TV), and only when
//     that store is persistent. There is no fallback: without a secure store activation is unavailable.
//   - The device code and the key never leave this module except in the request that needs them, and
//     are never logged. The user code is shown on screen only (it is useless without owner approval).
//   - No automatic registration, no automatic approval. Switching OFF keeps the key and all other data;
//     removing the key is a separate, explicit action.
import type { EpgCloudClient, EpgErrorKind } from '../api/epg-cloud-client.ts';
import { EPG_TIMEOUT_SHORT_MS } from '../api/epg-cloud-client.ts';
import type { KeyStore } from '../app/platform/platform.ts';
import type { KeyValueStore } from '../storage/kv-store.ts';

export const KV_EPG_CLOUD = 'epg.cloud.enabled';
export const EPG_KEY_ALIAS = 'epgCloudDeviceKey';
const KEY_RE = /^[A-Za-z0-9_-]{20,100}$/;
const DEVICE_CODE_RE = /^[A-Za-z0-9_-]{20,100}$/;
const USER_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const MIN_INTERVAL_MS = 5000;
const MAX_INTERVAL_MS = 60000;

/** Why a call could not be made or failed. 'off' and 'no-secure-storage' are refused locally. */
export type ActivationError = 'off' | 'no-secure-storage' | 'key-not-saved' | 'bad-response' | EpgErrorKind;

export type StartResult =
  | { ok: true; session: ActivationSession }
  | { ok: false; error: ActivationError; retryAfterMs: number };

export type PollResult =
  | { state: 'pending' }
  | { state: 'slow-down'; nextPollMs: number }
  | { state: 'expired' }
  | { state: 'activated' }
  | { state: 'cancelled' }
  | { state: 'error'; error: ActivationError; retryAfterMs: number };

export type CheckResult =
  | { state: 'active' }
  | { state: 'no-key' }
  | { state: 'unauthorized' }
  | { state: 'revoked' }
  | { state: 'error'; error: ActivationError };

export interface ActivationSession {
  readonly userCode: string;
  readonly verificationUri: string;
  /** Wait at least this long between polls (server interval, raised after slow_down). */
  intervalMs(): number;
  readonly expiresAt: number;
  poll(): Promise<PollResult>;
  /** Stops the session and forgets the device code. */
  cancel(): void;
}

export interface EpgActivation {
  enabled(): boolean;
  setEnabled(on: boolean): void;
  /** True when a persistent secure key store exists (precondition for activation). */
  secureStorage(): boolean;
  hasKey(): Promise<boolean>;
  start(): Promise<StartResult>;
  /** HEAD /v1/index.json with the stored key: is this TV still allowed? */
  check(): Promise<CheckResult>;
  /** Deletes the stored key (explicit user action). Playlists and other data are not touched. */
  removeKey(): Promise<void>;
  /** C8-C3: "Device <key>" for the guide download, or null (OFF, no secure store, no key). Never logged. */
  deviceAuthorization(): Promise<string | null>;
}

export interface EpgActivationDeps {
  client: EpgCloudClient;
  keyStore: KeyStore | null;
  kv: KeyValueStore;
  now: () => number;
}

function isBool(x: unknown): x is boolean { return typeof x === 'boolean'; }

function errorCode(json: unknown): string {
  const e = json && typeof json === 'object' ? (json as { error?: unknown }).error : undefined;
  return typeof e === 'string' ? e : '';
}

export function createEpgActivation(d: EpgActivationDeps): EpgActivation {
  const ks = d.keyStore && d.keyStore.persistent ? d.keyStore : null;

  function enabled(): boolean { return d.kv.get<boolean>(KV_EPG_CLOUD, isBool, false); }

  /** Local refusal before any request: OFF, or no secure storage. */
  function refusal(): ActivationError | null {
    if (!enabled()) { return 'off'; }
    if (!ks) { return 'no-secure-storage'; }
    return null;
  }

  function loadKey(): Promise<string | null> {
    if (!ks) { return Promise.resolve(null); }
    return ks.load(EPG_KEY_ALIAS).then(function (v) { return v && KEY_RE.test(v) ? v : null; }, function () { return null; });
  }

  function saveKey(key: string): Promise<boolean> {
    if (!ks) { return Promise.resolve(false); }
    const store = ks;
    return store.save(EPG_KEY_ALIAS, key).then(function () {
      return store.load(EPG_KEY_ALIAS).then(function (v) { return v === key; });
    }).then(null, function () { return false; });
  }

  function makeSession(deviceCodeIn: string, userCode: string, verificationUri: string, intervalMsIn: number, expiresAt: number): ActivationSession {
    let deviceCode = deviceCodeIn;
    let interval = intervalMsIn;
    let cancelled = false;
    let finished = false;
    let inflight: { abort(): void } | null = null;
    function end(): void { finished = true; deviceCode = ''; }
    return {
      userCode: userCode,
      verificationUri: verificationUri,
      expiresAt: expiresAt,
      intervalMs: function () { return interval; },
      cancel: function () {
        cancelled = true;
        end();
        if (inflight) { const f = inflight; inflight = null; f.abort(); }
      },
      poll: function (): Promise<PollResult> {
        if (cancelled) { return Promise.resolve({ state: 'cancelled' } as PollResult); }
        if (finished) { return Promise.resolve({ state: 'expired' } as PollResult); }
        const r = refusal();
        if (r) { return Promise.resolve({ state: 'error', error: r, retryAfterMs: 0 } as PollResult); }
        if (d.now() >= expiresAt) { end(); return Promise.resolve({ state: 'expired' } as PollResult); }
        const h = d.client.request({ method: 'POST', path: '/v1/device/token', body: { device_code: deviceCode }, timeoutMs: EPG_TIMEOUT_SHORT_MS, maxChars: 4096 });
        inflight = h;
        return h.promise.then(function (res): PollResult | Promise<PollResult> {
          inflight = null;
          if (cancelled) { return { state: 'cancelled' }; }
          if (res.ok) {
            const j = res.json as { access_token?: unknown; token_type?: unknown } | null;
            const key = j && typeof j.access_token === 'string' ? j.access_token : '';
            if (!KEY_RE.test(key) || (j && j.token_type !== 'Device')) { end(); return { state: 'error', error: 'bad-response', retryAfterMs: 0 }; }
            end(); // single use on the server: the code is spent either way
            return saveKey(key).then(function (saved): PollResult {
              return saved ? { state: 'activated' } : { state: 'error', error: 'key-not-saved', retryAfterMs: 0 };
            });
          }
          const code = res.status === 400 ? errorCode(res.json) : '';
          if (code === 'authorization_pending') { return { state: 'pending' }; }
          if (code === 'slow_down') { interval = Math.min(MAX_INTERVAL_MS, interval + MIN_INTERVAL_MS); return { state: 'slow-down', nextPollMs: interval }; }
          if (code === 'expired_token' || code === 'invalid_request') { end(); return { state: 'expired' }; }
          return { state: 'error', error: res.kind, retryAfterMs: res.retryAfterMs };
        });
      }
    };
  }

  return {
    enabled: enabled,
    setEnabled: function (on) { d.kv.set(KV_EPG_CLOUD, on === true); },
    secureStorage: function () { return !!ks; },
    hasKey: function () { return loadKey().then(function (k) { return k !== null; }); },
    deviceAuthorization: function () {
      if (refusal()) { return Promise.resolve(null); }
      return loadKey().then(function (k) { return k ? 'Device ' + k : null; });
    },

    start: function (): Promise<StartResult> {
      const r = refusal();
      if (r) { return Promise.resolve({ ok: false, error: r, retryAfterMs: 0 } as StartResult); }
      return d.client.request({ method: 'POST', path: '/v1/device/start', body: {}, timeoutMs: EPG_TIMEOUT_SHORT_MS, maxChars: 4096 }).promise.then(function (res): StartResult {
        if (!res.ok) { return { ok: false, error: res.kind, retryAfterMs: res.retryAfterMs }; }
        const j = res.json as { device_code?: unknown; user_code?: unknown; verification_uri?: unknown; interval?: unknown; expires_in?: unknown } | null;
        if (!j || typeof j.device_code !== 'string' || !DEVICE_CODE_RE.test(j.device_code) || typeof j.user_code !== 'string' || !USER_CODE_RE.test(j.user_code)) {
          return { ok: false, error: 'bad-response', retryAfterMs: 0 };
        }
        const exp = typeof j.expires_in === 'number' && j.expires_in >= 60 && j.expires_in <= 3600 ? j.expires_in * 1000 : 600000;
        const iv = typeof j.interval === 'number' && j.interval > 0 ? Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, j.interval * 1000)) : MIN_INTERVAL_MS;
        // Only show an address on the service's own origin (never a link the response chose freely).
        const uri = typeof j.verification_uri === 'string' && j.verification_uri.indexOf(d.client.origin + '/') === 0 && j.verification_uri.length <= 200
          ? j.verification_uri : d.client.origin + '/activate';
        return { ok: true, session: makeSession(j.device_code, j.user_code, uri, iv, d.now() + exp) };
      });
    },

    check: function (): Promise<CheckResult> {
      const r = refusal();
      if (r) { return Promise.resolve({ state: 'error', error: r } as CheckResult); }
      return loadKey().then(function (key): CheckResult | Promise<CheckResult> {
        if (!key) { return { state: 'no-key' }; }
        return d.client.request({ method: 'HEAD', path: '/v1/index.json', authorization: 'Device ' + key, timeoutMs: EPG_TIMEOUT_SHORT_MS, maxChars: 0 }).promise.then(function (res): CheckResult {
          if (res.ok) { return { state: 'active' }; }
          if (res.kind === 'unauthorized') { return { state: 'unauthorized' }; }
          if (res.kind === 'revoked') { return { state: 'revoked' }; }
          return { state: 'error', error: res.kind };
        });
      });
    },

    removeKey: function () {
      if (!ks) { return Promise.resolve(); }
      return ks.remove(EPG_KEY_ALIAS);
    }
  };
}
