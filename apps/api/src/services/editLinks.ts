import { uid } from "@layovr/shared";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Ctx, PartnerAuth } from "../context";
import type { Row } from "../db/client";
import { HttpError, notFound } from "../lib/errors";
import { requireWrite } from "./events";
import { authForUser } from "./partners";

/**
 * Editor links: a Layovr page where an event's venue plan and seating can be
 * edited, saved and published, opened from a link an API call returned.
 *
 * The link is the credential, so only a caller who may already change the plan
 * (a write API key, MCP, or a dashboard user) can make one. Each link works for
 * one event, expires (7 days by default), can be revoked, and dies with the key
 * or user that made it. Saves through it are audited as that key or user.
 */

export type EditLink = {
  id: string;
  url: string;
  expiresAt: string;
  createdBy: string;
  embedOrigins: string[];
  /** Ready-made iframe for the partner's own site (only works on embedOrigins). */
  embedHtml: string;
  revoked: boolean;
  lastUsedAt: string | null;
};

const DAY = 24 * 60 * 60_000;
const iso = (v: unknown) => new Date(String(v instanceof Date ? v.toISOString() : v)).toISOString();

const sign = (ctx: Ctx, id: string) => createHmac("sha256", ctx.env.sessionSecret).update(`edit:${id}`).digest("base64url").slice(0, 32);
const tokenFor = (ctx: Ctx, id: string) => `${id}.${sign(ctx, id)}`;

function toLink(ctx: Ctx, r: Row): EditLink {
  const url = `${ctx.env.publicAppUrl}/edit/${tokenFor(ctx, r.id)}`;
  return {
    id: r.id,
    url,
    expiresAt: iso(r.expires_at),
    createdBy: r.created_by,
    embedOrigins: (r.embed_origins ?? []) as string[],
    embedHtml: `<iframe src="${url}" title="Venue plan editor" style="width:100%;height:900px;border:0" allow="clipboard-write"></iframe>`,
    revoked: Boolean(r.revoked_at),
    lastUsedAt: r.last_used_at ? iso(r.last_used_at) : null,
  };
}

/**
 * A link for this caller. `fresh` always makes a new one (the explicit endpoint);
 * otherwise the caller's newest link with more than a day left is reused, so
 * plan endpoints can return one on every call without piling them up.
 */
export async function issueLink(
  ctx: Ctx,
  auth: PartnerAuth,
  venueId: string,
  opts: { days?: number | undefined; embedOrigins?: string[] | undefined; fresh?: boolean } = {},
): Promise<EditLink> {
  requireWrite(auth);
  if (!opts.fresh) {
    const [mine] = await ctx.db.query(
      `select * from edit_links
       where venue_id = $1 and revoked_at is null and expires_at > now() + interval '1 day'
         and key_id is not distinct from $2 and user_id is not distinct from $3
       order by created_at desc limit 1`,
      [venueId, auth.keyId ?? null, auth.userId ?? null],
    );
    if (mine) return toLink(ctx, mine);
  }
  const days = Math.min(30, Math.max(1, opts.days ?? 7));
  const [row] = await ctx.db.query(
    `insert into edit_links (id, venue_id, partner_id, key_id, user_id, created_by, embed_origins, expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [
      uid("el", 16), venueId, auth.partnerId, auth.keyId ?? null, auth.userId ?? null, auth.userName,
      JSON.stringify(opts.embedOrigins ?? []), new Date(Date.now() + days * DAY).toISOString(),
    ],
  );
  return toLink(ctx, row!);
}

export async function listLinks(ctx: Ctx, venueId: string): Promise<EditLink[]> {
  const rows = await ctx.db.query("select * from edit_links where venue_id = $1 order by created_at desc limit 50", [venueId]);
  return rows.map((r) => toLink(ctx, r));
}

export async function revokeLink(ctx: Ctx, venueId: string, linkId: string): Promise<{ revoked: boolean }> {
  const rows = await ctx.db.query(
    "update edit_links set revoked_at = now() where id = $1 and venue_id = $2 and revoked_at is null returning id",
    [linkId, venueId],
  );
  if (!rows.length) throw notFound("Link not found (or already revoked)");
  return { revoked: true };
}

const dead = () => new HttpError(404, "This editor link has expired or been switched off. Ask for a new one.");

/** The link behind a token, without checking who made it (for the iframe policy). */
async function linkRow(ctx: Ctx, token: string): Promise<Row | null> {
  const [id, sig] = token.split(".");
  if (!id || !sig) return null;
  const want = Buffer.from(sign(ctx, id));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const [row] = await ctx.db.query("select * from edit_links where id = $1 and revoked_at is null and expires_at > now()", [id]);
  return row ?? null;
}

/** Sites that may frame the editor for this token (none when it isn't valid). */
export async function framePolicy(ctx: Ctx, token: string): Promise<{ origins: string[] }> {
  const row = await linkRow(ctx, token);
  return { origins: row ? ((row.embed_origins ?? []) as string[]) : [] };
}

/**
 * Opens a link: the event it's for, and the key or user it acts as. Fails once
 * the link expires or is revoked, or the key/user that made it is gone.
 */
export async function openLink(ctx: Ctx, token: string): Promise<{ link: EditLink; venueId: string; auth: PartnerAuth }> {
  const row = await linkRow(ctx, token);
  if (!row) throw dead();
  let auth: PartnerAuth | null = null;
  if (row.key_id) {
    const [k] = await ctx.db.query(
      `select k.id, k.name, k.scope, p.id as partner_id, p.name as partner_name, p.kind
       from api_keys k join partners p on p.id = k.partner_id where k.id = $1 and k.revoked_at is null`,
      [row.key_id],
    );
    if (k && k.scope === "write") {
      auth = {
        partnerId: k.partner_id,
        partnerName: k.partner_name,
        keyId: k.id,
        userName: `Editor link from API key "${k.name}"`,
        role: k.kind === "layovr" ? "operator" : "owner",
        scope: "write",
        channel: "link",
      };
    }
  } else if (row.user_id) {
    const u = await authForUser(ctx.db, row.user_id);
    if (u) auth = { ...u, userName: `Editor link from ${u.userName}`, channel: "link" };
  }
  if (!auth || auth.partnerId !== row.partner_id) throw dead();
  await ctx.db.query("update edit_links set last_used_at = now() where id = $1", [row.id]);
  return { link: toLink(ctx, row), venueId: row.venue_id, auth };
}

/**
 * Adds `editor` (a link to edit this event's plan and seating) to what an API or
 * MCP call returns. Dashboard users are already in the editor, so they don't get one.
 */
export async function withEditor<T extends object>(
  ctx: Ctx,
  auth: PartnerAuth,
  venueId: string,
  payload: T,
): Promise<T & { editor?: { id: string; url: string; expiresAt: string } }> {
  if (auth.channel === "dashboard" || auth.channel === "link" || auth.scope !== "write") return payload;
  const link = await issueLink(ctx, auth, venueId);
  return { ...payload, editor: { id: link.id, url: link.url, expiresAt: link.expiresAt } };
}
