// AI-05 section 8: translation of an EMBEDDED subtitle track (docs/AI-05-PLAN.md section 8.4).
// Order: (1) a finished translation of this exact track on the USB drive, found by its alias (title,
// file size, track) without reading the film; (2) otherwise the track is read from the file
// (embedded-extract.ts); (3) then the normal AI-05 job translates it (createTranslationJob) and keeps
// the source times with the alias, so the next viewing finds it at step 1.
// Nothing starts by itself: the viewer starts it from the menu (D3).
import type { RangeFetch } from '../player/media-probe.ts';
import type { AiTextRequest, AiTextResult } from '../ai/types.ts';
import type { Cue } from './types.ts';
import type { JobState, TranslationJob, TranslationStore } from './ai-translate.ts';
import { createTranslationJob, hashHex, sourceHash } from './ai-translate.ts';
import type { OwnTranslator } from './own-translate.ts';
import { extractEmbedded } from './embedded-extract.ts';
import { iso639_1 } from '../i18n/languages.ts';

export interface EmbeddedTranslationDeps {
  read: RangeFetch;
  /** The engine's text track: place among the engine's text tracks, their number, its language. */
  ordinal: number;
  count: number;
  language: string;
  /** The title (playlist + movie / episode key); '' = no alias, the film is read every time. */
  title: string;
  /** The title shown in the player; names the .srt on the drive. */
  name?: string;
  to: string;
  /** The own translator instead of the AI layer; its results are kept apart (other hash and alias). */
  own?: OwnTranslator;
  run: (req: AiTextRequest, model: string) => Promise<AiTextResult>;
  store: TranslationStore;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  onChange: () => void;
  /** The translated subtitle (source times) and the source language. */
  onDone: (cues: Cue[], from: string) => void;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

/** Alias of an embedded track: no URL or credentials, only the title key, file size and track. */
export function embeddedAlias(title: string, size: number, ordinal: number, count: number, language: string): string {
  return hashHex('emb|' + title + '|' + size + '|' + ordinal + '/' + count + '|' + String(language || '').toLowerCase());
}

export function createEmbeddedTranslation(d: EmbeddedTranslationDeps): TranslationJob {
  const st: JobState = { phase: 'idle', done: 0, total: 0, reason: '', resumeAt: 0, usb: 'unknown', saved: false, reused: false };
  let job: TranslationJob | null = null;
  let gen = 0;
  // Speed A: the job translates while the track is still being read (cues arrive in `fed`).
  let reading = false;

  function log(msg: string, data?: Record<string, unknown>): void { if (d.log) { d.log(msg, data); } }
  function changed(): void { d.onChange(); }
  function wait(ms: number): Promise<void> {
    return new Promise<void>(function (resolve) { d.setTimer(function () { resolve(); }, ms); });
  }

  function translate(cues: Cue[], from: string, alias: string): void {
    job = createTranslationJob({
      cues: cues, hash: d.own ? hashHex('own|' + sourceHash(cues)) : sourceHash(cues), from: from, to: d.to, own: d.own, run: d.run, store: d.store, now: d.now,
      setTimer: d.setTimer, clearTimer: d.clearTimer, log: d.log, onChange: d.onChange, alias: alias || undefined, name: d.name,
      onDone: function (texts) {
        const out: Cue[] = [];
        for (let i = 0; i < cues.length; i++) { out.push({ startMs: cues[i].startMs, endMs: cues[i].endMs, text: texts[i] }); }
        d.onDone(out, from);
      }
    });
    job.start();
  }

  function run(): void {
    const my = ++gen;
    function live(): boolean { return my === gen; }
    st.phase = 'checking';
    st.reason = '';
    st.resumeAt = 0;
    changed();
    let alias = '';
    // One byte of the file: its size, part of the alias.
    d.read(0, 0).then(function (r) { return r; }, function () { return null; }).then(function (r): Promise<void> | undefined {
      if (!live()) { return undefined; }
      if (!r || !(r.total > 0)) {
        st.phase = 'paused';
        st.reason = 'network';
        changed();
        return undefined;
      }
      alias = d.title ? embeddedAlias((d.own ? 'own|' : '') + d.title, r.total, d.ordinal, d.count, d.language) : '';
      return d.store.state().then(function (u): Promise<{ cues: Cue[]; from: string } | null> | null {
        st.usb = u;
        return u === 'ready' && alias ? d.store.byAlias(alias, d.to) : null;
      }, function () { st.usb = 'error'; return null; }).then(function (hit) {
        if (!live()) { return; }
        if (hit) {
          st.phase = 'done';
          st.reused = true;
          st.saved = true;
          st.done = st.total = hit.cues.length;
          log('ai-translate: embedded reused from USB', { cues: hit.cues.length });
          d.onDone(hit.cues, hit.from);
          changed();
          return;
        }
        st.phase = 'extracting';
        st.done = 0;
        st.total = 0;
        changed();
        const t0 = d.now();
        let last = 0;
        // Speed A (needs the alias: the saved batches are kept under it while the source is incomplete).
        const fed: Cue[] = [];
        function startStream(language: string): void {
          if (!live()) { return; }
          const from = iso639_1(language) || iso639_1(d.language) || language;
          reading = true;
          job = createTranslationJob({
            cues: fed, hash: alias, from: from, to: d.to, own: d.own, run: d.run, store: d.store, now: d.now,
            setTimer: d.setTimer, clearTimer: d.clearTimer, log: d.log, onChange: d.onChange, alias: alias, name: d.name,
            more: function () { return reading; },
            expected: function () { return st.total; },
            onDone: function (texts) {
              const out: Cue[] = [];
              for (let i = 0; i < fed.length; i++) { out.push({ startMs: fed[i].startMs, endMs: fed[i].endMs, text: texts[i] }); }
              d.onDone(out, from);
            }
          });
          job.start();
        }
        return extractEmbedded({
          read: d.read, ordinal: d.ordinal, count: d.count, language: d.language, wait: wait,
          cancelled: function () { return !live(); },
          onStart: alias ? function (language) { startStream(language); } : undefined,
          onText: alias ? function (text) {
            fed.push({ startMs: 0, endMs: 0, text: text });
            if (job && job.fed) { job.fed(); }
          } : undefined,
          progress: function (done, total) {
            st.done = done;
            st.total = total;
            // The menu is redrawn at most every 25 cues (and at the end).
            if (done === 0 || done === total || done - last >= 25) { last = done; changed(); }
          }
        }).then(function (res) {
          if (!live()) { return; }
          if (!res.ok) {
            log('ai-translate: embedded not read', { reason: res.reason, ms: d.now() - t0 });
            // A job that translated while reading stops; its saved batches are used on the next start.
            if (job) { job.cancel(); job = null; }
            reading = false;
            if (res.reason === 'cancelled') { return; }
            st.phase = res.reason === 'read' ? 'paused' : 'failed';
            st.reason = res.reason === 'read' ? 'network' : 'unusable';
            changed();
            return;
          }
          log('ai-translate: embedded read', { cues: res.cues.length, ms: d.now() - t0 });
          const from = iso639_1(res.language) || iso639_1(d.language) || res.language;
          if (job && reading) {
            if (res.cues.length === fed.length) {
              // The same cues in the same order: their final times (filled in at the end) are copied.
              for (let i = 0; i < fed.length; i++) { fed[i].startMs = res.cues[i].startMs; fed[i].endMs = res.cues[i].endMs; }
              reading = false;
              if (job.fed) { job.fed(); }
              return;
            }
            log('ai-translate: embedded stream mismatch', { read: res.cues.length, fed: fed.length });
            job.cancel();
            job = null;
            reading = false;
          }
          translate(res.cues, from, alias);
        });
      });
    }).then(null, function (e) {
      if (!live()) { return; }
      log('ai-translate: embedded failed', { error: String(e && (e as Error).message) });
      st.phase = 'failed';
      st.reason = 'error';
      changed();
    });
  }

  return {
    start: function () {
      if (job) { job.start(); return; }
      if (st.phase === 'checking' || st.phase === 'extracting' || st.phase === 'done') { return; }
      // A track that cannot be read stays unusable; anything else (a pause) starts again.
      if (st.phase === 'failed' && st.reason === 'unusable') { return; }
      run();
    },
    cancel: function () {
      gen++;
      if (job && reading) {
        // Reading stops too: the next start reads again (saved batches are not sent again).
        job.cancel();
        job = null;
        reading = false;
        st.phase = 'paused';
        st.reason = '';
        st.resumeAt = 0;
        return;
      }
      if (job) { job.cancel(); return; }
      if (st.phase === 'checking' || st.phase === 'extracting') { st.phase = 'paused'; st.reason = ''; st.resumeAt = 0; }
    },
    state: function () {
      // Until the first batch is translated the menu shows the reading progress.
      if (job && reading) {
        const js = job.state();
        if (js.done === 0 && (js.phase === 'running' || js.phase === 'checking')) { return st; }
      }
      return job ? job.state() : st;
    }
  };
}
