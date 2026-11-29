// C8-C2: Settings → EliteStream guide service → "Activate this TV". Device-code activation against
// the EPG staging service (services/epg-activation.ts). Not the playlist / AI phone pairing: no QR
// relay, no end-to-end envelope; the TV shows a short code that the owner approves on the service's
// own page (Cloudflare Access). The device key never appears on screen or in a log.
//
// States: checking → idle | active | revoked | unknown-key | no-storage | off
//         idle → starting → waiting (code, address, QR, countdown; polls) → activated | expired | error
// Buttons follow the AI pairing screen (row, Left/Right, OK); Back closes and cancels the session.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ActivationError, ActivationSession, EpgActivation, PollResult } from '../services/epg-activation.ts';
import type { CloudSyncResult } from '../services/epg-cloud-sync.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import type { ButtonList } from '../components/button-list.ts';
import { qrImage } from '../components/qr-code.ts';
import { clear, h } from '../utils/dom.ts';

export const EPG_ACTIVATE_SCREEN = 'epg-activate';
const QR_MAX_PX = 360;

export interface EpgActivateDeps {
  doc: Document;
  t: Translate;
  activation: EpgActivation;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  /** C8-C3 (test): downloads the guide data the visible channels need; absent = no button. */
  download?: () => Promise<CloudSyncResult>;
}

type State = 'checking' | 'off' | 'no-storage' | 'idle' | 'starting' | 'waiting' | 'activated' | 'active'
  | 'revoked' | 'unknown-key' | 'expired' | 'error' | 'removed' | 'downloading' | 'downloaded' | 'dl-error';

/** C8-C3: one line about a guide download (counts only; no channel names, no key). */
export function downloadText(t: Translate, r: CloudSyncResult): string {
  if (r.ok) {
    return t('epgc.dl.done', { countries: r.countries, dir: r.directoryChannels, matched: r.matched, of: r.localChannels, files: r.downloaded, reused: r.reused, kb: Math.round(r.chars / 1024), amb: r.ambiguous });
  }
  if (r.error === 'revoked') { return t('epgc.revoked'); }
  if (r.error === 'unauthorized') { return t('epgc.unknownKey'); }
  if (r.error === 'no-key' || r.error === 'off') { return t('epgc.notActivated'); }
  if (r.error === 'bad-data' || r.error === 'parse') { return t('epgc.dl.bad'); }
  if (r.error === 'storage' || r.error === 'too-large') { return t('epgc.dl.storage'); }
  return activationErrorText(t, (r.error || 'network') as ActivationError, r.retryAfterMs || 0);
}

/** User-facing text for an error; never contains the key, the device code or a URL with secrets. */
export function activationErrorText(t: Translate, e: ActivationError, retryAfterMs: number): string {
  if (e === 'network' || e === 'unavailable') { return t('epgc.err.network'); }
  if (e === 'timeout') { return t('epgc.err.timeout'); }
  if (e === 'rate-limited') { return t('epgc.err.rateLimited', { s: Math.max(1, Math.ceil(retryAfterMs / 1000)) || 10 }); }
  if (e === 'server') { return t('epgc.err.server'); }
  if (e === 'key-not-saved') { return t('epgc.err.keyNotSaved'); }
  if (e === 'off') { return t('epgc.off'); }
  if (e === 'no-secure-storage') { return t('epgc.noStorage'); }
  return t('epgc.err.other', { code: e });
}

export function createEpgActivateScreen(d: EpgActivateDeps, nav: Router): Screen {
  const t = d.t;
  const a = d.activation;
  let alive = true;
  let state: State = 'checking';
  let note = '';
  let session: ActivationSession | null = null;
  let pollTimer: unknown = null;
  let tickTimer: unknown = null;
  let retrying = false;

  const statusEl = h(d.doc, 'div', { className: 'ss-message ss-pair__status' });
  const step1 = h(d.doc, 'div', { className: 'ss-pair__hint' });
  const addr = h(d.doc, 'div', { className: 'ss-pair__time' });
  const img = h(d.doc, 'img', { className: 'ss-pair__qr', attrs: { alt: '' } }) as HTMLImageElement;
  const step2 = h(d.doc, 'div', { className: 'ss-pair__hint' });
  const code = h(d.doc, 'div', { className: 'ss-pair__code' });
  const timeLine = h(d.doc, 'div', { className: 'ss-pair__time' });
  const box = h(d.doc, 'div', { className: 'ss-pair__box' }, [step1, addr, img, step2, code, timeLine]);
  const btnBox = h(d.doc, 'div', { className: 'ss-pair__buttons' });
  let buttons: ButtonList = createButtonList(d.doc, [], true);
  let actions: Array<() => void> = [];

  const focus = createFocusManager(function (_z, index, focused) { buttons.setFocused(index, focused); });
  focus.register({ id: 'buttons', kind: 'row', size: function () { return buttons.size(); }, neighbours: {}, onSelect: function (i) { if (actions[i]) { actions[i](); } } });

  function setButtons(list: Array<{ label: string; run: () => void }>): void {
    clear(btnBox);
    const labels: string[] = [];
    actions = [];
    for (let i = 0; i < list.length; i++) { labels.push(list[i].label); actions.push(list[i].run); }
    buttons = createButtonList(d.doc, labels, true);
    btnBox.appendChild(buttons.element);
    if (list.length) { focus.focus('buttons', 0); buttons.setFocused(0, true); }
  }

  function stopTimers(): void {
    if (pollTimer !== null) { d.clearTimer(pollTimer); pollTimer = null; }
    if (tickTimer !== null) { d.clearTimer(tickTimer); tickTimer = null; }
  }
  function endSession(): void {
    stopTimers();
    if (session) { session.cancel(); session = null; }
  }
  function close(): void {
    endSession();
    alive = false;
    nav.pop();
  }

  function render(): void {
    const waiting = state === 'waiting';
    box.style.display = waiting ? 'block' : 'none';
    if (waiting && session) {
      const left = Math.max(0, session.expiresAt - d.now());
      const mm = Math.floor(left / 60000);
      const ss = Math.floor((left % 60000) / 1000);
      step1.textContent = t('epgc.step1');
      addr.textContent = session.verificationUri;
      step2.textContent = t('epgc.step2');
      code.textContent = session.userCode;
      timeLine.textContent = t('epgc.expires', { time: mm + ':' + (ss < 10 ? '0' : '') + ss });
    }
    const ok = state === 'activated' || state === 'active' || state === 'removed' || state === 'downloaded';
    const bad = state === 'error' || state === 'expired' || state === 'revoked' || state === 'unknown-key' || state === 'no-storage' || state === 'off' || state === 'dl-error';
    statusEl.className = 'ss-message ss-pair__status' + (ok ? ' ss-tone--ok' : bad ? ' ss-tone--error' : '');
    statusEl.textContent =
      state === 'checking' ? t('epgc.checking') :
      state === 'off' ? t('epgc.off') :
      state === 'no-storage' ? t('epgc.noStorage') :
      state === 'idle' ? t('epgc.notActivated') :
      state === 'starting' ? t('epgc.starting') :
      state === 'waiting' ? (retrying ? t('epgc.retrying') : t('epgc.waiting')) :
      state === 'activated' ? t('epgc.activated') :
      state === 'active' ? t('epgc.active') :
      state === 'revoked' ? t('epgc.revoked') :
      state === 'unknown-key' ? t('epgc.unknownKey') :
      state === 'expired' ? t('epgc.expired') :
      state === 'removed' ? t('epgc.keyRemoved') :
      state === 'downloading' ? t('epgc.dl.running') :
      note;
  }

  function go(s: State): void {
    if (!alive) { return; }
    state = s;
    const closeBtn = { label: t('common.close'), run: close };
    if (s === 'idle' || s === 'removed') { setButtons([{ label: t('epgc.start'), run: start }, closeBtn]); }
    else if (s === 'waiting') { setButtons([{ label: t('common.cancel'), run: cancel }, { label: t('epgc.newCode'), run: start }]); }
    else if (s === 'expired') { setButtons([{ label: t('epgc.newCode'), run: start }, closeBtn]); }
    else if (s === 'error') { setButtons([{ label: t('common.retry'), run: start }, closeBtn]); }
    // A failed download never offers "Try again" of the registration: only status, download, key.
    else if (s === 'activated' || s === 'active' || s === 'downloaded' || s === 'dl-error') {
      const list = [closeBtn, { label: t('epgc.check'), run: check }];
      if (d.download) { list.push({ label: t('epgc.dl.button'), run: download }); }
      list.push({ label: t('epgc.removeKey'), run: removeKey });
      setButtons(list);
    }
    else if (s === 'downloading') { setButtons([]); }
    else if (s === 'revoked' || s === 'unknown-key') { setButtons([{ label: t('epgc.removeKey'), run: removeKey }, closeBtn]); }
    else if (s === 'checking' || s === 'starting') { setButtons([]); }
    else { setButtons([closeBtn]); }
    render();
  }

  function fail(e: ActivationError, retryAfterMs: number): void {
    endSession();
    note = activationErrorText(t, e, retryAfterMs);
    go(e === 'off' ? 'off' : e === 'no-secure-storage' ? 'no-storage' : 'error');
  }

  function schedulePoll(ms: number): void {
    if (pollTimer !== null) { d.clearTimer(pollTimer); }
    pollTimer = d.setTimer(function () { pollTimer = null; poll(); }, ms);
  }

  function onPoll(r: PollResult): void {
    if (!alive || !session) { return; }
    if (r.state === 'cancelled') { return; }
    if (r.state === 'activated') { endSession(); go('activated'); return; }
    if (r.state === 'expired') { endSession(); go('expired'); return; }
    if (r.state === 'pending' || r.state === 'slow-down') { retrying = false; render(); schedulePoll(session.intervalMs()); return; }
    // Network, timeout, rate limit, server error while waiting: recoverable, keep polling until expiry.
    if (r.error === 'network' || r.error === 'timeout' || r.error === 'server' || r.error === 'rate-limited') {
      retrying = true; render();
      schedulePoll(Math.max(session.intervalMs(), r.retryAfterMs));
      return;
    }
    fail(r.error, r.retryAfterMs);
  }

  function poll(): void {
    if (!alive || !session) { return; }
    if (d.now() >= session.expiresAt) { endSession(); go('expired'); return; }
    session.poll().then(onPoll, function () { onPoll({ state: 'error', error: 'network', retryAfterMs: 0 }); });
  }

  function tick(): void {
    tickTimer = null;
    if (!alive || state !== 'waiting' || !session) { return; }
    if (d.now() >= session.expiresAt) { endSession(); go('expired'); return; }
    render();
    tickTimer = d.setTimer(tick, 1000);
  }

  function start(): void {
    endSession();
    retrying = false;
    go('starting');
    a.start().then(function (r) {
      if (!alive) { if (r.ok) { r.session.cancel(); } return; }
      if (!r.ok) { fail(r.error, r.retryAfterMs); return; }
      session = r.session;
      try { const q = qrImage(session.verificationUri, QR_MAX_PX, 'M'); img.src = q.uri; img.style.width = q.px + 'px'; img.style.height = q.px + 'px'; } catch (e) { img.style.display = 'none'; }
      go('waiting');
      schedulePoll(session.intervalMs());
      tickTimer = d.setTimer(tick, 1000);
    }, function () { fail('network', 0); });
  }

  function cancel(): void {
    endSession();
    go('idle');
  }

  function check(): void {
    go('checking');
    a.check().then(function (r) {
      if (!alive) { return; }
      if (r.state === 'active') { go('active'); }
      else if (r.state === 'no-key') { go('idle'); }
      else if (r.state === 'revoked') { go('revoked'); }
      else if (r.state === 'unauthorized') { go('unknown-key'); }
      else { fail(r.error, 0); }
    }, function () { fail('network', 0); });
  }

  function removeKey(): void {
    a.removeKey().then(function () { go('removed'); }, function () { note = t('epgc.err.keyNotSaved'); go('error'); });
  }

  function download(): void {
    const dl = d.download;
    if (!dl) { return; }
    go('downloading');
    dl().then(function (r) {
      if (!alive) { return; }
      note = downloadText(t, r);
      if (r.ok) { go('downloaded'); }
      else if (r.error === 'revoked') { go('revoked'); }
      else if (r.error === 'unauthorized') { go('unknown-key'); }
      else { go('dl-error'); }
    }, function () { if (alive) { note = t('epgc.err.network'); go('dl-error'); } });
  }

  function first(): void {
    if (!a.enabled()) { go('off'); return; }
    if (!a.secureStorage()) { go('no-storage'); return; }
    // Local only: a stored key is checked with the service only when the user presses "Check status".
    a.hasKey().then(function (has) { if (alive) { go(has ? 'activated' : 'idle'); } }, function () { go('idle'); });
  }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-live ss-set ss-pair' }, [
        h(d.doc, 'div', { className: 'ss-live__header' }, [h(d.doc, 'div', { className: 'ss-live__title', text: t('epgc.title') })]),
        h(d.doc, 'div', { className: 'ss-message', text: t('epgc.intro') }),
        h(d.doc, 'div', { className: 'ss-pair__panel' }, [box, statusEl, btnBox])
      ]));
      render();
      first();
    },
    onShow: function () { /* static */ },
    onHide: function () { /* Tizen stops JavaScript while hidden; timers resume on return */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'left' || e.key === 'right') { focus.move(e.key); }
      else if (e.key === 'ok') { focus.select(); }
      return true;
    },
    onBack: function () { endSession(); alive = false; return false; }, // the router closes the screen
    destroy: function () { endSession(); alive = false; }
  };
}
