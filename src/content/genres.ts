// Genre icons on the movie / series page (owner, 2026-12-02). Reads the provider's genre text
// ("Action, Thriller", "Komedie / Drama") and recognises the genres it names in EN, NL, FR, DE and ES.
// The provider's own word is what is shown; only the icon is added. Unknown words stay plain text and
// nothing is guessed. (The search planner's GENRE_WORDS is a separate, closed list for category names.)
import type { IntentGenre } from './search-intent.ts';
import { searchKey } from './search-text.ts';

export type IconGenre = Exclude<IntentGenre, 'kids' | 'sport' | 'news'>;

export interface GenreSplit {
  /** Recognised genres in the provider's order, at most MAX_GENRES, each once. */
  known: Array<{ id: IconGenre; word: string }>;
  /** The words without an icon (unknown, or beyond the limit), in the provider's order. */
  rest: string[];
}

export const MAX_GENRES = 3;

/** Genre → icon name (components/brand.ts). */
export const GENRE_ICON: Record<IconGenre, string> = {
  action: 'gAction', adventure: 'gAdventure', animation: 'gAnimation', comedy: 'gComedy', crime: 'gCrime',
  documentary: 'gDocumentary', drama: 'gDrama', family: 'gFamily', fantasy: 'gFantasy', history: 'gHistory',
  horror: 'gHorror', music: 'gMusic', mystery: 'gMystery', romance: 'gRomance', scifi: 'gScifi',
  thriller: 'gThriller', war: 'gWar', western: 'gWestern'
};

// Whole genre names in comparison form (searchKey: lower case, no accents).
const WORDS: Record<IconGenre, string[]> = {
  action: ['action', 'actie', 'accion'],
  adventure: ['adventure', 'avontuur', 'aventure', 'abenteuer', 'aventura'],
  animation: ['animation', 'animatie', 'animacion', 'anime'],
  comedy: ['comedy', 'komedie', 'comedie', 'komodie', 'comedia'],
  crime: ['crime', 'misdaad', 'krimi', 'crimen', 'policier'],
  documentary: ['documentary', 'documentaire', 'dokumentarfilm', 'documental'],
  drama: ['drama', 'drame'],
  family: ['family', 'familie', 'familial', 'familiar', 'famille', 'familia'],
  fantasy: ['fantasy', 'fantasie', 'fantastique', 'fantasia'],
  history: ['history', 'historical', 'geschiedenis', 'historisch', 'histoire', 'historique', 'historie', 'historia'],
  horror: ['horror', 'horreur', 'terror'],
  music: ['music', 'musical', 'muziek', 'musique', 'musik', 'musica'],
  mystery: ['mystery', 'mysterie', 'mystere', 'misterio'],
  romance: ['romance', 'romantic', 'romantiek', 'romantisch', 'liebesfilm'],
  scifi: ['science fiction', 'science-fiction', 'sciencefiction', 'sci-fi', 'scifi', 'ciencia ficcion'],
  thriller: ['thriller', 'suspense'],
  war: ['war', 'oorlog', 'guerre', 'kriegsfilm', 'krieg', 'guerra', 'belica'],
  western: ['western']
};

const BY_WORD: Record<string, IconGenre> = {};
for (const g in WORDS) {
  if (!Object.prototype.hasOwnProperty.call(WORDS, g)) { continue; }
  const list = WORDS[g as IconGenre];
  for (let i = 0; i < list.length; i++) { BY_WORD[list[i]] = g as IconGenre; }
}

export function genresOf(text: string): GenreSplit {
  const out: GenreSplit = { known: [], rest: [] };
  const seen: Record<string, boolean> = {};
  const parts = String(text || '').split(/[,\/|;&]+/);
  for (let i = 0; i < parts.length; i++) {
    const word = parts[i].replace(/\s+/g, ' ').replace(/^ | $/g, '');
    if (!word) { continue; }
    const key = searchKey(word);
    const id = Object.prototype.hasOwnProperty.call(BY_WORD, key) ? BY_WORD[key] : null;
    const once = id || key;
    if (seen[once] === true) { continue; }
    seen[once] = true;
    if (id && out.known.length < MAX_GENRES) { out.known.push({ id: id, word: word }); } else { out.rest.push(word); }
  }
  return out;
}
