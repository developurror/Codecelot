import assert from "node:assert/strict";
import test from "node:test";
import { panMoved, shouldDeselectOnPanRelease } from "./graph.ts";

test("left-click on empty graph deselects", () => {
  assert.equal(shouldDeselectOnPanRelease({ button: 0, moved: false, deselectOnClick: true }), true);
});

test("drag-pan release does not deselect", () => {
  assert.equal(panMoved(100, 100, 130, 100), true);
  assert.equal(shouldDeselectOnPanRelease({ button: 0, moved: true, deselectOnClick: true }), false);
});

test("small jitter still counts as a click", () => {
  assert.equal(panMoved(100, 100, 102, 101), false);
});

test("right and middle pan never deselect", () => {
  assert.equal(shouldDeselectOnPanRelease({ button: 2, moved: false, deselectOnClick: false }), false);
  assert.equal(shouldDeselectOnPanRelease({ button: 1, moved: false, deselectOnClick: false }), false);
  assert.equal(shouldDeselectOnPanRelease({ button: 2, moved: false, deselectOnClick: true }), false);
});
