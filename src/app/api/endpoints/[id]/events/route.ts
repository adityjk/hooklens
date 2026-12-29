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

  const requestedLimit = Number(query.get("limit") || 50);
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.floor(requestedLimit), 1), 200) : 50;
  const events = await listEvents(sql, id, limit, status ?? undefined);
  if (query.get("format") !== "csv") return NextResponse.json({ endpoint, events });

  if (query.get("rows") === "attempts") {
    const header = "event_id,attempt_no,attempted_at,status_code,duration_ms,error,response_body";
    const rows = events.flatMap((ev) =>
      (ev.attempts_history ?? []).map((a) =>
        [
          ev.id,
          a.attempt_no,
          new Date(a.attempted_at).toISOString(),
          a.status_code,
          a.duration_ms,
          a.error,
          a.response_body,
        ].map(csvCell).join(","),
      ),
    );
    return csv([header, ...rows].join("\n") + "\n", `hooklens-${endpoint.slug}-attempts.csv`);
  }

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
  return csv([header, ...rows].join("\n") + "\n", `hooklens-${endpoint.slug}-events.csv`);
}

function csv(body: string, filename: string) {
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
    },
  });
}

function csvCell(value: unknown) {
  const text = String(value ?? "");
  // A leading = + - @ (or tab/CR) is a spreadsheet formula; the quote keeps Excel from running a receiver's reply.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
