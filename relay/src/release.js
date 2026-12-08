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
      version: '0.3.13',
      date: '2026-12-07',
      url: '',
      direct: true,
      notes: {
        en: ['Adding an M3U link: providers without an Xtream login (such as Strong 8K) are now added as M3U and load'],
        nl: ['M3U-link toevoegen: aanbieders zonder Xtream-login (zoals Strong 8K) worden nu als M3U toegevoegd en laden'],
        de: ['M3U-Link hinzufügen: Anbieter ohne Xtream-Login (wie Strong 8K) werden jetzt als M3U hinzugefügt und laden'],
        es: ['Añadir un enlace M3U: los proveedores sin acceso Xtream (como Strong 8K) ahora se añaden como M3U y cargan'],
        fr: ['Ajout d’un lien M3U : les fournisseurs sans connexion Xtream (comme Strong 8K) sont maintenant ajoutés en M3U et se chargent']
      }
    },
    android: {
      version: '0.3.13',
      date: '2026-12-07',
      url: '',
      direct: true,
      notes: {
        en: ['Adding an M3U link: providers without an Xtream login (such as Strong 8K) are now added as M3U and load'],
        nl: ['M3U-link toevoegen: aanbieders zonder Xtream-login (zoals Strong 8K) worden nu als M3U toegevoegd en laden'],
        de: ['M3U-Link hinzufügen: Anbieter ohne Xtream-Login (wie Strong 8K) werden jetzt als M3U hinzugefügt und laden'],
        es: ['Añadir un enlace M3U: los proveedores sin acceso Xtream (como Strong 8K) ahora se añaden como M3U y cargan'],
        fr: ['Ajout d’un lien M3U : les fournisseurs sans connexion Xtream (comme Strong 8K) sont maintenant ajoutés en M3U et se chargent']
      }
    },
    // EliteStream Lite for weak Android boxes (owner 2026-12-08): its own signed package (lite.json);
    // published with the next release, same version and notes as android.
    lite: null,
    lg: null,
    titan: null
  }
};
