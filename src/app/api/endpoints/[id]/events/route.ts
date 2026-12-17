import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getEndpoint, isEventStatus, listEvents } from "@/lib/events";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sql = getDb();
  const endpoint = await getEndpoint(sql, id);
  if (!endpoint) return NextResponse.json({ error: "not found" }, { status: 404 });

  const query = new URL(request.url).searchParams;
  const status = query.get("status");
  if (status !== null && !isEventStatus(status)) {
    return NextResponse.json({ error: "status must be pending, delivered or dead" }, { status: 400 });
  }

  const limit = Math.min(Number(query.get("limit") ?? 50) || 50, 200);
  return NextResponse.json({ endpoint, events: await listEvents(sql, id, limit, status ?? undefined) });
}
