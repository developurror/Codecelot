import assert from "node:assert/strict";
import test from "node:test";
import { dedupeWirePairs, externalWirePath, rectWirePath } from "./graphWires.ts";

test("duplicate call pairs collapse to one wire", () => {
  const pairs = [
    { fromId: "a@1", toId: "b@9" },
    { fromId: "a@1", toId: "b@9" },
    { fromId: "a@1", toId: "c@20" },
  ];
  assert.deepEqual(dedupeWirePairs(pairs), [pairs[0], pairs[2]]);
});

test("wire anchors sit on measured edges, tall box included", () => {
  const from = { x: 40, y: 40, width: 300, height: 260 };
  const to = { x: 700, y: 300, width: 300, height: 150 };
  const path = rectWirePath(from, to);
  // Starts on the right edge at the real centre height, ends on the
  // left edge of the target — not a fixed y+90 guess.
  assert.ok(path.startsWith("M 340 170 "), path);
  assert.ok(path.endsWith(", 700 375"), path);
});

test("stacked boxes connect bottom to top; reversed order flips sides", () => {
  const top = { x: 40, y: 40, width: 300, height: 180 };
  const bottom = { x: 60, y: 400, width: 300, height: 180 };
  assert.ok(rectWirePath(top, bottom).startsWith("M 190 220 "));
  assert.ok(rectWirePath(bottom, top).startsWith("M 210 400 "));
  const right = { x: 700, y: 40, width: 300, height: 180 };
  assert.ok(rectWirePath(right, top).startsWith("M 700 130 "));
});

test("external wire uses measured entry height both directions", () => {
  const circle = { centerX: 200, ringTop: 10, ringBottom: 64 };
  const entry = { x: 40, y: 300, width: 300, height: 240 };
  assert.ok(externalWirePath(circle, entry, "incoming").endsWith(", 190 300"));
  const outgoing = externalWirePath({ ...circle, ringTop: 700, ringBottom: 754 }, entry, "outgoing");
  assert.ok(outgoing.startsWith("M 190 540 "), outgoing);
  assert.ok(outgoing.endsWith(", 200 700"), outgoing);
});
