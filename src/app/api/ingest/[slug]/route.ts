import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getEndpointBySlug, recordEvent } from "@/lib/events";
import { SIGNATURE_HEADER, verifySignature } from "@/lib/signature";

export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 1_000_000;

/**
 * `request.text()` would buffer a 500 MB upload before the size check. A declared
 * content-length is refused outright; a chunked body is cut off at the cap and the
 * rest cancelled, so the unauthenticated route never holds more than 1 MB.
 */
async function readCapped(request: Request, cap: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) return null;
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Postgres text holds no NUL byte, and decoding a non-UTF-8 body with replacement
 * characters would store a payload that no longer matches its own hash or the
 * sender's signature. Refuse both instead of handing Postgres the throw.
 */
function storableText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return text.includes("\0") ? null : text;
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const sql = getDb();
  const endpoint = await getEndpointBySlug(sql, slug);
  if (!endpoint || !endpoint.active) {
    return NextResponse.json({ error: "unknown endpoint" }, { status: 404 });
  }

  const bytes = await readCapped(request, MAX_BODY_BYTES);
  if (bytes === null) {
    return NextResponse.json({ error: "payload too large" }, { status: 413 });
  }
  const rawBody = storableText(bytes);
  if (rawBody === null) {
    return NextResponse.json({ error: "body must be UTF-8 text without NUL bytes" }, { status: 400 });
  }

  const headers = Object.fromEntries(request.headers.entries());
  let signatureOk: boolean | null = null;
  if (endpoint.secret) {
    const sigHeader = headers[SIGNATURE_HEADER];
    let result = verifySignature({ secret: endpoint.secret, body: rawBody, header: sigHeader });
    // A recent rotation keeps the previous secret valid for 24 hours so senders can switch over.
    const graceUntil = endpoint.previous_secret_expires_at
      ? new Date(endpoint.previous_secret_expires_at).getTime()
      : 0;
    if (result === "invalid" && endpoint.previous_secret && Date.now() < graceUntil) {
      result = verifySignature({ secret: endpoint.previous_secret, body: rawBody, header: sigHeader });
    }
    signatureOk = result === "valid";
    if (!signatureOk) {
      return NextResponse.json({ error: `signature ${result}` }, { status: 401 });
    }
  }

  // Sender-provided idempotency key wins; otherwise the payload hash makes a
  // retry of the same bytes a no-op instead of a duplicate event.
  const bodySha256 = createHash("sha256").update(rawBody).digest("hex");
  const dedupeKey = headers["x-idempotency-key"]?.slice(0, 200) || `sha256:${bodySha256}`;

  const { event, duplicate } = await recordEvent(sql, {
    endpointId: endpoint.id,
    rawBody,
    headers,
    dedupeKey,
    signatureOk,
    bodySha256,
    method: request.method,
  });

  const traceId = randomUUID();
  return NextResponse.json(
    { id: event.id, duplicate, traceId },
    { status: duplicate ? 200 : 202, headers: { "x-trace-id": traceId } },
  );
}
