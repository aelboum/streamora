// Playlist details: facts from the definition and the stored catalogue metadata, and the actions
// Update now / Edit / Use this playlist / Remove. "Update now" shows the HTTP warning first for an
// http:// playlist that hasn't been acknowledged, then the import dialog. Credentials are never shown.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import { createFrame, createInfoList } from '../components/ui.ts';
import type { Frame, Tone } from '../components/ui.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { CatalogueMeta, EpgTime, PlaylistDef } from '../models/content.ts';
import { epgTimeOf } from '../models/content.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ConfirmParams } from './confirm-dialog.ts';
import type { ImportDialogParams } from './import-dialog.ts';
import { formatCount, formatDate, formatDateTime, httpStatusSuffix } from './format.ts';
import { h } from '../utils/dom.ts';

export interface DetailsDeps {
  doc: Document;
  playlists: PlaylistService;
  t: Translate;
  /** S2: subscription rows (expiry, status, checked, time basis); absent = the old expiry line. */
  subscription?: (playlistId: string) => Array<{ label: string; value: string }>;
}

export interface DetailsParams {
  id: string;
  /** Start an import right away (after adding a playlist). */
  autoRefresh?: boolean;
  /** Opened from Settings → Accounts & playlists: with several playlists, an "All accounts" button. */
  fromSettings?: boolean;
}

export function createPlaylistDetails(d: DetailsDeps, p: DetailsParams, nav: Router): Screen {
  const t = d.t;
  const info = createInfoList(d.doc);
  const labels = [t('details.refresh'), t('details.edit'), t('details.activate'), t('details.remove')];
  const actions: Array<() => void> = [
    function () { refresh(); },
    function () { nav.push('playlist-form', { mode: 'edit', id: p.id }); },
    function () { d.playlists.setActive(p.id); render(); },
    function () { remove(); }
  ];
  if (p.fromSettings && d.playlists.list().length > 1) { labels.push(t('details.allAccounts')); actions.push(function () { nav.push('playlists'); }); }
  // Owner 2026-12-02: guide times per playlist (local time of the TV by default).
  labels.push(t('details.epgTime'));
  actions.push(function () { openEpgTime(); });
  const buttons = createButtonList(d.doc, labels, true);
  let frame: Frame | null = null;
  let meta: CatalogueMeta | null = null;
  let alive = true;
  let auto = !!p.autoRefresh;

  function render(): void {
    const def: PlaylistDef | null = d.playlists.get(p.id);
    if (!def) {
      info.setLines([]);
      return;
    }
    const st = def.lastStatus;
    const lines: Array<{ label: string; value: string; tone?: Tone }> = [
      { label: t('details.type'), value: t('kind.' + def.kind) },
      { label: t('details.server'), value: def.server },
      { label: t('details.format'), value: def.liveFormat === 'ts' ? t('form.format.ts') : t('form.format.m3u8') },
      { label: t('details.epgTime'), value: epgTimeText(epgTimeOf(def)) },
      {
        label: t('details.status'),
        value: !st ? t('playlists.neverLoaded') : st.ok ? t('details.ok') : t('err.' + (st.code || 'network')) + httpStatusSuffix(st.code, st.message),
        tone: st && !st.ok ? 'error' : st ? 'ok' : 'normal'
      },
      { label: t('details.updated'), value: def.lastLoadedAt ? formatDateTime(def.lastLoadedAt) : t('details.never') }
    ];
    if (meta) {
      lines.push({ label: t('details.channels'), value: formatCount(meta.counts.live) });
      lines.push({ label: t('details.categories'), value: formatCount(meta.categories) });
      if (meta.counts.movie + meta.counts.series > 0) {
        lines.push({ label: t('details.other'), value: formatCount(meta.counts.movie + meta.counts.series) });
      }
      if (meta.counts.invalid + meta.counts.duplicate > 0) {
        lines.push({ label: t('details.skipped'), value: formatCount(meta.counts.invalid + meta.counts.duplicate) });
      }
    }
    if (d.subscription) {
      const sub = d.subscription(def.id);
      for (let i = 0; i < sub.length; i++) { lines.push(sub[i]); }
    } else if (st && st.expiresAt) {
      lines.push({ label: t('details.expires'), value: formatDate(st.expiresAt) });
    }
    if (st && st.maxConnections) {
      lines.push({ label: t('details.connections'), value: String(st.maxConnections) });
    }
    lines.push({ label: t('details.isActive'), value: d.playlists.activeId() === def.id ? t('playlists.active') : '—' });
    info.setLines(lines);
  }

  function loadMeta(): void {
    d.playlists.meta(p.id).then(function (m) {
      if (alive) {
        meta = m;
        render();
      }
    });
  }

  function openImport(): void {
    const ip: ImportDialogParams = { id: p.id, onFinished: function () { loadMeta(); render(); } };
    nav.openOverlay('import-dialog', ip as unknown as Record<string, unknown>);
  }

  function refresh(): void {
    if (!d.playlists.needsCleartextNotice(p.id)) {
      openImport();
      return;
    }
    const cp: ConfirmParams = {
      title: t('http.title'),
      paragraphs: [t('http.body'), t('http.body2')],
      variant: 'ss-dialog--warning',
      buttons: [
        { label: t('common.cancel') },
        { label: t('common.continue'), run: function () { d.playlists.markCleartextNoticeSeen(p.id); openImport(); } }
      ]
    };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }

  /** "Local time of the TV", "As in the guide +1:30". */
  function epgTimeText(x: EpgTime): string {
    const base = x.local ? t('epgTime.local') : t('epgTime.auto');
    if (!x.shiftMin) { return base; }
    const a = Math.abs(x.shiftMin);
    return base + ' ' + (x.shiftMin > 0 ? '+' : '\u2212') + Math.floor(a / 60) + ':' + (a % 60 ? '30' : '00');
  }

  function openEpgTime(): void {
    const def = d.playlists.get(p.id);
    if (!def) { return; }
    const cur = epgTimeOf(def);
    function set(ch: { epgTime?: 'auto' | 'local'; epgShiftMin?: number }): void {
      // The guide built with the old setting becomes stale: Live TV rebuilds it once.
      d.playlists.update(p.id, ch).then(function () { if (alive) { render(); } });
    }
    const cp: ConfirmParams = {
      title: t('details.epgTime'),
      paragraphs: [t('epgTime.body'), t('epgTime.now', { v: epgTimeText(cur) })],
      // The first button has the focus: the safe choice goes first (confirm-dialog.ts).
      buttons: [
        { label: t('common.cancel') },
        { label: t('epgTime.local'), run: function () { set({ epgTime: 'local', epgShiftMin: 0 }); } },
        { label: t('epgTime.auto'), run: function () { set({ epgTime: 'auto', epgShiftMin: 0 }); } },
        { label: t('epgTime.earlier'), run: function () { set({ epgShiftMin: Math.max(-180, cur.shiftMin - 30) }); } },
        { label: t('epgTime.later'), run: function () { set({ epgShiftMin: Math.min(180, cur.shiftMin + 30) }); } }
      ]
    };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }

  function remove(): void {
    const def = d.playlists.get(p.id);
    const cp: ConfirmParams = {
      title: t('remove.title', { name: def ? def.name : '' }),
      paragraphs: [t('remove.body')],
      buttons: [
        { label: t('common.cancel') },
        { label: t('remove.confirm'), run: function () {
          d.playlists.remove(p.id).then(function () { if (alive) { nav.pop(); } }, function () {
            // DI-1: refused (storage protected) or not saved: nothing was deleted; say so.
            if (!alive) { return; }
            const n: ConfirmParams = { title: t('storage.title'), paragraphs: [t('storage.removeRefused')], buttons: [{ label: t('common.ok') }] };
            nav.openOverlay('confirm', n as unknown as Record<string, unknown>);
          });
        } }
      ]
    };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }

  const focus = createFocusManager(function (_z, index, focused) { buttons.setFocused(index, focused); });
  focus.register({
    id: 'actions', kind: 'row', size: function () { return buttons.size(); }, neighbours: {},
    onSelect: function (i) {
      if (actions[i]) { actions[i](); }
    }
  });

  return {
    mount: function (layer: HostLayer) {
      const def = d.playlists.get(p.id);
      frame = createFrame(d.doc, t('app.title'), def ? def.name : '');
      frame.body.appendChild(h(d.doc, 'div', { className: 'ss-panel ss-panel--wide' }, [info.element, buttons.element]));
      (layer.element as HTMLElement).appendChild(frame.root);
      render();
      loadMeta();
      focus.focus('actions', 0);
    },
    onShow: function () {
      render();
      if (auto) {
        auto = false;
        refresh();
      }
    },
    onHide: function () { /* nothing running */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'left' || e.key === 'right' || e.key === 'up' || e.key === 'down') {
        return focus.move(e.key);
      }
      if (e.key === 'ok') {
        return focus.select();
      }
      return false;
    },
    onBack: function () { return false; },
    destroy: function () { alive = false; frame = null; }
  };
}
