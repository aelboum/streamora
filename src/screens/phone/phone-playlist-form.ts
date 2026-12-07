// Phone Add M3U / Add Xtream / Edit playlist (multi-device Android, D6 / D10): real text fields with
// the Android keyboard (paste works), the same values and the same save as the TV form
// (playlist-form-save.ts). Credentials are never read back: when editing, the username, password and
// M3U address stay empty ("Unchanged") and are only sent if the user types a replacement. The phone
// has no QR pairing panel: the link can be pasted straight into the field.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { FormDeps, FormParams } from '../playlist-form-screen.ts';
import type { LiveFormat, PlaylistDef } from '../../models/content.ts';
import type { SaveDefResult } from '../../services/playlist-service.ts';
import { MAX_PLAYLISTS } from '../../services/playlist-service.ts';
import { linkIsXtream, savePlaylistForm } from '../playlist-form-save.ts';
import type { PlaylistFormValues } from '../playlist-form-save.ts';
import { phoneButton, phoneField, phoneTopBar } from './phone-ui.ts';
import type { PhoneField } from './phone-ui.ts';
import { clear, h } from '../../utils/dom.ts';

export function createPhonePlaylistForm(d: FormDeps, p: FormParams, nav: Router): Screen {
  const t = d.t;
  const doc = d.doc;
  const existing: PlaylistDef | null = p.mode === 'edit' && p.id ? d.playlists.get(p.id) : null;
  const kind: 'm3u' | 'xtream' = p.mode === 'add-xtream' || (existing && existing.kind === 'xtream') ? 'xtream' : 'm3u';
  const editing = p.mode === 'edit';
  let format: LiveFormat = existing ? existing.liveFormat : 'ts';
  let saving = false;
  let alive = true;

  const unchanged = editing ? t('form.unchanged') : '';
  const name = phoneField(doc, t('form.name'), 'text', existing ? existing.name : '', 64, '');
  const fields: Record<string, PhoneField> = { name: name };
  if (kind === 'm3u') {
    fields.url = phoneField(doc, t('form.url'), 'url', '', 2048, unchanged || 'http://');
  } else {
    fields.server = phoneField(doc, t('form.server'), 'url', existing ? existing.server : '', 256, 'http://');
    fields.username = phoneField(doc, t('form.username'), 'text', '', 256, unchanged);
    fields.password = phoneField(doc, t('form.password'), 'secret', '', 256, unchanged);
  }
  fields.epg = phoneField(doc, t('form.epg'), 'url', existing && existing.epgUrl ? existing.epgUrl : '', 2048, '');

  const formatBox = h(doc, 'div', { className: 'ss-pseg' });
  const formats: LiveFormat[] = ['ts', 'm3u8'];
  function paintFormat(): void {
    for (let i = 0; i < formatBox.childNodes.length; i++) {
      (formatBox.childNodes[i] as HTMLElement).className = 'ss-pseg__item' + (formats[i] === format ? ' is-on' : '');
    }
  }
  for (let i = 0; i < formats.length; i++) {
    const f = formats[i];
    const it = h(doc, 'div', { className: 'ss-pseg__item', attrs: { role: 'button' }, text: t(f === 'ts' ? 'form.format.ts' : 'form.format.m3u8') });
    it.addEventListener('click', function () { format = f; paintFormat(); }, false);
    formatBox.appendChild(it);
  }
  paintFormat();

  const message = h(doc, 'div', { className: 'ss-pform__msg' });
  const ask = h(doc, 'div', { className: 'ss-pform__ask is-hidden' });
  function setMessage(text: string, error: boolean): void {
    message.textContent = text;
    message.className = 'ss-pform__msg' + (error ? ' is-error' : '');
  }

  function values(): PlaylistFormValues {
    function v(k: string): string { return fields[k] ? fields[k].value() : ''; }
    return { name: v('name'), url: v('url'), server: v('server'), username: v('username'), password: v('password'), epg: v('epg') };
  }
  function touched(): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const k in fields) { if (Object.prototype.hasOwnProperty.call(fields, k)) { out[k] = fields[k].touched(); } }
    return out;
  }
  function errorText(r: SaveDefResult): string { return r.ok ? '' : t('form.err.' + r.code, { max: MAX_PLAYLISTS }); }

  /** An M3U link that is really an Xtream login: asked here, on the form, instead of a TV dialog. */
  function askConvert(): void {
    clear(ask);
    ask.className = 'ss-pform__ask';
    ask.appendChild(h(doc, 'div', { className: 'ss-pform__asktitle', text: t('form.xtLinkTitle') }));
    ask.appendChild(h(doc, 'div', { className: 'ss-pform__asktext', text: t('form.xtLinkText') }));
    ask.appendChild(phoneButton(doc, t('form.xtLinkUse'), true, function () { hideAsk(); save('xtream'); }));
    ask.appendChild(phoneButton(doc, t('form.xtLinkKeep'), false, function () { hideAsk(); save('m3u'); }));
  }
  function hideAsk(): void { clear(ask); ask.className = 'ss-pform__ask is-hidden'; }

  function save(choice?: 'xtream' | 'm3u'): void {
    if (saving) { return; }
    const vals = values();
    if (!choice && linkIsXtream({ kind: kind, editing: editing, values: vals })) { askConvert(); return; }
    saving = true;
    setMessage(t('form.saving'), false);
    savePlaylistForm(d.playlists, { kind: kind, editing: editing, existing: existing, id: p.id || '', values: vals, touched: touched(), format: format, choice: choice }).then(function (r) {
      saving = false;
      if (!alive) { return; }
      if (!r.ok) { setMessage(errorText(r), true); return; }
      // Forget typed credentials as soon as they are stored.
      if (fields.password) { fields.password.input.value = ''; }
      if (fields.username) { fields.username.input.value = ''; }
      if (fields.url) { fields.url.input.value = ''; }
      if (editing) { nav.pop(); } else { nav.replace('playlist-details', { id: r.playlist.id, autoRefresh: true }); }
    }, function () {
      // Only the generic storage message: error details could contain typed input.
      saving = false;
      if (alive) { setMessage(t('form.err.storage'), true); }
    });
  }

  const form = doc.createElement('form');
  form.className = 'ss-pform__fields';
  form.setAttribute('autocomplete', 'off');
  form.addEventListener('submit', function (e: Event) { e.preventDefault(); save(); }, false);
  for (const k in fields) { if (Object.prototype.hasOwnProperty.call(fields, k)) { form.appendChild(fields[k].element); } }
  form.appendChild(h(doc, 'div', { className: 'ss-pfield' }, [h(doc, 'div', { className: 'ss-pfield__label', text: t('form.format') }), formatBox]));

  const root = h(doc, 'div', { className: 'ss-pform', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, t(editing ? 'form.edit' : kind === 'm3u' ? 'form.addM3u' : 'form.addXtream'), function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-pform__body' }, [
      form,
      ask,
      message,
      phoneButton(doc, t('common.save'), true, function () { save(); }),
      phoneButton(doc, t('common.cancel'), false, function () { nav.pop(); })
    ])
  ]);

  return {
    mount: function (layer: HostLayer) { (layer.element as HTMLElement).appendChild(root); },
    onShow: function () { /* fields keep what was typed */ },
    onHide: function () { /* nothing running */ },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () {
      alive = false;
      // Typed credentials do not outlive the screen.
      for (const k in fields) { if (Object.prototype.hasOwnProperty.call(fields, k)) { fields[k].input.value = ''; } }
      clear(root);
    }
  };
}
