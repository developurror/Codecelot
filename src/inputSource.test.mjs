import assert from "node:assert/strict";
import test from "node:test";
import {
  inputSourceAutoLabel,
  inputSourceNote,
  resolveInputSource,
} from "./inputSource.ts";

test("auto follows whether the project is running", () => {
  assert.equal(resolveInputSource(null, true), "real");
  assert.equal(resolveInputSource(null, false), "mock");
  assert.match(inputSourceAutoLabel(true), /Real/);
  assert.match(inputSourceAutoLabel(false), /Mock/);
});

test("manual override wins while running, for isolated chains", () => {
  assert.equal(resolveInputSource("mock", true), "mock");
  assert.equal(resolveInputSource("real", false), "real");
  assert.match(inputSourceNote("mock", true), /Manual override/);
  assert.match(inputSourceNote(null, true), /Auto: project running/);
});
