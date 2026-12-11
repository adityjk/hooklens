/**
 * The worker used to run only when someone POSTed /api/worker/run. Starting the
 * server is enough now: one interval inside the server process, disabled unless
 * WORKER_INTERVAL_MS is set, so tests and the gate never deliver anything.
 */
export function workerIntervalMs(env: Record<string, string | undefined>): number {
  const ms = Number(env.WORKER_INTERVAL_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const intervalMs = workerIntervalMs(process.env);
  if (!intervalMs) return;

  const { getDb } = await import("./lib/db");
  const { runDueAttempts } = await import("./lib/retry");
  const sql = getDb();

  // shortcut: one loop per server process, no queue — several processes fall
  // back on the claim lease (each due event is still delivered once).
  let running = false;
  const tick = async () => {
    if (running) return; // a slow receiver must not stack ticks
    running = true;
    try {
      const summary = await runDueAttempts(sql, { limit: 20 });
      if (summary.claimed > 0) console.log("[worker]", JSON.stringify(summary));
    } catch (error) {
      console.error("[worker] tick failed:", error);
    } finally {
      running = false;
    }
  };

  setInterval(tick, intervalMs).unref();
  console.log(`[worker] delivering due events every ${intervalMs} ms`);
}
