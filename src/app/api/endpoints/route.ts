import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createEndpoint, isDuplicateSlug, listEndpoints } from "@/lib/events";
import { cleanHeaders, cleanTargetUrl } from "@/lib/outbound";

export const dynamic = "force-dynamic";

const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;

export async function GET() {
  return NextResponse.json({ endpoints: await listEndpoints(getDb()) });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body.name !== "string" || typeof body.slug !== "string") {
    return NextResponse.json({ error: "name and slug are required" }, { status: 400 });
  }
  // The form trims and refuses a blank name; the table's check constraint would make it a 500.
  const name = body.name.trim();
  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  // The form trims and lowercases the slug; the API must agree, so the same input is not a 400 here but a 201 there.
  const slug = body.slug.trim().toLowerCase();
  if (!SLUG.test(slug)) {
    return NextResponse.json({ error: "slug must be 2-64 chars of a-z, 0-9 and -" }, { status: 400 });
  }
  const targetUrl = body.targetUrl ? cleanTargetUrl(body.targetUrl) : null;
  if (body.targetUrl && !targetUrl) {
    return NextResponse.json({ error: "targetUrl must be an http(s) url or null" }, { status: 400 });
  }
  const secret = typeof body.secret === "string" && body.secret ? body.secret : null;
  // Postgres text holds no NUL byte; unguarded it would come back as a 500, like the ingest route fixed.
  if (name.includes("\u0000") || (targetUrl && targetUrl.includes("\u0000")) || (secret && secret.includes("\u0000"))) {
    return NextResponse.json({ error: "name, targetUrl and secret must not contain NUL bytes" }, { status: 400 });
  }

  const endpoint = await createEndpoint(getDb(), {
    name: name.slice(0, 120),
    slug,
    secret,
    targetUrl,
    headers: cleanHeaders(body.headers),
  }).catch((error: unknown) => {
    if (isDuplicateSlug(error)) return null;
    throw error;
  });
  if (!endpoint) return NextResponse.json({ error: "slug already exists" }, { status: 409 });
  return NextResponse.json({ endpoint }, { status: 201 });
}
