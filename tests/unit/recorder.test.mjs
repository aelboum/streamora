// Recording to a USB drive (2026-12-03): names, HLS lists, base64, the recorder and the drive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecorder, recordingInfo, recordingName, NO_DATA_MS, MAX_MS } from '../../src/services/recorder.ts';
import { absoluteUrl, parseMediaPlaylist } from '../../src/content/hls-list.ts';
import { createTizenRecordDrive, encodeBase64, RECORD_NAME_RE } from '../../src/app/platform/tizen-record-drive.ts';
import { createFakeClock, flush } from '../fakes/fake-clock.mjs';

const SECRET = 'http://h.invalid/live/user9/pass9/1.m3u8';
const quiet = () => { const out = []; const w = (m, d, e) => out.push(JSON.stringify([m, d, e && e.message])); return { out, info: w, warn: w, error: w, debug: w }; };
const channel = { id: '7', num: 1, name: 'NPO 1 HD', categoryId: 'a', adult: false, streamRef: { kind: 'xtream', type: 'live', id: '7' } };
const list = (from, n, extra = '') => '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:' + from + '\n' + extra + Array.from({ length: n }, (_, i) => '#EXTINF:10,\nseg' + (from + i) + '.ts').join('\n');

function drive({ state = 'ready', failAfter = Infinity } = {}) {
  const files = {};
  let writes = 0;
  return {
    files, setState(s) { state = s; },
    check: () => Promise.resolve(state),
    create(n) { if (n in files) { return Promise.reject(new Error('recording exists')); } files[n] = 0; return Promise.resolve(); },
    append(n, b) { writes++; if (writes > failAfter) { return Promise.reject(new Error('write failed (IOError)')); } files[n] += b.length; return Promise.resolve(); },
    list: () => Promise.resolve(Object.keys(files).map((n) => ({ name: n, size: files[n] }))),
    remove(n) { delete files[n]; return Promise.resolve(); },
    uri: (n) => Promise.resolve('file:///' + n)
  };
}
/** server.list / server.seg answer each request; null = a failed request. */
function setup(server, driveOpts) {
  const clock = createFakeClock(new Date(2026, 11, 3, 20, 15).getTime());
  const urls = [];
  const d = drive(driveOpts);
  const log = quiet();
  let low = false;
  const saved = [];
  const rec = createRecorder({
    saved: (x) => saved.push(x), drive: d, log, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, memoryLow: () => low,
    resolve: () => Promise.resolve(server.none ? null : { url: SECRET, type: 'hls', live: true }),
    xhrFactory: () => {
      const x = {
        status: 0, responseText: '', timeout: 0, open(m, u) { x.url = u; urls.push(u); },
        abort() { x.dead = true; if (x.onabort) { x.onabort(); } },
        send() {
          if (server.hang) { return; }
          clock.setTimer(() => {
            if (x.dead) { return; }
            const seg = /seg(\d+)/.exec(x.url);
            const r = seg ? server.seg(+seg[1]) : server.list();
            if (r === null) { x.onerror(); return; }
            x.status = 200;
            if (seg) { x.response = r.buffer; } else { x.responseText = r; }
            x.onload();
          }, 50);
        }
      };
      return x;
    }
  });
  const go = async (ms) => { for (let i = 0; i < ms / 250; i++) { clock.advance(250); for (let k = 0; k < 4; k++) { await flush(); } } };
  return { rec, saved, d, go, urls, log, setLow: (v) => { low = v; }, clock };
}
const ts = (n = 1000) => { const b = new Uint8Array(n); b[0] = 0x47; return b; };

test('record: names are safe for every drive and can be read back', () => {
  const at = new Date(2026, 11, 3, 20, 15).getTime();
  const n = recordingName(at, 'NPO 1 │ HD é/\\:*?', 'Journaal: 20.00 uur "live"', 1);
  assert.ok(RECORD_NAME_RE.test(n), n);
  assert.equal(n.indexOf('2026-12-03 2015 NPO 1 HD'), 0);
  assert.equal(recordingInfo(n, 5).at, at);
  assert.ok(/ p2\.ts$/.test(recordingName(at, 'A', '', 2)));
  assert.ok(RECORD_NAME_RE.test(recordingName(at, 'القناة', 'عنوان', 1)));
  assert.equal(recordingInfo('rec30.ts', 1).title, 'rec30');
  assert.equal(RECORD_NAME_RE.test('../x.ts'), false);
});

test('record: HLS lists: sequence, addresses, best variant, encryption', () => {
  const l = parseMediaPlaylist(list(5, 2), 'http://h/a/b/c.m3u8?t=1');
  assert.deepEqual(l.segments.map((s) => [s.seq, s.dur, s.url]), [[5, 10, 'http://h/a/b/seg5.ts'], [6, 10, 'http://h/a/b/seg6.ts']]);
  assert.equal(parseMediaPlaylist('<html>', 'http://h/'), null);
  const m = parseMediaPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=9,BANDWIDTH=100\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900\n/hi.m3u8\n', 'http://h/a/x.m3u8');
  assert.equal(m.variant, 'http://h/hi.m3u8');
  assert.equal(parseMediaPlaylist(list(1, 1, '#EXT-X-KEY:METHOD=AES-128,URI="k"\n'), 'http://h/').unsupported, true);
  assert.equal(parseMediaPlaylist(list(1, 1, '#EXT-X-MAP:URI="i.mp4"\n'), 'http://h/').unsupported, true);
  assert.equal(absoluteUrl('http://h', 'x.ts'), 'http://h/x.ts');
  assert.equal(absoluteUrl('https://h/a', '//g/x.ts'), 'https://g/x.ts');
});

test('record: the table encoder equals base64 for every rest', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 255, 1000]) {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) { b[i] = (i * 37 + 200) & 255; }
    assert.equal(encodeBase64(b), Buffer.from(b).toString('base64'));
  }
});

test('record: segments are written once each, in order; stop keeps the file; URLs are not logged', async () => {
  let from = 1;
  const t = setup({ list: () => list(from, 4), seg: () => ts() });
  t.rec.start('p', channel, 'Journaal');
  await t.go(2000);
  assert.equal(t.rec.state().phase, 'recording');
  assert.equal(t.rec.state().seconds, 20, 'the live edge: two segments');
  from = 3;
  await t.go(6000);
  assert.equal(t.rec.state().seconds, 40);
  const segs = t.urls.filter((u) => /seg/.test(u)).map((u) => +/seg(\d+)/.exec(u)[1]);
  assert.deepEqual(segs, [3, 4, 5, 6]);
  assert.equal(t.rec.state().missing, 0);
  t.rec.start('p', channel, 'again'); // ignored
  const name = t.rec.file();
  t.rec.stop();
  await t.go(1000);
  assert.deepEqual([t.rec.state().phase, t.rec.state().end], ['idle', 'stopped']);
  assert.equal(t.d.files[name], 4000);
  assert.equal(t.log.out.join('').indexOf('user9'), -1);
  const n = t.urls.length;
  await t.go(5000);
  assert.equal(t.urls.length, n, 'nothing runs after stop');
});

test('record: a failed segment is tried again, then counted as missing; gaps too; a restarted server goes on', async () => {
  let from = 1;
  const tries = {};
  const t = setup({ list: () => list(from, 4), seg: (n) => { tries[n] = (tries[n] || 0) + 1; return n === 4 ? null : ts(); } });
  t.rec.start('p', channel, '');
  await t.go(3000);
  assert.equal(tries[4], 2);
  assert.equal(t.rec.state().missing, 1);
  from = 8; // 5, 6 and 7 are gone
  await t.go(5000);
  assert.equal(t.rec.state().missing, 4);
  from = 1; // counting again
  const s = t.rec.state().seconds;
  await t.go(8000);
  assert.ok(t.rec.state().phase === 'recording' && t.rec.state().seconds >= s);
  t.rec.stop();
  await t.go(500);
});

test('record: no drive, no stream, encryption, not MPEG-TS, a full drive, memory, silence and the limit end it with a reason', async () => {
  const ends = async (server, opts, after) => {
    const t = setup(server, opts);
    t.rec.start('p', channel, '');
    await t.go(3000);
    if (after) { await after(t); }
    return [t.rec.state().phase, t.rec.state().end, Object.keys(t.d.files).length];
  };
  let from = 1;
  const good = { list: () => list(from++, 3), seg: () => ts() };
  assert.deepEqual(await ends(good, { state: 'absent' }), ['idle', 'no-usb', 0]);
  assert.deepEqual(await ends({ none: true }), ['idle', 'no-stream', 0]);
  assert.deepEqual(await ends({ list: () => 'nope' }), ['idle', 'no-stream', 0]);
  assert.deepEqual(await ends({ list: () => list(1, 2, '#EXT-X-KEY:METHOD=AES-128\n') }), ['idle', 'format', 0]);
  assert.deepEqual(await ends({ list: () => list(1, 2), seg: () => new Uint8Array(10) }), ['idle', 'format', 0], 'an empty file is removed');
  assert.deepEqual(await ends(good, { failAfter: 1 }), ['idle', 'write', 1], 'what was written stays');
  assert.deepEqual(await ends(good, {}, async (t) => { t.setLow(true); await t.go(30000); }), ['idle', 'memory', 1]);
  let dead = false;
  assert.deepEqual(await ends({ list: () => (dead ? null : list(1, 2)), seg: () => ts() }, {}, async (t) => { dead = true; await t.go(NO_DATA_MS + 10000); }), ['idle', 'connection', 1]);
  assert.deepEqual(await ends(good, {}, async (t) => { t.clock.advance(MAX_MS); await t.go(8000); }), ['idle', 'limit', 1]);
});

test('record: stop while a request hangs; the same minute gives a second file', async () => {
  const server = { list: () => list(1, 2), seg: () => ts() };
  const t = setup(server);
  t.rec.start('p', channel, 'X');
  await t.go(2000);
  server.hang = true;
  await t.go(5000);
  t.rec.stop();
  await t.go(250);
  assert.equal(t.rec.state().phase, 'idle');
  server.hang = false;
  t.rec.start('p', channel, 'X');
  await t.go(2000);
  t.rec.stop();
  await t.go(500);
  assert.equal(Object.keys(t.d.files).length, 2);
});

test('record drive: pieces of 262,143 bytes, one stream per append, names checked, no drive rejects', async () => {
  const files = {};
  let mounted = true;
  const opens = [];
  const dir = {
    resolve(n) { if (!(n in files)) { throw { name: 'NotFoundError' }; } return file(n); },
    createFile(n) { files[n] = []; return file(n); },
    deleteFile(p, ok) { delete files[p]; ok(); },
    listFiles(ok) { ok(Object.keys(files).map(file)); }
  };
  const file = (n) => ({
    name: n, fullPath: n, isFile: true, fileSize: files[n].reduce((a, b) => a + b, 0), toURI: () => 'file:///' + n,
    openStream(m, ok) { opens.push(m); ok({ writeBase64(s) { files[n].push(Buffer.from(s, 'base64').length); }, close() { opens.push('close'); } }); }
  });
  const fs = {
    listStorages(ok) { ok([{ label: 'usb', type: 'EXTERNAL', state: mounted ? 'MOUNTED' : 'REMOVED' }]); },
    resolve(l, ok) { ok({ resolve: () => dir }); }
  };
  const d = createTizenRecordDrive(fs, (f) => setImmediate(f));
  assert.equal(await d.check(), 'ready');
  await d.create('a.ts');
  await assert.rejects(d.create('a.ts'), /exists/);
  await d.append('a.ts', new Uint8Array(600000));
  assert.deepEqual(files['a.ts'], [262143, 262143, 75714]);
  assert.deepEqual(opens, ['a', 'close']);
  files['other.srt'] = [];
  assert.deepEqual(await d.list(), [{ name: 'a.ts', size: 600000 }]);
  assert.equal(await d.uri('a.ts'), 'file:///a.ts');
  await assert.rejects(d.append('../a.ts', new Uint8Array(1)), /name/);
  await d.remove('a.ts');
  assert.equal(await d.uri('a.ts'), null);
  mounted = false;
  assert.equal(await d.check(), 'absent');
  assert.deepEqual(await d.list(), []);
  await assert.rejects(d.append('a.ts', new Uint8Array(1)), /USB/);
});

// ------------------------------------------------------------------ screens
import { createRecordingsScreen } from '../../src/screens/recordings-screen.ts';
import { createRecordingPlayer } from '../../src/screens/recording-player.ts';
import { createPlayerScreen } from '../../src/screens/player-screen.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';

function fakeRecorder() {
  const cbs = [];
  const r = {
    calls: [], drive: drive(), s: { phase: 'idle', playlistId: '', channelId: '', channel: '', seconds: 0, bytes: 0, missing: 0, until: 0, end: '' }, name: '',
    state: () => r.s, active: () => r.s.phase !== 'idle', file: () => r.name,
    start(p, c, t) { r.calls.push(['start', p, c.id, t]); }, stop() { r.calls.push(['stop']); },
    onChange(cb) { cbs.push(cb); return () => cbs.splice(cbs.indexOf(cb), 1); },
    set(p) { r.s = { ...r.s, ...p }; cbs.slice().forEach((c) => c(r.s)); }, cbs
  };
  return r;
}
const t = createTranslator('en');
const key = (s, k) => s.onKey({ key: k, repeat: false });

test('record: stops by itself at the given time, also without anybody asking', async () => {
  let n = 1;
  const t = setup({ list: () => list(n++, 3), seg: () => ts() });
  t.rec.start('p', channel, 'Film', { start: 123, until: t.clock.now() + 60000 });
  await t.go(50000);
  assert.equal(t.rec.state().phase, 'recording');
  await t.go(20000);
  assert.deepEqual([t.rec.state().phase, t.rec.state().end], ['idle', 'done']);
  assert.deepEqual(t.saved, [{ playlistId: 'p', channelId: '7', title: 'Film', start: 123, files: Object.keys(t.d.files) }]);
});

test('record: a write that never answers ends the recording instead of blocking its stop', async () => {
  const t = setup({ list: () => list(1, 3), seg: () => ts() });
  t.d.append = () => new Promise(() => {});
  t.rec.start('p', channel, '');
  await t.go(5000);
  t.rec.stop();
  assert.equal(t.rec.state().phase, 'stopping');
  await t.go(40000);
  assert.equal(t.rec.state().phase, 'idle');
});

test('recordings screen: scheduled and missed ones first with their reason; deleting asks', async () => {
  const doc = createFakeDocument();
  const r = fakeRecorder();
  r.drive.setState('absent');
  const at = new Date(2026, 11, 4, 20, 30).getTime();
  let jobs = [
    { playlistId: 'p', channelId: '7', channel: 'NPO', title: 'Film', start: at, end: at + 3600000, state: 'set', reason: '' },
    { playlistId: 'p', channelId: '7', channel: 'NPO', title: 'Old', start: at - 9e6, end: at - 6e6, state: 'missed', reason: 'closed' },
    { playlistId: 'p', channelId: '7', channel: 'NPO', title: 'Half', start: at - 9e6, end: at - 6e6, state: 'partial', reason: 'write' }];
  let changed = null;
  const schedule = { list: () => jobs, remove: (p, c, st) => { jobs = jobs.filter((j) => j.start !== st); changed(); }, onChange: (f) => { changed = f; return () => {}; } };
  const seen = [];
  const s = createRecordingsScreen({ doc, t, recorder: r, schedule }, { openOverlay: (i, p) => seen.push(p), push: () => assert.fail('nothing to play') });
  const root = doc.createElement('div');
  s.mount({ element: root }); s.onShow();
  for (let i = 0; i < 6; i++) { await flush(); }
  const text = root.textContent;
  assert.match(text, /Scheduled {2}· {2}NPO {2}· {2}04-12-2026 {2}20:30–21:30/);
  assert.match(text, /Missed\. EliteStream was closed/);
  assert.match(text, /Not complete\. Recording stopped: the USB drive is full/);
  assert.match(text, /No USB drive found/);
  key(s, 'ok');
  assert.equal(seen[0].buttons[0].label, 'Cancel');
  assert.equal(jobs.length, 3);
  seen[0].buttons[1].run();
  assert.equal(jobs.length, 2);
  assert.ok(root.textContent.indexOf('Film') < 0);
});

test('recordings screen: newest first, OK plays, delete asks with Cancel first, the running one is stopped instead', async () => {
  const doc = createFakeDocument();
  const r = fakeRecorder();
  r.drive.files['2026-12-01 2000 Old.ts'] = 5e6;
  r.drive.files['2026-12-03 2000 New.ts'] = 2e9;
  const seen = { overlays: [], pushed: [] };
  const nav = { openOverlay: (i, p) => seen.overlays.push(p), push: (i, p) => seen.pushed.push([i, p]) };
  const s = createRecordingsScreen({ doc, t, recorder: r }, nav);
  const root = doc.createElement('div');
  s.mount({ element: root });
  s.onShow();
  for (let i = 0; i < 6; i++) { await flush(); }
  const titles = () => root.findAll('ss-recs__title').filter((x) => x.textContent).map((x) => x.textContent);
  assert.deepEqual(titles().slice(0, 2), ['New', 'Old']);
  assert.ok(/2\.0 GB/.test(root.textContent));
  key(s, 'ok');
  assert.deepEqual(seen.pushed, [['recording-player', { name: '2026-12-03 2000 New.ts', title: 'New' }]]);
  key(s, 'down');
  key(s, 'right');
  assert.equal(seen.overlays[0].buttons[0].label, 'Cancel');
  assert.equal(Object.keys(r.drive.files).length, 2, 'nothing is deleted before the answer');
  seen.overlays[0].buttons[1].run();
  for (let i = 0; i < 6; i++) { await flush(); }
  assert.deepEqual(Object.keys(r.drive.files), ['2026-12-03 2000 New.ts']);
  r.name = '2026-12-03 2000 New.ts';
  r.set({ phase: 'recording', channel: 'NPO', seconds: 65 });
  for (let i = 0; i < 6; i++) { await flush(); }
  assert.ok(/1:05/.test(root.textContent));
  key(s, 'red');
  assert.equal(Object.keys(r.drive.files).length, 1);
  seen.overlays[1].buttons[1].run();
  assert.deepEqual(r.calls, [['stop']]);
  r.name = '';
  r.drive.setState('absent');
  s.onShow();
  for (let i = 0; i < 6; i++) { await flush(); }
  assert.ok(root.textContent.indexOf('No USB drive found') >= 0);
  s.destroy();
  assert.equal(r.cbs.length, 0);
});

test('recording player: plays, seeks in steps, pauses, returns at the end and stops the player', () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(0);
  const calls = [];
  let cb = null;
  let st = { phase: 'playing', positionMs: 10000, durationMs: 100000, seekable: true, bufferPercent: 0 };
  const ctl = {
    play: () => calls.push('play'), seekTo: (m) => calls.push('seek ' + m), togglePause: () => calls.push('pause'), retry: () => calls.push('retry'), stop: () => calls.push('stop'),
    suspend() {}, restore() {}, tick() {}, state: () => st, onChange(f) { cb = f; return () => {}; }, destroy: () => calls.push('destroy')
  };
  let pops = 0;
  const s = createRecordingPlayer({ doc, t, lifecycle: { on: () => () => {} }, createController: () => ctl, setTimer: clock.setTimer, clearTimer: clock.clearTimer }, { name: 'a.ts', title: 'A' }, { pop: () => { pops++; } });
  s.mount({ element: doc.createElement('div') });
  key(s, 'left');
  key(s, 'right');
  key(s, 'ok');
  assert.deepEqual(calls, ['play', 'seek 0', 'seek 40000', 'pause']);
  st = { ...st, phase: 'error' };
  key(s, 'ok');
  st = { ...st, phase: 'ended' };
  cb(st);
  cb(st);
  assert.equal(pops, 1);
  s.destroy();
  assert.deepEqual(calls.slice(-2), ['retry', 'destroy']);
  assert.equal(clock.pending(), 0);
});

test('player: Red starts, a second press within 5 s stops; ▶ in the list does the same; adult channels are refused; badge and reason', () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(0);
  const r = fakeRecorder();
  const chs = [channel, { ...channel, id: '8', adult: true }];
  const ctl = { state: () => ({ phase: 'playing' }), onChange: () => () => {}, select() {}, selectNow() {}, retry() {}, togglePause() {}, stop() {}, suspend() {}, restore() {}, destroy() {} };
  const make = (rec) => createPlayerScreen({
    doc, t, epg: { nowNext: () => ({ now: { title: 'News', start: 0, end: 1 }, next: null }) }, lifecycle: { on: () => () => {} },
    createController: () => ctl, setTimer: clock.setTimer, clearTimer: clock.clearTimer, recorder: rec
  }, { playlistId: 'p', index: { channels: chs, all: () => [0, 1] }, list: [0, 1], pos: 0 }, {});
  const s = make(r);
  const root = doc.createElement('div');
  s.mount({ element: root });
  key(s, 'red');
  assert.deepEqual(r.calls, [['start', 'p', '7', 'News']]);
  r.set({ phase: 'recording', channel: 'NPO 1 HD', seconds: 61 });
  assert.equal(root.findAll('ss-recbadge')[0].textContent, '● REC 1:01  NPO 1 HD');
  key(s, 'red');
  clock.advance(6000);
  key(s, 'red');
  assert.equal(r.calls.length, 1, 'too late: asked again');
  key(s, 'ok'); // the channel list
  key(s, 'right');
  assert.deepEqual(r.calls[1], ['stop']);
  r.set({ phase: 'idle', end: 'write' });
  assert.ok(/full or was removed/.test(root.textContent));
  assert.ok(/is-hidden/.test(root.findAll('ss-recbadge')[0].className));
  key(s, 'up');
  key(s, 'red');
  assert.equal(r.calls.length, 2, 'adult channel');
  s.destroy();
  assert.equal(r.cbs.length, 0);
  const plain = make(null);
  plain.mount({ element: doc.createElement('div') });
  assert.equal(key(plain, 'red'), false, 'without a recorder nothing changes');
  plain.destroy();
});

// ------------------------------------------------------------------ one connection (2026-12-03)
import { createRouter } from '../../src/navigation/router.ts';
import { createLivePreview } from '../../src/screens/live-preview.ts';

test('record: every list comes from one session; a dead session is renewed and announced; none after the end', async () => {
  const clock = createFakeClock(1e6);
  let token = 0;
  let from = 1;
  let dead = false;
  const asked = [];
  const rec = createRecorder({
    drive: drive(), log: quiet(), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, memoryLow: () => false,
    resolve: () => Promise.resolve({ url: SECRET, type: 'hls', live: true }),
    xhrFactory: () => {
      const x = { status: 0, responseText: '', open(m, u) { x.url = u; }, abort() {}, send() {
        clock.setTimer(() => {
          if (/seg/.test(x.url)) { x.status = 200; x.response = ts().buffer; x.onload(); return; }
          asked.push(x.url);
          if (x.url === SECRET) { token++; dead = false; x.responseURL = 'http://n.invalid/s' + token + '.m3u8'; } else { x.responseURL = x.url; }
          if (dead) { x.status = 403; x.onload(); return; }
          x.status = 200; x.responseText = list(from, 3); x.onload();
        }, 20);
      } };
      return x;
    }
  });
  const go = async (ms) => { for (let i = 0; i < ms / 250; i++) { clock.advance(250); for (let k = 0; k < 4; k++) { await flush(); } } };
  rec.start('p', channel, '');
  await go(2000);
  assert.equal(rec.session('p', '7'), 'http://n.invalid/s1.m3u8');
  assert.equal(rec.session('p', '8'), '');
  assert.equal(rec.session('q', '7'), '');
  from = 2;
  await go(8000);
  assert.equal(asked.filter((u) => u === SECRET).length, 1, 'the channel address is asked once');
  const told = [];
  rec.onChange(() => told.push(rec.session('p', '7')));
  dead = true;
  from = 3;
  await go(12000);
  assert.equal(rec.session('p', '7'), 'http://n.invalid/s2.m3u8');
  assert.ok(told.indexOf('http://n.invalid/s2.m3u8') >= 0);
  assert.equal(rec.state().phase, 'recording');
  // A list that answers but never moves on is renewed as well.
  await go(32000);
  assert.ok(token >= 3);
  rec.stop();
  assert.equal(rec.session('p', '7'), '');
  await go(1000);
});

test('player: follows the recording session once, also a new one; asks before another channel; nothing while hidden or paused', () => {
  const doc = createFakeDocument();
  const clock = createFakeClock(0);
  const r = fakeRecorder();
  const calls = [];
  let phase = 'playing';
  let life = null;
  let paint = null;
  const text = (ph) => { paint({ ...st(), phase: ph, ready: false }); return root.findAll('ss-player__status')[0].textContent; };
  let url = '';
  let busy = false;
  const asks = [];
  const st = () => ({ phase, bufferPercent: 0, error: phase === 'error' ? 'connection' : null, attempt: 0, startupMs: 0, ready: true, channel: null });
  const ctl = { state: st, onChange: (f) => { paint = f; return () => {}; }, select: (c) => calls.push('select ' + c.id), selectNow: (c) => calls.push('now ' + c.id), retry: () => calls.push('retry'), togglePause() {}, stop() {}, suspend() {}, restore() {}, destroy() {} };
  const link = { session: (p, c) => (c === '7' ? url : ''), busy: (p, c) => busy && c !== '7', ask: (run) => asks.push(run) };
  const s = createPlayerScreen({
    doc, t, epg: { nowNext: () => ({ now: { title: 'News', start: 0, end: 1 }, next: null }) }, lifecycle: { on: (f) => { life = f; return () => {}; } },
    createController: () => ctl, setTimer: clock.setTimer, clearTimer: clock.clearTimer, recorder: r, recLink: link
  }, { playlistId: 'p', index: { channels: [channel, { ...channel, id: '8' }], all: () => [0, 1] }, list: [0, 1], pos: 0 }, {});
  const root = doc.createElement('div');
  s.mount({ element: root });
  url = 's1';
  busy = true;
  r.set({ phase: 'recording', channel: 'NPO' });
  r.set({ seconds: 10 });
  assert.deepEqual(calls, ['now 7', 'retry'], 'one switch');
  assert.match(text('loading'), /Recording is starting/);
  assert.match(text('buffering'), /Recording is starting/);
  assert.equal(text('playing'), '');
  assert.doesNotMatch(text('loading'), /Recording is starting/, 'only the first opening');
  phase = 'paused';
  url = 's2';
  r.set({ seconds: 20 });
  phase = 'playing';
  life('hidden');
  r.set({ seconds: 30 });
  assert.equal(calls.length, 2);
  life('visible');
  r.set({ seconds: 40 });
  assert.equal(calls.length, 2, 'restore tuned the new session itself');
  url = 's3';
  r.set({ seconds: 50 });
  assert.equal(calls.length, 3);
  assert.doesNotMatch(text('loading'), /Recording is starting/, 'a new session later is no start');
  key(s, 'up');
  assert.equal(calls.length, 3, 'not tuned before the answer');
  assert.equal(asks.length, 1);
  busy = false;
  asks[0]();
  assert.equal(calls[3], 'now 8');
  s.destroy();
});

test('router: a refused push changes nothing; preview: a blocked channel opens no stream', () => {
  const layer = () => ({ element: {}, show() {}, hide() {}, remove() {} });
  const router = createRouter({ createLayer: layer }, quiet());
  let made = 0;
  router.register('a', () => { made++; return { mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => false, destroy() {} }; });
  router.setPushGuard((id, p) => !p.no);
  assert.equal(router.push('a', { no: true }), false);
  assert.equal(made, 0);
  assert.equal(router.push('a'), true);
  const doc = createFakeDocument();
  let created = 0;
  const pv = createLivePreview({ doc, t, engine: { setRect() {} }, blocked: (c) => c.id !== '7', createController: () => { created++; return { onChange: () => () => {}, select() {}, destroy() {}, state: () => ({ phase: 'idle' }) }; } });
  pv.show({ ...channel, id: '8' }, true);
  assert.equal(created, 0);
  pv.show(channel, true);
  assert.equal(created, 1);
  pv.destroy();
});
