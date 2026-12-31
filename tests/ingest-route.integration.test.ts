import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { POST } from "@/app/api/ingest/[slug]/route";
import { createEndpoint } from "@/lib/events";
import { SIGNATURE_HEADER, signPayload } from "@/lib/signature";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

const SECRET = "whsec_route_test";

suite("POST /api/ingest/:slug", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  let slug = "";

  beforeAll(async () => {
    slug = `route-${randomUUID().slice(0, 8)}`;
    await createEndpoint(sql, { name: "route test", slug, secret: SECRET, targetUrl: null });
  });

  afterAll(async () => {
    await sql`delete from endpoints where slug = ${slug}`;
    await sql.end();
  });

  const nowSeconds = () => Math.floor(Date.now() / 1000);

  function ingest(body: string, headers: Record<string, string> = {}, target = slug) {
    return POST(
      new Request(`http://localhost/api/ingest/${target}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      }),
      { params: Promise.resolve({ slug: target }) },
    );
  }

  function signed(body: string, ts = nowSeconds()) {
    return { [SIGNATURE_HEADER]: `t=${ts},v1=${signPayload(SECRET, ts, body)}` };
  }

  it("404s on an unknown slug", async () => {
    const response = await ingest('{"a":1}', {}, "no-such-endpoint");
    expect(response.status).toBe(404);
  });

  it("401s on a bad signature and stores nothing", async () => {
    const body = JSON.stringify({ id: randomUUID() });
    const response = await ingest(body, { [SIGNATURE_HEADER]: `t=${nowSeconds()},v1=deadbeef` });

    expect(response.status).toBe(401);
    const rows = await sql`select 1 from events where dedupe_key like ${"sha256:%"} and body = ${body}`;
    expect(rows).toHaveLength(0);
  });

  it("401s on a signature older than the replay window", async () => {
    const body = JSON.stringify({ id: randomUUID() });
    const response = await ingest(body, signed(body, nowSeconds() - 600));
    expect(response.status).toBe(401);
  });

  it("202s, then 200s with duplicate:true on an identical replay", async () => {
    const body = JSON.stringify({ id: randomUUID(), amount: 4200 });
    const first = await ingest(body, signed(body));
    expect(first.status).toBe(202);
    const created = await first.json();
    expect(created.duplicate).toBe(false);

    const second = await ingest(body, signed(body));
    expect(second.status).toBe(200);
    const replayed = await second.json();
    expect(replayed.duplicate).toBe(true);
    expect(replayed.id).toBe(created.id);
  });

  it("lets the sender idempotency key win over the body hash", async () => {
    const key = `k-${randomUUID()}`;
    const first = '{"n":1}';
    const second = '{"n":2}';

    const created = await ingest(first, { ...signed(first), "x-idempotency-key": key });
    const replayed = await ingest(second, { ...signed(second), "x-idempotency-key": key });

    expect(created.status).toBe(202);
    expect(replayed.status).toBe(200);
    expect((await replayed.json()).duplicate).toBe(true);
  });

  it("413s a body over 1 MB", async () => {
    const body = `{"blob":"${"x".repeat(1_000_001)}"}`;
    const response = await ingest(body, signed(body));
    expect(response.status).toBe(413);
  });

  it("413s a chunked body at the cap instead of buffering the whole upload", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(120);
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 200) return controller.close(); // 12.8 MB on offer
        controller.enqueue(chunk);
      },
    });

    const response = await POST(
      new Request(`http://localhost/api/ingest/${slug}`, { method: "POST", body: stream, duplex: "half" } as RequestInit),
      { params: Promise.resolve({ slug }) },
    );

    expect(response.status).toBe(413);
    expect(pulls).toBeLessThan(30); // 1 MB / 64 KB = 16; buffering first would pull all 201
  });

  async function eventCount() {
    const [row] = await sql`
      select count(*)::int as n from events ev
      join endpoints ep on ep.id = ev.endpoint_id where ep.slug = ${slug}
    `;
    return row.n;
  }

  it("400s a body that is not UTF-8 text and stores nothing", async () => {
    const before = await eventCount();
    const response = await POST(
      new Request(`http://localhost/api/ingest/${slug}`, {
        method: "POST",
        headers: signed(""),
        body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
      }),
      { params: Promise.resolve({ slug }) },
    );

    expect(response.status).toBe(400);
    expect(await eventCount()).toBe(before);
  });

  it("400s a signed body carrying a NUL byte instead of a postgres 500", async () => {
    const before = await eventCount();
    const body = '{"a":"\u0000"}';
    const response = await ingest(body, signed(body));

    expect(response.status).toBe(400);
    expect(await eventCount()).toBe(before);
  });

  it("still accepts a chunked body under the cap", async () => {
    const body = JSON.stringify({ id: randomUUID() });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });

    const response = await POST(
      new Request(`http://localhost/api/ingest/${slug}`, {
        method: "POST",
        headers: signed(body),
        body: stream,
        duplex: "half",
      } as RequestInit),
      { params: Promise.resolve({ slug }) },
    );

    expect(response.status).toBe(202);
  });
});
