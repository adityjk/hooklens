import Link from "next/link";
import { createEndpointAction, logoutAction } from "./actions";
import { getDb } from "@/lib/db";
import { listEndpoints } from "@/lib/events";
import { authEnabled } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const endpoints = await listEndpoints(getDb());

  return (
    <main className="mx-auto w-full max-w-4xl px-6 py-12">
      <header className="mb-10 flex items-end justify-between gap-6">
        <div>
          <h1 className="font-mono text-2xl tracking-tight text-white">hooklens</h1>
          <p className="mt-2 max-w-lg text-sm text-zinc-400">
            Receive signed webhooks, inspect every delivery, and watch retries back off until they
            succeed or land in the dead-letter pile.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <a
            href="https://github.com/adityjk/hooklens"
            className="font-mono text-xs text-zinc-500 hover:text-teal-300"
          >
            source ↗
          </a>
          {authEnabled() ? (
            <form action={logoutAction}>
              <button className="font-mono text-xs text-zinc-500 hover:text-teal-300">sign out</button>
            </form>
          ) : null}
        </div>
      </header>

      {error ? (
        <p className="mb-6 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 font-mono text-xs text-red-300">
          {error === "slug-taken"
            ? "that slug is already taken"
            : error === "bad-target"
              ? "target URL must be an http(s) url"
              : "slug must be 2–64 lowercase letters, digits or dashes"}
        </p>
      ) : null}

      <section className="mb-12 grid gap-8 md:grid-cols-[1fr_320px]">
        <div>
          <h2 className="mb-3 font-mono text-xs uppercase tracking-widest text-zinc-500">
            endpoints
          </h2>
          {endpoints.length === 0 ? (
            <p className="rounded-md border border-white/10 bg-white/[0.02] px-4 py-6 text-sm text-zinc-500">
              No endpoints yet. Create one, then POST anything to
              <code className="ml-1 font-mono text-teal-300">/api/ingest/&lt;slug&gt;</code>.
            </p>
          ) : (
            <ul className="divide-y divide-white/5 rounded-md border border-white/10 bg-white/[0.02]">
              {endpoints.map((endpoint) => (
                <li key={endpoint.id}>
                  <Link
                    href={`/e/${endpoint.id}`}
                    className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-white/[0.03]"
                  >
                    <span>
                      <span className="block text-sm text-zinc-100">
                        {endpoint.name}
                        {endpoint.active ? null : (
                          <span className="ml-2 font-mono text-[10px] uppercase tracking-wide text-zinc-500">
                            paused
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-xs text-zinc-500">/{endpoint.slug}</span>
                    </span>
                    <span className="text-right font-mono text-xs text-zinc-400">
                      {endpoint.pending_count > 0 ? (
                        <span className="text-amber-300">{endpoint.pending_count} pending</span>
                      ) : (
                        <span className="text-teal-300">clear</span>
                      )}
                      <span className="block text-zinc-600">{endpoint.event_count} events</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <form
          action={createEndpointAction}
          className="h-fit space-y-3 rounded-md border border-white/10 bg-white/[0.02] p-4"
        >
          <h2 className="font-mono text-xs uppercase tracking-widest text-zinc-500">new endpoint</h2>
          <input
            name="name"
            required
            maxLength={120}
            placeholder="Payments"
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 text-sm outline-none focus:border-teal-400/60"
          />
          <input
            name="slug"
            required
            pattern="[a-z0-9][a-z0-9-]{1,63}"
            placeholder="payments"
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none focus:border-teal-400/60"
          />
          <input
            name="secret"
            placeholder="signing secret (optional)"
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none focus:border-teal-400/60"
          />
          <input
            name="targetUrl"
            type="url"
            placeholder="https://example.com/webhook (optional)"
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none focus:border-teal-400/60"
          />
          <textarea
            name="headers"
            rows={2}
            placeholder={"X-Api-Key: abc123 (one per line, optional)"}
            className="w-full rounded border border-white/10 bg-black/40 px-3 py-2 font-mono text-sm outline-none focus:border-teal-400/60"
          />
          <button
            type="submit"
            className="w-full rounded bg-teal-400/90 px-3 py-2 font-mono text-sm text-black hover:bg-teal-300"
          >
            create
          </button>
          <p className="text-[11px] leading-relaxed text-zinc-500">
            A secret turns on HMAC verification. A target URL turns on retrying delivery; extra
            headers are sent with each attempt.
          </p>
        </form>
      </section>
    </main>
  );
}
