import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getEndpointBySlug, recordEvent } from "@/lib/events";
import { SIGNATURE_HEADER, verifySignature } from "@/lib/signature";

export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 1_000_000;

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const sql = getDb();
  const endpoint = await getEndpointBySlug(sql, slug);
  if (!endpoint || !endpoint.active) {
    return NextResponse.json({ error: "unknown endpoint" }, { status: 404 });
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload too large" }, { status: 413 });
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
