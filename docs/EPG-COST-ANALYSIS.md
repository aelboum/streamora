# EPG Cost Analysis (EliteStream EPG Cloud, Phase 1)

Date: 2026-11-28. Linked from EPG-CLOUD-FEASIBILITY-REPORT.md. Target: €0 per month.
[V] = verified on official documentation this session; [I] = inference/estimate; [U] = not
verified this session.

## 1. Free quotas used

| Service | Free quota | Source |
|---|---|---|
| Workers | 100,000 requests/day; 10 ms CPU per request and per Cron run; 128 MB; 50 subrequests | [V] developers.cloudflare.com/workers/platform/limits/ |
| R2 (Standard) | 10 GB-month; 1 M Class A/month; 10 M Class B/month; egress free | [V] developers.cloudflare.com/r2/pricing/ |
| R2 activation | "complete the checkout flow to add an R2 subscription" (card requirement not stated) | [V] developers.cloudflare.com/r2/get-started/ |
| KV | 100k reads/day, 1,000 writes/day, 1 GB, 25 MiB per value | [V] developers.cloudflare.com/kv/platform/limits/ |
| D1 | 5 GB, 5 M rows read/day, 100k rows written/day | [V] developers.cloudflare.com/d1/platform/limits/ |
| Workers AI | 10,000 neurons/day, hard stop on Free | [V] developers.cloudflare.com/workers-ai/platform/pricing/ |
| GitHub Actions | public repo free; private repo 2,000 min/month (GitHub Free) | [U] verify before Phase 3 |

## 2. Estimated usage (one daily build)

Assumption [I]: about 4,000–6,000 guide channels across the priority countries plus the Arabic
region (country files hold 159–792 channels each; AE1 912).

| Item | Calculation [I] | Per month | Free quota | Margin |
|---|---|---|---|---|
| Per-channel files written | 6,000 files × 30 days | 180,000 Class A | 1,000,000 | 5× |
| Directories, XMLTV, manifest | about 40 files × 30 | 1,200 Class A | — | — |
| Storage | 6,000 × 15 KB + 50 MB XMLTV + 7 builds kept | about 0.7–1 GB | 10 GB | 10× |
| Downloads per installation | about 600 channel files + 2 directories per day | 18,000 requests/month | — | — |
| Class B reads without CDN cache | 10 M / 18,000 | — | ≈ 550 installations | — |
| Class B reads with CDN cache [I] | most requests served from cache (same files for everyone) | far fewer | — | thousands of installs [I] |
| Egress | free on R2 | €0 | — | — |
| GitHub Actions | about 15 min/day | about 450 min | 2,000 (private) [U] | 4× |
| Workers AI | categorisation/translation ≤ 8,000 neurons/day | — | 10,000/day | capped |

**Estimated monthly operating cost: €0**, under these assumptions.

## 3. What could eventually cost money (not hidden)

1. **R2 activation** may require a payment method on file even for free usage [V: checkout
   required; card not stated]. Usage beyond the free tier is then billed.
2. **Many installations without cache hits** would exceed 10 M Class B reads/month (≈ 550 installs
   if nothing is cached) [I]. Mitigation: long CDN cache times, per-country bundles.
3. **GitHub Actions** on a private repository beyond the free minutes [U]; a public repository
   avoids that but publishes the code (not the data or any secret).
4. **Workers Paid** ($5/month) would be needed only if parsing had to run in Cloudflare; this
   architecture avoids it.
5. **Workers AI** on a Paid plan bills beyond 10,000 neurons/day automatically [V]; on Free it
   simply stops.

## 4. Free alternatives if a component turns out not to be free
- No R2: GitHub Pages / raw files behind Cloudflare (proxied DNS) for the same static JSON [I].
- No GitHub Actions: the user's PC as a Windows scheduled task (free, but only when the PC is on).
