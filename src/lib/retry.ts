import { MAX_ATTEMPTS, nextDelayMs } from "./backoff";
import type { Sql } from "./db";
import { forwardableHeaders } from "./outbound";

export type DeliveryResult = {
  ok: boolean;
  statusCode?: number;
  error?: string;
  responseBody?: string;
  durationMs: number;
};

/** A claimed event is invisible to other workers for this long, even if we die mid-delivery. */
const CLAIM_LEASE_MS = 120_000;

/** shortcut: replies are cut at 2 KB, raise it if a receiver's error page needs more. */
const RESPONSE_BODY_CAP = 2048;

/**
 * Reads at most `cap` bytes and then hangs up on the receiver. `response.text()`
 * would buffer the whole reply first — a 200 MB file or an endless stream would
 * stall the worker and hold all of it in memory just to throw 99% away.
 */
async function readCapped(response: Response, cap: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < cap) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    // A broken stream must not fail the delivery: keep whatever arrived.
  } finally {
    await reader.cancel().catch(() => {});
  }

  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged.subarray(0, cap));
}

/** POSTs the stored payload to one destination. Never throws. */
export async function deliver(
  url: string,
  payload: { headers: Record<string, string>; body: string },
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<DeliveryResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const started = Date.now();
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { ...payload.headers, "content-type": payload.headers["content-type"] ?? "application/json" },
      body: payload.body,
      // A followed 301/302/303 turns the POST into a body-less GET that still answers 200.
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    return {
      ok: response.ok,
      statusCode: response.status,
      responseBody: await readCapped(response, RESPONSE_BODY_CAP),
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  }
}

/**
 * Claims due events with `for update skip locked` so two workers never deliver
 * the same event, attempts each once, then schedules the next try or buries it.
 */
export async function runDueAttempts(
  sql: Sql,
  options: { limit?: number; fetchImpl?: typeof fetch; rng?: () => number } = {},
) {
  const limit = options.limit ?? 20;
  const summary = { claimed: 0, delivered: 0, retried: 0, dead: 0 };

  const claimed = await sql.begin(async (tx) => {
    const rows = await tx<{
      id: string;
      attempts: number;
      target_url: string;
      headers: Record<string, string>;
      outbound_headers: Record<string, string>;
      body: string;
    }[]>`
      select ev.id, ev.attempts, ep.target_url, ep.outbound_headers, ev.headers, ev.body
      from events ev
      join endpoints ep on ep.id = ev.endpoint_id
      where ev.status = 'pending'
        and ev.next_attempt_at <= now()
        and ep.target_url is not null
        and ep.active
      order by ev.next_attempt_at
      limit ${limit}
      for update of ev skip locked
    `;
    if (rows.length > 0) {
      // The lease is what makes the claim exclusive: `skip locked` only holds the
      // lock for this transaction, so without it a second worker re-reads the row.
      await tx`
        update events
        set next_attempt_at = now() + (${CLAIM_LEASE_MS} || ' milliseconds')::interval
        where id in ${tx(rows.map((row) => row.id))}
      `;
    }
    return rows;
  });

  summary.claimed = claimed.length;

  for (const row of claimed) {
    const attempt = row.attempts + 1;
    const result = await deliver(
      row.target_url,
      // Endpoint headers win: they are the operator's, the rest are the sender's request headers.
      { headers: { ...forwardableHeaders(row.headers), ...row.outbound_headers }, body: row.body },
      { fetchImpl: options.fetchImpl },
    );

    await sql.begin(async (tx) => {
      await tx`
        insert into attempts (event_id, attempt_no, status_code, error, duration_ms, response_body)
        values (${row.id}, ${attempt}, ${result.statusCode ?? null}, ${result.error ?? null}, ${result.durationMs}, ${result.responseBody ?? null})
      `;
      if (result.ok) {
        await tx`update events set status = 'delivered', attempts = ${attempt}, next_attempt_at = null where id = ${row.id}`;
        return;
      }
      if (attempt >= MAX_ATTEMPTS) {
        await tx`update events set status = 'dead', attempts = ${attempt}, next_attempt_at = null where id = ${row.id}`;
        return;
      }
      const delay = nextDelayMs(attempt, options.rng);
      await tx`
        update events
        set attempts = ${attempt}, next_attempt_at = now() + (${delay} || ' milliseconds')::interval
        where id = ${row.id}
      `;
    });

    if (result.ok) summary.delivered += 1;
    else if (attempt >= MAX_ATTEMPTS) summary.dead += 1;
    else summary.retried += 1;
  }

  return summary;
}
