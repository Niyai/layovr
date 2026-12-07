import { createApp } from "./app";
import { openDb, type Db } from "./db/client";
import { migrate } from "./db/migrate";
import { isEmpty, seed } from "./db/seed";
import { loadEnv, type Env } from "./lib/env";
import { flutterwave } from "./lib/flutterwave";

/**
 * Opens the database, applies migrations, loads demo data into an empty
 * database (unless SEED_ON_EMPTY=false), and builds the Hono app. Used by the
 * API dev server (index.ts) and by the one-process production server
 * (scripts/serve.mjs), which mounts it under /api next to the website.
 */
export async function startApi(): Promise<{ app: ReturnType<typeof createApp>; db: Db; env: Env }> {
  const env = loadEnv();
  const db = await openDb({ databaseUrl: env.databaseUrl, dataDir: env.dataDir });

  const applied = await migrate(db);
  if (applied.length) console.info(`[db] applied ${applied.join(", ")}`);
  if (env.seedOnEmpty && (await isEmpty(db))) {
    await seed(db);
    console.info("[db] seeded demo data");
  }

  const app = createApp({
    db,
    env,
    gateway: env.flwSecretKey ? flutterwave(env.flwSecretKey) : null,
  });
  return { app, db, env };
}
