import { distanceM, type VenuePlanInput } from "@layovr/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { RequirePartner } from "@/components/DashboardChrome";
import { PlaceSearch, type PickedPlace } from "@/components/PlaceSearch";
import { PlanPreview } from "@/components/PlanPreview";
import { Field } from "@/components/ui-bits";
import { papi, refresh, useEvent, useTemplates, type EventDetail, type VenueTemplate } from "@/lib/partnerApi";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/dashboard/events/new")({
  // id = a draft event whose setup isn't finished yet.
  validateSearch: (s) => z.object({ id: z.string().max(64).optional() }).parse(s),
  head: () => ({ meta: [{ title: "New event · Layovr partners" }] }),
  component: () => <RequirePartner>{() => <NewEventPage />}</RequirePartner>,
});

const STEPS = ["Event", "Location", "Venue plan", "Deliveries", "Review"] as const;

type PlanStart = { kind: "template"; code: string } | { kind: "upload"; name: string; plan: unknown } | { kind: "blank" };

const startKey = (s: PlanStart) => (s.kind === "template" ? `template:${s.code}` : s.kind === "upload" ? `upload:${s.name}` : "blank");

/** The plan an event already has, as a wizard choice. */
function startOf(e: EventDetail | undefined): PlanStart {
  if (!e?.templateCode || e.templateCode === "BLANK") return { kind: "blank" };
  if (e.templateCode === "UPLOAD") return { kind: "upload", name: "your plan file", plan: null };
  return { kind: "template", code: e.templateCode };
}

/** An ISO time as a datetime-local value. */
const localInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

const QUALITY: Record<VenueTemplate["dataQuality"], string> = {
  measured: "Published dimensions",
  estimated: "Estimated from capacity",
  schematic: "Drawn from venue signage",
};

function NewEventPage() {
  const { id } = Route.useSearch();
  return id ? <ResumeEvent key={id} id={id} /> : <NewEvent />;
}

function ResumeEvent({ id }: { id: string }) {
  const existing = useEvent(id);
  if (existing.isError) return <p className="p-8">That event wasn't found.</p>;
  if (!existing.data) return <p className="p-8">Loading…</p>;
  return <NewEvent key={id} existing={existing.data} />;
}

/**
 * The new-event wizard. The event is created as a draft after the first step and
 * every step after that saves to it, so the organiser can stop at any point and
 * carry on later (from any device) via "Continue setup" on the dashboard.
 */
function NewEvent({ existing }: { existing?: EventDetail }) {
  const navigate = useNavigate();
  const templates = useTemplates();
  const [event, setEvent] = useState<EventDetail | undefined>(existing);
  const [step, setStep] = useState(existing?.setupStep ?? 0);
  const [reached, setReached] = useState(existing?.setupStep ?? 0);
  const [name, setName] = useState(existing?.name ?? "");
  const [code, setCode] = useState(existing?.code ?? "");
  const [startsAt, setStartsAt] = useState(localInput(existing?.startsAt ?? null));
  const [endsAt, setEndsAt] = useState(localInput(existing?.endsAt ?? null));
  const [place, setPlace] = useState<PickedPlace | null>(
    existing && existing.lat !== null && existing.lng !== null ? { address: existing.address ?? "", lat: existing.lat, lng: existing.lng } : null,
  );
  const [start, setStart] = useState<PlanStart>(startOf(existing));
  const [applied, setApplied] = useState(startKey(startOf(existing)));
  const [mode, setMode] = useState<"own_runners" | "layovr_runners">(existing?.deliveryMode ?? "own_runners");
  const [runnersNeeded, setRunnersNeeded] = useState(existing?.runnerRequest.runnersNeeded ?? 4);
  const [note, setNote] = useState(existing?.runnerRequest.note ?? "");
  const [busy, setBusy] = useState(false);

  const preview = useQuery({
    queryKey: ["template", start.kind === "template" ? start.code : null],
    queryFn: () => papi<VenueTemplate & { plan: VenuePlanInput }>(`/venue-templates/${start.kind === "template" ? start.code : ""}`),
    enabled: start.kind === "template",
    staleTime: Infinity,
  });

  // Venues near the chosen location first.
  const sorted = [...(templates.data ?? [])].sort((a, b) => {
    const d = (t: VenueTemplate) => (place && t.lat !== undefined && t.lng !== undefined ? distanceM(place.lat, place.lng, t.lat, t.lng) : Infinity);
    return a.kind === b.kind ? d(a) - d(b) : a.kind === "venue" ? -1 : 1;
  });

  const canNext = [name.trim().length >= 3 && (!endsAt || !startsAt || endsAt >= startsAt), true, true, mode === "own_runners" || runnersNeeded > 0, true][step];

  const patch = (id: string, body: Record<string, unknown>) => papi<EventDetail>(`/partner/events/${id}`, { method: "PATCH", body });

  /** Saves what's on the current step to the draft event (creating it on the first step). */
  const saveStep = async (advance: boolean): Promise<EventDetail> => {
    // Where "Continue setup" picks up: the next step, or this one when stopping here.
    const progress = Math.max(advance ? Math.min(step + 1, STEPS.length - 1) : step, reached);
    if (step === 0) {
      const dates = {
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      };
      if (!event) {
        const e = await papi<EventDetail>("/partner/events", {
          body: {
            name: name.trim(),
            ...(code.trim() ? { code: code.trim().toUpperCase() } : {}),
            ...(dates.startsAt ? { startsAt: dates.startsAt } : {}),
            ...(dates.endsAt ? { endsAt: dates.endsAt } : {}),
            deliveryMode: "own_runners",
            setupStep: progress,
          },
        });
        // The address now points at this draft, so a reload carries on from here.
        void navigate({ to: "/dashboard/events/new", search: { id: e.id }, replace: true });
        return e;
      }
      return patch(event.id, { name: name.trim(), ...dates, setupStep: progress });
    }
    const e = event!;
    if (step === 1) return patch(e.id, { ...(place ? { location: place } : {}), setupStep: progress });
    if (step === 2) {
      if (startKey(start) !== applied && !(start.kind === "upload" && start.plan === null)) {
        await papi<EventDetail>(`/partner/events/${e.id}/plan/start`, {
          body: start.kind === "template" ? { templateCode: start.code } : start.kind === "upload" ? { plan: start.plan } : {},
        });
        setApplied(startKey(start));
      }
      return patch(e.id, { setupStep: progress });
    }
    if (step === 3) {
      const updated = await patch(e.id, { deliveryMode: mode, setupStep: progress });
      const rr = updated.runnerRequest;
      if (mode === "layovr_runners" && (rr.status === "none" || rr.status === "declined" || rr.runnersNeeded !== runnersNeeded || (rr.note ?? "") !== note.trim())) {
        return papi<EventDetail>(`/partner/events/${e.id}/runner-request`, { body: { runnersNeeded, ...(note.trim() ? { note: note.trim() } : {}) } });
      }
      return updated;
    }
    return e;
  };

  const run = async (then: "next" | "leave" | "finish") => {
    setBusy(true);
    try {
      let e = await saveStep(then !== "leave");
      if (then === "finish") e = await patch(e.id, { setupStep: null });
      setEvent(e);
      await refresh(["events"]);
      if (then === "finish") {
        toast.success(`${e.name} is set up as a draft`);
        void navigate({ to: "/dashboard/events/$eventId", params: { eventId: e.id }, search: { tab: "plan" } });
      } else if (then === "leave") {
        toast.success("Saved. Carry on any time from your events.");
        void navigate({ to: "/dashboard" });
      } else {
        const next = Math.min(step + 1, STEPS.length - 1);
        setStep(next);
        setReached((r) => Math.max(r, next));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const chosenTemplate = start.kind === "template" ? templates.data?.find((t) => t.code === start.code) : undefined;

  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-extrabold">{event ? event.name : "New event"}</h1>
        {event && (
          <p className="text-sm font-semibold" aria-live="polite">
            ✓ Draft saved ·{" "}
            <Link to="/dashboard" className="underline">
              finish later
            </Link>
          </p>
        )}
      </div>
      <ol className="mt-4 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button
              type="button"
              disabled={i > reached || busy}
              onClick={() => setStep(i)}
              className={cn(
                "rounded-full border-2 border-ink px-3 py-1 text-sm font-bold",
                i === step ? "bg-sun" : i <= reached ? "bg-mint" : "bg-card opacity-60",
              )}
            >
              {i + 1}. {s}
            </button>
          </li>
        ))}
      </ol>

      <section className="card-pop mt-6 bg-card p-6">
        {step === 0 && (
          <div className="grid gap-4">
            <Field label="Event name">
              <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Lagos Tech Fest 2026" autoFocus />
            </Field>
            <Field label="Event code" hint="Staff type this to sign in. Leave blank to make one from the name.">
              <input
                className="field font-mono uppercase disabled:opacity-60"
                disabled={Boolean(event)}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))}
                maxLength={24}
                placeholder="LAGOS-TECH-FEST"
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Starts">
                <input className="field" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
              </Field>
              <Field label="Ends">
                <input className="field" type="datetime-local" value={endsAt} min={startsAt} onChange={(e) => setEndsAt(e.target.value)} />
              </Field>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="grid gap-3">
            <h2 className="text-xl font-extrabold">Where is it?</h2>
            <p className="text-sm">This puts your venue on the map so buyers can use "Use my location" and you can see runners. You can skip it and add it later.</p>
            <PlaceSearch value={place} onChange={setPlace} />
          </div>
        )}

        {step === 2 && (
          <div className="grid gap-4">
            <h2 className="text-xl font-extrabold">Start your venue plan</h2>
            <p className="text-sm">Pick your venue if it's in our library, a generic layout, or upload a plan file. You'll edit it in the next screen.</p>
            <div className="grid gap-3 md:grid-cols-2">
              {sorted.map((t) => (
                <button
                  key={t.code}
                  type="button"
                  onClick={() => setStart({ kind: "template", code: t.code })}
                  className={cn(
                    "rounded-2xl border-2 border-ink p-3 text-left transition hover:-translate-y-0.5",
                    start.kind === "template" && start.code === t.code ? "bg-sun shadow-pop" : "bg-card",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-bold leading-tight">{t.name}</span>
                    {place && t.lat !== undefined && t.lng !== undefined && distanceM(place.lat, place.lng, t.lat, t.lng) < 1500 && (
                      <span className="chip shrink-0 bg-mint text-[10px]">Near your location</span>
                    )}
                  </div>
                  <span className="mt-1 block text-xs">{t.summary}</span>
                  <span className="mt-1 block text-[11px] font-semibold text-muted-foreground">
                    {t.kind === "generic" ? "Generic layout" : QUALITY[t.dataQuality]}
                    {t.capacity ? ` · ${t.capacity}` : ""}
                  </span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                className={cn("btn btn-sm", start.kind === "blank" ? "bg-sun" : "bg-card")}
                onClick={() => setStart({ kind: "blank" })}
              >
                Start blank (draw over a tracing image)
              </button>
              <label className={cn("btn btn-sm cursor-pointer", start.kind === "upload" ? "bg-sun" : "bg-card")}>
                Upload a plan file (.json)
                <input
                  type="file"
                  accept="application/json,.json"
                  className="sr-only"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      setStart({ kind: "upload", name: file.name, plan: JSON.parse(await file.text()) });
                    } catch {
                      toast.error(`${file.name} isn't valid JSON`);
                    }
                  }}
                />
              </label>
              <a className="btn btn-sm bg-card" href="/api/venue-templates/GENERIC-BALLROOM" target="_blank" rel="noreferrer">
                See the file format
              </a>
            </div>
            {start.kind === "upload" && start.plan !== null && <p className="text-sm font-bold">📄 {start.name} will be checked when you press Next.</p>}
            {event && startKey(start) !== applied && (
              <p className="text-sm">Pressing Next replaces this event's current plan{event.counts.areas ? " and anything you've drawn on it" : ""}.</p>
            )}
            {preview.data && start.kind === "template" && (
              <figure className="rounded-2xl border-2 border-ink bg-card p-3">
                <PlanPreview plan={preview.data.plan} className="mx-auto max-h-72 w-full" />
                <figcaption className="mt-2 text-xs">
                  {preview.data.plan.canvas.notes}
                  {preview.data.sources.length > 0 && (
                    <>
                      {" "}Sources:{" "}
                      {preview.data.sources.map((s, i) => (
                        <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className="underline">
                          {s.label}
                          {i < preview.data!.sources.length - 1 ? ", " : ""}
                        </a>
                      ))}
                    </>
                  )}
                </figcaption>
              </figure>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="grid gap-4">
            <h2 className="text-xl font-extrabold">Who delivers the orders?</h2>
            <div className="grid gap-3 md:grid-cols-2">
              {(
                [
                  ["own_runners", "🙋 We'll bring our own runners", "Add your runners in the Staff tab. They sign in on their phones with the event code and a PIN."],
                  ["layovr_runners", "🛵 Layovr handles deliveries", "We supply trained runners. Your request goes to the Layovr team, who confirm and assign runners."],
                ] as const
              ).map(([value, title, text]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setMode(value)}
                  className={cn("rounded-2xl border-2 border-ink p-4 text-left", mode === value ? "bg-sun shadow-pop" : "bg-card")}
                >
                  <span className="block font-bold">{title}</span>
                  <span className="mt-1 block text-sm">{text}</span>
                </button>
              ))}
            </div>
            {mode === "layovr_runners" && (
              <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
                <Field label="Runners needed" hint="About 1 per 500 guests">
                  <input className="field" type="number" min={1} max={500} value={runnersNeeded} onChange={(e) => setRunnersNeeded(Number(e.target.value))} />
                </Field>
                <Field label="Anything we should know?" hint="Optional: hours, restricted areas, dress code">
                  <input className="field" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
                </Field>
              </div>
            )}
          </div>
        )}

        {step === 4 && (
          <div className="grid gap-2">
            <h2 className="text-xl font-extrabold">Ready</h2>
            <dl className="grid gap-1 text-sm sm:grid-cols-[10rem_1fr]">
              <dt className="font-bold">Event</dt>
              <dd>
                {name} {code && <span className="font-mono">({code})</span>}
              </dd>
              <dt className="font-bold">Dates</dt>
              <dd>{startsAt ? `${new Date(startsAt).toLocaleString("en-NG")}${endsAt ? ` → ${new Date(endsAt).toLocaleString("en-NG")}` : ""}` : "Not set"}</dd>
              <dt className="font-bold">Location</dt>
              <dd>{place?.address ?? "Not set"}</dd>
              <dt className="font-bold">Venue plan</dt>
              <dd>{start.kind === "template" ? chosenTemplate?.name : start.kind === "upload" ? start.name : "Blank"}</dd>
              <dt className="font-bold">Deliveries</dt>
              <dd>{mode === "own_runners" ? "Our own runners" : `Layovr runners (${runnersNeeded} requested)`}</dd>
            </dl>
            <p className="mt-2 text-sm text-muted-foreground">The event stays a draft. Buyers only see it after you publish.</p>
          </div>
        )}
      </section>

      <div className="mt-6 flex flex-wrap justify-between gap-3">
        <button type="button" className="btn bg-card" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>
          Back
        </button>
        <div className="flex flex-wrap gap-2">
          {event && step < STEPS.length - 1 && (
            <button type="button" className="btn bg-card" disabled={!canNext || busy} onClick={() => void run("leave")}>
              Save and finish later
            </button>
          )}
          {step < STEPS.length - 1 ? (
            <button type="button" className="btn bg-coral" disabled={!canNext || busy} onClick={() => void run("next")}>
              {busy ? "Saving…" : step === 1 && !place ? "Skip for now" : "Next"}
            </button>
          ) : (
            <button type="button" className="btn bg-coral" disabled={busy} onClick={() => void run("finish")}>
              {busy ? "Saving…" : "Finish setup"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
