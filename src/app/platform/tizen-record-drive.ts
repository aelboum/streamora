// RecordDrive on a USB drive connected to the TV: EliteStream/Recordings/ on the first mounted EXTERNAL
// storage. Measured on the UE50MU6100 (recording probes, 2026-12-02/03): 30 minutes written without a
// loss. FileStream.writeBase64 with a table encoder is twice as fast as btoa on byte arrays; writeBytes
// is four times slower. Every append opens and closes its own stream, so a lost drive costs one piece.
import type { RecordDrive, RecordFile } from './platform.ts';

const DIR = 'EliteStream/Recordings';
/** Bytes per write: a multiple of 3 (no padding); about 0.25 s of blocking on the TV. */
const PIECE = 262143;
export const RECORD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,110}\.ts$/;
const CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

let table: string[] | null = null;

/** Base64 by a 12-bit table (about 20 times faster than btoa on this TV's byte arrays). */
export function encodeBase64(b: Uint8Array): string {
  if (!table) {
    table = [];
    for (let i = 0; i < 4096; i++) { table.push(CH.charAt(i >> 6) + CH.charAt(i & 63)); }
  }
  const t = table;
  const rest = b.length % 3;
  const end = b.length - rest;
  let s = '';
  for (let i = 0; i < end; i += 3) {
    const v = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    s += t[v >> 12] + t[v & 4095];
  }
  if (rest === 1) { s += t[b[end] << 4] + '=='; }
  if (rest === 2) { s += t[(b[end] << 4) | (b[end + 1] >> 4)] + CH.charAt((b[end + 1] & 15) << 2) + '='; }
  return s;
}

function errOf(e: unknown, what: string): Error {
  const name = e && typeof e === 'object' && (e as { name?: string }).name ? (e as { name: string }).name : 'Error';
  return new Error(what + ' failed (' + name + ')');
}

export function createTizenRecordDrive(fs: TizenFileSystemManager, setTimer: (fn: () => void, ms: number) => unknown): RecordDrive {
  function mounted(): Promise<string> {
    return new Promise<string>(function (resolve) {
      if (!fs.listStorages) { resolve(''); return; }
      try {
        fs.listStorages(function (list) {
          for (let i = 0; i < (list || []).length; i++) {
            if (list[i].type === 'EXTERNAL' && list[i].state === 'MOUNTED') { resolve(list[i].label); return; }
          }
          resolve('');
        }, function () { resolve(''); });
      } catch (e) { resolve(''); }
    });
  }
  function find(d: TizenFile, path: string): TizenFile | null {
    try { return d.resolve(path); } catch (e) { return null; }
  }
  /** Looked up every time: the drive can be pulled and put back at any moment. null = no drive. */
  function dir(make: boolean): Promise<TizenFile | null> {
    return mounted().then(function (label) {
      if (!label) { return null; }
      return new Promise<TizenFile | null>(function (resolve, reject) {
        try {
          fs.resolve(label, function (root) {
            try {
              let d = find(root, DIR);
              if (!d && make && root.createDirectory) { root.createDirectory(DIR); d = find(root, DIR); }
              if (d || !make) { resolve(d); } else { reject(new Error('directory missing')); }
            } catch (e) { reject(errOf(e, 'createDirectory')); }
          }, function (e) { reject(errOf(e, 'resolve')); }, 'rw');
        } catch (e) { reject(errOf(e, 'resolve')); }
      });
    });
  }
  function need(name: string): Promise<TizenFile> {
    if (!RECORD_NAME_RE.test(name)) { return Promise.reject(new Error('bad recording name')); }
    return dir(true).then(function (d) {
      if (!d) { throw new Error('no USB drive'); }
      return d;
    });
  }
  function pause(): Promise<void> { return new Promise<void>(function (r) { setTimer(function () { r(); }, 0); }); }

  return {
    check: function () {
      return dir(true).then(function (d) { return d ? 'ready' as const : 'absent' as const; }, function () { return 'error' as const; });
    },
    create: function (name) {
      return need(name).then(function (d) {
        if (find(d, name)) { throw new Error('recording exists'); }
        try { d.createFile(name); } catch (e) { throw errOf(e, 'createFile'); }
      });
    },
    append: function (name, bytes) {
      return need(name).then(function (d) {
        const f = find(d, name);
        if (!f) { throw new Error('recording missing'); }
        return new Promise<TizenFileStream>(function (resolve, reject) {
          try { f.openStream('a', resolve, function (e) { reject(errOf(e, 'openStream')); }); } catch (e) { reject(errOf(e, 'openStream')); }
        });
      }).then(function (s) {
        function next(at: number): Promise<void> {
          if (at >= bytes.length) { return Promise.resolve(); }
          if (!s.writeBase64) { throw new Error('writeBase64 missing'); }
          s.writeBase64(encodeBase64(bytes.subarray(at, at + PIECE)));
          return pause().then(function () { return next(at + PIECE); });
        }
        return pause().then(function () { return next(0); }).then(function () { s.close(); }, function (e) {
          try { s.close(); } catch (e2) { /* already broken */ }
          throw e instanceof Error && e.message.indexOf('writeBase64') === 0 ? e : errOf(e, 'write');
        });
      });
    },
    list: function () {
      return dir(false).then(function (d) {
        if (!d) { return []; }
        return new Promise<RecordFile[]>(function (resolve, reject) {
          try {
            d.listFiles(function (files) {
              const out: RecordFile[] = [];
              for (let i = 0; i < files.length; i++) {
                if (files[i].isFile && RECORD_NAME_RE.test(files[i].name)) { out.push({ name: files[i].name, size: files[i].fileSize || 0 }); }
              }
              resolve(out);
            }, function (e) { reject(errOf(e, 'listFiles')); });
          } catch (e) { reject(errOf(e, 'listFiles')); }
        });
      });
    },
    remove: function (name) {
      return need(name).then(function (d) {
        const f = find(d, name);
        if (!f) { return undefined; }
        const full = f.fullPath;
        return new Promise<void>(function (resolve, reject) {
          try { d.deleteFile(full, function () { resolve(); }, function (e) { reject(errOf(e, 'deleteFile')); }); } catch (e) { reject(errOf(e, 'deleteFile')); }
        });
      });
    },
    uri: function (name) {
      return need(name).then(function (d) {
        const f = find(d, name);
        return f && f.toURI ? f.toURI() : null;
      });
    }
  };
}
