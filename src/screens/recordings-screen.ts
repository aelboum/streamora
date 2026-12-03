// Recordings (2026-12-03), opened from Settings: the running recording first, then the files in
// EliteStream/Recordings on the USB drive, newest first.
// Remote: ▲▼ rows · OK plays (running recording: asks to stop) · ▶ or Red deletes (asks first) · Back.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { Translate } from '../i18n/strings.ts';
import type { Recorder, RecordingInfo } from '../services/recorder.ts';
import { recordingInfo } from '../services/recorder.ts';
import type { ConfirmParams } from './confirm-dialog.ts';
import { createVirtualList } from '../components/virtual-list.ts';
import { formatTime } from './vod-player-screen.ts';
import { h } from '../utils/dom.ts';

export interface RecordingsDeps { doc: Document; t: Translate; recorder: Recorder }

export const RECORDINGS_SCREEN = 'recordings';
export const RECORDING_PLAYER = 'recording-player';
const ROWS = 8;

function two(n: number): string { return (n < 10 ? '0' : '') + n; }
export function recordingDate(at: number): string {
  if (!at) { return ''; }
  const d = new Date(at);
  return two(d.getDate()) + '-' + two(d.getMonth() + 1) + '-' + d.getFullYear() + '  ' + two(d.getHours()) + ':' + two(d.getMinutes());
}
export function recordingSize(bytes: number): string {
  return bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.round(bytes / 1e6) + ' MB';
}

export function createRecordingsScreen(d: RecordingsDeps, nav: Router): Screen {
  const t = d.t;
  let items: RecordingInfo[] = [];
  let focus = 0;
  let alive = true;
  let message = t('rec.loading');
  let off: (() => void) | null = null;
  const note = h(d.doc, 'div', { className: 'ss-recs__note' });
  const list = createVirtualList<{ title: HTMLElement; sub: HTMLElement }>(d.doc, {
    rows: ROWS, className: 'ss-recs__list',
    createRow: function () {
      const title = h(d.doc, 'div', { className: 'ss-recs__title' });
      const sub = h(d.doc, 'div', { className: 'ss-recs__sub' });
      return { root: h(d.doc, 'div', { className: 'ss-recs__row' }, [title, sub]), parts: { title: title, sub: sub } };
    },
    bind: function (parts, i) {
      const it = items[i];
      const s = d.recorder.state();
      const live = isLive(it);
      parts.title.textContent = it.title;
      parts.title.className = 'ss-recs__title' + (live ? ' is-live' : '');
      parts.sub.textContent = live ? t('rec.badge') + ' ' + formatTime(s.seconds * 1000) + '  ·  ' + recordingSize(s.bytes) : recordingDate(it.at) + '  ·  ' + recordingSize(it.size);
    }
  });

  function isLive(it: RecordingInfo): boolean { return !!it && it.name === d.recorder.file(); }
  function paint(): void {
    const s = d.recorder.state();
    const ended = s.phase === 'idle' && s.end && s.end !== 'stopped' ? t('rec.end.' + s.end) : '';
    note.textContent = message || ended;
    list.setCount(items.length);
    if (items.length) {
      focus = Math.max(0, Math.min(items.length - 1, focus));
      list.setFocused(focus, true);
      list.refresh();
    }
  }
  function load(): void {
    interface Found { c: string; files: Array<{ name: string; size: number }> }
    d.recorder.drive.check().then(function (c): Promise<Found> | Found {
      if (c !== 'ready') { return { c: c, files: [] }; }
      return d.recorder.drive.list().then(function (files): Found { return { c: c, files: files }; });
    }).then(function (r) {
      if (!alive) { return; }
      items = r.files.map(function (f) { return recordingInfo(f.name, f.size); });
      items.sort(function (a, b) {
        if (isLive(a) !== isLive(b)) { return isLive(a) ? -1 : 1; }
        return b.at - a.at || (a.name < b.name ? 1 : -1);
      });
      message = r.c === 'absent' ? t('rec.end.no-usb') : r.c === 'error' ? t('rec.driveError') : items.length ? '' : t('rec.empty');
      paint();
    }).then(undefined, function () {
      if (!alive) { return; }
      items = [];
      message = t('rec.driveError');
      paint();
    });
  }
  function ask(title: string, text: string, label: string, run: () => void): void {
    const cp: ConfirmParams = { title: title, paragraphs: [text], buttons: [{ label: t('common.cancel') }, { label: label, run: run }] };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }
  function remove(): void {
    const it = items[focus];
    if (!it) { return; }
    if (isLive(it)) { stop(); return; }
    ask(t('rec.deleteTitle'), it.title, t('rec.delete'), function () {
      d.recorder.drive.remove(it.name).then(load, function () { message = t('rec.driveError'); paint(); });
    });
  }
  function stop(): void {
    ask(t('rec.stopTitle'), d.recorder.state().channel, t('rec.stop'), function () { d.recorder.stop(); });
  }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-shell ss-recs' }, [
        h(d.doc, 'header', { className: 'ss-header' }, [
          h(d.doc, 'h1', { className: 'ss-title', text: t('rec.title') }),
          h(d.doc, 'div', { className: 'ss-subtitle', text: t('rec.hint') })
        ]),
        note, list.element
      ]));
      let phase = d.recorder.state().phase;
      off = d.recorder.onChange(function (s) {
        if (s.phase !== phase) { phase = s.phase; load(); } else if (phase === 'recording') { paint(); }
      });
      paint();
    },
    onShow: function () { load(); },
    onHide: function () { /* nothing runs */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'up' || e.key === 'down') {
        focus = Math.max(0, Math.min(items.length - 1, focus + (e.key === 'up' ? -1 : 1)));
        if (items.length) { list.setFocused(focus, true); }
        return true;
      }
      if (e.key === 'right' || e.key === 'red') { remove(); return true; }
      if (e.key === 'ok') {
        const it = items[focus];
        if (it && isLive(it)) { stop(); } else if (it) { nav.push(RECORDING_PLAYER, { name: it.name, title: it.title }); }
        return true;
      }
      return false;
    },
    onBack: function () { return false; },
    destroy: function () { alive = false; if (off) { off(); } }
  };
}
