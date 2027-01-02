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

## 2026-12-09 — day 0, second pass (mutation testing)

- Ran mutation testing on the suite: 7 mutations, 4 caught (replay window, always-valid signature, backoff numbers, dedupe key), 3 survived — the retry worker and the ingest route had no tests at all.
- Added `tests/worker.integration.test.ts`: failed delivery stays pending with an attempt row, success clears the schedule, the last attempt dead-letters, and two concurrent workers deliver once.
- That concurrency test found a real bug: `for update skip locked` held the lock only for the claim transaction, so both workers claimed the same event and sent it twice. Fixed with a two-minute claim lease written in the same transaction.
- Added `tests/ingest-route.integration.test.ts`: 404, 401 (bad and stale signature, nothing stored), 202, 200 duplicate, sender idempotency key beating the body hash, 413 over 1 MB.
- Re-ran mutation testing: 10/10 mutations now caught. Suite is 19 tests in 5 files.
- Code metrics for the record: 653 source lines, 13 files, max cyclomatic 9, max nesting 3, 0 duplicate blocks, no `any`/`ts-ignore`/`eslint-disable`.

## 2026-12-10 — response body capture

- Delivery attempts now store the downstream reply text (first 2 KB, success or failure) in `attempts.response_body` via `migrations/003_attempt_response_body.sql`.
- `listEvents()` returns `last_attempt` per event, so the endpoint page and `GET /api/endpoints/:id/events` show the latest reply beside the payload.
- Why: a status code alone does not explain a 400 from the receiver; the reply body is what makes a failing hook debuggable.
- Tests: 23 in 6 files. New assertions cover the reply stored on a 503, the reply readable through `listEvents`, and a 3000-character reply cut to 2048.
- Risk: only the latest attempt is rendered — older attempts stay in the table without a UI. Replies are stored as text, so a non-UTF8 reply shows replacement characters.
- Gate: `npm run ci` green (migrate, lint, tsc, tests, build). Merged as #2.

## 2026-12-10 — response body capture, then the bug behind it

- Split delivery debugging into one PR: `attempts.response_body` (migration 003), captured per attempt, 2 KB cap, shown in the event timeline as the latest reply.
- Adversarial review then found the cap was cosmetic: `deliver()` buffered the whole reply with `response.text()` and sliced afterwards, so a 5 MB streaming receiver was pulled 5,000,192 bytes to store 2,048.
- Fixed in its own PR by reading through `response.body.getReader()` until the cap and cancelling the rest; a broken stream keeps whatever arrived.
- Tests: 26 total now. New coverage proves the cap mid-stream, an empty body, a stream that errors, and the copy semantics of a manual replay.
- Process note: three PRs merged today (#2 feature, #3 journal, #4 fix), each with a green local gate before merge.

## 2026-12-11 — full attempt history

- `listEvents()` now returns `attempts_history`, every attempt for an event ordered by `attempt_no`, and the event page renders the sequence instead of one reply.
- Why: attempt 1 failing with a 503 body and attempt 2 succeeding is the whole story of a flaky receiver. Showing only the last 200 hid it, even though the rows were already in `attempts`.
- One subquery, no schema change, no new dependency. `last_attempt` stays for API callers that already read it.
- Tests: 27 in 7 files. New case seeds an event, fails it, makes it due, delivers it, then asserts the history is `[[1, 503, "down"], [2, 200, "{}"]]`.
- Risk: no filter or export per attempt yet, and the page renders every attempt for up to 100 events, so a very noisy endpoint makes a long page.
- Gate: `npm run ci` green. Merged as #6.


## 2026-12-11 — the worker drives itself

- `src/instrumentation.ts` starts one `setInterval` inside the Node server when `WORKER_INTERVAL_MS` is set, so a retry finally happens without a second terminal POSTing `/api/worker/run`. Off by default: tests, builds and the gate deliver nothing.
- Why not `pg_cron` or a sidecar, as the roadmap said: both add a thing to install or supervise, and the claim lease already keeps two loops from double-delivering. One file, no dependency, no migration.
- A tick is skipped while the previous one is still running (a receiver that ignores the 10s timeout would otherwise stack loops); the timer is `unref()`d so it never keeps the process alive on its own.
- Tests: 29 in 8 files. The new one is the on/off guard — 0, unset, negative and garbage all mean off.
- Verified by hand, not just by the test: `next start` with `WORKER_INTERVAL_MS=1000`, one signed ingest → 202, four seconds later `delivered` at attempt 1 with the 200 reply stored, and no worker log at all when the var is absent.
- Risk: the scheduler lives in the web process. Nothing ticks across a restart, and a CPU-heavy server delays deliveries. A queue with a scheduler is still the honest next step. Merged as #8.

## 2026-12-12 — password login (sessions)

- `ADMIN_PASSWORD` now guards the dashboard and the management API: `/login` sets `expiry.hmac` (HMAC-SHA256 over the expiry, keyed by the password, 8h, HttpOnly, SameSite=Lax, Secure in production) and `src/proxy.ts` redirects pages or returns `401` for `/api/*`.
- Why no session table: the expiry is inside what gets signed, so nothing is stored and no cleanup job exists, and changing the password invalidates every session. Web Crypto instead of `node:crypto` in the lib so the proxy can use the same verify; the login compare hashes both sides then uses `timingSafeEqual`.
- Ingest stays public and `/api/worker/run` keeps its bearer token — a sender cannot log in, and the manual worker call is scripted.
- Tests: 37 in 9 files, 8 new (round-trip, expired-but-genuine, foreign signature, edited expiry, malformed, no-password passthrough, proxy 401/307/pass).
- Verified by hand: `next start` + `ADMIN_PASSWORD` → `/` 307 to `/login`, `/api/endpoints` 401, `/api/ingest/nope` still 404; in a browser, wrong password lands on `/login?error=1`, the right one on the dashboard, sign out returns to `/login`.
- Risk: one shared password, no accounts — per-user endpoints remain the open roadmap item. Gate: `npm run ci` green. Merged as #10.

## 2026-12-13 — custom outbound headers

- Endpoints now store `outbound_headers` (migration 004, `jsonb default '{}'`) and every delivery sends the sender's request headers merged with them, endpoint winning. Set at creation from a `Name: value` textarea or a `headers` object on `POST /api/endpoints`.
- Why: the only unchecked roadmap item left is per-user accounts — a real identity model (accounts, hashed passwords, an owner column on every query, session format change), which is a multi-session program, not a daily diff. Custom outbound headers was the honest small item from Known limits, and without it Hooklens can only deliver to receivers that accept an unsigned forward of the sender's headers.
- Validation lives in `src/lib/outbound.ts` before anything reaches `fetch`: bad names, CRLF values, the fetch-controlled headers and a 20-header cap are dropped. A rejected header would otherwise surface as a delivery error and read like a dead receiver.
- Tests: 43 in 10 files — 5 unit cases on the validator/parser, one worker integration case proving the endpoint's `x-api-key` beats the sender's while an untouched sender header still arrives.
- Risk: headers cannot be edited after creation (no endpoint edit route exists at all), values are stored in plain text in `endpoints`, and the sender's headers are still forwarded wholesale — pre-existing behaviour, now documented in Known limits. Gate: `npm run ci` green, merged as #12.

## 2026-12-14 — edit an endpoint (target, headers, pause)

- `PUT /api/endpoints/:id` replaces `target_url`, `outbound_headers` and `active` in one statement; the endpoint page has a collapsed form for the same three fields and both the detail page and the dashboard mark a paused endpoint.
- Why: `active` was unreachable — ingest already rejected inactive endpoints, but nothing could ever set the flag — and a typo in the target URL or a wrong header meant recreating the endpoint and losing its event history. The only unchecked roadmap item, per-user accounts, is still a multi-session program (accounts, hashed passwords, an owner column on every query, a session format change), not a daily diff.
- `cleanTargetUrl()` now guards both create and update: `ftp://…` used to be stored and then throw inside `fetch`, which reads as a dead receiver instead of a bad input.
- Tests: 48 in 11 files. New file covers the full replace keeping name/slug/secret, an `ftp:` target refused without touching the row, a pause that 404s senders while the queued event stays unclaimed, a cleared target, and an unknown id.
- Test runner: `fileParallelism: false`. Every worker call claims *all* due events in the one shared database, so parallel files stole each other's rows; the new file turned that from "usually works" into a deterministic failure. Serial files cost about a second.
- Risk: pausing holds retries indefinitely (nothing expires them), name/slug/secret stay immutable, and the form renders header values into the page — they are plain text in `endpoints` anyway, behind the session cookie. Gate: `npm run ci` green twice, merged as #14.

## 2026-12-15 — rotate the signing secret

- `PUT /api/endpoints/:id` takes an optional `secret`: a string rotates the signing secret, `null` clears it, omitted keeps it. The endpoint page's edit form has a password field for the same (blank = keep).
- Why: Known limits said the secret was fixed at creation, so a leaked secret meant creating a new endpoint and losing its event history. The only unchecked roadmap item, per-user accounts, is still a multi-session program, not a daily diff.
- `updateEndpoint()` writes `secret = secret` in SQL when the field is omitted, so existing full-replace callers stay compatible; a non-string secret is a 400 that leaves the row untouched.
- Tests: 51 in 11 files. New cases: old secret 401s while the new one 202s after rotation, non-string secret refused without changing the row, `null` clears so unsigned senders get 202.
- Risk: no grace window — the sender must switch to the new secret immediately after rotating; clearing the secret makes the endpoint accept unsigned deliveries. Gate: `npm run ci` green, merged as #16.

## 2026-12-16 — grace window for a rotated secret

- Rotating a secret now keeps the old one verifiable for 24 hours: migration 005 adds `previous_secret` and `previous_secret_expires_at`, `updateEndpoint()` moves the current secret into `previous_secret` with `now() + interval '24 hours'` in the same UPDATE, and ingest falls back to it only when the active secret gives `invalid` and the expiry is still in the future.
- Why: yesterday's risk line — a sender had to switch at the exact moment of the PUT. The only unchecked roadmap item, per-user accounts, is still a multi-session program, not a daily diff.
- One grace slot only: a second rotation within the day retires the first secret immediately. Documented in Design decisions and Known limits.
- Tests: 52 in 11 files. Rotation now asserts old and new signatures both 202 and `previous_secret` holds the old value; a new case pushes the expiry into the past and asserts the old signature 401s. Non-string secret and `null`-clears cases unchanged.
- Risk: the previous secret is returned in the endpoint JSON (as `secret` already is, behind the session cookie); two rotations in a day invalidate the first secret at once. Gate: `npm run ci` green, merged as #18.

## 2026-12-17 — filter events by status

- The endpoint page and `GET /api/endpoints/:id/events` accept `?status=pending|delivered|dead`; the page renders all/pending/delivered/dead links above the event list. `listEvents()` gained an optional status argument, one conditional SQL fragment, no migration.
- Why: a noisy endpoint made the 100-event page long and buried `dead` events; this was the honest small item from Known limits, since the only unchecked roadmap item (per-user endpoints) is still a multi-session program.
- Unknown status on the API is a 400; on the page it falls back to showing everything rather than erroring.
- Tests: 54 in 12 files. New file asserts filtered lists return only the requested status (and all 3 when unset), the API filters, and `?status=bogus` is a 400.
- Risk: filter is per event status only — no per-attempt filter/export, and no index on `status` (the `endpoint_id` predicate already narrows the rows). Gate: `npm run ci` green, merged as #20.

## 2026-12-18 — csv export of events

- `GET /api/endpoints/:id/events?format=csv` returns the same filtered, limited rows as a CSV download (received_at, id, status, attempts, signature_ok, body_sha256, last status code, last error); every cell is quoted with `"` doubled. The endpoint page has an `export csv` link beside the status filter that carries the current filter.
- Why: Known limits said attempt history had no export. The only unchecked roadmap item, per-user accounts, is still a multi-session program, so this is the smallest honest slice — one route branch, one link, no migration, no dependency.
- Tests: 55 in 12 files. The new case asserts the header row, content-type/attachment headers, the status filter applied to the CSV, and quoting of an error text holding quotes and a comma.
- Risk: CSV is metadata only (no body, no attempt rows) and inherits the JSON limit rules (default 50, max 200 rows); attempt history stays rendered whole. Gate: `npm run ci` green, merged as #22.

## 2026-12-19 — attempt history as csv

- `GET /api/endpoints/:id/events?format=csv&rows=attempts` emits one row per delivery attempt (`event_id, attempt_no, attempted_at, status_code, duration_ms, error`) for the same filtered, limited events; the endpoint page links `export attempts csv` beside `export csv` and carries the status filter. No SQL change — it flattens the `attempts_history` `listEvents()` already returns — one route branch, one link, no migration, no dependency.
- Why: Known limits said attempt history had no export, and yesterday's event CSV only carried the last attempt. The only unchecked roadmap item, per-user accounts, is still a multi-session program.
- Tests: 56 in 12 files. New case seeds two attempts on a dead event and one on another event, asserting the CSV has one row per attempt in order, keeps the status filter, quotes an error with quotes and a comma, and names the file `*-attempts.csv`.
- Risk: the event limit (default 50, max 200 events) bounds the export, not 200 attempts; no `response_body` (can be multi-line) and still no per-attempt filter. Gate: `npm run ci` green, merged as #24.

## 2026-12-19 — clamp the events limit param (bug fix)

- `GET /api/endpoints/:id/events?limit=-1` or `?limit=2.5` used to pass straight into SQL `LIMIT`, so Postgres threw `LIMIT must not be negative` / a type error and the route answered 500. One line: floor the number and clamp to 1–200. No migration, no dependency.
- Why: a bad query string should not be a server error; the route already validated `status` with a 400, but `limit` was unguarded.
- Tests: 57 in 12 files. The new case asks for `-1` (gets 1 event) and `2.5` (gets 2), both 200; the old code fails it with the real Postgres error.
- Risk: `0`, empty and non-numeric limits still fall back to 50 as before. Gate: `npm run ci` green, merged as #26.

## 2026-12-20 — response body in the attempts csv

- `GET /api/endpoints/:id/events?format=csv&rows=attempts` gained a trailing `response_body` column, the reply already stored on each attempt (2 KB cap from capture time), passed through the existing `csvCell` quoting. No migration, no SQL change, one header string plus one field in the row builder.
- Why: Known limits said the attempts export carried status code, duration and error but not the reply — the part that actually explains a receiver's 400. The only unchecked roadmap item is still per-user accounts (a multi-session program).
- Tests: 58 in 12 files. Existing attempt-row case now carries a quoted reply; a new case proves a multi-line reply with quotes stays inside one quoted cell (one row per attempt, even though the row spans two physical lines).
- Risk: a multi-line reply makes a CSV row span lines — valid RFC 4180, but a reader that splits on `\n` breaks; the event CSV stays metadata only. Gate: `npm run ci` green, merged as #28.

## 2026-12-20 — limit=0 clamps to 1

- `?limit=0` used to fall back to 50 because `|| 50` served as both default and zero-check, contradicting the README's "clamped to 1–200". Now only missing/empty/non-numeric falls back to 50; `Number.isFinite` guards NaN and `0` hits the floor of 1.
- Why: the doc and the code disagreed, and yesterday's clamp fix listed this as a known risk.
- Tests: still 58 in 12 files — the existing clamp case also asserts `?limit=0` returns 1 event and `?limit=abc` returns all 3.
- Risk: anyone relying on `limit=0` meaning 50 now gets 1 row; nothing in the UI sends `limit`. Gate: `npm run ci` green, merged as #29.

## 2026-12-21 — non-uuid ids answer 404

- A path id that is not a UUID (`GET /api/endpoints/nope/events`, `PUT /api/endpoints/nope`, `POST /api/events/nope/replay`, the `/e/nope` page, and the server actions behind them) reached Postgres as an invalid `uuid` and threw `22P02`, so the response was a 500. `getEndpoint`, `updateEndpoint` and `replayEvent` now return `null` for a malformed id behind one shared regex; every caller already handled `null` (404 / `notFound()` / redirect), so no route changed.
- Why: a bad URL should be "unknown", not a server error — the same reasoning as the `limit` clamp, and the only unchecked roadmap item (per-user endpoints) is still a multi-session program.
- Tests: 62 in 13 files. New `tests/bad-id.integration.test.ts` covers the three lib functions and the events/update/replay routes; against the old code all four fail with the real `PostgresError: invalid input syntax for type uuid: "nope"`.
- Risk: only canonical hyphenated UUIDs pass — `{...}` and hyphenless forms Postgres would accept now 404, though the app never emits them; also duplicate `POST /api/endpoints` slug is still a 500 (unique violation), unfixed. Gate: `npm run ci` green, merged as #31.

## 2026-12-22 — duplicate slug answers 409

- `POST /api/endpoints` and the create form used to insert into the `endpoints.slug` unique index with no handler, so a taken slug came back as a 500 (unique violation). `isDuplicateSlug()` in `src/lib/events.ts` recognises Postgres `23505`; both callers catch it (rethrowing anything else), the API answers `409 { "error": "slug already exists" }` and the form redirects to `/?error=slug-taken`, where the dashboard shows "that slug is already taken". No migration, no dependency.
- Why: it was the open known risk from yesterday's entry, and the same rule as the `limit` clamp and the bad-id 404 — a bad input should be a 4xx, not a server error. Per-user accounts is still the only unchecked roadmap item and still a multi-session program.
- Tests: 65 in 14 files. New `tests/endpoint-create.integration.test.ts`: 201 once then 409 with exactly one row in the table, invalid slug still 400, and the predicate ignores a plain `Error` and `null`.
- Risk: only the slug constraint is translated (no other create-time failure is known to 500); the form's redirect is not covered by a test because server actions are awkward to call from vitest, though the API path is. Gate: `npm run ci` green, merged as #33.

## 2026-12-23 — a redirect is a failed delivery

- `deliver()` now passes `redirect: "manual"`. With fetch's default follow, a receiver answering `301`/`302`/`303` got the event re-sent as a body-less `GET` to the new location, and a `200` there made Hooklens store the attempt as a success and mark the event `delivered` although the payload never arrived. Checked against plain node fetch: follow → `GET /target 200`, manual → `302` with `ok: false` and no second request.
- Why: a silent `delivered` is the worst thing this tool can show, and the fix is one fetch option plus one comment. The only unchecked roadmap item (per-user endpoints) is still a multi-session program.
- Tests: 66 in 15 files. New `tests/deliver-redirect.test.ts` runs a real local HTTP receiver (302 on `/hook` → 200 on `/target`) and asserts `ok === false`, `statusCode === 302` and that only `POST /hook` was hit; against the old code `result.ok` is `true`.
- Risk: a target URL that only redirects (`http://` → `https://`) is never followed, so the endpoint must point at the final URL (noted in Known limits); a receiver that used to work through a redirect now shows failed attempts. Gate: `npm run ci` green, merged as #35.

## 2026-12-24 — the ingest cap is enforced while reading

- `POST /api/ingest/:slug` used `request.text()` and checked the 1 MB limit afterwards, so one anonymous 500 MB POST cost 500 MB of memory before the 413. The route now refuses a declared `content-length` over the cap before reading anything, and reads a chunked body up to the cap then cancels the stream. No migration, no dependency.
- Why: the same rule the worker's reply cap already follows (read capped, not read-then-slice), and ingest is the one public route — the sender's own payload size was the only thing bounding what Hooklens holds in memory. Per-user accounts is still the only unchecked roadmap item and still a multi-session program.
- Tests: 68 in 15 files. Two new cases in `tests/ingest-route.integration.test.ts`: a 12.8 MB chunked upload gets 413 after fewer than 30 reads (the old code pulled all 201 chunks), and a chunked body under the cap still 202s.
- Risk: a `content-length` that lies low is still caught by the stream loop; the cap counts raw body bytes, so an oversized multipart or text body is refused the same way. Gate: `npm run ci` green, merged as #37.

## 2026-12-25 — the replay button speaks English

- The per-event button in `src/app/e/[id]/page.tsx` still read `kirim ulang`, left over from the first local build, on a page that is otherwise English. It now reads `replay`, the same word as the API route (`POST /api/events/:id/replay`) and the README.
- Why: the dashboard is used as public proof for Fiverr (screenshots of a local run), and one Indonesian label among English ones reads like a half-translated UI. String only: no handler, route or schema touched.
- Tests: 68 in 15 files, unchanged (26 passed, 42 integration cases skipped without `DATABASE_URL`). Lint and typecheck clean. The `build` step of `npm run ci` was not run because a production server on :3000 was serving the dashboard for screenshots; the diff is one word in one JSX text node.
- Risk: none beyond the label; the action itself is untouched.

## 2026-12-26 — the create form validates the target url

- `createEndpointAction` stored `targetUrl` verbatim while the API route and the edit form both call `cleanTargetUrl()`. An `ftp://` or malformed url (the create input is `type=url`, which accepts `ftp://`) was saved, and the worker then failed every attempt on it — the "looks like a dead receiver" case `outbound.ts` rejects. The form now reuses `cleanTargetUrl` and redirects back with `/?error=bad-target`; the dashboard shows "target URL must be an http(s) url".
- Why: same input validated on two of three write paths — the root cause is the missing call, fixed once by reusing the helper. No migration, no new dependency.
- Tests: 70 in 16 files. New `tests/endpoint-form-create.integration.test.ts` calls the server action with `next/navigation` mocked to throw on `redirect` (the same way Next does): an `ftp://` target redirects to `/?error=bad-target` and inserts no row, an `https://` target is stored and redirects to `/e/<id>`. Against the old `actions.ts` the first case fails.
- Risk: only the create path changed; empty target still means inspect-only, and the `bad-target` code is now shared by the create and edit forms. Gate: `npm run ci` green, merged as #40.

## 2026-12-27 — the worker token compare is constant time

- `POST /api/worker/run` reached `Authorization: Bearer $WORKER_TOKEN` through `!==`, the one secret comparison in the app that was not timing-safe: the webhook signature and the login password both hash then `timingSafeEqual`. Both sides are now SHA-256 hashed and compared with `timingSafeEqual`, so a wrong-length guess cannot short-circuit through the compare. Three lines, no migration, no dependency.
- Why: the same rule everywhere the app compares a secret, already stated in Design decisions. The only unchecked roadmap item (per-user endpoints) is still the multi-session program — accounts, hashed passwords, an owner column on every query, a session format change — not a daily diff.
- The route also had no test at all. New `tests/worker-route.integration.test.ts`: 503 with no `WORKER_TOKEN`, 401 for a missing, wrong or extra-token authorization header, and 200 with the summary keys for the right bearer.
- Tests: 73 in 17 files. No behaviour change for a correct token; README coverage paragraph updated.
- Risk: the byte compare is constant time but the route's overall response time is not, and an unset `WORKER_TOKEN` still disables the manual route with 503. Gate: `npm run ci` green, merged as #42.

## 2026-12-28 — sender headers fetch refuses are dropped

- Ingest stores the sender's request headers verbatim and `runDueAttempts()` forwarded all of them into `fetch`. A chunked upload arrives carrying `transfer-encoding: chunked`, which undici throws on (`fetch failed: invalid transfer-encoding header`), and `expect: 100-continue` fails the same way — so every attempt on such an event failed and the event read as a dead receiver. `forwardableHeaders()` in `src/lib/outbound.ts` now drops the five names fetch sets itself or refuses (`host`, `content-length`, `connection`, `transfer-encoding`, `expect`) from the sender's side of the merge; `expect` joined the same RESERVED set the outbound validator already used.
- Why: the outbound-header rule ("an invalid header looks like a dead receiver") already existed for operator headers; the sender's half of the merge skipped it. The only unchecked roadmap item (per-user endpoints) is still a multi-session program, and this was a real bug found while reading the deliver path.
- Tests: 74 in 18 files. New `tests/sender-headers.integration.test.ts` seeds an event with chunked-sender headers, delivers to a real local HTTP server over plain fetch, and asserts delivered:1 plus the `x-idempotency-key` arriving; stashing the fix makes it report retried:1 instead.
- Risk: the 20-header / 1 KB caps that guard operator headers still do not apply to sender headers, so a large sender header is forwarded as before; the five dropped names were never meaningful to a receiver. Gate: `npm run ci` green, merged as #44.

## 2026-12-29 — a csv cell that looks like a formula is quoted

- Every CSV cell goes through `csvCell()` in `GET /api/endpoints/:id/events`, which quoted and doubled `"` but passed `=`, `+`, `-`, `@` straight through. A receiver's reply is stored raw and often echoes the sender's payload, so a sender could get `=...` or `+...` into `response_body` or `error` and have it run as a formula when the operator opens the export in Excel or Sheets.
- `csvCell()` now prefixes a cell that starts with `= + - @` (or tab/CR) with a single quote; quoting and the 2 KB cap are untouched. No migration, no dependency, one function.
- Why: the only unchecked roadmap item (per-user endpoints) is still the multi-session program, and this is a real input-to-spreadsheet path through data an unauthenticated sender influences.
- Tests: 75 in 18 files. New case seeds an attempt with `error=+sum(1,2)` and `response_body==HYPERLINK("http://x","y")` and asserts both leave with a leading `'`; stashing the route change makes it fail.
- Risk: a legitimate negative number in a CSV cell would also get the quote — no export column holds one today; the JSON API is untouched. Gate: `npm run ci` green, merged as #46.

## 2026-12-30 — a blank endpoint name answers 400

- `POST /api/endpoints` checked `typeof body.name === "string"` and nothing else, so `name: ""` reached the `endpoints_name_check` constraint (`length(name) between 1 and 120`) and came back as a Postgres 500. The create form already trimmed and refused a blank name; the API now does the same: `name` is trimmed, a blank one answers `400 { "error": "name is required" }`, and the trimmed value is what gets stored. No migration, no dependency.
- Why: same rule as the duplicate-slug 409, the bad-id 404 and the target-url 400 — caller input is a 4xx, not a server error — and the two create paths now agree on what a valid name is. A whitespace-only name used to pass the length check and be stored blank; now refused. Per-user endpoints is still the only unchecked roadmap item and still a multi-session program.
- Tests: 76 in 18 files. New case in `tests/endpoint-create.integration.test.ts`: `""` and `"   "` both answer 400 and store no row; against the old route the first one throws `PostgresError: new row for relation "endpoints" violates check constraint "endpoints_name_check"`.
- Risk: only the name is trimmed — `slug` stays strict on the API (an upper-case or padded slug is a 400; the form lower-cases it, the API never did). Gate: `npm run ci` green, merged as #48.

## 2026-12-31 — an ingest body that is not text answers 400

- `POST /api/ingest/:slug` read the body as bytes and decoded it leniently. Two things went wrong on that public route: a body containing a NUL byte reached Postgres as text and came back as a thrown `invalid byte sequence for encoding "UTF8": 0x00` (a 500 an anonymous sender can trigger), and a body that is not valid UTF-8 was decoded into `U+FFFD` replacement characters, so the stored payload no longer matched its own `body_sha256` or the HMAC the sender signed — a signed endpoint answered `401` to a valid sender, and an unsigned one stored and forwarded corrupted bytes.
- The route now decodes strictly (`TextDecoder` with `fatal: true`) and refuses a NUL byte: `400 { "error": "body must be UTF-8 text without NUL bytes" }`, no row stored. Order is 413 size → 400 text → 401 signature. No migration, no dependency.
- Why: the README already promised a hash "of the raw body" and a signature over the bytes the sender signed; lenient decoding broke both, and a 500 from one unauthenticated POST is the wrong answer for malformed input. Per-user endpoints is still the only unchecked roadmap item and still a multi-session program.
- Tests: 78 in 18 files. Two new cases in `tests/ingest-route.integration.test.ts`: a byte body `{ 0xff 0xfe }` answers 400 with no new row, and a correctly signed body carrying `\u0000` answers 400 instead of the Postgres throw; with the route change stashed both fail (the NUL one throws). README's API row and Design decisions updated.
- Risk: a binary webhook body (`application/octet-stream`) is now a 400 — the body column is `text` and the UI renders it, so binary cannot be stored intact yet (a `bytea` column is the real fix). The endpoint write paths (`POST`/`PUT /api/endpoints`) still 500 on a NUL byte in `name`, `secret`, `targetUrl` or a header value; nobody asked for a binary body, so that was left rather than piled into the same PR. Gate: `npm run ci` green, merged as #50.

## 2027-01-01 — endpoint write paths refuse NUL bytes

- `POST /api/endpoints` and `PUT /api/endpoints/:id` now answer `400` for a NUL byte in `name`, `secret` or `targetUrl`, instead of the Postgres 500 (`invalid byte sequence for encoding "UTF8": 0x00`) an anonymous-or-session caller could trigger. Same rule the ingest route got with the text guard, applied to the endpoint write paths that entry left as an open risk.
- `cleanHeaders()` also drops a header value containing a NUL. NUL is valid JSON, so it would sit in `outbound_headers` (jsonb) and only explode at delivery: undici throws `invalid header value`, every attempt fails, and the endpoint reads as a dead receiver — the bug class CRLF was already dropped for. One char in the existing reject regex.
- Verified against real Postgres before writing the fix: NUL in `name`/`secret`/`targetUrl` all threw; `slug` was already a 400 (regex); a NUL header value stored fine in jsonb but breaks `fetch`.
- Tests: 80 in 18 files. New: the create route refuses NUL in name, secret and targetUrl with 400 and no row; the update route refuses NUL in targetUrl/secret with 400 and the row byte-identical after; `cleanHeaders` drops a NUL value. RED first — the old code threw the real Postgres error in both integration cases.
- Risk: a NUL in `name` past character 120 is a 400 even though the slice would have cut it (simpler than checking the sliced value); the create form is untouched (the API is the machine-facing trust boundary); a NUL header value is silently dropped, not a 400 (house style). Gate: `npm run ci` green, merged as #52.

## 2027-01-02 — the API and the form agree on what a slug is

- `POST /api/endpoints` now trims and lower-cases the slug before validating it, exactly like `createEndpointAction`. A padded or upper-case slug used to answer `400` on the API while the same input created a `201` through the form — the open risk the blank-name entry left behind ("slug stays strict on the API… the form lower-cases it, the API never did").
- Why: the two create paths must agree on what a valid slug is, the same rule as the blank name, the duplicate-slug 409 and the bad-id 404. One normalisation line at the trust boundary, no migration, no dependency. Per-user endpoints is still the only unchecked roadmap item and still a multi-session program.
- Tests: 81 in 18 files. New case in `tests/endpoint-create.integration.test.ts`: a padded upper-case slug 201s and stores the normalised slug, and the unpadded form — what the form sends — then hits the same row with 409. RED first — the old route answered 400.
- Risk: a slug that differs from an existing one only in case or padding now 409s on the API instead of creating a second endpoint — the form's existing behaviour, now also on the API; ingest reads the slug from the URL, so senders are untouched. Gate: `npm run ci` green, merged as #54.

## 2027-01-02 — the create form's slug-taken redirect, tested

- Added the one create-form branch the 2026-12-22 entry left untested: submitting the form twice with the same slug redirects the second attempt back with `/?error=slug-taken` and stores exactly one row. The `next/navigation` mock the 2026-12-26 entry added for the target-URL cases made the server action callable, but it was only ever exercised for `bad-target` and the happy path — the duplicate-slug branch stayed a gap.
- Why: the API's duplicate-slug 409 has a test, the form's redirect did not, and the dashboard is the human-facing half of that same rule. Closing a recorded risk, not inventing work. Test only: one case, no behaviour change, no migration, no dependency.
- Tests: 82 in 18 files. Verified the case is not vacuous first — pointing the action at the wrong redirect string makes it fail, then restored.
- Risk: none beyond the coverage it adds. Gate: `npm run ci` green, merged as #56.
