import { TICKET_CSV_EXAMPLE, seatCount, type SeatBlock, type VenuePlan } from "@layovr/shared";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { QrImage } from "@/components/QrImage";
import { SeatRequestList } from "@/components/SeatRequests";
import {
  papi,
  refresh,
  usePlan,
  usePlanAutosave,
  usePlanDraft,
  useSeatRequests,
  useTickets,
  type DraftState,
  type EventDetail,
  type TicketImportResult,
} from "@/lib/partnerApi";
import { SaveStatusLine } from "./Drafts";
import { SeatEditor } from "./SeatEditor";
import type { SeatRef } from "@/lib/types";
import { cn } from "@/lib/utils";

const err = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e));

/**
 * Seated events: seat blocks on the plan, tickets from the organiser's
 * ticketing system, guests' seat change requests, and seat-finder signs.
 */
export function SeatingTab({ event }: { event: EventDetail }) {
  const plan = usePlan(event.id);
  const draft = usePlanDraft(event.id);
  if (plan.isError) return <p>Add a venue plan first (Venue plan tab).</p>;
  if (!plan.data || !draft.data) return <p>Loading…</p>;
  return (
    <div className="grid gap-6">
      <SeatChanges event={event} />
      <Blocks event={event} draft={draft.data} />
      <Tickets event={event} hasBlocks={plan.data.seating.length > 0} />
      <Requests event={event} blocks={plan.data.seating} />
      <Signs event={event} plan={plan.data} />
    </div>
  );
}

/* ------------------------------------------------------------------ setting */

function SeatChanges({ event }: { event: EventDetail }) {
  const set = async (seatChanges: EventDetail["seatChanges"]) => {
    try {
      await papi(`/partner/events/${event.id}`, { method: "PATCH", body: { seatChanges } });
      await refresh(["events", event.id]);
    } catch (e) {
      err(e);
    }
  };
  const options = [
    ["off", "Off", "Guests are told to ask an usher."],
    ["review", "You decide", "Requests wait here (and on the on-site admin screen) for someone to approve."],
    ["auto", "Automatic", "A free seat with the same ticket type is confirmed at once; anything else waits for you."],
  ] as const;
  return (
    <section className="card-pop bg-card p-5">
      <h3 className="font-display text-lg font-bold">Seat change requests from guests</h3>
      <div className="mt-3 grid gap-2 sm:grid-cols-3" role="radiogroup">
        {options.map(([value, label, hint]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={event.seatChanges === value}
            onClick={() => void set(value)}
            className={cn("rounded-2xl border-2 border-ink p-3 text-left", event.seatChanges === value ? "bg-sun shadow-pop" : "bg-card")}
          >
            <b>{label}</b>
            <span className="block text-xs">{hint}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ blocks */

function Blocks({ event, draft }: { event: EventDetail; draft: DraftState }) {
  const autosave = usePlanAutosave(event.id);
  const latest = usePlanDraft(event.id).data ?? draft;
  const blocks = latest.plan.seating;
  return (
    <section className="card-pop grid gap-4 bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-lg font-bold">Seat blocks</h3>
        <span className="text-sm text-muted-foreground">
          {blocks.length} blocks · {blocks.reduce((n, b) => n + seatCount(b), 0).toLocaleString()} seats
        </span>
      </div>
      <p className="text-sm">
        Copy the venue's seating chart block by block: pick the area, add a block, then drag, size and turn it into place. Block codes and row letters must match
        your tickets. Changes save as you go.
      </p>
      <SeatEditor initial={draft.plan} onChange={autosave.save} status={<SaveStatusLine event={event} status={autosave.status} draft={latest} />} />
    </section>
  );
}

/* ------------------------------------------------------------------ tickets */

function Tickets({ event, hasBlocks }: { event: EventDetail; hasBlocks: boolean }) {
  const [q, setQ] = useState("");
  const tickets = useTickets(event.id, q);
  // A ticket's barcode as a QR code, to try scanning from a phone (Find my seat or the check-in API).
  const [shown, setShown] = useState<string | null>(null);
  const [csv, setCsv] = useState("");
  const [replace, setReplace] = useState(false);
  const [check, setCheck] = useState<TicketImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const t = tickets.data;

  const run = async (dryRun: boolean) => {
    setBusy(true);
    try {
      const r = await papi<TicketImportResult>(`/partner/events/${event.id}/tickets/import${dryRun ? "?dryRun=1" : ""}`, {
        body: { csv, replace },
      });
      setCheck(r);
      if (r.applied) {
        toast.success(`Imported ${r.total} tickets`);
        setCsv("");
        setCheck(null);
        await refresh(["events", event.id]);
      }
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card-pop grid gap-4 bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-lg font-bold">Tickets</h3>
        {t && (
          <span className="text-sm text-muted-foreground">
            {t.total.toLocaleString()} tickets for {t.seats.toLocaleString()} seats · {t.checkedIn.toLocaleString()} checked in
          </span>
        )}
      </div>
      <p className="text-sm">
        Import the export from your ticketing system (CSV). Each ticket needs a number and its block, row and seat; barcode, name, ticket type, check-in and gate
        are optional. Importing again updates seats.{" "}
        <a className="font-bold underline" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TICKET_CSV_EXAMPLE)}`} download="tickets-example.csv">
          Example file
        </a>
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="grid gap-2">
          <input
            type="file"
            accept=".csv,text/csv"
            className="text-sm"
            disabled={!hasBlocks}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setCsv(await f.text());
              setCheck(null);
            }}
          />
          <textarea
            className="field min-h-28 font-mono text-xs"
            placeholder={hasBlocks ? "…or paste the CSV here" : "Add seat blocks first"}
            disabled={!hasBlocks}
            value={csv}
            onChange={(e) => {
              setCsv(e.target.value);
              setCheck(null);
            }}
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            Remove tickets that aren't in this file
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn bg-card py-2 text-sm" disabled={busy || !csv.trim()} onClick={() => void run(true)}>
              Check file
            </button>
            {check?.ok && (
              <button type="button" className="btn bg-coral py-2 text-sm" disabled={busy} onClick={() => void run(false)}>
                Import {check.total} tickets
              </button>
            )}
            <button
              type="button"
              className="btn bg-lilac py-2 text-sm"
              disabled={busy || !hasBlocks}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await papi<TicketImportResult>(`/partner/events/${event.id}/tickets/test`, { body: { share: 0.6 } });
                  toast.success(`Added ${r.added} test tickets`);
                  await refresh(["events", event.id]);
                } catch (e) {
                  err(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Fill with test tickets
            </button>
          </div>
          {check && (
            <div className={cn("rounded-xl border-2 border-ink p-3 text-sm", check.ok ? "bg-mint/60" : "bg-blush")}>
              {check.ok ? (
                <b>
                  Ready: {check.added} new, {check.updated} updated{check.removed ? `, ${check.removed} removed` : ""}.
                </b>
              ) : (
                <b>Fix these first:</b>
              )}
              <ul className="mt-1 list-disc pl-5">
                {[...check.errors, ...check.warnings].slice(0, 12).map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Gate scanners or your ticketing system can report check-ins as they happen (POST /api/partner/events/{event.id}/tickets/checkin, see{" "}
            <a className="underline" href="/developers">
              Developers
            </a>
            ). Guests' directions then start from the gate they came in by.
          </p>
        </div>
        <div className="grid h-fit gap-2">
          <input className="field" placeholder="Search by ticket number, name or seat" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="max-h-96 overflow-y-auto rounded-xl border-2 border-ink">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-muted text-xs">
                <tr>
                  <th className="px-2 py-1.5">Ticket</th>
                  <th className="px-2 py-1.5">Name</th>
                  <th className="px-2 py-1.5">Seat</th>
                  <th className="px-2 py-1.5">In</th>
                </tr>
              </thead>
              <tbody>
                {t?.tickets.map((x) => (
                  <Fragment key={x.id}>
                  <tr className="border-t border-ink/10">
                    <td className="px-2 py-1.5 font-mono text-xs">
                      <button
                        type="button"
                        className="underline decoration-dotted"
                        title="Show its barcode as a QR code"
                        aria-expanded={shown === x.id}
                        onClick={() => setShown(shown === x.id ? null : x.id)}
                      >
                        {x.number}
                      </button>
                    </td>
                    <td className="px-2 py-1.5">
                      {x.name}
                      {x.inGroup && " 👋"}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      {x.seat.block} {x.seat.row}
                      {x.seat.seat}
                    </td>
                    <td className="px-2 py-1.5" title={x.gate ?? undefined}>
                      {x.checkedInAt ? "✓" : ""}
                    </td>
                  </tr>
                  {shown === x.id && (
                    <tr>
                      <td colSpan={4} className="px-2 pb-3">
                        <figure className="grid justify-items-center gap-1 rounded-xl border-2 border-ink bg-card p-3 text-center text-xs">
                          <QrImage value={x.barcode ?? x.number} size={180} />
                          <figcaption>
                            <b className="font-mono">{x.barcode ?? x.number}</b>
                            <span className="block">Scan it on a phone in Find my seat to test the guest's view.</span>
                          </figcaption>
                        </figure>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
                {t && !t.tickets.length && (
                  <tr>
                    <td colSpan={4} className="px-2 py-4 text-center text-muted-foreground">
                      {q ? "No matches" : "No tickets yet"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ requests */

function Requests({ event, blocks }: { event: EventDetail; blocks: SeatBlock[] }) {
  const requests = useSeatRequests(event.id);
  const waiting = requests.data?.filter((r) => r.status === "pending").length ?? 0;
  return (
    <section className="card-pop grid gap-3 bg-card p-5">
      <h3 className="font-display text-lg font-bold">
        Seat change requests {waiting > 0 && <span className="chip ml-1 bg-coral">{waiting} waiting</span>}
      </h3>
      {requests.data && (
        <SeatRequestList
          requests={requests.data}
          blocks={blocks}
          onDecide={async (id, decision, to?: SeatRef, note?: string) => {
            try {
              await papi(`/partner/events/${event.id}/seat-requests/${id}`, { body: { decision, ...(to ?? {}), ...(note ? { note } : {}) } });
              toast.success(decision === "approve" ? "Moved. The guest sees their new seat." : "Declined");
              await refresh(["events", event.id]);
              return true;
            } catch (e) {
              err(e);
              return false;
            }
          }}
        />
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ signs */

function Signs({ event, plan }: { event: EventDetail; plan: VenuePlan }) {
  const signs = [
    { label: "Find your seat", sub: "For screens and posters at every gate", url: event.seatUrl },
    ...plan.markers
      .filter((m) => (m.kind === "entrance" || m.kind === "portal") && m.status !== "blocked")
      .map((m) => ({ label: m.label, sub: "Directions start here", url: `${event.seatUrl}&from=${encodeURIComponent(m.label)}` })),
  ];
  return (
    <section className="card-pop grid gap-3 bg-card p-5">
      <h3 className="font-display text-lg font-bold">Seat-finder signs</h3>
      <p className="text-sm">
        Put the first one on screens and posters at the gates. Stick the others at each entrance and portal: a guest who scans one gets directions from where
        they're standing.
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {signs.map((s) => (
          <figure key={s.url} className="grid justify-items-center gap-1 rounded-xl border-2 border-ink p-3 text-center">
            <QrImage value={s.url} size={110} />
            <figcaption className="text-xs">
              <b className="block">{s.label}</b>
              {s.sub}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
