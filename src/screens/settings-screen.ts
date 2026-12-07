// Settings (Stage 7B.2 part 3). One column of rows under group headings; every row does something real:
//   Accounts      Accounts and playlists → the playlist screen (add, edit, refresh, remove)
//   Language      English / Nederlands / Français / Español / Deutsch (applies at once; the screens are rebuilt in the new language)
//   Theme & appearance  Visual theme (Original / Dark / Light / Midnight Gold; colours only) and Home layout
//                 (Original / EliteStream Home M3U); both apply at once, without a restart (theme system)
//   Playback      Audio language, Subtitles: OK steps through the choices (used by the movie player)
//   History       Clear Continue watching and watched marks · Clear recent searches (both confirm first)
//   About         version, platform, screen, storage; Diagnostics opens the diagnostics screen
//   Parental     set up a PIN · Lock adult content (turning it off needs the PIN) · Lock again now ·
//                change PIN · new recovery code · remove PIN (all through the PIN dialog)
// Remote: ▲▼ rows (◀ → rail), OK acts, Back leaves.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';

import { createRail } from '../components/rail.ts';
import { clear, h } from '../utils/dom.ts';
import { buildSettings } from './settings-data.ts';
import type { SettingsDeps, SettingsRow as Row } from './settings-data.ts';

export type { HomeLayout, UiLanguage, SettingsDeps } from './settings-data.ts';
export { HOME_LAYOUTS, TRACK_LANGS, themeSwatch } from './settings-data.ts';

/** initialRow: the row focused when the screen opens (after a theme or layout change rebuilt it). */
export function createSettingsScreen(d: SettingsDeps, nav: Router, initialRow?: string): Screen {
  const t = d.t;
  const rail = createRail(d.doc, t, 'settings', nav, d.playlists);
  const list = h(d.doc, 'div', { className: 'ss-set__list' });
  let rows: Row[] = [];
  let groups: Array<{ title: string; from: number }> = [];
  let focus = 0;
  let inRail = false;
  let railIdx = rail.currentIndex();
  let top = 0;
  let checking = false;
  const VISIBLE = 11; // lines (rows and headings) that fit under the header

  function build(): void {
    const m = buildSettings(d, nav, {
      refresh: function () { build(); paint(); },
      checking: function () { return checking; },
      setChecking: function (on: boolean) { checking = on; }
    });
    rows = m.rows;
    groups = m.groups;
    if (focus >= rows.length) { focus = rows.length - 1; }
  }

  /** Focusable = rows with an action; info rows are skipped by ▲▼. */
  function step(dir: number): void {
    let i = focus + dir;
    while (i >= 0 && i < rows.length && !rows[i].act) { i += dir; }
    if (i >= 0 && i < rows.length) { focus = i; }
  }

  function paint(): void {
    rail.setFocused(railIdx, inRail);
    rail.setOpen(inRail);
    clear(list);
    // Keep the focused row in view (whole rows, headings count as rows of their own).
    const lines: Array<{ head?: string; row?: number }> = [];
    let g = 0;
    for (let i = 0; i < rows.length; i++) {
      while (g < groups.length && groups[g].from === i) { lines.push({ head: groups[g].title }); g++; }
      lines.push({ row: i });
    }
    let at = 0;
    for (let i = 0; i < lines.length; i++) { if (lines[i].row === focus) { at = i; } }
    if (at < top) { top = Math.max(0, at - 1); }
    if (at >= top + VISIBLE) { top = at - VISIBLE + 1; }
    for (let i = top; i < lines.length && i < top + VISIBLE + 1; i++) {
      const ln = lines[i];
      if (ln.head !== undefined) {
        list.appendChild(h(d.doc, 'div', { className: 'ss-set__head', text: ln.head }));
        continue;
      }
      const r = rows[ln.row as number];
      const f = !inRail && ln.row === focus;
      const label = h(d.doc, 'div', { className: 'ss-set__label' });
      if (r.swatch) {
        // Inline on purpose: a preview shows its own theme's colours, whatever theme is active.
        const sw = h(d.doc, 'span', { className: 'ss-set__swatch' });
        sw.style.background = r.swatch;
        label.appendChild(sw);
      }
      label.appendChild(h(d.doc, 'span', { text: r.label }));
      list.appendChild(h(d.doc, 'div', { className: 'ss-set__row' + (f ? ' is-focused' : '') + (r.act ? '' : ' is-info'), attrs: { 'data-row': r.id } }, [
        label,
        h(d.doc, 'div', { className: 'ss-set__value', text: r.value })
      ]));
    }
  }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(rail.element);
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-live ss-set' }, [
        h(d.doc, 'div', { className: 'ss-live__header' }, [h(d.doc, 'div', { className: 'ss-live__title', text: t('nav.settings') })]),
        list
      ]));
      build();
      focus = 0;
      for (let i = 0; initialRow && i < rows.length; i++) { if (rows[i].id === initialRow) { focus = i; } }
      paint();
    },
    onShow: function () { build(); paint(); },
    onHide: function () { /* nothing running */ },
    onKey: function (e: RemoteKeyEvent) {
      if (inRail) {
        if (e.key === 'up' || e.key === 'down') { railIdx = Math.max(0, Math.min(rail.size() - 1, railIdx + (e.key === 'up' ? -1 : 1))); }
        else if (e.key === 'right') { inRail = false; }
        else if (e.key === 'ok') { if (!rail.select(railIdx)) { inRail = false; } else { return true; } }
        else { return false; }
        paint();
        return true;
      }
      if (e.key === 'up' || e.key === 'down') { step(e.key === 'up' ? -1 : 1); }
      else if (e.key === 'left') { inRail = true; railIdx = rail.currentIndex(); }
      else if (e.key === 'ok') {
        const r = rows[focus];
        if (r && r.act) {
          r.act();
          if (!nav.overlay()) { build(); }
        }
      } else { return false; }
      paint();
      return true;
    },
    onBack: function () {
      if (inRail) { inRail = false; paint(); return true; }
      return false;
    },
    destroy: function () { /* nothing */ }
  };
}
