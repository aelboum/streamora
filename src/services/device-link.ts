// Playlists by MAC address (2026-12-03). The app shows its MAC address and device key; the viewer fills
// in a playlist on elitestreamplayer.com/add/; it is sealed to this device and fetched here.
// The MAC address is the app's own (locally administered, 02:…), not the network card's: it needs no
// privilege, works on every platform and says nothing about the hardware. Address and key are derived
// from the device's public key; the one secret (32 bytes) is in the secure key store.
import type { KeyStore } from '../app/platform/platform.ts';
import type { AiHttpClient } from '../api/ai-http-client.ts';
import { b64url, deviceFromSecret, fromB64url, newDeviceSecret, openSealed } from '../ai/pairing/pair-crypto.ts';
import type { DeviceKeys } from '../ai/pairing/pair-crypto.ts';
import { parseM3uPayload, parseXtreamPayload } from '../screens/playlist-pair.ts';
import type { PlaylistInput } from './playlist-service.ts';

export const DEVICE_ALIAS = 'ss_device_link';
/** Where the viewer fills in a playlist. */
export const ADD_PAGE = 'https://elitestreamplayer.com/add/';
const MAX_CHARS = 16000;

export interface DeviceIdentity { mac: string; key: string }

export interface ReceivedPlaylist { id: string; input: PlaylistInput; host: string }

export interface DeviceLink {
  /** Null when the key store cannot be used. */
  identity(): Promise<DeviceIdentity | null>;
  /** Playlists waiting for this device; null when the service cannot be reached. */
  check(): Promise<ReceivedPlaylist[] | null>;
  /** Added or discarded: it is deleted at the relay. */
  done(id: string): void;
}

export function addPageUrl(i: DeviceIdentity): string {
  return ADD_PAGE + '#' + i.mac.replace(/:/g, '') + '.' + i.key.replace('-', '');
}

function hostOf(url: string): string {
  const m = /^https?:\/\/(?:[^\/@]*@)?([^\/?#]+)/i.exec(url);
  return m ? m[1] : '';
}

function toPlaylist(data: Record<string, unknown>): { input: PlaylistInput; host: string } | null {
  const x = parseXtreamPayload(data);
  if (x) {
    const host = hostOf(x.server);
    return { host: host, input: { name: x.name || host.substring(0, 64), kind: 'xtream', server: x.server, username: x.username, password: x.password, liveFormat: 'ts' } };
  }
  const m = parseM3uPayload(data);
  if (m) {
    const host = hostOf(m.url);
    return { host: host, input: { name: m.name || host.substring(0, 64), kind: 'm3u', url: m.url, epgUrl: m.epg, liveFormat: 'ts' } };
  }
  return null;
}

export function createDeviceLink(d: { http: AiHttpClient; baseUrl: string; keyStore: KeyStore }): DeviceLink {
  let loading: Promise<DeviceKeys | null> | null = null;
  // Handled here, also when the relay could not be told.
  const handled: Record<string, boolean> = {};

  function keys(): Promise<DeviceKeys | null> {
    if (!loading) {
      loading = d.keyStore.load(DEVICE_ALIAS).then(function (s): Promise<DeviceKeys> | DeviceKeys {
        const b = s ? fromB64url(s) : null;
        if (b && b.length === 32) { return deviceFromSecret(b); }
        const fresh = newDeviceSecret();
        return d.keyStore.save(DEVICE_ALIAS, b64url(fresh)).then(function () { return deviceFromSecret(fresh); });
      }).then(undefined, function () { loading = null; return null; });
    }
    return loading;
  }
  function post(k: DeviceKeys, op: string, body: unknown): ReturnType<AiHttpClient['request']> {
    return d.http.request({ method: 'POST', url: d.baseUrl + '/v1/d/' + k.mac + '/' + op, body: body, timeoutMs: 10000, maxChars: MAX_CHARS });
  }
  function done(id: string): void {
    handled[id] = true;
    keys().then(function (k) { if (k) { post(k, 'ack', { token: k.token, ids: [id] }); } });
  }

  return {
    identity: function () { return keys().then(function (k) { return k ? { mac: k.mac, key: k.key.substring(0, 4) + '-' + k.key.substring(4) } : null; }); },
    check: function () {
      return keys().then(function (k) {
        if (!k) { return null; }
        return post(k, 'poll', { pk: b64url(k.publicKey), token: k.token }).promise.then(function (r): ReceivedPlaylist[] | null {
          const items = r.ok && r.json ? (r.json as { items?: unknown }).items : null;
          if (Object.prototype.toString.call(items) !== '[object Array]') { return null; }
          const out: ReceivedPlaylist[] = [];
          const l = items as Array<{ id?: unknown; env?: unknown }>;
          for (let i = 0; i < l.length; i++) {
            const id = l[i] && l[i].id;
            if (typeof id !== 'string') { continue; }
            if (handled[id]) { done(id); continue; }
            const o = openSealed(l[i].env, k.publicKey, k.secretKey);
            const p = o.ok ? toPlaylist(o.data) : null;
            if (p) { out.push({ id: id, input: p.input, host: p.host }); } else { done(id); }
          }
          return out;
        });
      });
    },
    done: done
  };
}
