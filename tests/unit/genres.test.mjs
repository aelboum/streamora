// Genre icons on the movie / series page (2026-12-02): recognised words in five languages, the
// provider's own word kept, at most three, nothing guessed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { genresOf, GENRE_ICON, MAX_GENRES } from '../../src/content/genres.ts';
import { iconNames } from '../../src/components/brand.ts';

const ids = (t) => genresOf(t).known.map((g) => g.id);

test('genres: names in EN, NL, FR, DE and ES, any separator, accents and case ignored', () => {
  assert.deepEqual(ids('Action, Thriller'), ['action', 'thriller']);
  assert.deepEqual(ids('Actie / Misdaad | Oorlog'), ['action', 'crime', 'war']);
  assert.deepEqual(ids('Comédie;Mystère;Guerre'), ['comedy', 'mystery', 'war']);
  assert.deepEqual(ids('Komödie, Abenteuer, Krimi'), ['comedy', 'adventure', 'crime']);
  assert.deepEqual(ids('Acción, Ciencia ficción, Animación'), ['action', 'scifi', 'animation']);
  assert.deepEqual(ids('SCI-FI & FANTASY'), ['scifi', 'fantasy']);
  assert.deepEqual(genresOf('Comédie').known, [{ id: 'comedy', word: 'Comédie' }], 'the provider word is shown');
});

test('genres: unknown words stay text; each genre once; at most three; empty text', () => {
  assert.deepEqual(genresOf('War & Politics'), { known: [{ id: 'war', word: 'War' }], rest: ['Politics'] });
  assert.deepEqual(genresOf('Drama, Drame, Drama'), { known: [{ id: 'drama', word: 'Drama' }], rest: [] });
  const many = genresOf('Action, Drama, Horror, Western, Reality');
  assert.equal(many.known.length, MAX_GENRES);
  assert.deepEqual(many.rest, ['Western', 'Reality']);
  assert.deepEqual(genresOf('Superdrama, دراما').known, [], 'whole words only, nothing guessed');
  assert.deepEqual(genresOf('constructor, toString'), { known: [], rest: ['constructor', 'toString'] });
  for (const e of ['', ' , ', undefined, null]) { assert.deepEqual(genresOf(e), { known: [], rest: [] }); }
});

test('genres: every genre has its own icon in the bundled set', () => {
  const have = iconNames();
  const used = Object.values(GENRE_ICON);
  assert.equal(new Set(used).size, used.length);
  for (const n of used) { assert.ok(have.includes(n), n); }
});
