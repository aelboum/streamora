// C8-C3: fallback matching for channels the normal choice leaves without a guide.
//   - shiftOfName: explicit end marks only ("+6H", "-4", "+1"), never "Canal+ 1" / "France 24"
//   - foldAccents / fallbackKeys: accents folded, reviewed whole-name rewrites only
//   - builder: an existing match is never replaced; country rule kept; time-shifted copies take the
//     base schedule moved by the shift, with a wider window for the base; fallback=false = old result
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftOfName } from '../../src/content/epg-shift.ts';
import { foldAccents, fallbackKeys } from '../../src/content/epg-fallback.ts';
import { createEpgBuilder, epgKeyFor, nameVariants, normaliseName, nowNext, prunePayload } from '../../src/content/epg-index.ts';
import { channelCountryFn } from '../../src/content/guide-countries.ts';

const NOW = Date.UTC(2026, 10, 29, 20, 0);
const H = 3600000;
let seq = 0;
const ch = (name, o = {}) => ({ id: 'c' + (++seq), num: seq, name, categoryId: 'fr', adult: false, streamRef: {}, ...o });
const CATS = [{ id: 'fr', name: '|EU| FRANCE GÉNÉRAL' }, { id: 'ma', name: '|AR| MOROCCO' }, { id: 'nl', name: '|NL| ALGEMEEN' }];

test('shiftOfName: explicit shift marks at the end only', () => {
  assert.deepEqual(shiftOfName('MA - 2M MAROC +6H'), { base: 'MA - 2M MAROC', min: 360 });
  assert.deepEqual(shiftOfName('MA - AL AOULA FHD +6H'), { base: 'MA - AL AOULA', min: 360 });
  assert.deepEqual(shiftOfName('MA - 2M TNT -4'), { base: 'MA - 2M TNT', min: -240 });
  assert.deepEqual(shiftOfName('FR - TF1 +1 FHD'), { base: 'FR - TF1', min: 60 });
  assert.deepEqual(shiftOfName('NL - RTL 4 +1 HD'), { base: 'NL - RTL 4', min: 60 });
  for (const n of ['FR - CANAL+ 1', 'FR - FRANCE 24', 'FR - RTL 9 FHD', 'BEIN SPORTS 1', 'FR - M6 MUSIC', 'FR - C+ 4K', 'TF1+', '+6H', 'X +25H', 'A - +1']) {
    assert.equal(shiftOfName(n), null, n);
  }
});

test('foldAccents / fallbackKeys: accents folded; only reviewed whole-name rewrites', () => {
  assert.equal(foldAccents('chérie25'), 'cherie25');
  assert.equal(foldAccents('france3côtedazur'), 'france3cotedazur');
  assert.equal(foldAccents('télémaroc'), 'telemaroc');
  assert.equal(foldAccents('13èmerue'), '13emerue');
  assert.equal(foldAccents('œuvre'), 'oeuvre');
  assert.equal(foldAccents('rtl4'), 'rtl4');
  const k = (name) => fallbackKeys(nameVariants(normaliseName(name)));
  assert.ok(k('FR - F3 BNORMANDIE HD').includes('france3bassenormandie'));
  assert.ok(k('FR - MONACO TV').includes('tvmonaco'));
  assert.ok(k('MA - TELE MOROC HD').includes('telemaroc'));
  assert.ok(!k('MA - ARRYADIA 1 HD').includes('arryadia'), 'uncertain counterparts are not rewritten');
  assert.ok(!k('FR - IDF 1').some((x) => /figaro/.test(x)));
});

function guide(b, id, names, starts, title = 'P') {
  b.addChannel(id, names);
  for (const s of starts) { b.addProgramme(id.toLowerCase(), s, s + H, title + '@' + new Date(s).toISOString().slice(11, 16), '', ''); }
}

test('builder fallback: accents and rewrites match only channels the normal choice left without a guide; existing matches unchanged', () => {
  const tf1 = ch('FR - TF1 FHD'); const cherie = ch('FR - CHERIE 25'); const cherieId = ch('FR - CHERIE 25 UHD', { epgKey: 'Cherie25.fr' });
  const f3 = ch('FR - F3 COTE D\'AZUR HD'); const bn = ch('FR - F3 BNORMANDIE HD'); const monaco = ch('FR - MONACO TV');
  const teva = ch('FR - TEVA'); const tevaExact = ch('FR - TEVA HD', { epgKey: 'Teva.Other.fr' }); const nope = ch('FR - ARRYADIA 1 HD');
  const chans = [tf1, cherie, cherieId, f3, bn, monaco, teva, tevaExact, nope];
  const cf = channelCountryFn(CATS);
  const run = (fallback) => {
    const b = createEpgBuilder(chans, NOW - 2 * H, NOW + 24 * H, 100, 10000, cf, undefined, fallback);
    guide(b, 'TF1.fr', ['TF1'], [NOW]);
    guide(b, 'Cherie25.fr', ['RMC Life'], []); // listed, no programmes (as in FR1)
    guide(b, 'Chérie.25.fr', ['Chérie 25'], [NOW]);
    guide(b, 'France.3.-.Côte.d\'Azur.fr', ['France 3 - Côte d\'Azur'], [NOW]);
    guide(b, 'France.3.-.Basse-Normandie.fr', ['France 3 - Basse-Normandie'], [NOW]);
    guide(b, 'TVMonaco.fr', ['TVMonaco'], [NOW]);
    guide(b, 'Téva.fr', ['Téva'], [NOW]);
    guide(b, 'Teva.Other.fr', ['Something else'], [NOW]);
    guide(b, 'Arryadia.fr', ['Arryadia'], [NOW]);
    return b.finish(NOW).payload;
  };
  const before = run(false);
  const after = run(true);
  assert.equal(epgKeyFor(before, tf1), 'tf1.fr');
  for (const c of chans) {
    const k0 = epgKeyFor(before, c);
    if (k0 !== null) { assert.equal(epgKeyFor(after, c), k0, c.name + ': an existing match is never replaced'); }
  }
  assert.equal(epgKeyFor(before, cherie), null);
  assert.equal(epgKeyFor(after, cherie), 'chérie.25.fr', 'accent folded');
  assert.equal(epgKeyFor(after, cherieId), 'chérie.25.fr', 'tvg-id without programmes: falls back to the name');
  assert.equal(epgKeyFor(after, f3), 'france.3.-.côte.d\'azur.fr');
  assert.equal(epgKeyFor(after, bn), 'france.3.-.basse-normandie.fr', 'reviewed regional abbreviation');
  assert.equal(epgKeyFor(after, monaco), 'tvmonaco.fr', 'reviewed word order');
  assert.equal(epgKeyFor(after, teva), 'téva.fr');
  assert.equal(epgKeyFor(after, tevaExact), 'teva.other.fr', 'exact tvg-id still wins');
  assert.equal(epgKeyFor(after, nope), null, 'no rewrite for an uncertain counterpart');
});

test('builder fallback keeps the country rule: an NL channel does not take a folded French name', () => {
  const nl = ch('NL - TEVA', { categoryId: 'nl' });
  const cf = channelCountryFn(CATS);
  const b = createEpgBuilder([nl], NOW - 2 * H, NOW + 24 * H, 100, 1000, cf, undefined, true);
  guide(b, 'Téva.fr', ['Téva'], [NOW]);
  assert.equal(epgKeyFor(b.finish(NOW).payload, nl), null);
});

test('time-shifted copies: +6H shows what the base showed 6 h earlier; base keeps a wider window; -4 the other way; no base, no copy', () => {
  const base = ch('MA - 2M MAROC ◉', { categoryId: 'ma' });
  const plus = ch('MA - 2M MAROC +6H', { categoryId: 'ma' });
  const tnt = ch('MA - M24', { categoryId: 'ma' });
  const minus = ch('MA - M24 -4', { categoryId: 'ma' });
  const orphan = ch('MA - LAAYOUNE HD +6H', { categoryId: 'ma' });
  const other = ch('FR - 2M MAROC +6H'); // other category: never takes the Moroccan base
  const chans = [base, plus, tnt, minus, orphan, other];
  const cf = channelCountryFn(CATS);
  const b = createEpgBuilder(chans, NOW - 2 * H, NOW + 24 * H, 1000, 100000, cf, () => true, true);
  const hours = []; for (let h = -9; h <= 30; h++) { hours.push(NOW + h * H); }
  guide(b, '2M.Maroc.fr', ['2M Maroc'], hours, '2M');
  guide(b, 'M24.TV.ae', ['M24 TV'], hours, 'M24');
  const p = b.finish(NOW).payload;
  const kb = epgKeyFor(p, base); const kp = epgKeyFor(p, plus);
  assert.equal(kb, '2m.maroc.fr');
  assert.equal(kp, 'shift:360:2m.maroc.fr');
  assert.equal(nowNext(p.ch[kp], NOW).now.title, '2M@14:00', '+6H copy at 20:00 shows the base programme of 14:00');
  assert.equal(nowNext(p.ch[kb], NOW).now.title, '2M@20:00', 'base itself unchanged');
  assert.ok(p.ch[kb].some((r) => r[0] * 60000 < NOW - 2 * H), 'base kept for the wider window (needed by the copy)');
  assert.ok(p.ch[kp].every((r) => (r[0] + r[1]) * 60000 > NOW - 2 * H && r[0] * 60000 < NOW + 24 * H), 'copy trimmed to the normal window');
  const km = epgKeyFor(p, minus);
  assert.equal(km, 'shift:-240:m24.tv.ae');
  assert.equal(nowNext(p.ch[km], NOW).now.title, 'M24@00:00', '-4 copy at 20:00 shows the base programme of 24:00');
  assert.equal(epgKeyFor(p, orphan), null, 'base without a guide: no copy');
  assert.equal(epgKeyFor(p, other), null, 'base of another category is not used');
  // The trimmed guide (hidden categories) keeps the copies.
  const pr = prunePayload(p, chans, []);
  assert.equal(epgKeyFor(pr, plus), 'shift:360:2m.maroc.fr');
  assert.ok(pr.ch['shift:360:2m.maroc.fr'].length > 0);
});

test('fallback=false reproduces the old matching exactly (no copies, no folded names)', () => {
  const base = ch('MA - 2M MAROC', { categoryId: 'ma' });
  const plus = ch('MA - 2M MAROC +6H', { categoryId: 'ma' });
  const cherie = ch('FR - CHERIE 25');
  const b = createEpgBuilder([base, plus, cherie], NOW - 2 * H, NOW + 24 * H, 100, 1000, channelCountryFn(CATS), () => true, false);
  guide(b, '2M.Maroc.fr', ['2M Maroc'], [NOW - 8 * H, NOW]);
  guide(b, 'Chérie.25.fr', ['Chérie 25'], [NOW]);
  const p = b.finish(NOW).payload;
  assert.equal(epgKeyFor(p, base), '2m.maroc.fr');
  assert.equal(epgKeyFor(p, plus), null);
  assert.equal(epgKeyFor(p, cherie), null);
  assert.equal(p.ch['2m.maroc.fr'].length, 1, 'no wider window without fallback');
});
