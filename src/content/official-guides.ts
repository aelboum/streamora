// O-app: TV schedules from the official websites of Moroccan channels, read by the app itself
// (no server): Medi 1 TV (a JSON feed behind its site), SNRT (Al Aoula, Laayoune, Arryadia,
// Arrabiaa, Al Maghribia, Assadissa, Tamazight: one schedule page per channel, about 9 days) and
// Chada TV (a weekly template without dates). Only start times are published; a programme ends
// where the next one starts (the last of a day: one hour).
// Times are Moroccan time, taken as UTC+1 (Morocco's normal time; during Ramadan the country
// switches to UTC+0 and these schedules are then an hour off).
// 2M and M24 block automated access to their sites: not read (2M comes from the French guide).
// Pure functions here; epg-service.ts downloads the pages one at a time and drops each one after
// reading it. Checked 2026-11-28: a site redesign needs its parser updated.
import { decodeEntities } from './xmltv-parser.ts';

/** Morocco: UTC+1 (outside Ramadan). */
const OFFSET_MIN = 60;
const LAST_MIN = 60;

export interface OfficialProgramme { start: number; end: number; title: string; desc: string }

/** One channel of an official source: guide id (".ma") and the names it is matched by. */
export interface OfficialChannel { id: string; names: string[]; url: string }

export const OFFICIAL_HOSTS = ['idara.medi1tv.ma', 'www.snrt.ma', 'chada.ma'];

const MEDI1 = 'https://idara.medi1tv.ma/rss/medi1tv/detail-grille2.aspx?lg=ar&type=';
const SNRT = 'https://www.snrt.ma/fr/node/';

/** Medi 1 TV feeds; `url` + "&date=DD/MM/YYYY" per day. */
export const MEDI1_CHANNELS: OfficialChannel[] = [
  { id: 'Medi1TV.Arabic.ma', names: ['Medi 1 TV Arab', 'Medi 1 TV Arabic', 'Medi 1 TV'], url: MEDI1 + 'arabic' },
  { id: 'Medi1TV.Maghreb.ma', names: ['Medi 1 Maghreb TV', 'Medi 1 TV Maghreb', 'Medi 1 Maghreb'], url: MEDI1 + 'maghreb' },
  { id: 'Medi1TV.Afrique.ma', names: ['Medi 1 Afrique', 'Medi 1 TV Afrique'], url: MEDI1 + 'afrique' }
];

/** SNRT schedule pages (Drupal node per channel). */
export const SNRT_CHANNELS: OfficialChannel[] = [
  { id: 'AlAoula.snrt.ma', names: ['Al Aoula', 'Al Oula', 'Al Aoula Inter', 'Al Oula Inter'], url: SNRT + '1208' },
  { id: 'Laayoune.snrt.ma', names: ['Al Aoula Laayoune', 'Al Oula Laayoune', 'Laayoune', 'Laayoune TV'], url: SNRT + '4069' },
  { id: 'Arryadia.snrt.ma', names: ['Arryadia', 'Arriadia'], url: SNRT + '4070' },
  { id: 'Arrabiaa.snrt.ma', names: ['Arrabiaa', 'Arrabia', 'Al Rabiaa', 'Athaqafia'], url: SNRT + '4071' },
  { id: 'AlMaghribia.snrt.ma', names: ['Al Maghribia', 'Al Maghrebia', 'Al Maghrabia'], url: SNRT + '4072' },
  { id: 'Assadissa.snrt.ma', names: ['Assadissa'], url: SNRT + '4073' },
  { id: 'Tamazight.snrt.ma', names: ['Tamazight', 'Al Amazighia'], url: SNRT + '4075' }
];

export const CHADA_CHANNEL: OfficialChannel = { id: 'ChadaTV.ma', names: ['Chada TV'], url: 'https://chada.ma/tv/grille/' };

function two(n: number): string { return (n < 10 ? '0' : '') + n; }

/** UTC milliseconds of a Moroccan wall-clock time. */
function moroccoTime(y: number, mo: number, d: number, h: number, mi: number): number {
  return Date.UTC(y, mo - 1, d, h, mi) - OFFSET_MIN * 60000;
}

/** "DD/MM/YYYY" of the Moroccan date `days` after the one at `now`. */
export function medi1Date(now: number, days: number): string {
  const x = new Date(now + OFFSET_MIN * 60000 + days * 86400000);
  return two(x.getUTCDate()) + '/' + two(x.getUTCMonth() + 1) + '/' + x.getUTCFullYear();
}

function clean(s: string): string {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').substring(0, 200);
}

/** Sorted by start; each ends where the next starts (the last: one hour; at most 6 hours). */
function withEnds(list: Array<{ start: number; title: string; desc: string }>): OfficialProgramme[] {
  list.sort(function (a, b) { return a.start - b.start; });
  const out: OfficialProgramme[] = [];
  for (let i = 0; i < list.length; i++) {
    if (!list[i].title || (i > 0 && list[i].start === list[i - 1].start)) { continue; }
    const next = i + 1 < list.length ? list[i + 1].start : list[i].start + LAST_MIN * 60000;
    const end = Math.min(next, list[i].start + 6 * 3600000);
    if (end > list[i].start) { out.push({ start: list[i].start, end: end, title: list[i].title, desc: list[i].desc }); }
  }
  return out;
}

/** Medi 1 TV day feed: [{titre, resume, date "DD/MM/YYYY", heure "HH:MM"}, …]. */
export function parseMedi1(x: unknown): OfficialProgramme[] {
  if (Object.prototype.toString.call(x) !== '[object Array]') { return []; }
  const arr = x as Array<Record<string, unknown>>;
  const list: Array<{ start: number; title: string; desc: string }> = [];
  for (let i = 0; i < arr.length && i < 200; i++) {
    const e = arr[i];
    if (!e || typeof e !== 'object') { continue; }
    const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(e.date || ''));
    const t = /^(\d{1,2}):(\d{2})/.exec(String(e.heure || ''));
    if (!d || !t) { continue; }
    list.push({ start: moroccoTime(+d[3], +d[2], +d[1], +t[1], +t[2]), title: clean(String(e.titre || '')), desc: clean(String(e.resume || '')) });
  }
  return withEnds(list);
}

/** SNRT schedule page: "grille-line YYYYMMDD" blocks with "07H00" and an h2.program-title-sm. */
export function parseSnrt(html: string): OfficialProgramme[] {
  const parts = String(html || '').split('grille-line ');
  const list: Array<{ start: number; title: string; desc: string }> = [];
  for (let i = 1; i < parts.length && list.length < 600; i++) {
    const p = parts[i].substring(0, 6000);
    const d = /^(\d{4})(\d{2})(\d{2})/.exec(p);
    const t = /grille-time[\s\S]*?(\d{1,2})H(\d{2})/.exec(p);
    const ti = /program-title-sm[^>]*>([\s\S]*?)<\/h2>/.exec(p);
    if (!d || !t || !ti) { continue; }
    list.push({ start: moroccoTime(+d[1], +d[2], +d[3], +t[1], +t[2]), title: clean(ti[1]), desc: '' });
  }
  return withEnds(list);
}

/**
 * Chada TV weekly template: panels data-day-panel="1".."7" (Monday..Sunday), rows with
 * __start / __end times and a __title. Laid out over the Moroccan days from yesterday to six days
 * ahead of `now`.
 */
export function parseChada(html: string, now: number): OfficialProgramme[] {
  const panels = String(html || '').split('data-day-panel="');
  const week: Record<number, Array<{ sh: number; sm: number; eh: number; em: number; title: string }>> = {};
  for (let i = 1; i < panels.length; i++) {
    const day = parseInt(panels[i], 10);
    if (!(day >= 1 && day <= 7)) { continue; }
    const rows = panels[i].split('chada-epg-row');
    const list: Array<{ sh: number; sm: number; eh: number; em: number; title: string }> = [];
    for (let r = 1; r < rows.length && list.length < 60; r++) {
      const s = /chada-epg-time__start[^>]*>\s*(\d{1,2}):(\d{2})/.exec(rows[r]);
      const e = /chada-epg-time__end[^>]*>\s*(\d{1,2}):(\d{2})/.exec(rows[r]);
      const ti = /chada-epg-card__title[^>]*>([\s\S]*?)<\/(?:h\d|div|a)>/.exec(rows[r]);
      if (!s || !e || !ti) { continue; }
      list.push({ sh: +s[1], sm: +s[2], eh: +e[1], em: +e[2], title: clean(ti[1]) });
    }
    week[day] = list;
  }
  const out: OfficialProgramme[] = [];
  for (let k = -1; k <= 6; k++) {
    const x = new Date(now + OFFSET_MIN * 60000 + k * 86400000);
    const wd = x.getUTCDay() === 0 ? 7 : x.getUTCDay(); // Monday = 1
    const list = week[wd] || [];
    for (let j = 0; j < list.length; j++) {
      const it = list[j];
      if (!it.title) { continue; }
      const start = moroccoTime(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), it.sh, it.sm);
      let end = moroccoTime(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), it.eh, it.em);
      if (end <= start) { end += 86400000; } // runs past midnight
      out.push({ start: start, end: end, title: it.title, desc: '' });
    }
  }
  return out;
}
