// Phone touch controls over the live and movie / episode players (multi-device Android P2, owner's
// choice "touch layer"). The players keep all playback logic; this layer only calls their
// TouchPlayerApi (screens/player-touch.ts).
//   Tap the picture: show / hide the controls (they hide after HIDE_MS while playing).
//   Movies / episodes: ⟲10 · play/pause · 10⟳, a seek bar to drag (the jump happens on release),
//     double tap on the left / right third: −10 s / +10 s; subtitles & audio, episodes.
//   Live: previous channel · play/pause · next channel, the channel list.
//   ← (top left) is the remote's Back; a tap beside an open sheet / channel list closes it.
//   On an error the middle button tries again.
// The layer is marked data-touch="native": taps are clicks, not steered remote keys. Android only.
import type { Translate } from '../../i18n/strings.ts';
import type { TouchControls, TouchPlayerApi } from '../player-touch.ts';
import { createIcon, setIcon } from '../../components/brand.ts';
import { formatTime } from '../vod-player-screen.ts';
import { h } from '../../utils/dom.ts';

export const HIDE_MS = 4000;
/** Two taps on the same side within this time = a double tap (seek). */
export const DOUBLE_TAP_MS = 300;
export const SKIP_MS = 10000;

export function createPhonePlayerControls(doc: Document, t: Translate, api: TouchPlayerApi): TouchControls {
  const live = api.live;
  let visible = true;
  let hideTimer: unknown = null;
  let tapTimer: unknown = null;
  let flashTimer: unknown = null;
  let lastTap = 0;
  let lastSide = 0;
  let dragging = false;
  let dragMs = 0;

  function button(icon: string, cls: string, label: string, act: () => void): HTMLElement {
    const el = h(doc, 'div', { className: 'ss-ptouch__btn ' + cls, attrs: { role: 'button', 'aria-label': label, 'data-act': cls } }, [createIcon(doc, icon, '', 'ss-ptouch__icon')]);
    el.addEventListener('click', function (e: Event) {
      e.stopPropagation();
      act();
      show();
    }, false);
    return el;
  }

  const name = h(doc, 'div', { className: 'ss-ptouch__title' });
  const sub = h(doc, 'div', { className: 'ss-ptouch__sub' });
  const top = h(doc, 'div', { className: 'ss-ptouch__top' }, [
    button('back', 'ss-ptouch__back', 'Back', function () { api.back(); }),
    h(doc, 'div', { className: 'ss-ptouch__heading' }, [name, sub])
  ]);

  function main(): void {
    const ph = api.state().phase;
    api.key(ph === 'error' || ph === 'idle' ? 'ok' : 'playPause');
  }
  const mainBtn = button('pause', 'ss-ptouch__main', 'Play / pause', main);
  const mainIcon = mainBtn.childNodes[0] as HTMLElement;
  const left = live
    ? button('chevron', 'ss-ptouch__chdown', 'Previous channel', function () { api.key('chDown'); })
    : button('replay10', 'ss-ptouch__back10', '-10 s', function () { if (api.seekBy) { api.seekBy(-SKIP_MS); } });
  const right = live
    ? button('chevron', 'ss-ptouch__chup', 'Next channel', function () { api.key('chUp'); })
    : button('forward10', 'ss-ptouch__fwd10', '+10 s', function () { if (api.seekBy) { api.seekBy(SKIP_MS); } });
  const mid = h(doc, 'div', { className: 'ss-ptouch__mid' }, [left, mainBtn, right]);

  // Seek bar (movies / episodes).
  const fill = h(doc, 'div', { className: 'ss-ptouch__fill' });
  const knob = h(doc, 'div', { className: 'ss-ptouch__knob' });
  const bubble = h(doc, 'div', { className: 'ss-ptouch__bubble is-hidden' });
  const track = h(doc, 'div', { className: 'ss-ptouch__track' }, [h(doc, 'div', { className: 'ss-ptouch__rail' }, [fill, knob]), bubble]);
  const elapsed = h(doc, 'div', { className: 'ss-ptouch__time' });
  const remain = h(doc, 'div', { className: 'ss-ptouch__time ss-ptouch__time--right' });
  const tools = h(doc, 'div', { className: 'ss-ptouch__tools' });
  if (live) {
    tools.appendChild(button('list', 'ss-ptouch__channels', t('player.channels'), function () { api.key('channelList'); }));
  } else {
    if (api.tracks) { const tr = api.tracks; tools.appendChild(button('subtitles', 'ss-ptouch__tracks', 'Subtitles and audio', function () { tr(); })); }
    if (api.episodes) { const ep = api.episodes; tools.appendChild(button('list', 'ss-ptouch__episodes', t('vod.episodes'), function () { ep(); })); }
  }
  const bottom = h(doc, 'div', { className: 'ss-ptouch__bottom' }, live ? [tools] : [
    h(doc, 'div', { className: 'ss-ptouch__seek' }, [elapsed, track, remain]),
    tools
  ]);
  const flash = h(doc, 'div', { className: 'ss-ptouch__flash is-hidden' });
  const ui = h(doc, 'div', { className: 'ss-ptouch__ui' }, [top, mid, bottom]);
  const root = h(doc, 'div', { className: 'ss-ptouch' + (live ? ' ss-ptouch--live' : ''), attrs: { 'data-touch': 'native' } }, [ui, flash]);

  function clearHide(): void {
    if (hideTimer !== null) { api.clearTimer(hideTimer); hideTimer = null; }
  }
  function armHide(): void {
    clearHide();
    hideTimer = api.setTimer(function () {
      hideTimer = null;
      if (api.state().phase === 'playing' && !dragging) { setVisible(false); }
    }, HIDE_MS);
  }
  function setVisible(on: boolean): void {
    visible = on;
    paint();
  }
  function show(): void {
    setVisible(true);
    if (api.state().phase === 'playing') { armHide(); } else { clearHide(); }
  }
  function toggle(): void {
    // What is on screen counts: the controls may be hidden by a list that has closed since.
    if (ui.className.indexOf('is-hidden') < 0) { clearHide(); setVisible(false); } else { show(); }
  }

  function paint(): void {
    const busy = api.busy();
    ui.className = 'ss-ptouch__ui' + (visible && !busy ? '' : ' is-hidden');
    const s = api.state();
    name.textContent = api.title();
    sub.textContent = api.sub();
    setIcon(mainIcon, s.phase === 'error' ? 'replay' : (s.phase === 'paused' || s.phase === 'ended' || s.phase === 'idle' ? 'play' : 'pause'));
    if (live) { return; }
    const seekable = s.seekable && s.durationMs > 0;
    left.className = 'ss-ptouch__btn ss-ptouch__back10' + (s.seekable ? '' : ' is-disabled');
    right.className = 'ss-ptouch__btn ss-ptouch__fwd10' + (s.seekable ? '' : ' is-disabled');
    track.className = 'ss-ptouch__track' + (seekable ? '' : ' is-disabled');
    const at = dragging ? dragMs : s.positionMs;
    const pct = s.durationMs > 0 ? Math.max(0, Math.min(100, at * 100 / s.durationMs)) : 0;
    fill.style.width = pct.toFixed(1) + '%';
    knob.style.left = pct.toFixed(1) + '%';
    elapsed.textContent = s.durationMs > 0 || s.positionMs > 0 ? formatTime(at) : '';
    remain.textContent = s.durationMs > 0 ? '−' + formatTime(Math.max(0, s.durationMs - at)) : '';
    bubble.className = 'ss-ptouch__bubble' + (dragging ? '' : ' is-hidden');
    bubble.style.left = Math.max(8, Math.min(92, pct)).toFixed(1) + '%';
    bubble.textContent = formatTime(at);
  }

  // ---- seek bar: drag, the jump happens on release
  function msAt(x: number): number {
    const s = api.state();
    const r = track.getBoundingClientRect ? track.getBoundingClientRect() : null;
    if (!r || r.width <= 0 || s.durationMs <= 0) { return s.positionMs; }
    const f = Math.max(0, Math.min(1, (x - r.left) / r.width));
    return Math.min(Math.round(f * s.durationMs), Math.max(0, s.durationMs - 1000));
  }
  function canSeek(): boolean { const s = api.state(); return s.seekable && s.durationMs > 0 && !!api.seekTo; }
  track.addEventListener('touchstart', function (e: TouchEvent) {
    e.stopPropagation();
    if (!canSeek() || !e.touches || !e.touches.length) { return; }
    if (e.cancelable) { e.preventDefault(); }
    dragging = true;
    clearHide();
    dragMs = msAt(e.touches[0].clientX);
    paint();
  }, false);
  track.addEventListener('touchmove', function (e: TouchEvent) {
    if (!dragging || !e.touches || !e.touches.length) { return; }
    if (e.cancelable) { e.preventDefault(); }
    dragMs = msAt(e.touches[0].clientX);
    paint();
  }, false);
  function endDrag(): void {
    if (!dragging) { return; }
    dragging = false;
    if (api.seekTo) { api.seekTo(dragMs); }
    show();
  }
  track.addEventListener('touchend', function (e: TouchEvent) { e.stopPropagation(); endDrag(); }, false);
  track.addEventListener('touchcancel', function () { dragging = false; paint(); }, false);
  // A mouse or a plain tap without touch events: jump to the tapped point.
  track.addEventListener('click', function (e: MouseEvent) {
    e.stopPropagation();
    if (dragging || !canSeek() || !api.seekTo) { return; }
    api.seekTo(msAt(e.clientX));
    show();
  }, false);

  // ---- taps on the picture: show / hide; double tap left / right: skip
  function showFlash(text: string): void {
    flash.textContent = text;
    flash.className = 'ss-ptouch__flash';
    if (flashTimer !== null) { api.clearTimer(flashTimer); }
    flashTimer = api.setTimer(function () { flashTimer = null; flash.className = 'ss-ptouch__flash is-hidden'; }, 700);
  }
  root.addEventListener('click', function (e: MouseEvent) {
    // A tap beside an open sheet or channel list closes it (as Back does); the picture stays.
    if (api.busy()) { if (api.tapCloses()) { api.back(); } return; }
    const w = root.clientWidth || 0;
    const x = typeof e.clientX === 'number' ? e.clientX : 0;
    const side = live || w <= 0 ? 0 : (x < w / 3 ? -1 : (x > w * 2 / 3 ? 1 : 0));
    const now = Date.now();
    if (side !== 0 && side === lastSide && now - lastTap < DOUBLE_TAP_MS && api.seekBy) {
      if (tapTimer !== null) { api.clearTimer(tapTimer); tapTimer = null; }
      lastTap = 0;
      api.seekBy(side * SKIP_MS);
      showFlash(side < 0 ? '−10 s' : '+10 s');
      return;
    }
    lastTap = now;
    lastSide = side;
    if (side === 0) { toggle(); return; }
    // A side tap waits briefly: a second tap makes it a skip instead.
    if (tapTimer !== null) { api.clearTimer(tapTimer); }
    tapTimer = api.setTimer(function () { tapTimer = null; toggle(); }, DOUBLE_TAP_MS);
  }, false);

  const off = api.onChange(function () {
    const ph = api.state().phase;
    if (ph !== 'playing' && !visible) { visible = true; }
    if (ph === 'playing' && visible && hideTimer === null && !dragging) { armHide(); }
    paint();
  });
  paint();

  return {
    element: root,
    show: show,
    destroy: function () {
      off();
      clearHide();
      if (tapTimer !== null) { api.clearTimer(tapTimer); tapTimer = null; }
      if (flashTimer !== null) { api.clearTimer(flashTimer); flashTimer = null; }
    }
  };
}
