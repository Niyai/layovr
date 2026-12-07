import { useState } from "react";
import { toast } from "sonner";
import { papi, refresh, usePlanDraft, type DraftState, type EventDetail, type PlanSaveResult, type SaveStatus } from "@/lib/partnerApi";
import { cn } from "@/lib/utils";

const time = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");

/**
 * What happened to the last edit: saving, saved (and whether guests see it yet),
 * or why it couldn't be saved.
 */
export function SaveStatusLine({ event, status, draft }: { event: Pick<EventDetail, "status">; status: SaveStatus; draft: DraftState | undefined }) {
  const live = event.status === "live";
  let text: string;
  let tone = "bg-mint/60";
  if (status.state === "pending" || status.state === "saving") {
    text = "Saving…";
    tone = "bg-card";
  } else if (status.state === "error") {
    text = `Couldn't save: ${status.message}`;
    tone = "bg-blush";
  } else {
    const d = status.state === "saved" ? status.result : draft;
    const published = status.state === "saved" ? status.result.published : !draft?.hasDraft;
    if (published) text = live ? "✓ All changes saved and live" : "✓ All changes saved";
    else if (live) text = `✓ Saved as a draft${d?.savedAt ? ` at ${time(d.savedAt)}` : ""}. Guests see the published plan until you publish.`;
    else {
      text = "✓ Saved. Fix the problems listed to apply it.";
      tone = "bg-sun/60";
    }
  }
  const d = status.state === "saved" ? status.result : draft;
  return (
    <div className="grid gap-1" aria-live="polite">
      <p className={cn("rounded-xl border-2 border-ink px-3 py-1.5 text-sm font-semibold", tone)}>{text}</p>
      {d && d.unmatchedTickets > 0 && (
        <p className="rounded-xl border-2 border-ink bg-blush px-3 py-1.5 text-sm">
          ⚠ {d.unmatchedTickets === 1 ? "1 ticket no longer matches" : `${d.unmatchedTickets.toLocaleString()} tickets no longer match`} a seat in this plan.
        </p>
      )}
    </div>
  );
}

/**
 * Shown above the event's tabs while plan changes are waiting: Publish puts them
 * live (live events), Discard goes back to the published plan.
 */
export function DraftBar({ event, onDiscarded }: { event: EventDetail; onDiscarded: () => void }) {
  const draft = usePlanDraft(event.id);
  const [busy, setBusy] = useState(false);
  const d = draft.data;
  if (!d?.hasDraft) return null;
  const live = event.status === "live";

  const publish = async () => {
    setBusy(true);
    try {
      const r = await papi<PlanSaveResult & { unmatchedTickets: number }>(`/partner/events/${event.id}/plan/publish`, { body: {} });
      if (!r.applied) toast.error(r.errors[0] ?? "That plan can't be published yet");
      else toast.success(r.unmatchedTickets ? `Published. ${r.unmatchedTickets} tickets don't match a seat.` : "Published. Guests see the new plan.");
      await refresh(["events", event.id], ["events"]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    if (!window.confirm(live ? "Throw away the unpublished changes and go back to the live plan?" : "Throw away the changes that aren't applied yet?")) return;
    setBusy(true);
    try {
      await papi(`/partner/events/${event.id}/plan/draft`, { method: "DELETE" });
      await refresh(["events", event.id], ["events"]);
      onDiscarded();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card-pop mt-4 flex flex-wrap items-center justify-between gap-3 bg-sun p-3">
      <p className="text-sm">
        {live ? (
          <>
            <b>Unpublished changes</b> to the venue plan and seating{d.savedAt ? `, saved at ${time(d.savedAt)}` : ""}.
            {!d.ok && <span className="block text-destructive">Fix before publishing: {d.errors[0]}</span>}
          </>
        ) : (
          <>
            <b>Some changes aren't applied yet:</b> {d.errors[0] ?? "they need checking"}
          </>
        )}
      </p>
      <div className="flex gap-2">
        {live && (
          <button type="button" className="btn btn-sm bg-coral" disabled={busy || !d.ok} onClick={() => void publish()}>
            Publish
          </button>
        )}
        <button type="button" className="btn btn-sm bg-card" disabled={busy} onClick={() => void discard()}>
          Discard
        </button>
      </div>
    </div>
  );
}
