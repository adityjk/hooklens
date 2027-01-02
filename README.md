# Hooklens

A webhook inspector that treats incoming events like a real delivery pipeline: **verify the signature, store the event once, retry it with backoff, and show you exactly what happened.**

Built with Next.js (App Router), TypeScript, PostgreSQL and no UI framework.

```
sender ──► POST /api/ingest/:slug ──► verify HMAC ──► dedupe by idempotency key
                                          │
                                          ▼
                                   events (postgres)
                                          │
                        worker: claim rows (skip locked + lease)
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
WORKER_INTERVAL_MS=5000 npm run dev   # http://localhost:3000, retries deliver themselves
```

`WORKER_TOKEN` (below) still guards the manual route; `WORKER_INTERVAL_MS` is what makes the pipeline
run on its own. With the default (`0`) nothing is delivered unless you call `POST /api/worker/run`.

Set `ADMIN_PASSWORD` to put the dashboard and the management API behind a login (`/login`, signed
HttpOnly cookie, 8 hours). Unset — the default — leaves everything open, which is what the tests and
the gate rely on. `/api/ingest/:slug` and the bearer-token worker route never ask for it.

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
| `POST` | `/api/ingest/:slug` | Ingest one event. `202` created, `200` duplicate, `400` body is not UTF-8 text or carries a NUL byte, `401` bad signature, `404` unknown/inactive endpoint, `413` over 1 MB |
| `GET` | `/api/endpoints` | List endpoints with event and pending counts |
| `POST` | `/api/endpoints` | Create an endpoint (`name` trimmed, blank refused with `400`; `slug` trimmed and lowercased like the create form, optional `secret`, `targetUrl`, `headers` object); a NUL byte in `name`, `secret` or `targetUrl` is a `400`; `409` when the slug is already taken |
| `PUT` | `/api/endpoints/:id` | Replace `targetUrl`, `headers` and `active` (full replace; `null` target = inspect only, `active: false` pauses). Optional `secret` rotates the signing secret, `null` clears it, omitted keeps it; the previous secret keeps verifying for 24 hours. A NUL byte in `targetUrl` or `secret` is a `400` |
| `GET` | `/api/endpoints/:id/events?limit=50&status=dead` | Recent events for one endpoint, each with `last_attempt` and the full `attempts_history` ordered by attempt number; optional `status` (`pending`, `delivered`, `dead`), `400` on anything else. `limit` is clamped to 1–200 (fractional values round down). `format=csv` returns the same rows as a CSV download (metadata columns only, quoted cells), and `format=csv&rows=attempts` returns one row per attempt (`event_id, attempt_no, attempted_at, status_code, duration_ms, error, response_body`) for the same filtered events |
| `POST` | `/api/events/:id/replay` | Queue the stored payload again as a new event (`201`), `404` when the id is unknown |
| `POST` | `/api/worker/run` | Deliver due retries. Requires `Authorization: Bearer $WORKER_TOKEN` |

Every route above except ingest and the worker takes an `ADMIN_PASSWORD` session cookie when one is
configured; without it they answer `401` (`{ "error": "unauthorized" }`). An endpoint or event id in
the path that is not a UUID is simply unknown: `404`, never a `500`.

Signature header format is Stripe-style: `t=<unix seconds>,v1=<hex hmac-sha256 of "t.body">`. Anything older than 300 seconds is rejected as a replay.

## Design decisions

- **Dedupe key is explicit.** A sender's `x-idempotency-key` wins; otherwise the SHA-256 of the raw body is used. The unique index `(endpoint_id, dedupe_key)` is the actual guarantee, not application logic, so concurrent retries still collapse.
- **Retries claim with `for update skip locked` plus a lease.** Row locks only live for the claiming transaction, so the claim also pushes `next_attempt_at` two minutes out; without that lease a second worker re-reads the same row and sends it twice (a test caught exactly this). Backoff is 5s, 30s, 2m, 10m, 1h with ±20% jitter.
- **Raw body, not parsed JSON.** Verification must hash the bytes the sender signed, so the handler reads the bytes first and stores them verbatim. The bytes are decoded strictly: a body that is not UTF-8 text, or that carries a NUL byte Postgres `text` cannot hold, is refused with `400` — a lenient decode would store replacement characters and break the payload's own hash and the sender's signature (or hand Postgres a throw and answer `500`).
- **No ORM.** One schema file, plain SQL, a 40-line migration runner. The queries are the documentation.
- **The 1 MB ingest cap is enforced while reading, not after.** `request.text()` buffered a whole
  upload before the size check, so one anonymous 500 MB POST cost 500 MB of memory. A declared
  `content-length` over 1 MB is now refused before reading anything, and a chunked body is read up
  to the cap and cancelled there. The route is public, so the cap is the only thing between it and
  a sender's payload size.
- **The reply cap is enforced while reading, not after.** The worker reads the receiver's stream up to 2 KB and then cancels it; buffering the whole reply first would let one large or endless response stall the worker and hold it in memory.
- **The worker can drive itself, off by default.** `src/instrumentation.ts` starts one `setInterval`
  inside the Node server when `WORKER_INTERVAL_MS` is set (Next calls `register()` once per server
  process). It skips a tick while the previous one is still running, so a slow receiver cannot stack
  loops; the claim lease already makes overlapping workers safe. Default off means tests, builds and
  `npm run ci` deliver nothing.
- **Outbound headers belong to the endpoint, not the sender.** Each delivery sends the sender's
  request headers plus the endpoint's own `outbound_headers`, endpoint first in the merge, so an
  `Authorization` or `X-Api-Key` the receiver needs survives every retry. Names and values are
  validated before they reach `fetch` (a bad header would otherwise look like a dead receiver), and
  the headers `fetch` sets itself — `host`, `content-length`, `connection`, `transfer-encoding`,
  `expect` — are dropped. A chunked upload arrives carrying `transfer-encoding: chunked`, which
  undici refuses, so before the sender's headers got the same filter every such event failed with
  `fetch failed` and looked like a dead receiver.
- **Secret rotation has a 24-hour grace window.** A new secret moves the old one into
  `previous_secret` with an expiry, and ingest tries it only while that expiry is in the future.
  One slot only: rotating twice in a day retires the first secret immediately, which is enough for
  a sender to switch over without keeping a history of secrets around.
- **Redirects are not followed.** `fetch` turns a `301`/`302`/`303` on a POST into a body-less `GET`
  that the receiver still answers `200`, so the event was marked `delivered` without the payload ever
  arriving. Delivery now passes `redirect: "manual"`: a `3xx` is stored as a failed attempt with its
  status code and retried with backoff like any other non-2xx.
- **CSV cells that look like a formula are quoted with a leading `'`.** The reply stored on an
  attempt can echo whatever the sender posted, and a cell starting with `=`, `+`, `-` or `@` is a
  formula when the export is opened in a spreadsheet. Every cell is still wrapped in `"` with inner
  quotes doubled; the extra `'` is the only change to what a spreadsheet sees.
- **Failed deliveries are not deleted.** They become `dead` with their attempt history, which is the only way to debug a webhook that "sometimes doesn't arrive".
- **The receiver's reply is stored, capped at 2 KB.** Status code alone does not explain a `400`: the body does. The cap keeps a receiver returning a 5 MB error page from bloating the table.
- **Sessions are one signed cookie, not a session table.** `ADMIN_PASSWORD` is the HMAC key for
  `expiry.signature`; `crypto.subtle.verify` compares in constant time and the expiry is part of what
  was signed, so a stolen cookie dies on its own and a password change invalidates every session. No
  rows, no cleanup job, no dependency. Unset password = no login, which keeps the gate offline.

## Tests and the local gate

```bash
npm test        # 80 tests, 18 files (needs DATABASE_URL for the integration ones)
npm run ci      # the whole gate, exactly what must pass before a push
```

Coverage is behavioural, not line-count theatre: signature verification and its replay window, the
backoff curve and its jitter bounds, dedupe at the SQL unique index, the retry worker (failure,
success, dead-letter, two workers on one event), and the ingest route called over HTTP (404/401/202/
200-duplicate/413, idempotency key beating the body hash, a chunked upload cancelled at the 1 MB cap
after ~16 reads instead of being buffered whole), plus the scheduler guard (off unless
`WORKER_INTERVAL_MS` is a positive number), the outbound-header validator (reserved names and CRLF or NUL
values dropped, the 20-header cap) and the endpoint-over-sender header merge, the login cookie
(expiry, forged signature, missing password, and the proxy's 401/redirect/allow branches), and the
endpoint edit route (a full replace keeps name/slug/secret, an `ftp:` target is refused without
changing the row, and a paused endpoint 404s senders while its due event stays unclaimed), and secret
rotation (the new secret 202s, the old one still verifies inside the 24-hour grace and 401s once it
has expired, a non-string secret is refused, `null` clears it), and the event status filter (the list
and the API return only the requested status, an unknown status is a 400, the CSV export quotes
cells and keeps the filter, and `rows=attempts` emits one row per attempt for the filtered events),
and a non-UUID path id (an unknown `404` from the events, update and replay routes instead of a
Postgres uuid error), and a duplicate slug on create (one `201`, then `409` with no second row;
the form redirects back with `slug-taken`) and a blank name on create (400 and no row, instead of the
check constraint coming back as a 500), and a redirecting receiver (a `302` fails the attempt
instead of the payload being re-sent as a body-less `GET`), and the create form (a non-http target
URL redirects back with `bad-target` and stores no row, an http one is stored),
and the worker route's bearer token (503 with no `WORKER_TOKEN`, 401 for a missing, wrong or
extra-token guess, 200 for the right one — compared with `timingSafeEqual`, like the signature and
the login password), and a chunked sender (an event whose stored headers carry `transfer-encoding`
and `expect` is delivered instead of failing every attempt with `fetch failed`, and its
`x-idempotency-key` still arrives), and the CSV export's formula guard (a reply and an error starting
with `=` or `+` leave with a leading `'`), and a body that is not storable text (invalid UTF-8 bytes and a
signed NUL byte each answer `400` and store no row), and the endpoint write paths (a NUL byte in
`name`, `secret` or `targetUrl` answers `400` with no row created or changed, and a NUL header value
is dropped like the other fetch-refused values).
Each of the ten mutations used to check
this suite — removing the replay window, forcing `delivered` on failure, dropping the claim lease,
and so on — makes at least one test fail.

`npm run ci` boots an embedded Postgres if nothing is listening on `:5439`, migrates, then runs
lint → `tsc --noEmit` → tests → production build, and exits non-zero on the first failure.
`.githooks/pre-push` calls it, so a red tree cannot be pushed; `npm install` wires the hook up via
`core.hooksPath`. No hosted CI: the gate lives next to the code and costs nothing.

## Known limits

- Auth is one shared password (`ADMIN_PASSWORD`) and a stateless cookie: no accounts, no roles, and
  no per-user endpoints. Anything that holds the cookie sees every endpoint. Unset password = open.
  A real identity model is the next step.
- One worker loop, in-process. The interval is a `setInterval` inside the web server, not a queue or
  `pg_cron`: two instances both tick (safe — the claim lease keeps one delivery per event) but nothing
  schedules ticks across restarts, and a busy web server shares the process with deliveries. A real
  queue with a scheduler is the next step.
- Extra headers, the target URL, the signing secret and the pause flag are editable from the endpoint
  page (one `PUT`, full replace): name and slug are fixed at creation, but the secret can be rotated
  without losing the event history (the previous secret keeps verifying for 24 hours, one rotation
  back). A paused endpoint answers senders with `404` and its pending
  retries wait until it is resumed — the worker's claim already filters on `endpoints.active`. There
  is no payload transformation: the stored body is forwarded verbatim. A target URL that only
  redirects (`http://` → `https://`, say) is never followed — the `3xx` fails the attempt, so point the
  endpoint at the final URL.
- The sender's own request headers are still forwarded (`x-idempotency-key`, `user-agent` and all),
  minus the ones `fetch` refuses to send; only the ones you set on the endpoint override them.
- The event page and API can filter events by status (all / pending / delivered / dead), and the
  endpoint page links an `export csv` download (event metadata only: no body, no per-attempt rows)
  and an `export attempts csv` download (one row per attempt: status code, duration, error and the
  stored reply, still capped at 2 KB per attempt). Both carry the current status filter and the
  API's limit rules (default 50, max 200 events); attempt history is still rendered whole, with no
  per-attempt filter.

## Roadmap

- [x] Custom outbound headers per endpoint
- [ ] Per-user endpoints (accounts, scoped queries)
- [x] Sessions (password login, signed `HttpOnly` cookie)
- [x] Response body capture (latest reply per event, capped at 2 KB)
- [x] Scheduled worker (in-process interval, `WORKER_INTERVAL_MS`)
- [x] Edit an endpoint (target URL, headers, pause)
- [x] Rotate the signing secret without recreating the endpoint

## License

MIT
