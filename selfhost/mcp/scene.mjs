// Turns the simple shapes an agent describes into Excalidraw elements, and
// Excalidraw scenes back into a compact summary an agent can read.
//
// Pure functions only (no I/O), so they're easy to test.

import { randomBytes, randomInt } from "node:crypto";

// --- styling -------------------------------------------------------------------

/** Excalidraw's own palette, by name: [stroke, light background]. */
export const COLORS = {
  black: ["#1e1e1e", "#e9ecef"],
  gray: ["#868e96", "#e9ecef"],
  red: ["#e03131", "#ffc9c9"],
  pink: ["#c2255c", "#fcc2d7"],
  violet: ["#6741d9", "#d0bfff"],
  blue: ["#1971c2", "#a5d8ff"],
  cyan: ["#0c8599", "#99e9f2"],
  teal: ["#099268", "#96f2d7"],
  green: ["#2f9e44", "#b2f2bb"],
  yellow: ["#f08c00", "#ffec99"],
  orange: ["#e8590c", "#ffd8a8"],
};

const HEX = /^#[0-9a-f]{3}([0-9a-f]{3})?([0-9a-f]{2})?$/i;

const strokeColor = (value) => resolveColor(value, 0, "#1e1e1e");
const backgroundColor = (value) => resolveColor(value, 1, "transparent");

function resolveColor(value, which, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  if (value === "transparent" || HEX.test(value)) {
    return value;
  }
  const named = COLORS[String(value).toLowerCase()];
  if (named) {
    return named[which];
  }
  throw new Error(
    `Unknown color "${value}". Use a hex color like #1971c2, "transparent", or one of: ${Object.keys(
      COLORS,
    ).join(", ")}`,
  );
}

// --- geometry ------------------------------------------------------------------

const SHAPES = new Set(["rectangle", "ellipse", "diamond"]);
const LINEAR = new Set(["arrow", "line"]);
export const ELEMENT_TYPES = [
  "rectangle",
  "ellipse",
  "diamond",
  "text",
  "arrow",
  "line",
  "frame",
];

const FONT_FAMILY = 5; // Excalifont, the hand-drawn default
const LINE_HEIGHT = 1.25;
const ARROW_GAP = 6;

/**
 * Rough text size. The app measures text properly when it opens the drawing,
 * so this only needs to be close.
 */
export const measureText = (text, fontSize) => {
  const lines = String(text).split("\n");
  const longest = Math.max(...lines.map((line) => line.length), 1);
  return {
    width: Math.ceil(longest * fontSize * 0.58),
    height: Math.ceil(lines.length * fontSize * LINE_HEIGHT),
  };
};

const center = (el) => ({ x: el.x + el.width / 2, y: el.y + el.height / 2 });

/** Where a ray from the shape's center towards (tx, ty) leaves the shape. */
export const edgePoint = (el, tx, ty, gap = ARROW_GAP) => {
  const c = center(el);
  const dx = tx - c.x;
  const dy = ty - c.y;
  if (dx === 0 && dy === 0) {
    return c;
  }
  const hw = el.width / 2;
  const hh = el.height / 2;
  let t;
  if (el.type === "ellipse") {
    t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
  } else if (el.type === "diamond") {
    t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  } else {
    t = Math.min(
      dx === 0 ? Infinity : hw / Math.abs(dx),
      dy === 0 ? Infinity : hh / Math.abs(dy),
    );
  }
  const len = Math.hypot(dx, dy);
  const out = t + gap / len;
  return { x: c.x + dx * out, y: c.y + dy * out };
};

const fixedPoint = (el, p) => [
  Math.min(1, Math.max(0, (p.x - el.x) / el.width)),
  Math.min(1, Math.max(0, (p.y - el.y) / el.height)),
];

// --- element factory ------------------------------------------------------------

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const newId = () => randomBytes(12).toString("base64url").slice(0, 20);

const base = (type, props) => ({
  id: props.id,
  type,
  x: props.x ?? 0,
  y: props.y ?? 0,
  width: props.width ?? 0,
  height: props.height ?? 0,
  angle: 0,
  strokeColor: strokeColor(props.strokeColor),
  backgroundColor: backgroundColor(props.backgroundColor),
  fillStyle: props.fillStyle ?? "solid",
  strokeWidth: props.strokeWidth ?? 2,
  strokeStyle: props.strokeStyle ?? "solid",
  roughness: props.roughness ?? 1,
  opacity: 100,
  groupIds: [],
  frameId: null,
  index: null,
  roundness: props.roundness ?? null,
  seed: randomInt(1, 2 ** 31 - 1),
  version: 1,
  versionNonce: randomInt(1, 2 ** 31 - 1),
  isDeleted: false,
  boundElements: null,
  updated: Date.now(),
  link: null,
  locked: false,
});

const textElement = ({
  id,
  text,
  x,
  y,
  fontSize = 20,
  strokeColor: color,
  containerId = null,
  textAlign,
}) => {
  const size = measureText(text, fontSize);
  return {
    ...base("text", { id, x, y, ...size, strokeColor: color }),
    text,
    originalText: text,
    fontSize,
    fontFamily: FONT_FAMILY,
    textAlign: textAlign ?? (containerId ? "center" : "left"),
    verticalAlign: containerId ? "middle" : "top",
    containerId,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
  };
};

/** Centers a label inside its container (or on an arrow's midpoint). */
const placeLabel = (label, container) => {
  let c;
  if (LINEAR.has(container.type)) {
    const pts = container.points;
    const a = pts[0];
    const b = pts[pts.length - 1];
    c = {
      x: container.x + (a[0] + b[0]) / 2,
      y: container.y + (a[1] + b[1]) / 2,
    };
  } else {
    c = center(container);
  }
  const size = measureText(label.text, label.fontSize);
  label.width = size.width;
  label.height = size.height;
  label.x = c.x - size.width / 2;
  label.y = c.y - size.height / 2;
};

const addBound = (el, entry) => {
  el.boundElements = [
    ...(el.boundElements ?? []).filter((b) => b.id !== entry.id),
    entry,
  ];
};

const touch = (el) => {
  el.version = (el.version ?? 1) + 1;
  el.versionNonce = randomInt(1, 2 ** 31 - 1);
  el.updated = Date.now();
};

/** Points an arrow from its start shape to its end shape. */
export const routeArrow = (arrow, map) => {
  const start = arrow.startBinding && map.get(arrow.startBinding.elementId);
  const end = arrow.endBinding && map.get(arrow.endBinding.elementId);
  if (!start && !end) {
    return;
  }
  const absPoints = arrow.points.map(([px, py]) => ({
    x: arrow.x + px,
    y: arrow.y + py,
  }));
  let first = absPoints[0];
  let last = absPoints[absPoints.length - 1];
  if (start && end) {
    const sc = center(start);
    const ec = center(end);
    first = edgePoint(start, ec.x, ec.y);
    last = edgePoint(end, sc.x, sc.y);
  } else if (start) {
    first = edgePoint(start, last.x, last.y);
  } else {
    last = edgePoint(end, first.x, first.y);
  }
  if (start) {
    arrow.startBinding = {
      elementId: start.id,
      fixedPoint: fixedPoint(start, first),
      mode: "orbit",
    };
  }
  if (end) {
    arrow.endBinding = {
      elementId: end.id,
      fixedPoint: fixedPoint(end, last),
      mode: "orbit",
    };
  }
  arrow.x = first.x;
  arrow.y = first.y;
  arrow.points = [
    [0, 0],
    [last.x - first.x, last.y - first.y],
  ];
  arrow.width = Math.abs(last.x - first.x);
  arrow.height = Math.abs(last.y - first.y);
};

// --- layout ------------------------------------------------------------------------

/**
 * Gives shapes without coordinates a position: a left-to-right flow that
 * follows the arrows, so agents don't have to do geometry for simple diagrams.
 */
export const autoLayout = (specs, existing = [], direction = "right") => {
  const needs = specs.filter(
    (s) =>
      (SHAPES.has(s.type) || s.type === "text") &&
      (s.x === undefined || s.y === undefined),
  );
  if (!needs.length) {
    return;
  }
  const ids = new Set(needs.map((s) => s.id));
  const level = new Map(needs.map((s) => [s.id, 0]));
  const edges = specs
    .filter((s) => LINEAR.has(s.type) && s.from && s.to)
    .map((s) => [s.from, s.to])
    .filter(([a, b]) => ids.has(a) && ids.has(b) && a !== b);
  // longest path from the sources, capped to survive cycles
  for (let i = 0; i < needs.length; i++) {
    let changed = false;
    for (const [a, b] of edges) {
      if (level.get(b) < level.get(a) + 1 && level.get(a) + 1 < needs.length) {
        level.set(b, level.get(a) + 1);
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
  // below anything already on the canvas
  const occupied = existing.filter((e) => !e.isDeleted);
  const originY = occupied.length
    ? Math.max(...occupied.map((e) => e.y + e.height)) + 120
    : 100;
  const originX = occupied.length ? Math.min(...occupied.map((e) => e.x)) : 100;

  const columns = new Map();
  for (const s of needs) {
    const l = level.get(s.id);
    columns.set(l, [...(columns.get(l) ?? []), s]);
  }
  const order = [...columns.keys()].sort((a, b) => a - b);
  const GAP_MAIN = 120;
  const GAP_CROSS = 60;
  const down = direction === "down";
  const sizeOf = new Map(needs.map((s) => [s.id, shapeSize(s)]));
  const crossSize = (s) =>
    down ? sizeOf.get(s.id).width : sizeOf.get(s.id).height;
  const mainSize = (s) =>
    down ? sizeOf.get(s.id).height : sizeOf.get(s.id).width;
  const columnCross = (column) =>
    column.reduce((sum, s) => sum + crossSize(s), 0) +
    GAP_CROSS * (column.length - 1);
  // every column is centred on the same line, so arrows that skip a column
  // pass through the gaps instead of through shapes
  const widest = Math.max(...order.map((l) => columnCross(columns.get(l))));
  const crossCenter = new Map();
  const predecessors = new Map();
  for (const [a, b] of edges) {
    predecessors.set(b, [...(predecessors.get(b) ?? []), a]);
  }

  let main = 0;
  for (const l of order) {
    const column = columns.get(l);
    // order by where the shapes pointing here are, to avoid crossings
    const barycenter = (s) => {
      const placed = (predecessors.get(s.id) ?? []).filter((p) =>
        crossCenter.has(p),
      );
      return placed.length
        ? placed.reduce((sum, p) => sum + crossCenter.get(p), 0) / placed.length
        : null;
    };
    const indexed = column.map((s, i) => ({ s, i, b: barycenter(s) }));
    indexed.sort((a, b) =>
      a.b === null || b.b === null ? a.i - b.i : a.b - b.b || a.i - b.i,
    );
    const sorted = indexed.map((x) => x.s);
    const thickness = Math.max(...sorted.map(mainSize));
    let cross = (widest - columnCross(sorted)) / 2;
    for (const s of sorted) {
      const offsetMain = (thickness - mainSize(s)) / 2;
      if (down) {
        s.x ??= originX + cross;
        s.y ??= originY + main + offsetMain;
      } else {
        s.x ??= originX + main + offsetMain;
        s.y ??= originY + cross;
      }
      crossCenter.set(s.id, cross + crossSize(s) / 2);
      cross += crossSize(s) + GAP_CROSS;
    }
    main += thickness + GAP_MAIN;
  }
};

/** Default size for a shape, big enough for its label. */
export const shapeSize = (spec) => {
  if (spec.type === "text") {
    return measureText(spec.text ?? "", spec.fontSize ?? 20);
  }
  const text = measureText(spec.label ?? "", spec.fontSize ?? 20);
  const grow = spec.type === "rectangle" ? 1 : 1.5;
  return {
    width: spec.width ?? Math.max(160, Math.ceil(text.width * grow + 40)),
    height: spec.height ?? Math.max(80, Math.ceil(text.height * grow + 40)),
  };
};

// --- building -----------------------------------------------------------------------

/**
 * Adds the described elements to a scene's element list (mutating a copy).
 * Returns the new list and the ids that were created.
 */
export const addElements = (elements, specs, { direction = "right" } = {}) => {
  const list = elements.map((e) => ({ ...e }));
  const map = new Map(list.filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const created = [];

  // ids first, so arrows can refer to shapes defined later in the list
  const taken = new Set(list.map((e) => e.id));
  specs = specs.map((s) => {
    if (!ELEMENT_TYPES.includes(s.type)) {
      throw new Error(
        `Unknown element type "${s.type}". Use one of: ${ELEMENT_TYPES.join(
          ", ",
        )}`,
      );
    }
    let id = s.id;
    if (id !== undefined) {
      if (!SAFE_ID.test(id)) {
        throw new Error(
          `Invalid id "${id}": use letters, digits, "-" and "_" (max 64)`,
        );
      }
      if (taken.has(id)) {
        throw new Error(`An element with id "${id}" already exists`);
      }
    } else {
      id = newId();
    }
    taken.add(id);
    return { ...s, id };
  });

  autoLayout(specs, list, direction);

  const frames = [];
  for (const s of specs) {
    if (SHAPES.has(s.type)) {
      const size = shapeSize(s);
      const el = base(s.type, {
        ...s,
        ...size,
        roundness:
          s.type === "rectangle"
            ? s.rounded === false
              ? null
              : { type: 3 }
            : s.type === "diamond"
            ? { type: 2 }
            : null,
      });
      list.push(el);
      map.set(el.id, el);
      created.push(el.id);
      if (s.label) {
        const label = textElement({
          id: newId(),
          text: s.label,
          fontSize: s.fontSize ?? 20,
          strokeColor: s.strokeColor,
          containerId: el.id,
        });
        placeLabel(label, el);
        addBound(el, { id: label.id, type: "text" });
        list.push(label);
        map.set(label.id, label);
      }
    } else if (s.type === "text") {
      const el = textElement({
        id: s.id,
        text: s.text ?? s.label ?? "",
        x: s.x,
        y: s.y,
        fontSize: s.fontSize ?? 20,
        strokeColor: s.strokeColor,
        textAlign: s.textAlign,
      });
      list.push(el);
      map.set(el.id, el);
      created.push(el.id);
    } else if (s.type === "frame") {
      frames.push(s);
    }
  }

  // arrows after shapes, so both ends exist
  for (const s of specs.filter((s) => LINEAR.has(s.type))) {
    for (const end of ["from", "to"]) {
      if (s[end] !== undefined && !map.has(s[end])) {
        throw new Error(
          `Arrow "${s.id}": "${end}" refers to unknown element "${s[end]}"`,
        );
      }
    }
    const pts =
      s.points?.length >= 2
        ? s.points
        : [
            [0, 0],
            [200, 0],
          ];
    const el = {
      ...base(s.type, { ...s, x: s.x ?? 0, y: s.y ?? 0 }),
      points: pts.map(([px, py]) => [px, py]),
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: s.type === "arrow" ? s.startArrowhead ?? null : null,
      endArrowhead:
        s.type === "arrow"
          ? s.endArrowhead === undefined
            ? "arrow"
            : s.endArrowhead
          : null,
      elbowed: false,
      roundness: { type: 2 },
    };
    if (s.type === "line") {
      el.polygon = false;
    }
    if (s.from) {
      el.startBinding = {
        elementId: s.from,
        fixedPoint: [0.5, 0.5],
        mode: "orbit",
      };
      addBound(map.get(s.from), { id: el.id, type: "arrow" });
    }
    if (s.to) {
      el.endBinding = {
        elementId: s.to,
        fixedPoint: [0.5, 0.5],
        mode: "orbit",
      };
      addBound(map.get(s.to), { id: el.id, type: "arrow" });
    }
    if (s.from || s.to) {
      routeArrow(el, map);
    } else {
      el.width =
        Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]));
      el.height =
        Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
    }
    list.push(el);
    map.set(el.id, el);
    created.push(el.id);
    if (s.label) {
      const label = textElement({
        id: newId(),
        text: s.label,
        fontSize: s.fontSize ?? 16,
        strokeColor: s.strokeColor,
        containerId: el.id,
      });
      placeLabel(label, el);
      addBound(el, { id: label.id, type: "text" });
      list.push(label);
      map.set(label.id, label);
    }
  }

  // frames last: they wrap their children
  for (const s of frames) {
    const children = (s.children ?? []).map((id) => {
      const child = map.get(id);
      if (!child) {
        throw new Error(`Frame "${s.id}": unknown child "${id}"`);
      }
      return child;
    });
    let { x, y, width, height } = s;
    if (
      children.length &&
      (x === undefined || y === undefined || !width || !height)
    ) {
      const PAD = 40;
      const minX = Math.min(...children.map((c) => c.x));
      const minY = Math.min(...children.map((c) => c.y));
      const maxX = Math.max(...children.map((c) => c.x + c.width));
      const maxY = Math.max(...children.map((c) => c.y + c.height));
      x = minX - PAD;
      y = minY - PAD;
      width = maxX - minX + PAD * 2;
      height = maxY - minY + PAD * 2;
    }
    const el = {
      ...base("frame", {
        id: s.id,
        x: x ?? 100,
        y: y ?? 100,
        width: width ?? 600,
        height: height ?? 400,
        roughness: 0,
        strokeWidth: 2,
      }),
      backgroundColor: "transparent",
      name: s.name ?? s.label ?? null,
    };
    for (const child of children) {
      child.frameId = el.id;
      // a shape's label belongs to the same frame
      for (const b of child.boundElements ?? []) {
        const bound = map.get(b.id);
        if (bound?.type === "text") {
          bound.frameId = el.id;
        }
      }
    }
    list.push(el);
    map.set(el.id, el);
    created.push(el.id);
  }

  return { elements: list, created };
};

// --- editing -------------------------------------------------------------------------

const labelOf = (el, map) => {
  const bound = (el.boundElements ?? []).find((b) => b.type === "text");
  const text = bound && map.get(bound.id);
  return text && !text.isDeleted ? text : null;
};

/** Applies changes to existing elements by id. */
export const updateElements = (elements, updates) => {
  const list = elements.map((e) => ({ ...e }));
  const map = new Map(list.filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const moved = new Set();
  const relabeled = new Set();

  for (const u of updates) {
    const el = map.get(u.id);
    if (!el) {
      throw new Error(`No element with id "${u.id}"`);
    }
    const dx = u.x !== undefined ? u.x - el.x : 0;
    const dy = u.y !== undefined ? u.y - el.y : 0;
    if (dx || dy) {
      el.x += dx;
      el.y += dy;
      moved.add(el.id);
      // children of a moved frame move with it
      if (el.type === "frame") {
        for (const child of list) {
          if (child.frameId === el.id && !child.isDeleted) {
            child.x += dx;
            child.y += dy;
            moved.add(child.id);
            touch(child);
          }
        }
      }
    }
    if (u.width !== undefined || u.height !== undefined) {
      el.width = u.width ?? el.width;
      el.height = u.height ?? el.height;
      moved.add(el.id);
    }
    if (u.strokeColor !== undefined) {
      el.strokeColor = strokeColor(u.strokeColor);
    }
    if (u.backgroundColor !== undefined) {
      el.backgroundColor = backgroundColor(u.backgroundColor);
    }
    for (const key of ["fillStyle", "strokeStyle", "strokeWidth"]) {
      if (u[key] !== undefined) {
        el[key] = u[key];
      }
    }
    if (u.text !== undefined && el.type === "text") {
      Object.assign(el, measureText(u.text, el.fontSize), {
        text: u.text,
        originalText: u.text,
      });
    }
    if (u.name !== undefined && el.type === "frame") {
      el.name = u.name;
    }
    if (u.label !== undefined && el.type !== "text") {
      let label = labelOf(el, map);
      if (u.label === "" || u.label === null) {
        if (label) {
          label.isDeleted = true;
          touch(label);
          el.boundElements = el.boundElements.filter((b) => b.id !== label.id);
        }
      } else if (label) {
        label.text = u.label;
        label.originalText = u.label;
        relabeled.add(el.id);
      } else {
        label = textElement({
          id: newId(),
          text: u.label,
          fontSize: LINEAR.has(el.type) ? 16 : 20,
          strokeColor: el.strokeColor,
          containerId: el.id,
        });
        label.frameId = el.frameId;
        addBound(el, { id: label.id, type: "text" });
        list.push(label);
        map.set(label.id, label);
        relabeled.add(el.id);
      }
    }
    touch(el);
  }

  // re-route arrows attached to anything that moved, then re-center labels
  for (const el of list) {
    if (
      LINEAR.has(el.type) &&
      !el.isDeleted &&
      (moved.has(el.startBinding?.elementId) ||
        moved.has(el.endBinding?.elementId))
    ) {
      routeArrow(el, map);
      touch(el);
      moved.add(el.id);
    }
  }
  for (const el of list) {
    if (
      el.type === "text" &&
      el.containerId &&
      !el.isDeleted &&
      (moved.has(el.containerId) || relabeled.has(el.containerId))
    ) {
      const container = map.get(el.containerId);
      if (container) {
        placeLabel(el, container);
        touch(el);
      }
    }
  }
  return list;
};

/**
 * Deletes elements by id, with their labels and any arrows attached to them.
 * Returns the new list and every id that was removed.
 */
export const deleteElements = (elements, ids) => {
  const list = elements.map((e) => ({ ...e }));
  const map = new Map(list.filter((e) => !e.isDeleted).map((e) => [e.id, e]));
  const remove = new Set();
  for (const id of ids) {
    if (!map.has(id)) {
      throw new Error(`No element with id "${id}"`);
    }
    remove.add(id);
  }
  for (const el of list) {
    if (
      LINEAR.has(el.type) &&
      (remove.has(el.startBinding?.elementId) ||
        remove.has(el.endBinding?.elementId))
    ) {
      remove.add(el.id);
    }
  }
  for (const el of list) {
    if (el.containerId && remove.has(el.containerId)) {
      remove.add(el.id);
    }
  }
  const removed = [];
  for (const el of list) {
    if (el.isDeleted) {
      continue;
    }
    if (remove.has(el.id)) {
      el.isDeleted = true;
      touch(el);
      removed.push(el.id);
    } else {
      if (el.boundElements?.some((b) => remove.has(b.id))) {
        el.boundElements = el.boundElements.filter((b) => !remove.has(b.id));
        touch(el);
      }
      if (el.frameId && remove.has(el.frameId)) {
        el.frameId = null;
        touch(el);
      }
      for (const end of ["startBinding", "endBinding"]) {
        if (el[end] && remove.has(el[end].elementId)) {
          el[end] = null;
          touch(el);
        }
      }
    }
  }
  return { elements: list, removed };
};

// --- reading -----------------------------------------------------------------------

const round = (n) => Math.round(n);

/** What an agent needs to understand and edit a drawing, without the noise. */
export const summarize = (elements) => {
  const live = elements.filter((e) => !e.isDeleted);
  const map = new Map(live.map((e) => [e.id, e]));
  const out = [];
  for (const el of live) {
    if (el.type === "text" && el.containerId && map.has(el.containerId)) {
      continue; // reported as its container's label
    }
    const item = {
      id: el.id,
      type: el.type,
      x: round(el.x),
      y: round(el.y),
      width: round(el.width),
      height: round(el.height),
    };
    const label = el.type !== "text" ? labelOf(el, map) : null;
    if (el.type === "text") {
      item.text = el.text;
    } else if (label) {
      item.label = label.text;
    }
    if (el.type === "frame" && el.name) {
      item.name = el.name;
    }
    if (LINEAR.has(el.type)) {
      if (el.startBinding?.elementId) {
        item.from = el.startBinding.elementId;
      }
      if (el.endBinding?.elementId) {
        item.to = el.endBinding.elementId;
      }
      if (!item.from && !item.to) {
        item.points = el.points.map(([px, py]) => [round(px), round(py)]);
      }
    }
    if (el.strokeColor && el.strokeColor !== "#1e1e1e") {
      item.strokeColor = el.strokeColor;
    }
    if (el.backgroundColor && el.backgroundColor !== "transparent") {
      item.backgroundColor = el.backgroundColor;
    }
    if (el.frameId) {
      item.frame = el.frameId;
    }
    if (el.type === "image") {
      item.note = "image (can't be edited through MCP)";
    }
    out.push(item);
  }
  return out;
};

/** An empty Excalidraw scene in the app's file format. */
export const emptyScene = () => ({
  type: "excalidraw",
  version: 2,
  source: "excalidraw-selfhost-mcp",
  elements: [],
  appState: { viewBackgroundColor: "#ffffff", gridSize: 20 },
  files: {},
});
