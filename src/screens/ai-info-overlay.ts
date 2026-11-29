// AI-08: AI programme information, opened on request (Red key or the "AI info" button) from the
// TV guide and the Live TV channel panel. One request per opening, nothing in the background.
//   - A programme with a guide description gets a short summary of that description (epg.summary).
//   - A programme without one gets a short description from the model's general knowledge of the
//     title (epg.enrich), labelled as an AI guess. The model is told to say it does not know the
//     title rather than invent anything.
// The answer is in the app's language. Only the channel name, the programme title and the
// description are sent, with addresses, e-mail addresses and long tokens removed first (the AI
// manager's privacy guard checks again). Answers are cached for 7 days in the 'epg-ai' namespace;
// the start time is not part of the request, so a repeat of the same programme is answered from
// the cache. Back or Close closes the dialog; a late answer after closing is dropped.
import type { HostLayer, Router, Screen } from '../navigation/router.ts';
import type { RemoteKeyEvent } from '../navigation/key-router.ts';
import type { AiCallOptions } from '../ai/ai-manager.ts';
import type { AiErrorCode, AiTask, AiTextRequest, AiTextResult } from '../ai/types.ts';
import type { Translate } from '../i18n/strings.ts';
import { uiLanguage } from '../i18n/languages.ts';
import { createFocusManager } from '../navigation/focus.ts';
import { createButtonList } from '../components/button-list.ts';
import type { ButtonList } from '../components/button-list.ts';
import { clear, h } from '../utils/dom.ts';

export const AI_INFO_SCREEN = 'ai-info';
export const AI_INFO_CACHE = 'epg-ai';
export const AI_INFO_TTL_MS = 7 * 24 * 3600000;

/** What the overlay needs from the AI engine (narrow, so tests can pass a fake). */
export interface AiInfoAi {
  manager: { runTask(task: AiTask, req: AiTextRequest, opts?: AiCallOptions): Promise<AiTextResult> };
  registry: { descriptor(id: string): { name: string } | null };
}

export interface AiInfoDeps {
  doc: Document;
  t: Translate;
  /** Absent when the AI engine is not available on this device. */
  ai: AiInfoAi | null;
}

export interface AiInfoParams {
  channel: string;
  title: string;
  start: number;
  end: number;
  desc?: string;
}

function two(n: number): string { return (n < 10 ? '0' : '') + n; }
/** HH:MM (local); same format as the guide (kept here so Live TV and this file do not import each other). */
function clock(ms: number): string {
  const x = new Date(ms);
  return two(x.getHours()) + ':' + two(x.getMinutes());
}

const LANGUAGE: Record<string, string> = { en: 'English', nl: 'Dutch', fr: 'French', es: 'Spanish', de: 'German' };

/** Failures that mean "AI is not set up yet" rather than "this request failed". */
const SETUP: AiErrorCode[] = ['disabled', 'no-consent', 'no-credentials', 'no-key-store', 'no-route'];

/**
 * Guide text made safe to send: no URLs, www addresses, e-mail addresses, "password=" style
 * credentials or long opaque tokens; whitespace collapsed; cut to `max` characters.
 */
export function cleanGuideText(s: string, max: number): string {
  let v = typeof s === 'string' ? s : '';
  v = v.replace(/\b[a-z][a-z0-9+.\-]{1,15}:\/\/\S*/gi, ' ');
  v = v.replace(/\bwww\.\S+/gi, ' ');
  v = v.replace(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, ' ');
  v = v.replace(/\b(?:password|passwd|pwd|username|user_?name|api[_-]?key|token)\s*[=:]\s*\S*/gi, ' ');
  v = v.replace(/[A-Za-z0-9_\-]{40,}/g, ' ');
  v = v.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  return v.length > max ? v.substring(0, max).replace(/\s+\S*$/, '') : v;
}

/** The task and request for a programme, in the given UI language (en, nl, fr, es, de). */
export function aiInfoRequest(p: AiInfoParams, lang: string): { task: AiTask; req: AiTextRequest } {
  const language = Object.prototype.hasOwnProperty.call(LANGUAGE, lang) ? LANGUAGE[lang] : 'English';
  const channel = cleanGuideText(p.channel, 80);
  const title = cleanGuideText(p.title, 200);
  const desc = cleanGuideText(p.desc || '', 600);
  const rules = 'Reply in ' + language + ', in plain text without markdown or lists, at most 60 words.';
  if (desc) {
    return {
      task: 'epg.summary',
      req: {
        system: 'You summarise TV programme descriptions for a TV guide. ' + rules +
          ' Write 2 or 3 short sentences. Use only the facts in the given description and add nothing else. Do not repeat the title.',
        prompt: 'Channel: ' + channel + '\nProgramme: ' + title + '\nDescription: ' + desc,
        maxOutputTokens: 512, temperature: 0.3
      }
    };
  }
  return {
    task: 'epg.enrich',
    req: {
      system: 'You write short descriptions of TV programmes for a TV guide. ' + rules +
        ' Say what the programme is (genre, format, subject) only if you know this title. If you do not recognise it, reply with one sentence saying that you do not know this programme, and nothing else. Never invent cast, plot or episode details.',
      prompt: 'Channel: ' + channel + '\nProgramme: ' + title,
      maxOutputTokens: 512, temperature: 0.3
    }
  };
}

export function createAiInfoOverlay(d: AiInfoDeps, p: AiInfoParams, nav: Router): Screen {
  const t = d.t;
  let alive = true;
  let running = false;
  let body: HTMLElement | null = null;
  let meta: HTMLElement | null = null;
  let buttonBox: HTMLElement | null = null;
  let buttons: ButtonList | null = null;
  let actions: Array<() => void> = [];

  const focus = createFocusManager(function (_z, index, focused) { if (buttons) { buttons.setFocused(index, focused); } });
  focus.register({
    id: 'buttons', kind: 'row', size: function () { return buttons ? buttons.size() : 0; }, neighbours: {},
    onSelect: function (i) { if (actions[i]) { actions[i](); } }
  });

  function close(): void { nav.closeOverlay(); }

  function setButtons(labels: string[], run: Array<() => void>): void {
    if (!buttonBox) { return; }
    clear(buttonBox);
    buttons = createButtonList(d.doc, labels, true);
    actions = run;
    buttonBox.appendChild(buttons.element);
    focus.refresh('buttons');
    focus.focus('buttons', 0);
    buttons.setFocused(0, true); // same index as before: focus.focus() alone repaints nothing
  }

  function show(text: string, note: string, tone: string, retry: boolean): void {
    if (!body || !meta) { return; }
    body.className = 'ss-aiinfo__text' + (tone ? ' ' + tone : '');
    body.textContent = text;
    meta.textContent = note;
    setButtons(retry ? [t('common.close'), t('common.retry')] : [t('common.close')], retry ? [close, ask] : [close]);
  }

  function ask(): void {
    if (!alive || running) { return; }
    const ai = d.ai;
    if (!ai) { show(t('aiinfo.off'), '', 'ss-muted', false); return; }
    if (!cleanGuideText(p.title, 200)) { show(t('aiinfo.none'), '', 'ss-muted', false); return; }
    const r = aiInfoRequest(p, uiLanguage(t));
    running = true;
    show(t('aiinfo.thinking'), '', 'ss-muted', false);
    ai.manager.runTask(r.task, r.req, { cache: AI_INFO_CACHE, ttlMs: AI_INFO_TTL_MS }).then(function (res) {
      running = false;
      if (!alive) { return; }
      if (res.ok) {
        const desc = ai.registry.descriptor(res.provider);
        const by = t('aiinfo.by', { provider: desc ? desc.name : res.provider, model: res.model });
        show(res.text.replace(/^\s+|\s+$/g, ''), (r.task === 'epg.enrich' ? t('aiinfo.guess') : t('aiinfo.summary')) + ' ' + by, '', false);
      } else if (SETUP.indexOf(res.code) >= 0) {
        show(t('aiinfo.off'), '', 'ss-muted', false);
      } else {
        show(t('ai.err.' + res.code), '', 'ss-tone--error', true);
      }
    }, function () {
      running = false;
      if (alive) { show(t('ai.err.unknown'), '', 'ss-tone--error', true); }
    });
  }

  return {
    mount: function (layer: HostLayer) {
      body = h(d.doc, 'div', { className: 'ss-aiinfo__text ss-muted' });
      meta = h(d.doc, 'div', { className: 'ss-aiinfo__meta ss-muted' });
      buttonBox = h(d.doc, 'div', { className: 'ss-dialog__buttons' });
      const when = p.start && p.end ? clock(p.start) + ' – ' + clock(p.end) : '';
      (layer.element as HTMLElement).appendChild(h(d.doc, 'div', { className: 'ss-dialog ss-dialog--aiinfo' }, [
        h(d.doc, 'div', { className: 'ss-dialog__title', text: t('aiinfo.button') }),
        h(d.doc, 'div', { className: 'ss-aiinfo__prog', text: p.title }),
        h(d.doc, 'div', { className: 'ss-aiinfo__when ss-muted', text: p.channel + (when ? ' · ' + when : '') }),
        body, meta, buttonBox
      ]));
      ask();
    },
    onShow: function () { /* static */ },
    onHide: function () { /* static */ },
    onKey: function (e: RemoteKeyEvent) {
      if (e.key === 'left' || e.key === 'right') {
        focus.move(e.key);
      } else if (e.key === 'ok') {
        focus.select();
      }
      return true; // modal
    },
    onBack: function () { return false; }, // the router closes the overlay
    destroy: function () { alive = false; }
  };
}
