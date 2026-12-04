// Intelligent subtitle matching (2026-12-01): one search with the preferred language plus English,
// evidence-based ranking, a single best result only when the evidence is strong, a clear warning when
// it is not, equivalent uploads merged, and the download allowance protected (nothing downloaded
// while searching, exactly one download per pick, the global counter and limits unchanged).
// Runs the real TV adapter and online controller against the real relay Worker with a fake OpenSubtitles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../relay/src/worker.js';
import { SubsGate, nextUtcDay } from '../../relay/src/subs.js';
import { memoryNamespace } from '../../relay/local-relay.mjs';
import { createOpenSubtitlesProvider } from '../../src/subtitles/opensubtitles.ts';
import {
  createOnlineSubtitles, searchLanguages, matchLevel, evidenceScore, rankCandidates, bestCandidate, dedupeEquivalent,
  SEARCH_KEY, SHOW_ALL_KEY, UNCERTAIN_KEY
} from '../../src/subtitles/online.ts';
import { createSubtitleService } from '../../src/subtitles/service.ts';
import { onlineRows, onlineProblem } from '../../src/screens/track-sheet.ts';
import { createHttpClient } from '../../src/api/http-client.ts';
import { createTranslator } from '../../src/i18n/strings.ts';

const t = createTranslator('en');
const BASE = 'https://pair.elitestreamplayer.com';
const IID = 'abcdefghijklmnopqrstuv';
const NOW = Date.UTC(2026, 11, 1, 12);
const SRT = '1\n00:00:10,000 --> 00:00:12,000\nOne\n';
const movie = (tmdb, title = 'Film', year = 2025) => ({ feature_type: 'Movie', title, year, tmdb_id: tmdb });
const row = (id, lang, extra = {}) => ({ attributes: Object.assign({ language: lang, release: 'Rel.' + id, download_count: 10, files: [{ file_id: id }] }, extra) });

function workerXhr(env, log) {
  return function () {
    return {
      readyState: 0, status: 0, responseText: '', responseURL: undefined, withCredentials: undefined, headers: {},
      onreadystatechange: null, onerror: null, ontimeout: null, onabort: null, onload: null, onprogress: null, aborted: false,
      open(m, u) { this.method = m; this.url = u; this.readyState = 1; },
      setRequestHeader() {}, getResponseHeader() { return null; },
      send() {
        log.push(this.url);
        worker.fetch(new Request(this.url, { method: this.method, headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env).then((r) => r.text().then((txt) => {
          if (this.aborted) { return; }
          this.status = r.status; this.responseURL = this.url; this.readyState = 4; this.responseText = txt;
          if (this.onreadystatechange) { this.onreadystatechange(); }
          if (this.onload) { this.onload(); }
        }));
      },
      abort() { this.aborted = true; }
    };
  };
}

/** Real Worker + gate, fake OpenSubtitles; counts every upstream call by kind. */
function setup(data, opts = {}) {
  const calls = { search: 0, download: 0, file: 0 };
  let left = 100;
  const env = { OPENSUBTITLES_API_KEY: 'K'.repeat(32), SUBS_NOW: () => NOW, SUBS_SLEEP: () => Promise.resolve() };
  if (opts.limit) { env.OPENSUBTITLES_DAILY_LIMIT = String(opts.limit); }
  env.SUBS_FETCH = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === '/api/v1/subtitles') { calls.search++; return Response.json({ data }); }
    if (u.pathname === '/api/v1/download') {
      calls.download++;
      if (opts.providerExhausted) { return Response.json({ remaining: -1, reset_time_utc: '2026-12-01T23:59:59.999Z' }, { status: 406 }); }
      const b = JSON.parse(init.body);
      return Response.json({ link: 'https://www.opensubtitles.com/download/X/subfile/' + b.file_id + '.srt', remaining: --left, reset_time_utc: '2026-12-01T23:59:59.999Z' });
    }
    calls.file++;
    return new Response(SRT, { status: 200 });
  };
  env.SUBS = memoryNamespace(SubsGate, env, false);
  const log = [];
  const provider = createOpenSubtitlesProvider({ http: createHttpClient({ xhrFactory: workerXhr(env, log) }), base: BASE, installId: () => IID, now: () => NOW });
  const svc = createSubtitleService({ selectEmbedded() {}, onText() {}, now: () => NOW, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h) });
  const on = createOnlineSubtitles({
    providers: [provider], service: svc, title: () => opts.title || { kind: 'movie', tmdbId: 603, title: 'Film', year: 2025 },
    languages: () => searchLanguages(opts.lang || 'nl', 'nl'), durationMs: () => 0, tracks: () => [], now: () => NOW,
    setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h), onChange() {}, onSelected() {},
    providerName: () => 'OpenSubtitles', video: () => opts.video || { name: 'Film', fps: null, height: null }
  });
  const used = () => { const raw = JSON.stringify([...env.SUBS.objects.get('global').storage.raw()]); const m = /"used":(\d+)/.exec(raw); return m ? +m[1] : 0; };
  return { on, svc, log, calls, used, rows: () => onlineRows(t, on.state(), NOW, () => 'OpenSubtitles') };
}
const settle = () => new Promise((r) => setTimeout(r, 40));

test('matching 1+3+7+8: NL preference — one search for nl,en; the reliable Dutch subtitle is shown alone; nothing downloaded', async () => {
  const s = setup([
    row(1, 'en', { feature_details: movie(603), download_count: 5000, from_trusted: true }),
    row(2, 'nl', { feature_details: movie(603), download_count: 40 }),
    row(3, 'nl', { feature_details: movie(603), download_count: 900 })
  ]);
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.equal(s.log.length, 1, 'one TV request');
  assert.match(s.log[0], /lang=nl,en&/);
  assert.deepEqual(s.calls, { search: 1, download: 0, file: 0 }, 'one provider search, no download while searching');
  const st = s.on.state();
  assert.equal(st.mode, 'single');
  assert.equal(st.bestKey, 'act:c:opensubtitles:3', 'Dutch wins over an equally reliable (more popular, trusted) English one; the most supported Dutch first');
  assert.deepEqual(s.rows().map((r) => r.label), ['Search online subtitles', 'NL-Film (2025) · Best match · OS', 'Show all 3 subtitles ▸']);
  assert.equal(s.rows().some((r) => /Exact match/.test(r.label)), false, 'a reliable match is never called exact');
  // Show all: every candidate, Dutch first, without a request.
  s.on.activate(SHOW_ALL_KEY);
  assert.deepEqual(s.rows().slice(1).map((r) => r.key), ['act:c:opensubtitles:3', 'act:c:opensubtitles:2', 'act:c:opensubtitles:1', SHOW_ALL_KEY]);
  assert.equal(s.rows()[4].label, 'Show only the best match ▾');
  assert.equal(s.log.length, 1);
});

test('matching 2: FR preference — one search for fr,en; French ranked above English', async () => {
  assert.deepEqual(searchLanguages('fr', 'nl'), ['fr', 'en']);
  assert.deepEqual(searchLanguages('de', 'nl'), ['de', 'en']);
  const s = setup([row(1, 'en', { feature_details: movie(603) }), row(2, 'fr', { feature_details: movie(603) })], { lang: 'fr' });
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.match(s.log[0], /lang=fr,en&/);
  assert.equal(s.calls.search, 1);
  assert.equal(s.on.state().bestKey, 'act:c:opensubtitles:2');
  assert.match(s.rows()[1].label, /^FR-Film \(2025\) · Best match/);
});

test('matching 4: English fallback when the preferred language has no reliable match', async () => {
  const s = setup([
    row(1, 'nl', { feature_details: movie(603), foreign_parts_only: true, release: 'Forced.A' }),
    row(2, 'nl', { feature_details: movie(603), foreign_parts_only: true }),
    row(3, 'nl', { feature_details: movie(603), foreign_parts_only: true, hearing_impaired: true, release: 'Forced.B' }),
    row(4, 'en', { feature_details: movie(603) })
  ]);
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.equal(s.on.state().mode, 'single');
  assert.equal(s.on.state().bestKey, 'act:c:opensubtitles:4', 'forced-only Dutch results (only the foreign parts) are not reliable');
  assert.match(s.rows()[1].label, /^EN-Film \(2025\) · Best match/);
  s.on.activate(SHOW_ALL_KEY);
  assert.deepEqual(s.rows().slice(1, 5).map((r) => r.key.split(':').pop()).sort(), ['1', '2', '3', '4'], 'the Dutch alternatives stay selectable');
});

test('matching 5: uncertain matches are shown with a warning and never labelled verified or best', async () => {
  // A title search (the IPTV provider gave no TMDB id) where only part of the title agrees
  // ("Last Shot" in "The Last Shot Returns"): not proof.
  const s = setup([row(1, 'nl', { feature_details: movie(1418297, 'The Last Shot Returns', 2025) }), row(2, 'en', { feature_details: movie(1418297, 'The Last Shot Returns', 2025) })],
    { title: { kind: 'movie', tmdbId: null, title: 'Last Shot', year: 2025 } });
  s.on.activate(SEARCH_KEY);
  await settle();
  const st = s.on.state();
  assert.equal(st.mode, 'uncertain');
  assert.equal(st.bestKey, '');
  const labels = s.rows().map((r) => r.label);
  assert.equal(labels[1], 'The right subtitle could not be verified · choose one');
  assert.equal(s.rows()[1].key, UNCERTAIN_KEY);
  assert.equal(labels.some((l) => /Exact match|Best match/.test(l)), false);
  // Owner, 2026-12-04: closed by default, the first one shown; the release name only under the focused row.
  assert.deepEqual(labels.slice(2), ['NL-The Last Shot Returns (2025) · OS', 'Show all 2 subtitles ▸']);
  assert.equal(s.rows()[2].detail, 'Rel.1');
  s.on.activate(UNCERTAIN_KEY);
  assert.equal(s.calls.download, 0, 'the warning row does nothing');
  // Levels come from evidence, not from the score: a high score alone never makes "verified".
  const c = { provider: 'p', id: '9', language: 'nl', format: 'srt', forced: false, hearingImpaired: false, releaseName: '', fps: null, hashMatch: false, downloads: 1e9, confidence: 99, trusted: true, identity: 'title' };
  assert.equal(matchLevel(c, null), 'uncertain');
  assert.ok(evidenceScore(c, null) > 0);
  assert.equal(matchLevel(Object.assign({}, c, { identity: 'id' }), null), 'reliable');
  assert.equal(matchLevel(Object.assign({}, c, { identity: 'id', fps: 25 }), { name: '', fps: 23.976, height: null }), 'uncertain', 'conflicting frame rate');
  assert.equal(matchLevel(Object.assign({}, c, { hashMatch: true }), null), 'verified');
});

test('matching 6: duplicate and equivalent candidates are removed', async () => {
  const s = setup([
    row(1, 'nl', { feature_details: movie(603), release: 'Film.2025.1080p.WEB', download_count: 50 }),
    row(2, 'nl', { feature_details: movie(603), release: 'Film 2025 1080p WEB', download_count: 500 }),
    row(1, 'nl', { feature_details: movie(603), release: 'Film.2025.1080p.WEB' }),
    row(3, 'nl', { feature_details: movie(603), release: 'Film.2025.1080p.WEB', hearing_impaired: true })
  ]);
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.deepEqual(s.on.state().candidates.map((c) => c.id), ['2', '3'], 'same file once; same release uploaded twice merged (better supported kept); the SDH version is a different subtitle');
  // Release compatibility in the ranking: a 4K catalogue name prefers a 2160p release.
  const mk = (id, rel) => ({ provider: 'p', id, language: 'nl', format: 'srt', forced: false, hearingImpaired: false, releaseName: rel, fps: null, hashMatch: false, downloads: 0, confidence: 60, identity: 'id' });
  const ranked = rankCandidates([mk('a', 'Film.720p'), mk('b', 'Film.2160p.HDR')], ['nl', 'en'], { name: 'NL - Film 4K', fps: null, height: null });
  assert.deepEqual(ranked.map((c) => c.id), ['b', 'a']);
  assert.equal(bestCandidate(ranked, ['nl', 'en'], null).id, 'b');
  assert.equal(dedupeEquivalent([mk('x', ''), mk('y', '')], null).length, 2, 'no release name: not merged on guesswork');
});

test('matching 9+10+11: one download per pick; the global counter goes down by one; never past the allowance; the quota message keeps its reset time', async () => {
  const s = setup([row(1, 'nl', { feature_details: movie(603) }), row(2, 'en', { feature_details: movie(603) })], { limit: 1 });
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.deepEqual(s.calls, { search: 1, download: 0, file: 0 });
  assert.equal(s.used(), 0, 'searching costs nothing');
  s.on.activate(s.on.state().bestKey);
  s.on.activate(s.on.state().bestKey);
  await settle();
  assert.deepEqual(s.calls, { search: 1, download: 1, file: 1 }, 'one download, even with a double press');
  assert.equal(s.used(), 1);
  assert.equal(s.svc.active([]).source, 'external');
  // The allowance (1) is used: the TV already knows (quota 0 from the last answer) and sends nothing;
  // the relay would refuse it as well before asking the provider.
  s.on.activate(SHOW_ALL_KEY);
  s.on.activate('act:c:opensubtitles:2');
  await settle();
  assert.equal(s.calls.download, 1, 'never past the allowance');
  const st = s.on.state();
  assert.equal(st.failed.kind, 'quota');
  assert.equal(st.failed.retryAt, nextUtcDay(NOW));
  assert.match(onlineProblem(t, st.failed, NOW), /^Daily limit for online subtitles reached · available again at \d\d:\d\d$/);
  await settle();
  assert.equal(s.calls.download, 1, 'no automatic retry with another subtitle');
});

test('matching 11: the provider saying its allowance is used up blocks further picks until its reset; no automatic retry', async () => {
  const s = setup([row(1, 'nl', { feature_details: movie(603) }), row(2, 'nl', { feature_details: movie(603), release: 'Other' })], { providerExhausted: true });
  s.on.activate(SEARCH_KEY);
  await settle();
  s.on.activate(s.on.state().bestKey);
  await settle();
  assert.equal(s.calls.download, 1);
  assert.equal(s.used(), 0, 'refused download handed back');
  const st = s.on.state();
  assert.equal(st.failed.kind, 'quota');
  assert.equal(st.failed.retryAt, Date.parse('2026-12-01T23:59:59.999Z'));
  // Other picks are not even sent while blocked.
  s.on.activate(SHOW_ALL_KEY);
  s.on.activate('act:c:opensubtitles:2');
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.deepEqual([s.calls.search, s.calls.download], [1, 1]);
});

test('2026-12-01 regression: "Way of the Warrior Kid" (2026) — a title search sends no year, so a film whose year OpenSubtitles does not know is still found', async () => {
  const s = setup([
    row(11, 'en', { feature_details: { feature_type: 'Movie', title: 'Way of the Warrior Kid', year: null, tmdb_id: 1280115 } }),
    row(12, 'nl', { feature_details: { feature_type: 'Movie', title: 'Way of the Warrior Kid', year: null, tmdb_id: 1280115 } }),
    row(13, 'en', { feature_details: movie(46528, "The Warrior's Way", 2010) }),
    row(14, 'nl', { feature_details: movie(1491165, 'Nobel & The Kid', 2026) })
  ], { title: { kind: 'movie', tmdbId: null, title: 'Way of the Warrior Kid', year: 2026 } });
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.equal(s.log.length, 1);
  assert.match(s.log[0], /[?&]q=Way%20of%20the%20Warrior%20Kid&lang=nl,en&/);
  assert.equal(/year=/.test(s.log[0]), false, 'no year sent to the provider');
  assert.deepEqual(s.on.state().candidates.map((c) => c.id), ['12', '11'], 'the film is found (Dutch first); other films dropped on the TV');
  assert.equal(s.on.state().mode, 'single', 'same title, OpenSubtitles knows no year, one such film: reliable (owner: the Dutch one fits and is in sync)');
  assert.equal(s.on.state().bestKey, 'act:c:opensubtitles:12', 'the Dutch one');
  assert.equal(s.calls.download, 0);
});

test('2026-12-01 regression: "The Share" (2026) — in an id search, results whose film OpenSubtitles has not linked to a TMDB id yet are the right film', async () => {
  const s = setup([
    row(21, 'en', { feature_details: { feature_type: 'Movie', title: 'The Share', year: 2026, tmdb_id: null } }),
    row(22, 'nl', { feature_details: { feature_type: 'Movie', title: 'The Share', year: 2026, tmdb_id: null } })
  ], { title: { kind: 'movie', tmdbId: 1400001, title: 'The Share', year: 2026 } });
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.match(s.log[0], /tmdb=1400001/);
  const st = s.on.state();
  assert.equal(st.mode, 'single', 'no "could not be verified" warning');
  assert.equal(st.bestKey, 'act:c:opensubtitles:22', 'the Dutch one, shown alone');
  assert.deepEqual(s.rows().map((r) => r.label), ['Search online subtitles', 'NL-The Share (2026) · Best match · OS', 'Show all 2 subtitles ▸']);
  // A fingerprint result without an id can be any film: it stays uncertain.
  const h = setup([row(31, 'nl', { moviehash_match: true, feature_details: { feature_type: 'Movie', title: 'Other', year: 2026, tmdb_id: null } })],
    { title: { kind: 'movie', tmdbId: 1400001, title: 'The Share', year: 2026 } });
  h.on.activate(SEARCH_KEY);
  await settle();
  assert.equal(h.on.state().mode, 'uncertain');
});

test('2026-12-01 regression: "The Snare" (no TMDB id from the IPTV provider) — the same title and a year ±1, one film in the answer: reliable; the AI-translated Dutch one stays an alternative', async () => {
  const s = setup([
    row(41, 'nl', { ai_translated: true, feature_details: { feature_type: 'Movie', title: 'The Snare', year: 2025, tmdb_id: 1500001 } }),
    row(42, 'en', { feature_details: { feature_type: 'Movie', title: 'The Snare', year: 2025, tmdb_id: 1500001 } })
  ], { title: { kind: 'movie', tmdbId: null, title: 'The Snare', year: 2026 } });
  s.on.activate(SEARCH_KEY);
  await settle();
  const st = s.on.state();
  assert.equal(st.mode, 'single', 'no warning');
  // Owner, 2026-12-01: the viewer's language weighs more; the AI-translated Dutch one fit well.
  assert.equal(st.bestKey, 'act:c:opensubtitles:41', 'Dutch best, even though AI-translated (labelled as such)');
  assert.deepEqual(s.rows().map((r) => r.label), ['Search online subtitles', 'NL-The Snare (2025) · Best match · AI translated · OS', 'Show all 2 subtitles ▸']);
  s.on.activate(SHOW_ALL_KEY);
  assert.match(s.rows()[2].label, /^EN-The Snare \(2025\)/, 'English stays an alternative');
  // Two films with that title in the answer (a namesake a year apart): uncertain again.
  const two = setup([
    row(51, 'nl', { feature_details: { feature_type: 'Movie', title: 'The Snare', year: 2025, tmdb_id: 1500001 } }),
    row(52, 'nl', { feature_details: { feature_type: 'Movie', title: 'The Snare', year: 2026, tmdb_id: 1500002 } })
  ], { title: { kind: 'movie', tmdbId: null, title: 'The Snare', year: 2026 } });
  two.on.activate(SEARCH_KEY);
  await settle();
  assert.equal(two.on.state().mode, 'uncertain');
  // Only part of the title ("Snare" in "The Snare Returns"): not exact.
  const part = setup([row(61, 'nl', { feature_details: { feature_type: 'Movie', title: 'The Snare Returns', year: 2026, tmdb_id: 1500003 } })],
    { title: { kind: 'movie', tmdbId: null, title: 'The Snare', year: 2026 } });
  part.on.activate(SEARCH_KEY);
  await settle();
  assert.equal(part.on.state().mode, 'uncertain');
});

test('2026-12-01: within the preferred language a human translation ranks above an AI one; both above English', async () => {
  const s = setup([
    row(71, 'nl', { feature_details: movie(603), ai_translated: true, download_count: 5000 }),
    row(72, 'nl', { feature_details: movie(603), download_count: 10 }),
    row(73, 'en', { feature_details: movie(603), download_count: 9000, from_trusted: true })
  ]);
  s.on.activate(SEARCH_KEY);
  await settle();
  assert.equal(s.on.state().bestKey, 'act:c:opensubtitles:72');
  s.on.activate(SHOW_ALL_KEY);
  assert.deepEqual(s.rows().slice(1, 4).map((r) => r.key.split(':').pop()), ['72', '71', '73']);
});
