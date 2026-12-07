// Production server: the website and the API in one Node process, for hosts that
// run a single Node app (Hostinger web hosting). Requests to /api go to the API
// (apps/api, run from its TypeScript source with tsx); everything else goes to
// the website build (apps/web/.output, built with NITRO_PRESET=node-middleware).
//
//   npm run build:prod && npm run start:prod
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { register } from "tsx/esm/api";

// Production by default (secure cookies, no demo reset, SESSION_SECRET required). Set here,
// not on the host, so the host's build still installs the build tools (devDependencies).
process.env.NODE_ENV ??= "production";
if (!process.env.DATABASE_URL) {
  console.warn("[tendant] DATABASE_URL is not set: using a local PGlite folder, which most hosts wipe on every deploy.");
}

const port = Number(process.env.PORT ?? 3000);
// The website's server asks the API about editor links; here that's this same process.
process.env.API_URL ??= `http://127.0.0.1:${port}`;

register();
const { startApi } = await import("../apps/api/src/start.ts");
const { app, db, env } = await startApi();
const api = getRequestListener(app.fetch);
const { middleware: web } = await import("../apps/web/.output/server/index.mjs");

// The handler build doesn't serve the website's files (scripts, styles, images): do it here.
const PUBLIC = fileURLToPath(new URL("../apps/web/.output/public/", import.meta.url));
const TYPES = {
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
};
function staticFile(req, res, path) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  let rel;
  try {
    rel = normalize(decodeURIComponent(path.split("?")[0])).replace(/^([/\\])+/, "");
  } catch {
    return false;
  }
  if (!rel || rel.startsWith("..")) return false;
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return false;
  let st;
  try {
    st = statSync(file);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  res.writeHead(200, {
    "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": st.size,
    // Files under /assets/ have a content hash in their name, so they never change.
    "cache-control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "public, max-age=3600",
  });
  if (req.method === "HEAD") res.end();
  else createReadStream(file).pipe(res);
  return true;
}

const server = createServer((req, res) => {
  const path = req.url ?? "/";
  if (path === "/api" || path.startsWith("/api/") || path.startsWith("/api?")) api(req, res);
  else if (!staticFile(req, res, path)) web(req, res);
});
// Live-update streams end by themselves after 100 s; don't let Node cut them sooner.
server.requestTimeout = 0;
server.listen(port, () => {
  console.info(
    `[tendant] http://localhost:${port}  ·  db: ${db.driver === "pglite" ? "PGlite" : "Postgres"}  ·  payments: ${env.flwSecretKey ? "Flutterwave" : "demo"}`,
  );
});

const shutdown = async () => {
  server.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
