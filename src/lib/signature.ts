import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-hooklens-signature";
const DEFAULT_TOLERANCE_SECONDS = 300;

export function signPayload(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function parseSignatureHeader(header: string | null | undefined) {
  if (!header) return null;
  const parts = header.split(",").reduce<Record<string, string>>((acc, chunk) => {
    const [key, value] = chunk.split("=", 2);
    if (key && value) acc[key.trim()] = value.trim();
    return acc;
  }, {});
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || !parts.v1) return null;
  return { timestamp, signature: parts.v1 };
}

export type VerifyResult = "valid" | "missing" | "malformed" | "invalid" | "stale";

export function verifySignature(input: {
  secret: string;
  body: string;
  header: string | null | undefined;
  toleranceSeconds?: number;
  nowMs?: number;
}): VerifyResult {
  const parsed = parseSignatureHeader(input.header);
  if (!input.header) return "missing";
  if (!parsed) return "malformed";

  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const nowMs = input.nowMs ?? Date.now();
  if (Math.abs(nowMs / 1000 - parsed.timestamp) > tolerance) return "stale";

  const expected = Buffer.from(signPayload(input.secret, parsed.timestamp, input.body), "hex");
  const received = Buffer.from(parsed.signature, "hex");
  if (expected.length !== received.length) return "invalid";
  return timingSafeEqual(expected, received) ? "valid" : "invalid";
}
