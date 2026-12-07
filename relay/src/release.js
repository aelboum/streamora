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
      version: '0.3.11',
      date: '2026-12-07',
      url: '',
      direct: true,
      notes: {
        en: ['Android phones: a Smartphone layout made for touch (Home, Live TV, Movies, Series, Search, Guide, Settings)', 'New start-up film (after a fresh install of the app)', 'Live TV: the preview no longer restarts behind the guide or the player'],
        nl: ['Android-telefoons: een Smartphone-weergave voor aanraken (Home, Live TV, Films, Series, Zoeken, Gids, Instellingen)', 'Nieuwe startfilm (na een nieuwe installatie van de app)', 'Live TV: het voorbeeld start niet meer opnieuw achter de gids of de speler'],
        de: ['Android-Smartphones: eine Smartphone-Ansicht für Touch (Start, Live-TV, Filme, Serien, Suche, Programm, Einstellungen)', 'Neuer Startfilm (nach einer Neuinstallation der App)', 'Live-TV: die Vorschau startet hinter dem Programm oder dem Player nicht mehr neu'],
        es: ['Teléfonos Android: un diseño Smartphone pensado para el tacto (Inicio, TV en directo, Películas, Series, Buscar, Guía, Ajustes)', 'Nuevo vídeo de inicio (tras instalar la app de nuevo)', 'TV en directo: la vista previa ya no se reinicia detrás de la guía o del reproductor'],
        fr: ['Téléphones Android : une présentation Smartphone pensée pour le tactile (Accueil, TV en direct, Films, Séries, Recherche, Guide, Paramètres)', 'Nouveau film de démarrage (après une nouvelle installation de l’app)', 'TV en direct : l’aperçu ne redémarre plus derrière le guide ou le lecteur']
      }
    },
    android: {
      version: '0.3.11',
      date: '2026-12-07',
      url: '',
      direct: true,
      notes: {
        en: ['Android phones: a Smartphone layout made for touch (Home, Live TV, Movies, Series, Search, Guide, Settings)', 'New start-up film (after a fresh install of the app)', 'Live TV: the preview no longer restarts behind the guide or the player'],
        nl: ['Android-telefoons: een Smartphone-weergave voor aanraken (Home, Live TV, Films, Series, Zoeken, Gids, Instellingen)', 'Nieuwe startfilm (na een nieuwe installatie van de app)', 'Live TV: het voorbeeld start niet meer opnieuw achter de gids of de speler'],
        de: ['Android-Smartphones: eine Smartphone-Ansicht für Touch (Start, Live-TV, Filme, Serien, Suche, Programm, Einstellungen)', 'Neuer Startfilm (nach einer Neuinstallation der App)', 'Live-TV: die Vorschau startet hinter dem Programm oder dem Player nicht mehr neu'],
        es: ['Teléfonos Android: un diseño Smartphone pensado para el tacto (Inicio, TV en directo, Películas, Series, Buscar, Guía, Ajustes)', 'Nuevo vídeo de inicio (tras instalar la app de nuevo)', 'TV en directo: la vista previa ya no se reinicia detrás de la guía o del reproductor'],
        fr: ['Téléphones Android : une présentation Smartphone pensée pour le tactile (Accueil, TV en direct, Films, Séries, Recherche, Guide, Paramètres)', 'Nouveau film de démarrage (après une nouvelle installation de l’app)', 'TV en direct : l’aperçu ne redémarre plus derrière le guide ou le lecteur']
      }
    },
    lg: null,
    titan: null
  }
};
