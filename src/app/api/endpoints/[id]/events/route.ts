import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getEndpoint, listEvents } from "@/lib/events";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sql = getDb();
  const endpoint = await getEndpoint(sql, id);
  if (!endpoint) return NextResponse.json({ error: "not found" }, { status: 404 });

  const limit = Math.min(Number(new URL(request.url).searchParams.get("limit") ?? 50) || 50, 200);
  return NextResponse.json({ endpoint, events: await listEvents(sql, id, limit) });
}
