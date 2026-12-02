// Speed test screen (owner, 2026-12-02), opened with the button on the diagnostics screen.
// Two meters side by side: the internet line (Cloudflare) and the provider (one movie of the active
// playlist), each with average, peak, response time, jitter, data used and time; below them which
// picture quality the provider's speed is enough for. Nothing starts before OK; leaving stops it.
// The meter is made of plain elements (no SVG or canvas): a ring of marks and a needle.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { Translate } from '../i18n/strings.ts';
import type { SpeedDeps, SpeedResult, SpeedRun } from '../services/speed-test.ts';
import { QUALITIES, SPEED_URL, formatMbps, measureSpeed, speedLevel } from '../services/speed-test.ts';
import { createButtonList } from '../components/button-list.ts';
import { clear, h } from '../utils/dom.ts';

export interface SpeedScreenDeps {
  doc: Document;
  t: Translate;
  speed: SpeedDeps;
  /** URL of a movie of the active playlist (never shown or logged); null = none. */
  source(): Promise<string | null>;
  /** Further facts: network type, connections of the subscription, playlist name. */
  facts(): Promise<Array<{ label: string; value: string }>>;
  /** Figures only. */
  log?(netMbps: number, providerMbps: number): void;
}

/** Scale of the meter: equal steps between these values (Mbps). */
export const SCALE = [0, 1, 5, 10, 25, 50, 100, 250, 500];
const SPAN = 240; // degrees, from -120 to 120
const MARKS = 49;

/** Needle position, -120 … 120 degrees. */
export function meterAngle(mbps: number): number {
  const v = Math.max(0, Math.min(SCALE[SCALE.length - 1], mbps));
  for (let i = 1; i < SCALE.length; i++) {
    if (v <= SCALE[i]) { return -SPAN / 2 + SPAN / (SCALE.length - 1) * (i - 1 + (v - SCALE[i - 1]) / (SCALE[i] - SCALE[i - 1])); }
  }
  return SPAN / 2;
}

interface Meter { element: HTMLElement; show(mbps: number, text: string, active: boolean): void; details(rows: Array<{ label: string; value: string }>): void }

function createMeter(doc: Document, title: string): Meter {
  const ring = h(doc, 'div', { className: 'ss-meter__ring' });
  const marks: HTMLElement[] = [];
  function rotate(el: HTMLElement, deg: number): void {
    const s = 'rotate(' + (Math.round(deg * 10) / 10) + 'deg)';
    el.style.webkitTransform = s;
    el.style.transform = s;
  }
  for (let i = 0; i < MARKS; i++) {
    const m = h(doc, 'div', { className: 'ss-meter__mark' });
    rotate(m, -SPAN / 2 + SPAN / (MARKS - 1) * i);
    marks.push(m);
    ring.appendChild(m);
  }
  for (let i = 0; i < SCALE.length; i++) {
    // The holder turns to the place, the number turns back so it stays upright.
    const a = -SPAN / 2 + SPAN / (SCALE.length - 1) * i;
    const num = h(doc, 'div', { className: 'ss-meter__num', text: String(SCALE[i]) });
    const hold = h(doc, 'div', { className: 'ss-meter__hold' }, [num]);
    rotate(hold, a);
    rotate(num, -a);
    ring.appendChild(hold);
  }
  const needle = h(doc, 'div', { className: 'ss-meter__needle' });
  rotate(needle, -SPAN / 2);
  ring.appendChild(needle);
  ring.appendChild(h(doc, 'div', { className: 'ss-meter__hub' }));
  const value = h(doc, 'div', { className: 'ss-meter__value', text: '–' });
  const unit = h(doc, 'div', { className: 'ss-meter__unit', text: 'Mbps' });
  const state = h(doc, 'div', { className: 'ss-meter__state' });
  const list = h(doc, 'dl', { className: 'ss-details ss-meter__list' });
  let lit = 0;
  return {
    element: h(doc, 'div', { className: 'ss-panel ss-meter' }, [
      h(doc, 'div', { className: 'ss-meter__dial' }, [h(doc, 'div', { className: 'ss-panel__label', text: title }), ring, value, unit]),
      h(doc, 'div', { className: 'ss-meter__side' }, [state, list])
    ]),
    show: function (mbps, text, active) {
      const a = meterAngle(Math.max(0, mbps));
      rotate(needle, a);
      const n = mbps > 0 ? Math.floor((a + SPAN / 2) / (SPAN / (MARKS - 1))) + 1 : 0;
      if (n !== lit) {
        for (let i = Math.min(n, lit); i < Math.max(n, lit); i++) { marks[i].className = 'ss-meter__mark' + (i < n ? ' is-lit' : ''); }
        lit = n;
      }
      value.textContent = mbps < 0 ? '–' : formatMbps(mbps).replace(' Mbps', '');
      state.textContent = text;
      state.className = 'ss-meter__state' + (active ? ' is-active' : '');
    },
    details: function (rows) {
      clear(list);
      for (let i = 0; i < rows.length; i++) {
        list.appendChild(h(doc, 'dt', { text: rows[i].label }));
        list.appendChild(h(doc, 'dd', { text: rows[i].value }));
      }
    }
  };
}

export function createSpeedScreen(d: SpeedScreenDeps, _nav: Router): Screen {
  const t = d.t;
  const net = createMeter(d.doc, t('speed.internet'));
  const prov = createMeter(d.doc, t('speed.provider'));
  const buttons = createButtonList(d.doc, [t('speed.start')], true);
  const verdict = h(d.doc, 'div', { className: 'ss-speed__verdict' });
  const chips = h(d.doc, 'div', { className: 'ss-speed__chips' });
  const factsEl = h(d.doc, 'div', { className: 'ss-speed__facts' });
  let alive = true;
  let busy = false;
  let gen = 0;
  let run: SpeedRun | null = null;
  let done = false;

  function rows(r: SpeedResult): Array<{ label: string; value: string }> {
    const ms = function (v: number): string { return v >= 0 ? Math.round(v) + ' ms' : '–'; };
    return [
      { label: t('speed.average'), value: r.ok ? formatMbps(r.mbps) : '–' },
      { label: t('speed.peak'), value: r.ok ? formatMbps(r.peakMbps) : '–' },
      { label: t('speed.response'), value: ms(r.pingMs) },
      { label: t('speed.jitter'), value: ms(r.jitterMs) },
      { label: t('speed.data'), value: (r.bytes / 1000000).toFixed(1) + ' MB' },
      { label: t('speed.time'), value: (r.ms / 1000).toFixed(1) + ' s' }
    ];
  }
  function showResult(m: Meter, r: SpeedResult): void {
    m.show(r.ok ? r.mbps : -1, r.ok ? t('speed.done') : t('speed.failed'), false);
    m.details(rows(r));
  }
  function idle(): void {
    net.show(-1, t('speed.ready'), false);
    prov.show(-1, t('speed.ready'), false);
    net.details([]);
    prov.details([]);
    clear(chips);
    verdict.textContent = t('speed.hint');
  }
  /** Which qualities the speed is enough for; the provider's figure, else the line's. */
  function conclude(n: SpeedResult, p: SpeedResult | null): void {
    const use = p && p.ok ? p : n;
    clear(chips);
    if (!use.ok) { verdict.textContent = t('speed.noResult'); return; }
    for (let i = 0; i < QUALITIES.length; i++) {
      const yes = use.mbps >= QUALITIES[i].min;
      chips.appendChild(h(d.doc, 'div', { className: 'ss-speed__chip' + (yes ? ' is-yes' : '') },
        [h(d.doc, 'span', { text: (yes ? '✓ ' : '✕ ') + QUALITIES[i].name }), h(d.doc, 'span', { className: 'ss-speed__need', text: '≥ ' + QUALITIES[i].min + ' Mbps' })]));
    }
    let s = t('speed.level.' + speedLevel(use.mbps));
    // Clearly slower than the line itself: the provider (or the route to it) is the limit.
    if (p && p.ok && n.ok && p.mbps < 25 && p.mbps < n.mbps / 2) { s += ' ' + t('speed.providerSlow'); }
    if (p && p.ok && p.peakMbps > p.mbps * 2.5) { s += ' ' + t('speed.unsteady'); }
    verdict.textContent = s;
  }
  function stop(): void {
    gen++;
    if (!busy) { return; }
    busy = false;
    if (run) { run.stop(); }
    run = null;
    buttons.setLabel(0, t(done ? 'speed.again' : 'speed.start'));
    idle();
  }
  function start(): void {
    busy = true;
    const my = ++gen;
    const live = function (m: Meter): (mbps: number) => void {
      return function (v) { if (my === gen && alive) { m.show(v, t('speed.running'), true); } };
    };
    idle();
    buttons.setLabel(0, t('speed.stop'));
    net.show(0, t('speed.running'), true);
    prov.show(-1, t('speed.waiting'), false);
    const a = measureSpeed(d.speed, SPEED_URL, false, live(net));
    run = a;
    function finish(n: SpeedResult, p: SpeedResult | null): void {
      busy = false;
      done = true;
      run = null;
      buttons.setLabel(0, t('speed.again'));
      conclude(n, p);
      if (d.log) { d.log(n.ok ? Math.round(n.mbps * 10) / 10 : -1, p && p.ok ? Math.round(p.mbps * 10) / 10 : -1); }
    }
    a.result.then(function (n) {
      if (my !== gen || !alive) { return; }
      run = null;
      showResult(net, n);
      prov.show(0, t('speed.running'), true);
      d.source().then(null, function () { return null; }).then(function (url) {
        if (my !== gen || !alive) { return; }
        if (!url) { prov.show(-1, t('speed.noProvider'), false); finish(n, null); return; }
        const b = measureSpeed(d.speed, url, true, live(prov));
        run = b;
        b.result.then(function (p) {
          if (my !== gen || !alive) { return; }
          showResult(prov, p);
          finish(n, p);
        });
      });
    });
  }

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-shell ss-speed' }, [
        h(d.doc, 'header', { className: 'ss-header' }, [
          h(d.doc, 'h1', { className: 'ss-title', text: t('speed.title') }),
          factsEl
        ]),
        h(d.doc, 'div', { className: 'ss-speed__meters' }, [net.element, prov.element]),
        chips,
        verdict,
        buttons.element
      ]));
      buttons.setFocused(0, true);
      idle();
      d.facts().then(function (f) {
        if (!alive) { return; }
        const parts: string[] = [];
        for (let i = 0; i < f.length; i++) { parts.push(f[i].label + ': ' + f[i].value); }
        factsEl.textContent = parts.join('  ·  ');
      }, function () { /* no facts */ });
    },
    onShow: function () { /* started by the viewer */ },
    onHide: function () { stop(); },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key !== 'ok' || e.repeat) { return false; }
      if (busy) { stop(); } else { start(); }
      return true;
    },
    onBack: function () { return false; },
    destroy: function () { stop(); alive = false; }
  };
}
