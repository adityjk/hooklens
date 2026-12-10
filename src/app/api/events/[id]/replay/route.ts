import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { replayEvent } from "@/lib/events";

export const dynamic = "force-dynamic";

/** POST /api/events/:id/replay — queue the same payload for delivery again. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const row = await replayEvent(getDb(), id);
  if (!row) return NextResponse.json({ error: "event not found" }, { status: 404 });
  return NextResponse.json({ event: row }, { status: 201 });
}
