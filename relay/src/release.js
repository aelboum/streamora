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
      version: '0.3.12',
      date: '2026-12-07',
      url: '',
      direct: true,
      notes: {
        en: ['The start-up film now also arrives with "Update now": it plays from the second start after the update'],
        nl: ['De startfilm komt nu ook mee met "Nu bijwerken": hij speelt vanaf de tweede start na de update'],
        de: ['Der Startfilm kommt jetzt auch mit „Jetzt aktualisieren“: er läuft ab dem zweiten Start nach dem Update'],
        es: ['El vídeo de inicio ahora también llega con «Actualizar ahora»: se reproduce desde el segundo inicio tras la actualización'],
        fr: ['Le film de démarrage arrive maintenant aussi avec « Mettre à jour » : il passe dès le deuxième démarrage après la mise à jour']
      }
    },
    android: {
      version: '0.3.12',
      date: '2026-12-07',
      url: '',
      direct: true,
      notes: {
        en: ['The start-up film now also arrives with "Update now": it plays from the second start after the update'],
        nl: ['De startfilm komt nu ook mee met "Nu bijwerken": hij speelt vanaf de tweede start na de update'],
        de: ['Der Startfilm kommt jetzt auch mit „Jetzt aktualisieren“: er läuft ab dem zweiten Start nach dem Update'],
        es: ['El vídeo de inicio ahora también llega con «Actualizar ahora»: se reproduce desde el segundo inicio tras la actualización'],
        fr: ['Le film de démarrage arrive maintenant aussi avec « Mettre à jour » : il passe dès le deuxième démarrage après la mise à jour']
      }
    },
    lg: null,
    titan: null
  }
};
