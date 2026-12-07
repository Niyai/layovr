import handler, { createServerEntry } from "@tanstack/react-start/server-entry";

/**
 * Server entry with a small SSR error wrapper: if rendering throws, the
 * visitor gets a friendly page instead of a blank 500.
 *
 * Editor link pages (/edit/<token>) also get their framing rules here: only the
 * sites named on the link may show them in an iframe, and the token in the
 * address is never sent to other sites as a referrer.
 */

const API_URL = (typeof process !== "undefined" && process.env["API_URL"]) || "http://localhost:8787";

async function frameAncestors(token: string): Promise<string> {
  try {
    const res = await fetch(`${API_URL}/api/edit/${encodeURIComponent(token)}/frame`, { signal: AbortSignal.timeout(2000) });
    const { origins } = (await res.json()) as { origins?: string[] };
    return ["'self'", ...(origins ?? []).filter((o) => /^https?:\/\/[^\s;'"]+$/.test(o))].join(" ");
  } catch {
    return "'self'";
  }
}

export default createServerEntry({
  async fetch(request) {
    try {
      const res = await handler.fetch(request);
      const editToken = /^\/edit\/([^/?#]+)/.exec(new URL(request.url).pathname)?.[1];
      if (!editToken) return res;
      const out = new Response(res.body, res);
      out.headers.set("Content-Security-Policy", `frame-ancestors ${await frameAncestors(editToken)}`);
      out.headers.set("Referrer-Policy", "no-referrer");
      return out;
    } catch (error) {
      console.error("[ssr]", error);
      return new Response(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Layovr</title><body style="font-family:system-ui;background:#fbf7ef;color:#1d1b2b;display:grid;place-items:center;min-height:100vh;margin:0"><div style="text-align:center;padding:24px"><div style="font-size:48px">🙈</div><h1>Something tripped up</h1><p>Please refresh in a moment.</p></div>`,
        {
          status: 500,
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    }
  },
});
