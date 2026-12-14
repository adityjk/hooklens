import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { updateEndpoint } from "@/lib/events";
import { cleanHeaders, cleanTargetUrl } from "@/lib/outbound";

export const dynamic = "force-dynamic";

/**
 * Replaces target url, outbound headers and the active flag — a full replace, so
 * send the current values back. Name, slug and secret are fixed at creation.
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

  const endpoint = await updateEndpoint(getDb(), id, {
    targetUrl,
    headers: cleanHeaders(body.headers),
    active: body.active !== false,
  });
  if (!endpoint) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ endpoint });
}
