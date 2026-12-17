import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { GET } from "@/app/api/endpoints/[id]/events/route";
import { createEndpoint, listEvents, recordEvent } from "@/lib/events";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("event status filter", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  let endpointId = "";

  beforeAll(async () => {
    const endpoint = await createEndpoint(sql, {
      name: "filter test",
      slug: `filter-${randomUUID().slice(0, 8)}`,
      secret: null,
      // no target url: the worker must not claim these rows while other files run
      targetUrl: null,
    });
    endpointId = endpoint.id;

    const live = await seed();
    const done = await seed();
    const buried = await seed();
    await sql`update events set status = 'delivered' where id = ${done.id}`;
    await sql`update events set status = 'dead' where id = ${buried.id}`;
    await sql`update events set status = 'pending' where id = ${live.id}`;
  });

  afterAll(async () => {
    await sql`delete from endpoints where id = ${endpointId}`;
    await sql.end();
  });

  async function seed() {
    const { event } = await recordEvent(sql, {
      endpointId,
      rawBody: JSON.stringify({ id: randomUUID() }),
      headers: { "content-type": "application/json" },
      dedupeKey: `k-${randomUUID()}`,
      signatureOk: true,
      bodySha256: "sha",
    });
    return event;
  }

  it("returns only events with the requested status, and all when unset", async () => {
    const all = await listEvents(sql, endpointId, 50);
    expect(all).toHaveLength(3);

    const dead = await listEvents(sql, endpointId, 50, "dead");
    expect(dead.map((event) => event.status)).toEqual(["dead"]);

    const pending = await listEvents(sql, endpointId, 50, "pending");
    expect(pending.map((event) => event.status)).toEqual(["pending"]);
  });

  it("filters over the API and rejects an unknown status", async () => {
    const get = (query: string) =>
      GET(new Request(`http://localhost/api/endpoints/${endpointId}/events${query}`), {
        params: Promise.resolve({ id: endpointId }),
      });

    const ok = await get("?status=delivered");
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.events.map((event: { status: string }) => event.status)).toEqual(["delivered"]);

    const bad = await get("?status=bogus");
    expect(bad.status).toBe(400);
  });
});
