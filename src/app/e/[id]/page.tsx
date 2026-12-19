import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { getEndpoint, isEventStatus, listEvents } from "@/lib/events";
import { replayEventAction, updateEndpointAction } from "@/app/actions";

export const dynamic = "force-dynamic";

export default async function EndpointPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; status?: string }>;
}) {
  const { id } = await params;
  const { error, status: rawStatus } = await searchParams;
  const status = rawStatus && isEventStatus(rawStatus) ? rawStatus : undefined;
  const sql = getDb();
  const endpoint = await getEndpoint(sql, id);
  if (!endpoint) notFound();
  const events = await listEvents(sql, endpoint.id, 100, status);

  return (
    <main className="mx-auto w-full max-w-4xl px-6 py-12">
      <Link href="/" className="font-mono text-xs text-zinc-500 hover:text-teal-300">
        ← all endpoints
      </Link>

      <header className="mt-4 mb-8">
        <h1 className="text-xl text-white">
          {endpoint.name}
          {endpoint.active ? null : (
            <span className="ml-2 rounded border border-zinc-500/40 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-zinc-400">
              paused
            </span>
          )}
        </h1>
        <dl className="mt-3 space-y-1 font-mono text-xs text-zinc-500">
          <div>
            ingest → <span className="text-teal-300">POST /api/ingest/{endpoint.slug}</span>
          </div>
          <div>
            verify →{" "}
            {endpoint.secret ? (
              <span className="text-teal-300">hmac-sha256, 300s tolerance</span>
            ) : (
              <span className="text-zinc-600">unsigned (no secret)</span>
            )}
          </div>
          <div>
            deliver →{" "}
            {endpoint.target_url ? (
              <span className="text-zinc-300">{endpoint.target_url}</span>
            ) : (
              <span className="text-zinc-600">no target url (inspect only)</span>
            )}
          </div>
          {Object.keys(endpoint.outbound_headers ?? {}).length > 0 ? (
            <div>
              extra headers →{" "}
              <span className="text-zinc-300">{Object.keys(endpoint.outbound_headers).join(", ")}</span>
            </div>
          ) : null}
        </dl>
      </header>

      {error === "bad-target" ? (
        <p className="mb-6 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 font-mono text-xs text-red-300">
          target url must start with http:// or https:// — leave it empty to inspect only
        </p>
      ) : null}

      <details className="mb-8 rounded-md border border-white/10 bg-white/[0.02]">
        <summary className="cursor-pointer px-4 py-3 font-mono text-xs uppercase tracking-widest text-zinc-500">
          edit endpoint
        </summary>
        <form action={updateEndpointAction} className="space-y-3 border-t border-white/5 px-4 py-4">
          <input type="hidden" name="endpointId" value={endpoint.id} />
          <input
            name="targetUrl"
            type="url"
            defaultValue={endpoint.target_url ?? ""}
            placeholder="https://example.com/webhook (empty = inspect only)"
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none focus:border-teal-400/60"
          />
          <textarea
            name="headers"
            rows={3}
            defaultValue={headerLines(endpoint.outbound_headers)}
            placeholder="X-Api-Key: *** (one per line, empty = none)"
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none focus:border-teal-400/60"
          />
          <input
            name="secret"
            type="password"
            autoComplete="new-password"
            placeholder="new signing secret (blank = keep current)"
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none focus:border-teal-400/60"
          />
          <label className="flex items-center gap-2 font-mono text-xs text-zinc-400">
            <input type="checkbox" name="active" defaultChecked={endpoint.active} />
            accept new deliveries and retries
          </label>
          <button
            type="submit"
            className="rounded bg-teal-400/90 px-3 py-2 font-mono text-sm text-black hover:bg-teal-300"
          >
            save
          </button>
          <p className="text-[11px] leading-relaxed text-zinc-500">
            Saving replaces the target and the extra headers; a new secret replaces the signing secret
            (blank keeps it) and the old one keeps verifying for 24 hours. The slug cannot change. A
            paused endpoint answers senders with 404 and holds pending retries until it is resumed.
          </p>
        </form>
      </details>

      <h2 className="mb-3 font-mono text-xs uppercase tracking-widest text-zinc-500">events</h2>
      <div className="mb-3 flex gap-3 font-mono text-xs">
        {[undefined, "pending", "delivered", "dead"].map((option) => (
          <Link
            key={option ?? "all"}
            href={option ? `/e/${endpoint.id}?status=${option}` : `/e/${endpoint.id}`}
            className={option === status ? "text-teal-300" : "text-zinc-500 hover:text-teal-300"}
          >
            {option ?? "all"}
          </Link>
        ))}
        <span className="ml-auto flex gap-3">
          <a
            href={`/api/endpoints/${endpoint.id}/events?format=csv${status ? `&status=${status}` : ""}`}
            className="text-zinc-500 hover:text-teal-300"
          >
            export csv
          </a>
          <a
            href={`/api/endpoints/${endpoint.id}/events?format=csv&rows=attempts${status ? `&status=${status}` : ""}`}
            className="text-zinc-500 hover:text-teal-300"
          >
            export attempts csv
          </a>
        </span>
      </div>
      {events.length === 0 ? (
        <p className="rounded-md border border-white/10 bg-white/[0.02] px-4 py-6 text-sm text-zinc-500">
          Nothing received yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {events.map((event) => (
            <li key={event.id} className="rounded-md border border-white/10 bg-white/[0.02]">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-3 font-mono text-xs">
                  <StatusPill status={event.status} />
                  <span className="text-zinc-400">{new Date(event.received_at).toISOString()}</span>
                  <span className="text-zinc-600">{event.body_sha256.slice(0, 12)}</span>
                  {event.signature_ok === false ? (
                    <span className="text-red-400">bad signature</span>
                  ) : null}
                  <span className="ml-auto flex items-center gap-3 text-zinc-500">
                    {event.replayed_from ? <span className="text-sky-300">replayed</span> : null}
                    <span>attempts {event.attempts}</span>
                    <form action={replayEventAction}>
                      <input type="hidden" name="eventId" value={event.id} />
                      <input type="hidden" name="endpointId" value={endpoint.id} />
                      <button
                        type="submit"
                        className="rounded border border-white/15 px-2 py-0.5 text-zinc-300 hover:border-teal-400/60 hover:text-teal-300"
                      >
                        kirim ulang
                      </button>
                    </form>
                  </span>
                </summary>
                <div className="border-t border-white/5 px-4 py-3">
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-zinc-300">
                    {prettyBody(event.body)}
                  </pre>
                  {event.attempts_history?.length ? (
                    <div className="mt-3 space-y-2 border-t border-white/5 pt-3 font-mono text-[11px] text-zinc-400">
                      <div className="text-zinc-500">attempts</div>
                      {event.attempts_history.map((attempt) => (
                        <div key={attempt.attempt_no}>
                          <div>
                            #{attempt.attempt_no} · {attempt.status_code ?? "—"} ·{" "}
                            {attempt.duration_ms ?? 0}ms
                            {attempt.error ? (
                              <span className="text-red-400"> · {attempt.error}</span>
                            ) : null}
                          </div>
                          {attempt.response_body ? (
                            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-zinc-500">
                              {attempt.response_body}
                            </pre>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function headerLines(headers: Record<string, string>) {
  return Object.entries(headers ?? {}).map(([name, value]) => `${name}: ${value}`).join("\n");
}

function prettyBody(body: string) {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

function StatusPill({ status }: { status: "pending" | "delivered" | "dead" }) {
  const tone =
    status === "delivered"
      ? "border-teal-400/30 bg-teal-400/10 text-teal-300"
      : status === "dead"
        ? "border-red-500/30 bg-red-500/10 text-red-300"
        : "border-amber-400/30 bg-amber-400/10 text-amber-300";
  return (
    <span className={`rounded border px-2 py-0.5 uppercase tracking-wide ${tone}`}>{status}</span>
  );
}
