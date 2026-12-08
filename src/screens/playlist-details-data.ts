// Playlist details data (multi-device Android, D10): shared by the TV page
// (playlist-details-screen.ts) and the phone page (phone/phone-account-details.ts). Moved unchanged
// from the TV screen: the facts shown (never a credential), "Update now" (with the HTTP warning
// first for an unacknowledged http:// playlist), the guide time choice and Remove.
import type { Router } from '../navigation/router.ts';
import type { Tone } from '../components/ui.ts';
import type { PlaylistService } from '../services/playlist-service.ts';
import type { CatalogueMeta, EpgTime, PlaylistDef } from '../models/content.ts';
import { epgTimeOf } from '../models/content.ts';
import type { Translate } from '../i18n/strings.ts';
import type { ConfirmParams } from './confirm-dialog.ts';
import type { ImportDialogParams } from './import-dialog.ts';
import { formatCount, formatDate, formatDateTime, httpStatusSuffix } from './format.ts';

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

export interface DetailsLine { label: string; value: string; tone?: Tone }

/** "Local time of the TV", "As in the guide +1:30". */
export function epgTimeText(t: Translate, x: EpgTime): string {
  const base = x.local ? t('epgTime.local') : t('epgTime.auto');
  if (!x.shiftMin) { return base; }
  const a = Math.abs(x.shiftMin);
  return base + ' ' + (x.shiftMin > 0 ? '+' : '−') + Math.floor(a / 60) + ':' + (a % 60 ? '30' : '00');
}

/** The facts of a playlist ([] when it no longer exists). */
export function detailsLines(d: DetailsDeps, id: string, meta: CatalogueMeta | null): DetailsLine[] {
  const t = d.t;
  const def: PlaylistDef | null = d.playlists.get(id);
  if (!def) { return []; }
  const st = def.lastStatus;
  const lines: DetailsLine[] = [
    { label: t('details.type'), value: t('kind.' + def.kind) },
    { label: t('details.server'), value: def.server },
    { label: t('details.format'), value: def.liveFormat === 'ts' ? t('form.format.ts') : t('form.format.m3u8') },
    { label: t('details.epgTime'), value: epgTimeText(t, epgTimeOf(def)) },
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
  return lines;
}

export interface DetailsHooks {
  /** False once the page is gone (late callbacks do nothing). */
  alive(): boolean;
  /** The definition changed (guide time): show the facts again. */
  changed(): void;
  /** An import finished: read the catalogue facts again. */
  imported(): void;
}

export interface DetailsActions {
  /** `full`: a new account, the guide, movies and series load in the same window (import-dialog.ts). */
  refresh(full?: boolean): void;
  epgTime(): void;
  remove(): void;
}

export function createDetailsActions(d: DetailsDeps, id: string, nav: Router, hooks: DetailsHooks): DetailsActions {
  const t = d.t;

  function openImport(full?: boolean): void {
    const ip: ImportDialogParams = { id: id, full: !!full, onFinished: function () { hooks.imported(); } };
    nav.openOverlay('import-dialog', ip as unknown as Record<string, unknown>);
  }

  function refresh(full?: boolean): void {
    if (!d.playlists.needsCleartextNotice(id)) {
      openImport(full);
      return;
    }
    const cp: ConfirmParams = {
      title: t('http.title'),
      paragraphs: [t('http.body'), t('http.body2')],
      variant: 'ss-dialog--warning',
      buttons: [
        { label: t('common.cancel') },
        { label: t('common.continue'), run: function () { d.playlists.markCleartextNoticeSeen(id); openImport(full); } }
      ]
    };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }

  function epgTime(): void {
    const def = d.playlists.get(id);
    if (!def) { return; }
    const cur = epgTimeOf(def);
    function set(ch: { epgTime?: 'auto' | 'local'; epgShiftMin?: number }): void {
      // The guide built with the old setting becomes stale: Live TV rebuilds it once.
      d.playlists.update(id, ch).then(function () { if (hooks.alive()) { hooks.changed(); } });
    }
    const cp: ConfirmParams = {
      title: t('details.epgTime'),
      paragraphs: [t('epgTime.body'), t('epgTime.now', { v: epgTimeText(t, cur) })],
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
    const def = d.playlists.get(id);
    const cp: ConfirmParams = {
      title: t('remove.title', { name: def ? def.name : '' }),
      paragraphs: [t('remove.body')],
      buttons: [
        { label: t('common.cancel') },
        { label: t('remove.confirm'), run: function () {
          d.playlists.remove(id).then(function () { if (hooks.alive()) { nav.pop(); } }, function () {
            // DI-1: refused (storage protected) or not saved: nothing was deleted; say so.
            if (!hooks.alive()) { return; }
            const n: ConfirmParams = { title: t('storage.title'), paragraphs: [t('storage.removeRefused')], buttons: [{ label: t('common.ok') }] };
            nav.openOverlay('confirm', n as unknown as Record<string, unknown>);
          });
        } }
      ]
    };
    nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
  }

  return { refresh: refresh, epgTime: epgTime, remove: remove };
}
