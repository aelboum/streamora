// C8-C3: "Download guide data (test)" on the activation screen. Only shown when the TV is activated;
// the result line has counts only; a failed download never offers to start a new registration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../../src/navigation/router.ts';
import { createDomHost } from '../../src/app/dom-host.ts';
import { createTranslator } from '../../src/i18n/strings.ts';
import { createLogger } from '../../src/utils/log.ts';
import { createEpgActivateScreen, downloadText, EPG_ACTIVATE_SCREEN } from '../../src/screens/epg-activate-screen.ts';
import { createFakeDocument } from '../fakes/fake-dom.mjs';

const tick = () => new Promise((r) => setTimeout(r, 5));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) { await tick(); } };
const t = createTranslator('en');
const RESULT = { ok: true, countries: 2, directoryChannels: 4, localChannels: 6, matched: 4, ambiguous: 1, downloaded: 8, reused: 0, removed: 0, chars: 20480, ms: 5 };

function setup(o) {
  const doc = createFakeDocument();
  const router = createRouter(createDomHost(doc, doc.body), createLogger(50));
  let starts = 0;
  const activation = {
    enabled: () => true, secureStorage: () => true, hasKey: () => Promise.resolve(o.hasKey),
    start: () => { starts++; return Promise.resolve({ ok: false, error: 'network', retryAfterMs: 0 }); },
    check: () => Promise.resolve({ state: 'active' }), removeKey: () => Promise.resolve(), deviceAuthorization: () => Promise.resolve(null)
  };
  let calls = 0;
  const download = o.download === null ? undefined : () => { calls++; return Promise.resolve(o.download); };
  router.register(EPG_ACTIVATE_SCREEN, (_p, nav) => createEpgActivateScreen({ doc, t, activation, now: Date.now, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h), download }, nav));
  router.push(EPG_ACTIVATE_SCREEN);
  const buttons = () => doc.body.findAll('ss-button').map((b) => b.textContent);
  const focused = () => doc.body.findAll('ss-button').filter((b) => /is-focused/.test(b.className)).map((b) => b.textContent)[0];
  const press = async (label) => {
    for (let i = 0; i < 6 && focused() !== label; i++) { router.handleKey({ key: 'right', repeat: false, heldMs: 0, code: 0 }); }
    assert.equal(focused(), label);
    router.handleKey({ key: 'ok', repeat: false, heldMs: 0, code: 0 });
    await settle();
  };
  return { doc, buttons, press, calls: () => calls, starts: () => starts };
}

test('download button only when activated; result shows counts only', async () => {
  const idle = setup({ hasKey: false, download: RESULT });
  await settle();
  assert.equal(idle.buttons().includes('Download guide data (test)'), false, 'not activated: no download button');
  const s = setup({ hasKey: true, download: RESULT });
  await settle();
  assert.ok(s.buttons().includes('Download guide data (test)'));
  await s.press('Download guide data (test)');
  assert.equal(s.calls(), 1);
  const text = s.doc.body.textContent;
  assert.match(text, /Guide data: 2 countries, 4 channels in the service, 4 of your 6 channels matched \(1 unclear, skipped\)\. 8 files downloaded, 0 reused, 20 KB\./);
  const none = setup({ hasKey: true, download: null });
  await settle();
  assert.equal(none.buttons().includes('Download guide data (test)'), false, 'no sync available: no button');
});

test('a failed download keeps the TV activated: no "Try again" of the registration', async () => {
  for (const [err, re] of [['bad-data', /incomplete or damaged/], ['network', /No connection to the guide service/], ['storage', /could not be stored/], ['rate-limited', /Too many attempts/]]) {
    const s = setup({ hasKey: true, download: { ...RESULT, ok: false, error: err, retryAfterMs: 10000 } });
    await settle();
    await s.press('Download guide data (test)');
    assert.match(s.doc.body.textContent, re, err);
    assert.equal(s.buttons().includes('Try again'), false, err + ': no registration retry offered');
    assert.ok(s.buttons().includes('Download guide data (test)'));
    assert.equal(s.starts(), 0, 'no registration started');
  }
  const r = setup({ hasKey: true, download: { ...RESULT, ok: false, error: 'revoked' } });
  await settle();
  await r.press('Download guide data (test)');
  assert.match(r.doc.body.textContent, /The owner has removed this TV/);
  assert.equal(downloadText(t, { ...RESULT, ok: false, error: 'unauthorized' }), t('epgc.unknownKey'));
});
