// Storage for the loader (app/boot.ts), without starting a whole platform adapter.
import type { FileStore, LocalStore, PlatformWindow } from './platform.ts';
import { bridgeFileStore } from './android-platform.ts';
import { createTizenFileStore } from './tizen-file-store.ts';
import { createWebLocalStore } from './common.ts';
import { LITE } from '../../content/lite-images.ts';

export interface BootDevice { app: string; files: FileStore | null; local: LocalStore | null }

export function bootDevice(win: PlatformWindow): BootDevice {
  let local: LocalStore | null = null;
  try { local = win.localStorage ? createWebLocalStore(win.localStorage) : null; } catch (e) { /* blocked */ }
  // EliteStream Lite has its own signed update channel ('lite'): it never takes the normal Android package.
  if (win.ElitePlatform) { return { app: LITE ? 'lite' : 'android', files: bridgeFileStore(win.ElitePlatform), local: local }; }
  const t = win.tizen;
  return t && t.filesystem ? { app: 'samsung', files: createTizenFileStore(t.filesystem), local: local } : { app: '', files: null, local: local };
}
