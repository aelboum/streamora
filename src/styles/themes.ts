// Visual themes (theme system, Phase B/C; docs/THEME-SYSTEM-IMPLEMENTATION-REPORT.md).
// The TV cannot use CSS custom properties (docs/PROBE-REPORT.md §5), so a theme is a colour transform:
//   - build time: scripts/build.mjs appends, per theme, a copy of every rule's colour declarations with
//     the colours transformed, scoped under the theme class (`themeCss`);
//   - run time: the theme class sits on <html> (`applyThemeClass`) and colours that screens set inline
//     (icons, poster fallbacks) go through `themeColor`.
// Switching theme is one class change; no screen, data or player state is touched.
// A theme only changes colours: layout, navigation and behaviour are identical in every theme.
// Adding a theme = one entry in THEMES (a transform), THEME_IDS and its strings (set.theme.<id>).
// ES5 only: this file is part of the app bundle.

export type ThemeId = 'original' | 'dark' | 'light' | 'gold';
export const THEME_IDS: ThemeId[] = ['original', 'dark', 'light', 'gold'];
export const DEFAULT_THEME: ThemeId = 'original';

export interface Rgba { r: number; g: number; b: number; a: number }
interface Hsl { h: number; s: number; l: number }

/** Where a colour is used: shadows keep their darkness in a light theme. */
type Use = 'fill' | 'shadow';

interface ThemeDef {
  /** Neutral colours (backgrounds, surfaces, text, overlays; chroma below 0.3). */
  neutral(c: Hsl, use: Use): Hsl;
  /** Saturated colours (accent, focus, live, status). */
  saturated(c: Hsl, use: Use): Hsl;
  /** Rules whose selector matches keep the original colours (subtitles in every theme). */
  keep: RegExp;
  /** Extra rules for the theme ("selector{declarations}"), scoped like the generated ones. */
  extra: string[];
}

const KEEP_ALWAYS = /\.ss-subs|#ss-splash/;
// Overlays over the video picture: in a light theme they stay dark (readable over any picture).
const KEEP_OVER_VIDEO = /\.ss-subs|#ss-splash|\.ss-player|\.ss-banner|\.ss-vbar|\.ss-nextep|\.ss-tracks|\.ss-numentry|\.ss-recbadge|\.ss-guide--video|\.ss-video|\.ss-aiinfo|\.ss-dialog--programme|\.ss-info/;

function clamp(x: number, lo: number, hi: number): number { return x < lo ? lo : x > hi ? hi : x; }

const THEMES: Record<string, ThemeDef> = {
  // Dark: neutral graphite instead of navy; the blue accent stays.
  dark: {
    neutral: function (c) { return { h: c.h, s: c.s * 0.1, l: c.l < 0.5 ? c.l * 0.85 : c.l }; },
    saturated: function (c) { return c; },
    keep: KEEP_ALWAYS,
    extra: []
  },
  // Light: neutral colours are mirrored in lightness (backgrounds light, text dark, white overlays
  // become dark overlays); saturated colours keep their hue and are darkened enough for a light ground.
  light: {
    neutral: function (c, use) {
      if (use === 'shadow' && c.l < 0.3) { return { h: c.h, s: c.s, l: c.l }; }
      return { h: c.h, s: c.s * 0.6, l: 1 - c.l };
    },
    saturated: function (c) { return { h: c.h, s: c.s, l: Math.min(c.l, 0.46) }; },
    keep: KEEP_OVER_VIDEO,
    extra: [
      // The white "elitestream" wordmark would vanish on a light ground.
      '.ss-wordmark{-webkit-filter:brightness(0.15);filter:brightness(0.15)}'
    ]
  },
  // Midnight Gold: warm near-black grounds, ivory text, gold accent and focus.
  gold: {
    neutral: function (c) { return { h: 36, s: c.l > 0.6 ? 0.35 : Math.min(c.s, 0.25), l: c.l }; },
    saturated: function (c) {
      // Blues and purples (the brand accent family) become gold; red, green and amber stay.
      if (c.h >= 170 && c.h <= 300) { return { h: 40, s: 0.82, l: clamp(c.l, 0.42, 0.66) }; }
      return c;
    },
    keep: KEEP_ALWAYS,
    extra: []
  }
};

export function isThemeId(x: unknown): x is ThemeId {
  return typeof x === 'string' && THEME_IDS.indexOf(x as ThemeId) >= 0;
}

/** Unknown or missing values fall back to the original theme. */
export function normalizeTheme(x: unknown): ThemeId {
  return isThemeId(x) ? x : DEFAULT_THEME;
}

export function themeClass(id: ThemeId): string { return 'ss-theme-' + id; }

// ---- colour maths -------------------------------------------------------------------------------

function hex2(n: number): string { const s = Math.round(clamp(n, 0, 255)).toString(16).toUpperCase(); return s.length < 2 ? '0' + s : s; }

export function parseColor(s: string): Rgba | null {
  const t = s.replace(/^\s+|\s+$/g, '');
  let m = /^#([0-9a-f]{3})$/i.exec(t);
  if (m) {
    const x = m[1];
    return { r: parseInt(x.charAt(0) + x.charAt(0), 16), g: parseInt(x.charAt(1) + x.charAt(1), 16), b: parseInt(x.charAt(2) + x.charAt(2), 16), a: 1 };
  }
  m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m) { return { r: parseInt(m[1].substr(0, 2), 16), g: parseInt(m[1].substr(2, 2), 16), b: parseInt(m[1].substr(4, 2), 16), a: 1 }; }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(t);
  if (m) { return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] }; }
  return null;
}

export function formatColor(c: Rgba): string {
  if (c.a >= 1) { return '#' + hex2(c.r) + hex2(c.g) + hex2(c.b); }
  return 'rgba(' + Math.round(c.r) + ', ' + Math.round(c.g) + ', ' + Math.round(c.b) + ', ' + (Math.round(c.a * 100) / 100) + ')';
}

function toHsl(c: Rgba): Hsl {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) { return { h: 0, s: 0, l: l }; }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return { h: h, s: s, l: l };
}

function hue(p: number, q: number, t: number): number {
  if (t < 0) { t += 1; }
  if (t > 1) { t -= 1; }
  if (t < 1 / 6) { return p + (q - p) * 6 * t; }
  if (t < 1 / 2) { return q; }
  if (t < 2 / 3) { return p + (q - p) * (2 / 3 - t) * 6; }
  return p;
}

function fromHsl(x: Hsl, a: number): Rgba {
  const s = clamp(x.s, 0, 1), l = clamp(x.l, 0, 1), h = ((x.h % 360) + 360) % 360 / 360;
  if (s === 0) { return { r: l * 255, g: l * 255, b: l * 255, a: a }; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return { r: hue(p, q, h + 1 / 3) * 255, g: hue(p, q, h) * 255, b: hue(p, q, h - 1 / 3) * 255, a: a };
}

function chroma(c: Rgba): number {
  return (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255;
}

function lum1(v: number): number { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
export function luminance(c: Rgba): number { return 0.2126 * lum1(c.r) + 0.7152 * lum1(c.g) + 0.0722 * lum1(c.b); }
export function contrast(a: Rgba, b: Rgba): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function mapRgba(id: ThemeId, c: Rgba, use: Use): Rgba {
  const def = THEMES[id];
  if (!def) { return c; }
  const hsl = toHsl(c);
  const out = chroma(c) < 0.3 ? def.neutral(hsl, use) : def.saturated(hsl, use);
  return fromHsl(out, c.a);
}

const COLOR_RE = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]*\)/g;

/** Transforms every colour literal in a CSS value. */
export function mapValue(id: ThemeId, value: string, use?: Use): string {
  if (id === 'original' || !THEMES[id]) { return value; }
  return value.replace(COLOR_RE, function (lit) {
    const c = parseColor(lit);
    return c ? formatColor(mapRgba(id, c, use || 'fill')) : lit;
  });
}

// ---- run time -----------------------------------------------------------------------------------

let active: ThemeId = DEFAULT_THEME;
let cache: Record<string, string> = {};

export function activeTheme(): ThemeId { return active; }

/** Sets the theme used by `themeColor` (the class on <html> is set by applyThemeClass). */
export function setActiveTheme(id: ThemeId): void {
  if (id !== active) { active = id; cache = {}; }
}

/** A colour that a screen sets inline, in the active theme. */
export function themeColor(color: string): string {
  if (active === 'original' || !color) { return color; }
  const hit = cache[color];
  if (hit !== undefined) { return hit; }
  const v = mapValue(active, color);
  cache[color] = v;
  return v;
}

/** Puts the theme class on <html>, keeping its other classes (ss-splashing, ss-playing). */
export function applyThemeClass(el: { className: string } | null, id: ThemeId): void {
  if (!el) { return; }
  const base = (el.className || '').replace(/\s*\bss-theme-[a-z]+\b/g, '').replace(/^\s+/, '');
  el.className = (base ? base + ' ' : '') + themeClass(id);
}

// ---- build time ---------------------------------------------------------------------------------

/** Properties that carry colour; every rule's declarations of these are copied per theme. */
const COLOR_PROPS = /^(color|background|background-color|background-image|border|border-(top|right|bottom|left)|border(-(top|right|bottom|left))?-color|outline|outline-color|box-shadow|-webkit-box-shadow|text-shadow|fill|stroke|-webkit-text-fill-color|caret-color)$/i;

const DARK_TEXT: Rgba = { r: 11, g: 15, b: 23, a: 1 };
const LIGHT_TEXT: Rgba = { r: 255, g: 255, b: 255, a: 1 };

function trim(s: string): string { return s.replace(/^\s+|\s+$/g, ''); }

function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (quote) { if (ch === quote) { quote = ''; } cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') { depth++; } else if (ch === ')') { depth--; }
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (trim(cur)) { out.push(cur); }
  return out;
}

/** Scopes a selector list under the theme class: one class more for every selector. */
export function scopeSelector(sel: string, cls: string): string {
  return splitTop(sel, ',').map(function (one) {
    const s = trim(one);
    if (/^html\b/.test(s)) { return 'html.' + cls + s.substr(4); }
    return '.' + cls + ' ' + s;
  }).join(',');
}

/** The single solid colour of a background value, or null (gradients, images, translucent). */
function solidBackground(v: string): Rgba | null {
  if (/gradient|url\(/i.test(v)) { return null; }
  const m = v.match(COLOR_RE);
  if (!m || m.length !== 1) { return null; }
  const c = parseColor(m[0]);
  return c && c.a >= 0.85 ? c : null;
}

/**
 * The theme's part of the stylesheet: for every rule with colour declarations, the same selectors
 * scoped under the theme class with the colours transformed. Every rule gains the same specificity,
 * so the cascade between rules is unchanged; rules over video keep their colours (but are still
 * copied, so a broader themed rule can never win over them). Text on a solid background that would
 * fall below 3:1 contrast becomes white or near-black, whichever reads better.
 */
export function themeCss(css: string, id: ThemeId): string {
  const def = THEMES[id];
  if (!def) { return ''; }
  const cls = themeClass(id);
  const out: string[] = ['/* theme: ' + id + ' (generated from src/styles/themes.ts) */'];
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const sel = trim(m[1]);
    if (!sel || sel.charAt(0) === '@') { continue; }
    // Keyframe steps ("0%, 100%", from, to) are not selectors; animations here change no colour.
    if (/^(from|to|[0-9.]+%)(\s*,\s*(from|to|[0-9.]+%))*$/.test(sel)) { continue; }
    const keep = def.keep.test(sel);
    const decls = splitTop(m[2], ';');
    const kept: Array<{ p: string; v: string }> = [];
    let bg: Rgba | null = null;
    let colorAt = -1;
    for (let i = 0; i < decls.length; i++) {
      const k = decls[i].indexOf(':');
      if (k < 0) { continue; }
      const p = trim(decls[i].substr(0, k));
      const v = trim(decls[i].substr(k + 1));
      if (!COLOR_PROPS.test(p)) { continue; }
      const mv = keep ? v : mapValue(id, v, /shadow/i.test(p) ? 'shadow' : 'fill');
      if (/^background(-color)?$/i.test(p)) { bg = solidBackground(mv); }
      if (p.toLowerCase() === 'color') { colorAt = kept.length; }
      kept.push({ p: p, v: mv });
    }
    if (!kept.length) { continue; }
    if (!keep && bg && colorAt >= 0) {
      const fg = parseColor(kept[colorAt].v);
      if (fg && fg.a >= 0.85 && contrast(fg, bg) < 3) {
        kept[colorAt].v = formatColor(contrast(LIGHT_TEXT, bg) >= contrast(DARK_TEXT, bg) ? LIGHT_TEXT : DARK_TEXT);
      }
    }
    out.push(scopeSelector(sel, cls) + '{' + kept.map(function (d) { return d.p + ':' + d.v; }).join(';') + '}');
  }
  for (let i = 0; i < def.extra.length; i++) {
    const x = def.extra[i];
    const b = x.indexOf('{');
    out.push(scopeSelector(x.substr(0, b), cls) + x.substr(b));
  }
  return out.join('\n');
}
