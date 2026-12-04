// TV guide: details of a programme that is not on now (OK on an upcoming or an ended programme
// without catch-up). Title, channel, time, description and buttons:
//   upcoming: Remind me / Cancel reminder · Record / Cancel recording · Watch channel · AI info
//   ended:    Watch channel · Search in Movies & Series (K) · AI info   (note: no catch-up)
// "Watch channel" plays what is on now. Back closes the dialog.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { Translate } from '../i18n/strings.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import type { ButtonList } from '../components/button-list.ts';
import { clear, h } from '../utils/dom.ts';
import { ageBadge } from '../components/age-badge.ts';

export const PROGRAMME_SCREEN = 'guide-programme';

export interface ProgrammeParams {
  channel: string;
  title: string;
  start: number;
  end: number;
  desc?: string;
  /** Age rating from the guide (Kijkwijzer), shown as a badge. */
  rating?: string;
  state: 'upcoming' | 'ended';
  /** Upcoming only: a reminder is set; toggleReminder() switches it and returns the new state,
   *  or null when it could not be set (list full, programme started meanwhile). */
  reminded?: boolean;
  toggleReminder?: () => boolean | null;
  /** Upcoming only: a recording is scheduled; toggleRecord() returns the new state or the text key of the reason. */
  recorded?: boolean;
  toggleRecord?: () => boolean | string;
  watch: () => void;
  ai: () => void;
  /** K: ended programme without catch-up: look for it in the provider's films and series. */
  search?: () => void;
}

export interface ProgrammeDeps {
  doc: Document;
  t: Translate;
}

function two(n: number): string { return (n < 10 ? '0' : '') + n; }
function clock(ms: number): string { const x = new Date(ms); return two(x.getHours()) + ':' + two(x.getMinutes()); }

export function createProgrammeOverlay(d: ProgrammeDeps, p: ProgrammeParams, nav: Router): Screen {
  const t = d.t;
  let reminded = !!p.reminded;
  let recorded = !!p.recorded;
  let buttons: ButtonList | null = null;
  let actions: Array<() => void> = [];
  let box: HTMLElement | null = null;
  let note: HTMLElement | null = null;

  const focus = createFocusManager(function (_z, index, focused) { if (buttons) { buttons.setFocused(index, focused); } });
  focus.register({
    id: 'buttons', kind: 'row', size: function () { return buttons ? buttons.size() : 0; }, neighbours: {},
    onSelect: function (i) { if (actions[i]) { actions[i](); } }
  });

  function then(fn: () => void): () => void {
    return function () { nav.closeOverlay(); fn(); };
  }

  function paintButtons(keep: number): void {
    if (!box) { return; }
    const labels: string[] = [];
    actions = [];
    if (p.state === 'upcoming' && p.toggleReminder) {
      const toggle = p.toggleReminder;
      labels.push(reminded ? t('prog.unremind') : t('prog.remind'));
      actions.push(function () {
        const r = toggle();
        if (r === null) {
          if (note) { note.textContent = t('prog.remindFailed'); }
        } else {
          reminded = r;
          if (note) { note.textContent = r ? t('prog.reminded') : ''; }
        }
        paintButtons(0);
      });
    }
    if (p.state === 'upcoming' && p.toggleRecord) {
      const record = p.toggleRecord;
      const at = labels.length;
      labels.push(recorded ? t('prog.unrecord') : t('prog.record'));
      actions.push(function () {
        const r = record();
        if (typeof r === 'boolean') { recorded = r; }
        if (note) { note.textContent = typeof r === 'string' ? t(r) : r ? t('prog.recordSet') : reminded ? t('prog.reminded') : ''; }
        paintButtons(at);
      });
    }
    labels.push(t('prog.watch'));
    actions.push(then(p.watch));
    if (p.state === 'ended' && p.search) {
      labels.push(t('prog.search'));
      actions.push(then(p.search));
    }
    labels.push(t('aiinfo.button'));
    actions.push(then(p.ai));
    clear(box);
    buttons = createButtonList(d.doc, labels, true);
    box.appendChild(buttons.element);
    focus.refresh('buttons');
    focus.focus('buttons', keep);
    buttons.setFocused(keep, true);
  }

  return {
    mount: function (layer: HostLayer) {
      box = h(d.doc, 'div', { className: 'ss-dialog__buttons' });
      note = h(d.doc, 'div', { className: 'ss-aiinfo__meta ss-muted', text: p.state === 'ended' ? t('prog.noCatchup') : recorded ? t('prog.recordSet') : reminded ? t('prog.reminded') : '' });
      const when = h(d.doc, 'div', { className: 'ss-aiinfo__when ss-muted', text: p.channel + ' · ' + clock(p.start) + ' – ' + clock(p.end) });
      const age = ageBadge(d.doc, p.rating);
      if (age) { when.appendChild(age); }
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-dialog ss-dialog--aiinfo ss-dialog--programme' }, [
        h(d.doc, 'div', { className: 'ss-dialog__title', text: p.title }),
        when,
        h(d.doc, 'div', { className: 'ss-aiinfo__text', text: p.desc || t('prog.noDesc') }),
        note, box
      ]));
      paintButtons(0);
    },
    onShow: function () { /* static */ },
    onHide: function () { /* static */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'left' || e.key === 'right') { focus.move(e.key); } else if (e.key === 'ok') { focus.select(); }
      return true;
    },
    onBack: function () { return false; },
    destroy: function () { /* nothing held */ }
  };
}
