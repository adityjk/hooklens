import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { GET as eventsRoute } from "@/app/api/endpoints/[id]/events/route";
import { PUT as updateRoute } from "@/app/api/endpoints/[id]/route";
import { POST as replayRoute } from "@/app/api/events/[id]/replay/route";
import { getEndpoint, replayEvent, updateEndpoint } from "@/lib/events";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

// A path id that is not a uuid used to hit Postgres as an invalid uuid and answer 500.
suite("malformed ids", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });

  afterAll(async () => {
    await sql.end();
  });

  it("the library treats them as unknown", async () => {
    expect(await getEndpoint(sql, "nope")).toBeNull();
    expect(await updateEndpoint(sql, "nope", { targetUrl: null, headers: {}, active: true })).toBeNull();
    expect(await replayEvent(sql, "nope")).toBeNull();
  });

  it("the events route answers 404", async () => {
    const response = await eventsRoute(new Request("http://localhost/api/endpoints/nope/events"), {
      params: Promise.resolve({ id: "nope" }),
    });
    expect(response.status).toBe(404);
  });

  it("the update route answers 404", async () => {
    const response = await updateRoute(
      new Request("http://localhost/api/endpoints/nope", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetUrl: null, headers: {}, active: true }),
      }),
      { params: Promise.resolve({ id: "nope" }) },
    );
    expect(response.status).toBe(404);
  });

  it("the replay route answers 404", async () => {
    const response = await replayRoute(new Request("http://localhost/api/events/nope/replay", { method: "POST" }), {
      params: Promise.resolve({ id: "nope" }),
    });
    expect(response.status).toBe(404);
  });
});
