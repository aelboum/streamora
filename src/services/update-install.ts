// Downloads a signed update, checks it and stores it; the loader (app/boot.ts) starts it from the
// next start on. The installed app stays in the package as the fallback.
import type { AiHttpClient } from '../api/ai-http-client.ts';
import type { FileStore, LocalStore } from '../app/platform/platform.ts';
import { compareVersions, MAX_CHARS, openPackage, UPDATE_FILE, writeState } from './update-package.ts';

export type InstallResult = 'ok' | 'offline' | 'refused' | 'storage';

export interface UpdateInstaller { install(version: string): Promise<InstallResult> }

/** current: the version that runs now; only a newer one is accepted. */
export function createUpdateInstaller(d: { http: AiHttpClient; baseUrl: string; files: FileStore; local: LocalStore; key: string; app: string; current: string }): UpdateInstaller {
  let running: Promise<InstallResult> | null = null;
  function run(version: string): Promise<InstallResult> {
    return d.http.request({ method: 'GET', url: d.baseUrl + '/v1/update/' + d.app, timeoutMs: 120000, maxChars: MAX_CHARS * 2 }).promise.then(function (r): InstallResult | Promise<InstallResult> {
      if (!r.ok) { return 'offline'; }
      const p = openPackage(r.json, d.key, d.app);
      if (!p || p.version !== version || compareVersions(p.version, d.current) <= 0) { return 'refused'; }
      const j = r.json as { sig: string; payload: string };
      const text = JSON.stringify({ sig: j.sig, payload: j.payload });
      return d.files.write(UPDATE_FILE, text).then(function () { return d.files.read(UPDATE_FILE); }).then(function (back): InstallResult {
        if (back !== text) { return 'storage'; }
        return writeState(d.local, { version: version, ok: false, tries: 0, bad: '' }) ? 'ok' : 'storage';
      }, function (): InstallResult { return 'storage'; });
    });
  }
  return {
    install: function (version) {
      if (!running) {
        running = run(version);
        const done = function (): void { running = null; };
        running.then(done, done);
      }
      return running;
    }
  };
}
