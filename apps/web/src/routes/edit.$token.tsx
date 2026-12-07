import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { SaveStatusLine } from "@/components/dashboard/Drafts";
import { SeatEditor } from "@/components/dashboard/SeatEditor";
import { PlanEditor } from "@/components/PlanEditor";
import { papi, queryClient, refresh, useEditSession, usePlanAutosave, type EditSession, type PlanSaveResult } from "@/lib/partnerApi";
import { cn } from "@/lib/utils";

/**
 * The editor page an editor link opens (made by an API call, MCP or the
 * dashboard): the event's seating and venue plan, saved as you go, with Publish
 * for live events. No Layovr login: the link is the credential. When it's shown
 * inside a partner's site, it tells the parent page about saves and publishes.
 */
export const Route = createFileRoute("/edit/$token")({
  head: () => ({ meta: [{ title: "Edit venue plan · Layovr" }, { name: "robots", content: "noindex" }] }),
  component: EditPage,
});

/** Tells a partner's page (when the editor is in its iframe) what happened. */
function tellParent(type: "saved" | "published" | "discarded", eventId: string) {
  if (typeof window !== "undefined" && window.parent !== window) window.parent.postMessage({ source: "layovr-editor", type, eventId }, "*");
}

const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function EditPage() {
  const { token } = Route.useParams();
  const session = useEditSession(token);
  // Bumped after Discard, so the editors start again from the server copy.
  const [epoch, setEpoch] = useState(0);
  if (session.isError) {
    return (
      <div className="mx-auto grid max-w-md gap-3 px-4 py-16 text-center">
        <div className="text-5xl">🔒</div>
        <h1 className="text-2xl font-extrabold">This link doesn't work any more</h1>
        <p className="text-sm">{session.error instanceof Error ? session.error.message : "It may have expired or been switched off."} Ask whoever sent it for a new one.</p>
      </div>
    );
  }
  if (!session.data) return <p className="p-8">Loading…</p>;
  return <Editor key={epoch} token={token} session={session.data} onReload={() => setEpoch((n) => n + 1)} />;
}

function Editor({ token, session, onReload }: { token: string; session: EditSession; onReload: () => void }) {
  const [tab, setTab] = useState<"seating" | "plan">("seating");
  const [busy, setBusy] = useState(false);
  const autosave = usePlanAutosave(session.event.id, { token });
  const live = session.event.status === "live";

  useEffect(() => {
    if (autosave.status.state === "saved") tellParent(autosave.status.result.published ? "published" : "saved", session.event.id);
  }, [autosave.status, session.event.id]);

  const publish = async () => {
    setBusy(true);
    try {
      await autosave.flush();
      const r = await papi<PlanSaveResult & { unmatchedTickets: number }>(`/edit/${token}/publish`, { body: {} });
      if (!r.applied) toast.error(r.errors[0] ?? "That plan can't be published yet");
      else {
        toast.success(r.unmatchedTickets ? `Published. ${r.unmatchedTickets} tickets don't match a seat.` : "Published. Guests see the new plan.");
        tellParent("published", session.event.id);
      }
      await refresh(["edit", token]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    if (!window.confirm("Throw away the unpublished changes and go back to the live plan?")) return;
    setBusy(true);
    try {
      await papi(`/edit/${token}/draft`, { method: "DELETE" });
      await queryClient.invalidateQueries({ queryKey: ["edit", token] });
      await queryClient.refetchQueries({ queryKey: ["edit", token] });
      tellParent("discarded", session.event.id);
      onReload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const status = <SaveStatusLine event={session.event} status={autosave.status} draft={session} />;

  return (
    <div className="mx-auto grid max-w-7xl gap-4 px-4 py-4">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <span className="font-mono text-xs font-bold">{session.event.code}</span>
          <h1 className="text-2xl font-extrabold leading-tight">{session.event.name}</h1>
          <p className="text-xs text-muted-foreground">
            Editing with a link from {session.link.createdBy.replace(/^Editor link from /, "")} · works until {when(session.link.expiresAt)}
          </p>
        </div>
        <span className={cn("chip", live ? "bg-mint" : "bg-card")}>{live ? "Live" : "Draft"}</span>
      </header>

      {session.hasDraft && (
        <div className="card-pop flex flex-wrap items-center justify-between gap-3 bg-sun p-3">
          <p className="text-sm">
            {live ? (
              <>
                <b>Unpublished changes.</b> Guests see the published plan until you publish.
                {!session.ok && <span className="block text-destructive">Fix before publishing: {session.errors[0]}</span>}
              </>
            ) : (
              <>
                <b>Some changes aren't applied yet:</b> {session.errors[0] ?? "they need checking"}
              </>
            )}
          </p>
          <div className="flex gap-2">
            {live && (
              <button type="button" className="btn btn-sm bg-coral" disabled={busy || !session.ok} onClick={() => void publish()}>
                Publish
              </button>
            )}
            <button type="button" className="btn btn-sm bg-card" disabled={busy} onClick={() => void discard()}>
              Discard
            </button>
          </div>
        </div>
      )}

      <div className="flex gap-2" role="tablist">
        {(
          [
            ["seating", "Seating"],
            ["plan", "Venue plan"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => {
              void autosave.flush();
              setTab(key);
            }}
            className={cn("rounded-full border-2 border-ink px-4 py-2 text-sm font-bold", tab === key ? "bg-sun shadow-pop" : "bg-card")}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "seating" ? (
        <SeatEditor initial={session.plan} onChange={autosave.save} status={status} />
      ) : (
        <PlanEditor initial={session.plan} onChange={autosave.save} status={status} />
      )}
    </div>
  );
}
