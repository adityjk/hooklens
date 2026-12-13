import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { createEndpoint, listEvents, recordEvent } from "@/lib/events";
import { MAX_ATTEMPTS } from "@/lib/backoff";
import { runDueAttempts } from "@/lib/retry";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

const ok = async () => new Response("{}", { status: 200 });
const boom = async () => new Response("down", { status: 503 });

suite("runDueAttempts against postgres", () => {
  const sql = postgres(url ?? "", { max: 4, prepare: false });
  let endpointId = "";

  async function seedEvent(dedupeKey = randomUUID()) {
    const { event } = await recordEvent(sql, {
      endpointId,
      rawBody: JSON.stringify({ dedupeKey }),
      headers: { "content-type": "application/json" },
      dedupeKey,
      signatureOk: null,
      bodySha256: dedupeKey,
    });
    return event;
  }

  beforeAll(async () => {
    const endpoint = await createEndpoint(sql, {
      name: "worker test",
      slug: `worker-${randomUUID().slice(0, 8)}`,
      secret: null,
      targetUrl: "http://target.test/hook",
    });
    endpointId = endpoint.id;
  });

  afterAll(async () => {
    await sql`delete from endpoints where id = ${endpointId}`;
    await sql.end();
  });

  it("keeps a failed delivery pending and records the attempt", async () => {
    const event = await seedEvent();
    const summary = await runDueAttempts(sql, { fetchImpl: boom });

    expect(summary).toEqual({ claimed: 1, delivered: 0, retried: 1, dead: 0 });

    const [row] = await sql`select status, attempts from events where id = ${event.id}`;
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(1);

    const attempts = await sql`select status_code, response_body from attempts where event_id = ${event.id}`;
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status_code).toBe(503);
    expect(attempts[0].response_body).toBe("down");
  });

  it("marks a delivered event and clears its schedule", async () => {
    const event = await seedEvent();
    const summary = await runDueAttempts(sql, { fetchImpl: ok });

    expect(summary.delivered).toBe(1);

    const [row] = await sql`select status, attempts, next_attempt_at from events where id = ${event.id}`;
    expect(row.status).toBe("delivered");
    expect(row.attempts).toBe(1);
    expect(row.next_attempt_at).toBeNull();

    const [listed] = await listEvents(sql, endpointId, 50);
    expect(listed.last_attempt?.status_code).toBe(200);
    expect(listed.last_attempt?.response_body).toBe("{}");
  });

  it("keeps only the first 2 KB of a reply", async () => {
    const event = await seedEvent();
    const huge = async () => new Response("x".repeat(3000), { status: 200 });

    await runDueAttempts(sql, { fetchImpl: huge });

    const [attempt] = await sql`select response_body from attempts where event_id = ${event.id}`;
    expect(attempt.response_body).toHaveLength(2048);
  });

  it("keeps every attempt in order, not only the last", async () => {
    const event = await seedEvent();
    await runDueAttempts(sql, { fetchImpl: boom });
    await sql`update events set next_attempt_at = now() where id = ${event.id}`;
    await runDueAttempts(sql, { fetchImpl: ok });

    const [listed] = (await listEvents(sql, endpointId, 50)).filter((e) => e.id === event.id);
    expect(listed.attempts_history?.map((a) => [a.attempt_no, a.status_code, a.response_body])).toEqual([
      [1, 503, "down"],
      [2, 200, "{}"],
    ]);
  });

  it("buries the event once the last attempt fails", async () => {
    const event = await seedEvent();
    await sql`update events set attempts = ${MAX_ATTEMPTS - 1} where id = ${event.id}`;

    const summary = await runDueAttempts(sql, { fetchImpl: boom });

    expect(summary.dead).toBe(1);
    const [row] = await sql`select status, attempts from events where id = ${event.id}`;
    expect(row.status).toBe("dead");
    expect(row.attempts).toBe(MAX_ATTEMPTS);
  });

  it("never lets two workers deliver the same event", async () => {
    await seedEvent();
    let calls = 0;
    const slow = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 150));
      return new Response("{}", { status: 200 });
    };

    const [a, b] = await Promise.all([
      runDueAttempts(sql, { fetchImpl: slow }),
      runDueAttempts(sql, { fetchImpl: slow }),
    ]);

    expect(a.claimed + b.claimed).toBe(1);
    expect(calls).toBe(1);
  });

  it("sends the endpoint's own headers with every attempt, over the sender's", async () => {
    const target = `http://headers.test/${randomUUID()}`;
    const { id } = await createEndpoint(sql, {
      name: "headers test",
      slug: `headers-${randomUUID().slice(0, 8)}`,
      targetUrl: target,
      headers: { "x-api-key": "key-from-endpoint", authorization: "Bearer t" },
    });

    await recordEvent(sql, {
      endpointId: id,
      rawBody: "{}",
      headers: { "content-type": "application/json", "x-tenant": "inbound", "x-api-key": "from-sender" },
      dedupeKey: randomUUID(),
      signatureOk: null,
      bodySha256: randomUUID(),
    });

    let sent: Record<string, string> = {};
    await runDueAttempts(sql, {
      fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === target) sent = init?.headers as Record<string, string>;
        return new Response("{}", { status: 200 });
      },
    });

    expect(sent["x-api-key"]).toBe("key-from-endpoint");
    expect(sent.authorization).toBe("Bearer t");
    expect(sent["x-tenant"]).toBe("inbound");

    await sql`delete from endpoints where id = ${id}`;
  });
});
