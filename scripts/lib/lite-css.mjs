// EliteStream Lite (owner 2026-12-08): the stylesheet for weak Android boxes. A trace on a Bouygues
// Bbox 4K showed the page engine painting in software, one thread, about 90 ms per piece: blurred
// shadows and gradients are the costly part of every repaint. This keeps the layout and colours and
// only flattens those effects:
//   - a shadow layer with a blur is dropped; a sharp one (blur 0, such as a focus ring) stays;
//   - a gradient becomes one solid colour (its middle colour stop); images (url()) stay.

/** Splits on commas that are not inside parentheses. */
function topLevel(s) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|\btransparent\b/;

/** One shadow layer has a blur when its third length is above zero. */
function blurred(layer) {
  const lengths = layer.replace(/rgba?\([^)]*\)|hsla?\([^)]*\)|#[0-9a-fA-F]{3,8}\b/g, ' ').split(/\s+/)
    .filter((w) => /^-?[\d.]+(px|em|rem)?$/.test(w));
  return lengths.length >= 3 && parseFloat(lengths[2]) > 0;
}

function shadow(value) {
  const v = value.trim();
  if (/^none\b/.test(v) || /^(inherit|initial|unset)$/.test(v)) return v;
  const keep = topLevel(v).filter((l) => !blurred(l));
  return keep.length ? keep.join(', ') : 'none';
}

/** The middle colour stop of a gradient layer ('' when none is found). */
function middleColour(layer) {
  const open = layer.indexOf('(');
  const args = topLevel(layer.slice(open + 1, layer.lastIndexOf(')')));
  const stops = args.map((a) => (COLOR.exec(a) || [''])[0]).filter(Boolean);
  return stops.length ? stops[Math.floor((stops.length - 1) / 2)] : '';
}

function background(prop, value) {
  const layers = topLevel(value);
  const grads = layers.filter((l) => /gradient\(/.test(l));
  if (!grads.length) return null;
  const rest = layers.filter((l) => !/gradient\(/.test(l));
  const colour = middleColour(grads[grads.length - 1]);
  if (rest.length) {
    // Images and a base colour stay; the gradients go.
    return prop + ': ' + rest.join(', ');
  }
  return colour ? (prop === 'background-image' ? 'background-image: none; background-color: ' + colour : 'background: ' + colour) : prop + ': none';
}

export function liteCss(css) {
  return css
    .replace(/((?:-webkit-)?(?:box|text)-shadow)\s*:\s*([^;{}]+)/g, (all, prop, value) => {
      const imp = /!important\s*$/.test(value);
      const v = shadow(value.replace(/!important\s*$/, ''));
      return prop + ': ' + v + (imp ? ' !important' : '');
    })
    .replace(/(background(?:-image)?)\s*:\s*([^;{}]*gradient\([^;{}]*)/g, (all, prop, value) => {
      const imp = /!important\s*$/.test(value);
      const r = background(prop, value.replace(/!important\s*$/, ''));
      return r === null ? all : r + (imp ? ' !important' : '');
    });
}
