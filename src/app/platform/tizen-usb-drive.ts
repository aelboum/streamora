// ExternalDrive on a USB drive connected to the TV (AI-05, owner decision D5): directory
// EliteStream/Subtitles/ on the first mounted EXTERNAL storage.
// Verified on the UE50MU6100 by the AI-05 USB probe (2026-12-01, three runs):
//   listStorages → 'removable_sda1' EXTERNAL MOUNTED; resolve(label, 'rw') → /opt/media/USBDriveA1;
//   createDirectory('EliteStream/Subtitles') creates both levels; filesystem.read/write suffice.
//   One write() per stream gives correct UTF-8 on the drive (checked byte for byte on a PC); a second
//   write() on the same stream overwrites (position counted in characters). read() of non-ASCII text
//   is wrong, so read() here is for pure-ASCII files only.
//   moveTo(…, true) replaces a file; after an unsafe removal and re-insertion resolve() failed once
//   (NotFoundError), so every failure drops the cached directory and the next call tries again.
import type { ExternalDrive } from './platform.ts';

const DIR = 'EliteStream/Subtitles';
const READ_CHUNK = 131072;
const NAME_RE = /^[A-Za-z0-9._-]{1,80}$/;

function errOf(e: unknown, what: string): Error {
  const name = e && typeof e === 'object' && (e as { name?: string }).name ? (e as { name: string }).name : 'Error';
  return new Error(what + ' failed (' + name + ')');
}

export function createTizenUsbDrive(fs: TizenFileSystemManager): ExternalDrive {
  let dirPromise: Promise<TizenFile | null> | null = null;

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

  /** The directory on the drive (created when missing); null = no drive. Rejects when not usable. */
  function dir(): Promise<TizenFile | null> {
    if (!dirPromise) {
      dirPromise = mounted().then(function (label) {
        if (!label) { return null; }
        return new Promise<TizenFile | null>(function (resolve, reject) {
          try {
            fs.resolve(label, function (root) {
              const have = find(root, DIR);
              if (have) { resolve(have); return; }
              try {
                if (!root.createDirectory) { reject(new Error('createDirectory missing')); return; }
                root.createDirectory(DIR);
                const made = find(root, DIR);
                if (made) { resolve(made); } else { reject(new Error('directory missing after create')); }
              } catch (e) { reject(errOf(e, 'createDirectory')); }
            }, function (e) { reject(errOf(e, 'resolve ' + label)); }, 'rw');
          } catch (e) { reject(errOf(e, 'resolve ' + label)); }
        });
      });
      // No drive or a failure: ask again next time (the drive may be inserted or come back).
      dirPromise.then(function (d) { if (!d) { dirPromise = null; } }, function () { dirPromise = null; });
    }
    return dirPromise;
  }

  function need(): Promise<TizenFile> {
    return dir().then(function (d) {
      if (!d) { throw new Error('no USB drive'); }
      return d;
    }, function (e) { dirPromise = null; throw e; });
  }

  function failed(e: unknown): Promise<never> {
    dirPromise = null;
    return Promise.reject(e instanceof Error ? e : errOf(e, 'usb'));
  }

  function writeStream(f: TizenFile, mode: 'w' | 'a', text: string): Promise<void> {
    return new Promise<void>(function (resolve, reject) {
      try {
        f.openStream(mode, function (s) {
          try {
            // Exactly one write() per stream (see the header).
            if (text) { s.write(text); }
            s.close();
            resolve();
          } catch (e) {
            try { s.close(); } catch (e2) { /* already broken */ }
            reject(errOf(e, 'write'));
          }
        }, function (e) { reject(errOf(e, 'openStream ' + mode)); }, 'UTF-8');
      } catch (e) { reject(errOf(e, 'openStream ' + mode)); }
    });
  }

  function del(d: TizenFile, name: string): Promise<void> {
    const f = find(d, name);
    if (!f) { return Promise.resolve(); }
    const full = f.fullPath;
    return new Promise<void>(function (resolve, reject) {
      try { d.deleteFile(full, function () { resolve(); }, function (e) { reject(errOf(e, 'deleteFile')); }); } catch (e) { reject(errOf(e, 'deleteFile')); }
    });
  }

  function checkName(name: string): void {
    if (!NAME_RE.test(name) || name.indexOf('..') >= 0) { throw new Error('bad file name'); }
  }

  return {
    check: function () {
      return dir().then(function (d) { return d ? 'ready' as const : 'absent' as const; }, function () { return 'error' as const; });
    },
    read: function (name) {
      try { checkName(name); } catch (e) { return Promise.reject(e); }
      return need().then(function (d) {
        const f = find(d, name);
        if (!f) { return null; }
        return new Promise<string | null>(function (resolve, reject) {
          try {
            f.openStream('r', function (s) {
              const parts: string[] = [];
              try {
                while (!s.eof) { const c = s.read(READ_CHUNK); if (!c) { break; } parts.push(c); }
                s.close();
              } catch (e) {
                try { s.close(); } catch (e2) { /* ignore */ }
                reject(errOf(e, 'read'));
                return;
              }
              resolve(parts.join(''));
            }, function (e) { reject(errOf(e, 'openStream r')); }, 'UTF-8');
          } catch (e) { reject(errOf(e, 'openStream r')); }
        });
      }).then(null, failed);
    },
    write: function (name, text) {
      try { checkName(name); } catch (e) { return Promise.reject(e); }
      const tmp = name + '.tmp';
      return need().then(function (d) {
        return del(d, tmp).then(function () {
          let f: TizenFile;
          try { f = d.createFile(tmp); } catch (e) { throw errOf(e, 'createFile'); }
          return writeStream(f, 'w', text);
        }).then(function () {
          const t = find(d, tmp);
          if (!t) { throw new Error('tmp missing'); }
          const from = t.fullPath;
          return new Promise<void>(function (resolve, reject) {
            try { d.moveTo(from, d.fullPath + '/' + name, true, function () { resolve(); }, function (e) { reject(errOf(e, 'moveTo')); }); } catch (e) { reject(errOf(e, 'moveTo')); }
          });
        });
      }).then(null, failed);
    },
    append: function (name, text) {
      try { checkName(name); } catch (e) { return Promise.reject(e); }
      return need().then(function (d) {
        let f = find(d, name);
        try { if (!f) { f = d.createFile(name); } } catch (e) { throw errOf(e, 'createFile'); }
        return writeStream(f, 'a', text);
      }).then(null, failed);
    },
    remove: function (name) {
      try { checkName(name); } catch (e) { return Promise.reject(e); }
      return need().then(function (d) { return del(d, name); }).then(null, failed);
    },
    list: function () {
      return need().then(function (d) {
        return new Promise<string[]>(function (resolve, reject) {
          try {
            d.listFiles(function (files) {
              const out: string[] = [];
              for (let i = 0; i < files.length; i++) { if (files[i].isFile) { out.push(files[i].name); } }
              resolve(out);
            }, function (e) { reject(errOf(e, 'listFiles')); });
          } catch (e) { reject(errOf(e, 'listFiles')); }
        });
      }).then(null, failed);
    }
  };
}
