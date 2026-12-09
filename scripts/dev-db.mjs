#!/usr/bin/env node
/**
 * Local Postgres without Docker: an embedded server on port 5439.
 * Useful where the Docker daemon is not available; data lives in ./.pgdata.
 */
import EmbeddedPostgres from "embedded-postgres";

const port = Number(process.env.PG_PORT ?? 5439);
const pg = new EmbeddedPostgres({
  databaseDir: new URL("../.pgdata", import.meta.url).pathname,
  user: "hooklens",
  password: "hooklens",
  port,
  persistent: true,
  autoRehydrateSymlinks: true,
});

try {
  await pg.initialise();
} catch (error) {
  const message = String(error?.message ?? error);
  if (!/already|exists|initiali[sz]ed/i.test(message)) throw error;
}

await pg.start();

try {
  await pg.createDatabase("hooklens");
  console.log("created database hooklens");
} catch (error) {
  if (error?.code !== "42P04") throw error;
}

console.log(`postgres listening on 127.0.0.1:${port}`);
console.log(`DATABASE_URL=postgres://hooklens:hooklens@127.0.0.1:${port}/hooklens`);

const shutdown = async () => {
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
