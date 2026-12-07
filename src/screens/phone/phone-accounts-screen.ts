// Phone accounts (multi-device Android, D10): takes over the 'playlists' screen in the Smartphone
// layout, reached from Settings → Accounts. Every account as a card (name, type, server, last load,
// "Active"), with Use this playlist / Edit (the phone form) / Details (refresh, remove, EPG time),
// and the two ways to add one more: an M3U URL or an Xtream Codes login. Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { PlaylistsDeps } from '../playlists-screen.ts';
import { playlistRow } from '../playlists-screen.ts';
import { clear, h } from '../../utils/dom.ts';
import { phoneButton, phoneTopBar } from './phone-ui.ts';

export function createPhoneAccountsScreen(d: PlaylistsDeps, nav: Router): Screen {
  const doc = d.doc;
  const t = d.t;
  const list = h(doc, 'div', { className: 'ss-pacc__list' });
  const note = h(doc, 'div', { className: 'ss-pacc__note' });
  const add = h(doc, 'div', { className: 'ss-pacc__add' });

  function small(label: string, cls: string, act: () => void): HTMLElement {
    const b = h(doc, 'div', { className: 'ss-pacc__act ' + cls, attrs: { role: 'button' }, text: label });
    b.addEventListener('click', function () { act(); }, false);
    return b;
  }

  function render(): void {
    clear(list);
    clear(add);
    const defs = d.playlists.list();
    const active = d.playlists.activeId();
    const ok = d.playlists.storageState().status === 'ok';
    note.textContent = defs.length ? '' : !ok ? t('playlists.protected') : t('playlists.empty');
    for (let i = 0; i < defs.length; i++) {
      const def = defs[i];
      const r = playlistRow(def, active, t);
      const head: HTMLElement[] = [h(doc, 'div', { className: 'ss-pacc__name', text: r.primary })];
      if (r.badge) { head.push(h(doc, 'div', { className: 'ss-pacc__badge', text: r.badge })); }
      const acts = h(doc, 'div', { className: 'ss-pacc__acts' });
      if (def.id !== active && ok) {
        acts.appendChild(small(t('details.activate'), 'ss-pacc__use', function () { d.playlists.setActive(def.id); render(); }));
      }
      if (ok) { acts.appendChild(small(t('details.edit'), 'ss-pacc__edit', function () { nav.push('playlist-form', { mode: 'edit', id: def.id }); })); }
      acts.appendChild(small(t('phone.details'), 'ss-pacc__details', function () { nav.push('playlist-details', { id: def.id }); }));
      list.appendChild(h(doc, 'div', { className: 'ss-pacc' + (def.id === active ? ' is-active' : ''), attrs: { 'data-account': def.id } }, [
        h(doc, 'div', { className: 'ss-pacc__head' }, head),
        h(doc, 'div', { className: 'ss-pacc__sub' + (r.tone === 'error' ? ' is-error' : ''), text: r.secondary }),
        acts
      ]));
    }
    if (ok && nav.isRegistered('playlist-form')) {
      add.appendChild(phoneButton(doc, t('m3u.addM3u'), true, function () { nav.push('playlist-form', { mode: 'add-m3u' }); }));
      add.appendChild(phoneButton(doc, t('m3u.addXtream'), false, function () { nav.push('playlist-form', { mode: 'add-xtream' }); }));
    }
  }

  const root = h(doc, 'div', { className: 'ss-pacc-screen', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, t('set.accounts'), function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-pacc__body' }, [note, list, add])
  ]);

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      render();
    },
    // Back from the form or the details: an account may have been added, edited or removed.
    onShow: function () { render(); },
    onHide: function () { /* the form or details on top */ },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () { clear(root); }
  };
}
