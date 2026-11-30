// C8-C4: the radio row "FR - France Info" no longer takes the TV channel's schedule (franceinfo:.fr)
// by name. The TV rows ("FR - FRANCE INFO", "FR - FRANCE INFO:"), other Radio France rows, other TV
// channels and time-shifted copies are unchanged; a tvg-id still applies; stored guides rebuild once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEpgBuilder, epgKeyFor, GUIDE_BUILD_VERSION } from '../../src/content/epg-index.ts';
import { channelCountryFn } from '../../src/content/guide-countries.ts';

const NOW = Date.UTC(2026, 10, 29, 20, 0);
const H = 3600000;
let seq = 0;
const ch = (name, o = {}) => ({ id: 'c' + (++seq), num: seq, name, categoryId: 'fr', adult: false, streamRef: {}, ...o });
const CATS = [{ id: 'fr', name: '|EU| FRANCE GÉNÉRAL' }, { id: 'ma', name: '|AR| MOROCCO' }];

function build(chans) {
  const b = createEpgBuilder(chans, NOW - 2 * H, NOW + 24 * H, 1000, 100000, channelCountryFn(CATS), () => true, true);
  const add = (id, names, title) => { b.addChannel(id, names); for (let h = -8; h <= 8; h++) { b.addProgramme(id.toLowerCase(), NOW + h * H, NOW + (h + 1) * H, title, '', ''); } };
  add('franceinfo:.fr', ['franceinfo:'], 'TV franceinfo');
  b.addChannel('Franceinfo.fr', ['Franceinfo']); // listed without programmes, as in FR1
  add('France.Culture.fr', ['France Culture'], 'Culture');
  add('France.2.fr', ['France 2'], 'F2');
  add('2M.Maroc.fr', ['2M Maroc'], '2M');
  return b.finish(NOW).payload;
}

test('the radio row "FR - France Info" gets no schedule by name; the TV rows keep franceinfo:.fr', () => {
  const radio = ch('FR - France Info');
  const tv = ch('FR - FRANCE INFO');
  const tvColon = ch('FR - FRANCE INFO:');
  const tvId = ch('FR - FRANCE INFO FHD', { epgKey: 'FranceInfo.fr' }); // exact id without programmes → name
  const p = build([radio, tv, tvColon, tvId]);
  assert.equal(epgKeyFor(p, radio), null, 'radio row: no TV schedule');
  assert.equal(epgKeyFor(p, tv), 'franceinfo:.fr');
  assert.equal(epgKeyFor(p, tvColon), 'franceinfo:.fr');
  assert.equal(epgKeyFor(p, tvId), 'franceinfo:.fr');
});

test('a tvg-id on the radio row still applies (only the name match is excluded)', () => {
  const radioWithId = ch('FR - France Info', { epgKey: 'franceinfo:.fr' });
  assert.equal(epgKeyFor(build([radioWithId]), radioWithId), 'franceinfo:.fr');
});

test('other channels, other Radio France rows and time-shifted copies are unchanged', () => {
  const culture = ch('FR - France Culture'); const f2 = ch('FR - FRANCE 2 FHD');
  const base = ch('MA - 2M MAROC', { categoryId: 'ma' }); const plus = ch('MA - 2M MAROC +6H', { categoryId: 'ma' });
  const p = build([culture, f2, base, plus, ch('FR - France Info')]);
  assert.equal(epgKeyFor(p, culture), 'france.culture.fr');
  assert.equal(epgKeyFor(p, f2), 'france.2.fr');
  assert.equal(epgKeyFor(p, base), '2m.maroc.fr');
  assert.equal(epgKeyFor(p, plus), 'shift:360:2m.maroc.fr');
});

test('guide build version bumped: guides stored with the old mapping rebuild once', () => {
  assert.equal(GUIDE_BUILD_VERSION, 5);
});
