#!/usr/bin/env node
/**
 * The whole gate, locally: migrate -> lint -> typecheck -> test -> build.
 * Boots an embedded Postgres on demand, so it needs nothing but npm.
 * `npm run ci` and the pre-push hook both call this.
 */
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:net";

const PORT = Number(process.env.PG_PORT ?? 5439);
const env = {
  ...process.env,
  DATABASE_URL: process.env.DATABASE_URL ?? `postgres://hooklens:hooklens@127.0.0.1:${PORT}/hooklens`,
  WORKER_TOKEN: process.env.WORKER_TOKEN ?? "local-ci-token",
};

const up = () =>
  new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port: PORT }, () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
  });

async function startDb() {
  if (await up()) return null;
  console.log(`· starting embedded postgres on :${PORT}`);
  const child = spawn(process.execPath, ["scripts/dev-db.mjs"], { env, stdio: "ignore", detached: false });
  for (let i = 0; i < 60; i += 1) {
    if (await up()) return child;
    if (child.exitCode !== null) throw new Error("embedded postgres exited during startup");
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("embedded postgres did not come up in 60s");
}

function step(name, script) {
  console.log(`\n▶ ${name}`);
  const result = spawnSync("npm", ["run", script], { env, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`\n✖ gate failed at: ${name}`);
    process.exit(result.status ?? 1);
  }
}

const child = await startDb();
try {
  for (const [name, script] of [
    ["migrate", "db:migrate"],
    ["lint", "lint"],
    ["typecheck", "typecheck"],
    ["test", "test"],
    ["build", "build"],
  ]) {
    step(name, script);
  }
  console.log("\n✓ gate green");
} finally {
  child?.kill("SIGTERM");
}
