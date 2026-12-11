import { describe, expect, it } from "vitest";
import { workerIntervalMs } from "@/instrumentation";

describe("in-process worker schedule", () => {
  it("stays off unless a positive interval is configured", () => {
    expect(workerIntervalMs({})).toBe(0);
    expect(workerIntervalMs({ WORKER_INTERVAL_MS: "0" })).toBe(0);
    expect(workerIntervalMs({ WORKER_INTERVAL_MS: "-5" })).toBe(0);
    expect(workerIntervalMs({ WORKER_INTERVAL_MS: "soon" })).toBe(0);
  });

  it("reads a real interval", () => {
    expect(workerIntervalMs({ WORKER_INTERVAL_MS: "2500" })).toBe(2500);
  });
});
