// Phone account details (multi-device Android P3): takes over 'playlist-details' in the Smartphone
// layout (from the phone accounts list, Home's profile / refresh, and after adding an account). The
// same facts as the TV page (never a credential) as label / value rows, and the same actions as
// buttons: Update now, Edit, Use this playlist, Guide time, Remove (playlist-details-data.ts).
// Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { CatalogueMeta } from '../../models/content.ts';
import type { DetailsDeps, DetailsParams } from '../playlist-details-data.ts';
import { createDetailsActions, detailsLines } from '../playlist-details-data.ts';
import { clear, h } from '../../utils/dom.ts';
import { phoneButton, phoneTopBar } from './phone-ui.ts';

export function createPhoneAccountDetails(d: DetailsDeps, p: DetailsParams, nav: Router): Screen {
  const doc = d.doc;
  const t = d.t;
  let meta: CatalogueMeta | null = null;
  let alive = true;
  let auto = !!p.autoRefresh;
  const facts = h(doc, 'div', { className: 'ss-pdet__facts' });
  const buttons = h(doc, 'div', { className: 'ss-pdet__actions' });
  const def0 = d.playlists.get(p.id);
  const acts = createDetailsActions(d, p.id, nav, {
    alive: function () { return alive; },
    changed: function () { render(); },
    imported: function () { loadMeta(); render(); }
  });

  function render(): void {
    clear(facts);
    clear(buttons);
    const def = d.playlists.get(p.id);
    if (!def) { return; }
    const lines = detailsLines(d, p.id, meta);
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      facts.appendChild(h(doc, 'div', { className: 'ss-pdet__row' }, [
        h(doc, 'div', { className: 'ss-pdet__label', text: l.label }),
        h(doc, 'div', { className: 'ss-pdet__value' + (l.tone && l.tone !== 'normal' ? ' ss-tone--' + l.tone : ''), text: l.value })
      ]));
    }
    const ok = d.playlists.storageState().status === 'ok';
    if (ok) { buttons.appendChild(phoneButton(doc, t('details.refresh'), true, function () { acts.refresh(); })); }
    if (ok && nav.isRegistered('playlist-form')) {
      buttons.appendChild(phoneButton(doc, t('details.edit'), false, function () { nav.push('playlist-form', { mode: 'edit', id: p.id }); }));
    }
    if (ok && d.playlists.activeId() !== p.id) {
      buttons.appendChild(phoneButton(doc, t('details.activate'), false, function () { d.playlists.setActive(p.id); render(); }));
    }
    if (ok) { buttons.appendChild(phoneButton(doc, t('details.epgTime'), false, function () { acts.epgTime(); })); }
    const rm = phoneButton(doc, t('details.remove'), false, function () { acts.remove(); });
    rm.className += ' ss-pdet__remove';
    buttons.appendChild(rm);
  }

  function loadMeta(): void {
    d.playlists.meta(p.id).then(function (m) {
      if (alive) {
        meta = m;
        render();
      }
    });
  }

  const root = h(doc, 'div', { className: 'ss-pdet', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, def0 ? def0.name : t('set.accounts'), function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-pdet__body' }, [facts, buttons])
  ]);

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      render();
      loadMeta();
    },
    // Back from the form or a dialog: the account may have changed.
    onShow: function () {
      render();
      if (auto) {
        auto = false;
        acts.refresh(true);
      }
    },
    onHide: function () { /* nothing running */ },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () { alive = false; clear(root); }
  };
}
