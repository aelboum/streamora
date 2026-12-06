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
      version: '0.3.9',
      date: '2026-12-06',
      url: '',
      direct: true,
      notes: {
        en: ['Visual themes: Original, Dark, Light and Midnight Gold', 'New Home layout: EliteStream Home M3U', 'Choose both in Settings, Theme & appearance'],
        nl: ['Thema’s: Origineel, Donker, Licht en Midnight Gold', 'Nieuwe startpagina: EliteStream Home M3U', 'Kies beide in Instellingen, Thema & weergave'],
        de: ['Designs: Original, Dunkel, Hell und Midnight Gold', 'Neue Startseite: EliteStream Home M3U', 'Beides unter Einstellungen, Design & Darstellung'],
        es: ['Temas: Original, Oscuro, Claro y Midnight Gold', 'Nueva pantalla de inicio: EliteStream Home M3U', 'Elige ambos en Ajustes, Tema y apariencia'],
        fr: ['Thèmes : Original, Sombre, Clair et Midnight Gold', 'Nouvel accueil : EliteStream Home M3U', 'À choisir dans Paramètres, Thème et apparence']
      }
    },
    android: {
      version: '0.3.9',
      date: '2026-12-06',
      url: '',
      direct: true,
      notes: {
        en: ['Visual themes: Original, Dark, Light and Midnight Gold', 'New Home layout: EliteStream Home M3U', 'Choose both in Settings, Theme & appearance'],
        nl: ['Thema’s: Origineel, Donker, Licht en Midnight Gold', 'Nieuwe startpagina: EliteStream Home M3U', 'Kies beide in Instellingen, Thema & weergave'],
        de: ['Designs: Original, Dunkel, Hell und Midnight Gold', 'Neue Startseite: EliteStream Home M3U', 'Beides unter Einstellungen, Design & Darstellung'],
        es: ['Temas: Original, Oscuro, Claro y Midnight Gold', 'Nueva pantalla de inicio: EliteStream Home M3U', 'Elige ambos en Ajustes, Tema y apariencia'],
        fr: ['Thèmes : Original, Sombre, Clair et Midnight Gold', 'Nouvel accueil : EliteStream Home M3U', 'À choisir dans Paramètres, Thème et apparence']
      }
    },
    lg: null,
    titan: null
  }
};
