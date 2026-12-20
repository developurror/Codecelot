import assert from "node:assert/strict";
import test from "node:test";

import * as slots from "./layoutSlots.ts";

test("default layout matches the old arrangement", () => {
  const layout = slots.defaultLayout();
  assert.equal(layout.slots.graph, "centre");
  assert.equal(layout.slots.editor, "bottom");
  assert.equal(layout.slots.tools, "right");
});

test("free move applies at once; tools cannot take centre", () => {
  let layout = slots.moveView(slots.defaultLayout(), "editor", "left");
  assert.equal(layout.slots.editor, "left");
  assert.equal(layout.home.editor, "left");
  layout = slots.moveView(layout, "tools", "centre");
  assert.equal(layout.slots.tools, "right");
});

test("occupied move waits for the modal; cancel reverts", () => {
  const layout = slots.moveView(slots.defaultLayout(), "editor", "centre");
  assert.equal(layout.slots.editor, "bottom");
  assert.deepEqual(layout.pending, { view: "editor", target: "centre", displaced: "graph", applied: false });
  const cancelled = slots.cancelPending(layout);
  assert.equal(cancelled.pending, null);
  assert.equal(cancelled.slots.graph, "centre");
});

test("swap: displaced view takes the mover's old slot", () => {
  const pending = slots.moveView(slots.defaultLayout(), "editor", "centre");
  assert.ok(slots.displacedOptions(pending).includes("bottom"));
  const swapped = slots.resolvePending(pending, "bottom");
  assert.equal(swapped.slots.editor, "centre");
  assert.equal(swapped.slots.graph, "bottom");
  assert.equal(swapped.pending, null);
});

test("displaced view can take a free slot instead", () => {
  const pending = slots.moveView(slots.defaultLayout(), "tools", "bottom");
  assert.equal(pending.pending.displaced, "editor");
  const resolved = slots.resolvePending(pending, "left");
  assert.equal(resolved.slots.tools, "bottom");
  assert.equal(resolved.slots.editor, "left");
});

test("pop-out frees the slot; return restores home", () => {
  let layout = slots.popOutView(slots.defaultLayout(), "graph");
  assert.equal(layout.slots.graph, null);
  assert.equal(layout.home.graph, "centre");
  assert.ok(slots.freeSlots(layout, "editor").includes("centre"));
  layout = slots.returnView(layout, "graph");
  assert.equal(layout.slots.graph, "centre");
  assert.deepEqual(layout.poppedOut, []);
});

test("return reclaims a borrowed slot and pends the borrower", () => {
  let layout = slots.popOutView(slots.defaultLayout(), "graph");
  layout = slots.moveView(layout, "editor", "centre");
  layout = slots.returnView(layout, "graph");
  assert.equal(layout.slots.graph, "centre");
  assert.equal(layout.slots.editor, null);
  assert.deepEqual(layout.pending, { view: "graph", target: "centre", displaced: "editor", applied: true });
  const resolved = slots.resolvePending(layout, "bottom");
  assert.equal(resolved.slots.editor, "bottom");
});

test("applied pending cancel rehomes instead of vanishing", () => {
  let layout = slots.popOutView(slots.defaultLayout(), "graph");
  layout = slots.moveView(layout, "editor", "centre");
  layout = slots.returnView(layout, "graph");
  const cancelled = slots.cancelPending(layout);
  assert.equal(cancelled.pending, null);
  assert.ok(cancelled.slots.editor);
});

test("moving a popped-out view changes its return slot", () => {
  let layout = slots.popOutView(slots.defaultLayout(), "tools");
  layout = slots.moveView(layout, "tools", "top");
  assert.equal(layout.home.tools, "top");
  layout = slots.returnView(layout, "tools");
  assert.equal(layout.slots.tools, "top");
});

test("sanitize repairs duplicates, tools centre, bad sizes", () => {
  const layout = slots.sanitizeLayout({
    slots: { editor: "centre", graph: "centre", tools: "centre" },
    sizes: { right: 5000, bottom: 10 },
    poppedOut: ["nope"],
  });
  const taken = Object.values(layout.slots).filter(Boolean);
  assert.equal(new Set(taken).size, taken.length);
  assert.notEqual(layout.slots.tools, "centre");
  assert.equal(layout.sizes.right, 900);
  assert.equal(layout.sizes.bottom, 120);
});

test("sanitize migrates the old panelSide setting", () => {
  assert.equal(slots.sanitizeLayout(null, "left").slots.tools, "left");
  assert.equal(slots.sanitizeLayout(null, "right").slots.tools, "right");
});

test("collapse chevrons point to the edge, restore points to centre", () => {
  assert.equal(slots.collapseChevron("left", false), "left");
  assert.equal(slots.collapseChevron("left", true), "right");
  assert.equal(slots.collapseChevron("right", false), "right");
  assert.equal(slots.collapseChevron("right", true), "left");
  assert.equal(slots.collapseChevron("top", false), "up");
  assert.equal(slots.collapseChevron("top", true), "down");
  assert.equal(slots.collapseChevron("bottom", false), "down");
  assert.equal(slots.collapseChevron("bottom", true), "up");
  assert.equal(slots.collapseChevron("centre", false), "");
  assert.equal(slots.collapseChevron("centre", true), "");
});

test("centre views cannot stay collapsed", () => {
  const saved = slots.sanitizeLayout({
    slots: { graph: "right", editor: "centre", tools: "left" },
    collapsed: { graph: true, editor: true, tools: true },
  });
  assert.equal(saved.collapsed.graph, true);
  assert.equal(saved.collapsed.editor, false);
  assert.equal(saved.collapsed.tools, true);

  let layout = slots.defaultLayout();
  layout.slots.graph = "right";
  layout.slots.tools = "left";
  layout.collapsed.graph = true;
  layout = slots.moveView(layout, "graph", "centre");
  assert.equal(layout.slots.graph, "centre");
  assert.equal(layout.collapsed.graph, false);
});

test("pop-out and return cannot trap a view collapsed", () => {
  let layout = slots.defaultLayout();
  layout.slots.graph = "right";
  layout.slots.tools = "left";
  layout.collapsed.graph = true;
  layout = slots.popOutView(layout, "graph");
  assert.equal(layout.collapsed.graph, false);
  layout = slots.returnView(layout, "graph");
  assert.equal(layout.slots.graph, "right");
  assert.equal(layout.collapsed.graph, false);
});
