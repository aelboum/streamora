// Phone "Manage categories" (multi-device Android P3): the TV manager (category-manager.ts) for
// taps, over the phone Live TV and Movies / Series. Each category: hide / show with a tap, ▲ ▼ to
// move it; on top Hide all / Show all and Restore defaults (the screen asks first). Every change is
// saved at once, as on the TV. Rows are added in steps ("Show more"), never all at once. Only ids
// and positions are held (category-prefs.ts editor). Android bundle only.
import type { Translate } from '../../i18n/strings.ts';
import type { CategoryEditor, CategoryPrefs } from '../../content/category-prefs.ts';
import { createCategoryEditor } from '../../content/category-prefs.ts';
import { createIcon } from '../../components/brand.ts';
import { formatCount } from '../format.ts';
import { clear, h } from '../../utils/dom.ts';
import { phoneButton, phoneTopBar } from './phone-ui.ts';
import type { Router } from '../../navigation/router.ts';
import type { ConfirmParams } from '../confirm-dialog.ts';

/** Rows added per step. */
export const CATEGORY_STEP = 60;

export interface PhoneCategoryInput {
  /** "Live TV" / "Movies" / "Series". */
  section: string;
  provider: Array<{ id: string }>;
  names: string[];
  counts: number[];
  /** Provider indexes with content (the categories the screen lists). */
  listed: number[];
  prefs: CategoryPrefs;
  /** Saves the new prefs; false = not stored (kept until the app closes). */
  save(p: CategoryPrefs): boolean;
  /** Restore defaults: the screen asks first, then calls done() with the default prefs. */
  restore(done: (p: CategoryPrefs) => void): void;
  /** The sheet closed; `changed` = the prefs changed while it was open. */
  closed(changed: boolean): void;
}

export interface PhoneCategorySheet {
  readonly element: HTMLElement;
  isOpen(): boolean;
  open(i: PhoneCategoryInput): void;
  close(): void;
}

export function createPhoneCategorySheet(doc: Document, t: Translate): PhoneCategorySheet {
  let input: PhoneCategoryInput | null = null;
  let ed: CategoryEditor | null = null;
  let shown = CATEGORY_STEP;
  let changed = false;
  const sub = h(doc, 'div', { className: 'ss-pcat__sub' });
  const note = h(doc, 'div', { className: 'ss-pcat__note' });
  const tools = h(doc, 'div', { className: 'ss-pcat__tools' });
  const list = h(doc, 'div', { className: 'ss-pcat__list' });

  function save(): void {
    if (!input || !ed) { return; }
    changed = true;
    const ok = input.save(ed.prefs());
    note.textContent = ok ? t('cat.saved') : t('cat.notSaved');
    note.className = 'ss-pcat__note' + (ok ? '' : ' is-warn');
  }

  function tool(label: string, cls: string, act: () => void): HTMLElement {
    const b = h(doc, 'div', { className: 'ss-pcat__tool ' + cls, attrs: { role: 'button' }, text: label });
    b.addEventListener('click', function () { act(); }, false);
    return b;
  }

  function moveButton(cls: string, label: string, on: boolean, act: () => void): HTMLElement {
    const b = h(doc, 'div', { className: 'ss-pcat__move ' + cls + (on ? '' : ' is-disabled'), attrs: { role: 'button', 'aria-label': label } }, [createIcon(doc, 'chevron', '', 'ss-pcat__icon')]);
    b.addEventListener('click', function (e: Event) {
      if (e && e.stopPropagation) { e.stopPropagation(); }
      if (on) { act(); }
    }, false);
    return b;
  }

  function paint(): void {
    clear(tools);
    clear(list);
    const inp = input;
    const e = ed;
    if (!inp || !e) { return; }
    const n = e.size();
    const hid = e.hiddenCount();
    sub.textContent = t('cat.sub', { section: inp.section, n: formatCount(n), h: formatCount(hid) });
    const allHidden = n > 0 && hid >= n;
    tools.appendChild(tool(allHidden ? t('cat.showAll') : t('cat.hideAll'), 'ss-pcat__all', function () { e.setAll(!allHidden); save(); paint(); }));
    tools.appendChild(tool(t('cat.restore'), 'ss-pcat__restore', function () {
      inp.restore(function (p) {
        if (input !== inp) { return; }
        ed = createCategoryEditor(inp.provider, inp.listed, p);
        changed = true;
        note.textContent = t('cat.saved');
        note.className = 'ss-pcat__note';
        paint();
      });
    }));
    const end = Math.min(n, shown);
    for (let i = 0; i < end; i++) {
      const r = e.row(i);
      const at = i;
      const row = h(doc, 'div', { className: 'ss-pcat__row' + (r.hidden ? ' is-off' : ''), attrs: { role: 'button', 'data-row': String(i) } }, [
        h(doc, 'div', { className: 'ss-pcat__eye' + (r.hidden ? '' : ' is-on') }),
        h(doc, 'div', { className: 'ss-pcat__text' }, [
          h(doc, 'div', { className: 'ss-pcat__name', text: inp.names[r.index] }),
          h(doc, 'div', { className: 'ss-pcat__count', text: r.hidden ? t('cat.hidden') : formatCount(inp.counts[r.index]) })
        ]),
        moveButton('ss-pcat__up', 'Move up', at > 0, function () { e.move(at, -1); save(); paint(); }),
        moveButton('ss-pcat__down', 'Move down', at < n - 1, function () {
          const to = e.move(at, 1);
          if (to >= shown) { shown = to + 1; }
          save();
          paint();
        })
      ]);
      row.addEventListener('click', function () { e.toggle(at); save(); paint(); }, false);
      list.appendChild(row);
    }
    if (end < n) {
      list.appendChild(phoneButton(doc, t('phone.showMore', { n: n - end }), false, function () { shown += CATEGORY_STEP; paint(); }));
    }
  }

  const root = h(doc, 'div', { className: 'ss-pcat is-hidden', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, t('cat.title'), function () { api.close(); }),
    h(doc, 'div', { className: 'ss-pcat__head' }, [sub, tools, note]),
    list
  ]);

  const api: PhoneCategorySheet = {
    element: root,
    isOpen: function () { return !!input; },
    open: function (i) {
      input = i;
      ed = createCategoryEditor(i.provider, i.listed, i.prefs);
      shown = CATEGORY_STEP;
      changed = false;
      note.textContent = '';
      note.className = 'ss-pcat__note';
      root.className = 'ss-pcat';
      paint();
      list.scrollTop = 0;
    },
    close: function () {
      const was = input;
      if (!was) { return; }
      const ch = changed;
      input = null;
      ed = null;
      root.className = 'ss-pcat is-hidden';
      clear(list);
      clear(tools);
      was.closed(ch);
    }
  };
  return api;
}

/** "Restore defaults?" as on the TV (Cancel first); `run` resets the stored prefs. */
export function askRestore(nav: Router, t: Translate, section: string, run: () => void): void {
  const cp: ConfirmParams = {
    title: t('cat.restoreTitle'), paragraphs: [t('cat.restoreText', { section: section })],
    buttons: [{ label: t('common.cancel') }, { label: t('cat.restoreOk'), run: run }]
  };
  nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
}

/** The chip index to show after the prefs changed: the same category if still listed, else All. */
export function samePick<T extends { kind: string; id: string }>(was: T | undefined, now: T[]): number {
  let all = 0;
  for (let i = 0; i < now.length; i++) {
    if (was && now[i].kind === was.kind && now[i].id === was.id) { return i; }
    if (now[i].kind === 'all') { all = i; }
  }
  return all;
}
