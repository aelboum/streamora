// The newest published version per platform. The one source for GET /v1/release (the app's update
// check) and the website's Downloads page. Change it when a release is published, then deploy both.
// `direct: true` = relay/public/updates/<app>.json holds the signed package of that version
// (scripts/update.mjs sign), so the app can install it itself.
// null = nothing published for that platform. `url` is the page the website links to; '' = not shown on the Downloads page
// (the app's update check still knows the version).
// Notes: at most 6 lines per language; the app falls back to English.
export const RELEASE = {
  v: 1,
  apps: {
    samsung: {
      version: '0.3.6',
      date: '2026-12-03',
      url: '',
      direct: false,
      notes: {
        en: ['Record live TV to a USB drive', 'Reminders marked in the TV guide'],
        nl: ['Live tv opnemen op een USB-stick', 'Herinneringen zichtbaar in de tv-gids'],
        de: ['Live-TV auf ein USB-Laufwerk aufnehmen', 'Erinnerungen im TV-Guide markiert'],
        es: ['Grabar TV en directo en una unidad USB', 'Recordatorios marcados en la guía'],
        fr: ['Enregistrer la télé en direct sur une clé USB', 'Rappels indiqués dans le guide TV']
      }
    },
    android: null,
    lg: null,
    titan: null
  }
};
