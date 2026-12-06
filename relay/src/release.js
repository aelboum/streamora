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
      version: '0.3.10',
      date: '2026-12-06',
      url: '',
      direct: true,
      notes: {
        en: ['Sharper start-up film (after a fresh install of the app)'],
        nl: ['Scherpere startfilm (na een nieuwe installatie van de app)'],
        de: ['Schärferer Startfilm (nach einer Neuinstallation der App)'],
        es: ['Vídeo de inicio más nítido (tras instalar la app de nuevo)'],
        fr: ['Film de démarrage plus net (après une nouvelle installation de l’app)']
      }
    },
    android: {
      version: '0.3.10',
      date: '2026-12-06',
      url: '',
      direct: true,
      notes: {
        en: ['Sharper start-up film (after a fresh install of the app)'],
        nl: ['Scherpere startfilm (na een nieuwe installatie van de app)'],
        de: ['Schärferer Startfilm (nach einer Neuinstallation der App)'],
        es: ['Vídeo de inicio más nítido (tras instalar la app de nuevo)'],
        fr: ['Film de démarrage plus net (après une nouvelle installation de l’app)']
      }
    },
    lg: null,
    titan: null
  }
};
