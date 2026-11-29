// C8-C3: time-shifted channel copies ("MA - 2M MAROC +6H", "MA - 2M TNT -4", "TF1 +1").
// Reads the shift mark from a channel name. Only explicit marks at the end of the name (after
// quality marks are removed) count, so "Canal+ 1" or "M6 Music" are never read as a shift.
// The base channel must then be found separately (same category, same normalised name).

export interface ShiftMark {
  /** The name without the shift mark (quality marks kept; the caller normalises). */
  base: string;
  /** Shift in minutes (+360 for "+6H", -240 for "-4", +60 for "+1"). */
  min: number;
}

const QUALITY_TAIL = /(\s+(?:uhd|fhd|hd|sd|4k|lq|hevc|◉))+\s*$/i;
// "+6H", "+6 H", "-4", "+1", "+24h"; hours 1..24. A bare number needs a sign.
const SHIFT = /\s([+-])\s?(\d{1,2})\s?(h|hr|hrs)?\s*$/i;

export function shiftOfName(name: string): ShiftMark | null {
  let s = String(name || '').replace(QUALITY_TAIL, '');
  const m = SHIFT.exec(s);
  if (!m) { return null; }
  const h = parseInt(m[2], 10);
  if (!(h >= 1 && h <= 24)) { return null; }
  s = s.slice(0, m.index).replace(QUALITY_TAIL, '').replace(/\s+$/, '');
  if (s.replace(/[^0-9A-Za-zÀ-ɏ]/g, '').length < 2) { return null; } // a name, not just a tag
  return { base: s, min: (m[1] === '-' ? -1 : 1) * h * 60 };
}
