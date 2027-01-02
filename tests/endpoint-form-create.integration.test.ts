import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";

// The dashboard form is a server action; `redirect` throws in Next, so the mock throws too.
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { createEndpointAction } = await import("@/app/actions");

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("create endpoint form", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  const slugs: string[] = [];

  afterAll(async () => {
    await sql`delete from endpoints where slug in ${sql(slugs)}`;
    await sql.end();
  });

  function form(fields: Record<string, string>) {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  }

  async function submit(fields: Record<string, string>) {
    try {
      await createEndpointAction(form(fields));
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  it("refuses a non-http target url and stores nothing", async () => {
    const slug = `form-bad-${randomUUID().slice(0, 8)}`;
    slugs.push(slug);

    expect(await submit({ name: "bad target", slug, targetUrl: "ftp://example.com/hook" })).toBe(
      "NEXT_REDIRECT:/?error=bad-target",
    );
    const [row] = await sql`select count(*)::int as n from endpoints where slug = ${slug}`;
    expect(row.n).toBe(0);
  });

  it("stores an http target url and opens the endpoint page", async () => {
    const slug = `form-ok-${randomUUID().slice(0, 8)}`;
    slugs.push(slug);

    const message = await submit({ name: "ok target", slug, targetUrl: "https://example.com/hook" });
    const [row] = await sql`select id, target_url from endpoints where slug = ${slug}`;
    expect(message).toBe(`NEXT_REDIRECT:/e/${row.id}`);
    expect(row.target_url).toBe("https://example.com/hook");
  });

  it("redirects back with slug-taken when the slug is already used", async () => {
    const slug = `form-dup-${randomUUID().slice(0, 8)}`;
    slugs.push(slug);

    const first = await submit({ name: "first", slug, targetUrl: "https://example.com/hook" });
    expect(first).toMatch(/^NEXT_REDIRECT:\/e\//);

    const second = await submit({ name: "second", slug, targetUrl: "https://example.com/hook" });
    expect(second).toBe("NEXT_REDIRECT:/?error=slug-taken");

    const [row] = await sql`select count(*)::int as n from endpoints where slug = ${slug}`;
    expect(row.n).toBe(1);
  });
});
