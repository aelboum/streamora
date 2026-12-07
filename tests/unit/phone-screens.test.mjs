// Multi-device Android phase 2 (docs/ANDROID-MULTI-DEVICE-AUDIT.md, D10 / D11): phone versions of
// Home, the playlist form and Settings take over their screen names only in the Smartphone layout;
// the TV screens (and Samsung, which has no device control) are unchanged. The shared data code
// (playlist-form-save.ts, settings-data.ts, home-data.ts) is tested here directly. Real touch,
// keyboard and rotation behaviour needs the APK on a real phone: not covered here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppContext, startApp } from '../../src/app/bootstrap.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { KV_PREFIX } from '../../src/storage/kv-store.ts';
import { linkIsXtream, savePlaylistForm } from '../../src/screens/playlist-form-save.ts';
import { featuredCard, phoneRowOrder } from '../../src/screens/phone/phone-home-screen.ts';
import { createFakePlatform } from '../fakes/fake-platform.mjs';
import { createFakeDocument } from '../fakes/fake-dom.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const BUILD = { mode: 'test', version: '0.0.0-test', devSinkUrl: '' };
const flush = async () => { for (let i = 0; i < 20; i++) { await new Promise((r) => setImmediate(r)); } };

function fakeDevice(layout) {
  const state = { applied: [], layout: layout };
  return { state, control: { detected: () => layout, current: () => state.layout, apply: (l) => { state.applied.push(l); state.layout = l; } } };
}
function start(fp) {
  const clock = createFakeClock();
  const ctx = createAppContext({ platform: fp.platform, build: BUILD, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const doc = createFakeDocument();
  const app = startApp(ctx, createDomHost(doc, doc.body), doc, clock.now, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { ctx, clock, doc, app };
}
/** Android with the layout already chosen (no first-launch question). */
function android(layout) {
  const dev = fakeDevice(layout);
  const fp = createFakePlatform({ name: 'android', device: dev.control });
  fp.platform.localStore.setItem(KV_PREFIX + 'config', JSON.stringify({ v: 1, d: { ui: { device: layout } } }));
  return { dev, env: start(fp) };
}

/** A PlaylistService stand-in that records what the form sends. */
function recorder() {
  const calls = [];
  const ok = (playlist) => Promise.resolve({ ok: true, playlist });
  return {
    calls,
    add: (def) => { calls.push(['add', def]); return ok({ id: 'p1' }); },
    update: (id, ch) => { calls.push(['update', id, ch]); return ok({ id }); }
  };
}
const VALUES = { name: 'N', url: '', server: '', username: '', password: '', epg: '' };

test('form save: add sends what was typed, M3U or Xtream', async () => {
  const pl = recorder();
  await savePlaylistForm(pl, { kind: 'm3u', editing: false, existing: null, id: '', values: { ...VALUES, url: 'http://h/x.m3u' }, touched: {}, format: 'ts' });
  await savePlaylistForm(pl, { kind: 'xtream', editing: false, existing: null, id: '', values: { ...VALUES, server: 'http://s', username: 'u', password: 'p' }, touched: {}, format: 'm3u8' });
  assert.deepEqual(pl.calls[0], ['add', { name: 'N', kind: 'm3u', url: 'http://h/x.m3u', epgUrl: '', liveFormat: 'ts' }]);
  assert.deepEqual(pl.calls[1], ['add', { name: 'N', kind: 'xtream', server: 'http://s', username: 'u', password: 'p', epgUrl: '', liveFormat: 'm3u8' }]);
});

test('form save: an M3U link with an Xtream login is asked about, and added as Xtream when chosen', async () => {
  const link = 'http://h:8080/get.php?username=demouser&password=demopass&type=m3u_plus';
  assert.equal(linkIsXtream({ kind: 'm3u', editing: false, values: { ...VALUES, url: link } }), true);
  assert.equal(linkIsXtream({ kind: 'm3u', editing: true, values: { ...VALUES, url: link } }), false, 'never when editing');
  assert.equal(linkIsXtream({ kind: 'm3u', editing: false, values: { ...VALUES, url: 'http://h/list.m3u' } }), false);
  const pl = recorder();
  await savePlaylistForm(pl, { kind: 'm3u', editing: false, existing: null, id: '', values: { ...VALUES, url: link }, touched: {}, format: 'ts', choice: 'xtream' });
  assert.equal(pl.calls[0][1].kind, 'xtream');
  assert.equal(pl.calls[0][1].server, 'http://h:8080');
  await savePlaylistForm(pl, { kind: 'm3u', editing: false, existing: null, id: '', values: { ...VALUES, url: link }, touched: {}, format: 'ts', choice: 'm3u' });
  assert.equal(pl.calls[1][1].kind, 'm3u');
});

// 2026-12-07 (Strong 8K on an Android projector): the provider serves get.php but not the Xtream API.
test('form save: "Add as Xtream account" keeps the M3U link when the server does not speak Xtream', async () => {
  const link = 'http://h:8080/get.php?username=demouser&password=demopass&type=m3u_plus';
  const save = (pl) => savePlaylistForm(pl, { kind: 'm3u', editing: false, existing: null, id: '', values: { ...VALUES, url: link }, touched: {}, format: 'ts', choice: 'xtream' });
  for (const [answer, kind] of [['no', 'm3u'], ['yes', 'xtream'], ['unknown', 'xtream']]) {
    const pl = recorder();
    const asked = [];
    pl.checkXtream = (server, user, pass) => { asked.push([server, user, pass]); return Promise.resolve(answer); };
    await save(pl);
    assert.deepEqual(asked, [['http://h:8080', 'demouser', 'demopass']]);
    assert.equal(pl.calls.length, 1);
    assert.equal(pl.calls[0][1].kind, kind, answer);
    if (kind === 'm3u') { assert.equal(pl.calls[0][1].url, link, 'the link as typed'); }
  }
});

test('form save: editing never sends a credential that was not retyped', async () => {
  const pl = recorder();
  const existing = { id: 'x', kind: 'xtream', name: 'Old', server: 'http://s', liveFormat: 'ts' };
  await savePlaylistForm(pl, { kind: 'xtream', editing: true, existing, id: 'x', values: { ...VALUES, server: 'http://s' }, touched: {}, format: 'ts' });
  assert.deepEqual(pl.calls[0], ['update', 'x', { name: 'N', epgUrl: null, liveFormat: 'ts' }]);
  await savePlaylistForm(pl, { kind: 'xtream', editing: true, existing, id: 'x', values: { ...VALUES, server: 'http://t', password: 'new' }, touched: { password: true }, format: 'ts' });
  assert.deepEqual(pl.calls[1][2], { name: 'N', epgUrl: null, liveFormat: 'ts', server: 'http://t', password: 'new' });
  await savePlaylistForm(pl, { kind: 'm3u', editing: true, existing: { ...existing, kind: 'm3u' }, id: 'x', values: { ...VALUES, url: '' }, touched: {}, format: 'ts' });
  assert.equal('url' in pl.calls[2][2], false, 'untouched M3U address stays as stored');
});

test('phone Home: featured card and row order', () => {
  const row = (key, n) => ({ key, cards: n ? [{ id: key + '1' }] : [] });
  assert.deepEqual(phoneRowOrder([row('mylist', 1), row('series', 1), row('live', 1), row('movies', 1), row('cont', 1)]).map((r) => r.key), ['cont', 'live', 'movies', 'series', 'mylist']);
  assert.equal(featuredCard([row('live', 1), row('series', 1), row('movies', 1)]).id, 'movies1', 'films first');
  assert.equal(featuredCard([row('live', 1)]).id, 'live1', 'any row when there is nothing else');
  assert.equal(featuredCard([]), null);
});

test('Smartphone layout: Home, Settings and the playlist form are the phone versions', () => {
  const { env } = android('phone');
  assert.equal(env.doc.body.findAll('ss-ph').length, 1, 'phone Home');
  env.app.router.push('settings');
  assert.ok(env.doc.body.findAll('ss-pset__row').length > 10, 'phone Settings rows');
  assert.equal(env.doc.body.findAll('ss-set__row').length, 0, 'no TV Settings');
  env.app.router.push('playlist-form', { mode: 'add-xtream' });
  const inputs = env.doc.body.findAll('ss-pfield__input');
  assert.deepEqual(inputs.map((i) => i.type), ['text', 'url', 'text', 'password', 'url'], 'name, server, username, password, EPG');
  assert.equal(env.doc.body.findAll('ss-rows--form').length, 0, 'no TV form');
  env.app.stop();
});

test('phone Settings: a tap runs the row; switching to the TV layout gives the TV Settings back', () => {
  const { dev, env } = android('phone');
  env.app.router.push('settings');
  const tvRow = env.doc.body.findAll('ss-pset__row').filter((r) => r.attributes['data-row'] === 'device-tv')[0];
  assert.ok(tvRow, 'device rows in phone Settings');
  tvRow.dispatch('click');
  assert.deepEqual(dev.state.applied, ['phone', 'tv']);
  assert.deepEqual(env.app.router.stack(), ['home', 'settings']);
  assert.ok(env.doc.body.findAll('ss-set__row').length > 0, 'TV Settings after the switch');
  env.app.stop();
});

test('phone playlist form: typed values are saved and the import page opens; fields are emptied', async () => {
  const { env } = android('phone');
  env.app.router.push('playlist-form', { mode: 'add-m3u' });
  const [name, url] = env.doc.body.findAll('ss-pfield__input');
  name.value = 'Phone list'; name.dispatch('input');
  url.value = 'https://example.invalid/list.m3u'; url.dispatch('input');
  env.doc.body.findAll('ss-pbtn--primary')[0].dispatch('click');
  await flush();
  assert.deepEqual(env.app.router.stack().slice(-1), ['playlist-details']);
  assert.equal(url.value, '', 'the typed address does not stay in the field');
  env.app.stop();
});

test('phone accounts: Settings → Accounts lists every account; Add M3U / Xtream open the phone form; a second account can be made active', async () => {
  const { env } = android('phone');
  const pl = env.ctx.playlists;
  const r1 = await pl.add({ name: 'First', kind: 'm3u', url: 'https://example.invalid/a.m3u', epgUrl: '', liveFormat: 'ts' });
  assert.equal(r1.ok, true);
  pl.setActive(r1.playlist.id);
  env.app.router.push('settings');
  const row = env.doc.body.findAll('ss-pset__row').filter((r) => r.attributes['data-row'] === 'accounts')[0];
  row.dispatch('click');
  assert.deepEqual(env.app.router.stack().slice(-1), ['playlists'], 'the account list, not the details page');
  assert.equal(env.doc.body.findAll('ss-pacc').length, 1, 'phone accounts list');
  assert.equal(env.doc.body.findAll('ss-shell').length, 0, 'no TV playlists screen');
  assert.equal(env.doc.body.findAll('ss-pacc__badge')[0].textContent, 'Active');
  assert.equal(env.doc.body.findAll('ss-pacc__use').length, 0, 'the active account has no "Use" button');
  // With one account, both ways to add another are offered.
  const adds = env.doc.body.findAll('ss-pacc__add')[0].findAll('ss-pbtn').map((b) => b.textContent);
  assert.deepEqual(adds, ['Add M3U URL', 'Xtream Codes login']);
  env.doc.body.findAll('ss-pacc__add')[0].findAll('ss-pbtn')[1].dispatch('click');
  assert.deepEqual(env.app.router.stack().slice(-1), ['playlist-form']);
  assert.equal(env.doc.body.findAll('ss-pfield__input').length, 5, 'the phone Xtream form');
  env.app.router.pop();
  // A second account appears when the list shows again; "Use this playlist" makes it active.
  const r2 = await pl.add({ name: 'Second', kind: 'm3u', url: 'https://example.invalid/b.m3u', epgUrl: '', liveFormat: 'ts' });
  assert.equal(r2.ok, true);
  env.app.router.push('settings');
  env.app.router.pop();
  const cards = () => env.doc.body.findAll('ss-pacc');
  assert.equal(cards().length, 2);
  const second = cards().filter((c) => c.attributes['data-account'] === r2.playlist.id)[0];
  second.findAll('ss-pacc__use')[0].dispatch('click');
  assert.equal(pl.activeId(), r2.playlist.id);
  assert.equal(cards().filter((c) => c.className.includes('is-active'))[0].attributes['data-account'], r2.playlist.id);
  // Edit opens the phone form for that account; Details the details page.
  cards()[0].findAll('ss-pacc__edit')[0].dispatch('click');
  assert.deepEqual(env.app.router.stack().slice(-1), ['playlist-form']);
  env.app.router.pop();
  cards()[0].findAll('ss-pacc__details')[0].dispatch('click');
  assert.deepEqual(env.app.router.stack().slice(-1), ['playlist-details']);
  // P3: the phone details page: facts as rows (no credential), actions as buttons.
  assert.equal(env.doc.body.findAll('ss-pdet').length, 1, 'phone details page');
  assert.equal(env.doc.body.findAll('ss-details').length, 0, 'not the TV page');
  const facts = env.doc.body.findAll('ss-pdet__label').map((l) => l.textContent);
  assert.ok(facts.length >= 6, 'facts shown: ' + facts.join(', '));
  assert.equal(/example\.invalid\/a\.m3u/.test(env.doc.body.findAll('ss-pdet')[0].textContent), false, 'the playlist link is never shown');
  const acts = () => env.doc.body.findAll('ss-pdet__actions')[0].findAll('ss-pbtn').map((b) => b.textContent);
  assert.deepEqual(acts().length, 5, 'Update now, Edit, Use this playlist, Guide time, Remove: ' + acts().join(', '));
  env.doc.body.findAll('ss-pdet__actions')[0].findAll('ss-pbtn')[2].dispatch('click'); // Use this playlist
  assert.equal(pl.activeId(), r1.playlist.id);
  assert.equal(acts().length, 4, 'the active account has no "Use" button');
  env.doc.body.findAll('ss-pdet__remove')[0].dispatch('click');
  assert.equal(env.app.router.overlay(), 'confirm', 'Remove asks first');
  env.app.router.closeOverlay();
  assert.equal(pl.list().length, 2, 'Cancel removes nothing');
  env.app.stop();
});

test('TV layout and Samsung: the TV screens, unchanged', () => {
  const { env } = android('tv');
  assert.equal(env.doc.body.findAll('ss-ph').length, 0);
  env.app.router.push('settings');
  assert.ok(env.doc.body.findAll('ss-set__row').length > 0);
  assert.equal(env.doc.body.findAll('ss-pset').length, 0);
  env.app.router.push('playlists');
  assert.equal(env.doc.body.findAll('ss-pacc-screen').length, 0, 'TV playlists screen in the TV layout');
  assert.ok(env.doc.body.findAll('ss-shell').length > 0, 'the TV playlists frame');
  env.app.router.push('playlist-details', { id: 'none' });
  assert.equal(env.doc.body.findAll('ss-pdet').length, 0, 'TV details page in the TV layout');
  env.app.stop();
  const sam = start(createFakePlatform({ name: 'samsung' }));
  sam.app.router.push('playlist-form', { mode: 'add-m3u' });
  assert.equal(sam.doc.body.findAll('ss-pform').length, 0);
  assert.equal(sam.doc.body.findAll('ss-rows--form').length, 1, 'TV form on Samsung');
  sam.app.stop();
});
