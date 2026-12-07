import { pointInShape, shapeCentre, type Shape } from "./plan";
import { rotatePoint, rowLabel, rowLabels, seatsInRow, slotsOf, stagePoint, type SeatBlock, type SeatLayout } from "./seating";

/**
 * Editing seat blocks by hand: moving, sizing and turning a block inside its
 * area, and row and seat changes that keep row-labelled references (no-seat
 * marks, wheelchair spaces, cross aisles) pointing at the same seats.
 * Pure functions, shared by the dashboard editor and the tests.
 */

type Rows = Extract<SeatLayout, { type: "rows" }>;
type Arc = Extract<SeatLayout, { type: "arc" }>;
type Pt = [number, number];

const r2 = (n: number) => Math.round(n * 100) / 100;

/* ------------------------------------------------------------------ geometry */

export function blockBounds(b: SeatBlock): { x0: number; y0: number; x1: number; y1: number } {
  const s = slotsOf(b);
  const xs = s.map((p) => p.x);
  const ys = s.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

export function blockCentre(b: SeatBlock): Pt {
  const { x0, y0, x1, y1 } = blockBounds(b);
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

export function moveLayout(l: SeatLayout, dx: number, dy: number): SeatLayout {
  if (l.type === "arc") return { ...l, cx: r2(l.cx + dx), cy: r2(l.cy + dy) };
  return { ...l, x: r2(l.x + dx), y: r2(l.y + dy) };
}

/** Grows or shrinks a layout by `k` about a point. */
export function scaleLayout(l: SeatLayout, k: number, [px, py]: Pt): SeatLayout {
  if (l.type === "arc") return { ...l, cx: r2(px + (l.cx - px) * k), cy: r2(py + (l.cy - py) * k), r0: r2(l.r0 * k), r1: r2(l.r1 * k) };
  return { ...l, x: r2(px + (l.x - px) * k), y: r2(py + (l.y - py) * k), w: r2(l.w * k), h: r2(l.h * k) };
}

/** Turns a block clockwise by `deg` about its own middle. */
export function rotateBlock(b: SeatBlock, deg: number): SeatLayout {
  const l = b.layout;
  if (l.type === "rows") {
    const rotate = (((l.rotate ?? 0) + deg) % 360 + 360) % 360;
    return { ...l, rotate: rotate > 180 ? rotate - 360 : rotate };
  }
  const [px, py] = blockCentre(b);
  const [cx, cy] = rotatePoint([l.cx, l.cy], px, py, deg);
  return { ...l, cx: r2(cx), cy: r2(cy), a0: r2(l.a0 + deg), a1: r2(l.a1 + deg) };
}

/** True when every seat position (gaps included) is inside the shape. */
export function blockInside(b: SeatBlock, shape: Shape): boolean {
  return slotsOf(b).every((p) => pointInShape(p.x, p.y, shape));
}

const withLayout = (b: SeatBlock, layout: SeatLayout): SeatBlock => ({ ...b, layout });

/**
 * Moves a block as far as it can go towards (dx, dy) without leaving the area.
 * A block that is already partly outside moves freely, so it can be dragged back in.
 */
export function clampMove(b: SeatBlock, shape: Shape, dx: number, dy: number): SeatLayout {
  const full = moveLayout(b.layout, dx, dy);
  if (!blockInside(b, shape) || blockInside(withLayout(b, full), shape)) return full;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (blockInside(withLayout(b, moveLayout(b.layout, dx * mid, dy * mid)), shape)) lo = mid;
    else hi = mid;
  }
  return moveLayout(b.layout, dx * lo, dy * lo);
}

/**
 * Puts a block inside an area: centred on `at` (or the area's middle) and sized
 * to fit. keepSize only shrinks a block that wouldn't fit; otherwise it fills
 * `fill` of the room available. Null when the area is too small for any block.
 */
export function fitBlock(b: SeatBlock, shape: Shape, opts: { at?: Pt; fill?: number; keepSize?: boolean } = {}): SeatLayout | null {
  const target = opts.at && pointInShape(opts.at[0], opts.at[1], shape) ? opts.at : shapeCentre(shape);
  const [cx, cy] = blockCentre(b);
  const moved = moveLayout(b.layout, target[0] - cx, target[1] - cy);
  const fits = (k: number) => blockInside(withLayout(b, scaleLayout(moved, k, target)), shape);
  if (!fits(0.02)) return null;
  let lo = 0.02;
  let hi = 8;
  if (fits(hi)) lo = hi;
  for (let i = 0; i < 20 && hi - lo > 0.001; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  const k = opts.keepSize ? Math.min(1, lo * 0.98) : lo * (opts.fill ?? 0.9);
  return scaleLayout(moved, k, target);
}

/** Resizes straight rows from the corner behind and to the right of the stage, keeping the opposite corner still. */
export function resizeRows(l: Rows, dx: number, dy: number, min = 1): Rows {
  const a = ((l.rotate ?? 0) * Math.PI) / 180;
  const u: Pt = [Math.cos(a), Math.sin(a)];
  const v: Pt = [-Math.sin(a), Math.cos(a)];
  const w = Math.max(min, l.w + dx * u[0] + dy * u[1]);
  const h = Math.max(min, l.h + dx * v[0] + dy * v[1]);
  const cx = l.x + l.w / 2 + (u[0] * (w - l.w)) / 2 + (v[0] * (h - l.h)) / 2;
  const cy = l.y + l.h / 2 + (u[1] * (w - l.w)) / 2 + (v[1] * (h - l.h)) / 2;
  return { ...l, x: r2(cx - w / 2), y: r2(cy - h / 2), w: r2(w), h: r2(h) };
}

/** Where the resize handle of a rows box is drawn (its far corner, turned with the box). */
export function rowsHandle(l: Rows): Pt {
  return rotatePoint([l.x + l.w, l.y + l.h], l.x + l.w / 2, l.y + l.h / 2, l.rotate ?? 0);
}

const angleOf = ([x, y]: Pt, cx: number, cy: number) => (Math.atan2(x - cx, cy - y) * 180) / Math.PI;
const angleDiff = (a: number, b: number) => ((((a - b) % 360) + 540) % 360) - 180;

/** Curved rows: "depth" moves the back row to the pointer, "spread" widens or narrows the arc symmetrically. */
export function resizeArc(l: Arc, handle: "depth" | "spread", p: Pt): Arc {
  if (handle === "depth") return { ...l, r1: r2(Math.max(l.r0 + 0.5, Math.hypot(p[0] - l.cx, p[1] - l.cy))) };
  const mid = (l.a0 + l.a1) / 2;
  const half = Math.min(175, Math.max(3, Math.abs(angleDiff(angleOf(p, l.cx, l.cy), mid))));
  return { ...l, a0: r2(mid - half), a1: r2(mid + half) };
}

/** Where the arc handles are drawn: the middle of the back row and its right-hand end (facing the stage). */
export function arcHandles(l: Arc): { depth: Pt; spread: Pt } {
  const at = (r: number, deg: number): Pt => [l.cx + r * Math.sin((deg * Math.PI) / 180), l.cy - r * Math.cos((deg * Math.PI) / 180)];
  return { depth: at(l.r1, (l.a0 + l.a1) / 2), spread: at(l.r1, l.a0) };
}

/* ------------------------------------------------------------------ rows and seats */

/** Rewrites row-labelled references after rows are relabelled; `map` gives each old label's new one (or null if gone). */
function remapRows(b: SeatBlock, map: Map<string, string | null>): Pick<SeatBlock, "missing" | "accessible" | "crossAisleAfter"> {
  const seatRef = (refs: string[]) =>
    refs.flatMap((ref) => {
      const [row, seat] = ref.split("-");
      const to = map.has(row ?? "") ? map.get(row ?? "") : row;
      return to ? [`${to}-${seat}`] : [];
    });
  return {
    missing: seatRef(b.missing ?? []),
    accessible: seatRef(b.accessible),
    crossAisleAfter: (b.crossAisleAfter ?? []).flatMap((r) => {
      const to = map.has(r) ? map.get(r) : r;
      return to ? [to] : [];
    }),
  };
}

const seatsArray = (b: SeatBlock) => rowLabels(b).map((_, i) => seatsInRow(b, i));

/** A label not used by the block yet, for rows added to a block with its own labels. */
export function freeRowLabel(b: SeatBlock): string {
  const used = new Set(rowLabels(b));
  for (let i = 0; ; i++) if (!used.has(rowLabel(i))) return rowLabel(i);
}

/**
 * Adds a row in front of (`behind` false) or behind row `index`, with the same
 * number of seats. Blocks lettered A, B, C… are relabelled so letters stay in
 * order; blocks with their own labels get `label` (or a free one).
 */
export function insertRow(b: SeatBlock, index: number, behind: boolean, label?: string): SeatBlock {
  const at = behind ? index + 1 : index;
  const old = rowLabels(b);
  const seats = seatsArray(b);
  seats.splice(at, 0, seats[index] ?? seats[seats.length - 1] ?? 10);
  if (typeof b.rows === "number") {
    const map = new Map(old.map((l, i) => [l, rowLabel(i < at ? i : i + 1)] as const));
    return { ...b, rows: b.rows + 1, seatsPerRow: seats, ...remapRows(b, map) };
  }
  const rows = [...old];
  rows.splice(at, 0, (label?.trim().toUpperCase() || freeRowLabel(b)).slice(0, 4));
  return { ...b, rows, seatsPerRow: seats };
}

export function deleteRow(b: SeatBlock, index: number): SeatBlock {
  const old = rowLabels(b);
  if (old.length <= 1) return b;
  const seats = seatsArray(b).filter((_, i) => i !== index);
  if (typeof b.rows === "number") {
    const map = new Map(old.map((l, i) => [l, i === index ? null : rowLabel(i < index ? i : i - 1)] as const));
    return { ...b, rows: b.rows - 1, seatsPerRow: seats, ...remapRows(b, map) };
  }
  const map = new Map<string, string | null>([[old[index]!, null]]);
  return { ...b, rows: old.filter((_, i) => i !== index), seatsPerRow: seats, ...remapRows(b, map) };
}

/** Gives one row a new label (the block switches to its own labels). Null if the label is taken. */
export function renameRow(b: SeatBlock, index: number, label: string): SeatBlock | null {
  const old = rowLabels(b);
  const next = label.trim().toUpperCase().slice(0, 4);
  if (!next) return null;
  if (old.some((l, i) => l === next && i !== index)) return null;
  const rows = old.map((l, i) => (i === index ? next : l));
  return { ...b, rows, seatsPerRow: seatsArray(b), ...remapRows(b, new Map([[old[index]!, next]])) };
}

/** Changes how many seats one row has (1–200). */
export function setRowSeats(b: SeatBlock, index: number, n: number): SeatBlock {
  const seats = seatsArray(b);
  seats[index] = Math.max(1, Math.min(200, Math.round(n)));
  return { ...b, seatsPerRow: seats.every((s) => s === seats[0]) ? seats[0]! : seats };
}

const toggle = <T>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** An aisle after this seat number, through every row. */
export const toggleAisle = (b: SeatBlock, seat: number): SeatBlock => ({ ...b, aisleAfter: toggle(b.aisleAfter, seat).sort((x, y) => x - y) });
/** A cross aisle behind this row. */
export const toggleCrossAisle = (b: SeatBlock, row: string): SeatBlock => ({ ...b, crossAisleAfter: toggle(b.crossAisleAfter ?? [], row) });
/** No seat here (pillar, camera position…), or put it back. */
export const toggleMissing = (b: SeatBlock, row: string, seat: number): SeatBlock => ({ ...b, missing: toggle(b.missing ?? [], `${row}-${seat}`) });
export const toggleAccessible = (b: SeatBlock, row: string, seat: number): SeatBlock => ({ ...b, accessible: toggle(b.accessible, `${row}-${seat}`) });

/** The next unused single-letter (then numbered) block code. */
export function nextBlockCode(codes: Iterable<string>): string {
  const taken = new Set(codes);
  for (let i = 0; i < 26; i++) {
    const c = String.fromCharCode(65 + i);
    if (!taken.has(c)) return c;
  }
  for (let n = 1; ; n++) if (!taken.has(`B${n}`)) return `B${n}`;
}

/**
 * A copy of a block beside it (right, left, behind, in front), still inside the
 * area; shrunk into the middle of the area if there's no room beside it.
 */
export function duplicateBlock(b: SeatBlock, codes: Iterable<string>, shape: Shape, stage?: Pt): SeatBlock {
  const code = nextBlockCode(codes);
  // The copy faces the same stage (if any); it never gets a stage of its own.
  const copy: SeatBlock = { ...b, code, name: `Block ${code}`, accessible: [], missing: [...(b.missing ?? [])] };
  const l = b.layout;
  if (stage && l.type === "arc") {
    // Curved rows round a stage: the copy goes next to it, round the same stage.
    const span = (l.a1 - l.a0) * 1.08;
    for (const k of [1, -1, 2, -2]) {
      const turned = withLayout(copy, orbitArc(l, span * k, 0));
      if (blockInside(turned, shape)) return turned;
    }
    return withLayout(copy, orbitArc(l, span, 0));
  }
  const { x0, y0, x1, y1 } = blockBounds(b);
  const w = (x1 - x0) * 1.15 + 1;
  const h = (y1 - y0) * 1.15 + 1;
  for (const [dx, dy] of [[w, 0], [-w, 0], [0, h], [0, -h]] as const) {
    let moved = withLayout(copy, moveLayout(b.layout, dx, dy));
    if (stage) moved = withLayout(moved, faceStage(moved, stage));
    if (blockInside(moved, shape)) return moved;
  }
  const fitted = fitBlock(copy, shape, { keepSize: true });
  return fitted ? withLayout(copy, fitted) : copy;
}

/* ------------------------------------------------------------------ stages */

/** Compass-style bearing from one point to another: degrees clockwise from the top of the canvas. */
const bearing = (from: Pt, to: Pt) => (Math.atan2(to[0] - from[0], from[1] - to[1]) * 180) / Math.PI;
const half = (deg: number) => {
  const d = ((deg % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
};
const boxCentre = (l: Rows): Pt => [l.x + l.w / 2, l.y + l.h / 2];

/**
 * Points a block at a stage: curved rows are re-centred on it (keeping their
 * depth and spread, on the side the block is now), straight rows turn so their
 * front faces it.
 */
export function faceStage(b: SeatBlock, stage: Pt): SeatLayout {
  const l = b.layout;
  if (l.type === "arc") {
    const c = blockCentre(b);
    const depth = l.r1 - l.r0;
    const span = l.a1 - l.a0;
    const r0 = Math.max(0.5, Math.hypot(c[0] - stage[0], c[1] - stage[1]) - depth / 2);
    const mid = bearing(stage, c);
    return { ...l, cx: r2(stage[0]), cy: r2(stage[1]), r0: r2(r0), r1: r2(r0 + depth), a0: r2(mid - span / 2), a1: r2(mid + span / 2) };
  }
  const c = boxCentre(l);
  // Rows across the box keep their length: a box whose stage was at the side swaps width and depth.
  const sideways = l.front === "left" || l.front === "right";
  const w = sideways ? l.h : l.w;
  const h = sideways ? l.w : l.h;
  return { ...l, front: "top", x: r2(c[0] - w / 2), y: r2(c[1] - h / 2), w, h, rotate: r2(half(bearing(c, stage))) };
}

/** How far the front of the block is from the stage. */
export function stageDistance(b: SeatBlock, stage: Pt): number {
  const l = b.layout;
  // Curved rows are centred on their stage, so it's the front row's radius.
  if (l.type === "arc") return r2(l.r0);
  const [fx, fy] = stagePoint(l);
  return r2(Math.hypot(fx - stage[0], fy - stage[1]));
}

/** Moves the block towards or away from the stage so its front is `d` from it. */
export function setStageDistance(b: SeatBlock, stage: Pt, d: number): SeatLayout {
  const l = b.layout;
  const want = Math.max(0, d);
  if (l.type === "arc") return orbitArc(l, 0, want - l.r0);
  const front = stagePoint(l);
  const c = boxCentre(l);
  let dx = front[0] - stage[0];
  let dy = front[1] - stage[1];
  let len = Math.hypot(dx, dy);
  if (len < 0.01) {
    // On the stage already: move straight back, away from it.
    dx = c[0] - front[0];
    dy = c[1] - front[1];
    len = Math.hypot(dx, dy) || 1;
  }
  const by = want - stageDistance(b, stage);
  return moveLayout(l, (dx / len) * by, (dy / len) * by);
}

/**
 * Curved rows moved round their stage (`turn` degrees) and towards or away from it
 * (`out`). The block keeps its real size: nearer the stage its rows wrap further
 * round (up to 300°), further away they cover a narrower angle, so seats never squash.
 */
export function orbitArc(l: Arc, turn: number, out: number): Arc {
  const depth = l.r1 - l.r0;
  const span = l.a1 - l.a0;
  const mid = l.r0 + depth / 2;
  const nearest = Math.max(0.3, (span * mid) / 300 - depth / 2);
  const r0 = Math.max(nearest, l.r0 + out);
  const wide = (span * mid) / (r0 + depth / 2);
  const centre = (l.a0 + l.a1) / 2 + turn;
  return { ...l, a0: r2(centre - wide / 2), a1: r2(centre + wide / 2), r0: r2(r0), r1: r2(r0 + depth) };
}

/** Curved rows dragged from `from` to `to`: they turn round the stage and move in or out with the pointer. */
export function dragArc(l: Arc, from: Pt, to: Pt): Arc {
  const c: Pt = [l.cx, l.cy];
  const turn = half(bearing(c, to) - bearing(c, from));
  const out = Math.hypot(to[0] - c[0], to[1] - c[1]) - Math.hypot(from[0] - c[0], from[1] - c[1]);
  return orbitArc(l, turn, out);
}

/** Grows a block connected to a stage to fill its area, keeping it centred on (and facing) the stage. */
export function fitAroundStage(b: SeatBlock, shape: Shape, stage: Pt, fill = 0.92): SeatLayout | null {
  const fits = (k: number) => blockInside(withLayout(b, scaleLayout(b.layout, k, stage)), shape);
  if (!fits(0.05)) return null;
  let lo = 0.05;
  let hi = 6;
  if (fits(hi)) lo = hi;
  for (let i = 0; i < 20 && hi - lo > 0.001; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return scaleLayout(b.layout, lo * fill, stage);
}

/* ------------------------------------------------------------------ handles */

/** The resize handle: the back right-hand corner of straight rows, the end of the back row on curved ones. */
export function cornerHandle(b: SeatBlock): Pt {
  return b.layout.type === "rows" ? rowsHandle(b.layout) : arcHandles(b.layout).spread;
}

/** The turn handle sits just outside the resize handle, `gap` further out from the block's middle. */
export function turnHandle(b: SeatBlock, gap: number): Pt {
  const [hx, hy] = cornerHandle(b);
  const [cx, cy] = blockCentre(b);
  const len = Math.hypot(hx - cx, hy - cy) || 1;
  return [hx + ((hx - cx) / len) * gap, hy + ((hy - cy) / len) * gap];
}
