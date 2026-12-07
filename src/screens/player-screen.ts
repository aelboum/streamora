// Full-screen live player (Stage 5). The layer is transparent so the AVPlay video plane shows.
// Remote:
//   ↑ / CH+  next channel in the list it was opened from   ↓ / CH−  previous channel (wraps)
//   OK       Stage 10: the channel list over the video (it keeps playing); on an error: try again
//   0–9      Stage 10: channel number (123 pad); tuned 2 s after the last digit or on OK; Back cancels
//   Blue     Stage 10: previous channel (also PreviousChannel, should a remote send it)
//   Play/Pause/PlayPause  pause or resume where the stream allows it
//   Red, or ▶ in the channel list: record the channel to the USB drive; again (twice) stops
//   While a channel is recorded: zapping goes on at once. On an account with one connection the
//   recording lets go of the stream while another channel plays and goes on at the live edge after
//   (2026-12-03); the badge shows it as paused.
//   Info, ← → show the banner        Back  close the list / number, else stop and return to the list
// The banner (number, logo, name, now/next, state) appears immediately on every zap; the stream
// opens after the controller's debounce. Recently watched is recorded when the picture starts.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { TouchControls, TouchControlsFactory, TouchPlayerApi } from './player-touch.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { LiveController, LiveState } from '../player/live-controller.ts';
import type { EpgService } from '../services/epg-service.ts';
import type { Programme } from '../models/content.ts';
import { ageBadge } from '../components/age-badge.ts';
import type { Lifecycle } from '../app/lifecycle.ts';
import type { Channel } from '../models/content.ts';
import type { Translate } from '../i18n/strings.ts';
import type { PlayerParams } from './live-tv-screen.ts';
import { clock } from './live-tv-screen.ts';
import { h } from '../utils/dom.ts';
import { createVirtualList } from '../components/virtual-list.ts';
import { createNumberEntry, createZapHistory, findById, findByNumber } from './live-controls.ts';
import type { ZapHistory } from './live-controls.ts';
import type { Recorder, RecordLink, RecordState } from '../services/recorder.ts';
import { formatTime } from './vod-player-screen.ts';

export interface PlayerDeps {
  doc: Document;
  t: Translate;
  epg: EpgService;
  lifecycle: Lifecycle;
  /** Creates the controller for this screen (engine is shared). */
  createController: (playlistId: string) => LiveController;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  /** Stage 10: channels whose picture started (shared across player screens); see live-controls.ts. */
  history?: ZapHistory;
  /** Stage 10: a channel number is tuned this long after its last digit (ms). */
  numberEntryMs?: number;
  /** Recording to a USB drive (absent where the platform has none). */
  recorder?: Recorder | null;
  recLink?: RecordLink | null;
  /** Multi-device Android: touch controls over the picture in the phone layout (null = remote only). */
  touchControls?: TouchControlsFactory | null;
}

const BANNER_MS = 5000;
/** Stage 10: rows of the channel list over the video (virtualised: 22,000 channels cost 9 rows). */
export const CHLIST_ROWS = 9;
const NOTE_MS = 2000;
/** Recording notes are longer; the second press that stops must come within this time. */
const REC_NOTE_MS = 5000;

export function createPlayerScreen(d: PlayerDeps, p: PlayerParams, nav: Router): Screen & { controller(): LiveController } {
  const t = d.t;
  const ctl = d.createController(p.playlistId);
  // Stage 10: the list being zapped through; a number or previous channel found only outside it
  // switches to all channels (same order as Live TV's "All").
  let list = p.list;
  let pos = Math.max(0, Math.min(list.length - 1, p.pos));
  const history = d.history || createZapHistory();
  const numMemo: { list: number[] | null; map: Record<string, number> | null } = { list: null, map: null };
  let bannerTimer: unknown = null;
  let offState: (() => void) | null = null;
  let offLife: (() => void) | null = null;
  const banner = h(d.doc, 'div', { className: 'ss-banner' });
  const status = h(d.doc, 'div', { className: 'ss-player__status' });
  const bNum = h(d.doc, 'div', { className: 'ss-banner__num' });
  const bLogo = h(d.doc, 'img', { className: 'ss-banner__logo', attrs: { alt: '' } });
  const bName = h(d.doc, 'div', { className: 'ss-banner__name' });
  const bNow = h(d.doc, 'div', { className: 'ss-banner__now' });
  const bNext = h(d.doc, 'div', { className: 'ss-banner__next' });
  const bState = h(d.doc, 'div', { className: 'ss-banner__state' });
  bLogo.addEventListener('error', function () { bLogo.style.visibility = 'hidden'; });

  /** Makes the page transparent so the video plane behind it is visible. */
  function setPlaying(on: boolean): void {
    const els: Array<HTMLElement | null> = [d.doc.documentElement || null, d.doc.body || null];
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (el) {
        el.className = el.className.replace(/ ?ss-playing/g, '') + (on ? ' ss-playing' : '');
      }
    }
  }

  function channelAt(i: number): Channel {
    return p.index.channels[list[i]];
  }

  function stateText(s: LiveState): string {
    switch (s.phase) {
      case 'tuning': return t('player.loading');
      case 'loading': return s.ready ? '' : t('player.loading'); // prepared: the picture is coming
      case 'buffering': return t('player.buffering', { pct: Math.round(s.bufferPercent) }) + (s.slow ? ' · ' + t('player.slowChannel') : '');
      case 'retrying': return s.attempt ? t('player.reconnecting', { n: s.attempt }) : t('player.steadying');
      case 'paused': return t('player.paused');
      case 'error': return t('player.err.' + (s.error || 'unknown'));
      default: return '';
    }
  }

  function renderBanner(): void {
    const c = channelAt(pos);
    bNum.textContent = String(c.num);
    bName.textContent = c.name;
    if (c.logo) {
      bLogo.style.visibility = 'visible';
      bLogo.setAttribute('src', c.logo);
    } else {
      bLogo.style.visibility = 'hidden';
      bLogo.removeAttribute('src');
    }
    const nn = d.epg.nowNext(c);
    paintGuide(nn.now, nn.next);
    if (!nn.now && !nn.next) {
      // EPG-3: no stored guide for this channel: ask the panel (Xtream short EPG; also for M3U
      // lists from Xtream panels). Shown only if the banner still shows this channel.
      const want = c.id;
      bNow.textContent = t('guide.loading');
      d.epg.shortEpg(c).then(function (l) {
        if (channelAt(pos).id !== want) { return; }
        const tn = Date.now();
        let nowP: Programme | null = null;
        let nextP: Programme | null = null;
        for (let j = 0; l && j < l.length; j++) {
          if (l[j].start <= tn && l[j].end > tn) { nowP = l[j]; } else if (l[j].start > tn && !nextP) { nextP = l[j]; }
        }
        paintGuide(nowP, nextP);
      }, function () { if (channelAt(pos).id === want) { paintGuide(null, null); } });
    }
  }

  function paintGuide(now: Programme | null, next: Programme | null): void {
    bNow.textContent = now ? t('live.now') + '  ' + clock(now.start) + '–' + clock(now.end) + '  ' + now.title : t('live.noGuide');
    const badge = now ? ageBadge(d.doc, now.rating) : null;
    if (badge) { bNow.appendChild(badge); }
    bNext.textContent = next ? t('live.next') + '  ' + clock(next.start) + '  ' + next.title : '';
  }

  function render(s: LiveState): void {
    // Only opening counts: a retry, an error or the picture ends the recording's switch.
    if (s.phase !== 'loading' && s.phase !== 'tuning' && s.phase !== 'buffering') { switching = false; }
    const txt = switching ? t('rec.starting') : stateText(s);
    bState.textContent = txt;
    status.textContent = s.phase === 'error' ? txt + ' ' + t('player.errorHint') : ((s.phase === 'loading' && !s.ready) || s.phase === 'tuning' || s.phase === 'buffering' || s.phase === 'retrying' ? txt : '');
    status.className = 'ss-player__status' + (s.phase === 'error' ? ' ss-player__status--error' : '') + (status.textContent ? '' : ' is-empty');
    if (s.phase !== 'playing') {
      if (!switching) { showBanner(false); }
    } else {
      armHide();
    }
  }

  function armHide(): void {
    if (bannerTimer !== null) {
      d.clearTimer(bannerTimer);
    }
    bannerTimer = d.setTimer(function () {
      bannerTimer = null;
      if (ctl.state().phase === 'playing') {
        banner.className = 'ss-banner is-hidden';
      }
    }, BANNER_MS);
  }

  function showBanner(autoHide: boolean): void {
    banner.className = 'ss-banner';
    if (autoHide) {
      armHide();
    }
  }

  // ---------------------------------------------------------------- one connection, also recording
  /** The recording's stream address the player was last tuned with ('' = the channel's own). */
  let used = '';
  /** The channel reopens because its recording starts: that is said instead of "loading". */
  let switching = false;
  let hidden = false;
  /** Another screen lies over this one (a reminder opened live TV). */
  let covered = false;
  function watching(on: boolean): void {
    if (d.recLink && d.recLink.watching) { d.recLink.watching(p.playlistId, on ? channelAt(pos).id : ''); }
  }
  function shown(): void { hidden = false; used = sessionHere(); ctl.restore(); }
  function sessionHere(): string { return d.recLink ? d.recLink.session(p.playlistId, channelAt(pos).id) : ''; }
  /** Another channel would break the recording: asks first. True = asked. */
  function askFirst(l: number[], i: number, run: () => void): boolean {
    if (!d.recLink || !d.recLink.busy(p.playlistId, p.index.channels[l[i]].id)) { return false; }
    d.recLink.ask(run);
    return true;
  }
  /** The channel being watched is recorded (or its recording got a new session): play that stream. */
  function follow(first: boolean): void {
    const u = sessionHere();
    const ph = ctl.state().phase;
    if (!u || u === used || hidden || ph === 'paused' || ph === 'idle') { return; }
    used = u;
    switching = first;
    ctl.retry();
  }

  function zap(delta: number): void {
    if (list.length < 2) {
      return;
    }
    const to = (pos + delta + list.length) % list.length;
    if (askFirst(list, to, function () { tuneTo(list, to); })) { return; }
    pos = to;
    switching = false;
    used = sessionHere();
    renderBanner();
    showBanner(true);
    watching(true);
    ctl.select(channelAt(pos));
  }

  // ---------------------------------------------------------------- Stage 10 controls
  /** Tunes position `i` of `l` at once (number entry, previous channel, the channel list). */
  function tuneTo(l: number[], i: number): void {
    if (askFirst(l, i, function () { tuneTo(l, i); })) { return; }
    list = l;
    pos = i;
    switching = false;
    used = sessionHere();
    renderBanner();
    showBanner(true);
    watching(true);
    ctl.selectNow(channelAt(pos));
  }

  // The number box: the digits being typed, or a short note ("No channel 999").
  const numBox = h(d.doc, 'div', { className: 'ss-numentry is-hidden' });
  let noteTimer: unknown = null;
  function showNumber(text: string, note: boolean, ms?: number): void {
    if (noteTimer !== null) { d.clearTimer(noteTimer); noteTimer = null; }
    numBox.textContent = text;
    numBox.className = 'ss-numentry' + (text ? '' : ' is-hidden') + (note ? ' ss-numentry--note' : '');
    if (note && text) {
      noteTimer = d.setTimer(function () { noteTimer = null; numBox.className = 'ss-numentry is-hidden'; }, ms || NOTE_MS);
    }
  }
  const entry = createNumberEntry({
    timeoutMs: d.numberEntryMs || 2000, setTimer: d.setTimer, clearTimer: d.clearTimer,
    onChange: function (text) { showNumber(text ? text + (text.length < 6 ? '_' : '') : '', false); },
    onCommit: function (num) {
      let l = list;
      let i = findByNumber(p.index.channels, l, num, numMemo);
      if (i < 0 && num > 0 && l !== p.index.all()) { l = p.index.all(); i = findByNumber(p.index.channels, l, num, numMemo); }
      if (i < 0) { showNumber(t('player.noChannel', { n: num > 0 ? String(num) : '0' }), true); return; }
      closeList();
      if (l === list && i === pos) { renderBanner(); showBanner(true); return; } // already on it
      tuneTo(l, i);
    }
  });

  function previousChannel(): void {
    const id = history.previous(p.playlistId);
    if (!id) { showNumber(t('player.noPrevious'), true); return; }
    let l = list;
    let i = findById(p.index.channels, l, id);
    if (i < 0) { l = p.index.all(); i = findById(p.index.channels, l, id); }
    if (i < 0) { showNumber(t('player.noPrevious'), true); return; } // no longer in the playlist
    closeList();
    tuneTo(l, i);
  }

  // The channel list over the video: a fixed pool of CHLIST_ROWS rows (no node per channel).
  let listOpen = false;
  let listFocus = 0;
  const chTitle = h(d.doc, 'div', { className: 'ss-chlist__title' });
  const chList = createVirtualList<{ num: HTMLElement; name: HTMLElement }>(d.doc, {
    rows: CHLIST_ROWS, className: 'ss-chlist__list',
    createRow: function () {
      const num = h(d.doc, 'div', { className: 'ss-chlist__num' });
      const name = h(d.doc, 'div', { className: 'ss-chlist__name' });
      return { root: h(d.doc, 'div', { className: 'ss-chlist__row' }, [num, name]), parts: { num: num, name: name } };
    },
    bind: function (parts, idx) {
      const c = p.index.channels[list[idx]];
      parts.num.textContent = String(c.num);
      parts.name.textContent = c.name;
      parts.name.className = 'ss-chlist__name' + (idx === pos ? ' is-current' : '');
    }
  });
  const chPanel = h(d.doc, 'div', { className: 'ss-chlist is-hidden' }, [chTitle, chList.element]);
  function paintTitle(): void { chTitle.textContent = t('player.channels') + '  ' + (listFocus + 1) + ' / ' + list.length + (d.recorder ? '  ·  ' + t('rec.key') : ''); }
  function openList(): void {
    listOpen = true;
    listFocus = pos;
    chList.setCount(list.length);
    chList.setFocused(listFocus, true);
    chList.refresh();
    paintTitle();
    chPanel.className = 'ss-chlist';
    banner.className = 'ss-banner is-hidden';
  }
  function closeList(): void {
    if (!listOpen) { return; }
    listOpen = false;
    chPanel.className = 'ss-chlist is-hidden';
  }
  function moveList(delta: number): void {
    const n = list.length;
    if (!n) { return; }
    listFocus = Math.max(0, Math.min(n - 1, listFocus + delta));
    chList.setFocused(listFocus, true);
    paintTitle();
  }
  function listKey(e: RemoteKeyEvent): boolean {
    switch (e.key) {
      case 'up': moveList(-1); return true;
      case 'down': moveList(1); return true;
      case 'chUp': moveList(-CHLIST_ROWS); return true;
      case 'chDown': moveList(CHLIST_ROWS); return true;
      case 'ok': {
        const i = listFocus;
        closeList();
        // OK on the channel that plays opens it again (cures lost or late sound without CH+ and CH-).
        if (i !== pos) { tuneTo(list, i); } else { ctl.retry(); renderBanner(); showBanner(true); }
        return true;
      }
      case 'channelList': closeList(); return true;
      default: return true; // the list owns the remote while open (no zapping behind it)
    }
  }

  // ---------------------------------------------------------------- recording
  const recorder = d.recorder || null;
  const recBadge = h(d.doc, 'div', { className: 'ss-recbadge is-hidden' });
  let recPhase = recorder ? recorder.state().phase : 'idle';
  let stopAsked = 0;
  let stopTimer: unknown = null;
  let offRec: (() => void) | null = null;
  function paintRec(s: RecordState): void {
    const on = s.phase !== 'idle';
    recBadge.textContent = on ? t('rec.badge') + ' ' + formatTime(s.seconds * 1000) + '  ' + (s.until ? t('rec.until', { time: clock(s.until) }) + '  ' : '') + s.channel : '';
    recBadge.className = 'ss-recbadge' + (on ? '' : ' is-hidden');
    follow(s.phase === 'recording' && recPhase !== 'recording');
    if (s.phase === recPhase) { return; }
    recPhase = s.phase;
    if (s.phase === 'recording') { showNumber(t('rec.started', { name: s.channel }), true, REC_NOTE_MS); }
    if (s.phase === 'idle' && s.end) { showNumber(t('rec.end.' + s.end), true, REC_NOTE_MS); }
  }
  function record(): void {
    if (!recorder) { return; }
    closeList();
    const s = recorder.state();
    if (s.phase !== 'idle') {
      if (stopAsked) { stopAsked = 0; recorder.stop(); return; }
      stopAsked = 1;
      if (stopTimer !== null) { d.clearTimer(stopTimer); }
      stopTimer = d.setTimer(function () { stopTimer = null; stopAsked = 0; }, REC_NOTE_MS);
      showNumber(t('rec.again', { name: s.channel }), true, REC_NOTE_MS);
      return;
    }
    const c = channelAt(pos);
    // A recording is a plain file: the parental lock could not guard it.
    if (c.adult) { showNumber(t('rec.adult'), true, REC_NOTE_MS); return; }
    if (c.streamRef.kind !== 'xtream') { showNumber(t('rec.end.no-stream'), true, REC_NOTE_MS); return; }
    const now = d.epg.nowNext(c).now;
    recorder.start(p.playlistId, c, now ? now.title : '', now ? { start: now.start } : undefined);
  }

  let touch: TouchControls | null = null;
  /** The interface the phone touch controls call (player-touch.ts): the remote's keys. */
  function touchApi(): TouchPlayerApi {
    return {
      live: true,
      title: function () { const c = channelAt(pos); return (c.num ? c.num + '  ' : '') + c.name; },
      sub: function () { const now = d.epg.nowNext(channelAt(pos)).now; return now ? now.title : ''; },
      state: function () { const s = ctl.state(); return { phase: s.phase, positionMs: 0, durationMs: 0, seekable: false }; },
      onChange: function (fn) { return ctl.onChange(function () { fn(); }); },
      key: function (k) { screen.onKey({ key: k, repeat: false, heldMs: 0, code: 0 }); },
      back: function () { nav.handleKey({ key: 'back', repeat: false, heldMs: 0, code: 0 }); },
      busy: function () { return listOpen || entry.active(); },
      tapCloses: function () { return listOpen; },
      setTimer: d.setTimer,
      clearTimer: d.clearTimer
    };
  }

  const screen = {
    mount: function (layer: HostLayer) {
      const root = layer.element as HTMLElement;
      root.className += ' ss-layer--video';
      setPlaying(true);
      banner.appendChild(h(d.doc, 'div', { className: 'ss-banner__row' }, [bNum, bLogo, h(d.doc, 'div', { className: 'ss-banner__text' }, [bName, bNow, bNext]), bState]));
      // Phone layout: touch controls over the picture instead of the banner; the channel list stays above.
      touch = d.touchControls ? d.touchControls(touchApi()) : null;
      const kids: HTMLElement[] = [status, banner];
      if (touch) { kids.push(touch.element); }
      kids.push(chPanel, numBox, recBadge);
      root.appendChild(h(d.doc, 'div', { className: 'ss-player' + (touch ? ' ss-player--touch' : '') }, kids));
      if (recorder) { paintRec(recorder.state()); offRec = recorder.onChange(paintRec); }
      offState = ctl.onChange(render);
      offLife = d.lifecycle.on(function (e) {
        if (e === 'hidden') { hidden = true; ctl.suspend(); }
        if (e === 'visible') { shown(); }
        // The network is back: a channel that failed for lack of it starts again by itself.
        if (e === 'online') {
          const st = ctl.state();
          if (st.phase === 'error' && (st.error === 'connection' || st.error === 'timeout')) { ctl.retry(); }
        }
      });
      renderBanner();
      showBanner(true);
      used = sessionHere();
      watching(true);
      ctl.selectNow(channelAt(pos));
    },
    // The router hides the previous screen after this one is mounted: the TV guide's video then stops
    // and makes the page opaque again (sound but a black picture). Shown = transparent again.
    onShow: function () {
      setPlaying(true);
      if (covered) { covered = false; tuneTo(list, pos); } // playback stopped when it was covered
    },
    onHide: function () {
      covered = true;
      watching(false);
      entry.cancel(); // a half-typed number must not tune behind the other screen
      ctl.stop();
    },
    onKey: function (e: RemoteKeyEvent) {
      if (hidden) { shown(); } // a key press proves that the app is visible
      // Stage 10: digits build a channel number (also while the list is open).
      if (e.key === 'digit' && typeof e.digit === 'number') { entry.digit(e.digit); return true; }
      if (entry.active()) {
        if (e.key === 'ok') { entry.confirm(); return true; }
        entry.cancel(); // any other key: the typed number is dropped, the key acts as usual
      }
      if (e.key === 'blue' || e.key === 'prevChannel') { previousChannel(); return true; }
      if (recorder && !e.repeat && (e.key === 'red' || (listOpen && e.key === 'right'))) { record(); return true; }
      if (listOpen) { return listKey(e); }
      if (e.key === 'channelList') { openList(); return true; }
      switch (e.key) {
        case 'up':
        case 'chUp': zap(1); return true;
        case 'down':
        case 'chDown': zap(-1); return true;
        case 'ok':
          if (ctl.state().phase === 'idle') {
            tuneTo(list, pos); // shown again, but a recording was kept
          } else if (ctl.state().phase === 'error') {
            ctl.retry();
            showBanner(false);
          } else {
            openList(); // Stage 10 (your decision): OK opens the channel list over the video
          }
          return true;
        case 'play':
        case 'pause':
        case 'playPause':
          ctl.togglePause();
          return true;
        case 'left':
        case 'right':
        case 'info':
          renderBanner();
          showBanner(true);
          return true;
        default:
          return false;
      }
    },
    onBack: function () {
      // Stage 10: Back first closes the number entry, then the channel list; playback goes on.
      if (entry.cancel()) { return true; }
      if (listOpen) { closeList(); return true; }
      ctl.stop();
      return false; // router pops back to Live TV
    },
    destroy: function () {
      setPlaying(false);
      if (bannerTimer !== null) { d.clearTimer(bannerTimer); }
      if (noteTimer !== null) { d.clearTimer(noteTimer); }
      entry.destroy();
      numMemo.list = null;
      numMemo.map = null;
      if (stopTimer !== null) { d.clearTimer(stopTimer); }
      if (offRec) { offRec(); }
      if (offState) { offState(); }
      if (offLife) { offLife(); }
      if (touch) { touch.destroy(); touch = null; }
      ctl.destroy();
    },
    controller: function () { return ctl; }
  };
  return screen;
}
