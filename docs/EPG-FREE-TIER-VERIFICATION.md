# EPG Cloud — Free-tier Verification (Cloudflare Free, GitHub Free)

Date: 2026-11-28. Official documentation only; quotes verbatim. [inf] = inference.

## 1. GitHub Actions (Free plan)

| Item | Limit | URL |
|---|---|---|
| Private repos | "2,000 CI/CD minutes/month" (shown as $12/month included compute) | github.com/pricing; docs.github.com/en/billing/concepts/product-billing/github-actions |
| Public repos | "Free for public repositories" | same |
| Over the limit | "If your account does not have a valid payment method on file, usage is blocked" | billing page |
| Schedule | shortest "once every 5 minutes"; runs may be "delayed during periods of high loads"; "some queued jobs may be dropped" | docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows |
| Public-repo inactivity | "scheduled workflows are automatically disabled when no repository activity has occurred in 60 days" | same |
| Job time | "up to 6 hours of execution time" | docs.github.com/en/actions/reference/limits |
| Runner (private repo) | 2 CPU, 8 GB RAM, 14 GB SSD | docs.github.com/en/actions/reference/runners/github-hosted-runners |
| Secrets | Libsodium sealed boxes; log redaction "not guaranteed" if transformed | docs.github.com/en/actions/concepts/security/secrets |

**Terms (decisive):** "If using GitHub-hosted runners, any other activity unrelated to the
production, testing, deployment, or publication of the software project associated with the
repository where GitHub Actions are used" is listed among what Actions "should not be used for";
also "don't use Actions as a content delivery network or as part of a serverless application"
(docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features).

[inf] A daily job that collects third-party TV schedules is not clearly "production, testing,
deployment, or publication" of the software. **GitHub-hosted runners are therefore not
recommended for the collector.** The "unrelated activity" clause applies to GitHub-hosted runners
only; a self-hosted runner on the owner's PC, or a plain Windows scheduled task, avoids it.

## 2. Cloudflare (Free plan)

| Item | Limit | URL |
|---|---|---|
| Workers requests | "daily request limit of 100,000 requests, resetting at midnight UTC"; over it: error 1027 / 429 (no billing) | developers.cloudflare.com/workers/platform/limits/ |
| Workers CPU | 10 ms per request and per Cron run; waiting on I/O does not count | same |
| Subrequests / memory | 50 per invocation / 128 MB | same |
| Cron Triggers | 5 per account | same |
| Static assets | "Requests to static assets are free and unlimited", served "without invoking Worker code"; with `run_worker_first` they count as Worker requests | developers.cloudflare.com/workers/static-assets/billing-and-limitations/ |
| Static asset caps | 20,000 files per Worker version, 25 MiB per file | limits page |
| Pages Free | 500 builds/month, 20,000 files, 25 MiB per file | developers.cloudflare.com/pages/platform/limits/ |
| R2 | 10 GB-month, 1 M Class A, 10 M Class B/month, free egress | developers.cloudflare.com/r2/pricing/ |
| R2 activation | "Complete the checkout flow to add an R2 subscription" — card requirement **not stated** | developers.cloudflare.com/r2/get-started/ |
| R2 privacy | "By default, buckets are never publicly accessible"; binding `get()` returns a stream | developers.cloudflare.com/r2/buckets/public-buckets/; …/r2/api/workers/workers-api-reference/ |
| Zero Trust Free | $0, 50 users; Access service tokens for non-browser clients (headers `CF-Access-Client-Id/Secret`) | cloudflare.com/plans; developers.cloudflare.com/cloudflare-one/identity/service-tokens/ |

## 3. Fit for the private service

| Need | Estimate [inf] | Fits? |
|---|---|---|
| Daily processing 10–20 min | on the owner's PC | yes, €0, no terms issue |
| About 6,000 guide files + directories, rewritten daily | Worker static assets (20,000-file cap) **or** R2 (180k Class A/month of 1 M) | yes |
| Private delivery to a few TVs | Worker with `run_worker_first` + token check: about 600–800 requests per TV per day → 100k/day allows 100+ TVs | yes |
| Worker CPU per file | auth check + pass-through, mostly I/O | yes [inf] |

**Recommended platform (changes the spec's first draft):**
1. **Collector:** Node job on the owner's Windows PC (Task Scheduler, daily), or a self-hosted GitHub
   runner on that PC. Not GitHub-hosted runners.
2. **Storage + delivery:** one Cloudflare Worker with static assets (deployed daily by the PC job with
   `wrangler deploy`, telemetry off), `run_worker_first: true`, token check in the Worker.
   **No R2 needed** → avoids the R2 checkout/card question. R2 stays a fallback if the files outgrow
   20,000 or 25 MiB each.
3. Daily deploys: about 30 per month, far below limits; a failed deploy leaves the previous version live.

What could cost money: nothing on Workers Free (it blocks instead of billing); R2 only if chosen
and only if a card is required; GitHub only with a card on file. The PC's electricity is the only
real cost.
