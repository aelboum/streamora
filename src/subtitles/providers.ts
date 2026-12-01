// Universal Subtitle Engine, S1: searching several providers at once.
// Each provider runs on its own: a failure, timeout or rate limit in one never stops the others.
// Providers that report a quota or rate limit with a reset time are skipped until then (never retried
// around the limit). Ranking beyond confidence, and retries, come in S3 / S6.
import type { ProviderError, SubtitleCandidate, SubtitleProvider, SubtitleQuery } from './types.ts';

export interface ProviderReport {
  provider: string;
  /** 'ok', 'skipped' (unavailable or limited until later), or the error kind. */
  outcome: 'ok' | 'skipped' | ProviderError['kind'];
  count: number;
  error: ProviderError | null;
}

export interface AggregateResult {
  candidates: SubtitleCandidate[];
  reports: ProviderReport[];
}

export interface AggregateDeps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
  /** Per-provider limit (ms). */
  timeoutMs: number;
}

/** Whether a provider may be asked now (rate-limit awareness). */
export function providerReady(p: SubtitleProvider, now: number): boolean {
  const s = p.status();
  if (!s.available) { return false; }
  const e = s.lastError;
  if (e && (e.kind === 'rate-limited' || e.kind === 'quota') && e.retryAt && e.retryAt > now) { return false; }
  if (s.quotaRemaining === 0 && s.resetAt && s.resetAt > now) { return false; }
  return true;
}

/** Same file from the same provider listed twice → kept once (the higher confidence). */
export function dedupe(list: SubtitleCandidate[]): SubtitleCandidate[] {
  const byKey: Record<string, number> = {};
  const out: SubtitleCandidate[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const k = c.provider + '\u0001' + c.id;
    const at = byKey[k];
    if (at === undefined) { byKey[k] = out.length; out.push(c); } else if (c.confidence > out[at].confidence) { out[at] = c; }
  }
  return out;
}

/** Asks every ready provider in parallel; never rejects. */
export function searchAll(providers: SubtitleProvider[], q: SubtitleQuery, d: AggregateDeps): { result: Promise<AggregateResult>; cancel(): void } {
  const cancels: Array<() => void> = [];
  const runs: Array<Promise<{ report: ProviderReport; list: SubtitleCandidate[] }>> = [];
  const now = d.now();
  for (let i = 0; i < providers.length; i++) {
    const p = providers[i];
    if (!providerReady(p, now)) {
      runs.push(Promise.resolve({ report: { provider: p.id, outcome: 'skipped' as const, count: 0, error: null }, list: [] }));
      continue;
    }
    runs.push(new Promise(function (resolve) {
      let done = false;
      let job: { cancel(): void } | null = null;
      const timer = d.setTimer(function () {
        if (done) { return; }
        done = true;
        if (job) { job.cancel(); }
        resolve({ report: { provider: p.id, outcome: 'timeout', count: 0, error: { kind: 'timeout', message: 'no answer in ' + d.timeoutMs + ' ms' } }, list: [] });
      }, d.timeoutMs);
      const finish = function (report: ProviderReport, list: SubtitleCandidate[]): void {
        if (done) { return; }
        done = true;
        d.clearTimer(timer);
        resolve({ report: report, list: list });
      };
      try {
        const j = p.search(q);
        job = j;
        cancels.push(function () { j.cancel(); });
        j.result.then(function (r) {
          if (r.ok) {
            finish({ provider: p.id, outcome: 'ok', count: r.candidates.length, error: null }, r.candidates);
          } else {
            finish({ provider: p.id, outcome: r.error.kind, count: 0, error: r.error }, []);
          }
        }, function () {
          finish({ provider: p.id, outcome: 'network', count: 0, error: { kind: 'network', message: 'provider failed' } }, []);
        });
      } catch (e) {
        finish({ provider: p.id, outcome: 'network', count: 0, error: { kind: 'network', message: 'provider failed' } }, []);
      }
    }));
  }
  const result = Promise.all(runs).then(function (all) {
    let list: SubtitleCandidate[] = [];
    const reports: ProviderReport[] = [];
    for (let i = 0; i < all.length; i++) { reports.push(all[i].report); list = list.concat(all[i].list); }
    list = dedupe(list);
    // Stable: higher confidence first, then provider order.
    const order: Record<string, number> = {};
    for (let i = 0; i < list.length; i++) { order[list[i].provider + '\u0001' + list[i].id] = i; }
    list.sort(function (a, b) {
      return b.confidence - a.confidence || order[a.provider + '\u0001' + a.id] - order[b.provider + '\u0001' + b.id];
    });
    return { candidates: list, reports: reports };
  });
  return {
    result: result,
    cancel: function () { for (let i = 0; i < cancels.length; i++) { try { cancels[i](); } catch (e) { /* already done */ } } }
  };
}
