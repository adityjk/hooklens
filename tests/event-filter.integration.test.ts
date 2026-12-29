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

  it("clamps a negative or fractional limit instead of failing the query", async () => {
    const get = (query: string) =>
      GET(new Request(`http://localhost/api/endpoints/${endpointId}/events${query}`), {
        params: Promise.resolve({ id: endpointId }),
      });

    const negative = await get("?limit=-1");
    expect(negative.status).toBe(200);
    expect((await negative.json()).events).toHaveLength(1);

    const fractional = await get("?limit=2.5");
    expect(fractional.status).toBe(200);
    expect((await fractional.json()).events).toHaveLength(2);

    const zero = await get("?limit=0");
    expect(zero.status).toBe(200);
    expect((await zero.json()).events).toHaveLength(1);

    const junk = await get("?limit=abc");
    expect(junk.status).toBe(200);
    expect((await junk.json()).events).toHaveLength(3);
  });

  it("exports the filtered events as csv with quoted cells", async () => {
    const [dead] = await sql<{ id: string }[]>`select id from events where endpoint_id = ${endpointId} and status = 'dead'`;
    await sql`insert into attempts (event_id, attempt_no, status_code, error) values (${dead.id}, 1, 503, ${'said "no", twice'})`;

    const res = await GET(new Request(`http://localhost/api/endpoints/${endpointId}/events?format=csv&status=dead`), {
      params: Promise.resolve({ id: endpointId }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("attachment");

    const lines = (await res.text()).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("received_at,id,status,attempts,signature_ok,body_sha256,last_status_code,last_error");
    expect(lines[1]).toContain(`"${dead.id}","dead"`);
    expect(lines[1]).toContain(`"503","said ""no"", twice"`);
  });

  it("exports one csv row per attempt, keeping the event status filter", async () => {
    const own = await createEndpoint(sql, {
      name: "attempts csv",
      slug: `attempts-${randomUUID().slice(0, 8)}`,
      secret: null,
      targetUrl: null,
    });
    try {
      const seedOwn = () =>
        recordEvent(sql, {
          endpointId: own.id,
          rawBody: "{}",
          headers: {},
          dedupeKey: `k-${randomUUID()}`,
          signatureOk: true,
          bodySha256: "sha",
        });
      const hit = (await seedOwn()).event;
      const missed = (await seedOwn()).event;
      await sql`update events set status = 'dead' where id = ${missed.id}`;
      await sql`insert into attempts (event_id, attempt_no, status_code, duration_ms, error, response_body)
        values (${missed.id}, 1, 503, 12, ${'boom, "again"'}, ${'down, "hard"'}),
               (${missed.id}, 2, 502, 30, null, null),
               (${hit.id}, 1, 200, 5, null, '{}')`;

      const res = await GET(
        new Request(`http://localhost/api/endpoints/${own.id}/events?format=csv&rows=attempts&status=dead`),
        { params: Promise.resolve({ id: own.id }) },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toContain(`hooklens-${own.slug}-attempts.csv`);

      const lines = (await res.text()).trim().split("\n");
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe("event_id,attempt_no,attempted_at,status_code,duration_ms,error,response_body");
      expect(lines[1]).toMatch(new RegExp(`^"${missed.id}","1","[^"]+","503","12","boom, ""again""","down, ""hard"""$`));
      expect(lines[2]).toMatch(new RegExp(`^"${missed.id}","2","[^"]+","502","30","",""$`));
      expect(lines.join("\n")).not.toContain(hit.id);
    } finally {
      await sql`delete from endpoints where id = ${own.id}`;
    }
  });

  it("neutralises a reply that starts like a spreadsheet formula", async () => {
    const own = await createEndpoint(sql, {
      name: "attempts csv formula",
      slug: `attempts-fx-${randomUUID().slice(0, 8)}`,
      secret: null,
      targetUrl: null,
    });
    try {
      const { event } = await recordEvent(sql, {
        endpointId: own.id,
        rawBody: "{}",
        headers: {},
        dedupeKey: `k-${randomUUID()}`,
        signatureOk: true,
        bodySha256: "sha",
      });
      await sql`insert into attempts (event_id, attempt_no, status_code, error, response_body)
        values (${event.id}, 1, 400, ${"+sum(1,2)"}, ${'=HYPERLINK("http://x","y")'})`;

      const res = await GET(
        new Request(`http://localhost/api/endpoints/${own.id}/events?format=csv&rows=attempts`),
        { params: Promise.resolve({ id: own.id }) },
      );
      const text = await res.text();
      expect(text).toContain(`"'+sum(1,2)"`);
      expect(text).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    } finally {
      await sql`delete from endpoints where id = ${own.id}`;
    }
  });

  it("keeps a multi-line response body inside one quoted csv cell", async () => {
    const own = await createEndpoint(sql, {
      name: "attempts csv multiline",
      slug: `attempts-ml-${randomUUID().slice(0, 8)}`,
      secret: null,
      targetUrl: null,
    });
    try {
      const { event } = await recordEvent(sql, {
        endpointId: own.id,
        rawBody: "{}",
        headers: {},
        dedupeKey: `k-${randomUUID()}`,
        signatureOk: true,
        bodySha256: "sha",
      });
      await sql`insert into attempts (event_id, attempt_no, status_code, response_body)
        values (${event.id}, 1, 500, ${'line one\n"quoted", two'})`;

      const res = await GET(
        new Request(`http://localhost/api/endpoints/${own.id}/events?format=csv&rows=attempts`),
        { params: Promise.resolve({ id: own.id }) },
      );
      const text = await res.text();
      expect(text).toContain(`"line one\n""quoted"", two"`);
      expect(text.match(new RegExp(`^"${event.id}"`, "gm"))).toHaveLength(1);
    } finally {
      await sql`delete from endpoints where id = ${own.id}`;
    }
  });
});
