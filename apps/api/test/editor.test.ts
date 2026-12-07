import type { VenuePlan } from "@layovr/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { openDb, type Db } from "../src/db/client";
import { migrate } from "../src/db/migrate";
import { resetData } from "../src/db/seed";
import type { Env } from "../src/lib/env";
import { resetLimits } from "../src/lib/ratelimit";
import { TOOLS } from "../src/mcp/tools";

/** Editor links: plan and seating edited, saved and published from a link an API call returned. */

const env: Env = {
  production: false,
  port: 0,
  databaseUrl: undefined,
  dataDir: undefined,
  sessionSecret: "test-secret",
  flwSecretKey: undefined,
  flwSecretHash: "hash123",
  publicAppUrl: "http://app.test",
  showDemoPins: false,
  allowReset: true,
  seedOnEmpty: true,
  geoUserAgent: "Layovr tests",
  showDemoLogins: true,
};

const db: Db = await openDb({});
await migrate(db);
const app = createApp({ db, env, gateway: null });

async function call<T = any>(method: string, path: string, body?: unknown, auth?: { cookie?: string; key?: string }): Promise<{ status: number; json: T }> {
  const res = await app.request(`/api${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(auth?.cookie ? { cookie: auth.cookie } : {}),
      ...(auth?.key ? { authorization: `Bearer ${auth.key}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as T };
}

const planner = async () => {
  const res = await app.request("/api/partner/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "planner@demo.layovr.app", password: "layovr-demo" }),
  });
  return { cookie: res.headers.get("set-cookie")!.split(";")[0]! };
};
const key = async (scope: "read" | "write" = "write") => {
  const k = (await call("POST", "/partner/keys", { name: `ticketing ${scope}`, scope }, await planner())).json;
  return { key: k.key as string, id: k.id as string };
};
const token = (url: string) => url.split("/edit/")[1]!;
const EVENT = "/partner/events/v_moonshot";

beforeEach(async () => {
  await resetData(db);
  resetLimits();
});
afterAll(() => db.close());

describe("editor links from API calls", () => {
  it("come back from plan and seating calls made with an API key, reused while fresh", async () => {
    const k = await key();
    const created = await call("POST", "/partner/events", { name: "Linked Gala" }, k);
    expect(created.status).toBe(200);
    expect(created.json.editor.url).toMatch(/^http:\/\/app\.test\/edit\/el_[a-z0-9]+\.[\w-]{32}$/);
    const id = created.json.id as string;

    const plan = (await call<VenuePlan>("GET", `/partner/events/${id}/plan`, undefined, k)).json;
    const saved = await call("PUT", `/partner/events/${id}/plan/draft`, plan, k);
    expect(saved.json.editor.id).toBe(created.json.editor.id);
    const tickets = await call("POST", `${EVENT}/tickets/import`, { csv: "ticket,section,row,seat\nX-1,C,A,101" }, k);
    expect(tickets.json.editor.url).toContain("/edit/");

    // Dashboard users are already in the editor; read-only keys can't make one.
    const dash = await call("PUT", `/partner/events/${id}/plan/draft`, plan, await planner());
    expect(dash.json.editor).toBeUndefined();
    const ro = await key("read");
    expect((await call("POST", `/partner/events/${id}/editor-links`, {}, ro)).status).toBe(403);
  });

  it("open an editor that saves a live event's draft and publishes it, as the key that made it", async () => {
    const k = await key();
    const link = (await call("POST", `${EVENT}/editor-links`, { expiresInDays: 3 }, k)).json;
    expect(new Date(link.expiresAt).getTime()).toBeGreaterThan(Date.now() + 2.9 * 86_400_000);
    const t = token(link.url);

    const page = await call("GET", `/edit/${t}`);
    expect(page.status).toBe(200);
    expect(page.json.event).toMatchObject({ code: "MOONSHOT", status: "live" });
    expect(page.json.plan.seating).toHaveLength(3);

    const edited = { ...page.json.plan, seating: page.json.plan.seating.slice(0, 2) };
    const saved = await call("PUT", `/edit/${t}/plan`, edited);
    expect(saved.json).toMatchObject({ published: false, hasDraft: true });
    expect((await call<VenuePlan>("GET", `${EVENT}/plan`, undefined, k)).json.seating).toHaveLength(3);

    const pub = await call("POST", `/edit/${t}/publish`, {});
    expect(pub.json.applied).toBe(true);
    expect((await call<VenuePlan>("GET", `${EVENT}/plan`, undefined, k)).json.seating).toHaveLength(2);

    const [audit] = await db.query("select channel, key_id, action from api_audit where action = 'plan.publish' order by id desc limit 1");
    expect(audit).toMatchObject({ channel: "link", key_id: k.id });
  });

  it("stop working when tampered with, revoked, expired, or when their key is revoked", async () => {
    const k = await key();
    const cookie = await planner();
    const make = async () => token((await call("POST", `${EVENT}/editor-links`, {}, k)).json.url);

    const t1 = await make();
    expect((await call("GET", `/edit/${t1.slice(0, -1)}${t1.endsWith("A") ? "B" : "A"}`)).status).toBe(404);

    const links = (await call("GET", `${EVENT}/editor-links`, undefined, cookie)).json;
    await call("DELETE", `${EVENT}/editor-links/${links[0].id}`, undefined, cookie);
    expect((await call("GET", `/edit/${t1}`)).status).toBe(404);

    const t2 = await make();
    await db.query("update edit_links set expires_at = now() - interval '1 minute' where id = $1", [t2.split(".")[0]]);
    expect((await call("GET", `/edit/${t2}`)).status).toBe(404);

    const t3 = await make();
    expect((await call("GET", `/edit/${t3}`)).status).toBe(200);
    await call("DELETE", `/partner/keys/${k.id}`, undefined, cookie);
    expect((await call("GET", `/edit/${t3}`)).status).toBe(404);
  });

  it("tell the web server which sites may embed the editor", async () => {
    const k = await key();
    expect((await call("POST", `${EVENT}/editor-links`, { embedOrigins: ["http://evil.example.com"] }, k)).status).toBe(400);
    const link = (await call("POST", `${EVENT}/editor-links`, { embedOrigins: ["https://tickets.example.com"] }, k)).json;
    expect(link.embedHtml).toContain(`<iframe src="${link.url}"`);
    expect((await call("GET", `/edit/${token(link.url)}/frame`)).json).toEqual({ origins: ["https://tickets.example.com"] });
    expect((await call("GET", `/edit/nope.nope/frame`)).json).toEqual({ origins: [] });
  });

  it("are available to AI assistants over MCP", () => {
    expect(TOOLS.some((t) => t.name === "editor_link" && t.write)).toBe(true);
  });
});
