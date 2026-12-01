// 2026-12-01 ("The Secret Agent"): a file without a seek index is recognised from its own track table
// when playback starts, and seeking is switched off at once with the reason — instead of after a seek
// AVPlay never answers. Only a sure "no index" changes anything; unknown leaves seeking as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { probeWith } from '../../src/player/media-probe.ts';
import { createVodController } from '../../src/player/vod-controller.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createFakeEngine } from '../fakes/fake-engine.mjs';
import { createFakeClock } from '../fakes/fake-clock.mjs';

const MKV = readFileSync(new URL('../fixtures/media/lang.mkv', import.meta.url));
const read = (buf) => async (s, e) => ({ data: buf.subarray(s, Math.min(e + 1, buf.length)).toString('latin1'), total: buf.length });

/** Replaces the first occurrence of `from` (hex) with `to` (hex) in a copy of the file. */
function patched(from, to) {
  const b = Buffer.from(MKV);
  const at = b.indexOf(Buffer.from(from, 'hex'));
  assert.ok(at >= 0, 'pattern ' + from + ' present in the test file');
  Buffer.from(to, 'hex').copy(b, at);
  return b;
}

test('seek index: found in a normal MKV; "not listed" and "listed but missing" are both no index; no SeekHead = unknown; MP4 = unknown', async () => {
  assert.equal((await probeWith(read(MKV))).seekIndex, true);
  // The SeekHead entry for Cues (SeekID 53AB 84 1C53BB6B) points at another element ID: not listed.
  const notListed = await probeWith(read(patched('53ab841c53bb6b', '53ab841c53bb6c')));
  assert.equal(notListed.seekIndex, false);
  assert.ok(notListed.tracks.length > 0, 'tracks still read');
  // The Cues element itself is replaced: listed, but missing.
  const cuesPos = MKV.lastIndexOf(Buffer.from('1c53bb6b', 'hex'));
  const missing = Buffer.from(MKV);
  Buffer.from('ec', 'hex').copy(missing, cuesPos); // a Void element ID where the Cues should start
  assert.equal((await probeWith(read(missing))).seekIndex, false);
  // No SeekHead at all (its ID made unknown): nothing can be said.
  const noHead = await probeWith(read(patched('114d9b74', '114d9b75')));
  assert.ok(noHead === null || noHead.seekIndex === null, 'unknown, never "no index"');
  const mp4 = await probeWith(read(readFileSync(new URL('../fixtures/media/lang-fast.mp4', import.meta.url))));
  assert.equal(mp4.seekIndex, undefined);
});

async function play(seekIndex) {
  const fe = createFakeEngine();
  const clock = createFakeClock(0);
  fe.engine.timing = () => ({ positionMs: 5000, durationMs: 7200000 });
  const ctl = createVodController({
    engine: fe.engine, resolve: () => Promise.resolve({ url: 'http://example.invalid/m.mkv', type: 'mkv', live: false }),
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now, prepareTimeoutMs: 15000, log: createLogger(100),
    probe: () => Promise.resolve({ tracks: [], requests: 2, seekIndex })
  });
  ctl.play({ kind: 'xtream', id: '1', ext: 'mkv' });
  await new Promise((r) => setTimeout(r, 5));
  fe.prepared();
  fe.picture();
  await new Promise((r) => setTimeout(r, 5));
  return { fe, ctl, clock };
}

test('seek index: "no index" switches seeking off at start with its own reason; unknown or present leaves it on', async () => {
  const off = await play(false);
  assert.equal(off.ctl.state().seekable, false);
  assert.equal(off.ctl.state().noSeekIndex, true);
  off.ctl.seekTo(60000);
  off.clock.advance(1000);
  assert.equal(off.fe.calls.some((c) => c.op === 'seek'), false, 'no seek is sent to the player');
  for (const v of [true, null, undefined]) {
    const on = await play(v);
    assert.equal(on.ctl.state().seekable, true, String(v));
    assert.equal(on.ctl.state().noSeekIndex, false);
    on.ctl.seekTo(60000);
    on.clock.advance(1000);
    assert.ok(on.fe.calls.some((c) => c.op === 'seek'), 'seeking still works');
  }
  // The message names the reason, in every UI language.
  for (const lang of ['en', 'nl', 'fr', 'es', 'de']) {
    const t = createTranslator(lang);
    assert.notEqual(t('vod.noSeekIndexText'), 'vod.noSeekIndexText', lang);
    assert.notEqual(t('vod.noSeekIndexText'), t('vod.noSeekText'), lang);
  }
  assert.match(createTranslator('nl')('vod.noSeekIndexText'), /geen springindex/);
});
