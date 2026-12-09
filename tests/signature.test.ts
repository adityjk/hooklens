import { describe, expect, it } from "vitest";
import { signPayload, verifySignature } from "@/lib/signature";

const secret = "whsec_test";
const body = JSON.stringify({ id: "evt_1", amount: 4200 });
const nowMs = 1_700_000_000_000;
const timestamp = Math.floor(nowMs / 1000);

function headerFor(payload: string, ts = timestamp, key = secret) {
  return `t=${ts},v1=${signPayload(key, ts, payload)}`;
}

describe("verifySignature", () => {
  it("accepts a signature over timestamp and body", () => {
    expect(
      verifySignature({ secret, body, header: headerFor(body), nowMs }),
    ).toBe("valid");
  });

  it("rejects a body changed after signing", () => {
    expect(
      verifySignature({ secret, body: body.replace("4200", "4201"), header: headerFor(body), nowMs }),
    ).toBe("invalid");
  });

  it("rejects a replay outside the tolerance window", () => {
    expect(
      verifySignature({ secret, body, header: headerFor(body, timestamp - 301), nowMs }),
    ).toBe("stale");
  });

  it("distinguishes missing and malformed headers", () => {
    expect(verifySignature({ secret, body, header: null, nowMs })).toBe("missing");
    expect(verifySignature({ secret, body, header: "garbage", nowMs })).toBe("malformed");
    expect(verifySignature({ secret, body, header: "t=abc,v1=00", nowMs })).toBe("malformed");
  });

  it("rejects a signature made with a different secret", () => {
    expect(
      verifySignature({ secret, body, header: headerFor(body, timestamp, "whsec_other"), nowMs }),
    ).toBe("invalid");
  });
});
