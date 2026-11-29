// AI-09-B: local natural-language search parser for the app's five UI languages (en, nl, fr, es, de;
// `Lang` in i18n/strings.ts). Turns "Moroccan comedy films from 2023", "Franse komedies na 2020",
// "films d'action des années 90", "series de crimen desde 2020", "Krimiserien ab 2020" into a
// validated SearchIntent (search-intent.ts). No network, no AI, no catalogue access, no storage.
//
// How it works (deterministic, one pass, bounded):
//   1. the query is cleaned (≤ 200 chars); quoted text ("…", “…”, «…») is kept as title words;
//   2. tokens (≤ 30) are lower-cased and accent-folded (epg-fallback foldAccents: a table, no
//      String.normalize on Tizen 3.0); "l'année" → "l" + "annee"; hyphens ignored for lookups;
//   3. two-word phrases first ("science fiction", "ce soir", "heute abend"), then single words, then
//      compounds ("actiefilms", "Kriegsfilm" → genre + type);
//   4. years: "2023", "after/na/après/después/nach 2020", "since/sinds/depuis/desde/seit 2020",
//      "before/voor/avant/antes/vor 2000", "between/tussen/entre/zwischen X and Y", decades
//      ("90s", "jaren 90", "années 90", "años 90", "90er"), "this year" / "last year";
//   5. rating: "rating 7", "rated above 7.5", "note 8", "8+", "7/10";
//   6. people: "with/met/avec/con/mit/starring Tom Cruise" → people (as typed, max 3 words);
//   7. everything else becomes title words. Filler words ("show me", "the", "de", "die") are removed
//      ONLY when the query also has a real search word (type, genre, country, year …). A query without
//      one is a title search, so "Die Hard", "New Girl" or "The Witcher" stay as typed.
// The draft goes through validateIntent(), the same gate an AI answer will go through (AI-09-D).
import type { Lang } from '../i18n/strings.ts';
import { foldAccents } from './epg-fallback.ts';
import type { IntentGenre, IntentSort, IntentTimeframe, IntentType, SearchIntent } from './search-intent.ts';
import { cleanQuery, emptyIntent, INTENT_LIMITS, validateIntent } from './search-intent.ts';

export const MAX_TOKENS = 30;

type Kind =
  | 'type' | 'genre' | 'country' | 'language' | 'timeframe' | 'guide' | 'sort' | 'filler'
  | 'after' | 'since' | 'before' | 'between' | 'and' | 'decade' | 'thisYear' | 'lastYear' | 'yearWord'
  | 'with' | 'rating' | 'compare';

interface Entry { k: Kind; v?: string }

// ---------------------------------------------------------------- vocabulary (folded, lower case)
const V: Record<string, Entry> = {};
function add(kind: Kind, value: string | undefined, words: string): void {
  const list = words.split(' ');
  for (let i = 0; i < list.length; i++) { if (list[i]) { V[list[i]] = { k: kind, v: value }; } }
}

// Content types.
add('type', 'movie', 'movie movies film films filme filmen pelicula peliculas speelfilm speelfilms kinofilm kinofilme cinema');
add('type', 'series', 'series serie serien reeks reeksen feuilleton feuilletons sitcom sitcoms shows episode episodes aflevering afleveringen episodio episodios folge folgen staffel staffeln seizoen seizoenen saison saisons temporada temporadas telenovela telenovelas');
add('type', 'live', 'channel channels zender zenders kanaal kanalen chaine chaines canal canales sender live direct directo');
// Genres.
add('genre', 'action', 'action actie accion');
add('genre', 'adventure', 'adventure adventures avontuur avonturen aventure aventures aventura aventuras abenteuer');
add('genre', 'animation', 'animation animated animatie anime animado animados animacion cartoon cartoons tekenfilm tekenfilms teken zeichentrick');
add('genre', 'comedy', 'comedy comedies komedie komedies comedie comedies comique comiques comedia comedias komodie komodien humor humour romcom');
add('genre', 'crime', 'crime misdaad policier policiers policiere policieres polar polars crimen policiaco policiaca policiacos policiacas krimi krimis');
add('genre', 'documentary', 'documentary documentaries documentaire documentaires docu docus documental documentales dokumentation dokumentationen doku dokus');
add('genre', 'drama', 'drama dramas drame drames');
add('genre', 'family', 'family familie famille familia familien');
add('genre', 'fantasy', 'fantasy fantasie fantastique fantasia');
add('genre', 'history', 'history historical historisch historische historique historiques historia historico historica geschichte geschichts');
add('genre', 'horror', 'horror horreur terror griezel grusel');
add('genre', 'kids', 'kids children kinderen kinder enfants enfant jeunesse ninos infantil infantiles jeugd');
add('genre', 'music', 'music musical musicals muziek musique musica musik concert concerts');
add('genre', 'mystery', 'mystery mysterie mystere misterio');
add('genre', 'romance', 'romance romances romantic romantiek romantisch romantische romantique romantiques romantica romantico romantik liefdes liebes');
add('genre', 'scifi', 'scifi sciencefiction cienciaficcion');
add('genre', 'sport', 'sport sports deporte deportes football voetbal foot futbol fussball');
add('genre', 'thriller', 'thriller thrillers suspense');
add('genre', 'war', 'war oorlog oorlogs guerre guerra krieg kriegs');
add('genre', 'western', 'western westerns');
add('genre', 'news', 'news nieuws actualites noticias nachrichten');
// Countries (nationality words and country names) and languages.
add('country', 'MA', 'morocco moroccan maroc marocain marocaine marocains marocaines marokko marokkaans marokkaanse marruecos marroqui marroquies marokkanisch marokkanische marokkanischen');
add('country', 'FR', 'france french frans franse frankrijk francais francaise francaises francia frances francesa francesas frankreich franzosisch franzosische franzosischen');
add('country', 'NL', 'netherlands dutch holland nederland nederlands nederlandse neerlandais neerlandaise neerlandaises paysbas holandes holandesa holandesas niederlande niederlandisch niederlandische');
add('country', 'BE', 'belgium belgian belgie belgisch belgische belgique belge belges belgica belga belgas belgien');
add('country', 'DE', 'germany german duitsland duits duitse allemagne allemand allemande allemands allemandes alemania aleman alemana alemanas deutschland deutsch deutsche deutschen');
add('country', 'ES', 'spain spanish spanje spaans spaanse espagne espagnol espagnole espagnols espagnoles espana espanol espanola espanolas spanien spanisch spanische');
add('country', 'IT', 'italy italian italie italiaans italiaanse italien italienne italiennes italia italiano italiana italianas italienisch italienische');
add('country', 'GB', 'uk britain british england engeland britse britannique britanniques royaumeuni britanico britanica britisch britische');
add('country', 'US', 'usa america american amerika amerikaans amerikaanse amerique americain americaine americains americaines estadounidense estadounidenses americano americana americanas amerikanisch amerikanische');
add('country', 'TR', 'turkey turkish turkije turks turkse turquie turc turque turcs turques turquia turco turca turcas turkei turkisch turkische');
add('country', 'IN', 'india indian indiaas indiase inde indien indienne indiens indiennes indio indios indisch indische bollywood');
add('country', 'EG', 'egypt egyptian egypte egyptisch egyptische egyptien egyptienne egyptiens egipto egipcio egipcia egipcias agypten agyptisch agyptische');
add('country', 'DZ', 'algeria algerian algerije algerijns algerijnse algerie algerien algerienne algeriens argelia argelino argelina argelinas algerisch algerische');
add('country', 'TN', 'tunisia tunisian tunesie tunesisch tunesische tunisie tunisien tunisienne tunisiens tunez tunecino tunecina tunecinas tunesien');
add('language', 'ar', 'arabic arabisch arabische arabe arabes');
add('language', 'en', 'english engels engelse anglais anglaise anglaises ingles inglesa inglesas englisch englische englischen');
add('language', 'hi', 'hindi');
// Guide, times.
add('timeframe', 'now', 'now nu maintenant ahora jetzt');
add('timeframe', 'tonight', 'tonight vanavond');
add('timeframe', 'tomorrow', 'tomorrow morgen demain manana');
add('guide', undefined, 'guide gids tvgids programme programmes programma programa programacion programm epg');
// Sorting (weak: never on their own).
add('sort', 'newest', 'latest newest new recent nieuwste nieuwe nieuw recente laatste dernier derniere derniers dernieres nouveau nouvelle nouveaux nouvelles recents recentes ultimo ultima ultimos ultimas nuevo nueva nuevos nuevas reciente recientes neueste neuesten neuen neue neu aktuelle');
add('sort', 'rating', 'best top beste meilleur meilleure meilleurs meilleures mejor mejores besten');
// Years.
add('after', undefined, 'after na apres despues nach');
add('since', undefined, 'since sinds vanaf depuis desde seit ab');
add('before', undefined, 'before voor avant antes vor');
add('between', undefined, 'between tussen entre zwischen');
add('and', undefined, 'and en et y und');
add('decade', undefined, 'jaren annees anos decade decennie decada');
add('yearWord', undefined, 'year years jaar annee ano jahr jahre jahren');
// People, rating.
add('with', undefined, 'with starring featuring met avec con mit');
add('rating', undefined, 'rating rated score imdb stars note notes nota puntuacion valoracion beoordeling cijfer sterren bewertung wertung sterne');
add('compare', undefined, 'above over more than least boven hoger dan meer minstens superieure superieur dessus mas mayor menos uber mehr als mindestens hoher');
// Filler (removed only next to real search words).
add('filler', undefined, [
  'show me find search for i want to watch the a an of some please give list all any released from in on is are what which that whats',
  'toon laat zien zoek mij ik wil kijken de het een van uit alle graag geef die dat zijn wat er op welke',
  'montre montrez moi cherche trouve je veux regarder le la les un une des du d l dans tous toutes sortis sorti sorties qui sont est estce quoi qu il ce',
  'muestrame muestra busca buscar encuentra quiero ver el los las unos unas del todos todas que es son hay estrenadas estrenados',
  'zeig zeige mir suche finde will mochte sehen der das den dem ein eine einen aus im bitte was lauft gibt erschienen',
  'pour par sur para por fur',
  // AI-09-C1: "what is on" verbs and TV words of guide questions ("que ponen mañana", "was kommt
  // morgen", "qu'est-ce qui passe ce soir", "what's on"). Filler, so only dropped next to a
  // timeframe or another strong word; a plain title search keeps them.
  'playing showing airing s tele television televisie fernsehen',
  'komt draait passe passent ponen echan emiten kommt kommen laufen'
].join(' '));
// 'with'/'after'/'and'… stay as defined above (the filler list does not override them):
add('with', undefined, 'with met avec con mit');
add('and', undefined, 'and en et y und');
add('after', undefined, 'na');
add('before', undefined, 'voor');

const PHRASES: Record<string, Entry> = {
  'science fiction': { k: 'genre', v: 'scifi' }, 'ciencia ficcion': { k: 'genre', v: 'scifi' }, 'sci fi': { k: 'genre', v: 'scifi' },
  'dessin anime': { k: 'genre', v: 'animation' }, 'dessins animes': { k: 'genre', v: 'animation' },
  'ce soir': { k: 'timeframe', v: 'tonight' }, 'esta noche': { k: 'timeframe', v: 'tonight' }, 'heute abend': { k: 'timeframe', v: 'tonight' },
  'right now': { k: 'timeframe', v: 'now' },
  'on tv': { k: 'guide' }, 'op tv': { k: 'guide' }, 'a la tele': { k: 'guide' }, 'en la tele': { k: 'guide' }, 'im fernsehen': { k: 'guide' },
  'tv show': { k: 'type', v: 'series' }, 'tv shows': { k: 'type', v: 'series' }, 'tv series': { k: 'type', v: 'series' },
  'pays bas': { k: 'country', v: 'NL' }, 'royaume uni': { k: 'country', v: 'GB' }, 'reino unido': { k: 'country', v: 'GB' },
  'estados unidos': { k: 'country', v: 'US' }, 'etats unis': { k: 'country', v: 'US' }, 'paises bajos': { k: 'country', v: 'NL' },
  'top rated': { k: 'sort', v: 'rating' }, 'best rated': { k: 'sort', v: 'rating' }, 'mieux notes': { k: 'sort', v: 'rating' },
  'this year': { k: 'thisYear' }, 'dit jaar': { k: 'thisYear' }, 'cette annee': { k: 'thisYear' }, 'este ano': { k: 'thisYear' }, 'dieses jahr': { k: 'thisYear' },
  'last year': { k: 'lastYear' }, 'vorig jaar': { k: 'lastYear' }, 'annee derniere': { k: 'lastYear' }, 'ano pasado': { k: 'lastYear' }, 'letztes jahr': { k: 'lastYear' }
};

/** Endings of compound words ("actiefilms", "Kriegsfilm", "misdaadseries"). Longest first. */
const SUFFIXES: Array<[string, IntentType]> = [['filmen', 'movie'], ['films', 'movie'], ['filme', 'movie'], ['film', 'movie'],
  ['reeksen', 'series'], ['series', 'series'], ['serien', 'series'], ['serie', 'series'], ['reeks', 'series']];

// A query is "more than a title search" once a strong word is applied: type, genre, country,
// language, timeframe, guide, year, rating or a person (counted in parseSearchQuery).

interface Tok { raw: string; f: string; key: string; used: boolean }

const EDGE = /^[\s"'“”‘’«»()\[\]!?¿¡;:,.]+|[\s"'“”‘’«»()\[\]!?¿¡;:,.]+$/g;
const QUOTED = /["“”«»]([^"“”«»]{1,80})["“”«»]/g;

function fold(s: string): string { return foldAccents(s.toLowerCase()); }

/** Lookup key: folded, hyphens and inner dots removed ("science-fiction" → "sciencefiction"). */
function keyOf(f: string): string { return f.replace(/[\-.]/g, ''); }

function tokenize(text: string, out: Tok[]): void {
  const parts = text.split(/\s+/);
  for (let i = 0; i < parts.length && out.length < MAX_TOKENS; i++) {
    let p = parts[i].replace(EDGE, '');
    if (!p) { continue; }
    p = p.replace(/(\d)['’]s$/i, '$1s'); // "90's" → "90s" (numbers only; "Ocean's" is split below)
    // Letters joined by an apostrophe are two words ("l'année", "qu'est"); numbers are not split.
    const pieces = /\d/.test(p) ? [p] : p.split(/['’]/);
    for (let j = 0; j < pieces.length && out.length < MAX_TOKENS; j++) {
      const raw = pieces[j].replace(EDGE, '');
      if (!raw) { continue; }
      const f = fold(raw);
      out.push({ raw: raw, f: f, key: keyOf(f), used: false });
    }
  }
}

function fullYear(s: string): number | null {
  return /^(19|20)\d\d$/.test(s) ? parseInt(s, 10) : null;
}

/** "90s", "1990s", "90er" → first year of the decade, else null. */
function decadeOf(s: string): number | null {
  let m = /^((?:19|20)?\d)0s$/.exec(s);
  if (!m) { m = /^(\d)0er$/.exec(s); }
  if (!m) { return null; }
  const d = m[1];
  if (d.length === 3) { return parseInt(d + '0', 10); }
  const n = parseInt(d, 10) * 10;
  return n >= 30 ? 1900 + n : 2000 + n;
}

/** A rating value 0–10: "7", "7.5", "7,5", "8+", "7/10"; `explicit` when it carries + or /10. */
function ratingOf(s: string): { value: number; explicit: boolean } | null {
  const m = /^(\d{1,2})(?:[.,](\d))?(\+|\/10)?$/.exec(s);
  if (!m) { return null; }
  const v = parseInt(m[1], 10) + (m[2] ? parseInt(m[2], 10) / 10 : 0);
  return v >= 0 && v <= 10 ? { value: v, explicit: !!m[3] } : null;
}

export interface ParseOptions {
  /** Current time (ms), for "this year" and the year bounds. */
  now: number;
  /** UI language; reserved for tie-breaks (all five vocabularies are always active). */
  lang?: Lang;
}

/** Parses a free-text query into a validated SearchIntent. Never throws; output is bounded. */
export function parseSearchQuery(query: string, o: ParseOptions): SearchIntent {
  const q = cleanQuery(query);
  if (!q) { return emptyIntent('local', ''); }
  const nowYear = new Date(o.now).getFullYear();

  const quoted: string[] = [];
  const rest = q.replace(QUOTED, function (_m: string, inner: string) { quoted.push(inner); return ' '; });
  const toks: Tok[] = [];
  tokenize(rest, toks);

  let strong = 0;
  let type: IntentType | null = null;
  let typeConflict = false;
  const genres: IntentGenre[] = [];
  const countries: string[] = [];
  const languages: string[] = [];
  let timeframe: IntentTimeframe | null = null;
  let guide = false;
  let sort: IntentSort = 'relevance';
  let yearFrom: number | null = null;
  let yearTo: number | null = null;
  let minRating: number | null = null;
  const people: string[] = [];
  const pushU = function <T>(a: T[], v: T): void { if (a.indexOf(v) < 0) { a.push(v); } };
  const setType = function (t: IntentType): void {
    if (type && type !== t) { typeConflict = true; } else { type = t; }
  };
  const apply = function (e: Entry): boolean {
    switch (e.k) {
      case 'type': setType(e.v as IntentType); return true;
      case 'genre': pushU(genres, e.v as IntentGenre); return true;
      case 'country': pushU(countries, e.v as string); return true;
      case 'language': pushU(languages, e.v as string); return true;
      case 'timeframe': timeframe = e.v as IntentTimeframe; return true;
      case 'guide': guide = true; return true;
      case 'sort': sort = e.v as IntentSort; return false; // weak
      case 'thisYear': yearFrom = nowYear; yearTo = nowYear; return true;
      case 'lastYear': yearFrom = nowYear - 1; yearTo = nowYear - 1; return true;
      default: return false;
    }
  };

  // Pass 1: two-word phrases.
  for (let i = 0; i + 1 < toks.length; i++) {
    const e = PHRASES[toks[i].f + ' ' + toks[i + 1].f] || PHRASES[toks[i].key + ' ' + toks[i + 1].key];
    if (e && !toks[i].used && !toks[i + 1].used) {
      if (apply(e)) { strong++; }
      toks[i].used = true; toks[i + 1].used = true;
    }
  }

  // Pass 2: years, ratings, people, single words, compounds.
  const years: number[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.used) { continue; }
    const prev = i > 0 && !toks[i - 1].used ? V[toks[i - 1].key] : undefined;

    const y = fullYear(t.key);
    if (y !== null) {
      t.used = true; strong++;
      // The word before the year, skipping one filler word ("antes de 2000", "after the 2020").
      let ci = i - 1;
      let ce = prev;
      if (ce && ce.k === 'filler' && i > 1 && !toks[i - 2].used) { ci = i - 2; ce = V[toks[ci].key]; }
      if (ce && ce.k === 'after') { yearFrom = y + 1; toks[ci].used = true; }
      else if (ce && ce.k === 'since') { yearFrom = y; toks[ci].used = true; }
      else if (ce && ce.k === 'before') { yearTo = y - 1; toks[ci].used = true; }
      else if (ce && ce.k === 'decade') { yearFrom = y - (y % 10); yearTo = yearFrom + 9; toks[ci].used = true; }
      else { years.push(y); }
      continue;
    }
    const dec = decadeOf(t.key) !== null ? decadeOf(t.key) : (prev && prev.k === 'decade' && /^\d0$/.test(t.key) ? decadeOf(t.key + 's') : null);
    if (dec !== null) {
      yearFrom = dec; yearTo = dec + 9; t.used = true; strong++;
      if (prev && prev.k === 'decade') { toks[i - 1].used = true; }
      continue;
    }
    const r = ratingOf(t.f);
    // A rating word in the three tokens before ("note supérieure à 7"), or a comparison right before.
    let ratingNear = !!(prev && prev.k === 'compare');
    for (let b = i - 1; b >= 0 && b >= i - 3 && !ratingNear; b--) {
      const e0 = V[toks[b].key];
      if (e0 && e0.k === 'rating') { ratingNear = true; }
    }
    if (r && (r.explicit || ratingNear)) {
      minRating = r.value; t.used = true; strong++;
      for (let b = i - 1; b >= 0 && b >= i - 3; b--) {
        const e = V[toks[b].key];
        if (e && (e.k === 'rating' || e.k === 'compare' || e.k === 'filler')) { toks[b].used = true; } else { break; }
      }
      continue;
    }

    const e = V[t.key];
    if (e && e.k === 'with') {
      // Up to three following name words that are not vocabulary or numbers.
      const name: string[] = [];
      let j = i + 1;
      for (; j < toks.length && name.length < 3; j++) {
        const n = toks[j];
        if (n.used || V[n.key] || /\d/.test(n.key) || !/^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ\-]*$/.test(n.raw)) { break; }
        name.push(n.raw);
      }
      if (name.length) {
        t.used = true;
        for (let k = i + 1; k < j; k++) { toks[k].used = true; }
        pushU(people, name.join(' '));
        strong++;
      }
      continue;
    }
    if (e) {
      if (apply(e)) { t.used = true; strong++; }
      continue;
    }
    // Compound: "<genre|country>(s)?<film|series…>".
    for (let s = 0; s < SUFFIXES.length; s++) {
      const suf = SUFFIXES[s][0];
      if (t.key.length > suf.length + 2 && t.key.substring(t.key.length - suf.length) === suf) {
        let head = t.key.substring(0, t.key.length - suf.length);
        let he = V[head];
        if (!he && head.charAt(head.length - 1) === 's') { head = head.substring(0, head.length - 1); he = V[head]; }
        if (he && (he.k === 'genre' || he.k === 'country' || he.k === 'language')) {
          apply(he); setType(SUFFIXES[s][1]); t.used = true; strong++;
        }
        break;
      }
    }
  }
  // "between X and Y" / two bare years → a range; one bare year → that year.
  if (years.length >= 2) {
    const a = Math.min(years[0], years[1]);
    const b = Math.max(years[0], years[1]);
    yearFrom = a; yearTo = b;
  } else if (years.length === 1 && yearFrom === null && yearTo === null) {
    yearFrom = years[0]; yearTo = years[0];
  } else if (years.length === 1) {
    if (yearFrom !== null && yearTo === null) { yearTo = years[0]; } else if (yearTo !== null && yearFrom === null) { yearFrom = years[0]; }
  }

  // Title words.
  const words: string[] = [];
  for (let i = 0; i < quoted.length; i++) {
    const qt: Tok[] = [];
    tokenize(quoted[i], qt);
    for (let j = 0; j < qt.length; j++) { pushU(words, qt[j].f); }
  }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.used) { continue; }
    if (strong > 0 && V[t.key]) { continue; } // filler / weak words next to real search words
    pushU(words, t.f);
  }
  if (strong === 0 && !quoted.length) {
    // A title search: every word as typed, no sorting from words like "new" or "best".
    sort = 'relevance';
  }

  if (typeConflict) { type = 'any'; }
  if (!type && (timeframe || guide)) { type = 'guide'; }
  const draft = {
    type: type || 'any', genres: genres, countries: countries, languages: languages, yearFrom: yearFrom, yearTo: yearTo,
    minRating: minRating, words: words.slice(0, INTENT_LIMITS.words), people: people, titles: [], timeframe: timeframe, sort: sort, query: q
  };
  const v = validateIntent(draft, 'local', o.now);
  return v.ok ? v.intent : emptyIntent('local', q);
}
