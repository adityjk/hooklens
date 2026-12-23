import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliver } from "@/lib/retry";

/** A receiver that answers its hook with a 302 to /target, which answers 200. */
const hits: string[] = [];
let server: http.Server;
let url: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    req.resume();
    if (req.url === "/hook") {
      res.writeHead(302, { location: "/target" });
      res.end();
      return;
    }
    res.writeHead(200);
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/hook`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("delivery redirects", () => {
  it("fails the attempt on a 302 instead of letting the payload be re-sent as a body-less GET", async () => {
    const result = await deliver(url, { headers: {}, body: "{}" });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(302);
    expect(hits).toEqual(["POST /hook"]);
  });
});
