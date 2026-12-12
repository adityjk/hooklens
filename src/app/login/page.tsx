import { loginAction } from "@/app/actions";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

  return (
    <main className="mx-auto w-full max-w-sm px-6 py-24">
      <h1 className="font-mono text-xl tracking-tight text-white">hooklens</h1>
      <p className="mt-2 text-sm text-zinc-400">This dashboard is password protected.</p>

      <form action={loginAction} className="mt-8 space-y-3">
        <input
          name="password"
          type="password"
          required
          autoFocus
          placeholder="admin password"
          className="w-full rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-sm text-zinc-100"
        />
        {error ? (
          <p className="font-mono text-xs text-red-300">wrong password</p>
        ) : null}
        <button
          type="submit"
          className="w-full rounded-md bg-teal-400/90 px-3 py-2 font-mono text-sm text-black hover:bg-teal-300"
        >
          sign in
        </button>
      </form>
    </main>
  );
}
