// Import progress overlay: starts PlaylistService.refresh, shows progress (throttled to 4 updates
// a second), lets the user cancel (button or Back), and shows the result or a plain-language error.
// No import logic here: the services do the work; this screen only presents it.
// Owner's choice 2026-12-08: when an account is added (`full`), the TV guide, the movies and the series
// load in the same window after the channels, one after the other. A step that fails does not undo
// the account; Cancel stops the steps still to come (what is loaded stays, the rest loads when opened).
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import type { ButtonList } from '../components/button-list.ts';
import type { PlaylistService, RefreshJob, RefreshResult } from '../services/playlist-service.ts';
import type { EpgService } from '../services/epg-service.ts';
import type { VodService } from '../services/vod-service.ts';
import type { ImportProgress } from '../content/import-types.ts';
import type { Translate } from '../i18n/strings.ts';
import { clear, h } from '../utils/dom.ts';
import { formatCount, httpStatusSuffix } from './format.ts';

export interface ImportDialogDeps {
  doc: Document;
  playlists: PlaylistService;
  t: Translate;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** For `full`: the guide and the movies / series (absent = only the channels). */
  epgService?: EpgService | null;
  vodService?: VodService | null;
}

export interface ImportDialogParams {
  id: string;
  /** Called once with the final result (the details screen refreshes itself). */
  onFinished?: (r: RefreshResult) => void;
  /** A new account: the guide, movies and series follow the channels in this window. */
  full?: boolean;
}

type Extra = 'guide' | 'movie' | 'series';

type Phase = 'running' | 'cancelling' | 'done';

const UPDATE_MS = 250;

export function createImportDialog(d: ImportDialogDeps, p: ImportDialogParams, nav: Router): Screen {
  const t = d.t;
  const def = d.playlists.get(p.id);
  const name = def ? def.name : '';
  let phase: Phase = 'running';
  let job: RefreshJob | null = null;
  let progress: ImportProgress | null = null;
  let startedAt = 0;
  let timer: unknown = null;
  let status: HTMLElement | null = null;
  let detail: HTMLElement | null = null;
  let buttonBox: HTMLElement | null = null;
  let buttons: ButtonList | null = null;
  let actions: Array<() => void> = [];
  let renders = 0;
  let alive = true;
  // The steps after the channels (full): the one running, its counter, and the summary lines.
  let extra: Extra | null = null;
  let extraCount = 0;
  let extraJob: { abort(): void } | null = null;
  let stopped = false;
  let channelsLine = '';
  const lines: string[] = [];

  const focus = createFocusManager(function (_z, index, focused) { if (buttons) { buttons.setFocused(index, focused); } });
  focus.register({
    id: 'buttons', kind: 'row', size: function () { return buttons ? buttons.size() : 0; }, neighbours: {},
    onSelect: function (i) { if (actions[i]) { actions[i](); } }
  });

  function setButtons(labels: string[], run: Array<() => void>): void {
    if (!buttonBox) {
      return;
    }
    clear(buttonBox);
    buttons = createButtonList(d.doc, labels, true);
    actions = run;
    buttonBox.appendChild(buttons.element);
    focus.refresh('buttons');
    focus.focus('buttons', 0);
    // The focus was already on button 0 of the old list, so focus.focus() repaints nothing: mark
    // the new first button ourselves. Without it Close showed no focus after an update (and a
    // tap on the phone steered towards the screen behind the dialog).
    buttons.setFocused(0, true);
  }

  function seconds(): string {
    return String(Math.round((d.now() - startedAt) / 100) / 10);
  }

  function renderProgress(): void {
    timer = null;
    if (!alive || phase === 'done' || !status || !detail) {
      return;
    }
    renders++;
    const pr = progress;
    if (phase === 'cancelling') {
      status.textContent = t('import.cancelling');
    } else if (extra) {
      status.textContent = extra === 'guide' ? t('import.guide', { mb: (Math.round(extraCount / 104857.6) / 10).toFixed(1) })
        : t(extra === 'movie' ? 'import.movies' : 'import.series', { n: formatCount(extraCount) });
    } else if (!pr) {
      status.textContent = t('import.connecting');
    } else if (pr.phase === 'store') {
      status.textContent = t('import.saving', { channels: pr.channels });
    } else {
      status.textContent = t('import.reading', { mb: (Math.round(pr.chars / 104857.6) / 10).toFixed(1), channels: pr.channels });
    }
    detail.textContent = t('import.elapsed', { s: seconds() });
    timer = d.setTimer(renderProgress, UPDATE_MS);
  }

  function cancel(): void {
    if (phase === 'running' && extra) {
      // Channels are in: stop the remaining steps, keep what is loaded.
      stopped = true;
      phase = 'cancelling';
      if (extraJob) { extraJob.abort(); }
      if (status) { status.textContent = t('import.cancelling'); }
      return;
    }
    if (phase !== 'running' || !job) {
      return;
    }
    phase = 'cancelling';
    job.abort();
    if (status) { status.textContent = t('import.cancelling'); }
  }

  function start(): void {
    phase = 'running';
    progress = null;
    startedAt = d.now();
    job = d.playlists.refresh(p.id, function (pr) { progress = pr; });
    setButtons([t('import.cancel')], [cancel]);
    if (timer !== null) { d.clearTimer(timer); }
    renderProgress();
    job.result.then(finish);
  }

  function finish(r: RefreshResult): void {
    if (!alive) {
      return;
    }
    if (r.ok && p.full && (d.epgService || d.vodService)) {
      if (p.onFinished) { p.onFinished(r); }
      channelsLine = r.unchanged
        ? t('import.unchanged', { channels: r.counts.live, s: Math.round(r.ms / 100) / 10 })
        : t('import.done', { channels: r.counts.live, categories: r.categories, s: Math.round(r.ms / 100) / 10 });
      if (r.overBudget) { lines.push(t('import.overBudget')); }
      guide();
      return;
    }
    show(r);
  }

  /** Step 1 after the channels: the TV guide (as Live TV starts it: every channel, the categories). */
  function guide(): void {
    const epg = d.epgService;
    if (!epg || !alive || stopped) { movies('movie'); return; }
    extra = 'guide';
    extraCount = 0;
    d.playlists.loadLive(p.id).then(function (l) {
      if (!alive || stopped || l.status !== 'ok') { return null; }
      const j = epg.refresh(p.id, l.catalogue.channels, function (chars) { extraCount = chars; }, l.catalogue.categories);
      extraJob = j;
      return j.result;
    }).then(function (g) {
      extraJob = null;
      lines.push(g && g.ok ? t('import.guideOk', { n: formatCount(g.mapped ? g.mapped : g.channels) }) : t('import.guideLater'));
      movies('movie');
    }, function () {
      extraJob = null;
      lines.push(t('import.guideLater'));
      movies('movie');
    });
  }

  /** Steps 2 and 3: movies, then series (Xtream accounts only). */
  function movies(section: 'movie' | 'series'): void {
    const vod = d.vodService;
    if (!alive) { return; }
    if (!vod || stopped || !vod.supported(p.id)) {
      if (vod && stopped && vod.supported(p.id)) {
        lines.push(t(section === 'movie' ? 'import.moviesLater' : 'import.seriesLater'));
        if (section === 'movie') { lines.push(t('import.seriesLater')); }
      }
      done();
      return;
    }
    extra = section;
    extraCount = 0;
    const j = vod.refresh(p.id, section, function (n) { extraCount = n; });
    extraJob = j;
    function next(ok: boolean, n: number): void {
      extraJob = null;
      lines.push(ok ? t(section === 'movie' ? 'import.moviesOk' : 'import.seriesOk', { n: formatCount(n) }) : t(section === 'movie' ? 'import.moviesLater' : 'import.seriesLater'));
      if (section === 'movie') { movies('series'); } else { done(); }
    }
    j.result.then(function (v) { next(v.ok, v.items); }, function () { next(false, 0); });
  }

  function done(): void {
    if (!alive) {
      return;
    }
    extra = null;
    phase = 'done';
    if (timer !== null) {
      d.clearTimer(timer);
      timer = null;
    }
    if (!status || !detail) {
      return;
    }
    status.className = 'ss-dialog__status ss-tone--ok';
    status.textContent = channelsLine;
    detail.className = 'ss-dialog__text';
    detail.textContent = lines.join(' ');
    setButtons([t('common.close')], [function () { nav.closeOverlay(); }]);
  }

  function show(r: RefreshResult): void {
    if (!alive) {
      return;
    }
    phase = 'done';
    if (timer !== null) {
      d.clearTimer(timer);
      timer = null;
    }
    if (!status || !detail) {
      return;
    }
    detail.className = 'ss-dialog__text';
    if (r.ok) {
      status.className = 'ss-dialog__status ss-tone--ok';
      status.textContent = r.unchanged
        ? t('import.unchanged', { channels: r.counts.live, s: Math.round(r.ms / 100) / 10 })
        : t('import.done', { channels: r.counts.live, categories: r.categories, s: Math.round(r.ms / 100) / 10 });
      detail.textContent = r.overBudget ? t('import.overBudget') : '';
      setButtons([t('common.close')], [function () { nav.closeOverlay(); }]);
    } else if (r.code === 'aborted') {
      status.className = 'ss-dialog__status';
      status.textContent = t('import.cancelled');
      detail.textContent = '';
      setButtons([t('common.close'), t('common.retry')], [function () { nav.closeOverlay(); }, start]);
    } else {
      status.className = 'ss-dialog__status ss-tone--error';
      status.textContent = t('import.failed') + ' ' + t('err.' + r.code) + httpStatusSuffix(r.code, r.message);
      // HTTP 884: the provider no longer serves M3U downloads (get.php); its Xtream login still works.
      detail.textContent = httpStatusSuffix(r.code, r.message) === ' (HTTP 884)' ? t('err.http884') + ' ' + t('import.keptOld') : t('import.keptOld');
      setButtons([t('common.close'), t('common.retry')], [function () { nav.closeOverlay(); }, start]);
    }
    if (p.onFinished) {
      p.onFinished(r);
    }
  }

  const screen: Screen & { renderCount(): number } = {
    mount: function (layer: HostLayer) {
      status = h(d.doc, 'div', { className: 'ss-dialog__status' });
      detail = h(d.doc, 'div', { className: 'ss-dialog__text ss-muted' });
      buttonBox = h(d.doc, 'div', { className: 'ss-dialog__buttons' });
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-dialog ss-dialog--import' }, [
        h(d.doc, 'div', { className: 'ss-dialog__title', text: t('import.title', { name: name }) }),
        status, detail, buttonBox
      ]));
      start();
    },
    onShow: function () { /* static */ },
    onHide: function () { /* static */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'left' || e.key === 'right') {
        focus.move(e.key);
      } else if (e.key === 'ok') {
        focus.select();
      }
      return true;
    },
    onBack: function () {
      // While running, Back cancels the import and keeps the dialog to show the outcome.
      if (phase === 'running') {
        cancel();
        return true;
      }
      return phase === 'cancelling';
    },
    destroy: function () {
      alive = false;
      if (phase === 'running' && job) {
        job.abort();
      }
      if (extraJob) {
        extraJob.abort();
        extraJob = null;
      }
      if (timer !== null) {
        d.clearTimer(timer);
        timer = null;
      }
    },
    renderCount: function () { return renders; }
  };
  return screen;
}
