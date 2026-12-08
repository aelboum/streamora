// Replaced at bundle time by esbuild `define` (scripts/build.mjs).
// In Node tests these are undefined; read them only through app/build-info.ts.
declare const __SS_BUILD_MODE__: 'dev' | 'release';
declare const __SS_VERSION__: string;
declare const __SS_DEV_SINK_URL__: string;
/** Start-up film name → SHA-512 (hex) of the film in this build (services/film-update.ts). */
declare const __SS_FILMS__: Record<string, string>;
/** CP1: platform the bundle is built for; 'all' = every adapter with runtime detection (default). Bundle-only (detect.ts). */
declare const __SS_PLATFORM__: 'all' | 'tizen' | 'android' | 'browser';
/** EliteStream Lite (weak Android boxes, scripts/build.mjs --lite); read through content/lite-images.ts. */
declare const __SS_LITE__: boolean;
