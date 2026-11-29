// Phase 1b (EPG Cloud): the dev-only channel census exports names, categories and counts only —
// never stream addresses, URL prefixes, user agents, logos or stream ids — and the PC report tool
// turns it into statistics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildCensus } from '../../src/dev/channel-census.ts';

const SECRET_PREFIX = 'http://provider.example:8080/live/demo_user/demo_pass_9f3k/';
const payload = {
  v: 1,
  c: [['c1', 'NL | Algemeen', 0], ['c2', 'FR | General', 0], ['c3', 'XXX Adult', 1], ['c4', 'Empty', 0]],
  p: [SECRET_PREFIX, 'http://logos.example/'],
  u: ['SecretAgent/1.0'],
  r: [
    ['9001', 1, 'NL - NPO 1 HD', 0, 1, 'npo1.png', 'NPO.1.nl', 1, '0', '9001.ts', 0, 3, 0, -1],
    ['9002', 2, 'NL - NPO 1 FHD', 0, 1, 'npo1.png', '', 1, '0', '9002.ts', 0, 0, -1, -1],
    ['9003', 3, 'NL - NPO 1 +1', 0, -1, '', '', 1, '0', '9003.ts', 0, 0, -1, -1],
    ['9004', 4, 'FR - TF1 FHD', 1, -1, '', 'TF1.fr', 1, '0', '9004.ts', 0, 0, -1, -1],
    ['9005', 5, '##### FRANCE #####', 1, -1, '', '', 1, '0', '9005.ts', 0, 0, -1, -1],
    ['9006', 6, 'Secret adult name', 2, -1, '', 'adult.id', 1, '0', '9006.ts', 1, 0, -1, -1]
  ]
};

test('census: names, categories and counts only; no addresses, prefixes, agents, logos or stream ids', () => {
  const b = buildCensus(payload, ['c2'], 'm3u', 1764331200000, (r) => (r === 0 ? 1 : 0), 3);
  const json = JSON.stringify(b);
  for (const bad of ['provider.example', 'demo_pass_9f3k', 'demo_user', 'logos.example', 'SecretAgent', '9001', '9001.ts', 'npo1.png', 'Secret adult name', 'adult.id']) {
    assert.equal(json.includes(bad), false, 'must not contain ' + bad);
  }
  assert.deepEqual(b.summary.totals, { channels: 6, categories: 4, categoriesWithChannels: 3, enabledCategories: 2, enabledChannels: 4, displayedChannels: 3, withTvgId: 3, withCatchup: 1 });
  assert.deepEqual(b.rows[0], ['NL - NPO 1 HD', 0, 'NPO.1.nl', 3, 1, 1]);
  assert.deepEqual(b.rows[3], ['FR - TF1 FHD', 1, 'TF1.fr', 0, 0, -1], 'hidden category: enabled 0, guide unknown');
  assert.deepEqual(b.rows[5], [null, 2, '', 0, 1, 0], 'adult: no name, no tvg-id');
  assert.equal(b.summary.categories[2].adult, true);
});

test('census report: statistics, variants, duplicates and name matching from a sink log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'census-'));
  const sink = join(dir, 'sink');
  const guides = join(dir, 'guides');
  mkdirSync(sink);
  mkdirSync(guides);
  const b = buildCensus(payload, ['c2'], 'm3u', 1764331200000, () => 0, 3);
  const lines = [
    JSON.stringify({ msg: 'census summary', data: b.summary }),
    JSON.stringify({ msg: 'census rows', data: { part: 1, of: 1, from: 0, rows: b.rows } })
  ];
  writeFileSync(join(sink, '2026-11-28.jsonl'), lines.join('\n') + '\n');
  writeFileSync(join(guides, 'NL1.xml.gz'), gzipSync(Buffer.from('<tv><channel id="NPO.1.nl"><display-name>NPO 1</display-name></channel></tv>')));
  const script = fileURLToPath(new URL('../../scripts/census-report.mjs', import.meta.url));
  execFileSync(process.execPath, [script, '--sink', sink, '--out', dir, '--guides', guides], { stdio: 'pipe' });
  const md = readFileSync(join(dir, 'docs', 'EPG-CHANNEL-CENSUS.md'), 'utf8');
  assert.match(md, /All channels in the playlist \| 6 \|/);
  assert.match(md, /Enabled channels \| 4 \|/);
  assert.match(md, /Category separators \(not channels\) \| 1 \|/);
  assert.match(md, /Time-shifted \(\+1, \+6H…\) \| 1 \|/);
  assert.match(md, /\| NL \| Dutch \| 3 \| 3 \|/, 'NL row: 3 channels, all enabled');
  assert.match(md, /tvg-id appears exactly in these guides: 1/);
  const ev = JSON.parse(readFileSync(join(dir, 'docs', 'evidence', 'channel-census.json'), 'utf8'));
  assert.equal(ev.rows.length, 6);
  assert.equal(JSON.stringify(ev).includes('demo_pass'), false);
});
