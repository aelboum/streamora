// Saving the Add / Edit playlist form (multi-device Android, D10): shared by the TV form
// (playlist-form-screen.ts) and the phone form (phone/phone-playlist-form.ts). Moved unchanged from
// the TV form. Validation and storage stay the PlaylistService's job; only the values typed are sent,
// and a credential that was not retyped while editing is never sent.
import type { PlaylistChanges, PlaylistInput, PlaylistService, SaveDefResult } from '../services/playlist-service.ts';
import type { LiveFormat, PlaylistDef } from '../models/content.ts';
import { xtreamFromLink } from '../content/credential-template.ts';

export interface PlaylistFormValues {
  name: string;
  url: string;
  server: string;
  username: string;
  password: string;
  epg: string;
}

export interface PlaylistFormSave {
  kind: 'm3u' | 'xtream';
  editing: boolean;
  existing: PlaylistDef | null;
  id: string;
  values: PlaylistFormValues;
  /** Credential fields the user typed (editing: the others stay as stored). */
  touched: Record<string, boolean>;
  format: LiveFormat;
  /** The answer to "add this M3U link as an Xtream account?" (see linkIsXtream). */
  choice?: 'xtream' | 'm3u';
}

/** An M3U link that is really an Xtream login (…/get.php?username=…): the form asks how to add it. */
export function linkIsXtream(s: { kind: 'm3u' | 'xtream'; editing: boolean; values: PlaylistFormValues }): boolean {
  return !s.editing && s.kind === 'm3u' && !!xtreamFromLink(s.values.url);
}

/**
 * "Add as Xtream account" for an M3U link: the login is tried through the Xtream API first. A server
 * that answers but not as Xtream (some providers serve only get.php) gets the link as M3U instead, so
 * the account loads. No answer at all (offline): added as Xtream, as chosen.
 */
export function addLinkAsXtream(pl: PlaylistService, xtream: PlaylistInput, m3u: PlaylistInput): Promise<SaveDefResult> {
  if (!pl.checkXtream || xtream.kind !== 'xtream') { return pl.add(xtream); }
  return pl.checkXtream(xtream.server || '', xtream.username || '', xtream.password || '').then(function (works) {
    return pl.add(works === 'no' ? m3u : xtream);
  });
}

export function savePlaylistForm(pl: PlaylistService, s: PlaylistFormSave): Promise<SaveDefResult> {
  const v = s.values;
  const asXtream = !s.editing && s.kind === 'm3u' ? xtreamFromLink(v.url) : null;
  if (!s.editing && asXtream && s.choice === 'xtream') {
    return addLinkAsXtream(pl,
      { name: v.name, kind: 'xtream', server: asXtream.server, username: asXtream.username, password: asXtream.password, epgUrl: v.epg, liveFormat: s.format },
      { name: v.name, kind: 'm3u', url: v.url, epgUrl: v.epg, liveFormat: s.format });
  }
  if (!s.editing) {
    return pl.add(s.kind === 'm3u'
      ? { name: v.name, kind: 'm3u', url: v.url, epgUrl: v.epg, liveFormat: s.format }
      : { name: v.name, kind: 'xtream', server: v.server, username: v.username, password: v.password, epgUrl: v.epg, liveFormat: s.format });
  }
  const ch: PlaylistChanges = { name: v.name, epgUrl: v.epg ? v.epg : null, liveFormat: s.format };
  if (s.kind === 'm3u' && s.touched.url) { ch.url = v.url; }
  if (s.kind === 'xtream') {
    if (s.existing && v.server !== s.existing.server) { ch.server = v.server; }
    if (s.touched.username) { ch.username = v.username; }
    if (s.touched.password) { ch.password = v.password; }
  }
  return pl.update(s.id, ch);
}
