// Build-time constants, injected by esbuild `define`. Under Node tests they are absent.

export interface BuildInfo {
  mode: 'dev' | 'release' | 'test';
  version: string;
  devSinkUrl: string;
  /** Start-up film name → SHA-512 (hex) of the film built with this app (services/film-update.ts). */
  films: Record<string, string>;
}

export function buildInfo(): BuildInfo {
  return {
    mode: typeof __SS_BUILD_MODE__ !== 'undefined' ? __SS_BUILD_MODE__ : 'test',
    version: typeof __SS_VERSION__ !== 'undefined' ? __SS_VERSION__ : '0.0.0-test',
    devSinkUrl: typeof __SS_DEV_SINK_URL__ !== 'undefined' ? __SS_DEV_SINK_URL__ : '',
    films: typeof __SS_FILMS__ !== 'undefined' ? __SS_FILMS__ : {}
  };
}
