import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import {
  appendSnapshot, blockForLine, callPathFromBlocks, callPathFromStack,
  debugContext, evaluateDebugExpression, litWireKeys, makeSnapshot,
  matchingBreakpoints, renderLogpoint, sanitizeDebuggerState,
  snapshotValue, toggleBreakpoint, trackDataWatches, trackedDataValuesAt,
  validateDebugExpression, watchRowsForSnapshots, watchValues,
} from "./debugger.ts";

const source = [
  "export function validateTitle(title) {",
  "  const clean = title.trim();",
  "  return { title: clean };",
  "}",
  "export function createTodo(input) {",
  "  return { todos: [{ title: input.title }] };",
  "}",
].join("\n");
const blocks = parseBlocks(source, "todo.js");
const validate = blocks.find((block) => block.name === "validateTitle");
const create = blocks.find((block) => block.name === "createTodo");

test("breakpoints toggle by stable id and find their containing block", () => {
  let list = toggleBreakpoint([], { file: "todo.js", blockName: "createTodo", kind: "block" });
  assert.equal(list.length, 1);
  assert.equal(list[0].enabled, true);
  list = toggleBreakpoint(list, { file: "todo.js", blockName: "createTodo", kind: "block" });
  assert.equal(list.length, 0);
  assert.equal(blockForLine(blocks, 2).name, "validateTitle");
  assert.equal(blockForLine(blocks, 6).name, "createTodo");
  assert.equal(blockForLine(blocks, 99), null);
});

test("block, line, conditional, disabled, and logpoint breakpoints match honestly", () => {
  const context = debugContext({ values: { title: "hi", todos: [1, 2, 3, 4] }, blockName: "validateTitle", file: "todo.js" });
  const breakpoints = [
    { id: "a", file: "todo.js", blockName: "validateTitle", kind: "block", enabled: true },
    { id: "b", file: "todo.js", blockName: "validateTitle", line: 2, kind: "line", enabled: true, condition: "length(todos) > 3" },
    { id: "c", file: "todo.js", blockName: "validateTitle", line: 3, kind: "line", enabled: true, condition: "length(todos) > 9" },
    { id: "d", file: "todo.js", blockName: "validateTitle", kind: "block", enabled: false },
    { id: "e", file: "other.js", blockName: "validateTitle", kind: "block", enabled: true },
    { id: "f", file: "todo.js", blockName: "validateTitle", line: 2, kind: "line", enabled: true, logpoint: "title={title} count={length(todos)}" },
    { id: "g", file: "todo.js", blockName: "validateTitle", kind: "block", enabled: true, condition: "todos >" },
  ];
  const hits = matchingBreakpoints(breakpoints, "todo.js", validate, context);
  assert.deepEqual(hits.pauses.map((hit) => hit.breakpoint.id), ["a", "b"]);
  assert.match(hits.pauses[1].message, /between blocks, not mid-line/);
  assert.equal(hits.logpoints.length, 2);
  assert.equal(hits.logpoints[0].message, "[validateTitle] title=hi count=4");
  assert.match(hits.logpoints[1].message, /did not pause/);
});

test("evaluate is safe: fields and helpers work, calls and mutation do not", () => {
  const context = debugContext({
    values: { todos: [{ title: "a" }, { title: "b" }] },
    output: { total: 2 },
    previous: { total: 1 },
  });
  assert.equal(evaluateDebugExpression("length(todos)", context).value, 2);
  assert.equal(evaluateDebugExpression("result.total - previous.total", context).value, 1);
  assert.equal(evaluateDebugExpression("todos.length > 1", context).value, true);
  assert.equal(evaluateDebugExpression("fetch(todos)", context).ok, false);
  assert.equal(evaluateDebugExpression("todos.push(1)", context).ok, false);
  assert.equal(evaluateDebugExpression("", context).ok, false);
  assert.match(validateDebugExpression("length("), /expected|unexpected|end/);
  assert.equal(validateDebugExpression("length(todos)"), "");
});

test("watch pins evaluate per snapshot and mark changes", () => {
  const watches = [{ id: "w1", expression: "length(todos)" }, { id: "w2", expression: "result.total" }];
  const first = watchValues(watches, debugContext({ values: { todos: [1] }, output: { total: 1 } }));
  assert.deepEqual(first.map((entry) => [entry.value, entry.changed]), [[1, false], [1, false]]);
  const second = watchValues(watches, debugContext({ values: { todos: [1, 2] }, output: { total: 1 } }), first);
  assert.deepEqual(second.map((entry) => [entry.value, entry.changed]), [[2, true], [1, false]]);
});

test("tracked data pins dedupe, upgrade manual pins, and carry values per snapshot", () => {
  const dataSource = [
    "const total = { value: 1 };",
    "const posts = { value: [] };",
    "export function loadFeed() { return total.value; }",
  ].join("\n");
  const dataBlocks = parseBlocks(dataSource, "feed.js");
  const total = dataBlocks.find((block) => block.name === "total");
  const loadFeed = dataBlocks.find((block) => block.name === "loadFeed");
  assert.equal(total.kind, "data");

  let watches = trackDataWatches(
    [{ id: "watch:total", expression: "total" }],
    "Feed.vue",
    ["total", "posts", "total", "not a name"],
  );
  assert.deepEqual(watches.map((watch) => [watch.expression, watch.dataName]), [
    ["total", "total"],
    ["posts", "posts"],
  ]);
  assert.equal(trackDataWatches(watches, "Feed.vue", ["total", "posts"]), watches);

  const snapshots = [
    makeSnapshot({ file: "Feed.vue", block: total, phase: "before", values: {} }),
    makeSnapshot({
      file: "Feed.vue", block: total, phase: "after",
      values: { total: 999 }, output: { value: 1 },
    }),
    makeSnapshot({
      file: "Feed.vue", block: loadFeed, phase: "after",
      values: { total: 999 }, output: 1,
    }),
    makeSnapshot({
      file: "Feed.vue", block: total, phase: "after",
      values: {}, output: { value: 2 },
    }),
  ];
  const rows = watchRowsForSnapshots(snapshots, watches);
  assert.equal(rows[0][0].ok, false);
  assert.deepEqual(rows[1][0].value, { value: 1 });
  assert.deepEqual(rows[2][0].value, { value: 1 });
  assert.deepEqual(rows[3][0].value, { value: 2 });
  assert.equal(rows[3][0].changed, true);
  assert.deepEqual(
    trackedDataValuesAt(snapshots, watches, 2).total,
    { value: 1 },
  );
  const restored = sanitizeDebuggerState({ watches });
  assert.deepEqual(
    restored.watches.map((watch) => [watch.dataFile, watch.dataName]),
    [["Feed.vue", "total"], ["Feed.vue", "posts"]],
  );
});

test("snapshots copy plain data, cap history, and name live values", () => {
  const live = { todos: [{ title: "a" }], run: () => 1 };
  live.self = live;
  const copied = snapshotValue(live);
  assert.equal(copied.todos[0].title, "a");
  assert.match(copied.run, /function/);
  assert.equal(copied.self, "[circular]");
  copied.todos[0].title = "changed";
  assert.equal(live.todos[0].title, "a");

  let snapshots = [];
  for (let index = 0; index < 105; index += 1) {
    snapshots = appendSnapshot(snapshots, makeSnapshot({
      file: "todo.js", block: validate, phase: "after", at: index,
      values: { title: "x" }, output: { title: "x" },
    }));
  }
  assert.equal(snapshots.length, 100);
  assert.equal(snapshots[0].at, 5);
});

test("call path numbers run order, maps stacks caller-first, lights wires", () => {
  const path = callPathFromBlocks("todo.js", [validate, create]);
  assert.deepEqual(path.map((entry) => entry.label), ["validateTitle", "createTodo"]);
  const wires = [{ fromId: validate.id, toId: create.id }];
  assert.deepEqual([...litWireKeys(path, wires)], [`${validate.id}->${create.id}`]);

  const stack = [
    "Error: boom",
    "    at createTodo (todo.js:6:3)",
    "    at validateTitle (todo.js:3:3)",
    "    at Object.<anonymous> (todo.js:9:1)",
  ].join("\n");
  const fromStack = callPathFromStack(stack, blocks.map((block) => ({ file: "todo.js", block })));
  assert.deepEqual(fromStack.map((entry) => entry.label), ["validateTitle", "createTodo"]);
});

test("logpoint renders values and shows unreadable parts", () => {
  const context = debugContext({ values: { title: "hi" } });
  assert.equal(renderLogpoint("t={title} bad={title +}", context, validate), "[validateTitle] t=hi bad={title +?}");
});

test("sanitizeDebuggerState drops bad shapes and accepts agent shorthand", () => {
  const state = sanitizeDebuggerState({
    breakpoints: [
      { file: "todo.js", block: "createTodo" },
      { file: "todo.js", line: 6 },
      { file: "", blockName: "x" },
      "junk",
    ],
    watches: ["length(todos)", { expression: "result.total" }, { expression: "" }],
    pauseOnError: true,
  });
  assert.equal(state.breakpoints.length, 2);
  assert.equal(state.breakpoints[1].kind, "line");
  assert.deepEqual(state.watches.map((watch) => watch.expression), ["length(todos)", "result.total"]);
  assert.equal(state.pauseOnError, true);
  assert.deepEqual(sanitizeDebuggerState(null), { breakpoints: [], watches: [], pauseOnError: false });
});

import { createStepRun, loadRegistry, runChain } from "./runner.ts";

test("runChain pauses at breakpoints, steps, logs, snapshots, watches", async () => {
  const files = [{ path: "todo.js", text: source }];
  const registry = loadRegistry(files, () => {});
  const pauses = [];
  const logs = [];
  const snapshots = [];
  const steps = await runChain(
    registry, [validate, create], { title: " hi " }, {}, "todo.js", undefined,
    {
      debug: {
        breakpoints: [
          { id: "bp1", file: "todo.js", blockName: "createTodo", kind: "block", enabled: true },
          { id: "lp1", file: "todo.js", blockName: "validateTitle", line: 2, kind: "line", enabled: true, logpoint: "title={title}" },
        ],
        watches: [{ id: "w", expression: "result.title" }],
        onPause: async (pause) => { pauses.push(pause); return "step"; },
        onLogpoint: (hit) => logs.push(hit.message),
        onSnapshot: (snapshot) => snapshots.push(snapshot),
      },
    },
  );
  assert.equal(steps.length, 2);
  assert.equal(pauses.length, 1);
  assert.equal(pauses[0].block.name, "createTodo");
  assert.equal(pauses[0].snapshot.phase, "before");
  assert.deepEqual(logs, ["[validateTitle] title= hi "]);
  assert.equal(steps[0].watches[0].value, "hi");
  assert.deepEqual(steps[1].callPath.map((entry) => entry.label), ["validateTitle", "createTodo"]);
  assert.equal(snapshots.filter((entry) => entry.phase === "after").length, 2);
});

test("runChain tracked data watch shows in later steps", async () => {
  const dataSource = [
    "export const total = { value: 3 };",
    "export function loadFeed() { return { total: total.value }; }",
  ].join("\n");
  const dataBlocks = parseBlocks(dataSource, "feed.js");
  const total = dataBlocks.find((block) => block.name === "total");
  const loadFeed = dataBlocks.find((block) => block.name === "loadFeed");
  const registry = loadRegistry([{ path: "feed.js", text: dataSource }], () => {});
  const steps = await runChain(
    registry, [total, loadFeed], {}, {}, "feed.js", undefined,
    { debug: { watches: trackDataWatches([], "feed.js", ["total"]) } },
  );
  assert.deepEqual(steps[0].watches[0].value, { value: 3 });
  assert.deepEqual(steps[1].watches[0].value, { value: 3 });
  assert.deepEqual(steps[1].snapshot.watches[0].value, { value: 3 });
});

test("runChain stop at a breakpoint runs nothing after it; error pause snapshots", async () => {
  const files = [{ path: "todo.js", text: source }];
  const registry = loadRegistry(files, () => {});
  const stopped = await runChain(
    registry, [validate, create], { title: "hi" }, {}, "todo.js", undefined,
    { debug: {
      breakpoints: [{ id: "bp", file: "todo.js", blockName: "validateTitle", kind: "block", enabled: true }],
      onPause: async () => "stop",
    } },
  );
  assert.equal(stopped.length, 0);

  const failing = parseBlocks("export function boom(x) { throw new Error('bad ' + x); }", "boom.js");
  const pauses = [];
  const steps = await runChain(
    loadRegistry([{ path: "boom.js", text: "export function boom(x) { throw new Error('bad ' + x); }" }], () => {}),
    failing, { x: 3 }, {}, "boom.js", undefined,
    { debug: { pauseOnError: true, onPause: async (pause) => { pauses.push(pause); return "continue"; } } },
  );
  assert.equal(steps[0].result.ok, false);
  assert.equal(pauses[0].reason, "error");
  assert.equal(pauses[0].snapshot.phase, "error");
  assert.match(pauses[0].snapshot.error, /bad 3/);
});

test("graph step run honours breakpoints and records snapshots", async () => {
  const pauses = [];
  const stepRun = createStepRun(
    [{ path: "todo.js", text: source }], "todo.js", blocks, { title: "hi" }, () => {},
    {
      breakpoints: [{ id: "bp", file: "todo.js", blockName: "validateTitle", line: 2, kind: "line", enabled: true }],
      watches: [{ id: "w", expression: "title" }],
      onPause: async (pause) => { pauses.push(pause); return "continue"; },
    },
  );
  while ((await stepRun.next()) !== null) { /* drain */ }
  assert.equal(pauses.length, 1);
  assert.equal(pauses[0].line, 2);
  assert.ok(stepRun.snapshots.some((entry) => entry.phase === "before"));
  assert.ok(stepRun.snapshots.some((entry) => entry.watches[0]?.value === "hi"));
});
