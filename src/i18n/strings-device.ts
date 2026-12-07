// Strings of the Android device choice and phone layout (multi-device Android). Kept out of
// strings.ts so the Samsung bundle, which swaps app/device-features for a stub, does not carry them.
import type { Translate } from './strings.ts';

export const DEVICE_STRINGS: Record<string, Record<string, string>> = {
  en: {
    "devsel.title": "How will you use EliteStream?",
    "devsel.tv": "TV",
    "devsel.tv1": "Android TV, Google TV and TV boxes",
    "devsel.tv2": "Remote-control navigation",
    "devsel.tv3": "Large text and posters, landscape",
    "devsel.phone": "Smartphone",
    "devsel.phone1": "Android smartphones",
    "devsel.phone2": "Touchscreen navigation",
    "devsel.phone3": "Portrait and landscape layouts",
    "devsel.recommended": "Recommended for this device",
    "devsel.use": "Use {name}",
    "devsel.later": "You can change this later in Settings, Theme & appearance.",
    "set.device": "Device layout",
    "devlayout.tv": "TV (remote control)",
    "devlayout.phone": "Smartphone (touch)",
    "phone.showMore": "Show {n} more",
    "phone.details": "Details"
  },
  nl: {
    "devsel.title": "Hoe ga je EliteStream gebruiken?",
    "devsel.tv": "Tv",
    "devsel.tv1": "Android TV, Google TV en tv-boxen",
    "devsel.tv2": "Bediening met de afstandsbediening",
    "devsel.tv3": "Grote tekst en posters, liggend",
    "devsel.phone": "Smartphone",
    "devsel.phone1": "Android-smartphones",
    "devsel.phone2": "Bediening met aanraken",
    "devsel.phone3": "Staand en liggend",
    "devsel.recommended": "Aanbevolen voor dit apparaat",
    "devsel.use": "{name} gebruiken",
    "devsel.later": "Je kunt dit later wijzigen in Instellingen, Thema & weergave.",
    "set.device": "Apparaatindeling",
    "devlayout.tv": "Tv (afstandsbediening)",
    "devlayout.phone": "Smartphone (aanraken)",
    "phone.showMore": "Nog {n} tonen",
    "phone.details": "Details"
  },
  fr: {
    "devsel.title": "Comment allez-vous utiliser EliteStream ?",
    "devsel.tv": "TV",
    "devsel.tv1": "Android TV, Google TV et box TV",
    "devsel.tv2": "Navigation à la télécommande",
    "devsel.tv3": "Grand texte et grandes affiches, paysage",
    "devsel.phone": "Smartphone",
    "devsel.phone1": "Smartphones Android",
    "devsel.phone2": "Navigation tactile",
    "devsel.phone3": "Portrait et paysage",
    "devsel.recommended": "Recommandé pour cet appareil",
    "devsel.use": "Utiliser {name}",
    "devsel.later": "Vous pourrez le modifier dans Paramètres, Thème et apparence.",
    "set.device": "Disposition de l'appareil",
    "devlayout.tv": "TV (télécommande)",
    "devlayout.phone": "Smartphone (tactile)",
    "phone.showMore": "Afficher {n} de plus",
    "phone.details": "Détails"
  },
  es: {
    "devsel.title": "¿Cómo vas a usar EliteStream?",
    "devsel.tv": "TV",
    "devsel.tv1": "Android TV, Google TV y TV boxes",
    "devsel.tv2": "Navegación con el mando",
    "devsel.tv3": "Texto y pósteres grandes, horizontal",
    "devsel.phone": "Smartphone",
    "devsel.phone1": "Smartphones Android",
    "devsel.phone2": "Navegación táctil",
    "devsel.phone3": "Vertical y horizontal",
    "devsel.recommended": "Recomendado para este dispositivo",
    "devsel.use": "Usar {name}",
    "devsel.later": "Puedes cambiarlo más tarde en Ajustes, Tema y apariencia.",
    "set.device": "Diseño del dispositivo",
    "devlayout.tv": "TV (mando a distancia)",
    "devlayout.phone": "Smartphone (táctil)",
    "phone.showMore": "Mostrar {n} más",
    "phone.details": "Detalles"
  },
  de: {
    "devsel.title": "Wie möchtest du EliteStream nutzen?",
    "devsel.tv": "TV",
    "devsel.tv1": "Android TV, Google TV und TV-Boxen",
    "devsel.tv2": "Bedienung mit der Fernbedienung",
    "devsel.tv3": "Große Schrift und Poster, Querformat",
    "devsel.phone": "Smartphone",
    "devsel.phone1": "Android-Smartphones",
    "devsel.phone2": "Bedienung per Touchscreen",
    "devsel.phone3": "Hoch- und Querformat",
    "devsel.recommended": "Für dieses Gerät empfohlen",
    "devsel.use": "{name} verwenden",
    "devsel.later": "Du kannst das später unter Einstellungen, Design & Darstellung ändern.",
    "set.device": "Geräte-Layout",
    "devlayout.tv": "TV (Fernbedienung)",
    "devlayout.phone": "Smartphone (Touch)",
    "phone.showMore": "{n} weitere anzeigen",
    "phone.details": "Details"
  }
};

/** Device strings in the current language (English when missing); every other key goes to base. */
export function deviceTranslator(lang: () => string, base: Translate): Translate {
  return function (key, params) {
    const table = DEVICE_STRINGS[lang()] || DEVICE_STRINGS.en;
    const has = Object.prototype.hasOwnProperty;
    if (!has.call(DEVICE_STRINGS.en, key)) { return base(key, params); }
    let s = has.call(table, key) ? table[key] : DEVICE_STRINGS.en[key];
    if (params) {
      for (const k in params) {
        if (has.call(params, k)) { s = s.split('{' + k + '}').join(String(params[k])); }
      }
    }
    return s;
  };
}
