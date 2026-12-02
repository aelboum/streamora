// EPG-2: more channels with a guide. Name matching without country / quality tags, country
// detection for the free country guides (epgshare01), the extra guides filling only channels the
// playlist's own guides leave empty, the setting, and the stored coverage ("412 of 2,000").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { normaliseName, stripTags } from '../../src/content/epg-index.ts';
import { detectCountries, freeGuideUrls, FREE_GUIDE_BASE } from '../../src/content/guide-countries.ts';
import { createEpgService } from '../../src/services/epg-service.ts';
import { createPlaylistService } from '../../src/services/playlist-service.ts';
import { createKeyValueStore } from '../../src/storage/kv-store.ts';
import { createCatalogueStore } from '../../src/storage/catalogue-store.ts';
import { createSecretStore } from '../../src/storage/secret-store.ts';
import { createMemoryFileStore, createMemoryKeyStore, createMemoryLocalStore } from '../../src/app/platform/memory-stores.ts';
import { createHttpClient } from '../../src/api/http-client.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeServer } from '../fakes/fake-http-server.mjs';

test('EPG-2 names: country, provider and quality tags are ignored on both sides; ordinary names unchanged', () => {
  const same = ['NL: RTL 4 HD', 'NL | RTL 4 FHD', 'NL|RTL 4', '[NL] RTL 4', '(NL) RTL 4', '|NL| RTL 4 ᴴᴰ', 'NL - RTL 4', 'RTL 4 (NL)', 'RTL 4 [NL]', 'NL VIP: RTL 4 HEVC', 'rtl 4', 'RTL-4 4K'];
  for (const n of same) { assert.equal(normaliseName(n), 'rtl4', n); }
  assert.equal(normaliseName('UK: BBC One HD'), 'bbcone');
  assert.equal(normaliseName('DE| ARD'), 'ard');
  assert.equal(normaliseName('Ziggo Sport 2 50FPS'), 'ziggosport2');
  for (const [n, v] of [['MTV', 'mtv'], ['TV 2', 'tv2'], ['ESPN 2', 'espn2'], ['24Kitchen', '24kitchen'], ['NPO 1', 'npo1'], ['Ügyes TV', 'ügyestv']]) {
    assert.equal(normaliseName(n), v, n);
  }
  assert.equal(stripTags('NL:'), 'NL:', 'a name that is only a tag stays');
  assert.equal(stripTags('[NL]'), '[NL]');
  assert.equal(normaliseName('Sport-Max 1 HD'), 'sportmax1', 'Stage 5 behaviour kept');
});

const ch = (name, epgKey) => ({ id: name, num: 1, name, categoryId: '1', adult: false, streamRef: { kind: 'url', url: 'http://x/1' }, ...(epgKey ? { epgKey } : {}) });

test('EPG-2 countries: from name tags and tvg-id endings; aliases; enough channels; most first; at most 6; known files only', () => {
  const list = [];
  for (let i = 0; i < 30; i++) list.push(ch('NL: Zender ' + i));
  for (let i = 0; i < 12; i++) list.push(ch('[UK] Channel ' + i));
  for (let i = 0; i < 8; i++) list.push(ch('GB| Extra ' + i));
  for (let i = 0; i < 10; i++) list.push(ch('Sender ' + i, 'sender' + i + '.de'));
  for (let i = 0; i < 9; i++) list.push(ch('AR: Arabic ' + i));
  for (let i = 0; i < 9; i++) list.push(ch('XX: Unknown ' + i));
  list.push(ch('FR: Seule'));
  assert.deepEqual(detectCountries(list), ['NL', 'UK', 'DE', 'AE'], 'GB counts as UK; M: AR (Arabic) takes the Emirati guide; unknown codes have no guide; 1 French channel is too few');
  assert.deepEqual(freeGuideUrls(['NL', 'UK', 'BE', 'ZZ']), [FREE_GUIDE_BASE + 'epg_ripper_NL1.xml.gz', FREE_GUIDE_BASE + 'epg_ripper_UK1.xml.gz', FREE_GUIDE_BASE + 'epg_ripper_BE2.xml.gz']);
  assert.match(FREE_GUIDE_BASE, /^https:\/\//);
  const many = [];
  for (const c of ['NL', 'DE', 'FR', 'ES', 'IT', 'PT', 'PL', 'TR']) for (let i = 0; i < 20; i++) many.push(ch(c + ': X' + i));
  assert.equal(detectCountries(many).length, 6, 'at most 6 guides');
  assert.deepEqual(detectCountries([]), []);
});

const NOW = Date.UTC(2025, 10, 23, 12, 15);
const f = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').substring(0, 14) + ' +0000';
function xmltv(chans) {
  const p = ['<?xml version="1.0"?><tv>'];
  for (const [id, name] of chans) p.push('<channel id="' + id + '"><display-name>' + name + '</display-name></channel>');
  for (const [id, , title] of chans) p.push('<programme start="' + f(NOW - 3600000) + '" stop="' + f(NOW + 3600000) + '" channel="' + id + '"><title>' + title + '</title></programme>');
  p.push('</tv>');
  return p.join('');
}

// Provider: 6 NL channels; its own guide covers only "NL: RTL 4" (by tvg-id).
const M3U = '#EXTM3U url-tvg="http://epg.provider.example/guide.xml"\n' + [
  ['NL: RTL 4 HD', 'rtl4.provider'], ['NL: NPO 1 HD', ''], ['NL | SBS 6', ''], ['[NL] Veronica', ''], ['NL: Ziggo Sport', ''], ['NL: Onbekend Kanaal', '']
].map(([n, id]) => '#EXTINF:-1 tvg-id="' + id + '" group-title="NL",' + n + '\nhttp://s.example/live/' + encodeURIComponent(n) + '.ts\n').join('');
const PROVIDER_GUIDE = xmltv([['rtl4.provider', 'RTL 4', 'Provider RTL Show'], ['npo1.provider', 'Something Else', 'Never used']]);
const FREE_NL = xmltv([['RTL4.nl', 'RTL 4', 'Free RTL Show'], ['NPO1.nl', 'NPO 1', 'Journaal'], ['SBS6.nl', 'SBS 6', 'Hart van Nederland'], ['Veronica.nl', 'Veronica', 'Film'], ['Ziggo.Sport.nl', 'Ziggo Sport', 'Voetbal']]);
const NL_URL = 'https://epgshare01.online/epgshare01/epg_ripper_NL1.xml.gz';

function env(freeOn, failFree) {
  const log = createLogger(500);
  const kv = createKeyValueStore(createMemoryLocalStore(), log);
  const srv = createFakeServer((url) => {
    if (url.includes('get.php')) return { status: 200, body: M3U };
    if (url === 'http://epg.provider.example/guide.xml') return { status: 200, body: PROVIDER_GUIDE };
    if (url === NL_URL) return failFree ? { status: 503, body: '' } : { status: 200, body: gzipSync(Buffer.from(FREE_NL)).toString('latin1') };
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
  let on = freeOn;
  const epg = createEpgService({ playlists, catalogue, http, now: () => NOW, timers, log, limits, freeGuides: () => on });
  return { epg, playlists, srv, log, catalogue, limits, timers, setOn: (v) => { on = v; } };
}

async function load(e) {
  const p = (await e.playlists.add({ name: 'P', kind: 'm3u', url: 'http://provider.example/get.php?username=demo_user&password=demo_pass' })).playlist;
  await e.playlists.update(p.id, { epgTime: 'auto' }); // the fixture guides state correct +0000 offsets
  await e.playlists.refresh(p.id).result;
  return { id: p.id, channels: (await e.playlists.loadLive(p.id)).catalogue.channels };
}
const title = (e, chans, name) => { const nn = e.epg.nowNext(chans.find((c) => c.name === name)); return nn.now ? nn.now.title : null; };

test('EPG-2 refresh: the free country guide fills the channels the provider guide leaves empty; coverage stored', async () => {
  const e = env(true);
  const { id, channels } = await load(e);
  await e.epg.load(id);
  const r = await e.epg.refresh(id, channels).result;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sources, 3, 'panel guide (xmltv.php), header guide, then the NL guide');
  assert.deepEqual(r.countries, ['NL']);
  assert.ok(e.srv.requests.some((q) => q.url === NL_URL));
  assert.equal(title(e, channels, 'NL: RTL 4 HD'), 'Provider RTL Show', 'the provider guide wins where it has data');
  assert.equal(title(e, channels, 'NL: NPO 1 HD'), 'Journaal', 'name match without the tag');
  assert.equal(title(e, channels, 'NL | SBS 6'), 'Hart van Nederland');
  assert.equal(title(e, channels, '[NL] Veronica'), 'Film');
  assert.equal(title(e, channels, 'NL: Ziggo Sport'), 'Voetbal');
  assert.equal(title(e, channels, 'NL: Onbekend Kanaal'), null, 'nothing invented');
  assert.equal(r.mapped, 5);
  const s = e.epg.status();
  assert.deepEqual([s.mapped, s.total], [5, 6]);
  assert.ok(e.log.entries().some((x) => x.msg === 'epg refresh' && x.data.mapped === 5 && x.data.of === 6 && x.data.countries === 'NL'));
  // Restart: the coverage comes back from the stored guide.
  const e2 = createEpgService({ playlists: e.playlists, catalogue: e.catalogue, http: null, now: () => NOW, timers: e.timers, log: e.log, limits: e.limits });
  const s2 = await e2.load(id);
  assert.deepEqual([s2.mapped, s2.total], [5, 6]);
});

test('EPG-2 refresh: with the setting off nothing extra is downloaded; a failing free guide keeps the provider guide', async () => {
  const off = env(false);
  const a = await load(off);
  await off.epg.load(a.id);
  const r = await off.epg.refresh(a.id, a.channels).result;
  assert.equal(r.ok, true);
  assert.equal(r.sources, 2, 'panel and header guide only');
  assert.equal(off.srv.requests.some((q) => q.url.includes('epgshare01')), false, 'no request to the free guide host');
  assert.equal(title(off, a.channels, 'NL: RTL 4 HD'), 'Provider RTL Show');
  assert.equal(title(off, a.channels, 'NL: NPO 1 HD'), null);
  assert.deepEqual([off.epg.status().mapped, off.epg.status().total], [1, 6]);

  const bad = env(true, true);
  const b = await load(bad);
  await bad.epg.load(b.id);
  const rb = await bad.epg.refresh(b.id, b.channels).result;
  assert.equal(rb.ok, true, 'one source worked');
  assert.equal(title(bad, b.channels, 'NL: RTL 4 HD'), 'Provider RTL Show');
  assert.equal(rb.mapped, 1);
});

test('EPG-2 refresh: the user guide address adds to the provider guide (it used to replace it)', async () => {
  const e = env(false);
  const { id, channels } = await load(e);
  assert.equal((await e.playlists.update(id, { epgUrl: NL_URL })).ok, true);
  await e.epg.load(id);
  const r = await e.epg.refresh(id, channels).result;
  assert.equal(r.sources, 3);
  assert.equal(title(e, channels, 'NL: RTL 4 HD'), 'Provider RTL Show', 'provider guide kept');
  assert.equal(title(e, channels, 'NL: NPO 1 HD'), 'Journaal', 'user guide fills the gaps');
});

test('EPG-3 Kijkwijzer: the first <rating><value> is kept per programme and shown as a coloured badge', async () => {
  const { createXmltvParser } = await import('../../src/content/xmltv-parser.ts');
  const { createEpgBuilder, nowNext } = await import('../../src/content/epg-index.ts');
  const { ageBadge, ageGroup, ageText } = await import('../../src/components/age-badge.ts');
  const { createFakeDocument } = await import('../fakes/fake-dom.mjs');
  const xml = '<?xml version="1.0"?><tv><channel id="a"><display-name>A</display-name></channel>' +
    '<programme start="' + f(NOW - 3600000) + '" stop="' + f(NOW + 3600000) + '" channel="a"><title>Film</title>' +
    '<rating system="Kijkwijzer"><value>16</value></rating><rating system="other"><value>R</value></rating></programme>' +
    '<programme start="' + f(NOW + 3600000) + '" stop="' + f(NOW + 7200000) + '" channel="a"><title>News</title></programme></tv>';
  const progs = [];
  const p = createXmltvParser(() => {}, (x) => progs.push(x));
  p.push(xml);
  p.end();
  assert.deepEqual(progs.map((x) => x.rating), ['16', '']);
  const b = createEpgBuilder([ch('A', 'a')], NOW - 7200000, NOW + 86400000, 100, 1000);
  b.addChannel('a', ['A']);
  for (const x of progs) b.addProgramme(x.channel, x.start, x.stop, x.title, x.desc, x.rating);
  const built = b.finish(NOW);
  const nn = nowNext(built.payload.ch.a, NOW);
  assert.equal(nn.now.rating, '16');
  assert.equal(nn.next.rating, undefined, 'no rating: nothing stored');
  assert.equal(built.payload.ch.a[1].length, 4, 'rows without a rating keep 4 fields');
  // 2026-12-02: "R" is the US film rating (restricted, 17+) now that movies show provider ratings; unknown values stay 'other'.
  assert.deepEqual(['AL', '6', '9', '12', '14', '16', '18', 'R', 'X1'].map(ageGroup), ['all', 'young', 'young', 'teen', 'teen', 'adult', 'adult', 'adult', 'other']);
  assert.equal(ageText('al'), 'AL');
  assert.equal(ageText('12+'), '12');
  const doc = createFakeDocument();
  const el = ageBadge(doc, '12');
  assert.equal(el.textContent, '12');
  assert.match(el.className, /ss-age--teen/);
  assert.equal(ageBadge(doc, ''), null);
});

test('EPG-3 matching by guide id: a tvg-id not in the guide meets the guide channel of the same name; countries from categories', async () => {
  const { createEpgBuilder, epgKeyFor, idName } = await import('../../src/content/epg-index.ts');
  const { categoryCountry } = await import('../../src/content/guide-countries.ts');
  assert.equal(idName('RTL4.nl'), 'RTL4');
  assert.equal(idName('Ziggo.Sport.nl@HD'), 'Ziggo Sport');
  const chans = [ch('Kanaal 5', 'RTL5.nl'), ch('Something', 'veronica.provider')];
  const b = createEpgBuilder(chans, NOW - 7200000, NOW + 86400000, 100, 1000);
  assert.equal(b.addChannel('rtl5-guide-id', ['RTL 5']), true, 'tvg-id "RTL5.nl" read as "rtl5" meets display name "RTL 5"');
  assert.equal(b.addChannel('Veronica.provider.x', ['Unrelated']), false);
  b.addProgramme('rtl5-guide-id', NOW - 600000, NOW + 600000, 'Show', '', '');
  const payload = b.finish(NOW).payload;
  assert.equal(epgKeyFor(payload, chans[0]), 'rtl5-guide-id');
  assert.equal(epgKeyFor(payload, chans[1]), null);
  assert.deepEqual(['NL | Sport', 'NETHERLANDS HD', 'Deutschland', '|UK| Movies', 'Kids', 'TÜRKIYE ULUSAL', 'BELGIË', 'ÖSTERREICH', 'ESPAÑA'].map(categoryCountry),
    ['NL', 'NL', 'DE', 'UK', '', 'TR', 'BE', 'AT', 'ES']);
  const list = [];
  for (let i = 0; i < 10; i++) list.push({ ...ch('Kanaal ' + i), categoryId: 'c1' });
  assert.deepEqual(detectCountries(list, [{ id: 'c1', name: 'NEDERLAND' }]), ['NL'], 'channels without a tag count for their category country');
});

test('EPG-3 M3U from an Xtream panel: the panel guide (xmltv.php) is added when the header has none; short EPG available', async () => {
  const e = env(false);
  const { id } = await load(e);
  const urls = (await e.playlists.resolveEpgSources(id)).map((s) => s.url);
  assert.deepEqual(urls, ['http://provider.example/xmltv.php?username=demo_user&password=demo_pass', 'http://epg.provider.example/guide.xml'], 'panel guide first, then the header guide');
  await e.epg.load(id);
  assert.equal(e.epg.status().shortEpg, true, 'short EPG offered for M3U playlists too');
  assert.equal(JSON.stringify(e.log.entries()).includes('demo_pass'), false, 'no login in the log');
});

test('EPG-3 order: the app-language country comes first even with fewer channels; H: with few channels shown the panel export (xmltv.php) goes first, with many last', async () => {
  const list = [];
  for (const [c, n] of [['US', 40], ['UK', 30], ['FR', 25], ['DE', 20], ['ES', 15], ['IT', 12], ['NL', 6]]) for (let i = 0; i < n; i++) list.push(ch(c + ': X' + i));
  assert.deepEqual(detectCountries(list), ['US', 'UK', 'FR', 'DE', 'ES', 'IT'], 'by size, NL would not make the top 6');
  assert.deepEqual(detectCountries(list, undefined, 'NL'), ['NL', 'US', 'UK', 'FR', 'DE', 'ES'], 'Dutch app: the Dutch guide first');
  assert.deepEqual(detectCountries(list.filter((c) => !c.name.startsWith('NL')), undefined, 'NL').indexOf('NL'), -1, 'not added without Dutch channels');

  const log = createLogger(500);
  const kv = createKeyValueStore(createMemoryLocalStore(), log);
  const order = [];
  const srv = createFakeServer((url) => {
    if (url.includes('get.php')) return { status: 200, body: M3U };
    if (url.includes('xmltv.php') || url.includes('guide.xml') || url.includes('epgshare01')) order.push(url.includes('xmltv.php') ? 'panel' : url.includes('epgshare01') ? 'free' : 'header');
    if (url === 'http://epg.provider.example/guide.xml') return { status: 200, body: PROVIDER_GUIDE };
    if (url === NL_URL) return { status: 200, body: gzipSync(Buffer.from(FREE_NL)).toString('latin1') };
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
  const epg = createEpgService({ playlists, catalogue, http, now: () => NOW, timers, log, limits, freeGuides: () => true, preferCountry: () => 'NL' });
  const e = { playlists };
  const { id, channels } = await load(e);
  await epg.load(id);
  const r = await epg.refresh(id, channels).result;
  assert.equal(r.ok, true);
  assert.deepEqual(order, ['panel', 'header', 'free'], 'H: few channels shown: panel export first (most free memory)');
  assert.deepEqual(r.countries, ['NL']);
  // Many channels shown: the panel export stays last (it often stops for low memory).
  const { PANEL_FIRST_MAX_CHANNELS } = await import('../../src/services/epg-service.ts');
  const many = channels.slice();
  for (let i = many.length; i <= PANEL_FIRST_MAX_CHANNELS; i++) many.push({ ...channels[0], id: 'x' + i, name: 'XX: Filler ' + i, epgKey: undefined });
  order.length = 0;
  assert.equal((await epg.refresh(id, many).result).ok, true);
  assert.deepEqual(order, ['header', 'free', 'panel'], 'many channels: panel export last');
});

test('EPG-3 country-aware names: NL channels take the Dutch schedule, not the US one; "Veronica / Disney Jr." matches Veronica; old guides rebuild once', async () => {
  const { createEpgBuilder, epgKeyFor, idCountry, GUIDE_BUILD_VERSION } = await import('../../src/content/epg-index.ts');
  const { channelCountryFn } = await import('../../src/content/guide-countries.ts');
  assert.equal(idCountry('FXX.HD.us2'), 'us');
  assert.equal(idCountry('RTL.4.nl'), 'nl');
  assert.equal(idCountry('rtl4.provider'), '');
  const chans = [
    { ...ch('NL: Comedy Central HD'), id: 'nlcc' }, { ...ch('US: Comedy Central'), id: 'uscc' }, { ...ch('Comedy Central'), id: 'cc' },
    { ...ch('Veronica'), id: 'ver', categoryId: 'nl' }, { ...ch('AR: MBC 1'), id: 'mbc' }
  ];
  const cf = channelCountryFn([{ id: 'nl', name: 'NL | Algemeen' }]);
  assert.deepEqual(chans.map(cf), ['nl', 'us', '', 'nl', 'ar']);
  const b = createEpgBuilder(chans, NOW - 7200000, NOW + 86400000, 100, 1000, cf);
  b.addChannel('Comedy.Central.us2', ['Comedy Central']);
  b.addChannel('MBC.1.uk', ['MBC 1']);
  b.addProgramme('comedy.central.us2', NOW - 600000, NOW + 600000, 'US show', '', '');
  b.addProgramme('mbc.1.uk', NOW - 600000, NOW + 600000, 'UK MBC', '', '');
  b.nextSource();
  b.addChannel('Comedy.Central.nl', ['Comedy Central']);
  b.addChannel('Veronica./.Disney.Jr..nl', ['Veronica / Disney Jr.']);
  b.addProgramme('comedy.central.nl', NOW - 600000, NOW + 600000, 'NL show', '', '');
  b.addProgramme('veronica./.disney.jr..nl', NOW - 600000, NOW + 600000, 'Film', '', '16');
  const payload = b.finish(NOW).payload;
  assert.equal(payload.gv, GUIDE_BUILD_VERSION);
  assert.equal(epgKeyFor(payload, chans[0]), 'comedy.central.nl', 'NL channel: the Dutch guide although the US one came first');
  assert.equal(epgKeyFor(payload, chans[1]), 'comedy.central.us2');
  assert.equal(epgKeyFor(payload, chans[2]), 'comedy.central.us2', 'no country: the first guide');
  assert.equal(epgKeyFor(payload, chans[3]), 'veronica./.disney.jr..nl', 'one part of "Veronica / Disney Jr."');
  assert.equal(epgKeyFor(payload, chans[4]), null, 'an Arabic channel does not take the UK schedule');

  const e = env(false);
  const { id, channels } = await load(e);
  await e.epg.load(id);
  await e.epg.refresh(id, channels).result;
  assert.equal(e.epg.isStale(), false);
  const stored = await e.catalogue.load(id, 'epg', () => true);
  const old = { ...stored.data };
  delete old.gv;
  delete old.map;
  await e.catalogue.save(id, 'epg', old);
  await e.epg.load(id);
  assert.equal(e.epg.isStale(), true, 'a guide built before EPG-3 is refreshed once');
});
