import { describe, expect, it } from "vitest";
import { deliver } from "@/lib/retry";

/** Builds a receiver that streams `totalBytes` and counts what actually left the socket. */
function streamingFetch(totalBytes: number) {
  const state = { pulled: 0 };
  const fetchImpl = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (state.pulled >= totalBytes) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(1024));
        state.pulled += 1024;
      },
    });
    return new Response(stream, { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, state };
}

describe("response body cap", () => {
  it("stops reading once 2 KB arrived instead of draining a 5 MB reply", async () => {
    const { fetchImpl, state } = streamingFetch(5_000_000);

    const result = await deliver("http://receiver.test/hook", { headers: {}, body: "{}" }, { fetchImpl });

    expect(result.responseBody?.length).toBeLessThanOrEqual(2048);
    expect(state.pulled).toBeLessThanOrEqual(64 * 1024);
  });

  it("keeps working when the receiver has no body at all", async () => {
    const empty = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const result = await deliver("http://receiver.test/hook", { headers: {}, body: "{}" }, { fetchImpl: empty });
    expect(result.statusCode).toBe(204);
    expect(result.responseBody).toBe("");
  });

  it("survives a stream that breaks mid-reply", async () => {
    const broken = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode("partial "));
          controller.error(new Error("connection reset"));
        },
      });
      return new Response(stream, { status: 500 });
    }) as unknown as typeof fetch;

    const result = await deliver("http://receiver.test/hook", { headers: {}, body: "{}" }, { fetchImpl: broken });
    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(500);
  });
});
