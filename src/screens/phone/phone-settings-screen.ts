// Phone Settings (multi-device Android, D10): the same rows as the TV Settings (settings-data.ts),
// as one finger-scrolled list under group headings. A tap on a row runs it; info rows only show.
// Settings is a tab (bottom bar), so there is no back arrow. Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import { buildSettings } from '../settings-data.ts';
import type { SettingsDeps, SettingsGroup, SettingsRow } from '../settings-data.ts';
import { clear, h } from '../../utils/dom.ts';

export function createPhoneSettingsScreen(d: SettingsDeps, nav: Router): Screen {
  const t = d.t;
  const doc = d.doc;
  const list = h(doc, 'div', { className: 'ss-pset__list' });
  const body = h(doc, 'div', { className: 'ss-pset__body' }, [list]);
  let checking = false;
  let rows: SettingsRow[] = [];
  let groups: SettingsGroup[] = [];

  function build(): void {
    const m = buildSettings(d, nav, {
      refresh: function () { build(); paint(); },
      checking: function () { return checking; },
      setChecking: function (on: boolean) { checking = on; }
    });
    rows = m.rows;
    groups = m.groups;
    // Accounts: the phone accounts list (every account, Add M3U / Xtream), not the TV details page.
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].id === 'accounts' && rows[i].act && d.playlists.storageState().status !== 'protected') {
        rows[i].act = function () { nav.push('playlists'); };
      }
    }
  }

  function rowEl(r: SettingsRow): HTMLElement {
    const label = h(doc, 'div', { className: 'ss-pset__label' });
    if (r.swatch) {
      // Inline on purpose: a preview shows its own theme's colours, whatever theme is active.
      const sw = h(doc, 'span', { className: 'ss-pset__swatch' });
      sw.style.background = r.swatch;
      label.appendChild(sw);
    }
    label.appendChild(h(doc, 'span', { text: r.label }));
    const kids: HTMLElement[] = [label];
    if (r.value) {
      kids.push(h(doc, 'div', { className: 'ss-pset__value' + (r.value === '✓' ? ' is-check' : ''), text: r.value }));
    }
    const el = h(doc, 'div', { className: 'ss-pset__row' + (r.act ? '' : ' is-info'), attrs: { 'data-row': r.id } }, kids);
    if (r.act) {
      el.setAttribute('role', 'button');
      const act = r.act;
      el.addEventListener('click', function () {
        act();
        // A dialog or another screen may have opened; otherwise show the new values at once.
        if (!nav.overlay()) { build(); paint(); }
      }, false);
    }
    return el;
  }

  function paint(): void {
    const keep = body.scrollTop;
    clear(list);
    let g = 0;
    let card: HTMLElement | null = null;
    for (let i = 0; i < rows.length; i++) {
      while (g < groups.length && groups[g].from === i) {
        list.appendChild(h(doc, 'div', { className: 'ss-pset__head', text: groups[g].title }));
        card = h(doc, 'div', { className: 'ss-pset__card' });
        list.appendChild(card);
        g++;
      }
      if (!card) { card = h(doc, 'div', { className: 'ss-pset__card' }); list.appendChild(card); }
      card.appendChild(rowEl(rows[i]));
    }
    body.scrollTop = keep;
  }

  const root = h(doc, 'div', { className: 'ss-pset', attrs: { 'data-touch': 'native' } }, [
    h(doc, 'div', { className: 'ss-pset__title', text: t('nav.settings') }),
    body
  ]);

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      build();
      paint();
    },
    onShow: function () { build(); paint(); },
    onHide: function () { /* nothing running */ },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () { clear(root); }
  };
}
