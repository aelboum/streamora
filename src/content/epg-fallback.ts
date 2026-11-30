// C8-C3: fallback name keys for channels that the normal matching (epg-index.ts) leaves without a
// guide. Used ONLY after the normal choice has failed for a channel, so an existing match is never
// replaced. Measured on the census (scripts/epg-coverage-eval.mjs, docs C8-C3 report):
//   - accents: the guides write "Chérie 25", "France 3 - Côte d'Azur", "Télé Maroc"; playlists write
//     "CHERIE 25", "F3 COTE D'AZUR", "TELE MAROC". normaliseName keeps accents, so these never met.
//   - reviewed spellings: whole-name rewrites checked one by one against the guide's channel list
//     (France 3 regional abbreviations, word order, provider typos). No partial or fuzzy matching.
// Tizen 3.0: no String.prototype.normalize (not relied on); accents are folded with a table.
// No import from epg-index.ts (no import cycle): the caller passes nameVariants(n).

const FOLD: Record<string, string> = {
  'à': 'a', 'á': 'a', 'â': 'a', 'ã': 'a', 'ä': 'a', 'å': 'a', 'ā': 'a', 'ă': 'a', 'ą': 'a',
  'ç': 'c', 'ć': 'c', 'č': 'c', 'ď': 'd', 'đ': 'd',
  'è': 'e', 'é': 'e', 'ê': 'e', 'ë': 'e', 'ē': 'e', 'ė': 'e', 'ę': 'e', 'ě': 'e',
  'ì': 'i', 'í': 'i', 'î': 'i', 'ï': 'i', 'ī': 'i', 'į': 'i', 'ı': 'i',
  'ñ': 'n', 'ń': 'n', 'ň': 'n',
  'ò': 'o', 'ó': 'o', 'ô': 'o', 'õ': 'o', 'ö': 'o', 'ø': 'o', 'ō': 'o', 'ő': 'o',
  'ŕ': 'r', 'ř': 'r', 'ś': 's', 'š': 's', 'ş': 's', 'ș': 's', 'ť': 't', 'ţ': 't', 'ț': 't',
  'ù': 'u', 'ú': 'u', 'û': 'u', 'ü': 'u', 'ū': 'u', 'ů': 'u', 'ű': 'u',
  'ý': 'y', 'ÿ': 'y', 'ź': 'z', 'ż': 'z', 'ž': 'z', 'ł': 'l',
  'œ': 'oe', 'æ': 'ae', 'ß': 'ss'
};

/** A normalised name (lower case, see normaliseName) with Latin accents removed. */
export function foldAccents(n: string): string {
  let out = '';
  for (let i = 0; i < n.length; i++) {
    const ch = n.charAt(i);
    out += Object.prototype.hasOwnProperty.call(FOLD, ch) ? FOLD[ch] : ch;
  }
  return out;
}

/**
 * Reviewed whole-name rewrites (folded normalised playlist name → folded normalised guide name).
 * Each one was checked against the guide channel list (FR1 / AE1, 2026-11-28). Anything not
 * certain was left out (e.g. "ARRYADIA 1/2/3", "IDF 1", "RMC TALK SPORT": no certain counterpart).
 */
const FALLBACK_ALIASES: Record<string, string> = {
  france3bnormandie: 'france3bassenormandie',
  france3hnormandie: 'france3hautenormandie',
  france3champardenne: 'france3champagneardenne',
  france3languedocrou: 'france3languedoc',
  france3poitouchar: 'france3poitoucharentes',
  france3provalpes: 'france3provencealpes',
  france3nordpdc: 'france3nordpasdecalais',
  france3parisidf: 'france3parisiledefrance',
  france3paysdelaloire: 'france3paysdeloire',
  monacotv: 'tvmonaco',
  bfmlille: 'bfmgrandlille',
  bfmmarseille: 'bfmmarseilleprovence',
  telemoroc: 'telemaroc',
  almaghrabia: 'almaghribia'
};

/** Fallback keys of a normalised playlist name, from its variants (nameVariants(n)): folded, plus the reviewed rewrites. */
export function fallbackKeys(vs: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < vs.length; i++) {
    const f = foldAccents(vs[i]);
    if (f && out.indexOf(f) < 0) { out.push(f); }
    const a = Object.prototype.hasOwnProperty.call(FALLBACK_ALIASES, f) ? FALLBACK_ALIASES[f] : '';
    if (a && out.indexOf(a) < 0) { out.push(a); }
  }
  return out;
}
