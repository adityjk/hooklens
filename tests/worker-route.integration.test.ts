import { afterEach, describe, expect, it } from "vitest";
import { POST as workerRoute } from "@/app/api/worker/run/route";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

const TOKEN = "worker-route-test-token";
const original = process.env.WORKER_TOKEN;

afterEach(() => {
  if (original === undefined) delete process.env.WORKER_TOKEN;
  else process.env.WORKER_TOKEN = original;
});

function run(authorization?: string) {
  return workerRoute(
    new Request("http://localhost/api/worker/run", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }),
  );
}

suite("worker route auth", () => {
  it("answers 503 while no WORKER_TOKEN is configured", async () => {
    delete process.env.WORKER_TOKEN;
    expect((await run(`Bearer ${TOKEN}`)).status).toBe(503);
  });

  it("answers 401 for a missing or wrong bearer token", async () => {
    process.env.WORKER_TOKEN = TOKEN;
    expect((await run()).status).toBe(401);
    expect((await run("Bearer not-the-token")).status).toBe(401);
    expect((await run(`Bearer ${TOKEN}extra`)).status).toBe(401);
    expect((await run(TOKEN)).status).toBe(401);
  });

  it("runs the worker for the right token", async () => {
    process.env.WORKER_TOKEN = TOKEN;
    const response = await run(`Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    const summary = await response.json();
    expect(Object.keys(summary).sort()).toEqual(["claimed", "dead", "delivered", "retried"]);
  });
});
