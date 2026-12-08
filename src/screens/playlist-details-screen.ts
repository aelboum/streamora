// Playlist details: facts from the definition and the stored catalogue metadata, and the actions
// Update now / Edit / Use this playlist / Remove. "Update now" shows the HTTP warning first for an
// http:// playlist that hasn't been acknowledged, then the import dialog. Credentials are never shown.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import { createFrame, createInfoList } from '../components/ui.ts';
import type { Frame } from '../components/ui.ts';
import type { CatalogueMeta } from '../models/content.ts';
import type { DetailsDeps, DetailsParams } from './playlist-details-data.ts';
import { createDetailsActions, detailsLines } from './playlist-details-data.ts';
import { h } from '../utils/dom.ts';

export type { DetailsDeps, DetailsParams } from './playlist-details-data.ts';

export function createPlaylistDetails(d: DetailsDeps, p: DetailsParams, nav: Router): Screen {
  const t = d.t;
  const info = createInfoList(d.doc);
  const labels = [t('details.refresh'), t('details.edit'), t('details.activate'), t('details.remove')];
  const actions: Array<() => void> = [
    function () { acts.refresh(); },
    function () { nav.push('playlist-form', { mode: 'edit', id: p.id }); },
    function () { d.playlists.setActive(p.id); render(); },
    function () { acts.remove(); }
  ];
  if (p.fromSettings && d.playlists.list().length > 1) { labels.push(t('details.allAccounts')); actions.push(function () { nav.push('playlists'); }); }
  // Owner 2026-12-02: guide times per playlist (local time of the TV by default).
  labels.push(t('details.epgTime'));
  actions.push(function () { acts.epgTime(); });
  const buttons = createButtonList(d.doc, labels, true);
  let frame: Frame | null = null;
  let meta: CatalogueMeta | null = null;
  let alive = true;
  let auto = !!p.autoRefresh;
  const acts = createDetailsActions(d, p.id, nav, {
    alive: function () { return alive; },
    changed: function () { render(); },
    imported: function () { loadMeta(); render(); }
  });

  function render(): void {
    info.setLines(detailsLines(d, p.id, meta));
  }

  function loadMeta(): void {
    d.playlists.meta(p.id).then(function (m) {
      if (alive) {
        meta = m;
        render();
      }
    });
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
        acts.refresh(true);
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
