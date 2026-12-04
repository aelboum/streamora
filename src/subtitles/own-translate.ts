// EliteStream's own English → Dutch subtitle translator (extra choice next to the AI translation).
// The TV sends cue numbers and texts to the relay Worker (POST /v1/translate, relay/src/translate.js)
// with the anonymous installation id; times, titles, stream addresses and logins are never sent. The
// relay passes the lines on to the model server; neither keeps them. Off unless OWN_TRANSLATE is true.
import type { AiHttpClient } from '../api/ai-http-client.ts';
import type { AiErrorCode, AiTextResult } from '../ai/types.ts';

export interface OwnTranslator {
  supports(from: string, to: string): boolean;
  /** One batch; `text` of the answer has the same JSON form as an AI answer (parseBatchAnswer checks it). */
  translate(lines: Array<{ i: number; t: string }>, from: string, to: string): Promise<AiTextResult>;
}

export interface OwnTranslatorDeps {
  http: AiHttpClient;
  /** https origin of the relay. */
  base: string;
  installId: () => string;
  now: () => number;
}

export const OWN_TIMEOUT_MS = 90000;
const CODES: Record<string, AiErrorCode> = {
  limit: 'user-quota', busy: 'unavailable', off: 'unavailable', upstream: 'unavailable', bad: 'invalid-request'
};

export function createOwnTranslator(d: OwnTranslatorDeps): OwnTranslator {
  function fail(code: AiErrorCode, status: number, retryAfterMs: number): AiTextResult {
    return { ok: false, code: code, status: status, retryAfterMs: retryAfterMs, provider: 'own' };
  }
  function supports(from: string, to: string): boolean { return from === 'en' && to === 'nl'; }
  return {
    supports: supports,
    translate: function (lines, from, to) {
      if (!supports(from, to)) { return Promise.resolve(fail('invalid-request', 0, 0)); }
      return d.http.request({
        method: 'POST', url: d.base + '/v1/translate', timeoutMs: OWN_TIMEOUT_MS, maxChars: 200000,
        body: { v: 1, from: from, to: to, iid: d.installId(), lines: lines }
      }).promise.then(function (r): AiTextResult {
        if (!r.ok) {
          if (r.kind === 'http') { return fail(r.status === 404 || r.status >= 500 ? 'unavailable' : 'invalid-request', r.status, r.retryAfterMs); }
          return fail(r.kind === 'timeout' ? 'timeout' : r.kind === 'parse' || r.kind === 'too-large' ? 'bad-response' : 'network', r.status, 0);
        }
        const o = (r.json && typeof r.json === 'object' ? r.json : {}) as { v?: unknown; error?: unknown; retryAt?: unknown; model?: unknown; lines?: unknown };
        if (o.v !== 1) { return fail('bad-response', r.status, 0); }
        if (typeof o.error === 'string') {
          const wait = typeof o.retryAt === 'number' ? Math.min(86400000, Math.max(0, o.retryAt - d.now())) : 0;
          return fail(Object.prototype.hasOwnProperty.call(CODES, o.error) ? CODES[o.error] : 'unavailable', r.status, wait);
        }
        return {
          ok: true, text: JSON.stringify({ lines: o.lines }), provider: 'own', model: typeof o.model === 'string' ? o.model.slice(0, 40) : 'own',
          usage: { inputTokens: 0, outputTokens: 0 }, cached: false, fallback: false
        };
      });
    }
  };
}
