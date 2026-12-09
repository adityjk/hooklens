import postgres from "postgres";

export type Sql = ReturnType<typeof postgres>;

declare global {
  var __hooklensSql: Sql | undefined;
}

function connect(): Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return postgres(url, { max: 5, idle_timeout: 20, prepare: false });
}

export function getDb(): Sql {
  globalThis.__hooklensSql ??= connect();
  return globalThis.__hooklensSql;
}
