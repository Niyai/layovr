import { useState } from "react";
import { toast } from "sonner";
import { papi, refresh, useEditLinks, type EditLink, type EventDetail } from "@/lib/partnerApi";

const err = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e));
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * Editor links for this event: a page where someone without a Layovr login (the
 * venue's seating manager, a ticketing partner) edits, saves and publishes the plan
 * and seating. API calls with a key return one too; they all show up here.
 */
export function EditorLinks({ event }: { event: EventDetail }) {
  const links = useEditLinks(event.id);
  const [days, setDays] = useState(7);
  const [origins, setOrigins] = useState("");
  const [busy, setBusy] = useState(false);
  const active = (links.data ?? []).filter((l) => !l.revoked && new Date(l.expiresAt) > new Date());

  const make = async () => {
    setBusy(true);
    try {
      const embedOrigins = origins.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      const l = await papi<EditLink>(`/partner/events/${event.id}/editor-links`, { body: { expiresInDays: days, ...(embedOrigins.length ? { embedOrigins } : {}) } });
      await navigator.clipboard?.writeText(l.url).catch(() => undefined);
      toast.success("Link made and copied");
      setOrigins("");
      await refresh(["events", event.id, "editor-links"]);
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (l: EditLink) => {
    if (!window.confirm("Switch this link off? Anyone using it won't be able to save any more.")) return;
    await papi(`/partner/events/${event.id}/editor-links/${l.id}`, { method: "DELETE" }).catch(err);
    await refresh(["events", event.id, "editor-links"]);
  };
  const copy = (text: string, what: string) =>
    navigator.clipboard?.writeText(text).then(
      () => toast.success(`${what} copied`),
      () => toast.error("Couldn't copy"),
    );

  return (
    <section className="card-pop grid gap-3 bg-card p-5">
      <h3 className="font-display text-lg font-bold">Editor links</h3>
      <p className="text-sm">
        Send someone a link to edit this plan and its seating, save and publish, without a Layovr login. Anyone with the link can do that until it expires,
        so share it like a password. Plan and seating calls made with an API key return one as <code>editor</code>.
      </p>
      <div className="grid gap-2 sm:grid-cols-[8rem_1fr_auto] sm:items-end">
        <label className="grid text-xs font-semibold">
          Works for
          <select className="field py-1.5" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 3, 7, 14, 30].map((d) => (
              <option key={d} value={d}>
                {d} day{d === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </label>
        <label className="grid text-xs font-semibold">
          Sites that may show it in an iframe (optional)
          <input className="field py-1.5 font-mono" placeholder="https://tickets.example.com" value={origins} onChange={(e) => setOrigins(e.target.value)} />
        </label>
        <button type="button" className="btn btn-sm bg-coral" disabled={busy} onClick={() => void make()}>
          Make a link
        </button>
      </div>
      {active.length > 0 && (
        <ul className="grid gap-2">
          {active.map((l) => (
            <li key={l.id} className="grid gap-1 rounded-xl border-2 border-ink p-3 text-sm">
              <span className="truncate font-mono text-xs">{l.url}</span>
              <span className="text-xs text-muted-foreground">
                {l.createdBy} · until {when(l.expiresAt)}
                {l.lastUsedAt ? ` · last used ${when(l.lastUsedAt)}` : " · not used yet"}
                {l.embedOrigins.length ? ` · embeddable on ${l.embedOrigins.join(", ")}` : ""}
              </span>
              <span className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-sm bg-card" onClick={() => void copy(l.url, "Link")}>
                  Copy link
                </button>
                {l.embedOrigins.length > 0 && (
                  <button type="button" className="btn btn-sm bg-card" onClick={() => void copy(l.embedHtml, "Iframe code")}>
                    Copy iframe
                  </button>
                )}
                <a className="btn btn-sm bg-card" href={l.url} target="_blank" rel="noreferrer">
                  Open
                </a>
                <button type="button" className="btn btn-sm bg-blush" onClick={() => void revoke(l)}>
                  Switch off
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
