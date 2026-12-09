import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { createEndpoint, recordEvent } from "@/lib/events";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("recordEvent against postgres", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  let endpointId = "";

  beforeAll(async () => {
    const endpoint = await createEndpoint(sql, {
      name: "test endpoint",
      slug: `test-${randomUUID().slice(0, 8)}`,
      secret: null,
      targetUrl: null,
    });
    endpointId = endpoint.id;
  });

  afterAll(async () => {
    await sql`delete from endpoints where id = ${endpointId}`;
    await sql.end();
  });

  it("stores the first delivery and collapses byte-identical retries", async () => {
    const body = JSON.stringify({ hello: "world" });
    const sha = createHash("sha256").update(body).digest("hex");

    const first = await recordEvent(sql, {
      endpointId,
      rawBody: body,
      headers: { "content-type": "application/json" },
      dedupeKey: `sha256:${sha}`,
      signatureOk: null,
      bodySha256: sha,
    });
    const second = await recordEvent(sql, {
      endpointId,
      rawBody: body,
      headers: { "content-type": "application/json" },
      dedupeKey: `sha256:${sha}`,
      signatureOk: null,
      bodySha256: sha,
    });

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.event.id).toBe(first.event.id);

    const [{ count }] = await sql<{ count: number }[]>`
      select count(*)::int as count from events where endpoint_id = ${endpointId}
    `;
    expect(count).toBe(1);
  });

  it("keeps events with distinct idempotency keys", async () => {
    const body = JSON.stringify({ hello: "again" });
    const sha = createHash("sha256").update(body).digest("hex");
    const created = await recordEvent(sql, {
      endpointId,
      rawBody: body,
      headers: {},
      dedupeKey: "sender-key-1",
      signatureOk: true,
      bodySha256: sha,
    });
    const other = await recordEvent(sql, {
      endpointId,
      rawBody: body,
      headers: {},
      dedupeKey: "sender-key-2",
      signatureOk: true,
      bodySha256: sha,
    });
    expect(created.duplicate).toBe(false);
    expect(other.duplicate).toBe(false);
    expect(other.event.id).not.toBe(created.event.id);
  });
});
