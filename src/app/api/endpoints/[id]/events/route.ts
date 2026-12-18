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
  const events = await listEvents(sql, id, limit, status ?? undefined);
  if (query.get("format") !== "csv") return NextResponse.json({ endpoint, events });

  const header = "received_at,id,status,attempts,signature_ok,body_sha256,last_status_code,last_error";
  const rows = events.map((ev) =>
    [
      new Date(ev.received_at).toISOString(),
      ev.id,
      ev.status,
      ev.attempts,
      ev.signature_ok,
      ev.body_sha256,
      ev.last_attempt?.status_code,
      ev.last_attempt?.error,
    ].map(csvCell).join(","),
  );
  return new Response([header, ...rows].join("\n") + "\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="hooklens-${endpoint.slug}-events.csv"`,
    },
  });
}

function csvCell(value: unknown) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}
