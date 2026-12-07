// Phone movie / series details (multi-device Android, D10): takes over the 'vod-details' screen in
// the Smartphone layout. One scrolling page with taps: poster and title, Play / Resume / Play from
// start / My List, the description and credits; a series adds its seasons as chips and the season's
// episodes as rows (a tap plays). What the player gets is the same as on the TV (vod-details-data.ts).
// Long seasons are shown in steps ("Show more"), never all rows at once. Android bundle only.
import type { HostLayer, Router, Screen } from '../../navigation/router.ts';
import type { RemoteKeyEvent } from '../../navigation/key-router.ts';
import type { SeriesDetails } from '../../services/vod-service.ts';
import type { Episode, MediaDetails } from '../../models/content.ts';
import type { VodDetailsParams } from '../vod-browse-screen.ts';
import type { VodDetailsDeps, VodPlayerParams } from '../vod-details-screen.ts';
import { metaLine } from '../vod-details-screen.ts';
import { episodeName, episodePlayParams, episodeTime, fromStartQuestion, moviePlayParams, savedProgress } from '../vod-details-data.ts';
import type { DetailsContext } from '../vod-details-data.ts';
import { progressKey } from '../../services/progress.ts';
import { formatTime } from '../vod-player-screen.ts';
import { withParental } from '../parental-gate.ts';
import { ageBadge } from '../../components/age-badge.ts';
import { clear, h } from '../../utils/dom.ts';
import { phoneButton, phoneTopBar } from './phone-ui.ts';

/** Episode rows added per step. */
export const EPISODE_STEP = 50;

export function createPhoneDetailsScreen(d: VodDetailsDeps, p: VodDetailsParams, nav: Router): Screen {
  const doc = d.doc;
  const t = d.t;
  const item = p.item;
  const movie = p.section === 'movie';
  const ctx: DetailsContext = { t: t, vod: d.vod, progress: d.progress, playlistId: p.playlistId, section: p.section, item: item };
  const movieKey = progressKey('movie', item.id);
  let alive = true;
  let details: MediaDetails | null = null;
  let series: SeriesDetails | null = null;
  let seasonPos = 0;
  let shownEps = 0;
  let wantEpisode = p.episodeId || '';

  const backdrop = h(doc, 'img', { className: 'ss-pdet__backdrop', attrs: { alt: '' } });
  backdrop.style.visibility = 'hidden';
  backdrop.addEventListener('load', function () { backdrop.style.visibility = 'visible'; }, false);
  backdrop.addEventListener('error', function () { backdrop.style.visibility = 'hidden'; }, false);
  let backdropSrc = '';
  const poster = h(doc, 'img', { className: 'ss-pdet__poster', attrs: { alt: '' } });
  const posterPh = h(doc, 'div', { className: 'ss-pdet__ph', text: item.name });
  poster.addEventListener('load', function () { posterPh.style.visibility = 'hidden'; }, false);
  poster.addEventListener('error', function () { poster.style.visibility = 'hidden'; }, false);
  const over = h(doc, 'div', { className: 'ss-pdet__over' });
  const name = h(doc, 'div', { className: 'ss-pdet__title', text: item.name });
  const meta = h(doc, 'div', { className: 'ss-pdet__meta' });
  const actions = h(doc, 'div', { className: 'ss-pdet__actions' });
  const note = h(doc, 'div', { className: 'ss-pdet__note' });
  const plot = h(doc, 'div', { className: 'ss-pdet__plot' });
  const credits = h(doc, 'div', { className: 'ss-pdet__credits' });
  const seasons = h(doc, 'div', { className: 'ss-plive__chips ss-pdet__seasons' });
  const eps = h(doc, 'div', { className: 'ss-pdet__eps' });

  function setPoster(src: string): void {
    if (!src) { poster.style.visibility = 'hidden'; return; }
    poster.style.visibility = 'visible';
    poster.setAttribute('src', src);
  }

  function renderInfo(): void {
    const m = movie ? details : (series ? series.details : null);
    const genre = m && m.genre ? m.genre : item.genre;
    over.textContent = (movie ? t('vod.overMovie') : t('vod.overSeries')) + (genre ? ' · ' + genre : '');
    const bd = m && m.backdrop ? m.backdrop : (item.poster || (m ? m.poster : ''));
    if (bd && bd !== backdropSrc) {
      backdropSrc = bd;
      backdrop.setAttribute('src', bd);
    }
    meta.textContent = metaLine(t, item, m);
    const age = ageBadge(doc, m && m.age ? m.age : '');
    if (age) { meta.appendChild(age); }
    plot.textContent = m && m.plot ? m.plot : '';
    clear(credits);
    if (m && m.director) { credits.appendChild(h(doc, 'div', { text: t('vod.director', { v: m.director }) })); }
    if (m && m.cast) { credits.appendChild(h(doc, 'div', { text: t('vod.cast', { v: m.cast }) })); }
    if (m && m.poster && !item.poster) { setPoster(m.poster); }
  }

  function play(pp: VodPlayerParams): void {
    withParental(nav, d.parental, item.adult, item.name, function () { nav.push('vod-player', pp as unknown as Record<string, unknown>); });
  }

  function inMyList(): boolean { return !!d.myList && d.myList.has(p.playlistId, p.section, item.id); }

  function toggleMyList(): void {
    if (!d.myList) { return; }
    const r = d.myList.toggle(p.playlistId, p.section, item);
    note.textContent = r === 'full' ? t('vod.myListFull') : r === 'error' ? t('vod.myListError') : r === 'added' ? t('vod.myListAdded') : t('vod.myListRemoved');
    renderActions();
  }

  // Movie: [Play] or [Resume · 1:12:40] [Play from start]; both: [My List].
  function renderActions(): void {
    clear(actions);
    if (movie) {
      const e = savedProgress(ctx, movieKey);
      if (e) {
        actions.appendChild(phoneButton(doc, t('vod.resume', { t: formatTime(e.pos) }), true, function () { play(moviePlayParams(ctx, details, false)); }));
        actions.appendChild(phoneButton(doc, t('vod.fromStart'), false, function () {
          const now = savedProgress(ctx, movieKey);
          if (!now) { play(moviePlayParams(ctx, details, true)); return; }
          const cp = fromStartQuestion(t, now.pos, function () { play(moviePlayParams(ctx, details, true)); }, function () { play(moviePlayParams(ctx, details, false)); });
          nav.openOverlay('confirm', cp as unknown as Record<string, unknown>);
        }));
      } else {
        actions.appendChild(phoneButton(doc, t('vod.play'), true, function () { play(moviePlayParams(ctx, details, false)); }));
      }
    }
    if (d.myList) {
      actions.appendChild(phoneButton(doc, inMyList() ? t('vod.removeMyList') : t('vod.addMyList'), false, toggleMyList));
    }
  }

  function renderSeasons(): void {
    clear(seasons);
    if (!series) { return; }
    for (let i = 0; i < series.seasons.length; i++) {
      const s = series.seasons[i];
      const el = h(doc, 'div', { className: 'ss-plive__chip' + (i === seasonPos ? ' is-on' : ''), attrs: { role: 'button', 'data-season': String(i) } }, [
        h(doc, 'span', { text: s.name || t('vod.season', { n: s.number }) }),
        h(doc, 'span', { className: 'ss-plive__count', text: String(s.episodes.length) })
      ]);
      const at = i;
      el.addEventListener('click', function () { showSeason(at, 0); }, false);
      seasons.appendChild(el);
    }
  }

  function seasonEpisodes(): Episode[] {
    return series && series.seasons[seasonPos] ? series.seasons[seasonPos].episodes : [];
  }

  function episodeRow(e: Episode): HTMLElement {
    const time = episodeTime(ctx, e);
    const row = h(doc, 'div', { className: 'ss-pdet-ep', attrs: { role: 'button', 'data-episode': e.id } }, [
      h(doc, 'div', { className: 'ss-pdet-ep__line' }, [
        h(doc, 'div', { className: 'ss-pdet-ep__name', text: episodeName(ctx, e) }),
        h(doc, 'div', { className: 'ss-pdet-ep__time', text: time })
      ])
    ]);
    if (e.plot) { row.appendChild(h(doc, 'div', { className: 'ss-pdet-ep__plot', text: e.plot })); }
    row.addEventListener('click', function () { play(episodePlayParams(ctx, series, e)); }, false);
    return row;
  }

  // The season's episodes, the first `upTo` of them (in steps of EPISODE_STEP).
  function renderEpisodes(upTo: number): void {
    clear(eps);
    const list = seasonEpisodes();
    shownEps = Math.min(list.length, Math.max(EPISODE_STEP, upTo));
    for (let i = 0; i < shownEps; i++) { eps.appendChild(episodeRow(list[i])); }
    if (shownEps < list.length) {
      eps.appendChild(phoneButton(doc, t('phone.showMore', { n: list.length - shownEps }), false, function () { renderEpisodes(shownEps + EPISODE_STEP); }));
    }
  }

  function showSeason(i: number, upTo: number): void {
    seasonPos = i;
    renderSeasons();
    renderEpisodes(upTo);
  }

  function loadSeries(): void {
    note.textContent = t('vod.detailsLoading');
    clear(eps);
    d.vod.seriesDetails(p.playlistId, item).then(function (s) {
      if (!alive) { return; }
      series = s;
      if (!s) {
        note.textContent = t('vod.episodesFailed');
        eps.appendChild(phoneButton(doc, t('common.retry'), false, loadSeries));
        return;
      }
      note.textContent = s.seasons.length ? '' : t('vod.noEpisodes');
      renderInfo();
      // Opened from the player (Episodes button): the season and episode being watched.
      let si = 0;
      let ei = -1;
      for (let a = 0; wantEpisode && a < s.seasons.length && ei < 0; a++) {
        const list = s.seasons[a].episodes;
        for (let b = 0; b < list.length; b++) { if (list[b].id === wantEpisode) { si = a; ei = b; break; } }
      }
      wantEpisode = '';
      showSeason(si, ei + 1);
      if (ei >= 0) {
        const row = eps.childNodes[ei] as HTMLElement | undefined;
        if (row && row.scrollIntoView) { row.scrollIntoView(); }
      }
    });
  }

  const art = h(doc, 'div', { className: 'ss-pdet__art' }, [posterPh, poster]);
  const body: HTMLElement[] = [
    h(doc, 'div', { className: 'ss-pdet__hero' }, [backdrop, h(doc, 'div', { className: 'ss-pdet__scrim' }),
      h(doc, 'div', { className: 'ss-pdet__head' }, [art, h(doc, 'div', { className: 'ss-pdet__info' }, [over, name, meta])])]),
    actions, note, plot, credits
  ];
  if (!movie) { body.push(seasons, eps); }
  const root = h(doc, 'div', { className: 'ss-pdet', attrs: { 'data-touch': 'native' } }, [
    phoneTopBar(doc, movie ? t('nav.movies') : t('nav.series'), function () { nav.pop(); }),
    h(doc, 'div', { className: 'ss-pdet__body' }, body)
  ]);

  return {
    mount: function (layer: HostLayer) {
      (layer.element as HTMLElement).appendChild(root);
      setPoster(item.poster || '');
      renderInfo();
      renderActions();
      if (movie) {
        note.textContent = t('vod.detailsLoading');
        d.vod.movieDetails(p.playlistId, item).then(function (m) {
          if (!alive) { return; }
          details = m;
          note.textContent = m ? '' : t('vod.detailsNone');
          renderInfo();
        });
      } else {
        loadSeries();
      }
    },
    onShow: function () {
      // Back from the player: Resume and the episode marks may have changed.
      renderActions();
      if (series) { renderEpisodes(shownEps); }
    },
    onHide: function () { /* player on top */ },
    onKey: function (_e: RemoteKeyEvent) { return false; },
    onBack: function () { return false; },
    destroy: function () { alive = false; clear(root); }
  };
}
