// Small building blocks of the phone screens (multi-device Android, D10): the top bar with a back
// arrow and a title, and labelled text fields that use the Android keyboard (D6). Android bundle only.
import { createIcon } from '../../components/brand.ts';
import { h } from '../../utils/dom.ts';

/** Top bar: ← and the title. back() runs on a tap on the arrow. */
export function phoneTopBar(doc: Document, title: string, back: () => void): HTMLElement {
  const arrow = h(doc, 'div', { className: 'ss-pbar__back', attrs: { role: 'button', 'aria-label': 'Back' } }, [createIcon(doc, 'back', '', 'ss-pbar__icon')]);
  arrow.addEventListener('click', function () { back(); }, false);
  return h(doc, 'div', { className: 'ss-pbar' }, [arrow, h(doc, 'div', { className: 'ss-pbar__title', text: title })]);
}

export type PhoneFieldKind = 'text' | 'url' | 'secret';

export interface PhoneField {
  readonly element: HTMLElement;
  readonly input: HTMLInputElement;
  value(): string;
  /** True once the user typed in it (credentials that stay untouched are not sent when editing). */
  touched(): boolean;
}

/** A labelled <input>: the Android keyboard types into it; nothing is auto-corrected or capitalised. */
export function phoneField(doc: Document, label: string, kind: PhoneFieldKind, value: string, max: number, placeholder: string): PhoneField {
  const input = doc.createElement('input') as HTMLInputElement;
  input.className = 'ss-pfield__input';
  input.type = kind === 'secret' ? 'password' : kind === 'url' ? 'url' : 'text';
  input.value = value;
  input.maxLength = max;
  if (placeholder) { input.placeholder = placeholder; }
  input.setAttribute('autocomplete', kind === 'secret' ? 'off' : 'off');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('spellcheck', 'false');
  let changed = false;
  input.addEventListener('input', function () { changed = true; }, false);
  const el = h(doc, 'label', { className: 'ss-pfield' }, [h(doc, 'div', { className: 'ss-pfield__label', text: label })]);
  el.appendChild(input);
  return {
    element: el,
    input: input,
    value: function () { return input.value.replace(/^\s+|\s+$/g, ''); },
    touched: function () { return changed; }
  };
}

/** A full-width button of the phone screens. */
export function phoneButton(doc: Document, label: string, primary: boolean, act: () => void): HTMLElement {
  const b = h(doc, 'div', { className: 'ss-pbtn' + (primary ? ' ss-pbtn--primary' : ''), attrs: { role: 'button' }, text: label });
  b.addEventListener('click', function () { act(); }, false);
  return b;
}
