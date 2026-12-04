// Decides at every start which app runs: the installed one, or a newer stored update. Every doubt
// means the installed app. An update that does not report a good start (hooks.ok) is dropped.
import type { FileStore, LocalStore } from './platform/platform.ts';
import { compareVersions, openPackage, readState, UPDATE_FILE, writeState } from '../services/update-package.ts';
import type { UpdatePackage } from '../services/update-package.ts';

export const MAX_TRIES = 3;
export const READ_MS = 10000;
/** An update that has not reported a good start by then is dropped. */
export const START_MS = 20000;

export interface BootHooks {
  /** The app started and kept running. */
  ok(): void;
  /** The app could not start; true = the page reloads with the installed app. */
  failed(): boolean;
}

export interface BootDeps {
  local: LocalStore | null;
  files: FileStore | null;
  installed: string;
  app: string;
  key: string;
  launchInstalled(): void;
  /** Calls failed when its code or styles cannot be loaded. */
  launchUpdate(p: UpdatePackage, failed: () => void): void;
  reload(): void;
  setTimer(fn: () => void, ms: number): void;
}

export function boot(d: BootDeps): BootHooks {
  const local = d.local;
  const files = d.files;
  let running: UpdatePackage | null = null; // the update, once launched
  let decided = false;
  let settled = false;

  function installed(): void {
    if (decided) { return; }
    decided = true;
    d.launchInstalled();
  }
  function forget(): void {
    if (!local || !files) { return; }
    const s = readState(local);
    writeState(local, { version: '', ok: false, tries: 0, bad: s.bad });
    files.remove(UPDATE_FILE).then(undefined, function () { /* overwritten by the next one */ });
  }
  function drop(version: string): boolean {
    if (!local) { return false; }
    return writeState(local, { version: '', ok: false, tries: 0, bad: version });
  }
  const hooks: BootHooks = {
    ok: function () {
      if (!running || settled || !local) { return; }
      settled = true;
      writeState(local, { version: running.version, ok: true, tries: 0, bad: '' });
    },
    failed: function () {
      if (!running || settled) { return false; }
      settled = true;
      if (!drop(running.version)) { return false; } // reloading would start it again
      d.reload();
      return true;
    }
  };

  if (!d.key || !local || !files) { installed(); return hooks; }
  const s = readState(local);
  if (!s.version) { installed(); return hooks; }
  if (compareVersions(s.version, d.installed) <= 0) { forget(); installed(); return hooks; }
  if (!s.ok && s.tries >= MAX_TRIES) { drop(s.version); installed(); return hooks; }
  if (!s.ok && !writeState(local, { version: s.version, ok: false, tries: s.tries + 1, bad: s.bad })) { installed(); return hooks; }

  d.setTimer(installed, READ_MS);
  files.read(UPDATE_FILE).then(function (text) {
    if (decided) { return; }
    let pkg: unknown = null;
    try { pkg = text ? JSON.parse(text) : null; } catch (e) { pkg = null; }
    const p = openPackage(pkg, d.key, d.app);
    if (!p || p.version !== s.version) { forget(); installed(); return; }
    decided = true;
    running = p;
    d.setTimer(function () { hooks.failed(); }, START_MS);
    d.launchUpdate(p, function () { hooks.failed(); });
  }).then(undefined, function () { if (running) { hooks.failed(); } else { installed(); } });
  return hooks;
}
