import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { createEndpoint, recordEvent, replayEvent } from "@/lib/events";
import { POST as replayRoute } from "@/app/api/events/[id]/replay/route";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("manual replay", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  let endpointId = "";

  beforeAll(async () => {
    const endpoint = await createEndpoint(sql, {
      name: "replay test",
      slug: `replay-${randomUUID().slice(0, 8)}`,
      secret: null,
      // no target url on purpose: the worker must not claim these rows while
      // other integration files are running against the same database
      targetUrl: null,
    });
    endpointId = endpoint.id;
  });

  afterAll(async () => {
    await sql`delete from endpoints where id = ${endpointId}`;
    await sql.end();
  });

  async function seed() {
    const body = JSON.stringify({ id: randomUUID(), amount: 100 });
    const { event } = await recordEvent(sql, {
      endpointId,
      rawBody: body,
      headers: { "content-type": "application/json", "x-idempotency-key": randomUUID() },
      dedupeKey: `k-${randomUUID()}`,
      signatureOk: true,
      bodySha256: "sha",
    });
    return event;
  }

  it("queues a copy that keeps the payload and points at the original", async () => {
    const original = await seed();
    await sql`update events set status = 'delivered', attempts = 3 where id = ${original.id}`;

    const copy = await replayEvent(sql, original.id);

    expect(copy).not.toBeNull();
    expect(copy!.id).not.toBe(original.id);
    expect(copy!.body).toBe(original.body);
    expect(copy!.replayed_from).toBe(original.id);
    expect(copy!.status).toBe("pending");
    expect(copy!.attempts).toBe(0);
    expect(copy!.dedupe_key).not.toBe(original.dedupe_key);
  });

  it("returns null for an unknown event", async () => {
    expect(await replayEvent(sql, randomUUID())).toBeNull();
  });

  it("the HTTP route answers 201 then 404", async () => {
    const original = await seed();
    const created = await replayRoute(new Request("http://localhost/api/events/x/replay", { method: "POST" }), {
      params: Promise.resolve({ id: original.id }),
    });
    expect(created.status).toBe(201);
    const payload = await created.json();
    expect(payload.event.replayed_from).toBe(original.id);

    const missing = await replayRoute(new Request("http://localhost/api/events/x/replay", { method: "POST" }), {
      params: Promise.resolve({ id: randomUUID() }),
    });
    expect(missing.status).toBe(404);
  });
});
