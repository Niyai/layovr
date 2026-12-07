// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { readFileSync } from "node:fs";
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

// The browser only ever talks to this origin; /api is forwarded to the Layovr API
// (apps/api), so staff cookies and live updates work without CORS.
const API_URL = process.env["API_URL"] ?? "http://localhost:8787";

// `npm run dev:https` (scripts/dev-cert.mjs): serve over HTTPS so phones on the same
// Wi-Fi can use the camera to scan QR codes and tickets.
const certs = new URL("../../.certs/", import.meta.url);
const https =
  process.env["HTTPS_DEV"] === "1"
    ? { key: readFileSync(new URL("key.pem", certs)), cert: readFileSync(new URL("cert.pem", certs)) }
    : undefined;

export default defineConfig({
  vite: {
    server: {
      proxy: { "/api": { target: API_URL, changeOrigin: true } },
      ...(https ? { https, host: true } : {}),
    },
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
