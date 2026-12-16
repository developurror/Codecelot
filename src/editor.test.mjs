import assert from "node:assert/strict";
import test from "node:test";
import {
  insertLineSpacer,
  paddedOffsetToReal,
  realOffsetToPadded,
  spacerForLine,
  stripLineSpacer,
} from "./editor.ts";

const source = "one\ntwo\nthree\nfour";
const spacer = spacerForLine(source, 2, 4);
const padded = insertLineSpacer(source, spacer);

test("spacer sits at the end of the error line and pads blank lines", () => {
  assert.equal(spacer.start, 7);
  assert.equal(padded, "one\ntwo\n\n\n\n\nthree\nfour");
  assert.equal(spacerForLine(source, 99, 2).start, source.length);
  assert.equal(spacerForLine(source, 0, 2).start, 3);
});

test("offset mapping round-trips outside the spacer, collapses inside", () => {
  for (const offset of [0, 3, 7, 8, 12, source.length]) {
    assert.equal(paddedOffsetToReal(realOffsetToPadded(offset, spacer), spacer), offset);
  }
  assert.equal(realOffsetToPadded(8, spacer), 12);
  assert.equal(paddedOffsetToReal(9, spacer), 7);
  assert.equal(paddedOffsetToReal(11, spacer), 7);
});

test("edits above and below the spacer strip back to real text", () => {
  assert.equal(stripLineSpacer(padded, `x${padded}`, spacer), `x${source}`);
  assert.equal(stripLineSpacer(padded, `${padded}!`, spacer), `${source}!`);
  const below = padded.replace("three", "3");
  assert.equal(stripLineSpacer(padded, below, spacer), "one\ntwo\n3\nfour");
  const above = padded.replace("one", "1");
  assert.equal(stripLineSpacer(padded, above, spacer), "1\ntwo\nthree\nfour");
});

test("typing inside the spacer inserts at the end of the line above", () => {
  const typed = `${padded.slice(0, 9)}x${padded.slice(9)}`;
  assert.equal(stripLineSpacer(padded, typed, spacer), "one\ntwox\nthree\nfour");
});

test("backspace at the line below the spacer joins it to the error line", () => {
  const deleted = padded.slice(0, 11) + padded.slice(12);
  assert.equal(stripLineSpacer(padded, deleted, spacer), "one\ntwothree\nfour");
});

test("selection delete spanning the spacer keeps the real parts straight", () => {
  const deleted = padded.slice(0, 5) + padded.slice(14);
  assert.equal(stripLineSpacer(padded, deleted, spacer), "one\ntree\nfour");
});

test("unchanged padded text returns the real text", () => {
  assert.equal(stripLineSpacer(padded, padded, spacer), source);
});
