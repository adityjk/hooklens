import http from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { createEndpoint, recordEvent } from "@/lib/events";
import { runDueAttempts } from "@/lib/retry";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

/** Sender headers as ingest stores them: a chunked upload also carries transfer-encoding. */
suite("sender headers at delivery time", () => {
  const sql = postgres(url ?? "", { max: 4, prepare: false });
  let endpointId = "";
  let server: http.Server;
  let received: http.IncomingHttpHeaders = {};

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      received = req.headers;
      req.resume();
      res.writeHead(200);
      res.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const endpoint = await createEndpoint(sql, {
      name: "sender headers test",
      slug: `sender-${randomUUID().slice(0, 8)}`,
      secret: null,
      targetUrl: `http://127.0.0.1:${port}/hook`,
    });
    endpointId = endpoint.id;
  });

  afterAll(async () => {
    await sql`delete from endpoints where id = ${endpointId}`;
    await sql.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("delivers an event whose sender sent transfer-encoding and expect, keeping its other headers", async () => {
    const dedupeKey = randomUUID();
    await recordEvent(sql, {
      endpointId,
      rawBody: JSON.stringify({ dedupeKey }),
      headers: {
        "transfer-encoding": "chunked",
        expect: "100-continue",
        host: "localhost:3000",
        "content-type": "application/json",
        "x-idempotency-key": dedupeKey,
      },
      dedupeKey,
      signatureOk: null,
      bodySha256: dedupeKey,
    });

    const summary = await runDueAttempts(sql);

    expect(summary).toEqual({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(received["x-idempotency-key"]).toBe(dedupeKey);
  });
});
