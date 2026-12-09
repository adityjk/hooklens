# Hooklens

A webhook inspector that treats incoming events like a real delivery pipeline: **verify the signature, store the event once, retry it with backoff, and show you exactly what happened.**

Built with Next.js (App Router), TypeScript, PostgreSQL and no UI framework.

```
sender ──► POST /api/ingest/:slug ──► verify HMAC ──► dedupe by idempotency key
                                          │
                                          ▼
                                   events (postgres)
                                          │
                              worker: for update skip locked
                                          │
                                          ▼
                                    POST target_url
                                 success ──► delivered
                                 failure ──► retry 5s→1h, then dead
```

## Why it exists

Most webhook demo apps stop at "print the JSON". The parts that break in production are the boring ones: a replayed request, a sender that retries the same event three times, a downstream that is down for ten minutes, a signature that must be compared in constant time. Hooklens is a small, readable implementation of those parts, with tests.

## Quick start

```bash
cp .env.example .env
npm ci

docker compose up -d db   # or: npm run db:dev  (embedded Postgres, no Docker daemon)
npm run db:migrate
npm run db:seed           # optional demo endpoint
npm run dev               # http://localhost:3000
```

Create an endpoint in the UI, then send it something:

```bash
BODY='{"id":"evt_1","amount":4200}'
TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "whsec_demo_secret" -hex | sed 's/^.*= //')
curl -i -X POST http://localhost:3000/api/ingest/payments-demo \
  -H "content-type: application/json" \
  -H "x-hooklens-signature: t=$TS,v1=$SIG" \
  -d "$BODY"
```

Send the same body twice: the second call returns `200 { "duplicate": true }` and no second row.

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/ingest/:slug` | Ingest one event. `202` created, `200` duplicate, `401` bad signature, `404` unknown/inactive endpoint, `413` over 1 MB |
| `GET` | `/api/endpoints` | List endpoints with event and pending counts |
| `POST` | `/api/endpoints` | Create an endpoint (`name`, `slug`, optional `secret`, `targetUrl`) |
| `GET` | `/api/endpoints/:id/events?limit=50` | Recent events for one endpoint |
| `POST` | `/api/worker/run` | Deliver due retries. Requires `Authorization: Bearer $WORKER_TOKEN` |

Signature header format is Stripe-style: `t=<unix seconds>,v1=<hex hmac-sha256 of "t.body">`. Anything older than 300 seconds is rejected as a replay.

## Design decisions

- **Dedupe key is explicit.** A sender's `x-idempotency-key` wins; otherwise the SHA-256 of the raw body is used. The unique index `(endpoint_id, dedupe_key)` is the actual guarantee, not application logic, so concurrent retries still collapse.
- **Retries use `for update skip locked`.** Two workers can run side by side without double-sending. Backoff is 5s, 30s, 2m, 10m, 1h with ±20% jitter.
- **Raw body, not parsed JSON.** Verification must hash the bytes the sender signed, so the handler reads text first and stores it verbatim.
- **No ORM.** One schema file, plain SQL, a 40-line migration runner. The queries are the documentation.
- **Failed deliveries are not deleted.** They become `dead` with their attempt history, which is the only way to debug a webhook that "sometimes doesn't arrive".

## Tests and the local gate

```bash
npm test        # unit: signature, backoff; integration: dedupe (needs DATABASE_URL)
npm run ci      # the whole gate, exactly what must pass before a push
```

`npm run ci` boots an embedded Postgres if nothing is listening on `:5439`, migrates, then runs
lint → `tsc --noEmit` → tests → production build, and exits non-zero on the first failure.
`.githooks/pre-push` calls it, so a red tree cannot be pushed; `npm install` wires the hook up via
`core.hooksPath`. No hosted CI: the gate lives next to the code and costs nothing.

## Known limits

- Management routes are unauthenticated: this is a single-user local tool, not a multi-tenant SaaS. Auth and per-user endpoints are the next real step.
- One worker loop, triggered by HTTP. A production version would move it to a queue with a scheduler.
- No custom outbound headers or payload transformation yet.

## Roadmap

- [ ] Test the retry worker: a non-2xx marks the attempt as failed, the fifth attempt dead-letters, and two workers never deliver the same event (mutation testing on 2026-12-09 showed these survive today)
- [ ] Test the ingest route over HTTP: bad signature returns 401, replay returns 200 with `duplicate: true`, oversized body returns 413 (the route logic is currently only proven by hand)
- [ ] Sessions + per-user endpoints
- [ ] Replay a stored event by hand
- [ ] Response body capture (currently only status code and timing)
- [ ] Scheduled worker via `pg_cron` or a container sidecar

## License

MIT
