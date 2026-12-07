import {
  blockCentre,
  blockInside,
  checkPlan,
  clampMove,
  deleteRow,
  dragArc,
  duplicateBlock,
  faceStage,
  findSeat,
  fitBlock,
  insertRow,
  moonshotPlan,
  renameRow,
  rotateBlock,
  seatBlockSchema,
  seatCount,
  seatDirections,
  seatProblem,
  seatsOf,
  setStageDistance,
  stageDistance,
  stagePoint,
  toggleCrossAisle,
  toggleMissing,
  type SeatBlock,
  type VenuePlan,
} from "@layovr/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { openDb, type Db } from "../src/db/client";
import { migrate } from "../src/db/migrate";
import { resetData } from "../src/db/seed";
import type { Env } from "../src/lib/env";
import { resetLimits } from "../src/lib/ratelimit";

/** Saving as you go (plan drafts, wizard progress) and editing seat blocks by hand. */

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

async function call<T = any>(method: string, path: string, body?: unknown, cookie?: string): Promise<{ status: number; json: T; cookie?: string }> {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const setCookie = res.headers.get("set-cookie")?.split(";")[0];
  return { status: res.status, json: (text ? JSON.parse(text) : null) as T, ...(setCookie ? { cookie: setCookie } : {}) };
}

const planner = async () => (await call("POST", "/partner/login", { email: "planner@demo.layovr.app", password: "layovr-demo" })).cookie!;
const EVENT = "/partner/events/v_moonshot";

beforeEach(async () => {
  await resetData(db);
  resetLimits();
});
afterAll(() => db.close());

const block = (over: Partial<SeatBlock> = {}): SeatBlock =>
  seatBlockSchema.parse({ code: "T", name: "Block T", area: "EXH1", layout: { type: "rows", x: 60, y: 20, w: 8, h: 6 }, rows: 4, seatsPerRow: 6, ...over });

describe("seat blocks: shapes and numbering", () => {
  it("turns straight rows about their middle, stage included", () => {
    const b = block();
    const turned = { ...b, layout: rotateBlock(b, 90) };
    expect(seatCount(turned)).toBe(seatCount(b));
    // Stage was at the top edge's middle; a quarter turn clockwise puts it on the right.
    const [sx, sy] = stagePoint(turned.layout);
    expect(sx).toBeCloseTo(64 + 3, 5);
    expect(sy).toBeCloseTo(23, 5);
    expect(seatsOf(turned)[0]!.x).not.toBeCloseTo(seatsOf(b)[0]!.x, 2);
  });

  it("numbers odd or even seats only", () => {
    const odd = block({ parity: "odd", seatsPerRow: 4 });
    expect(seatsOf(odd).filter((s) => s.row === "A").map((s) => s.seat)).toEqual([1, 3, 5, 7]);
    expect(findSeat([odd], "T", "A", 2)).toBeNull();
    expect(seatProblem([odd], "T", "A", 2)).toMatch(/odd seats 1–7/);
    const even = block({ parity: "even", seatsPerRow: 3, numbering: "rtl" });
    expect(seatsOf(even).filter((s) => s.row === "A").map((s) => s.seat)).toEqual([6, 4, 2]);
  });

  it("leaves gaps where seats are marked missing, and counts round them in directions", () => {
    const b = toggleMissing(block(), "A", 1);
    expect(seatCount(b)).toBe(23);
    expect(findSeat([b], "T", "A", 1)).toBeNull();
    expect(seatProblem([b], "T", "A", 1)).toMatch(/no seat 1/);
    const plan = { levels: [{ level: 0, name: "Ground floor" }], markers: [] };
    const guide = seatDirections(plan, "Exhibition Hall 1", 0, b, "A", 2);
    expect(guide?.steps.at(-1)).toMatch(/first seat in from the left-hand end/);
  });

  it("adds room for a cross aisle behind a row", () => {
    const b = block();
    const gap = (x: SeatBlock) => {
      const y = (row: string) => seatsOf(x).find((s) => s.row === row)!.y;
      return [y("B") - y("A"), y("C") - y("B")];
    };
    const [ab, bc] = gap(toggleCrossAisle(b, "B"));
    expect(bc).toBeGreaterThan(ab! * 1.5);
  });
});

describe("seat blocks: editing by hand", () => {
  it("inserts and deletes rows, keeping marks on the same seats", () => {
    const b = toggleMissing(toggleCrossAisle(block(), "B"), "B", 3);
    const front = insertRow(b, 0, false);
    expect(front.rows).toBe(5);
    // The old row B is now C.
    expect(front.missing).toEqual(["C-3"]);
    expect(front.crossAisleAfter).toEqual(["C"]);
    const back = deleteRow(front, 2);
    expect(back.missing).toEqual([]);
    expect(back.crossAisleAfter).toEqual([]);
    expect(seatCount(back)).toBe(24);
    const custom = renameRow(b, 1, "BB")!;
    expect(custom.rows).toEqual(["A", "BB", "C", "D"]);
    expect(custom.missing).toEqual(["BB-3"]);
    expect(renameRow(b, 1, "A")).toBeNull();
  });

  it("keeps blocks inside their area when moving, fitting and copying", () => {
    const plan = checkPlan(moonshotPlan).plan!;
    const exh1 = plan.areas.find((a) => a.code === "EXH1")!.shape;
    const bowl = plan.areas.find((a) => a.code === "BOWL")!.shape;
    const inBowl = plan.seating.find((b) => b.code === "C")!;
    expect(blockInside(inBowl, bowl)).toBe(true);

    // Moved into Exhibition Hall 1 from the bowl: completely inside it.
    const fitted = fitBlock({ ...inBowl, area: "EXH1" }, exh1, { keepSize: true })!;
    expect(fitted).not.toBeNull();
    expect(blockInside({ ...inBowl, layout: fitted }, exh1)).toBe(true);

    // Dragging far away stops at the edge.
    const moved = { ...inBowl, layout: clampMove(inBowl, bowl, 0, 40) };
    expect(blockInside(moved, bowl)).toBe(true);
    expect(seatsOf(moved)[0]!.y).toBeGreaterThan(seatsOf(inBowl)[0]!.y);

    const copy = duplicateBlock(inBowl, plan.seating.map((b) => b.code), bowl);
    expect(copy.code).toBe("A");
    expect(blockInside(copy, bowl)).toBe(true);
  });

  it("rejects a block on a different floor from its area", () => {
    const plan = checkPlan(moonshotPlan).plan!;
    const wrong = { ...plan, seating: [{ ...plan.seating[0]!, area: "EXH1", level: 5 }] };
    expect(checkPlan(wrong).errors.join()).toMatch(/level 5, but area EXH1 is on level 0/);
  });
});

describe("stages", () => {
  const plan = () => checkPlan(moonshotPlan).plan!;
  const stage = (p: VenuePlan) => p.markers.find((m) => m.kind === "stage")!;

  it("lets several blocks share one stage, and checks the link", () => {
    const p = plan();
    expect(p.seating.every((b) => b.stage === "Main Bowl stage")).toBe(true);
    expect(checkPlan(p).errors).toEqual([]);
    const broken = { ...p, seating: [{ ...p.seating[0]!, stage: "Nope" }] };
    expect(checkPlan(broken).errors.join()).toMatch(/faces stage "Nope", but there's no stage marker/);
  });

  it("turns straight rows to face a stage and sets their distance from it", () => {
    const b = block();
    const st: [number, number] = [64, 40]; // straight below the block
    const faced = { ...b, layout: faceStage(b, st) };
    // The front row is now the one nearest the stage.
    const row = (r: string) => seatsOf(faced).filter((s) => s.row === r);
    const near = (r: string) => Math.min(...row(r).map((s) => Math.hypot(s.x - st[0], s.y - st[1])));
    expect(near("A")).toBeLessThan(near("D"));
    const moved = { ...faced, layout: setStageDistance(faced, st, 5) };
    expect(stageDistance(moved, st)).toBeCloseTo(5, 1);
    expect(seatCount(moved)).toBe(seatCount(b));
  });

  it("keeps curved rows centred on their stage when dragged or copied", () => {
    const p = plan();
    const st = stage(p);
    const c = p.seating.find((b) => b.code === "C")!;
    if (c.layout.type !== "arc") throw new Error("expected curved rows");
    const turned = dragArc(c.layout, blockCentre(c), [blockCentre(c)[0] + 3, blockCentre(c)[1]]);
    expect([turned.cx, turned.cy]).toEqual([st.x, st.y]);
    expect(turned.r1 - turned.r0).toBeCloseTo(c.layout.r1 - c.layout.r0, 5);
    const bowl = p.areas.find((a) => a.code === "BOWL")!.shape;
    const copy = duplicateBlock(c, ["L", "C", "R"], bowl, [st.x, st.y]);
    expect(copy.stage).toBe("Main Bowl stage");
    if (copy.layout.type !== "arc") throw new Error("expected curved rows");
    expect([copy.layout.cx, copy.layout.cy]).toEqual([st.x, st.y]);
    // A new block has no stage of its own.
    expect(block().stage).toBeUndefined();
  });
});

describe("plan drafts", () => {
  it("keeps a live event's edits as a draft until they're published", async () => {
    const cookie = await planner();
    const live = (await call<VenuePlan>("GET", `${EVENT}/plan`, undefined, cookie)).json;
    const edited = { ...live, seating: live.seating.filter((b) => b.code !== "L") };

    const saved = await call("PUT", `${EVENT}/plan/draft`, edited, cookie);
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ published: false, hasDraft: true, ok: true });
    // Bisi's ticket (and the test tickets) in block L no longer have a seat.
    expect(saved.json.unmatchedTickets).toBeGreaterThan(0);

    // Guests still see the live plan; the dashboard gets the draft back.
    expect((await call<VenuePlan>("GET", `${EVENT}/plan`, undefined, cookie)).json.seating).toHaveLength(3);
    const draft = await call("GET", `${EVENT}/plan/draft`, undefined, cookie);
    expect(draft.json.hasDraft).toBe(true);
    expect(draft.json.plan.seating).toHaveLength(2);
    expect((await call("GET", EVENT, undefined, cookie)).json.hasPlanDraft).toBe(true);

    const pub = await call("POST", `${EVENT}/plan/publish`, {}, cookie);
    expect(pub.json).toMatchObject({ applied: true });
    expect((await call<VenuePlan>("GET", `${EVENT}/plan`, undefined, cookie)).json.seating).toHaveLength(2);
    expect((await call("GET", `${EVENT}/plan/draft`, undefined, cookie)).json.hasDraft).toBe(false);
    expect((await call("POST", `${EVENT}/plan/publish`, {}, cookie)).status).toBe(409);
  });

  it("saves drafts that don't pass the checks yet, and discards them", async () => {
    const cookie = await planner();
    const live = (await call<VenuePlan>("GET", `${EVENT}/plan`, undefined, cookie)).json;
    const broken = { ...live, seating: [{ ...live.seating[0]!, area: "NOPE" }] };
    const saved = await call("PUT", `${EVENT}/plan/draft`, broken, cookie);
    expect(saved.json).toMatchObject({ published: false, ok: false });
    expect(saved.json.errors.join()).toMatch(/unknown area NOPE/);
    expect((await call("POST", `${EVENT}/plan/publish`, {}, cookie)).json.applied).toBe(false);
    expect((await call("DELETE", `${EVENT}/plan/draft`, undefined, cookie)).json.discarded).toBe(true);
    expect((await call("GET", `${EVENT}/plan/draft`, undefined, cookie)).json.hasDraft).toBe(false);
    // Unreadable files are refused outright.
    expect((await call("PUT", `${EVENT}/plan/draft`, { hello: 1 }, cookie)).status).toBe(400);
  });

  it("applies a draft event's changes straight away and tracks wizard progress", async () => {
    const cookie = await planner();
    const created = await call("POST", "/partner/events", { name: "Draft Night", setupStep: 1 }, cookie);
    expect(created.json).toMatchObject({ status: "draft", setupStep: 1, templateCode: "BLANK" });
    const id = created.json.id as string;

    // Changing the starting plan in the wizard.
    const started = await call("POST", `/partner/events/${id}/plan/start`, { templateCode: "NATIONAL-THEATRE" }, cookie);
    expect(started.status).toBe(200);
    expect(started.json.templateCode).toBe("NATIONAL-THEATRE");
    const plan = (await call<VenuePlan>("GET", `/partner/events/${id}/plan`, undefined, cookie)).json;
    expect(plan.areas.some((a) => a.code === "BOWL")).toBe(true);

    const withSeats = { ...plan, seating: [{ ...block(), area: "EXH1" }] };
    const saved = await call("PUT", `/partner/events/${id}/plan/draft`, withSeats, cookie);
    expect(saved.json).toMatchObject({ published: true, hasDraft: false });
    expect((await call<VenuePlan>("GET", `/partner/events/${id}/plan`, undefined, cookie)).json.seating).toHaveLength(1);

    const done = await call("PATCH", `/partner/events/${id}`, { setupStep: null }, cookie);
    expect(done.json.setupStep).toBeNull();

    // A live event's plan can't be swapped for a template.
    expect((await call("POST", `${EVENT}/plan/start`, { templateCode: "NATIONAL-THEATRE" }, cookie)).status).toBe(409);
  });
});
