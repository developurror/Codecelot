import assert from "node:assert/strict";
import test from "node:test";
import {
  canRedo,
  canUndo,
  newEditHistory,
  parseHistories,
  reconcileHistory,
  recordEdit,
  redoEdit,
  serializeHistories,
  undoEdit,
} from "./history.ts";

test("a typing burst groups into one undo step", () => {
  let history = newEditHistory("", 0, 1000);
  history = recordEdit(history, "a", 1, 1100);
  history = recordEdit(history, "ab", 2, 1200);
  history = recordEdit(history, "abc", 3, 2100); // exactly 900ms later still groups
  assert.deepEqual(history.past, [{ text: "", caret: 0 }]);
  assert.deepEqual(history.present, { text: "abc", caret: 3 });
  const undone = undoEdit(history);
  assert.deepEqual(undone.present, { text: "", caret: 0 });
  assert.equal(canUndo(undone), false);
  assert.equal(undoEdit(undone), null);
});

test("the first edit after opening is never grouped away", () => {
  // Opened at 1000 and typed at 1100: undo must still reach the
  // text the file had when it was opened.
  let history = newEditHistory("saved", 5, 1000);
  history = recordEdit(history, "saved!", 6, 1100);
  assert.deepEqual(undoEdit(history).present, { text: "saved", caret: 5 });
});

test("a pause between edits makes separate undo steps", () => {
  let history = newEditHistory("", 0, 0);
  history = recordEdit(history, "a", 1, 1000);
  history = recordEdit(history, "ab", 2, 1901); // 901ms pause
  history = recordEdit(history, "abc", 3, 3000);
  assert.deepEqual(
    history.past.map((state) => state.text),
    ["", "a", "ab"],
  );
  assert.equal(undoEdit(history).present.text, "ab");
});

test("a newline breaks the group, and the next line starts fresh", () => {
  let history = newEditHistory("", 0, 0);
  history = recordEdit(history, "a", 1, 1000);
  history = recordEdit(history, "a\n", 2, 1100);
  history = recordEdit(history, "a\nb", 3, 1200);
  history = recordEdit(history, "a\nbc", 4, 1300);
  assert.deepEqual(
    history.past.map((state) => state.text),
    ["", "a", "a\n"],
  );
  assert.equal(undoEdit(history).present.text, "a\n");
  assert.equal(undoEdit(undoEdit(history)).present.text, "a");
});

test("a large paste or replacement breaks the group", () => {
  let history = newEditHistory("a", 1, 0);
  history = recordEdit(history, "ab", 2, 1000);
  const pasted = `ab${"x".repeat(100)}`;
  history = recordEdit(history, pasted, pasted.length, 1100);
  assert.deepEqual(
    history.past.map((state) => state.text),
    ["a", "ab"],
  );
  // Same length but a big region replaced also breaks the group.
  let replaced = newEditHistory("a".repeat(100), 100, 0);
  replaced = recordEdit(replaced, `${"a".repeat(100)}b`, 101, 1000);
  replaced = recordEdit(replaced, `${"b".repeat(100)}b`, 101, 1100);
  assert.equal(replaced.past.length, 2);
  // Exactly 40 added characters still groups.
  let small = newEditHistory("", 0, 0);
  small = recordEdit(small, "a", 1, 1000);
  small = recordEdit(small, `a${"x".repeat(40)}`, 41, 1100);
  assert.equal(small.past.length, 1);
});

test("typing far from the previous caret starts a new step", () => {
  const base = "x".repeat(200);
  let history = newEditHistory(base, 0, 0);
  history = recordEdit(history, `a${base}`, 1, 1000);
  history = recordEdit(history, `a${base}b`, 202, 1100);
  assert.equal(history.past.length, 2);
});

test("same text only moves the caret", () => {
  let history = newEditHistory("", 0, 0);
  history = recordEdit(history, "abc", 3, 1000);
  const moved = recordEdit(history, "abc", 1, 1500);
  assert.deepEqual(moved.present, { text: "abc", caret: 1 });
  assert.deepEqual(moved.past, history.past);
  assert.equal(moved.lastEditAt, 1000);
});

test("undo and redo round trip, caret included", () => {
  let history = newEditHistory("one", 3, 0);
  history = recordEdit(history, "one two", 7, 1000);
  history = recordEdit(history, "one two three", 13, 3000);
  assert.equal(canUndo(history), true);
  assert.equal(canRedo(history), false);
  assert.equal(redoEdit(history), null);

  const undone = undoEdit(undoEdit(history));
  assert.deepEqual(undone.present, { text: "one", caret: 3 });
  assert.equal(canUndo(undone), false);
  assert.equal(canRedo(undone), true);

  const redone = redoEdit(redoEdit(undone));
  assert.deepEqual(redone.present, { text: "one two three", caret: 13 });
  assert.deepEqual(redone.past, history.past);
  assert.deepEqual(redone.future, []);
});

test("a new edit after undo clears redo and does not group", () => {
  let history = newEditHistory("", 0, 0);
  history = recordEdit(history, "a", 1, 1000);
  history = recordEdit(history, "ab", 2, 3000);
  const undone = undoEdit(history);
  assert.equal(canRedo(undone), true);
  // Typed 100ms after the undone edit: still its own step, redo gone.
  const edited = recordEdit(undone, "ax", 2, 3100);
  assert.deepEqual(
    edited.past.map((state) => state.text),
    ["", "a"],
  );
  assert.deepEqual(edited.future, []);
  assert.equal(canRedo(edited), false);
  assert.equal(redoEdit(edited), null);
});

test("past is capped at 100 entries, oldest dropped", () => {
  let history = newEditHistory("0", 1, 0);
  for (let step = 1; step <= 150; step += 1) {
    history = recordEdit(history, `${step}`, `${step}`.length, step * 1000);
  }
  assert.equal(history.present.text, "150");
  assert.equal(history.past.length, 100);
  assert.equal(history.past[0].text, "50");
  assert.equal(history.past[99].text, "149");
});

test("past plus future text is capped near 600k characters", () => {
  const base = "x".repeat(200_000);
  let history = newEditHistory(`${base}0`, 0, 0);
  for (let step = 1; step <= 5; step += 1) {
    history = recordEdit(history, `${base}${step}`, 0, step * 1000);
  }
  const stackChars = [...history.past, ...history.future].reduce(
    (sum, state) => sum + state.text.length,
    0,
  );
  assert.ok(stackChars <= 600_000, `stack chars ${stackChars}`);
  assert.equal(history.past.length, 2);
  assert.equal(history.present.text, `${base}5`);
  assert.equal(undoEdit(history).present.text, `${base}4`);
});

test("serialize and parse round trip, future included", () => {
  let first = newEditHistory("one", 3, 0);
  first = recordEdit(first, "one two", 7, 1000);
  first = undoEdit(first);
  let second = newEditHistory("", 0, 0);
  second = recordEdit(second, "hello", 5, 2000);
  const histories = { "src/a.ts": first, "src/b.ts": second };
  const parsed = parseHistories(serializeHistories(histories));
  assert.deepEqual(parsed, histories);
});

test("parse tolerates corrupt input and sanitizes entries", () => {
  assert.deepEqual(parseHistories(null), {});
  assert.deepEqual(parseHistories(""), {});
  assert.deepEqual(parseHistories("not json"), {});
  assert.deepEqual(parseHistories("42"), {});
  assert.deepEqual(parseHistories("[]"), {});
  assert.deepEqual(parseHistories('{"version":2,"histories":{}}'), {});
  assert.deepEqual(parseHistories('{"version":1,"histories":"nope"}'), {});

  const parsed = parseHistories(
    JSON.stringify({
      version: 1,
      histories: {
        "good.ts": {
          past: [{ text: "old", caret: -4 }, { text: 7 }, "junk", null],
          present: { text: "now", caret: 999 },
          future: "nope",
          lastEditAt: "soon",
        },
        "bad.ts": { present: { caret: 1 } },
        "also-bad.ts": null,
      },
    }),
  );
  assert.deepEqual(Object.keys(parsed), ["good.ts"]);
  assert.deepEqual(parsed["good.ts"], {
    past: [{ text: "old", caret: 0 }],
    present: { text: "now", caret: 3 },
    future: [],
    lastEditAt: 0,
  });

  // Caps are enforced on the way in too.
  const manyPast = Array.from({ length: 150 }, (_, index) => ({
    text: `${index}`,
    caret: 0,
  }));
  const capped = parseHistories(
    JSON.stringify({
      version: 1,
      histories: {
        "a.ts": { past: manyPast, present: { text: "x", caret: 0 }, future: [] },
      },
    }),
  );
  assert.equal(capped["a.ts"].past.length, 100);
  assert.equal(capped["a.ts"].past[0].text, "50");
});

test("serialize trims oldest files first to fit the size cap", () => {
  const bigPast = [{ text: "x".repeat(500_000), caret: 0 }];
  const histories = {};
  for (let index = 0; index < 4; index += 1) {
    histories[`file${index}.ts`] = {
      past: bigPast,
      present: { text: `present ${index}`, caret: 0 },
      future: [],
      lastEditAt: (index + 1) * 1000,
    };
  }
  const serialized = serializeHistories(histories);
  assert.ok(serialized.length <= 1_500_000, `length ${serialized.length}`);
  const parsed = parseHistories(serialized);
  // The least recently edited file loses its past; presents all stay.
  assert.deepEqual(parsed["file0.ts"].past, []);
  assert.equal(parsed["file3.ts"].past.length, 1);
  for (let index = 0; index < 4; index += 1) {
    assert.equal(parsed[`file${index}.ts`].present.text, `present ${index}`);
  }
  // Inputs were not trimmed in place.
  assert.equal(histories["file0.ts"].past.length, 1);

  // A single present past the cap drops the whole history.
  const huge = serializeHistories({
    "huge.ts": {
      past: [],
      present: { text: "x".repeat(1_600_000), caret: 0 },
      future: [],
      lastEditAt: 1000,
    },
  });
  assert.ok(huge.length <= 1_500_000);
  assert.deepEqual(parseHistories(huge), {});
});

test("reconcile keeps a matching history, restarts on mismatch", () => {
  let history = newEditHistory("saved", 5, 0);
  history = recordEdit(history, "saved!", 6, 1000);
  // Present matches the file on disk: returned as-is, undo still
  // reaches the pre-save state after a reload.
  const kept = reconcileHistory(history, "saved!");
  assert.equal(kept, history);
  assert.equal(undoEdit(kept).present.text, "saved");
  // File changed outside the editor: fresh history, old stacks gone.
  const fresh = reconcileHistory(history, "changed elsewhere");
  assert.deepEqual(fresh, {
    past: [],
    present: { text: "changed elsewhere", caret: 0 },
    future: [],
    lastEditAt: 0,
  });
  // No saved history at all.
  assert.deepEqual(reconcileHistory(undefined, "text").present, {
    text: "text",
    caret: 0,
  });
});

test("functions do not mutate their input history", () => {
  let history = newEditHistory("one", 3, 0);
  history = recordEdit(history, "one two", 7, 1000);
  const snapshot = JSON.stringify(history);
  recordEdit(history, "one two three", 13, 1100);
  recordEdit(history, "one two three", 13, 5000);
  undoEdit(history);
  serializeHistories({ "a.ts": history });
  assert.equal(JSON.stringify(history), snapshot);
});
