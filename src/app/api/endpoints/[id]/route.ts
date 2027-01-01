import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { updateEndpoint } from "@/lib/events";
import { cleanHeaders, cleanTargetUrl } from "@/lib/outbound";

export const dynamic = "force-dynamic";

/**
 * Replaces target url, outbound headers and the active flag — a full replace, so
 * send the current values back. Name and slug are fixed at creation; an optional
 * `secret` rotates the signing secret, `null` clears it, omitted keeps it.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "json body required" }, { status: 400 });
  }

  const targetUrl = body.targetUrl == null ? null : cleanTargetUrl(body.targetUrl);
  if (body.targetUrl != null && !targetUrl) {
    return NextResponse.json({ error: "targetUrl must be an http(s) url or null" }, { status: 400 });
  }

  if (body.secret !== undefined && body.secret !== null && typeof body.secret !== "string") {
    return NextResponse.json({ error: "secret must be a string or null" }, { status: 400 });
  }
  const secret = body.secret === undefined ? undefined : typeof body.secret === "string" ? body.secret.trim() || null : null;
  // Postgres text holds no NUL byte; unguarded it would come back as a 500, like the ingest route fixed.
  if ((targetUrl && targetUrl.includes("\u0000")) || (secret && secret.includes("\u0000"))) {
    return NextResponse.json({ error: "targetUrl and secret must not contain NUL bytes" }, { status: 400 });
  }

  const endpoint = await updateEndpoint(getDb(), id, {
    targetUrl,
    headers: cleanHeaders(body.headers),
    active: body.active !== false,
    secret,
  });
  if (!endpoint) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ endpoint });
}
