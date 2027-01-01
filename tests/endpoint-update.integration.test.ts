import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { PUT } from "@/app/api/endpoints/[id]/route";
import { POST as ingest } from "@/app/api/ingest/[slug]/route";
import { createEndpoint, recordEvent } from "@/lib/events";
import { runDueAttempts } from "@/lib/retry";
import { SIGNATURE_HEADER, signPayload } from "@/lib/signature";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;
const SECRET = "whsec_edit_test";

suite("PUT /api/endpoints/:id", () => {
  const sql = postgres(url ?? "", { max: 3, prepare: false });
  let id = "";
  let slug = "";

  beforeAll(async () => {
    slug = `edit-${randomUUID().slice(0, 8)}`;
    const endpoint = await createEndpoint(sql, {
      name: "edit test",
      slug,
      secret: SECRET,
      targetUrl: "http://old.test/hook",
      headers: { "x-old": "1" },
    });
    id = endpoint.id;
  });

  afterAll(async () => {
    await sql`delete from endpoints where id = ${id}`;
    await sql.end();
  });

  function put(body: unknown, target = id) {
    return PUT(
      new Request(`http://localhost/api/endpoints/${target}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: target }) },
    );
  }

  function sender(body: string, headers: Record<string, string> = {}) {
    return ingest(
      new Request(`http://localhost/api/ingest/${slug}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      }),
      { params: Promise.resolve({ slug }) },
    );
  }

  async function attemptCount(eventId: string) {
    const [row] = await sql`select count(*)::int as n from attempts where event_id = ${eventId}`;
    return row.n;
  }

  it("replaces the target and the headers, keeps name, slug and secret", async () => {
    const response = await put({
      targetUrl: "https://new.test/hook",
      headers: { "X-New": "2", host: "evil.test" },
    });
    expect(response.status).toBe(200);

    const { endpoint } = await response.json();
    expect(endpoint).toMatchObject({
      id,
      slug,
      name: "edit test",
      secret: SECRET,
      target_url: "https://new.test/hook",
      active: true,
    });
    expect(endpoint.outbound_headers).toEqual({ "x-new": "2" });
  });

  it("rejects a target that is not an http(s) url and changes nothing", async () => {
    const response = await put({ targetUrl: "ftp://nope" });
    expect(response.status).toBe(400);

    const [row] = await sql`select target_url from endpoints where id = ${id}`;
    expect(row.target_url).toBe("https://new.test/hook");
  });

  it("pauses an endpoint: senders get 404 and pending retries wait", async () => {
    expect((await put({ targetUrl: "https://new.test/hook", headers: {}, active: false })).status).toBe(200);

    expect((await sender('{"while":"paused"}')).status).toBe(404);

    // Recorded after the pause on purpose: a parallel test file's worker must never claim it.
    const { event } = await recordEvent(sql, {
      endpointId: id,
      rawBody: '{"queued":true}',
      headers: { "content-type": "application/json" },
      dedupeKey: randomUUID(),
      signatureOk: null,
      bodySha256: randomUUID(),
    });

    await runDueAttempts(sql, { fetchImpl: async () => new Response("{}", { status: 200 }) });
    expect(await attemptCount(event.id)).toBe(0);
  });

  it("clears the target url so the endpoint only inspects", async () => {
    const response = await put({ targetUrl: null, headers: {}, active: true });
    expect(response.status).toBe(200);

    const { endpoint } = await response.json();
    expect(endpoint.target_url).toBeNull();
    expect(endpoint.active).toBe(true);
  });

  it("404s an unknown id", async () => {
    const response = await put({ targetUrl: null, headers: {} }, randomUUID());
    expect(response.status).toBe(404);
  });

  it("rotates the signing secret in place: new signature 202, old one still verifies inside the grace", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const signed = (secret: string, body: string) => ({
      [SIGNATURE_HEADER]: `t=${ts},v1=${signPayload(secret, ts, body)}`,
    });
    const oldBody = JSON.stringify({ id: randomUUID() });
    const newBody = JSON.stringify({ id: randomUUID() });

    const response = await put({ targetUrl: null, headers: {}, secret: "whsec_rotated" });
    expect(response.status).toBe(200);
    expect((await response.json()).endpoint.previous_secret).toBe(SECRET);

    expect((await sender(oldBody, signed(SECRET, oldBody))).status).toBe(202);
    expect((await sender(newBody, signed("whsec_rotated", newBody))).status).toBe(202);
  });

  it("rejects the previous secret once the 24h grace has expired", async () => {
    await sql`update endpoints set previous_secret_expires_at = now() - interval '1 second' where id = ${id}`;

    const body = JSON.stringify({ id: randomUUID() });
    const ts = Math.floor(Date.now() / 1000);
    const headers = { [SIGNATURE_HEADER]: `t=${ts},v1=${signPayload(SECRET, ts, body)}` };
    expect((await sender(body, headers)).status).toBe(401);
  });

  it("rejects a non-string secret and changes nothing", async () => {
    const response = await put({ targetUrl: null, headers: {}, secret: 42 });
    expect(response.status).toBe(400);

    const [row] = await sql`select secret from endpoints where id = ${id}`;
    expect(row.secret).toBe("whsec_rotated");
  });

  it("clears the secret with null so unsigned senders are accepted", async () => {
    const response = await put({ targetUrl: null, headers: {}, secret: null });
    expect(response.status).toBe(200);
    expect((await response.json()).endpoint.secret).toBeNull();
    expect((await sender('{"unsigned":true}')).status).toBe(202);
  });

  it("refuses NUL bytes in targetUrl or secret and changes nothing", async () => {
    const before = await sql`select target_url, secret from endpoints where id = ${id}`;
    expect((await put({ targetUrl: "http://x/\u0000", headers: {} })).status).toBe(400);
    expect((await put({ targetUrl: null, headers: {}, secret: "x\u0000" })).status).toBe(400);
    const after = await sql`select target_url, secret from endpoints where id = ${id}`;
    expect(after[0]).toEqual(before[0]);
  });
});
