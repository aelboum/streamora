// AI-08: AI programme information. Request building (task, language, what is sent), the dialog
// (thinking, answer with provider and model, AI guess label, "not set up", errors with Try again,
// Back / Close, late answers dropped), and opening it from the TV guide (Red, ▲ to the button).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../../src/navigation/router.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { privacyViolation } from '../../src/ai/ai-manager.ts';
import { aiInfoRequest, cleanGuideText, createAiInfoOverlay, AI_INFO_SCREEN, AI_INFO_CACHE, AI_INFO_TTL_MS } from '../../src/screens/ai-info-overlay.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';

const tick = () => new Promise((r) => setTimeout(r, 5));
const BACK = { key: 'back', repeat: false, heldMs: 0, code: 0 };

test('AI-08 request: summary with a description, AI guess without; reply language; only channel, title and description sent', () => {
  const p = { channel: 'News One HD', title: 'Evening News', start: Date.UTC(2026, 10, 27, 19), end: Date.UTC(2026, 10, 27, 20), desc: 'The day in review. More at https://news.example/x?user=a&password=b or mail tips@news.example. Ref ' + 'A'.repeat(48) };
  const s = aiInfoRequest(p, 'nl');
  assert.equal(s.task, 'epg.summary');
  assert.match(s.req.system, /Reply in Dutch/);
  assert.match(s.req.system, /Use only the facts in the given description/);
  assert.match(s.req.prompt, /^Channel: News One HD\nProgramme: Evening News\nDescription: The day in review\./);
  assert.doesNotMatch(s.req.prompt, /https|news\.example|tips@|AAAA/, 'addresses, e-mail and long tokens removed');
  assert.doesNotMatch(s.req.prompt, /19:00|2026/, 'no start time: a repeat of the programme hits the cache');
  assert.equal(privacyViolation(s.req.prompt), false, 'passes the manager privacy guard');
  assert.equal(privacyViolation(s.req.system), false);
  assert.equal(s.req.temperature, 0.3);
  assert.ok(!s.req.json, 'plain text answer');
  const e = aiInfoRequest({ ...p, desc: '' }, 'de');
  assert.equal(e.task, 'epg.enrich');
  assert.match(e.req.system, /Reply in German/);
  assert.match(e.req.system, /If you do not recognise it/);
  assert.match(e.req.system, /Never invent/);
  assert.equal(e.req.prompt, 'Channel: News One HD\nProgramme: Evening News');
  for (const [l, name] of [['en', 'English'], ['fr', 'French'], ['es', 'Spanish'], ['xx', 'English']]) {
    assert.match(aiInfoRequest(p, l).req.system, new RegExp('Reply in ' + name));
  }
  assert.equal(cleanGuideText('  a   b\n c ', 100), 'a b c');
  assert.equal(cleanGuideText('one two three', 9), 'one two', 'cut at a word');
  assert.equal(cleanGuideText('Login password: hunter2 now', 100), 'Login now');
  assert.equal(cleanGuideText('see www.example.org today', 100), 'see today');
  assert.equal(AI_INFO_CACHE, 'epg-ai');
  assert.equal(AI_INFO_TTL_MS, 7 * 24 * 3600000);
});

function harness(ai, lang = 'en') {
  const log = createLogger(200);
  const doc = createFakeDocument();
  const t = createTranslator(lang);
  const router = createRouter(createDomHost(doc, doc.body), log.child('router'));
  router.register('base', () => ({ mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => true, destroy() {} }));
  router.register(AI_INFO_SCREEN, (p, nav) => createAiInfoOverlay({ doc, t, ai }, p, nav));
  router.resetTo('base', {});
  const key = (k) => router.handleKey({ key: k, repeat: false, heldMs: 0, code: 0 });
  const dialog = () => doc.body.findAll('ss-dialog--aiinfo')[0];
  const focusedText = () => { const f = dialog().findAll('is-focused'); return f.length ? f[0].textContent : ''; };
  return { router, key, dialog, focusedText, doc };
}

function fakeAi(answers) {
  const calls = [];
  return {
    calls,
    manager: {
      runTask(task, req, opts) {
        calls.push({ task, req, opts });
        const a = answers.shift();
        return typeof a === 'function' ? a() : Promise.resolve(a);
      }
    },
    registry: { descriptor: (id) => (id === 'gemini' ? { name: 'Google Gemini' } : null) }
  };
}

const OK = (text, extra = {}) => ({ ok: true, text, provider: 'gemini', model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, cached: false, fallback: false, ...extra });
const PROG = { channel: 'News One HD', title: 'Evening News', start: new Date(2026, 10, 27, 19, 0).getTime(), end: new Date(2026, 10, 27, 20, 30).getTime(), desc: 'The day in review.' };

test('AI-08 dialog: thinking, then the answer with provider and model; cache options; Close and Back close it', async () => {
  const ai = fakeAi([OK('  Daily news round-up.  ', { model: 'gemini-3.5-flash-lite' }), OK('Again.')]);
  const x = harness(ai);
  x.router.openOverlay(AI_INFO_SCREEN, PROG);
  assert.match(x.dialog().textContent, /Thinking…/);
  assert.match(x.dialog().textContent, /Evening News/);
  assert.match(x.dialog().textContent, /News One HD · 19:00 – 20:30/);
  await tick();
  const txt = x.dialog().textContent;
  assert.match(txt, /Daily news round-up\./);
  assert.match(txt, /AI summary of the guide description\. Generated by AI \(Google Gemini · gemini-3\.5-flash-lite\)/);
  assert.equal(ai.calls.length, 1, 'one request per opening');
  assert.equal(ai.calls[0].task, 'epg.summary');
  assert.deepEqual(ai.calls[0].opts, { cache: 'epg-ai', ttlMs: 7 * 24 * 3600000 });
  assert.equal(x.focusedText(), 'Close');
  x.key('ok');
  assert.equal(x.doc.body.findAll('ss-dialog--aiinfo').length, 0, 'Close closes the dialog');
  x.router.openOverlay(AI_INFO_SCREEN, PROG);
  await tick();
  x.router.handleKey(BACK);
  assert.equal(x.doc.body.findAll('ss-dialog--aiinfo').length, 0, 'Back closes the dialog');
  assert.equal(x.router.overlay(), null);
  assert.deepEqual(x.router.stack(), ['base'], 'the screen behind stays');
});

test('AI-08 dialog: AI guess label without a description; answer in the UI language', async () => {
  const ai = fakeAi([OK('Weerbericht.', { cached: true })]);
  const x = harness(ai, 'nl');
  x.router.openOverlay(AI_INFO_SCREEN, { ...PROG, title: 'Weer', desc: '' });
  await tick();
  assert.equal(ai.calls[0].task, 'epg.enrich');
  assert.match(ai.calls[0].req.system, /Reply in Dutch/);
  assert.match(x.dialog().textContent, /AI-gok op basis van alleen de titel\. Kan onjuist zijn\. Gemaakt door AI \(Google Gemini · m\)/);
});

test('AI-08 dialog: not set up (each setup code and no AI engine) shows where to switch it on; nothing to ask about', async () => {
  for (const code of ['disabled', 'no-consent', 'no-credentials', 'no-key-store', 'no-route']) {
    const x = harness(fakeAi([{ ok: false, code, status: 0, retryAfterMs: 0, provider: '' }]));
    x.router.openOverlay(AI_INFO_SCREEN, PROG);
    await tick();
    assert.match(x.dialog().textContent, /AI is not set up\. Switch it on in Settings → AI Intelligence/, code);
    assert.equal(x.dialog().findAll('ss-button').length, 1, code + ': Close only');
  }
  const none = harness(null);
  none.router.openOverlay(AI_INFO_SCREEN, PROG);
  assert.match(none.dialog().textContent, /AI is not set up/);
  const ai = fakeAi([]);
  const empty = harness(ai);
  empty.router.openOverlay(AI_INFO_SCREEN, { ...PROG, title: '' });
  assert.match(empty.dialog().textContent, /There is no programme here to ask about\./);
  assert.equal(ai.calls.length, 0, 'nothing sent without a programme');
});

test('AI-08 dialog: errors offer Try again, which asks again; a late answer after closing is dropped', async () => {
  const ai = fakeAi([{ ok: false, code: 'quota', status: 429, retryAfterMs: 0, provider: 'gemini' }, OK('Second try.')]);
  const x = harness(ai);
  x.router.openOverlay(AI_INFO_SCREEN, PROG);
  await tick();
  assert.match(x.dialog().textContent, /quota is used up/);
  assert.deepEqual(x.dialog().findAll('ss-button').map((b) => b.textContent), ['Close', 'Try again']);
  x.key('right');
  x.key('ok');
  assert.match(x.dialog().textContent, /Thinking…/);
  await tick();
  assert.match(x.dialog().textContent, /Second try\./);
  assert.equal(ai.calls.length, 2);

  let release;
  const slow = fakeAi([() => new Promise((r) => { release = r; })]);
  const y = harness(slow);
  y.router.openOverlay(AI_INFO_SCREEN, PROG);
  y.router.handleKey(BACK);
  assert.equal(y.doc.body.findAll('ss-dialog--aiinfo').length, 0, 'Back closes while thinking');
  release(OK('Too late.'));
  await tick();
  assert.doesNotMatch(y.doc.body.textContent, /Too late/);
});

test('AI-08 TV guide: Red opens AI info for the focused programme; ▲ on the first channel focuses the button, OK opens, ▼ returns', async () => {
  const { createTvGuideScreen } = await import('../../src/screens/tv-guide-screen.ts');
  const { createChannelIndex } = await import('../../src/content/channel-index.ts');
  const log = createLogger(500);
  const doc = createFakeDocument();
  const router = createRouter(createDomHost(doc, doc.body), log.child('router'));
  const at = (hh, mm) => new Date(2026, 10, 24, hh, mm, 0).getTime();
  const now = () => at(20, 10);
  const mk = (id, num, name) => ({ id, num, name, categoryId: '1', adult: false, streamRef: { kind: 'url', url: 'http://x/' + id } });
  const idx = createChannelIndex({ categories: [{ id: '1', name: 'All', section: 'live', count: 2, adult: false }], channels: [mk('a', 1, 'One'), mk('b', 2, 'Two')] });
  const data = { a: [{ start: at(19, 0), end: at(20, 30), title: 'Evening News', desc: 'The day in review.' }, { start: at(20, 30), end: at(21, 0), title: 'Weather' }], b: [] };
  const epg = {
    status: () => ({ state: 'ready', playlistId: 'p1', builtAt: 0, channels: 1, programmes: 2, refreshing: false, shortEpg: false }),
    load: () => Promise.resolve(),
    programmes: (c, from, to) => (data[c.id] || []).filter((p) => p.end > from && p.start < to),
    shortEpg: () => Promise.resolve([])
  };
  const opened = [];
  router.register('tv-guide', (p, nav) => createTvGuideScreen({ doc, t: createTranslator('en'), epg, now, setTimer: () => 0, clearTimer: () => {} }, p, nav));
  router.register(AI_INFO_SCREEN, (p) => { opened.push(p); return { mount() {}, onShow() {}, onHide() {}, onKey: () => true, onBack: () => false, destroy() {} }; });
  router.register('player', () => ({ mount() {}, onShow() {}, onHide() {}, onKey: () => false, onBack: () => false, destroy() {} }));
  router.resetTo('tv-guide', { playlistId: 'p1', index: idx, list: [0, 1], pos: 0 });
  const key = (k) => router.handleKey({ key: k, repeat: false, heldMs: 0, code: 0 });
  await tick();
  assert.match(doc.body.textContent, /Red AI info/, 'hint mentions the Red key');
  key('red');
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0], { channel: 'One', title: 'Evening News', start: at(19, 0), end: at(20, 30), desc: 'The day in review.' });
  router.handleKey(BACK);
  assert.equal(router.overlay(), null);
  key('right');
  key('up');
  const btn = () => doc.body.findAll('ss-guide__ai')[0].findAll('ss-button')[0];
  assert.match(btn().className, /is-focused/, '▲ on the first channel focuses "AI info"');
  assert.equal(doc.body.findAll('ss-guide__cell').filter((c) => /is-focused/.test(c.className)).length, 0, 'grid shows no focus meanwhile');
  key('left');
  key('ok');
  assert.equal(opened.length, 2);
  assert.equal(opened[1].title, 'Weather', 'the programme focused before ▲');
  assert.equal(opened[1].desc, '');
  router.handleKey(BACK);
  key('down');
  assert.doesNotMatch(btn().className, /is-focused/);
  assert.match(doc.body.findAll('ss-guide__cell').filter((c) => /is-focused/.test(c.className))[0].textContent, /Weather/);
  key('left');
  key('ok');
  assert.deepEqual(router.stack(), ['tv-guide', 'player'], 'OK on the programme on now still watches');
  router.pop();
  key('down');
  key('red');
  assert.equal(opened[2].channel, 'Two');
  assert.equal(opened[2].title, '', 'no programme: the dialog says there is nothing to ask about');
});
