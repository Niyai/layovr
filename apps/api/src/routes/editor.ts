import type { Ctx } from "../context";
import { param, type C, type Router } from "../http";
import { bad, notFound } from "../lib/errors";
import { limit } from "../lib/ratelimit";
import * as editLinks from "../services/editLinks";
import * as partners from "../services/partners";
import * as plans from "../services/plans";
import { body, ip, partnerSchemas } from "../schemas";
import { audited, eventFor } from "./partner";

/**
 * Editor links.
 * - Partners (API key, MCP, dashboard) make, list and revoke links for an event.
 * - The editor page (/edit/<token>) loads, autosaves and publishes through the
 *   token routes; the token is the credential and acts as whoever made the link.
 */
export function editorRoutes(r: Router, ctx: Ctx) {
  /* ---------------------------------------------------------- partners */

  r.post(
    "/partner/events/:id/editor-links",
    {
      tag: "Editor links",
      summary: "Make an editor link",
      description:
        "A page where anyone with the link can edit, save and publish this event's venue plan and seating, with no Layovr login. It acts as you (your API key or user), expires after expiresInDays (default 7) and can be revoked. embedOrigins lets your own site show it in an iframe (embedHtml).",
      access: "partner",
      body: partnerSchemas.editorLink,
      returns: "{ id, url, expiresAt, embedOrigins, embedHtml }",
    },
    async (c) => {
      const { auth, event } = await eventFor(c, ctx);
      const input = await body(c, partnerSchemas.editorLink);
      return c.json(
        await audited(ctx, auth, "editor_link.create", event.id, () =>
          editLinks.issueLink(ctx, auth, event.id, {
            days: input.expiresInDays,
            embedOrigins: input.embedOrigins?.map((o) => new URL(o).origin),
            fresh: true,
          }),
        ),
      );
    },
  );

  r.get(
    "/partner/events/:id/editor-links",
    { tag: "Editor links", summary: "The event's editor links", access: "partner", returns: "EditLink[]" },
    async (c) => {
      const { event } = await eventFor(c, ctx);
      return c.json(await editLinks.listLinks(ctx, event.id));
    },
  );

  r.delete(
    "/partner/events/:id/editor-links/:linkId",
    { tag: "Editor links", summary: "Switch off an editor link", access: "partner", returns: "{ revoked }" },
    async (c) => {
      const { auth, event } = await eventFor(c, ctx);
      const linkId = param(c, "linkId");
      return c.json(await audited(ctx, auth, "editor_link.revoke", linkId, () => editLinks.revokeLink(ctx, event.id, linkId)));
    },
  );

  /* ---------------------------------------------------------- the editor page */

  const open = async (c: C) => {
    limit(`edit:${ip(c)}`, 900, 10 * 60_000);
    return editLinks.openLink(ctx, param(c, "token"));
  };

  r.get(
    "/edit/:token",
    {
      tag: "Editor links",
      summary: "What the editor page shows",
      description: "The event, the link's expiry, and the plan being edited (the saved draft, or the live plan).",
      access: "link",
      returns: "{ event, link, plan, hasDraft, savedAt, ok, errors, warnings, unmatchedTickets }",
    },
    async (c) => {
      const { link, venueId } = await open(c);
      const [v] = await ctx.db.query("select id, code, name, status from venues where id = $1", [venueId]);
      if (!v) throw notFound("Event not found");
      return c.json({
        event: { id: v.id, code: v.code, name: v.name, status: v.status },
        link: { expiresAt: link.expiresAt, createdBy: link.createdBy, embedOrigins: link.embedOrigins },
        ...(await plans.getDraft(ctx, venueId)),
      });
    },
  );

  r.put(
    "/edit/:token/plan",
    {
      tag: "Editor links",
      summary: "Autosave from the editor page",
      description: "Same as PUT /partner/events/:id/plan/draft: events that aren't live apply it at once when it passes the checks; live events keep a draft.",
      access: "link",
      returns: "{ plan, hasDraft, savedAt, ok, errors, warnings, unmatchedTickets, published }",
    },
    async (c) => {
      const { venueId, auth, link } = await open(c);
      const json = await c.req.json().catch(() => {
        throw bad("Expected a layovr-plan/1 JSON body");
      });
      const r = await plans.saveDraft(ctx, venueId, json);
      if (r.published) await partners.audit(ctx.db, auth, "plan.apply", venueId, true, { link: link.id, autosave: true });
      return c.json(r);
    },
  );

  r.post(
    "/edit/:token/publish",
    { tag: "Editor links", summary: "Publish from the editor page", access: "link", returns: "{ ok, applied, errors, warnings, unmatchedTickets, … }" },
    async (c) => {
      const { venueId, auth } = await open(c);
      return c.json(await audited(ctx, auth, "plan.publish", venueId, () => plans.publishDraft(ctx, venueId)));
    },
  );

  r.delete(
    "/edit/:token/draft",
    { tag: "Editor links", summary: "Discard the draft from the editor page", access: "link", returns: "{ discarded }" },
    async (c) => {
      const { venueId, auth } = await open(c);
      return c.json(await audited(ctx, auth, "plan.discard", venueId, () => plans.discardDraft(ctx, venueId)));
    },
  );

  r.get(
    "/edit/:token/frame",
    {
      tag: "Editor links",
      summary: "Which sites may show the editor in an iframe",
      description: "Used by the web server to set Content-Security-Policy frame-ancestors on the editor page.",
      access: "link",
      returns: "{ origins }",
    },
    async (c) => {
      limit(`editframe:${ip(c)}`, 600, 10 * 60_000);
      return c.json(await editLinks.framePolicy(ctx, param(c, "token")));
    },
  );
}
