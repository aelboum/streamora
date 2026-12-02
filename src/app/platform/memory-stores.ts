// In-memory implementations of the storage interfaces. Used by the browser development
// platform and as Windows test doubles. They enforce the same name rules as the TV versions.
import { checkExtName } from './common.ts';
import type { ExternalDrive, FileStore, KeyStore, LocalStore } from './platform.ts';
import { checkAlias, checkFileName } from './common.ts';

export interface MemoryLocalStoreOptions {
  /** Total characters (keys + values) before setItem throws a QuotaExceededError. */
  quotaChars?: number;
}

export function createMemoryLocalStore(options?: MemoryLocalStoreOptions): LocalStore & { size(): number } {
  const data: Record<string, string> = {};
  const quota = options && options.quotaChars ? options.quotaChars : 0;
  function size(): number {
    let n = 0;
    for (const k in data) {
      if (Object.prototype.hasOwnProperty.call(data, k)) {
        n += k.length + data[k].length;
      }
    }
    return n;
  }
  return {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem: function (key, value) {
      const prev = Object.prototype.hasOwnProperty.call(data, key) ? key.length + data[key].length : 0;
      if (quota && size() - prev + key.length + value.length > quota) {
        const err = new Error('quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      data[key] = String(value);
    },
    removeItem: function (key) { delete data[key]; },
    keys: function () {
      const out: string[] = [];
      for (const k in data) {
        if (Object.prototype.hasOwnProperty.call(data, k)) {
          out.push(k);
        }
      }
      return out;
    },
    size: size
  };
}

export interface MemoryFileStore extends FileStore {
  /** Test hook: direct access to stored text (for corruption tests). */
  peek(name: string): string | null;
  poke(name: string, text: string): void;
}

export function createMemoryFileStore(): MemoryFileStore {
  const files: Record<string, string> = {};
  function has(name: string): boolean { return Object.prototype.hasOwnProperty.call(files, name); }
  return {
    atomicReplace: true,
    read: function (name) {
      try { checkFileName(name); } catch (e) { return Promise.reject(e); }
      return Promise.resolve(has(name) ? files[name] : null);
    },
    write: function (name, text) {
      try { checkFileName(name); } catch (e) { return Promise.reject(e); }
      files[name] = String(text);
      return Promise.resolve();
    },
    remove: function (name) {
      try { checkFileName(name); } catch (e) { return Promise.reject(e); }
      delete files[name];
      return Promise.resolve();
    },
    list: function () {
      const out: string[] = [];
      for (const k in files) {
        if (has(k)) {
          out.push(k);
        }
      }
      return Promise.resolve(out.sort());
    },
    peek: function (name) { return has(name) ? files[name] : null; },
    poke: function (name, text) { files[name] = text; }
  };
}

export interface MemoryExternalDrive extends ExternalDrive {
  /** Test control: 'ready', 'absent' (no drive) or 'error' (calls fail). */
  setState(s: 'ready' | 'absent' | 'error'): void;
  peek(name: string): string | null;
  poke(name: string, text: string): void;
  /** Writes / appends so far (counts each call). */
  writes(): number;
}

/**
 * AI-05 test double of the USB drive. Like the TV it refuses to read back non-ASCII text (the
 * Tizen 3.0 FileStream reads it wrongly), so callers must keep files they read pure ASCII.
 */
export function createMemoryExternalDrive(): MemoryExternalDrive {
  const files: Record<string, string> = {};
  let state: 'ready' | 'absent' | 'error' = 'ready';
  let n = 0;
  function has(name: string): boolean { return Object.prototype.hasOwnProperty.call(files, name); }
  // The same name rules as the real drive (tizen-usb-drive.ts).
  function gate(name?: string): Error | null {
    if (name !== undefined) { try { checkExtName(name); } catch (e) { return e as Error; } }
    return state === 'ready' ? null : new Error(state === 'absent' ? 'no USB drive' : 'usb failed');
  }
  return {
    check: function () { return Promise.resolve(state); },
    read: function (name) {
      const g = gate(name);
      if (g) { return Promise.reject(g); }
      if (!has(name)) { return Promise.resolve(null); }
      if (/[^\x00-\x7f]/.test(files[name])) { return Promise.reject(new Error('non-ASCII read')); }
      return Promise.resolve(files[name]);
    },
    write: function (name, text) {
      const g = gate(name);
      if (g) { return Promise.reject(g); }
      n++;
      files[name] = String(text);
      return Promise.resolve();
    },
    append: function (name, text) {
      const g = gate(name);
      if (g) { return Promise.reject(g); }
      n++;
      files[name] = (has(name) ? files[name] : '') + String(text);
      return Promise.resolve();
    },
    remove: function (name) {
      const g = gate(name);
      if (g) { return Promise.reject(g); }
      delete files[name];
      return Promise.resolve();
    },
    list: function () {
      const g = gate();
      if (g) { return Promise.reject(g); }
      const out: string[] = [];
      for (const k in files) { if (has(k)) { out.push(k); } }
      return Promise.resolve(out.sort());
    },
    setState: function (s) { state = s; },
    peek: function (name) { return has(name) ? files[name] : null; },
    poke: function (name, text) { files[name] = text; },
    writes: function () { return n; }
  };
}

/** Non-persistent secret store: secrets live only for the session (browser development, tests). */
export function createMemoryKeyStore(): KeyStore & { count(): number } {
  const secrets: Record<string, string> = {};
  function has(a: string): boolean { return Object.prototype.hasOwnProperty.call(secrets, a); }
  return {
    persistent: false,
    save: function (alias, value) {
      try { checkAlias(alias); } catch (e) { return Promise.reject(e); }
      secrets[alias] = String(value);
      return Promise.resolve();
    },
    load: function (alias) {
      try { checkAlias(alias); } catch (e) { return Promise.reject(e); }
      return Promise.resolve(has(alias) ? secrets[alias] : null);
    },
    remove: function (alias) {
      try { checkAlias(alias); } catch (e) { return Promise.reject(e); }
      delete secrets[alias];
      return Promise.resolve();
    },
    count: function () {
      let n = 0;
      for (const k in secrets) {
        if (has(k)) {
          n++;
        }
      }
      return n;
    }
  };
}
