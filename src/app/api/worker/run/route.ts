import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { runDueAttempts } from "@/lib/retry";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = process.env.WORKER_TOKEN;
  if (!token) return NextResponse.json({ error: "worker disabled" }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${token}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const summary = await runDueAttempts(getDb(), { limit: 20 });
  return NextResponse.json(summary);
}
