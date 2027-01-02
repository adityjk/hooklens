import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { POST } from "@/app/api/endpoints/route";
import { isDuplicateSlug } from "@/lib/events";

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("POST /api/endpoints", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  const slug = `dup-${randomUUID().slice(0, 8)}`;

  afterAll(async () => {
    await sql`delete from endpoints where slug = ${slug}`;
    await sql.end();
  });

  function create(body: unknown) {
    return POST(
      new Request("http://localhost/api/endpoints", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  it("creates once and answers 409 for a duplicate slug", async () => {
    expect((await create({ name: "first", slug })).status).toBe(201);

    const duplicate = await create({ name: "second", slug });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "slug already exists" });

    const [row] = await sql`select count(*)::int as n from endpoints where slug = ${slug}`;
    expect(row.n).toBe(1);
  });

  it("still refuses an invalid slug with 400", async () => {
    expect((await create({ name: "bad", slug: "Not A Slug" })).status).toBe(400);
  });

  it("refuses a blank name with 400 and stores no row", async () => {
    const blankSlug = `blank-${randomUUID().slice(0, 8)}`;
    expect((await create({ name: "", slug: blankSlug })).status).toBe(400);
    expect((await create({ name: "   ", slug: blankSlug })).status).toBe(400);
    const [row] = await sql`select count(*)::int as n from endpoints where slug = ${blankSlug}`;
    expect(row.n).toBe(0);
  });

  it("refuses NUL bytes in name, secret or targetUrl with 400 and stores no row", async () => {
    const nulSlug = `nul-${randomUUID().slice(0, 8)}`;
    expect((await create({ name: "a\u0000b", slug: nulSlug })).status).toBe(400);
    expect((await create({ name: "ok", slug: nulSlug, secret: "s\u0000" })).status).toBe(400);
    expect((await create({ name: "ok", slug: nulSlug, targetUrl: "http://x/\u0000" })).status).toBe(400);
    const [row] = await sql`select count(*)::int as n from endpoints where slug = ${nulSlug}`;
    expect(row.n).toBe(0);
  });

  it("trims and lowercases the slug, like the create form", async () => {
    const slug = `Norm-${randomUUID().slice(0, 8)}`;
    const created = await create({ name: "ok", slug: `  ${slug}  ` });
    expect(created.status).toBe(201);
    expect((await created.json()).endpoint.slug).toBe(slug.toLowerCase());

    // The unpadded form — what the create form sends — must hit the same row.
    expect((await create({ name: "ok", slug: slug.toLowerCase() })).status).toBe(409);

    await sql`delete from endpoints where slug = ${slug.toLowerCase()}`;
  });

  it("only recognises the Postgres unique_violation code", () => {
    expect(isDuplicateSlug({ code: "23505" })).toBe(true);
    expect(isDuplicateSlug(new Error("boom"))).toBe(false);
    expect(isDuplicateSlug(null)).toBe(false);
  });
});
