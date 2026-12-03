// The part of an HLS playlist a recorder needs (2026-12-03). Pure; URLs are never logged.
export interface HlsSegment { seq: number; dur: number; url: string }

export interface HlsList {
  /** A media playlist inside a master playlist; '' for a media playlist. */
  variant: string;
  segments: HlsSegment[];
  target: number;
  /** Encrypted, byte ranges or fMP4: cannot be appended to one .ts file. */
  unsupported: boolean;
}

export function absoluteUrl(base: string, uri: string): string {
  if (/^https?:\/\//i.test(uri)) { return uri; }
  const m = /^(https?:)(\/\/[^/?#]+)([^?#]*)/i.exec(base);
  if (!m) { return uri; }
  if (uri.substring(0, 2) === '//') { return m[1] + uri; }
  return m[1] + m[2] + (uri.charAt(0) === '/' ? uri : (m[3] || '/').replace(/[^/]*$/, '') + uri);
}

/** null = not a playlist. A master playlist gives its variant with the highest bandwidth. */
export function parseMediaPlaylist(text: string, base: string): HlsList | null {
  if (text.indexOf('#EXTM3U') < 0) { return null; }
  const lines = text.split(/\r?\n/);
  const out: HlsList = { variant: '', segments: [], target: 6, unsupported: false };
  let seq = 0;
  let dur = 0;
  let best = -1;
  let band = -1; // bandwidth of the variant whose address comes next
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) { continue; }
    if (l.indexOf('#EXT-X-STREAM-INF:') === 0) {
      const m = /[:,]BANDWIDTH=(\d+)/.exec(l);
      band = m ? +m[1] : 0;
    } else if (l.indexOf('#EXT-X-KEY:') === 0) {
      if (l.indexOf('METHOD=NONE') < 0) { out.unsupported = true; }
    } else if (l.indexOf('#EXT-X-MAP') === 0 || l.indexOf('#EXT-X-BYTERANGE') === 0) {
      out.unsupported = true;
    } else if (l.indexOf('#EXT-X-MEDIA-SEQUENCE:') === 0) {
      seq = +l.substring(22) || 0;
    } else if (l.indexOf('#EXT-X-TARGETDURATION:') === 0) {
      out.target = +l.substring(22) || 6;
    } else if (l.indexOf('#EXTINF:') === 0) {
      dur = parseFloat(l.substring(8)) || 0;
    } else if (l.charAt(0) !== '#') {
      if (band >= 0) {
        if (band > best) { best = band; out.variant = absoluteUrl(base, l); }
        band = -1;
      } else {
        out.segments.push({ seq: seq, dur: dur, url: absoluteUrl(base, l) });
        seq++;
      }
    }
  }
  return out;
}
