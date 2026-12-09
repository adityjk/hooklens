import { describe, expect, it } from "vitest";
import { MAX_ATTEMPTS, baseDelayMs, nextDelayMs } from "@/lib/backoff";

describe("backoff", () => {
  it("grows on every attempt and caps at the last step", () => {
    const delays = Array.from({ length: MAX_ATTEMPTS }, (_, i) => baseDelayMs(i + 1));
    expect(delays).toEqual([5_000, 30_000, 120_000, 600_000, 3_600_000]);
    expect(baseDelayMs(99)).toBe(3_600_000);
  });

  it("stays within 20% of the base delay", () => {
    expect(nextDelayMs(2, () => 0)).toBe(24_000);
    expect(nextDelayMs(2, () => 1)).toBe(36_000);
    expect(nextDelayMs(2, () => 0.5)).toBe(30_000);
  });
});
