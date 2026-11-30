# EPG AI Strategy (EliteStream EPG Cloud, Phase 1)

Date: 2026-11-28. Linked from EPG-CLOUD-FEASIBILITY-REPORT.md. [V] = verified on the provider's
official page this session; [I] = inference.

## 1. Principles
- Deterministic code first (normalisation, alias tables, exact/structured matching, parsers).
- AI only for what code cannot decide; it never invents schedules, times, descriptions or channel
  identities. AI output is a **suggestion** that is validated (and for matching: reviewed) before
  it is published.
- Provider-independent interface, quotas, caching, retry limits, logging; **no paid API**.
- Kept separate from the TV app's AI layer (same design idea, own code).

## 2. Free providers

| Provider | Free quota | EU/NL use | Training on data | Verdict |
|---|---|---|---|---|
| Cloudflare Workers AI | [V] 10,000 neurons/day, hard stop on Free; llama-3.1-8b-fp8-fast 4,119 / 34,868 neurons per M in/out tokens; llama-3.2-3b 4,625 / 30,475; m2m100-1.2b 31,050 | [V] no regional limit stated | [I] Cloudflare states it does not train on customer data (not re-checked) | **Usable**: about 3,000 short calls/day [I] |
| Google Gemini API free tier | [V] exists; per-model numbers only shown in AI Studio | [V] Terms: only Paid Services may be used when making API clients available to users in the EEA/CH/UK | [V] outside EEA free data may be used to improve products | **Not for anything EU users receive**; at most a private batch helper after legal check |
| Groq | [V] free plan exists; numbers not readable this session | [I] no restriction found | [V] no training per its agreement | possible burst fallback; confirm limits |
| Mistral La Plateforme | [V] no free API access | — | — | not usable |
| OpenRouter `:free` | [V] 20 RPM, 50 req/day (< $10 credit) | [I] | depends on model | minor fallback only, free models only |
| Hugging Face Inference | [V] no free monthly credits | — | — | not usable |
| Local (Ollama / llama.cpp, CPU) | [I] unlimited, €0; 3B ≈ 15–30 tok/s, 8B ≈ 5–12 tok/s | local | none | **primary for batch matching** |

## 3. Task mapping

| Task | Method | AI? |
|---|---|---|
| A/B Channel identification & difficult matching | deterministic matching; leftovers → local model proposes candidates with reasons → review queue (GitHub PR to the alias table) | local model, offline |
| C Schedule extraction help | parsers are code; AI only helps write/repair a parser (see self-healing) | local model / Workers AI, reviewed |
| D Programme categorisation | XMLTV `<category>` first; missing ones: Workers AI on title+description, cached by title | Workers AI, small daily budget |
| E Description translation | only on demand per programme (the TV app already offers AI info); centrally optional, cached, Workers AI m2m100 within budget | optional |
| F Anomaly detection | rules (counts, gaps, overlaps, timezone shifts) | no AI needed |
| G/H Scraper failure diagnosis, structure change | structural diff → AI explains & proposes a patch → tests → human merge | yes, reviewed |

## 4. Controls
- Daily budget per provider (e.g. Workers AI 8,000 of 10,000 neurons), per-task caps, cache by
  input hash (same title → same category), max 2 retries, provider fallback order:
  local → Workers AI → Groq (free) → stop.
- Every AI result logged with provider, model, input hash, output, validation verdict.
- No AI-generated code is executed automatically; parser patches go through tests and review.
- Gemini free tier is not used for anything that reaches EU users.
