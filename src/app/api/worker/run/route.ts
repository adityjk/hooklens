import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { runDueAttempts } from "@/lib/retry";

export const dynamic = "force-dynamic";

const sha256 = (value: string) => createHash("sha256").update(value).digest();

export async function POST(request: Request) {
  const token = process.env.WORKER_TOKEN;
  if (!token) return NextResponse.json({ error: "worker disabled" }, { status: 503 });
  // Hashed so both sides are the same length: an early-exit compare leaks how much of a guess matched.
  const given = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(sha256(given), sha256(`Bearer ${token}`))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const summary = await runDueAttempts(getDb(), { limit: 20 });
  return NextResponse.json(summary);
}
