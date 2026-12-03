// Add M3U / add Xtream / edit playlist. Fields are rows; OK on a text row opens the on-screen
// keyboard, OK on the format row toggles it. Validation and storage are the PlaylistService's job:
// this screen only collects values and shows the service's error code as a message.
//
// Credentials are never read back: when editing, the username, password and M3U address show
// "Unchanged" and are only sent to the service if the user typed a replacement. Displayed URLs
// have their credential parts masked.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import { createFrame, createRowList, setMessage } from '../components/ui.ts';
import type { Frame, Row } from '../components/ui.ts';
import type { PlaylistChanges, PlaylistService, SaveDefResult } from '../services/playlist-service.ts';
import { MAX_PLAYLISTS } from '../services/playlist-service.ts';
import type { LiveFormat, PlaylistDef } from '../models/content.ts';
import type { KeyboardMode, KeyboardParams } from './keyboard-overlay.ts';
import type { Translate } from '../i18n/strings.ts';
import { maskUrl } from './format.ts';
import { PHONE_PAIR_SCREEN } from './ai-phone-pair-screen.ts';
import { m3uPurpose, xtreamPurpose } from './playlist-pair.ts';
import type { PairPanel, PairPanelEvents, PairPurpose } from '../components/pair-panel.ts';
import { M3U_PAIR_KIND, XTREAM_PAIR_KIND } from './playlist-pair.ts';
import type { M3uDetails, XtreamDetails } from './playlist-pair.ts';
import { h } from '../utils/dom.ts';
import { xtreamFromLink } from '../content/credential-template.ts';
import type { ConfirmParams } from './confirm-dialog.ts';

export type FormMode = 'add-m3u' | 'add-xtream' | 'edit';

export interface FormDeps {
  doc: Document;
  playlists: PlaylistService;
  t: Translate;
  /** Opens text entry: the system IME where preferred, else the app keyboard (Stage 5). */
  openText?: (nav: Router, p: KeyboardParams) => void;
  /** Phone pairing panel: Add forms show the QR code on the left, the fields on the right. */
  pairPanel?: (purpose: PairPurpose, ev: PairPanelEvents) => PairPanel;
  /** Playlists by MAC address: takes the place of the pairing panel. */
  devicePanel?: (ev: PairPanelEvents) => PairPanel;
}

export interface FormParams {
  mode: FormMode;
  id?: string;
}

type FieldId = 'phone' | 'name' | 'url' | 'server' | 'username' | 'password' | 'epg' | 'format';

interface Field {
  id: FieldId;
  label: string;
  /** 'action': the "Fill in with phone (QR)" row (when phone pairing is available). */
  kind: KeyboardMode | 'choice' | 'action';
  max: number;
  /** For edit: credential fields start as "unchanged". */
  credential: boolean;
}

export function createPlaylistForm(d: FormDeps, p: FormParams, nav: Router): Screen {
  const t = d.t;
  const existing: PlaylistDef | null = p.mode === 'edit' && p.id ? d.playlists.get(p.id) : null;
  const kind = p.mode === 'add-xtream' || (existing && existing.kind === 'xtream') ? 'xtream' : 'm3u';
  const editing = p.mode === 'edit';
  // Add: the pairing panel sits next to the fields. Edit: a "Fill in with phone (QR)" row opens
  // the full-screen pairing screen.
  const embedded = !editing && !!(d.devicePanel || d.pairPanel);
  const fields: Field[] = [];
  if (!embedded && nav.isRegistered(PHONE_PAIR_SCREEN)) {
    fields.push({ id: 'phone', label: t('form.phoneQr'), kind: 'action', max: 0, credential: false });
  }
  fields.push({ id: 'name', label: t('form.name'), kind: 'text', max: 64, credential: false });
  if (kind === 'm3u') {
    fields.push({ id: 'url', label: t('form.url'), kind: 'url', max: 2048, credential: true });
  } else {
    fields.push({ id: 'server', label: t('form.server'), kind: 'url', max: 256, credential: false });
    fields.push({ id: 'username', label: t('form.username'), kind: 'text', max: 256, credential: true });
    fields.push({ id: 'password', label: t('form.password'), kind: 'secret', max: 256, credential: true });
  }
  fields.push({ id: 'epg', label: t('form.epg'), kind: 'url', max: 2048, credential: false });
  fields.push({ id: 'format', label: t('form.format'), kind: 'choice', max: 0, credential: false });

  const values: Record<string, string> = { name: '', url: '', server: '', username: '', password: '', epg: '' };
  const touched: Record<string, boolean> = {};
  let format: LiveFormat = 'ts';
  if (existing) {
    values.name = existing.name;
    values.server = existing.server;
    values.epg = existing.epgUrl || '';
    format = existing.liveFormat;
  }
  let saving = false;
  let filledFromPhone = false;
  let frame: Frame | null = null;
  const list = createRowList(d.doc, 'ss-rows--form');
  const buttons = createButtonList(d.doc, [t('common.save'), t('common.cancel')], true);

  function display(f: Field): Row {
    if (f.kind === 'action') {
      return { primary: f.label, secondary: kind === 'm3u' ? t('form.phoneQrHintM3u') : t('form.phoneQrHint') };
    }
    if (f.kind === 'choice') {
      return { primary: f.label, secondary: format === 'ts' ? t('form.format.ts') : t('form.format.m3u8') };
    }
    const v = values[f.id];
    if (editing && f.credential && !touched[f.id]) {
      return { primary: f.label, secondary: t('form.unchanged') };
    }
    if (!v) {
      return { primary: f.label, secondary: t('form.empty') };
    }
    if (f.kind === 'secret') {
      let dots = '';
      for (let i = 0; i < v.length && i < 32; i++) { dots += '•'; }
      return { primary: f.label, secondary: dots };
    }
    return { primary: f.label, secondary: f.kind === 'url' ? maskUrl(v) : v };
  }

  function render(): void {
    const rows: Row[] = [];
    for (let i = 0; i < fields.length; i++) {
      rows.push(display(fields[i]));
    }
    list.setRows(rows);
  }

  /** Details from the phone (after the check code was confirmed on the TV): fill in, the user saves. */
  function fillFromPhone(v: XtreamDetails): void {
    values.server = v.server;
    values.username = v.username;
    values.password = v.password;
    touched.server = true;
    touched.username = true;
    touched.password = true;
    if (v.name && !values.name) { values.name = v.name; }
    filledFromPhone = true;
    render();
  }

  /** M3U link from the phone (after the check code was confirmed on the TV). */
  function fillM3uFromPhone(v: M3uDetails): void {
    values.url = v.url;
    touched.url = true;
    if (v.epg) { values.epg = v.epg; }
    if (v.name && !values.name) { values.name = v.name; }
    filledFromPhone = true;
    render();
  }

  function edit(i: number): void {
    const f = fields[i];
    if (f.kind === 'action') {
      nav.push(PHONE_PAIR_SCREEN, kind === 'm3u'
        ? { kind: M3U_PAIR_KIND, fill: fillM3uFromPhone }
        : { kind: XTREAM_PAIR_KIND, fill: fillFromPhone });
      return;
    }
    if (f.kind === 'choice') {
      format = format === 'ts' ? 'm3u8' : 'ts';
      render();
      return;
    }
    const kp: KeyboardParams = {
      title: f.label,
      // A credential is never pre-filled when editing: the user types a full replacement.
      value: editing && f.credential && !touched[f.id] ? '' : values[f.id],
      mode: f.kind,
      maxLength: f.max,
      onDone: function (v) {
        values[f.id] = v;
        touched[f.id] = true;
        render();
        focus.focus('fields', i);
      }
    };
    if (d.openText) {
      d.openText(nav, kp);
    } else {
      nav.openOverlay('keyboard', kp as unknown as Record<string, unknown>);
    }
  }

  function errorText(r: SaveDefResult): string {
    if (r.ok) {
      return '';
    }
    return t('form.err.' + r.code, { max: MAX_PLAYLISTS });
  }

  /**
   * An M3U link that is really an Xtream login (…/get.php?username=…&password=…): offer to add it
   * as an Xtream account. Many providers no longer serve get.php (HTTP 884) while the Xtream API
   * works, and Xtream also gives Movies and Series.
   */
  function askConvert(): void {
    const c: ConfirmParams = {
      title: t('form.xtLinkTitle'),
      paragraphs: [t('form.xtLinkText')],
      buttons: [
        { label: t('form.xtLinkUse'), run: function () { save('xtream'); } },
        { label: t('form.xtLinkKeep'), run: function () { save('m3u'); } },
        { label: t('common.cancel') }
      ]
    };
    nav.openOverlay('confirm', c as unknown as Record<string, unknown>);
  }

  function save(choice?: 'xtream' | 'm3u'): void {
    if (saving || !frame) {
      return;
    }
    const asXtream = !editing && kind === 'm3u' ? xtreamFromLink(values.url) : null;
    if (asXtream && !choice) { askConvert(); return; }
    saving = true;
    setMessage(frame.message, t('form.saving'));
    let pending: Promise<SaveDefResult>;
    if (!editing && asXtream && choice === 'xtream') {
      pending = d.playlists.add({ name: values.name, kind: 'xtream', server: asXtream.server, username: asXtream.username, password: asXtream.password, epgUrl: values.epg, liveFormat: format });
    } else if (!editing) {
      pending = d.playlists.add(kind === 'm3u'
        ? { name: values.name, kind: 'm3u', url: values.url, epgUrl: values.epg, liveFormat: format }
        : { name: values.name, kind: 'xtream', server: values.server, username: values.username, password: values.password, epgUrl: values.epg, liveFormat: format });
    } else {
      const ch: PlaylistChanges = { name: values.name, epgUrl: values.epg ? values.epg : null, liveFormat: format };
      if (kind === 'm3u' && touched.url) { ch.url = values.url; }
      if (kind === 'xtream') {
        if (existing && values.server !== existing.server) { ch.server = values.server; }
        if (touched.username) { ch.username = values.username; }
        if (touched.password) { ch.password = values.password; }
      }
      pending = d.playlists.update(p.id || '', ch);
    }
    pending.then(function (r) {
      saving = false;
      if (!frame) {
        return;
      }
      if (!r.ok) {
        setMessage(frame.message, errorText(r), 'error');
        return;
      }
      // Forget typed credentials as soon as they are stored.
      values.password = '';
      values.username = '';
      values.url = '';
      if (editing) {
        nav.pop();
      } else {
        nav.replace('playlist-details', { id: r.playlist.id, autoRefresh: true });
      }
    }, function () {
      // CP2 F12: an unexpected failure must never leave the form stuck on "Saving…".
      // Only the generic storage message is shown (error details could contain typed input).
      saving = false;
      if (!frame) {
        return;
      }
      setMessage(frame.message, t('form.err.storage'), 'error');
    });
  }

  // Embedded pairing panel (Add forms): confirmed details fill the fields at once and Save is focused.
  const panelEvents: PairPanelEvents = {
    close: function () { /* embedded: never closes the form */ },
    buttonsChanged: function (want: boolean) {
      const cur = focus.current();
      if (want || (cur && cur.zone === 'pair')) {
        focus.focus('pair', 0);
        if (panel) { panel.setFocused(0, true); } // new elements: the focus manager skips an unchanged position
      }
    }
  };
  const panel: PairPanel | null = embedded && d.devicePanel ? d.devicePanel(panelEvents) : embedded && d.pairPanel ? d.pairPanel(
    kind === 'm3u'
      ? m3uPurpose(t, function (v) { fillM3uFromPhone(v); filledHere(); })
      : xtreamPurpose(t, function (v) { fillFromPhone(v); filledHere(); }),
    panelEvents) : null;

  function filledHere(): void {
    filledFromPhone = false;
    if (frame) { setMessage(frame.message, t('form.phoneFilled')); }
    focus.focus('buttons', 0);
    buttons.setFocused(0, true);
  }

  const focus = createFocusManager(function (zone, index, focused) {
    if (zone === 'fields') { list.setFocused(index, focused); } else if (zone === 'pair') { if (panel) { panel.setFocused(index, focused); } } else { buttons.setFocused(index, focused); }
  });
  focus.register({ id: 'fields', kind: 'column', size: function () { return list.size(); }, neighbours: panel ? { down: 'buttons', left: 'pair' } : { down: 'buttons' }, onSelect: edit });
  focus.register({
    id: 'buttons', kind: 'row', size: function () { return buttons.size(); }, neighbours: panel ? { up: 'fields', left: 'pair' } : { up: 'fields' },
    onSelect: function (i) { if (i === 0) { save(); } else { nav.pop(); } }
  });
  if (panel) {
    focus.register({
      id: 'pair', kind: 'row', size: function () { return panel.size(); }, neighbours: { right: 'fields' },
      onSelect: function (i) { panel.select(i); }
    });
  }

  return {
    mount: function (layer: HostLayer) {
      const title = editing ? t('form.edit') : kind === 'm3u' ? t('form.addM3u') : t('form.addXtream');
      frame = createFrame(d.doc, t('app.title'), title);
      // CP1 (R0 decision 4): no secure store on this device: the login is not stored.
      if (!d.playlists.credentialsPersistent()) {
        frame.body.appendChild(h(d.doc, 'div', { className: 'ss-message ss-form__session', text: t('form.sessionOnly') }));
      }
      const formPanel = h(d.doc, 'div', { className: 'ss-panel ss-panel--wide' }, [list.element, buttons.element]);
      if (panel) {
        // QR code on the left, the input fields on the right.
        frame.body.appendChild(h(d.doc, 'div', { className: 'ss-form-split' }, [
          h(d.doc, 'div', { className: 'ss-panel ss-form-split__pair' }, [
            h(d.doc, 'div', { className: 'ss-panel__label', text: d.devicePanel ? t('device.title') : t('form.phoneQr') }),
            h(d.doc, 'div', { className: 'ss-message ss-form-split__hint', text: d.devicePanel ? t('device.hint') : kind === 'm3u' ? t('form.phoneQrHintM3u') : t('form.phoneQrHint') }),
            panel.element
          ]),
          formPanel
        ]));
      } else {
        frame.body.appendChild(formPanel);
      }
      (layer.element as HTMLElement).appendChild(frame.root);
      render();
      focus.focus('fields', 0);
      if (panel) { panel.start(); }
    },
    onShow: function () {
      render();
      if (filledFromPhone && frame) {
        filledFromPhone = false;
        setMessage(frame.message, t('form.phoneFilled'));
        // Focus Save: the details are in, the user checks the rows and confirms.
        focus.focus('buttons', 0);
      }
    },
    onHide: function () { /* nothing running */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'up' || e.key === 'down' || e.key === 'left' || e.key === 'right') {
        return focus.move(e.key);
      }
      if (e.key === 'ok') {
        return focus.select();
      }
      return false;
    },
    onBack: function () { return false; }, // router pops = cancel
    destroy: function () {
      if (panel) { panel.destroy(); }
      values.password = '';
      values.username = '';
      values.url = '';
      frame = null;
    }
  };
}
