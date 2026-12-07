import { serve } from "@hono/node-server";
import { startApi } from "./start";

const { app, db, env } = await startApi();

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.info(
    `[api] http://localhost:${info.port}/api  ·  db: ${
      db.driver === "pglite" ? `PGlite (${env.dataDir})` : "Postgres"
    }  ·  payments: ${env.flwSecretKey ? "Flutterwave" : "demo"}`,
  );
});

const shutdown = async () => {
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
