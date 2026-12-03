// Plays one recording from the USB drive (2026-12-03). Remote: ◀▶ or Rewind/FF 30 s back/forward ·
// OK, Play/Pause pause and resume (error: try again) · any other key shows the bar · Back stops.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { Lifecycle } from '../app/lifecycle.ts';
import type { Translate } from '../i18n/strings.ts';
import type { VodController, VodState } from '../player/vod-controller.ts';
import { formatTime } from './vod-player-screen.ts';
import { h } from '../utils/dom.ts';

export interface RecordingPlayerDeps {
  doc: Document;
  t: Translate;
  lifecycle: Lifecycle;
  /** A controller whose source is the named file. */
  createController: (name: string) => VodController;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
}

const STEP_MS = 30000;
const HIDE_MS = 4000;

export function createRecordingPlayer(d: RecordingPlayerDeps, p: { name: string; title: string }, nav: Router): Screen {
  const t = d.t;
  const ctl = d.createController(p.name);
  let offState: (() => void) | null = null;
  let offLife: (() => void) | null = null;
  let tick: unknown = null;
  let hide: unknown = null;
  let ended = false;
  let coveredAt = -1; // >= 0: another screen lies over this one
  const status = h(d.doc, 'div', { className: 'ss-player__status is-empty' });
  const fill = h(d.doc, 'div', { className: 'ss-vbar__fill' });
  const left = h(d.doc, 'div', { className: 'ss-vbar__time ss-vbar__time--left' });
  const right = h(d.doc, 'div', { className: 'ss-vbar__time' });
  const bar = h(d.doc, 'div', { className: 'ss-vbar' }, [
    h(d.doc, 'div', { className: 'ss-vbar__top' }, [h(d.doc, 'div', { className: 'ss-vbar__title', text: p.title })]),
    h(d.doc, 'div', { className: 'ss-vbar__bottom' }, [
      h(d.doc, 'div', { className: 'ss-vbar__track' }, [fill]),
      h(d.doc, 'div', { className: 'ss-vbar__line' }, [left, h(d.doc, 'div', { className: 'ss-vod__spacer' }), right])
    ])
  ]);

  function transparent(on: boolean): void {
    const els = [d.doc.documentElement, d.doc.body];
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (el) { el.className = el.className.replace(/ ?ss-playing/g, '') + (on ? ' ss-playing' : ''); }
    }
  }
  function show(): void {
    bar.className = 'ss-vbar';
    if (hide !== null) { d.clearTimer(hide); }
    hide = d.setTimer(function () {
      hide = null;
      if (ctl.state().phase === 'playing') { bar.className = 'ss-vbar is-hidden'; }
    }, HIDE_MS);
  }
  function render(s: VodState): void {
    const pct = s.durationMs > 0 ? Math.max(0, Math.min(100, s.positionMs / s.durationMs * 100)) : 0;
    fill.style.width = pct.toFixed(1) + '%';
    left.textContent = formatTime(s.positionMs) + (s.durationMs > 0 ? ' / ' + formatTime(s.durationMs) : '');
    right.textContent = s.phase === 'paused' ? t('player.paused') : '';
    const text = s.phase === 'loading' ? t('player.loading') : s.phase === 'buffering' ? t('player.buffering', { pct: Math.round(s.bufferPercent) })
      : s.phase === 'error' ? t('rec.playError') : '';
    status.textContent = text;
    status.className = 'ss-player__status' + (s.phase === 'error' ? ' ss-player__status--error' : '') + (text ? '' : ' is-empty');
    if (s.phase === 'ended' && !ended) { ended = true; nav.pop(); }
  }
  function seek(delta: number): void {
    const s = ctl.state();
    if (s.seekable && s.durationMs > 0) { ctl.seekTo(Math.max(0, Math.min(s.durationMs - 1000, s.positionMs + delta))); }
    show();
  }
  function loop(): void { tick = d.setTimer(function () { ctl.tick(); loop(); }, 1000); }

  return {
    mount: function (layer: HostLayer) {
      const root = layer.element as HTMLElement;
      root.className += ' ss-layer--video';
      root.appendChild(h(d.doc, 'div', { className: 'ss-player' }, [status, bar]));
      transparent(true);
      offState = ctl.onChange(render);
      offLife = d.lifecycle.on(function (e) {
        if (e === 'hidden') { ctl.suspend(); }
        if (e === 'visible') { ctl.restore(); }
      });
      ctl.play({ kind: 'url', url: 'recording' });
      loop();
      show();
    },
    onShow: function () {
      transparent(true);
      if (coveredAt >= 0) { const at = coveredAt; coveredAt = -1; ctl.reopen(at); }
    },
    onHide: function () {
      if (coveredAt < 0) { coveredAt = ctl.resumePoint(); }
      ctl.stop();
    },
    onKey: function (e: RemoteKeyEvent) {
      switch (e.key) {
        case 'left': case 'rewind': seek(-STEP_MS); return true;
        case 'right': case 'fastForward': seek(STEP_MS); return true;
        case 'ok': case 'play': case 'pause': case 'playPause':
          if (ctl.state().phase === 'error') { ctl.retry(); } else { ctl.togglePause(); }
          show();
          return true;
        case 'back': return false;
        default: show(); return true;
      }
    },
    onBack: function () { ctl.stop(); return false; },
    destroy: function () {
      transparent(false);
      if (tick !== null) { d.clearTimer(tick); }
      if (hide !== null) { d.clearTimer(hide); }
      if (offState) { offState(); }
      if (offLife) { offLife(); }
      ctl.destroy();
    }
  };
}
