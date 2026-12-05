// The newest published version per platform. The one source for GET /v1/release (the app's update
// check) and the website's Downloads page. Change it when a release is published, then deploy both.
// `direct: true` = relay/public/updates/<app>.json holds the signed package of that version
// (scripts/update.mjs sign), so the app can install it itself.
// null = nothing published for that platform. `url` is the page the website links to; '' = not shown on the Downloads page
// (the app's update check still knows the version).
// Notes: at most 6 lines per language; the app falls back to English.
// Owner rule (2026-12-06): every release goes out for all available platforms at once (now samsung and
// android): same version, notes and `direct`, and `node scripts/update.mjs sign samsung android`.
export const RELEASE = {
  v: 1,
  apps: {
    samsung: {
      version: '0.3.8',
      date: '2026-12-06',
      url: '',
      direct: true,
      notes: {
        en: ['No title from Continue watching over the start-up film'],
        nl: ['Geen titel uit Verder kijken meer over de startfilm'],
        de: ['Kein Titel aus „Weiterschauen“ mehr über dem Startfilm'],
        es: ['Sin título de «Seguir viendo» sobre el vídeo de inicio'],
        fr: ['Plus de titre de « Reprendre la lecture » sur le film de démarrage']
      }
    },
    android: {
      version: '0.3.8',
      date: '2026-12-06',
      url: '',
      direct: true,
      notes: {
        en: ['No title from Continue watching over the start-up film'],
        nl: ['Geen titel uit Verder kijken meer over de startfilm'],
        de: ['Kein Titel aus „Weiterschauen“ mehr über dem Startfilm'],
        es: ['Sin título de «Seguir viendo» sobre el vídeo de inicio'],
        fr: ['Plus de titre de « Reprendre la lecture » sur le film de démarrage']
      }
    },
    lg: null,
    titan: null
  }
};
