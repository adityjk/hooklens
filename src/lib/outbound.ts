/**
 * Outbound headers are operator input, so they are validated before they reach
 * `fetch`: an invalid name or value throws at delivery time, which would look
 * like the receiver is down.
 */
const NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
/** fetch sets these itself or refuses them (undici throws on transfer-encoding and expect). */
const RESERVED = new Set(["host", "content-length", "connection", "transfer-encoding", "expect"]);

/** Sender headers are stored as they arrived; drop the ones fetch refuses so a chunked sender still delivers. */
export function forwardableHeaders(input: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(input).filter(([name]) => !RESERVED.has(name.toLowerCase())));
}
const MAX_HEADERS = 20;
const MAX_VALUE = 1024;

export function cleanHeaders(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object") return {};
  const out: Record<string, string> = {};
  for (const [rawName, rawValue] of Object.entries(input as Record<string, unknown>).slice(0, MAX_HEADERS)) {
    const name = rawName.trim().toLowerCase();
    const value = typeof rawValue === "string" ? rawValue.trim() : "";
    if (!NAME.test(name) || RESERVED.has(name) || !value) continue;
    // A NUL byte is valid JSON (so it would survive storage) but fetch refuses it at delivery time.
    if (value.length > MAX_VALUE || /[\r\n\u0000]/.test(value)) continue;
    out[name] = value;
  }
  return out;
}

/** Only http(s) reaches `fetch`; anything else throws at delivery time and reads as a dead receiver. */
export function cleanTargetUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  return /^https?:\/\/\S+$/i.test(value) ? value : null;
}

/** One `Name: value` per line, as the endpoint form's textarea collects it. */
export function parseHeaderLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf(":");
    if (at < 0) continue;
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (name && value) out[name] = value;
  }
  return out;
}
