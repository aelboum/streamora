// F/G/B/C: hidden Live TV categories are not loaded (channels and guide), "Hide all" / "Show all",
// several preferred guide countries, and one retry of a guide download that failed at the start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlaylistService } from '../../src/services/playlist-service.ts';
import { createEpgService } from '../../src/services/epg-service.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createCatalogueStore } from '../../src/storage/catalogue-store.ts';
import { createSecretStore } from '../../src/storage/secret-store.ts';
import { createMemoryFileStore, createMemoryKeyStore, createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createHttpClient } from '../../src/api/http-client.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createCategoryPrefsStore, createCategoryEditor } from '../../src/content/category-prefs.ts';
import { createCategoryManager } from '../../src/screens/category-manager.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { decodeLive, filterLive, hiddenSignature } from '../../src/content/catalogue-codec.ts';
import { detectCountries } from '../../src/content/guide-countries.ts';
import { createFakeServer } from '../fakes/fake-http-server.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';

const NOW = Date.UTC(2025, 10, 23, 12, 15);
const f = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').substring(0, 14) + ' +0000';
function xmltv(chans) {
  const p = ['<?xml version="1.0"?><tv>'];
  for (const [id, name] of chans) p.push('<channel id="' + id + '"><display-name>' + name + '</display-name></channel>');
  for (const [id, , title] of chans) p.push('<programme start="' + f(NOW - 3600000) + '" stop="' + f(NOW + 3600000) + '" channel="' + id + '"><title>' + title + '</title></programme>');
  p.push('</tv>');
  return p.join('');
}

const NL = ['NL: RTL 4', 'NL: NPO 1', 'NL: SBS 6', 'NL: Veronica', 'NL: NPO 3', 'NL: RTL 5'];
const UK = ['UK: BBC One', 'UK: BBC Two', 'UK: ITV 1', 'UK: Channel 4', 'UK: Sky News'];
const M3U = '#EXTM3U url-tvg="http://epg.provider.example/guide.xml"\n' +
  NL.map((n) => '#EXTINF:-1 group-title="NL | Algemeen",' + n + '\nhttp://s.example/live/' + encodeURIComponent(n) + '.ts\n').join('') +
  UK.map((n) => '#EXTINF:-1 group-title="UK | General",' + n + '\nhttp://s.example/live/' + encodeURIComponent(n) + '.ts\n').join('');
const GUIDE = xmltv([['rtl4', 'RTL 4', 'RTL Nieuws'], ['npo1', 'NPO 1', 'Journaal'], ['bbc1', 'BBC One', 'News at Six'], ['itv1', 'ITV 1', 'Corrie']]);

function env(opts = {}) {
  const log = createLogger(2000);
  const kv = createKeyValueStore(createMemoryLocalStore(), log);
  let guideFails = opts.guideFails || 0;
  const srv = createFakeServer((url) => {
    if (url.includes('get.php')) return { status: 200, body: M3U };
    if (opts.api && url.includes('player_api.php')) return opts.api;
    if (url === 'http://epg.provider.example/guide.xml') {
      if (guideFails > 0) { guideFails--; return { status: 200, body: 'not a guide at all' }; }
      return { status: 200, body: GUIDE };
    }
    return { status: 404, body: '' };
  });
  const http = createHttpClient({ xhrFactory: srv.factory });
  const base = createCatalogueStore(createMemoryFileStore(), { budgetChars: 5000000, maxChars: 20000000 }, () => NOW, log);
  const reads = { live: 0, livev: 0 };
  const catalogue = Object.assign({}, base, {
    load: (id, section, v) => { if (section === 'live' || section === 'livev') { reads[section]++; } return base.load(id, section, v); }
  });
  const timers = { setTimer: (fn, ms) => setTimeout(fn, ms === 3000 ? 5 : ms), clearTimer: (h) => clearTimeout(h), now: () => NOW };
  const playlists = createPlaylistService({
    kv, catalogue, secrets: createSecretStore(createMemoryKeyStore()), http, now: () => NOW, log, timers, retry: { attempts: 1, delaysMs: [] },
    limits: { requestTimeoutMs: 5000, maxResponseChars: 2000000, maxPlaylistChars: 50000000, idleTimeoutMs: 5000, totalTimeoutMs: 60000 }
  });
  const prefs = createCategoryPrefsStore(kv);
  const limits = { maxChars: 50000000, idleTimeoutMs: 5000, totalTimeoutMs: 60000, pastHours: 2, futureHours: 24, maxPerChannel: 300, maxTotal: 100000, staleMs: 12 * 3600000, defaultOffsetMin: 0, maxGzipBytes: 5000000 };
  const epg = createEpgService({ playlists, catalogue, http, now: () => NOW, timers, log, limits, hiddenOf: (pid) => prefs.get(pid, 'live').hidden });
  return { epg, playlists, prefs, reads, log, srv, catalogue: base };
}

async function imported(e) {
  const p = (await e.playlists.add({ name: 'P', kind: 'm3u', url: 'http://provider.example/get.php?username=demo_user&password=demo_pass' })).playlist;
  await e.playlists.update(p.id, { epgTime: 'auto' }); // the fixture guides state correct +0000 offsets
  e.playlists.setActive(p.id);
  const r = await e.playlists.refresh(p.id).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  const l = await e.playlists.loadLive(p.id);
  const ukId = l.catalogue.categories.find((c) => /UK/.test(c.name)).id;
  const nlId = l.catalogue.categories.find((c) => /NL/.test(c.name)).id;
  e.playlists.releaseLiveCache('test');
  return { id: p.id, ukId, nlId };
}
const names = (l) => l.catalogue.channels.map((c) => c.name);

test('F codec: the view keeps every category with its full count and drops only hidden rows; signature ignores order', () => {
  const p = { v: 1, c: [['a', 'A', 0], ['b', 'B', 0]], p: [], u: [], r: [
    ['1', 1, 'One', 0, -1, '', '', 1, '-1', 'http://x/1', 0, 0, -1, -1],
    ['2', 2, 'Two', 1, -1, '', '', 1, '-1', 'http://x/2', 0, 0, -1, -1],
    ['3', 3, 'Three', 1, -1, '', '', 1, '-1', 'http://x/3', 0, 0, -1, -1]] };
  const v = filterLive(p, ['b'], 'abc');
  assert.equal(v.r.length, 1);
  assert.deepEqual(v.n, [1, 2]);
  assert.equal(v.src, 'abc');
  const cat = decodeLive(v);
  assert.deepEqual(cat.channels.map((c) => c.name), ['One']);
  assert.deepEqual(cat.categories.map((c) => c.count), [1, 2], 'hidden category keeps its count for the manager');
  assert.equal(hiddenSignature([]), '');
  assert.equal(hiddenSignature(['b', 'a']), hiddenSignature(['a', 'b', 'a']));
  assert.notEqual(hiddenSignature(['a']), hiddenSignature(['b']));
});

test('F load: hidden channels are not loaded; after the first open only the visible file is read; showing again reads the full list', async () => {
  const e = env();
  const { id, ukId } = await imported(e);
  e.prefs.set(id, 'live', { order: [], hidden: [ukId] });
  const r0 = { ...e.reads };
  const l1 = await e.playlists.loadLive(id);
  assert.equal(l1.status, 'ok');
  assert.deepEqual(names(l1), NL, 'only the visible (NL) channels');
  assert.equal(l1.catalogue.categories.length, 2, 'every category is still known (manager lists hidden ones)');
  assert.equal(l1.catalogue.categories.find((c) => c.id === ukId).count, UK.length);
  assert.equal(e.reads.live - r0.live, 1, 'the view is made from the full list once');
  assert.ok(e.log.entries().some((x) => x.msg === 'live view made' && x.data.channels === NL.length && x.data.of === NL.length + UK.length));
  e.playlists.releaseLiveCache('restart');
  const r1 = { ...e.reads };
  const l2 = await e.playlists.loadLive(id);
  assert.deepEqual(names(l2), NL);
  assert.equal(e.reads.live - r1.live, 0, 'next start: the full list is not read');
  assert.equal(e.reads.livev - r1.livev, 1);
  // Cache: a different hidden set is other data (never served from the cache).
  e.prefs.set(id, 'live', { order: [], hidden: [] });
  const l3 = await e.playlists.loadLive(id);
  assert.equal(!!l3.cached, false);
  assert.equal(l3.catalogue.channels.length, NL.length + UK.length, 'shown again: all channels');
  e.playlists.releaseLiveCache('end');
});

test('F import: with hidden categories a playlist update writes the visible file at once (next start reads only that)', async () => {
  const e = env();
  const { id, ukId } = await imported(e);
  e.prefs.set(id, 'live', { order: [], hidden: [ukId] });
  const r = await e.playlists.refresh(id).result;
  assert.equal(r.ok, true);
  e.playlists.releaseLiveCache('restart');
  const r0 = { ...e.reads };
  const l = await e.playlists.loadLive(id);
  assert.deepEqual(names(l), NL);
  assert.equal(e.reads.live - r0.live, 0, 'the full list is not read');
  e.playlists.releaseLiveCache('end');
});

test('F guide: built for visible channels only; hiding trims the stored guide without a download; showing again makes it stale', async () => {
  const e = env();
  const { id, ukId, nlId } = await imported(e);
  const all = (await e.playlists.loadLive(id)).catalogue.channels;
  await e.epg.load(id);
  const r = await e.epg.refresh(id, all).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(e.epg.status().channels, 4);
  assert.equal(e.epg.isStale(), false);
  // Hide UK: the guide is trimmed to the NL channels, nothing downloaded.
  e.prefs.set(id, 'live', { order: [], hidden: [ukId] });
  e.playlists.releaseLiveCache('changed');
  const visible = (await e.playlists.loadLive(id)).catalogue.channels;
  const req0 = e.srv.requests.length;
  assert.equal(e.epg.isStale(), false, 'more hidden than at build: still valid');
  assert.equal(await e.epg.syncHidden(id, visible), true);
  assert.equal(e.srv.requests.length, req0, 'no download');
  assert.equal(e.epg.status().channels, 2, 'only the NL guide channels are kept');
  assert.deepEqual([e.epg.status().mapped, e.epg.status().total], [2, NL.length]);
  assert.equal(e.epg.nowNext(visible.find((c) => c.name === 'NL: RTL 4')).now.title, 'RTL Nieuws');
  assert.equal(await e.epg.syncHidden(id, visible), false, 'already trimmed');
  // The trimmed guide is stored: a restart loads it.
  const e2 = createEpgService({ playlists: e.playlists, catalogue: e.catalogue, http: null, now: () => NOW, timers: { setTimer: setTimeout, clearTimer: clearTimeout, now: () => NOW }, log: e.log,
    limits: { maxChars: 1, idleTimeoutMs: 1, totalTimeoutMs: 1, pastHours: 2, futureHours: 24, maxPerChannel: 300, maxTotal: 1000, staleMs: 12 * 3600000, defaultOffsetMin: 0 }, hiddenOf: (pid) => e.prefs.get(pid, 'live').hidden });
  assert.equal((await e2.load(id)).channels, 2);
  // Show UK again (and hide NL): a category hidden at build time is shown → stale (download needed).
  e.prefs.set(id, 'live', { order: [], hidden: [nlId] });
  assert.equal(e.epg.isStale(), true);
  e.playlists.releaseLiveCache('end');
});

test('C guide: a download that failed before any data is tried once more; the reason is logged', async () => {
  const e = env({ guideFails: 1 });
  const { id } = await imported(e);
  const all = (await e.playlists.loadLive(id)).catalogue.channels;
  await e.epg.load(id);
  const r = await e.epg.refresh(id, all).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(e.log.entries().some((x) => x.msg === 'epg source retry' && x.data.code === 'not-xmltv'));
  assert.ok(e.log.entries().some((x) => x.msg === 'epg source' && x.data.ok === true && x.data.retried === true));
  e.playlists.releaseLiveCache('end');
});

test('B countries: several preferred countries (app language, TV language) come first, in order', () => {
  const ch = (name) => ({ id: name, num: 1, name, categoryId: 'c', adult: false, streamRef: { kind: 'url', url: 'http://x/' + encodeURIComponent(name) } });
  const list = [];
  for (let i = 0; i < 400; i++) list.push(ch('US: Channel ' + i));
  for (let i = 0; i < 300; i++) list.push(ch('UK: Channel ' + i));
  for (const c of ['FR', 'DE', 'ES', 'IT', 'PT']) for (let i = 0; i < 100; i++) list.push(ch(c + ': X' + i));
  for (let i = 0; i < 20; i++) list.push(ch('NL: Zender ' + i));
  assert.equal(detectCountries(list, undefined, 'UK').indexOf('NL'), -1, 'English app only: NL has too few channels for the top 6');
  assert.deepEqual(detectCountries(list, undefined, 'UK,NL').slice(0, 2), ['UK', 'NL'], 'TV language NL: the Dutch guide is included');
  assert.equal(detectCountries(list, undefined, 'UK,NL').length, 6);
  assert.deepEqual(detectCountries(list, undefined, ',NL').slice(0, 1), ['NL']);
});

test('G manager: Hide all hides every category, Show all shows them again; each is one saved change', () => {
  const doc = createFakeDocument();
  const t = createTranslator('en');
  const m = createCategoryManager(doc, t);
  const provider = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  m.open({ section: 'Live TV', provider, names: ['A', 'B', 'C'], counts: [1, 2, 3], listed: [0, 1, 2], prefs: { order: [], hidden: ['b'] } });
  m.key('up'); // onto the top row
  assert.equal(m.focused(), -1);
  assert.equal(m.key('right'), null);
  assert.match(m.element.textContent, /OK: hide every category/);
  assert.equal(m.key('ok'), 'changed');
  assert.deepEqual(m.prefs().hidden.slice().sort(), ['a', 'b', 'c']);
  assert.match(m.element.textContent, /Show all/);
  assert.equal(m.key('ok'), 'changed');
  assert.deepEqual(m.prefs().hidden, []);
  assert.match(m.element.textContent, /Hide all/);
  assert.equal(m.key('left'), null);
  assert.equal(m.key('ok'), null, 'Restore defaults with nothing to restore');
  const ed = createCategoryEditor(provider, [0, 1, 2], { order: [], hidden: [] });
  ed.setAll(true);
  assert.equal(ed.hiddenCount(), 3);
  ed.setAll(false);
  assert.equal(ed.isDefault(), true);
});

test('L guide: with few channels shown the panel guide is fetched per channel (no full xmltv.php export)', async () => {
  const log = createLogger(2000);
  const kv = createKeyValueStore(createMemoryLocalStore(), log);
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const sec = (ms) => Math.floor(ms / 1000);
  const listing = (title) => JSON.stringify({ epg_listings: [{ start_timestamp: sec(NOW - 1800000), stop_timestamp: sec(NOW + 1800000), title: b64(title), description: b64('About ' + title) }] });
  const SRV = 'http://provider.example:8080';
  const m3u = '#EXTM3U\n' +
    '#EXTINF:-1 tvg-id="rtl4.nl" group-title="NL",NL: RTL 4\n' + SRV + '/live/demo_user/demo_pass_9f3k/101.ts\n' +
    '#EXTINF:-1 group-title="MA",MA: 2M\n' + SRV + '/live/demo_user/demo_pass_9f3k/102.ts\n' +
    '#EXTINF:-1 group-title="MA",MA: Al Aoula\n' + SRV + '/live/demo_user/demo_pass_9f3k/103.ts\n';
  const asked = [];
  const srv = createFakeServer((url) => {
    if (url.includes('get.php')) return { status: 200, body: m3u };
    if (url.includes('xmltv.php')) { asked.push('xmltv'); return { status: 200, body: '<tv></tv>' }; }
    if (url.includes('get_simple_data_table')) {
      const id = /stream_id=(\d+)/.exec(url)[1];
      asked.push('table:' + id);
      if (id === '101') return { status: 200, body: listing('RTL Nieuws') };
      if (id === '102') return { status: 200, body: listing('Akhbar') };
      return { status: 200, body: JSON.stringify({ epg_listings: [] }) };
    }
    return { status: 404, body: '' };
  });
  const http = createHttpClient({ xhrFactory: srv.factory });
  const catalogue = createCatalogueStore(createMemoryFileStore(), { budgetChars: 5000000, maxChars: 20000000 }, () => NOW, log);
  const timers = { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h), now: () => NOW };
  const playlists = createPlaylistService({
    kv, catalogue, secrets: createSecretStore(createMemoryKeyStore()), http, now: () => NOW, log, timers, retry: { attempts: 1, delaysMs: [] },
    limits: { requestTimeoutMs: 5000, maxResponseChars: 2000000, maxPlaylistChars: 50000000, idleTimeoutMs: 5000, totalTimeoutMs: 60000 }
  });
  const limits = { maxChars: 50000000, idleTimeoutMs: 5000, totalTimeoutMs: 60000, pastHours: 2, futureHours: 24, maxPerChannel: 300, maxTotal: 100000, staleMs: 12 * 3600000, defaultOffsetMin: 0, maxGzipBytes: 5000000 };
  const epg = createEpgService({ playlists, catalogue, http, now: () => NOW, timers, log, limits, perChannel: true });
  const p = (await playlists.add({ name: 'P', kind: 'm3u', url: SRV + '/get.php?username=demo_user&password=demo_pass_9f3k' })).playlist;
  await playlists.update(p.id, { epgTime: 'auto' }); // the fixture guides state correct +0000 offsets
  assert.equal((await playlists.refresh(p.id).result).ok, true);
  const channels = (await playlists.loadLive(p.id)).catalogue.channels;
  assert.equal(channels.every((c) => c.streamRef.kind === 'xtream'), true, 'panel channels');
  await epg.load(p.id);
  const progress = [];
  const r = await epg.refresh(p.id, channels, (c, k, n, of, done, total) => { if (total) progress.push(done + '/' + total); }).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(asked.includes('xmltv'), false, 'the full export is not downloaded');
  assert.deepEqual(asked.filter((a) => a.startsWith('table:')).sort(), ['table:101', 'table:102', 'table:103']);
  const title = (name) => { const nn = epg.nowNext(channels.find((c) => c.name === name)); return nn.now ? nn.now.title : null; };
  assert.equal(title('NL: RTL 4'), 'RTL Nieuws', 'stored under its tvg-id');
  assert.equal(title('MA: 2M'), 'Akhbar', 'no tvg-id: its own guide');
  assert.equal(title('MA: Al Aoula'), null, 'nothing invented');
  assert.deepEqual([epg.status().mapped, epg.status().total], [2, 3]);
  assert.equal(progress[progress.length - 1], '3/3');
  assert.ok(log.entries().some((x) => x.msg === 'epg per-channel' && x.data.withData === 2 && x.data.channels === 3));
});

test('M countries: Moroccan channels count for the French and Emirati guides and may take their schedules', async () => {
  const { createEpgBuilder, epgKeyFor } = await import('../../src/content/epg-index.ts');
  const { channelCountryFn, hasOwnGuide } = await import('../../src/content/guide-countries.ts');
  const ch = (name, epgKey) => ({ id: name, num: 1, name, categoryId: 'c', adult: false, streamRef: { kind: 'url', url: 'http://x/' + encodeURIComponent(name) }, ...(epgKey ? { epgKey } : {}) });
  const list = [];
  for (let i = 0; i < 20; i++) list.push(ch('MA - Zender ' + i));
  for (let i = 0; i < 10; i++) list.push(ch('NL - Zender ' + i));
  assert.deepEqual(detectCountries(list), ['AE', 'FR', 'NL'], 'Moroccan channels: French and Emirati guides');
  assert.equal(hasOwnGuide('ma'), false);
  assert.equal(hasOwnGuide('nl'), true);
  const chans = [ch('MA - ARRYADIA LIVE HD', 'Arryadia.ma'), ch('MA - 2M MAROC'), ch('NL - Comedy Central')];
  const b = createEpgBuilder(chans, NOW - 3600000, NOW + 3600000, 100, 1000, channelCountryFn(), (cc) => !hasOwnGuide(cc));
  b.addChannel('Arryadia.fr', ['Arryadia']);
  b.addChannel('2M.Maroc.fr', ['2M Maroc']);
  b.addChannel('Comedy.Central.us', ['Comedy Central']);
  b.addProgramme('Arryadia.fr', NOW - 600000, NOW + 600000, 'Botola', '');
  b.addProgramme('2M.Maroc.fr', NOW - 600000, NOW + 600000, 'Akhbar', '');
  b.addProgramme('Comedy.Central.us', NOW - 600000, NOW + 600000, 'US show', '');
  const p = b.finish(NOW).payload;
  assert.equal(epgKeyFor(p, chans[0]), 'arryadia.fr', 'MA channel takes the French guide (by its tvg-id name)');
  assert.equal(epgKeyFor(p, chans[1]), '2m.maroc.fr', 'by name');
  assert.equal(epgKeyFor(p, chans[2]), null, 'NL still refuses the US schedule');
});

test('M names: a few Moroccan spellings map to the guide names; whole names only', async () => {
  const { nameVariants, normaliseName } = await import('../../src/content/epg-index.ts');
  const v = (s) => nameVariants(normaliseName(s));
  assert.ok(v('MA - TNT 2M').includes('2m'));
  assert.ok(v('MA - TNT AL OULA FHD').includes('alaoula'));
  assert.ok(v('MA - AL OULA INTER SD').includes('alaoula'));
  assert.ok(v('MA - ARRABIA HD').includes('alrabiaa'));
  assert.ok(v('MA - M24').includes('m24tv'));
  assert.ok(v('MA - MEDI 1 MAGHREB TV HD').includes('medi1tv'));
  assert.ok(v('MA - MEDI 1 TV ARAB HD').includes('medi1tv'));
  assert.ok(v('MA - ARRIADIA TNT HD').includes('arryadia'));
  assert.ok(v('FR - F3 ALPES HD').includes('france3alpes'));
  assert.ok(v('FR - AB3 FHD').includes('ab3channel'));
  assert.deepEqual(v('NL - RTL 4'), ['rtl4'], 'other names unchanged');
  assert.deepEqual(v('MA - ARRYADIA 1 HD'), ['arryadia1'], 'numbered channels are not the main one');
});

test('O-app parsers: Medi 1 TV feed, SNRT page, Chada weekly template (Moroccan time = UTC+1)', async () => {
  const { parseMedi1, parseSnrt, parseChada, medi1Date } = await import('../../src/content/official-guides.ts');
  const m = parseMedi1([
    { id: '1', titre: 'نافذة', resume: '', date: '28/11/2026', heure: '05:15' },
    { id: '2', titre: 'Journal &amp; Sport', resume: 'News', date: '28/11/2026', heure: '06:00' },
    { titre: 'bad', date: 'x', heure: '07:00' }
  ]);
  assert.equal(m.length, 2);
  assert.equal(new Date(m[0].start).toISOString(), '2026-11-28T04:15:00.000Z');
  assert.equal(m[0].end, m[1].start, 'ends where the next starts');
  assert.equal(m[1].end - m[1].start, 3600000, 'last of the day: one hour');
  assert.equal(m[1].title, 'Journal & Sport');
  assert.equal(parseMedi1({}).length, 0);
  const snrt = '<div class="row grille-line 20261128  d-none"><div class="grille-time">\n07H00\n</div><h2 class="program-title-sm">\nالقرآن الكريم\n</h2></div>' +
    '<div class="row grille-line 20261128  d-none"><div class="grille-time">08H30</div><h2 class="program-title-sm">Info</h2></div>';
  const s = parseSnrt(snrt);
  assert.deepEqual(s.map((p) => [new Date(p.start).toISOString(), p.title]), [['2026-11-28T06:00:00.000Z', 'القرآن الكريم'], ['2026-11-28T07:30:00.000Z', 'Info']]);
  const chada = '<div data-day-panel="6"><article class="chada-epg-row"><span class="chada-epg-time__start">23:00</span><span class="chada-epg-time__end">01:00</span>' +
    '<h3 class="chada-epg-card__title">Night Show</h3></article></div>';
  const c = parseChada(chada, Date.UTC(2026, 10, 28, 12)); // Saturday 28 Nov 2026 (day 6)
  const sat = c.find((p) => new Date(p.start).toISOString() === '2026-11-28T22:00:00.000Z');
  assert.ok(sat, 'Saturday 23:00 Moroccan time');
  assert.equal(sat.end - sat.start, 2 * 3600000, 'runs past midnight');
  assert.equal(medi1Date(Date.UTC(2026, 10, 28, 23, 30), 0), '29/11/2026', 'Moroccan date (UTC+1)');
});

test('O-app guide: with Moroccan channels shown the official sites are read (only their hosts) and fill those channels', async () => {
  const log = createLogger(2000);
  const kv = createKeyValueStore(createMemoryLocalStore(), log);
  const m3u = '#EXTM3U\n#EXTINF:-1 group-title="MA",MA - AL OULA INTER HD\nhttp://s.example/1.ts\n' +
    '#EXTINF:-1 group-title="MA",MA - MEDI 1 TV ARAB HD\nhttp://s.example/2.ts\n' +
    '#EXTINF:-1 group-title="MA",MA - LAAYOUNE HD +6H\nhttp://s.example/3.ts\n';
  const now = Date.UTC(2026, 10, 28, 12, 15);
  const hosts = [];
  const srv = createFakeServer((url) => {
    if (url.includes('list.m3u')) return { status: 200, body: m3u };
    hosts.push(new URL(url).host);
    if (url.includes('detail-grille2.aspx') && url.includes('type=arabic') && url.includes('date=28/11/2026')) {
      return { status: 200, body: JSON.stringify([{ titre: 'Akhbar', resume: '', date: '28/11/2026', heure: '13:00' }, { titre: 'Next', resume: '', date: '28/11/2026', heure: '14:00' }]) };
    }
    if (url.includes('detail-grille2.aspx')) return { status: 200, body: '[]' };
    if (url.endsWith('/node/1208')) return { status: 200, body: '<div class="grille-line 20261128 "><div class="grille-time">13H00</div><h2 class="program-title-sm">Al Aoula Show</h2></div><div class="grille-line 20261128 "><div class="grille-time">14H00</div><h2 class="program-title-sm">Later</h2></div>' };
    return { status: 404, body: '' };
  });
  const http = createHttpClient({ xhrFactory: srv.factory });
  const catalogue = createCatalogueStore(createMemoryFileStore(), { budgetChars: 5000000, maxChars: 20000000 }, () => now, log);
  const timers = { setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h), now: () => now };
  const playlists = createPlaylistService({
    kv, catalogue, secrets: createSecretStore(createMemoryKeyStore()), http, now: () => now, log, timers, retry: { attempts: 1, delaysMs: [] },
    limits: { requestTimeoutMs: 5000, maxResponseChars: 2000000, maxPlaylistChars: 50000000, idleTimeoutMs: 5000, totalTimeoutMs: 60000 }
  });
  const limits = { maxChars: 50000000, idleTimeoutMs: 5000, totalTimeoutMs: 60000, pastHours: 2, futureHours: 24, maxPerChannel: 300, maxTotal: 100000, staleMs: 12 * 3600000, defaultOffsetMin: 0, maxGzipBytes: 5000000 };
  const epg = createEpgService({ playlists, catalogue, http, now: () => now, timers, log, limits, officialGuides: true });
  const p = (await playlists.add({ name: 'P', kind: 'm3u', url: 'https://lists.example/list.m3u' })).playlist;
  await playlists.update(p.id, { epgTime: 'auto' }); // the fixture guides state correct +0000 offsets
  assert.equal((await playlists.refresh(p.id).result).ok, true);
  const channels = (await playlists.loadLive(p.id)).catalogue.channels;
  await epg.load(p.id);
  const r = await epg.refresh(p.id, channels).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([...new Set(hosts)].sort(), ['chada.ma', 'idara.medi1tv.ma', 'www.snrt.ma'], 'only the official hosts');
  const title = (name) => { const nn = epg.nowNext(channels.find((c) => c.name === name)); return nn.now ? nn.now.title : null; };
  assert.equal(title('MA - AL OULA INTER HD'), 'Al Aoula Show', '13:00 Moroccan = 12:00 UTC');
  assert.equal(title('MA - MEDI 1 TV ARAB HD'), 'Akhbar');
  assert.equal(title('MA - LAAYOUNE HD +6H'), null, 'time-shifted copy: no schedule');
  assert.ok(log.entries().some((x) => x.msg === 'epg official' && x.data.requests === 14));
});

// 2026-12-07: an M3U link is added as Xtream only when the server answers the Xtream login.
test('playlists: checkXtream tells a server without the Xtream API from one that is offline', async () => {
  const check = (api) => env({ api }).playlists.checkXtream('http://provider.example', 'demo_user', 'demo_pass');
  assert.equal(await check({ status: 200, body: JSON.stringify({ user_info: { auth: 1, status: 'Active' }, server_info: {} }) }), 'yes');
  assert.equal(await check({ status: 200, body: JSON.stringify({ user_info: { auth: 0 } }) }), 'no');
  assert.equal(await check({ status: 404, body: '' }), 'no');
  assert.equal(await check({ status: 403, body: '' }), 'no');
  assert.equal(await check({ status: 200, body: '<html>panel</html>' }), 'no');
  assert.equal(await check({ fail: 'network' }), 'unknown', 'offline: no conclusion');
  assert.equal(await env().playlists.checkXtream('not a server', 'u', 'p'), 'no');
});
