import type { Sql } from "./db";

export type Endpoint = {
  id: string;
  slug: string;
  name: string;
  secret: string | null;
  previous_secret: string | null;
  previous_secret_expires_at: string | null;
  target_url: string | null;
  outbound_headers: Record<string, string>;
  active: boolean;
  created_at: string;
};

export type Attempt = {
  attempt_no: number;
  status_code: number | null;
  error: string | null;
  response_body: string | null;
  duration_ms: number | null;
  attempted_at: string;
};

export type EventRow = {
  id: string;
  endpoint_id: string;
  dedupe_key: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  body_sha256: string;
  signature_ok: boolean | null;
  status: "pending" | "delivered" | "dead";
  attempts: number;
  next_attempt_at: string | null;
  received_at: string;
  replayed_from?: string | null;
  last_attempt?: Attempt | null;
  attempts_history?: Attempt[];
};

export async function listEndpoints(sql: Sql) {
  return sql<(Endpoint & { event_count: number; pending_count: number })[]>`
    select e.*, count(ev.id)::int as event_count,
           count(ev.id) filter (where ev.status = 'pending')::int as pending_count
    from endpoints e
    left join events ev on ev.endpoint_id = e.id
    group by e.id
    order by e.created_at desc
  `;
}

// A malformed id would reach Postgres as an invalid uuid and throw a 500; it is just unknown.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getEndpoint(sql: Sql, id: string) {
  if (!UUID.test(id)) return null;
  const [row] = await sql<Endpoint[]>`select * from endpoints where id = ${id}`;
  return row ?? null;
}

export async function getEndpointBySlug(sql: Sql, slug: string) {
  const [row] = await sql<Endpoint[]>`select * from endpoints where slug = ${slug}`;
  return row ?? null;
}

/** Postgres unique_violation: on the create path only the endpoints.slug index can raise it. */
export function isDuplicateSlug(error: unknown) {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "23505";
}

export async function createEndpoint(
  sql: Sql,
  input: {
    name: string;
    slug: string;
    secret?: string | null;
    targetUrl?: string | null;
    headers?: Record<string, string>;
  },
) {
  const [row] = await sql<Endpoint[]>`
    insert into endpoints (name, slug, secret, target_url, outbound_headers)
    values (
      ${input.name}, ${input.slug}, ${input.secret ?? null}, ${input.targetUrl ?? null},
      ${sql.json(input.headers ?? {})}
    )
    returning *
  `;
  return row;
}

/**
 * Replaces the delivery settings in one statement; name and slug stay as they were created.
 * `secret` omitted keeps the current signing secret, `null` clears it, a string rotates it and
 * keeps the old one verifiable for 24 hours.
 */
export async function updateEndpoint(
  sql: Sql,
  id: string,
  input: { targetUrl: string | null; headers: Record<string, string>; active: boolean; secret?: string | null },
) {
  if (!UUID.test(id)) return null;
  const rotates = typeof input.secret === "string";
  const [row] = await sql<Endpoint[]>`
    update endpoints
    set target_url = ${input.targetUrl},
        outbound_headers = ${sql.json(input.headers)},
        active = ${input.active},
        previous_secret = (case when ${rotates}::boolean then secret else previous_secret end),
        previous_secret_expires_at = (case when ${rotates}::boolean then now() + interval '24 hours' else previous_secret_expires_at end),
        secret = ${input.secret === undefined ? sql`secret` : input.secret}
    where id = ${id}
    returning *
  `;
  return row ?? null;
}

export const EVENT_STATUSES = ["pending", "delivered", "dead"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export function isEventStatus(value: string): value is EventStatus {
  return (EVENT_STATUSES as readonly string[]).includes(value);
}

/** Events plus the delivery attempts, newest reply first, which is what anyone debugging a hook reads. */
export async function listEvents(sql: Sql, endpointId: string, limit = 50, status?: EventStatus) {
  return sql<EventRow[]>`
    select ev.*, (
      select to_jsonb(a) from attempts a
      where a.event_id = ev.id
      order by a.attempt_no desc
      limit 1
    ) as last_attempt,
    coalesce((
      select jsonb_agg(to_jsonb(a) order by a.attempt_no)
      from attempts a where a.event_id = ev.id
    ), '[]'::jsonb) as attempts_history
    from events ev
    where ev.endpoint_id = ${endpointId}
    ${status ? sql`and ev.status = ${status}` : sql``}
    order by ev.received_at desc limit ${limit}
  `;
}

/**
 * Stores an inbound event once per dedupe key. A repeat delivery returns the
 * existing row instead of creating a second one, so sender retries are safe.
 */
export async function recordEvent(
  sql: Sql,
  input: {
    endpointId: string;
    rawBody: string;
    headers: Record<string, string>;
    dedupeKey: string;
    signatureOk: boolean | null;
    bodySha256: string;
    method?: string;
  },
) {
  const [row] = await sql<EventRow[]>`
    insert into events (
      endpoint_id, dedupe_key, method, headers, body, body_sha256, signature_ok, status, next_attempt_at
    ) values (
      ${input.endpointId}, ${input.dedupeKey}, ${input.method ?? "POST"},
      ${sql.json(input.headers)}, ${input.rawBody}, ${input.bodySha256},
      ${input.signatureOk}, 'pending', now()
    )
    on conflict (endpoint_id, dedupe_key) do nothing
    returning *
  `;
  if (row) return { event: row, duplicate: false };

  const [existing] = await sql<EventRow[]>`
    select * from events where endpoint_id = ${input.endpointId} and dedupe_key = ${input.dedupeKey}
  `;
  return { event: existing, duplicate: true };
}

/**
 * Re-queues a stored event as a fresh row so the worker picks it up again.
 * A new dedupe key is required: the unique (endpoint_id, dedupe_key) index is
 * what stops real duplicates, and a manual replay is deliberately not one.
 */
export async function replayEvent(sql: Sql, eventId: string) {
  if (!UUID.test(eventId)) return null;
  const [original] = await sql<EventRow[]>`select * from events where id = ${eventId}`;
  if (!original) return null;

  const [row] = await sql<EventRow[]>`
    insert into events (
      endpoint_id, dedupe_key, method, headers, body, body_sha256, signature_ok,
      status, attempts, next_attempt_at, replayed_from
    ) values (
      ${original.endpoint_id}, ${`replay:${crypto.randomUUID()}`}, ${original.method},
      ${sql.json(original.headers)}, ${original.body}, ${original.body_sha256},
      ${original.signature_ok}, 'pending', 0, now(), ${original.id}
    )
    returning *
  `;
  return row;
}
