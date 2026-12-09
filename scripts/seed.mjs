#!/usr/bin/env node
// Local demo data: one signed endpoint pointed at a tiny echo server.
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const sql = postgres(url);
try {
  const [endpoint] = await sql`
    insert into endpoints (slug, name, secret, target_url)
    values ('payments-demo', 'Payments (demo)', 'whsec_demo_secret', ${process.env.SEED_TARGET_URL ?? null})
    on conflict (slug) do update set name = excluded.name
    returning *
  `;
  console.log(endpoint);
} finally {
  await sql.end();
}
