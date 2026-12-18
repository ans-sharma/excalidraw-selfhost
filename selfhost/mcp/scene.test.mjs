import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addElements,
  deleteElements,
  edgePoint,
  summarize,
  updateElements,
} from "./scene.mjs";

const flow = () =>
  addElements(
    [],
    [
      { type: "rectangle", id: "api", label: "API" },
      { type: "ellipse", id: "db", label: "Database", backgroundColor: "blue" },
      { type: "arrow", id: "q", from: "api", to: "db", label: "SQL" },
    ],
  );

test("builds labelled, connected shapes with automatic layout", () => {
  const { elements, created } = flow();
  assert.deepEqual(created, ["api", "db", "q"]);
  const byId = new Map(elements.map((e) => [e.id, e]));
  const api = byId.get("api");
  const db = byId.get("db");
  const arrow = byId.get("q");

  // laid out left to right
  assert.ok(db.x > api.x + api.width);
  assert.equal(db.backgroundColor, "#a5d8ff");

  // labels are bound text, centred in their containers
  const apiLabel = elements.find((e) => e.containerId === "api");
  assert.equal(apiLabel.text, "API");
  assert.deepEqual(
    api.boundElements.find((b) => b.type === "text"),
    {
      id: apiLabel.id,
      type: "text",
    },
  );
  assert.ok(
    Math.abs(apiLabel.x + apiLabel.width / 2 - (api.x + api.width / 2)) < 1,
  );

  // arrow bound at both ends, starting at the edge of the first shape
  assert.equal(arrow.startBinding.elementId, "api");
  assert.equal(arrow.endBinding.elementId, "db");
  assert.ok(arrow.x >= api.x + api.width);
  assert.ok(arrow.x + arrow.points[1][0] <= db.x);
  assert.ok(api.boundElements.some((b) => b.id === "q" && b.type === "arrow"));
  assert.ok(elements.some((e) => e.containerId === "q" && e.text === "SQL"));
});

test("summary is compact and resolves labels and connections", () => {
  const summary = summarize(flow().elements);
  assert.equal(summary.length, 3);
  assert.deepEqual(
    summary.map((s) => [s.id, s.label, s.from, s.to]),
    [
      ["api", "API", undefined, undefined],
      ["db", "Database", undefined, undefined],
      ["q", "SQL", "api", "db"],
    ],
  );
});

test("rejects bad input with a helpful message", () => {
  assert.throws(
    () => addElements([], [{ type: "arrow", from: "nope", to: "x" }]),
    /unknown element "nope"/,
  );
  assert.throws(
    () => addElements([], [{ type: "rectangle", strokeColor: "mauve" }]),
    /Unknown color/,
  );
  assert.throws(
    () => addElements(flow().elements, [{ type: "rectangle", id: "api" }]),
    /already exists/,
  );
});

test("moving a shape re-routes its arrows and keeps its label centred", () => {
  const before = flow().elements;
  const after = updateElements(before, [{ id: "db", x: 900, y: 600 }]);
  const db = after.find((e) => e.id === "db");
  const arrow = after.find((e) => e.id === "q");
  const label = after.find((e) => e.containerId === "db");
  assert.equal(db.x, 900);
  const end = {
    x: arrow.x + arrow.points[1][0],
    y: arrow.y + arrow.points[1][1],
  };
  // the arrow now ends near the moved ellipse
  assert.ok(
    Math.hypot(end.x - (db.x + db.width / 2), end.y - (db.y + db.height / 2)) <
      db.width,
  );
  assert.ok(Math.abs(label.y + label.height / 2 - (db.y + db.height / 2)) < 1);
  assert.ok(arrow.version > before.find((e) => e.id === "q").version);
});

test("relabelling changes the bound text", () => {
  const after = updateElements(flow().elements, [
    { id: "api", label: "Gateway" },
  ]);
  assert.equal(summarize(after).find((s) => s.id === "api").label, "Gateway");
});

test("deleting a shape removes its label and attached arrows", () => {
  const { elements, removed } = deleteElements(flow().elements, ["db"]);
  assert.ok(removed.includes("db") && removed.includes("q"));
  assert.deepEqual(
    summarize(elements).map((s) => s.id),
    ["api"],
  );
  const api = elements.find((e) => e.id === "api");
  assert.ok(!api.boundElements.some((b) => b.id === "q"));
});

test("frames wrap their children", () => {
  const { elements } = addElements(flow().elements, [
    { type: "frame", id: "f", label: "Backend", children: ["api", "db"] },
  ]);
  const frame = elements.find((e) => e.id === "f");
  const api = elements.find((e) => e.id === "api");
  assert.equal(frame.name, "Backend");
  assert.equal(api.frameId, "f");
  assert.ok(frame.x < api.x && frame.y < api.y);
});

test("arrows meet ellipses and diamonds at their outline", () => {
  const el = { type: "diamond", x: 0, y: 0, width: 200, height: 100 };
  const p = edgePoint(el, 1000, 50, 0);
  assert.equal(Math.round(p.x), 200);
  assert.equal(Math.round(p.y), 50);
});
