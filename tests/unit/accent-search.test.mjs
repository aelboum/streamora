// Accent-insensitive search (2026-11-29): one comparison form (search-text.ts searchKey) for the
// channel search (Live TV, main Search), the movie / series name search (Movies, Series, main
// Search) and "Find a category". Displayed and stored titles are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchKey, hasNonAscii } from '../../src/content/search-text.ts';
import { createChannelIndex } from '../../src/content/channel-index.ts';
import { createVodPageWriter, createVodView } from '../../src/content/vod-pages.ts';
import { createCatalogueStore } from '../../src/storage/catalogue-store.ts';
import { createMemoryFileStore, createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createLogger } from '../../src/utils/log.ts';
import { matchCategories } from '../../src/screens/find-category-sheet.ts';
import { createSearchScreen } from '../../src/screens/search-screen.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';

const flush = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 30) { for (let i = 0; i < n; i++) await flush(); }

test('searchKey: lower case without Latin accents; other scripts and ASCII unchanged', () => {
  assert.equal(searchKey('Amélie'), 'amelie');
  assert.equal(searchKey('Café'), 'cafe');
  assert.equal(searchKey('München'), 'munchen');
  assert.equal(searchKey('AMÉLIE'), 'amelie', 'upper-case accents');
  assert.equal(searchKey('CAFÉ Society'), 'cafe society');
  assert.equal(searchKey('Café'), 'cafe', 'decomposed accent (e + combining acute), no String.normalize needed');
  assert.equal(searchKey('éèêë áàâä íóúü ñ ç'), 'eeee aaaa iouu n c');
  assert.equal(searchKey('Straße'), 'strasse');
  assert.equal(searchKey('Çağan'), 'cagan', 'Turkish ğ');
  assert.equal(searchKey('Œuvre'), 'oeuvre');
  assert.equal(searchKey('فيلم عربي'), 'فيلم عربي', 'Arabic untouched');
  assert.equal(searchKey('Amélie ✨ 🇫🇷'), 'amelie ✨ 🇫🇷', 'symbols and emoji kept');
  assert.equal(searchKey('The Long Night (2019)'), 'the long night (2019)');
  assert.equal(hasNonAscii('abc'), false);
  assert.equal(hasNonAscii('abç'), true);
});

test('channel search (Live TV / main Search): accent- and case-insensitive both ways; partial, exact and number unchanged', () => {
  const names = ['Café TV', 'MÜNCHEN EINS', 'TELE MAROC', 'Télé Maroc HD', 'Arte', 'Sport 1'];
  const idx = createChannelIndex({
    categories: [{ id: 'k', name: 'All', section: 'live', count: names.length, adult: false }],
    channels: names.map((n, i) => ({ id: 'c' + i, num: 101 + i, name: n, categoryId: 'k', adult: false, streamRef: { kind: 'url', url: 'http://x/' + i } }))
  });
  const find = (q) => idx.search(q, 50).map((i) => idx.channels[i].name);
  assert.deepEqual(find('cafe'), ['Café TV']);
  assert.deepEqual(find('CAFE'), ['Café TV']);
  assert.deepEqual(find('café'), ['Café TV']);
  assert.deepEqual(find('munchen'), ['MÜNCHEN EINS']);
  assert.deepEqual(find('München'), ['MÜNCHEN EINS']);
  assert.deepEqual(find('télé'), ['TELE MAROC', 'Télé Maroc HD'], 'accented query finds the unaccented name too');
  assert.deepEqual(find('unch'), ['MÜNCHEN EINS'], 'partial match');
  assert.deepEqual(find('Arte'), ['Arte'], 'exact match unchanged');
  assert.deepEqual(find('10'), ['Café TV', 'MÜNCHEN EINS', 'TELE MAROC', 'Télé Maroc HD', 'Arte', 'Sport 1'], 'channel number prefix unchanged');
  assert.equal(idx.channels[0].name, 'Café TV', 'stored names unchanged');
});

async function movieView(titles) {
  const store = createCatalogueStore(createMemoryFileStore(), { budgetChars: 50000000, maxChars: 100000000 }, () => 1, createLogger(50));
  const w = createVodPageWriter(store, 'p1', 'movie', 'g1');
  const c = w.addCategory('1', 'Comédie', false);
  titles.forEach((n, i) => w.addItem(c, { id: 'm' + i, name: n, image: '', year: 2000 + i, rating: null, ext: 'mkv', genre: '', adult: false }));
  const idx = await w.finish();
  return createVodView(store, 'p1', idx);
}

test('movie / series name search (Movies, Series, main Search): folded both ways; prefix first; titles unchanged', async () => {
  const view = await movieView(['Amélie', 'Amelia', 'Café Society', 'Cafe Express', 'München', 'Le Café', 'The Long Night']);
  const find = async (q) => {
    const pos = await view.search(q, 40).result;
    await view.ensure(pos);
    return pos.map((p) => view.item(p).name);
  };
  assert.deepEqual(await find('amelie'), ['Amélie']);
  assert.deepEqual(await find('AMELIE'), ['Amélie']);
  assert.deepEqual(await find('Amélie'), ['Amélie']);
  assert.deepEqual(await find('cafe'), ['Café Society', 'Cafe Express', 'Le Café'], 'prefix matches first, then contains');
  assert.deepEqual(await find('café'), ['Café Society', 'Cafe Express', 'Le Café'], 'accented query finds the unaccented title');
  assert.deepEqual(await find('munchen'), ['München']);
  assert.deepEqual(await find('meli'), ['Amélie', 'Amelia'], 'partial match');
  assert.deepEqual(await find('the long night'), ['The Long Night'], 'plain ASCII search unchanged');
  assert.deepEqual(await find('zzz'), []);
});

test('Find a category: accent-insensitive', () => {
  const names = ['Action', 'Comédie – Français', 'Drama', 'COMEDIE [FR]'];
  assert.deepEqual(matchCategories(names, 'comedie'), [1, 3]);
  assert.deepEqual(matchCategories(names, 'Comédie'), [1, 3]);
  assert.deepEqual(matchCategories(names, ''), [0, 1, 2, 3]);
});

test('main Search: "amelie" and "cafe" find accented titles and channels; shown as stored', async () => {
  const doc = createFakeDocument();
  const t = createTranslator('en');
  const kv = createKeyValueStore(createMemoryLocalStore(), createLogger(50));
  const channels = ['Café TV', 'News'].map((n, i) => ({ id: 'c' + i, num: i + 1, name: n, categoryId: 'k', adult: false, streamRef: { kind: 'url', url: 'http://x/' + i } }));
  const playlists = {
    activeId: () => 'p1', get: () => ({ id: 'p1', name: 'Provider', kind: 'xtream' }), list: () => [{ id: 'p1', name: 'Provider', kind: 'xtream' }],
    loadLive: () => Promise.resolve({ status: 'ok', catalogue: { categories: [], channels }, meta: {}, ms: 1 })
  };
  const movies = await movieView(['Amélie', 'Café Society', 'Other']);
  const series = await movieView(['Bébé & Co']);
  const vod = { supported: () => true, state: () => ({ at: 1 }), load: (_p, sec) => Promise.resolve({ status: 'ok', view: sec === 'movie' ? movies : series, ms: 1 }) };
  let textOpts = null;
  const screen = createSearchScreen({ doc, t, playlists, vod, kv, openText: (_n, o) => { textOpts = o; } }, { isRegistered: () => true, push: () => true, resetTo: () => true, stack: () => ['search'] });
  const root = doc.createElement('div');
  screen.mount({ element: root, show() {}, hide() {}, remove() {} });
  const labels = () => root.findAll('ss-srch__row').map((r) => r.findAll('ss-srch__label')[0].textContent);
  const titles = (i) => root.findAll('ss-srch__row')[i].findAll('ss-srch__title').map((x) => x.textContent);
  screen.onKey({ key: 'up', repeat: false, heldMs: 0, code: 38 });
  screen.onKey({ key: 'ok', repeat: false, heldMs: 0, code: 13 });
  textOpts.onDone('amelie');
  await settle();
  assert.deepEqual(labels(), ['Movies · 1']);
  assert.deepEqual(titles(0), ['Amélie'], 'title shown with its accent');
  screen.onKey({ key: 'up', repeat: false, heldMs: 0, code: 38 });
  screen.onKey({ key: 'ok', repeat: false, heldMs: 0, code: 13 });
  textOpts.onDone('CAFE');
  await settle();
  assert.deepEqual(labels(), ['Channels · 1', 'Movies · 1']);
  assert.deepEqual(titles(0), ['Café TV']);
  assert.deepEqual(titles(1), ['Café Society']);
  screen.onKey({ key: 'up', repeat: false, heldMs: 0, code: 38 });
  screen.onKey({ key: 'up', repeat: false, heldMs: 0, code: 38 });
  screen.onKey({ key: 'ok', repeat: false, heldMs: 0, code: 13 });
  textOpts.onDone('bebe');
  await settle();
  assert.deepEqual(labels(), ['Series · 1']);
  assert.deepEqual(titles(0), ['Bébé & Co']);
});
