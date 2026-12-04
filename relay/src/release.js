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
      version: '0.3.7',
      date: '2026-12-04',
      url: '',
      direct: true,
      notes: {
        en: ['Update from the TV with one press', 'Subtitles from SubDL as well', 'Translate English subtitles into Dutch', 'AUTO SYNC for subtitle timing', 'Scheduled recordings from the TV guide'],
        nl: ['Updaten vanaf de tv met één druk', 'Ook ondertitels van SubDL', 'Engelse ondertitels vertalen naar het Nederlands', 'AUTO SYNC voor de timing van ondertitels', 'Opnames plannen vanuit de tv-gids'],
        de: ['Update direkt am Fernseher', 'Untertitel auch von SubDL', 'Englische Untertitel ins Niederländische übersetzen', 'AUTO SYNC für das Untertitel-Timing', 'Aufnahmen im TV-Guide planen'],
        es: ['Actualizar desde el televisor', 'Subtítulos también de SubDL', 'Traducir subtítulos ingleses al neerlandés', 'AUTO SYNC para sincronizar subtítulos', 'Grabaciones programadas desde la guía'],
        fr: ['Mise à jour depuis le téléviseur', 'Sous-titres aussi de SubDL', 'Traduire les sous-titres anglais en néerlandais', 'AUTO SYNC pour caler les sous-titres', 'Enregistrements programmés depuis le guide TV']
      }
    },
    android: null,
    lg: null,
    titan: null
  }
};
