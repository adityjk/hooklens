# Journal

One entry per working session. What changed, why, and what is still risky.

## 2026-12-09 — day 0

- Scaffolded Hooklens: Next.js 16 App Router + TypeScript + Postgres, no ORM.
- Ingest route verifies Stripe-style HMAC (`t=...,v1=...`, 300s replay window) before storing, stores the raw body so verification hashes the signed bytes.
- Dedupe via a unique `(endpoint_id, dedupe_key)` index; sender key wins, body SHA-256 otherwise. Replays return the original event id with `duplicate: true`.
- Retry worker claims due events with `for update skip locked`, backs off 5s → 1h with ±20% jitter, buries events after 5 attempts.
- Verified end to end by hand: bad signature 401, fresh ingest 202, replay 200, two failing deliveries recorded as retries, third delivered.
- Local DB without Docker: `npm run db:dev` boots an embedded Postgres on 5439 (the machine has no Docker daemon).
- Gate: lint, `tsc --noEmit`, 9 tests (2 integration against real Postgres), production build — all green.
- Risk: management routes are unauthenticated; CI workflow is written but not yet pushed because the `gh` token lacks the `workflow` scope.
