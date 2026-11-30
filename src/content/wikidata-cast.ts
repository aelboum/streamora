// 2026-11-30: actor search without AI. Movie lists carry no cast, so a person's name ("robert de
// niro") is looked up on Wikidata (free, no key): the works whose cast (P161) includes the first
// people found for that name, with their titles (several languages) and first release year. Only
// the typed name is sent. The titles are then matched against the catalogue locally.
//
// The TV asks the pairing relay (relay/src/worker.js, GET /v1/cast), which runs the same query on
// Wikidata: Tizen 3.0 does not trust the certificate chain query.wikidata.org uses.
import type { HttpClient } from '../api/http-client.ts';
import { AI_PAIRING_URL } from '../ai/ai-config.ts';

export const WIKIDATA_HOST = AI_PAIRING_URL.replace(/^https:\/\//, '');
const ENDPOINT = AI_PAIRING_URL + '/v1/cast?name=';
/** Title languages asked for (catalogue names are mostly in these). */
const LANGS = ['en', 'fr', 'nl', 'de', 'es'];
/** A first (uncached) lookup takes the relay ~15 s for a long career; later ones come from its cache. */
export const WIKIDATA_TIMEOUT_MS = 30000;
/** Works kept (newest first; a long career is ~200); each gives up to three title queries. */
export const WIKIDATA_MAX_WORKS = 400;

export interface CastWork {
  titles: string[];
  /** First release year, or null. */
  year: number | null;
}

export type CastLookup = { ok: true; works: CastWork[] } | { ok: false };

/** The name as a SPARQL string literal's content: no quotes / backslashes / control characters. */
export function cleanName(name: string): string {
  return String(name).replace(/["\\\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '').substring(0, 60);
}

export function castQuery(name: string): string {
  return 'SELECT ?w ?l ?d WHERE { ' +
    'SERVICE wikibase:mwapi { bd:serviceParam wikibase:endpoint "www.wikidata.org"; wikibase:api "EntitySearch"; ' +
    'mwapi:search "' + cleanName(name) + '"; mwapi:language "en"; mwapi:limit "3". ?p wikibase:apiOutputItem mwapi:item. } ' +
    '?p wdt:P31 wd:Q5. ?w wdt:P161 ?p. ?w rdfs:label ?l. ' +
    'FILTER(LANG(?l) IN ("' + LANGS.join('","') + '")) OPTIONAL { ?w wdt:P577 ?d. } } LIMIT 4000';
}

interface Binding { [k: string]: { value?: unknown } | undefined }

/** Relay rows [workId, title, date] → SPARQL-style bindings. */
function fromCompact(rows: unknown[]): Binding[] {
  const out: Binding[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r)) { continue; }
    out.push({ w: { value: r[0] }, l: { value: r[1] }, d: { value: r[2] } });
  }
  return out;
}

/** SPARQL JSON or relay JSON ({v:1, rows}) → works (titles deduplicated, earliest year), newest first, at most max. */
export function parseCastAnswer(json: unknown, max?: number): CastWork[] {
  const compact = json && typeof json === 'object' ? (json as { rows?: unknown }).rows : null;
  const res = json && typeof json === 'object' ? (json as { results?: { bindings?: unknown } }).results : null;
  const rows = Array.isArray(compact) ? fromCompact(compact) : res && typeof res === 'object' ? res.bindings : null;
  if (!Array.isArray(rows)) { return []; }
  const byId: Record<string, CastWork> = {};
  const order: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const b = rows[i] as Binding;
    const id = b && b.w && typeof b.w.value === 'string' ? b.w.value : '';
    const label = b && b.l && typeof b.l.value === 'string' ? b.l.value.replace(/^\s+|\s+$/g, '').substring(0, 120) : '';
    if (!id || !label) { continue; }
    let w = byId[id];
    if (!w) { w = byId[id] = { titles: [], year: null }; order.push(id); }
    if (w.titles.indexOf(label) < 0 && w.titles.length < 4) { w.titles.push(label); }
    const d = b.d && typeof b.d.value === 'string' ? /^(\d{4})-/.exec(b.d.value) : null;
    const y = d ? Number(d[1]) : 0;
    if (y > 1880 && y < 2100 && (w.year === null || y < w.year)) { w.year = y; }
  }
  const out: CastWork[] = [];
  for (let i = 0; i < order.length; i++) { out.push(byId[order[i]]); }
  out.sort(function (a, b) { return (b.year || 0) - (a.year || 0); });
  return out.slice(0, max || WIKIDATA_MAX_WORKS);
}

const memo: Record<string, CastWork[]> = {};

/** Works of the named person; never rejects. Results kept for the session. */
export function lookupCast(http: HttpClient, name: string): { result: Promise<CastLookup>; abort(): void } {
  const key = cleanName(name).toLowerCase();
  const none = function (): void { /* nothing to abort */ };
  if (!key) { return { result: Promise.resolve<CastLookup>({ ok: false }), abort: none }; }
  if (memo[key]) { return { result: Promise.resolve<CastLookup>({ ok: true, works: memo[key] }), abort: none }; }
  const h = http.request<unknown>({
    url: ENDPOINT + encodeURIComponent(key), policy: { kind: 'strict', allowedHosts: [WIKIDATA_HOST] },
    responseType: 'json', timeoutMs: WIKIDATA_TIMEOUT_MS, maxChars: 3000000
  });
  const result = h.result.then(function (r): CastLookup {
    if (!r.ok) { return { ok: false }; }
    const works = parseCastAnswer(r.data);
    memo[key] = works;
    return { ok: true, works: works };
  }, function (): CastLookup { return { ok: false }; });
  return { result: result, abort: function () { h.abort(); } };
}

/** A catalogue year agrees with the work's year (±1; unknown on either side agrees). */
export function yearAgrees(itemYear: number | null | undefined, workYear: number | null): boolean {
  return !itemYear || !workYear || Math.abs(itemYear - workYear) <= 1;
}
