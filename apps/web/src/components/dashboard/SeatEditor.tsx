import {
  arcHandles,
  areaAt,
  blockBounds,
  blockStage,
  blockCentre,
  blockInside,
  checkPlan,
  clampMove,
  deleteRow,
  dragArc,
  duplicateBlock,
  faceStage,
  fitAroundStage,
  fitBlock,
  freeRowLabel,
  insertRow,
  moveLayout,
  nextBlockCode,
  orbitArc,
  renameRow,
  resizeArc,
  resizeRows,
  rotateBlock,
  rotatePoint,
  rowLabels,
  rowsHandle,
  seatBlockSchema,
  seatCount,
  seatsInRow,
  setRowSeats,
  setStageDistance,
  shapePath,
  shapePoints,
  slotsOf,
  stageDistance,
  stagePoint,
  toggleAccessible,
  turnHandle,
  toggleAisle,
  toggleCrossAisle,
  toggleMissing,
  type SeatBlock,
  type SeatLayout,
  type VenuePlan,
} from "@layovr/shared";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Field } from "@/components/ui-bits";
import { cn } from "@/lib/utils";

/**
 * Seat blocks drawn and edited on the venue plan, one floor and one area at a
 * time. Blocks stay inside their area: dragging stops at its edge, and dropping
 * a block on another area (or picking one in the panel) moves it there.
 * Right-click (long-press on a phone) a seat for row, aisle and seat changes.
 * Every change goes to onChange, which saves as you go.
 */

type Area = VenuePlan["areas"][number];
type Marker = VenuePlan["markers"][number];
type Pt = [number, number];
type Drag =
  | { kind: "move"; code: string; at: Pt; base: VenuePlan; client: Pt }
  | { kind: "stage"; label: string; at: Pt; base: VenuePlan; client: Pt }
  | { kind: "resize"; code: string; handle: "corner" | "depth" | "spread"; at: Pt; base: VenuePlan; client: Pt }
  | { kind: "rotate"; code: string; start: number; pivot: Pt; base: VenuePlan; client: Pt };
type Menu = { x: number; y: number; sheet: boolean; touch?: boolean; code: string; rowIndex?: number; seat?: number; missing?: boolean };

const onFloor = (l: number | undefined, level: number) => l === undefined || l === level;
const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><circle cx='12' cy='12' r='11' fill='white' stroke='black'/><text x='12' y='17' font-size='15' text-anchor='middle'>⟳</text></svg>",
)}") 12 12, grab`;
const deg = ([x, y]: Pt, [cx, cy]: Pt) => (Math.atan2(x - cx, cy - y) * 180) / Math.PI;

/** Seat circle radius from how tightly seats and rows are packed. */
function seatRadius(b: SeatBlock): number {
  const s = slotsOf(b);
  const d = (a: (typeof s)[number] | undefined, c: (typeof s)[number] | undefined) => (a && c ? Math.hypot(a.x - c.x, a.y - c.y) : Infinity);
  const row0 = s.filter((p) => p.rowIndex === 0);
  const row1 = s.filter((p) => p.rowIndex === 1);
  const across = Math.min(...row0.slice(1).map((p, i) => d(p, row0[i])));
  const back = row1.length ? Math.min(...row1.map((p) => d(p, row0[0]))) : Infinity;
  const r = Math.min(across, back) * 0.4;
  return Number.isFinite(r) && r > 0 ? r : 0.5;
}

/** The outline drawn round a selected block. */
function outline(b: SeatBlock, pad: number): string {
  const l = b.layout;
  if (l.type === "arc") {
    const padDeg = (pad / Math.max(l.r1, 0.1)) * (180 / Math.PI);
    return shapePath({ type: "sector", cx: l.cx, cy: l.cy, r0: Math.max(0, l.r0 - pad), r1: l.r1 + pad, a0: l.a0 - padDeg, a1: l.a1 + padDeg });
  }
  const c: Pt = [l.x + l.w / 2, l.y + l.h / 2];
  const corners: Pt[] = [
    [l.x - pad, l.y - pad],
    [l.x + l.w + pad, l.y - pad],
    [l.x + l.w + pad, l.y + l.h + pad],
    [l.x - pad, l.y + l.h + pad],
  ];
  return `M${corners.map((p) => rotatePoint(p, c[0], c[1], l.rotate ?? 0).join(" ")).join("L")}Z`;
}

/** The front row, pushed a little towards the stage side: drawn as the block's front edge. */
function frontLine(b: SeatBlock, r: number): string {
  const row = slotsOf(b).filter((p) => p.rowIndex === 0);
  const [cx, cy] = blockCentre(b);
  const [sx, sy] = stagePoint(b.layout);
  const len = Math.hypot(sx - cx, sy - cy) || 1;
  const [dx, dy] = [((sx - cx) / len) * r * 2.4, ((sy - cy) / len) * r * 2.4];
  return row.map((p) => `${p.x + dx},${p.y + dy}`).join(" ");
}

export function SeatEditor({
  initial,
  onChange,
  status,
}: {
  initial: VenuePlan;
  onChange: (plan: VenuePlan) => void;
  status: ReactNode;
}) {
  const [doc, setDoc] = useState<VenuePlan>(initial);
  const [past, setPast] = useState<VenuePlan[]>([]);
  const [future, setFuture] = useState<VenuePlan[]>([]);
  const firstBlock = initial.seating[0];
  const areaOf = (code: string | undefined, plan: VenuePlan = doc) => plan.areas.find((a) => a.code === code);
  const floorOf = (b: SeatBlock, plan: VenuePlan = doc) => b.level ?? areaOf(b.area, plan)?.level;
  const [level, setLevel] = useState<number>(() => {
    const f = firstBlock ? (firstBlock.level ?? initial.areas.find((a) => a.code === firstBlock.area)?.level) : undefined;
    return f ?? Math.min(...initial.levels.map((l) => l.level));
  });
  const [areaCode, setAreaCode] = useState<string | undefined>(
    () => firstBlock?.area ?? (initial.areas.find((a) => a.kind === "hall") ?? initial.areas[0])?.code,
  );
  const [sel, setSel] = useState<string | null>(null);
  const [zoom, setZoom] = useState<"block" | "area" | "floor">("area");
  const [big, setBig] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [dropTo, setDropTo] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [stageSel, setStageSel] = useState<string | null>(null);
  const hoverOff = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const svgRef = useRef<SVGSVGElement>(null);

  // Save as you go.
  const changed = useRef(false);
  useEffect(() => {
    if (!changed.current && doc === initial) return;
    changed.current = true;
    onChange(doc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const commit = (next: VenuePlan, base: VenuePlan = doc) => {
    setPast((p) => [...p.slice(-49), base]);
    setFuture([]);
    setDoc(next);
  };
  const undo = () => {
    const prev = past.at(-1);
    if (!prev) return;
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [doc, ...f]);
    setDoc(prev);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, doc]);
    setDoc(next);
  };

  const blocks = doc.seating;
  const selected = blocks.find((b) => b.code === sel);
  const area = areaOf(areaCode);
  const floorAreas = doc.areas.filter((a) => onFloor(a.level, level));
  const floorBlocks = blocks.filter((b) => onFloor(floorOf(b), level) && floorAreas.some((a) => a.code === b.area));
  useEffect(() => {
    if (!selected && zoom === "block") setZoom("area");
  }, [selected, zoom]);
  const check = useMemo(() => checkPlan(doc), [doc]);
  const seatIssues = [...check.errors, ...check.warnings].filter((m) => m.startsWith("Seat block"));
  const radius = useMemo(() => new Map(blocks.map((b) => [b.code, seatRadius(b)])), [blocks]);

  /** The stage a block is connected to, if any. */
  const stageOf = (b: SeatBlock, plan: VenuePlan = doc): Pt | undefined => {
    const m = b.stage ? plan.markers.find((x) => x.kind === "stage" && x.label === b.stage) : undefined;
    return m ? [m.x, m.y] : undefined;
  };
  const stages = doc.markers.filter((m) => m.kind === "stage");
  const setBlock = (code: string, next: SeatBlock, base: VenuePlan = doc) =>
    ({ ...base, seating: base.seating.map((b) => (b.code === code ? next : b)) }) satisfies VenuePlan;
  const updateBlock = (code: string, fn: (b: SeatBlock) => SeatBlock | null) => {
    const b = blocks.find((x) => x.code === code);
    const next = b && fn(b);
    if (next) commit(setBlock(code, next));
  };

  /* ---------------------------------------------------------- view */

  const { width: W, height: H } = doc.canvas;
  // The frame: the selected block (big enough to touch single seats on a phone), its area, or the whole floor.
  // It holds still while something is being dragged.
  const frame = useRef({ x: 0, y: 0, w: W, h: H });
  const view = (() => {
    if (drag) return frame.current;
    let pts: Pt[] | null = null;
    if (zoom === "block" && selected) {
      const { x0, y0, x1, y1 } = blockBounds(selected);
      pts = [[x0, y0], [x1, y1], blockStage(selected, doc.markers)];
    } else if (zoom !== "floor" && area) {
      pts = [
        ...shapePoints(area.shape),
        ...blocks.filter((b) => b.area === area.code).flatMap((b) => {
          const { x0, y0, x1, y1 } = blockBounds(b);
          return [[x0, y0], [x1, y1]] as Pt[];
        }),
      ];
    }
    if (!pts) return { x: 0, y: 0, w: W, h: H };
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const pad = span * (zoom === "block" ? 0.22 : 0.08) + 1;
    return { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 };
  })();
  frame.current = view;
  const u = Math.max(view.w, view.h) / 100;

  const toCanvas = (e: { clientX: number; clientY: number }): Pt => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };

  const goToArea = (a: Area) => {
    setAreaCode(a.code);
    if (a.level !== undefined) setLevel(a.level);
  };

  /* ---------------------------------------------------------- blocks */

  const addBlock = () => {
    if (!area) {
      toast("Pick an area first.");
      return;
    }
    const code = nextBlockCode(blocks.map((b) => b.code));
    const draft = seatBlockSchema.parse({
      code,
      name: `Block ${code}`,
      area: area.code,
      ...(area.level === undefined ? { level } : {}),
      layout: { type: "rows", x: 0, y: 0, w: 12, h: 8, front: "top" },
      rows: 8,
      seatsPerRow: 12,
    });
    const layout = fitBlock(draft, area.shape, { fill: 0.5 });
    if (!layout) {
      toast.error(`${area.name} is too small for a seat block.`);
      return;
    }
    commit({ ...doc, seating: [...blocks, { ...draft, layout }] });
    setSel(code);
    setZoom("block");
  };

  /** Moves a block into another area, keeping its size if it fits. */
  const moveToArea = (b: SeatBlock, to: Area, at?: Pt, base: VenuePlan = doc) => {
    const level0 = to.level === undefined ? (b.level ?? level) : undefined;
    const moved: SeatBlock = { ...b, area: to.code };
    if (level0 === undefined) delete moved.level;
    else moved.level = level0;
    // The stage belongs to the old area: the block lets go of it.
    if (moved.stage) delete moved.stage;
    const layout = fitBlock(moved, to.shape, { keepSize: true, ...(at ? { at } : {}) });
    if (!layout) {
      toast.error(`${to.name} is too small for ${b.name}.`);
      return;
    }
    commit(setBlock(b.code, { ...moved, layout }, base), base);
    goToArea(to);
    toast(`${b.name} moved to ${to.name}${b.stage ? ` (no longer facing ${b.stage})` : ""}`, { action: { label: "Undo", onClick: () => setDoc(base) } });
  };

  const removeBlock = (b: SeatBlock) => {
    if (!window.confirm(`Delete ${b.name} (${seatCount(b)} seats)? Tickets for it will no longer match a seat.`)) return;
    commit({ ...doc, seating: blocks.filter((x) => x.code !== b.code) });
    setSel(null);
  };

  const duplicate = (b: SeatBlock) => {
    const a = areaOf(b.area);
    if (!a) return;
    const copy = duplicateBlock(b, blocks.map((x) => x.code), a.shape, stageOf(b));
    commit({ ...doc, seating: [...blocks, copy] });
    setSel(copy.code);
  };

  const fitToArea = (b: SeatBlock) => {
    const a = areaOf(b.area);
    const stage = stageOf(b);
    const layout = a && (stage ? fitAroundStage(b, a.shape, stage) : fitBlock(b, a.shape, { fill: 0.92 }));
    if (layout) updateBlock(b.code, () => ({ ...b, layout }));
  };

  /** Turns a block, unless that would push seats out of its area. */
  const rotate = (b: SeatBlock, by: number) => {
    const a = areaOf(b.area);
    // Curved rows on a stage turn round it; everything else turns about its own middle.
    const next = { ...b, layout: b.layout.type === "arc" && stageOf(b) ? orbitArc(b.layout, by, 0) : rotateBlock(b, by) };
    if (a && !blockInside(next, a.shape) && blockInside(b, a.shape)) {
      const fitted = fitBlock(next, a.shape, { keepSize: true, at: blockCentre(b) });
      if (!fitted) return toast.error("There's no room to turn it here.");
      return updateBlock(b.code, () => ({ ...next, layout: fitted }));
    }
    updateBlock(b.code, () => next);
  };

  /* ---------------------------------------------------------- stages */

  const connectStage = (b: SeatBlock, label: string | null) => {
    if (!label) {
      const next = { ...b };
      delete next.stage;
      return updateBlock(b.code, () => next);
    }
    const m = stages.find((x) => x.label === label);
    if (!m) return;
    const next: SeatBlock = { ...b, stage: label };
    updateBlock(b.code, () => ({ ...next, layout: faceStage(next, [m.x, m.y]) }));
  };

  /** A new stage just in front of the block, connected to it. */
  const newStage = (b: SeatBlock) => {
    const taken = new Set(doc.markers.map((m) => m.label));
    let n = stages.length + 1;
    while (taken.has(`Stage ${n}`)) n++;
    const label = `Stage ${n}`;
    const front = stagePoint(b.layout);
    const c = blockCentre(b);
    const len = Math.hypot(front[0] - c[0], front[1] - c[1]);
    const away = b.layout.type === "arc" ? 0 : Math.max(1, len * 0.6);
    const at: Pt = len ? [front[0] + ((front[0] - c[0]) / len) * away, front[1] + ((front[1] - c[1]) / len) * away] : front;
    const areaLevel = areaOf(b.area)?.level;
    const m: Marker = { kind: "stage", label, x: Math.round(at[0] * 100) / 100, y: Math.round(at[1] * 100) / 100, status: "open", ...(areaLevel === undefined ? {} : { level: areaLevel }) };
    const next: SeatBlock = { ...b, stage: label };
    commit({ ...doc, markers: [...doc.markers, m], seating: blocks.map((x) => (x.code === b.code ? { ...next, layout: faceStage(next, at) } : x)) });
    toast(`${label} added in front of ${b.name}. Drag it to where the stage really is.`);
  };

  const renameStage = (from: string, to: string) => {
    const label = to.trim().slice(0, 80);
    if (!label || label === from) return;
    if (doc.markers.some((m) => m.label === label)) {
      toast.error(`Something on the plan is already called ${label}.`);
      return;
    }
    commit({
      ...doc,
      markers: doc.markers.map((m) => (m.kind === "stage" && m.label === from ? { ...m, label } : m)),
      seating: blocks.map((b) => (b.stage === from ? { ...b, stage: label } : b)),
    });
    setStageSel(label);
  };

  const deleteStage = (label: string) => {
    const n = blocks.filter((b) => b.stage === label).length;
    if (!window.confirm(`Delete ${label}?${n ? ` ${n} block${n === 1 ? "" : "s"} will stay where they are, no longer connected.` : ""}`)) return;
    commit({
      ...doc,
      markers: doc.markers.filter((m) => !(m.kind === "stage" && m.label === label)),
      seating: blocks.map((b) => {
        if (b.stage !== label) return b;
        const next = { ...b };
        delete next.stage;
        return next;
      }),
    });
    setStageSel(null);
  };

  /* ---------------------------------------------------------- pointer */

  const startMove = (e: ReactPointerEvent, b: SeatBlock, ctx?: Omit<Menu, "x" | "y" | "sheet" | "code">) => {
    // The right button opens the menu (contextmenu) instead; don't let the press deselect or re-frame first.
    e.stopPropagation();
    if (e.button === 2) return;
    setSel(b.code);
    setStageSel(null);
    setMenu(null);
    if (b.area !== areaCode) setAreaCode(b.area);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDrag({ kind: "move", code: b.code, at: toCanvas(e), base: doc, client: [e.clientX, e.clientY] });
    if (e.pointerType !== "mouse") {
      const { clientX, clientY } = e;
      clearTimeout(press.current);
      press.current = setTimeout(() => {
        setDoc(doc);
        setDrag(null);
        openMenu(clientX, clientY, b.code, { ...ctx, touch: true });
      }, 550);
    }
  };

  const startHandle = (e: ReactPointerEvent, b: SeatBlock, handle: "corner" | "depth" | "spread" | "rotate") => {
    e.stopPropagation();
    if (e.button === 2) return;
    setSel(b.code);
    setStageSel(null);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const at = toCanvas(e);
    if (handle === "rotate") {
      const st = stageOf(b);
      const pivot = b.layout.type === "arc" && st ? st : blockCentre(b);
      setDrag({ kind: "rotate", code: b.code, start: deg(at, pivot), pivot, base: doc, client: [e.clientX, e.clientY] });
    } else setDrag({ kind: "resize", code: b.code, handle, at, base: doc, client: [e.clientX, e.clientY] });
  };

  const startStage = (e: ReactPointerEvent, m: Marker) => {
    e.stopPropagation();
    if (e.button === 2) return;
    setStageSel(m.label);
    setSel(null);
    setMenu(null);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDrag({ kind: "stage", label: m.label, at: toCanvas(e), base: doc, client: [e.clientX, e.clientY] });
  };

  const onMove = (e: ReactPointerEvent) => {
    if (!drag) return;
    if (Math.hypot(e.clientX - drag.client[0], e.clientY - drag.client[1]) > 6) clearTimeout(press.current);
    const p = toCanvas(e);
    if (drag.kind === "stage") {
      // A stage carries the blocks that face it.
      const dx = p[0] - drag.at[0];
      const dy = p[1] - drag.at[1];
      const base = drag.base;
      setDoc({
        ...base,
        markers: base.markers.map((m) =>
          m.kind === "stage" && m.label === drag.label ? { ...m, x: Math.round((m.x + dx) * 100) / 100, y: Math.round((m.y + dy) * 100) / 100 } : m,
        ),
        seating: base.seating.map((b) => (b.stage === drag.label ? { ...b, layout: moveLayout(b.layout, dx, dy) } : b)),
      });
      return;
    }
    const b = drag.base.seating.find((x) => x.code === drag.code);
    if (!b) return;
    const a = areaOf(b.area, drag.base);
    let layout: SeatLayout;
    const st = stageOf(b, drag.base);
    if (drag.kind === "move" && b.layout.type === "arc" && st) {
      // Curved rows on a stage slide round it, nearer or further.
      layout = dragArc(b.layout, drag.at, p);
      const next = { ...b, layout };
      if (a && !blockInside(next, a.shape)) return;
      // Passing over the stage itself would swing the block to the far side in one step: ignore that move.
      const now = doc.seating.find((x) => x.code === b.code)?.layout;
      if (now?.type === "arc" && Math.abs(layout.a0 - now.a0) > 60) return;
      setDoc(setBlock(b.code, next, drag.base));
      return;
    } else if (drag.kind === "move") {
      const dx = p[0] - drag.at[0];
      const dy = p[1] - drag.at[1];
      layout = a ? clampMove(b, a.shape, dx, dy) : moveLayout(b.layout, dx, dy);
      // Straight rows on a stage keep facing it.
      if (st) layout = faceStage({ ...b, layout }, st);
      const over = areaAt(floorAreas, p[0], p[1], level);
      setDropTo(over && over.code !== b.area ? over.code : null);
    } else if (drag.kind === "rotate") {
      let by = deg(p, drag.pivot) - drag.start;
      by = e.shiftKey ? Math.round(by / 15) * 15 : Math.round(by);
      layout = b.layout.type === "arc" && st ? orbitArc(b.layout, by, 0) : rotateBlock(b, by);
    } else if (b.layout.type === "rows") {
      layout = resizeRows(b.layout, p[0] - drag.at[0], p[1] - drag.at[1], radius.get(b.code)! * 4);
    } else {
      layout = resizeArc(b.layout, drag.handle === "spread" ? "spread" : "depth", p);
    }
    const next = { ...b, layout };
    // Sizing and turning can't push seats out of the area.
    if (drag.kind !== "move" && a && !blockInside(next, a.shape)) return;
    setDoc(setBlock(b.code, next, drag.base));
  };

  const onUp = (e: ReactPointerEvent) => {
    clearTimeout(press.current);
    if (!drag) return;
    const base = drag.base;
    const b = drag.kind === "stage" ? undefined : base.seating.find((x) => x.code === drag.code);
    const target = dropTo ? areaOf(dropTo) : undefined;
    setDrag(null);
    setDropTo(null);
    if (drag.kind === "move" && b && target) {
      moveToArea(b, target, toCanvas(e), base);
      return;
    }
    if (JSON.stringify(base) !== JSON.stringify(doc)) {
      setPast((p) => [...p.slice(-49), base]);
      setFuture([]);
    }
  };

  const openMenu = (x: number, y: number, code: string, ctx: Omit<Menu, "x" | "y" | "sheet" | "code"> & { touch?: boolean } = {}) => {
    setSel(code);
    setMenu({ x, y, sheet: window.innerWidth < 640, code, ...ctx });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("input, textarea, select")) return;
      if (e.key === "Escape") {
        setMenu(null);
        if (!menu) setSel(null);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (!selected) return;
      const step = Math.max(view.w, view.h) / 200;
      const arrows: Record<string, Pt> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const nudge = arrows[e.key];
      if (nudge) {
        e.preventDefault();
        const a = areaOf(selected.area);
        const st = stageOf(selected);
        updateBlock(selected.code, (b) => {
          // On a stage: left/right go round it, up/down move away from or towards it.
          if (b.layout.type === "arc" && st) return { ...b, layout: orbitArc(b.layout, Math.sign(nudge[0]) * 2, -nudge[1]) };
          return { ...b, layout: a ? clampMove(b, a.shape, nudge[0], nudge[1]) : moveLayout(b.layout, nudge[0], nudge[1]) };
        });
      } else if (e.key.toLowerCase() === "r") {
        rotate(selected, e.shiftKey ? -15 : 15);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        removeBlock(selected);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicate(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* ---------------------------------------------------------- render */

  const levelName = (l: number | undefined) => (l === undefined ? "every floor" : (doc.levels.find((x) => x.level === l)?.name ?? `Level ${l}`));
  const markers = doc.markers.filter((m) => onFloor(m.level, level) && ["portal", "entrance", "stairs", "lift", "escalator"].includes(m.kind));

  return (
    <div className={cn("grid gap-3", big && "fixed inset-0 z-40 overflow-y-auto bg-background p-3 sm:p-5")}>
      {/* where you are */}
      <div className="flex flex-wrap items-center gap-2">
        {doc.levels.length > 1 && (
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Floor">
            {[...doc.levels]
              .sort((a, b) => a.level - b.level)
              .map((l) => {
                const n = blocks.filter((b) => floorOf(b) === l.level).length;
                return (
                  <button
                    key={l.level}
                    type="button"
                    role="tab"
                    aria-selected={l.level === level}
                    onClick={() => {
                      setLevel(l.level);
                      if (area && !onFloor(area.level, l.level)) setAreaCode(doc.areas.find((a) => a.level === l.level)?.code ?? areaCode);
                      setSel(null);
                    }}
                    className={cn("rounded-full border-2 border-ink px-3 py-1 text-xs font-bold", l.level === level ? "bg-sun" : "bg-card")}
                  >
                    {l.name}
                    {n > 0 && <span className="ml-1 rounded-full bg-ink px-1.5 text-[10px] text-background">{n}</span>}
                  </button>
                );
              })}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 basis-full text-xs font-semibold sm:max-w-xs sm:flex-1 sm:basis-auto">
          Area
          <select
            className="field py-1.5"
            value={areaCode ?? ""}
            onChange={(e) => {
              const a = areaOf(e.target.value);
              if (!a) return;
              goToArea(a);
              // A selected block goes with the area you pick.
              if (selected && selected.area !== a.code) moveToArea(selected, a);
              else setSel(null);
            }}
          >
            {floorAreas.map((a) => (
              <option key={a.code} value={a.code}>
                {a.name}
                {a.level === undefined ? " (all floors)" : ""}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-sm bg-sun" onClick={addBlock} disabled={!area}>
          + Seat block here
        </button>
        <button type="button" className="btn btn-sm bg-card" disabled={!past.length} onClick={undo} title="Undo (Ctrl/⌘+Z)">
          ↶<span className="sr-only sm:not-sr-only sm:ml-1">Undo</span>
        </button>
        <button type="button" className="btn btn-sm bg-card" disabled={!future.length} onClick={redo} title="Redo (Ctrl/⌘+Shift+Z)">
          ↷<span className="sr-only sm:not-sr-only sm:ml-1">Redo</span>
        </button>
        <div className="flex overflow-hidden rounded-full border-2 border-ink text-xs font-bold" role="radiogroup" aria-label="Zoom">
          {(
            [
              ["block", "Block"],
              ["area", "Area"],
              ["floor", "Floor"],
            ] as const
          ).map(([z, label]) => (
            <button
              key={z}
              type="button"
              role="radio"
              aria-checked={zoom === z}
              disabled={z === "block" && !selected}
              onClick={() => setZoom(z)}
              className={cn("px-3 py-1.5 disabled:opacity-40", zoom === z ? "bg-sun" : "bg-card")}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-sm bg-card" onClick={() => setBig(!big)} aria-pressed={big}>
          {big ? "Done" : "⤢ Full screen"}
        </button>
      </div>

      <div className={cn("grid gap-4", big ? "lg:grid-cols-[1fr_22rem]" : "xl:grid-cols-[1fr_22rem]")}>
        <div className="grid h-fit gap-2">
          <div className="card-pop overflow-hidden bg-card">
            <svg
              ref={svgRef}
              viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
              className={cn("block w-full touch-none select-none bg-muted", big ? "max-h-[78vh]" : "max-h-[70vh]")}
              style={{ aspectRatio: `${view.w} / ${view.h}`, WebkitTouchCallout: "none" }}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onPointerDown={(e) => {
                if (e.button === 2) return;
                setSel(null);
                setStageSel(null);
                setMenu(null);
              }}
              onContextMenu={(e) => e.preventDefault()}
              role="application"
              aria-label="Seat block editor"
            >
              {floorAreas
                .slice()
                .sort((a, b) => (a.code === areaCode ? 1 : 0) - (b.code === areaCode ? 1 : 0))
                .map((a) => {
                  const on = a.code === areaCode;
                  const target = a.code === dropTo;
                  return (
                    <path
                      key={a.code}
                      d={shapePath(a.shape)}
                      fill={target ? "#B8A6F0" : on ? "#F4B942" : "#1d1b2b"}
                      fillOpacity={target ? 0.55 : on ? 0.3 : 0.05}
                      stroke={target ? "#6B3FA0" : on ? "#E8553B" : "#1d1b2b"}
                      strokeOpacity={on || target ? 1 : 0.35}
                      strokeWidth={(on || target ? 0.5 : 0.25) * u}
                      strokeDasharray={on ? undefined : `${u} ${u * 0.6}`}
                      className="cursor-pointer"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        if (e.button === 2) return;
                        setMenu(null);
                        setSel(null);
                        setAreaCode(a.code);
                      }}
                    >
                      <title>{a.name}</title>
                    </path>
                  );
                })}
              {floorAreas
                .filter((a) => a.code !== areaCode)
                .map((a) => {
                  const pts = shapePoints(a.shape);
                  const cx = pts.reduce((n, p) => n + p[0], 0) / pts.length;
                  const cy = pts.reduce((n, p) => n + p[1], 0) / pts.length;
                  return (
                    <text key={a.code} x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={1.8 * u} fill="#1d1b2b" opacity={0.45} pointerEvents="none">
                      {a.name.length > 22 ? `${a.name.slice(0, 20)}…` : a.name}
                    </text>
                  );
                })}
              {markers.map((m) => (
                <text key={`${m.kind}${m.label}`} x={m.x} y={m.y} fontSize={2.6 * u} textAnchor="middle" dominantBaseline="middle" pointerEvents="none">
                  <title>{m.label}</title>
                  {m.kind === "stairs" ? "🪜" : m.kind === "lift" ? "🛗" : m.kind === "escalator" ? "↗" : "🚪"}
                </text>
              ))}

              {/* The selected block last, so its seats are on top where blocks overlap. */}
              {[...floorBlocks.filter((b) => b.code !== sel), ...floorBlocks.filter((b) => b.code === sel)].map((b) => {
                const on = b.code === sel;
                const r = radius.get(b.code) ?? 0.5;
                const slots = slotsOf(b);
                const faded = b.area !== areaCode;
                const st = stageOf(b);
                const front = slotsOf(b).filter((p) => p.rowIndex === 0);
                const mid = front[Math.floor(front.length / 2)];
                return (
                  <g
                    key={b.code}
                    opacity={faded ? 0.45 : 1}
                    onPointerEnter={() => {
                      clearTimeout(hoverOff.current);
                      setHover(b.code);
                    }}
                    onPointerLeave={() => {
                      hoverOff.current = setTimeout(() => setHover((h) => (h === b.code ? null : h)), 400);
                    }}
                  >
                    <path
                      d={outline(b, r * 1.6)}
                      fill={on ? "#E8553B" : "#1d1b2b"}
                      fillOpacity={on ? 0.1 : 0.04}
                      stroke={on ? "#E8553B" : "transparent"}
                      strokeWidth={r * 0.5}
                      strokeDasharray={`${r} ${r * 0.7}`}
                      className="cursor-move"
                      onPointerDown={(e) => startMove(e, b)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openMenu(e.clientX, e.clientY, b.code);
                      }}
                    />
                    {/* No stage of its own: a line marks the block's front. Connected: a link to its stage. */}
                    {st && mid && (on || hover === b.code || stageSel === b.stage) ? (
                      <line x1={mid.x} y1={mid.y} x2={st[0]} y2={st[1]} stroke="#6B3FA0" strokeWidth={r * 0.35} strokeDasharray={`${r} ${r * 0.6}`} pointerEvents="none" />
                    ) : null}
                    {!st && <polyline points={frontLine(b, r)} fill="none" stroke="#E8553B" strokeWidth={r * 0.6} strokeLinecap="round" pointerEvents="none" />}
                    {slots.map((s) => {
                      const ctx = { rowIndex: s.rowIndex, seat: s.seat, missing: s.missing };
                      return (
                        <circle
                          key={`${s.row}-${s.seat}`}
                          cx={s.x}
                          cy={s.y}
                          r={r}
                          fill={s.missing ? "transparent" : s.accessible ? "#B8A6F0" : on ? "#ffffff" : "#1d1b2b"}
                          stroke={on || s.missing ? "#1d1b2b" : "none"}
                          strokeWidth={r * 0.22}
                          strokeDasharray={s.missing ? `${r * 0.4} ${r * 0.3}` : undefined}
                          className="cursor-move"
                          onPointerDown={(e) => startMove(e, b, ctx)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            openMenu(e.clientX, e.clientY, b.code, ctx);
                          }}
                        >
                          <title>{`${b.name} · Row ${s.row} · Seat ${s.seat}${s.missing ? " (no seat)" : ""}`}</title>
                        </circle>
                      );
                    })}
                    {on &&
                      rowLabels(b).map((row, ri) => {
                        const inRow = slots.filter((s) => s.rowIndex === ri);
                        const a = inRow[0];
                        const z = inRow[inRow.length - 1];
                        if (!a || !z) return null;
                        const len = Math.max(Math.hypot(a.x - z.x, a.y - z.y), 0.001);
                        const [dx, dy] = [(a.x - z.x) / len, (a.y - z.y) / len];
                        return (
                          <g key={row} fontSize={r * 1.5} fontWeight={800} textAnchor="middle" dominantBaseline="middle" fill="#E8553B" pointerEvents="none">
                            <text x={a.x + dx * r * 2.6} y={a.y + dy * r * 2.6}>{row}</text>
                            <text x={z.x - dx * r * 2.6} y={z.y - dy * r * 2.6}>{row}</text>
                          </g>
                        );
                      })}
                    {!on && (
                      <text x={blockCentre(b)[0]} y={blockCentre(b)[1]} textAnchor="middle" dominantBaseline="middle" fontSize={r * 3} fontWeight={800} fill="#E8553B" pointerEvents="none">
                        {b.code}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* stages (shared by the blocks that face them) */}
              {stages
                .filter((m) => onFloor(m.level, level))
                .map((m) => {
                  const on = m.label === stageSel;
                  const sr = Math.max(u * 2.2, 0.6);
                  return (
                    <g key={m.label} className="cursor-move" onPointerDown={(e) => startStage(e, m)}>
                      <circle cx={m.x} cy={m.y} r={sr} fill="#1d1b2b" stroke={on ? "#E8553B" : "#fbf7ef"} strokeWidth={sr * 0.18} />
                      <text x={m.x} y={m.y} textAnchor="middle" dominantBaseline="middle" fontSize={sr * 0.55} fontWeight={800} fill="#fbf7ef" pointerEvents="none">
                        STAGE
                      </text>
                      <text x={m.x} y={m.y + sr * 1.6} textAnchor="middle" dominantBaseline="middle" fontSize={sr * 0.6} fontWeight={700} fill="#1d1b2b" pointerEvents="none">
                        {m.label}
                      </text>
                      <title>{`${m.label}: drag to move it with the blocks facing it`}</title>
                    </g>
                  );
                })}

              {/* handles for the selected or hovered block */}
              {[...new Set([hover, sel])]
                .map((code) => floorBlocks.find((b) => b.code === code))
                .filter((b): b is SeatBlock => Boolean(b))
                .map((hb) => {
                  const r = radius.get(hb.code) ?? 0.5;
                  const hs = Math.max(r * 2.4, u * 2.4);
                  const l = hb.layout;
                  const sizers: { at: Pt; handle: "corner" | "depth" | "spread"; title: string; cursor: string }[] =
                    l.type === "rows"
                      ? [{ at: rowsHandle(l), handle: "corner", title: "Drag to resize", cursor: "cursor-nwse-resize" }]
                      : [
                          { at: arcHandles(l).depth, handle: "depth", title: "Drag to add depth (rows further back)", cursor: "cursor-ns-resize" },
                          { at: arcHandles(l).spread, handle: "spread", title: "Drag to widen or narrow", cursor: "cursor-ew-resize" },
                        ];
                  // The turn handle sits just outside the resize corner.
                  const rot = turnHandle(hb, hs * 1.7);
                  const faint = hb.code !== sel;
                  return (
                    <g
                      key={hb.code}
                      opacity={faint ? 0.75 : 1}
                      onPointerEnter={() => {
                        clearTimeout(hoverOff.current);
                        setHover(hb.code);
                      }}
                      onPointerLeave={() => {
                        hoverOff.current = setTimeout(() => setHover((h) => (h === hb.code ? null : h)), 400);
                      }}
                    >
                      {sizers.map((h) => (
                        <rect
                          key={h.handle}
                          x={h.at[0] - hs / 2}
                          y={h.at[1] - hs / 2}
                          width={hs}
                          height={hs}
                          fill="#E8553B"
                          stroke="#1d1b2b"
                          strokeWidth={hs * 0.15}
                          className={h.cursor}
                          onPointerDown={(e) => startHandle(e, hb, h.handle)}
                        >
                          <title>{h.title}</title>
                        </rect>
                      ))}
                      <g style={{ cursor: ROTATE_CURSOR }} onPointerDown={(e) => startHandle(e, hb, "rotate")} role="button" aria-label={`Turn ${hb.name}`}>
                        {/* A bigger invisible ring makes it easy to grab. */}
                        <circle cx={rot[0]} cy={rot[1]} r={hs * 1.1} fill="transparent" />
                        <circle cx={rot[0]} cy={rot[1]} r={hs * 0.7} fill="#F4B942" stroke="#1d1b2b" strokeWidth={hs * 0.15} />
                        <text x={rot[0]} y={rot[1]} textAnchor="middle" dominantBaseline="central" fontSize={hs * 0.95} fontWeight={800} pointerEvents="none">
                          ⟳
                        </text>
                        <title>{hb.layout.type === "arc" && hb.stage ? "Drag to move round the stage" : "Drag to turn (hold Shift for 15° steps)"}</title>
                      </g>
                    </g>
                  );
                })}
            </svg>
          </div>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {dropTo
              ? `Let go to move the block into ${areaOf(dropTo)?.name}.`
              : selected
                ? "Drag to move (it stays inside its area) · ◼ resizes · ⟳ turns · right-click or long-press a seat for rows, aisles and seats · arrow keys nudge, R turns."
                : stageSel
                  ? "Drag the stage to move it; blocks facing it move too."
                  : "Pick an area, then add a seat block or tap one to edit it. A red line marks a block's front; connect it to a stage in the panel. Dashed circles are spaces with no seat."}
          </p>
        </div>

        <aside className="grid h-fit gap-3">
          {status}
          {selected ? (
            <BlockPanel
              key={selected.code}
              plan={doc}
              block={selected}
              level={level}
              onChange={(next) => {
                if (next.code !== selected.code && blocks.some((b) => b.code === next.code)) {
                  toast.error(`There's already a block ${next.code}.`);
                  return;
                }
                commit({ ...doc, seating: blocks.map((b) => (b.code === selected.code ? next : b)) });
                if (next.code !== selected.code) setSel(next.code);
              }}
              onArea={(a) => moveToArea(selected, a)}
              stageAt={stageOf(selected)}
              onStage={(label) => connectStage(selected, label)}
              onNewStage={() => newStage(selected)}
              onDuplicate={() => duplicate(selected)}
              onDelete={() => removeBlock(selected)}
              onFit={() => fitToArea(selected)}
            />
          ) : stageSel && stages.some((m) => m.label === stageSel) ? (
            <section className="card-pop grid gap-3 bg-lilac p-4">
              <h3 className="font-display text-lg font-bold">🎤 {stageSel}</h3>
              <Field label="Name">
                <input key={stageSel} className="field py-1.5" defaultValue={stageSel} onBlur={(e) => renameStage(stageSel, e.target.value)} />
              </Field>
              <p className="text-sm">
                Facing it:{" "}
                {blocks.filter((b) => b.stage === stageSel).map((b) => b.name).join(", ") || "no blocks yet (connect one in its panel)"}.
              </p>
              <div className="flex gap-2">
                <button type="button" className="btn btn-sm bg-blush" onClick={() => deleteStage(stageSel)}>
                  Delete stage
                </button>
              </div>
            </section>
          ) : (
            <section className="card-pop grid gap-2 bg-card p-4">
              <h3 className="font-display text-lg font-bold">{area?.name ?? "Pick an area"}</h3>
              {area && <p className="text-sm text-muted-foreground">On {levelName(area.level)}. Seat blocks you add here stay inside it.</p>}
              <div className="flex flex-wrap gap-2">
                {floorBlocks.map((b) => (
                  <button
                    key={b.code}
                    type="button"
                    className="chip bg-card"
                    onClick={() => {
                      setSel(b.code);
                      setAreaCode(b.area);
                      setZoom("block");
                    }}
                  >
                    {b.name} · {seatCount(b)}
                  </button>
                ))}
                {!floorBlocks.length && <p className="text-sm">No seat blocks on this floor yet.</p>}
              </div>
            </section>
          )}
          {seatIssues.length > 0 && (
            <section className="card-pop grid gap-1 bg-blush p-4 text-sm">
              <b>To check</b>
              <ul className="list-disc pl-5">
                {seatIssues.slice(0, 8).map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      {menu &&
        (() => {
          const b = blocks.find((x) => x.code === menu.code);
          if (!b) return null;
          return (
            <SeatMenu
              menu={menu}
              block={b}
              onClose={() => setMenu(null)}
              act={(fn) => {
                updateBlock(b.code, fn);
                setMenu(null);
              }}
              onRotate={(by) => {
                rotate(b, by);
                setMenu(null);
              }}
              onFit={() => {
                fitToArea(b);
                setMenu(null);
              }}
              onDuplicate={() => {
                duplicate(b);
                setMenu(null);
              }}
              onDelete={() => {
                setMenu(null);
                removeBlock(b);
              }}
            />
          );
        })()}
    </div>
  );
}

/* ------------------------------------------------------------------ right-click menu */

function SeatMenu({
  menu,
  block: b,
  onClose,
  act,
  onRotate,
  onFit,
  onDuplicate,
  onDelete,
}: {
  menu: Menu;
  block: SeatBlock;
  onClose: () => void;
  act: (fn: (b: SeatBlock) => SeatBlock | null) => void;
  onRotate: (by: number) => void;
  onFit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const rows = rowLabels(b);
  const ri = menu.rowIndex;
  const row = ri === undefined ? undefined : rows[ri];
  const seat = menu.seat;
  const item = "block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-sun focus:bg-sun focus:outline-none disabled:opacity-40";
  const head = "px-3 pt-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground";
  const style = menu.sheet ? undefined : { left: Math.min(menu.x, window.innerWidth - 272), top: Math.max(8, Math.min(menu.y, window.innerHeight - 440)) };
  // Opened by a long press: the finger is still down, and lifting it fires a click on whatever is
  // under it now (a menu item). Ignore taps until just after it lifts.
  const [ready, setReady] = useState(!menu.touch);
  useEffect(() => {
    if (ready) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const lifted = () => (t = setTimeout(() => setReady(true), 350));
    window.addEventListener("pointerup", lifted, { once: true });
    return () => {
      window.removeEventListener("pointerup", lifted);
      clearTimeout(t);
    };
  }, [ready]);

  return (
    <>
      <div className="fixed inset-0 z-50" onPointerDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())} />
      <div
        role="menu"
        aria-label={`${b.name} actions`}
        className={cn(
          "fixed z-50 max-h-[70vh] overflow-y-auto border-2 border-ink bg-card p-1 shadow-pop",
          menu.sheet ? "inset-x-0 bottom-0 rounded-t-2xl pb-6" : "w-64 rounded-2xl",
          !ready && "pointer-events-none",
        )}
        style={style}
      >
        {row !== undefined && seat !== undefined && (
          <>
            <p className={head}>
              Row {row} · Seat {seat}
            </p>
            <button type="button" role="menuitem" className={item} onClick={() => act((x) => toggleMissing(x, row, seat))}>
              {menu.missing ? "Put this seat back" : "No seat here (pillar, camera…)"}
            </button>
            <button type="button" role="menuitem" className={item} onClick={() => act((x) => toggleAisle(x, seat))}>
              {b.aisleAfter.includes(seat) ? `Remove the aisle after seat ${seat}` : `Aisle after seat ${seat} (all rows)`}
            </button>
            {!menu.missing && (
              <button type="button" role="menuitem" className={item} onClick={() => act((x) => toggleAccessible(x, row, seat))}>
                {b.accessible.includes(`${row}-${seat}`) ? "Not a wheelchair space" : "Wheelchair space"}
              </button>
            )}
          </>
        )}
        {row !== undefined && ri !== undefined && (
          <>
            <p className={head}>
              Row {row} · {seatsInRow(b, ri)} seats
            </p>
            <button type="button" role="menuitem" className={item} onClick={() => act((x) => insertRow(x, ri, false))}>
              Insert a row in front
            </button>
            <button type="button" role="menuitem" className={item} onClick={() => act((x) => insertRow(x, ri, true))}>
              Insert a row behind
            </button>
            <button type="button" role="menuitem" className={item} onClick={() => act((x) => setRowSeats(x, ri, seatsInRow(x, ri) + 1))}>
              Add a seat to this row
            </button>
            <button type="button" role="menuitem" className={item} disabled={seatsInRow(b, ri) <= 1} onClick={() => act((x) => setRowSeats(x, ri, seatsInRow(x, ri) - 1))}>
              Take a seat off this row
            </button>
            <button type="button" role="menuitem" className={item} onClick={() => act((x) => toggleCrossAisle(x, row))}>
              {(b.crossAisleAfter ?? []).includes(row) ? "Remove the aisle behind this row" : "Aisle behind this row (across)"}
            </button>
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                const label = window.prompt(`New label for row ${row}`, row);
                if (label === null) return onClose();
                act((x) => {
                  const next = renameRow(x, ri, label);
                  if (!next) toast.error(`Row ${label.toUpperCase()} already exists in ${x.name}.`);
                  return next;
                });
              }}
            >
              Rename row…
            </button>
            <button type="button" role="menuitem" className={item} disabled={rows.length <= 1} onClick={() => act((x) => deleteRow(x, ri))}>
              Delete this row
            </button>
          </>
        )}
        <p className={head}>{b.name}</p>
        <div className="grid grid-cols-3 gap-1 px-1">
          <button type="button" role="menuitem" className={cn(item, "text-center")} onClick={() => onRotate(-15)} title="Turn 15° anticlockwise">
            ↺ 15°
          </button>
          <button type="button" role="menuitem" className={cn(item, "text-center")} onClick={() => onRotate(15)} title="Turn 15° clockwise">
            ↻ 15°
          </button>
          <button type="button" role="menuitem" className={cn(item, "text-center")} onClick={() => onRotate(90)} title="Quarter turn">
            ↻ 90°
          </button>
        </div>
        <button type="button" role="menuitem" className={item} onClick={onFit}>
          Fill the area
        </button>
        <button type="button" role="menuitem" className={item} onClick={onDuplicate}>
          Duplicate block
        </button>
        <button type="button" role="menuitem" className={cn(item, "text-destructive")} onClick={onDelete}>
          Delete block
        </button>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ block details */

function BlockPanel({
  plan,
  block: b,
  level,
  onChange,
  onArea,
  stageAt,
  onStage,
  onNewStage,
  onDuplicate,
  onDelete,
  onFit,
}: {
  plan: VenuePlan;
  block: SeatBlock;
  level: number;
  onChange: (b: SeatBlock) => void;
  onArea: (a: Area) => void;
  /** Where the connected stage is (undefined when the block has none). */
  stageAt: Pt | undefined;
  onStage: (label: string | null) => void;
  onNewStage: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onFit: () => void;
}) {
  const area = plan.areas.find((a) => a.code === b.area);
  const rows = rowLabels(b);
  const counts = rows.map((_, i) => seatsInRow(b, i));
  const uniform = counts.every((n) => n === counts[0]) ? (counts[0] ?? 1) : null;
  const ways = plan.markers.filter((m) => m.kind === "portal" || m.kind === "entrance");
  const stageMarkers = plan.markers.filter((m) => m.kind === "stage");
  const unit = plan.canvas.unit === "units" ? "units" : plan.canvas.unit;
  // Curved rows always have a centre to measure from; straight rows only once they face a stage.
  const distanceFrom: Pt | undefined = stageAt ?? (b.layout.type === "arc" ? [b.layout.cx, b.layout.cy] : undefined);
  const gaps = (b.missing ?? []).length;

  const setRows = (n: number) => {
    let next = b;
    const want = Math.max(1, Math.min(200, n));
    while (rowLabels(next).length < want) next = insertRow(next, rowLabels(next).length - 1, true, freeRowLabel(next));
    while (rowLabels(next).length > want) next = deleteRow(next, rowLabels(next).length - 1);
    onChange(next);
  };
  const setShape = (type: "rows" | "arc") => {
    if (type === b.layout.type || !area) return;
    const [cx, cy] = blockCentre(b);
    const layout: SeatLayout =
      type === "rows"
        ? { type: "rows", x: cx - 5, y: cy - 3, w: 10, h: 6, front: "top", rotate: 0 }
        : { type: "arc", cx, cy: cy - 4, r0: 2, r1: 8, a0: 150, a1: 210 };
    const fitted = fitBlock({ ...b, layout }, area.shape, { keepSize: false, fill: 0.6, at: [cx, cy] });
    onChange({ ...b, layout: fitted ?? layout });
  };

  return (
    <section className="card-pop grid gap-3 bg-sun p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-display text-lg font-bold">{b.name}</h3>
        <span className="text-sm font-semibold">
          {seatCount(b)} seats · {rows.length} rows{gaps ? ` · ${gaps} gaps` : ""}
        </span>
      </div>
      <div className="grid grid-cols-[6rem_1fr] gap-2">
        <Field label="Code">
          <input
            className="field py-1.5 font-mono uppercase"
            defaultValue={b.code}
            onBlur={(e) => {
              const code = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 12);
              if (code && code !== b.code) onChange({ ...b, code });
              else e.target.value = b.code;
            }}
          />
        </Field>
        <Field label="Name">
          <input
            className="field py-1.5"
            defaultValue={b.name}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== b.name) onChange({ ...b, name: name.slice(0, 60) });
            }}
          />
        </Field>
      </div>
      <Field label="Area" hint="The block moves into the area you pick.">
        <select
          className="field py-1.5"
          value={b.area}
          onChange={(e) => {
            const a = plan.areas.find((x) => x.code === e.target.value);
            if (a) onArea(a);
          }}
        >
          {[...plan.levels]
            .sort((x, y) => x.level - y.level)
            .map((l) => (
              <optgroup key={l.level} label={l.name}>
                {plan.areas
                  .filter((a) => a.level === l.level)
                  .map((a) => (
                    <option key={a.code} value={a.code}>
                      {a.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          {plan.areas.some((a) => a.level === undefined) && (
            <optgroup label="All floors">
              {plan.areas
                .filter((a) => a.level === undefined)
                .map((a) => (
                  <option key={a.code} value={a.code}>
                    {a.name}
                  </option>
                ))}
            </optgroup>
          )}
        </select>
      </Field>
      {area?.level === undefined && (
        <Field label="Entered from">
          <select className="field py-1.5" value={b.level ?? level} onChange={(e) => onChange({ ...b, level: Number(e.target.value) })}>
            {plan.levels.map((l) => (
              <option key={l.level} value={l.level}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Shape">
        {(
          [
            ["rows", "Straight rows"],
            ["arc", "Curved rows"],
          ] as const
        ).map(([t, label]) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={b.layout.type === t}
            onClick={() => setShape(t)}
            className={cn("rounded-full border-2 border-ink px-3 py-1 text-sm font-bold", b.layout.type === t ? "bg-coral" : "bg-card")}
          >
            {label}
          </button>
        ))}
      </div>
      {b.layout.type === "rows" && (
        <div className="grid gap-1 text-xs font-semibold">
          Stage side
          <div className="flex flex-wrap gap-1">
            {(["top", "bottom", "left", "right"] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={b.layout.type === "rows" && b.layout.front === f}
                onClick={() => b.layout.type === "rows" && onChange({ ...b, layout: { ...b.layout, front: f } })}
                className={cn("rounded-full border-2 border-ink px-2.5 py-0.5 capitalize", b.layout.type === "rows" && b.layout.front === f ? "bg-coral" : "bg-card")}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Field label="Rows">
          <Stepper value={rows.length} onChange={setRows} />
        </Field>
        <Field label="Seats per row" {...(uniform === null ? { hint: "Rows differ: setting this evens them out" } : {})}>
          <Stepper
            value={uniform ?? seatsInRow(b, 0)}
            onChange={(n) => onChange({ ...b, seatsPerRow: Math.max(1, Math.min(200, n)) })}
          />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Seat numbers">
          <select className="field py-1.5" value={b.parity ?? "all"} onChange={(e) => onChange({ ...b, parity: e.target.value as SeatBlock["parity"] })}>
            <option value="all">1, 2, 3…</option>
            <option value="odd">Odd only (1, 3, 5…)</option>
            <option value="even">Even only (2, 4, 6…)</option>
          </select>
        </Field>
        <Field label="Numbers run">
          <select className="field py-1.5" value={b.numbering} onChange={(e) => onChange({ ...b, numbering: e.target.value as SeatBlock["numbering"] })}>
            <option value="ltr">Left to right</option>
            <option value="rtl">Right to left</option>
          </select>
        </Field>
      </div>
      <p className="-mt-1 text-xs">Left and right as seen sitting down, facing the stage.</p>
      <div className="grid grid-cols-2 gap-2">
        <Field label="First seat">
          <input
            className="field py-1.5 font-mono"
            inputMode="numeric"
            defaultValue={b.firstSeat}
            onBlur={(e) => {
              const n = Math.max(0, Math.min(1000, Math.round(Number(e.target.value))));
              if (Number.isFinite(n) && n !== b.firstSeat) onChange({ ...b, firstSeat: n });
            }}
          />
        </Field>
        <Field label="Ticket type">
          <input
            className="field py-1.5"
            placeholder="e.g. VIP"
            defaultValue={b.tier ?? ""}
            onBlur={(e) => {
              const tier = e.target.value.trim().slice(0, 40);
              if (tier === (b.tier ?? "")) return;
              const next = { ...b };
              if (tier) next.tier = tier;
              else delete next.tier;
              onChange(next);
            }}
          />
        </Field>
      </div>
      <div className="grid gap-2 rounded-2xl border-2 border-ink bg-card/60 p-3">
        <Field label="Stage" hint="Blocks can share a stage. Curved rows are centred on it; straight rows turn to face it.">
          <select
            className="field py-1.5"
            value={b.stage ?? ""}
            onChange={(e) => {
              if (e.target.value === "__new") onNewStage();
              else onStage(e.target.value || null);
            }}
          >
            <option value="">Not connected</option>
            {stageMarkers.map((m) => (
              <option key={m.label} value={m.label}>
                {m.label}
              </option>
            ))}
            <option value="__new">+ New stage in front of this block</option>
          </select>
        </Field>
        {distanceFrom ? (
          <Field label={stageAt ? "Distance from stage" : "Distance from the curve's centre"} hint={`To the front of the block, in ${unit}.`}>
            <Stepper
              value={stageDistance(b, distanceFrom)}
              step={0.5}
              onChange={(d) => onChange({ ...b, layout: setStageDistance(b, distanceFrom, d) })}
            />
          </Field>
        ) : (
          <p className="text-xs">Connect a stage to set how far the block is from it.</p>
        )}
        {stageAt && b.layout.type === "rows" && (
          <button type="button" className="btn btn-sm w-fit bg-card" onClick={() => onChange({ ...b, layout: faceStage(b, stageAt) })}>
            Face the stage again
          </button>
        )}
      </div>
      <Field label="Way in" hint="Add doors (portals) in the Venue plan tab.">
        <select
          className="field py-1.5"
          value={b.portal ?? ""}
          onChange={(e) => {
            const next = { ...b };
            if (e.target.value) next.portal = e.target.value;
            else delete next.portal;
            onChange(next);
          }}
        >
          <option value="">Not set</option>
          {ways.map((m) => (
            <option key={m.label} value={m.label}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>
      <ExactNumbers layout={b.layout} onChange={(layout) => onChange({ ...b, layout })} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm bg-card" onClick={onFit}>
          Fill the area
        </button>
        <button type="button" className="btn btn-sm bg-card" onClick={onDuplicate}>
          Duplicate
        </button>
        <button type="button" className="btn btn-sm bg-blush" onClick={onDelete}>
          Delete
        </button>
      </div>
    </section>
  );
}

function Stepper({ value, onChange, step = 1 }: { value: number; onChange: (n: number) => void; step?: number }) {
  const whole = step >= 1;
  return (
    <div className="flex items-center gap-1">
      <button type="button" className="btn btn-sm bg-card px-2.5" onClick={() => onChange(value - step)} aria-label={whole ? "One fewer" : "Closer"}>
        −
      </button>
      <input
        className="field w-full min-w-0 py-1.5 text-center font-mono"
        inputMode={whole ? "numeric" : "decimal"}
        key={value}
        defaultValue={value}
        onBlur={(e) => {
          const n = whole ? Math.round(Number(e.target.value)) : Math.round(Number(e.target.value) * 100) / 100;
          if (Number.isFinite(n) && n !== value) onChange(n);
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
      <button type="button" className="btn btn-sm bg-card px-2.5" onClick={() => onChange(value + step)} aria-label={whole ? "One more" : "Further"}>
        +
      </button>
    </div>
  );
}

/** The layout as numbers, for matching a scaled drawing exactly. */
function ExactNumbers({ layout, onChange }: { layout: SeatLayout; onChange: (l: SeatLayout) => void }) {
  const fields: [string, string][] =
    layout.type === "rows"
      ? [
          ["x", "Left"],
          ["y", "Top"],
          ["w", "Width"],
          ["h", "Depth"],
          ["rotate", "Turn °"],
        ]
      : [
          ["cx", "Stage x"],
          ["cy", "Stage y"],
          ["r0", "Front row"],
          ["r1", "Back row"],
          ["a0", "From °"],
          ["a1", "To °"],
        ];
  const values = layout as unknown as Record<string, number | undefined>;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-bold">Exact numbers</summary>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {fields.map(([k, label]) => (
          <label key={`${k}${values[k]}`} className="grid text-xs font-semibold">
            {label}
            <input
              className="field py-1 font-mono"
              inputMode="decimal"
              defaultValue={values[k] ?? 0}
              onBlur={(e) => {
                const n = Number(e.target.value);
                if (!Number.isFinite(n) || n === (values[k] ?? 0)) return;
                const next = { ...layout, [k]: n } as SeatLayout;
                if (seatBlockSchema.shape.layout.safeParse(next).success) onChange(next);
              }}
            />
          </label>
        ))}
      </div>
    </details>
  );
}
