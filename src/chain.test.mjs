import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import { applyChainClick, chainCandidates, chainInputValues } from "./chain.ts";
import { loadRegistry, runChain } from "./runner.ts";

const wires = [
  { fromId: "validate", toId: "create" },
  { fromId: "validate", toId: "rename" },
  { fromId: "create", toId: "list" },
  { fromId: "list", toId: "validate" },
  { fromId: "other", toId: "list" },
];

test("chain candidates follow outgoing wires from the last block", () => {
  assert.deepEqual(chainCandidates([], wires), []);
  assert.deepEqual(chainCandidates(["validate"], wires), ["create", "rename"]);
  assert.deepEqual(chainCandidates(["validate", "create"], wires), ["list"]);
  // Already chained blocks are not offered again, so chains cannot loop.
  assert.deepEqual(chainCandidates(["validate", "create", "list"], wires), []);
});

test("chain clicks start, append, truncate, and reject unconnected blocks", () => {
  assert.deepEqual(applyChainClick(["validate", "create"], "other", wires, false), {
    chain: ["other"],
    action: "start",
  });
  assert.deepEqual(applyChainClick([], "validate", wires, true), {
    chain: ["validate"],
    action: "start",
  });
  assert.deepEqual(applyChainClick(["validate"], "create", wires, true), {
    chain: ["validate", "create"],
    action: "append",
  });
  assert.deepEqual(applyChainClick(["validate", "create", "list"], "create", wires, true), {
    chain: ["validate"],
    action: "truncate",
  });
  assert.deepEqual(applyChainClick(["validate"], "list", wires, true), {
    chain: ["validate"],
    action: "rejected",
  });
});

test("chain input mapping uses names, first parameter, and sample fallback", () => {
  assert.deepEqual(
    chainInputValues(["title", "todos"], { title: "Milk", extra: 1 }, { todos: [] }),
    { title: "Milk", todos: [] },
  );
  assert.deepEqual(chainInputValues(["count", "label"], 3, { label: "x" }), {
    count: 3,
    label: "x",
  });
  assert.deepEqual(chainInputValues(["input"], { title: "Milk" }), {
    input: { title: "Milk" },
  });
  assert.deepEqual(chainInputValues(["left", "right"], [1, 2]), { left: 1, right: 2 });
  assert.deepEqual(chainInputValues(["todos"], [{ id: 1 }]), { todos: [{ id: 1 }] });
});

test("runChain feeds each output into the next block and stops on error", async () => {
  const files = [{
    path: "main.js",
    text: [
      "function validateTitle(title) { return { title: title.trim() }; }",
      "function createTodo(title, todos) { return { todos: [...todos, { id: 1, title }] }; }",
      "function explode(todos) { throw new Error(`bad ${todos.length}`); }",
      "function never(todos) { return todos; }",
    ].join("\n"),
  }];
  const blocks = parseBlocks(files[0].text);
  const byName = (name) => blocks.find((block) => block.name === name);
  const seen = [];
  const steps = await runChain(
    loadRegistry(files, () => {}),
    [byName("validateTitle"), byName("createTodo"), byName("explode"), byName("never")],
    { title: " Milk " },
    { todos: [] },
    "main.js",
    (step) => seen.push(step.block.name),
  );
  assert.deepEqual(seen, ["validateTitle", "createTodo", "explode"]);
  assert.equal(steps.length, 3);
  assert.deepEqual(steps[1].inputValues, { title: "Milk", todos: [] });
  assert.deepEqual(steps[1].result.output, { todos: [{ id: 1, title: "Milk" }] });
  assert.equal(steps[2].result.ok, false);
  assert.equal(steps[2].result.error, "bad 1");
});

test("runChain constructs a first-block class and calls its picked method", async () => {
  const files = [{
    path: "main.js",
    text: [
      "class Cat {",
      "  constructor(name) { this.name = name; }",
      "  speak(sound) { return `${this.name} says ${sound}`; }",
      "}",
      "function shout(text) { return text.toUpperCase(); }",
    ].join("\n"),
  }];
  const blocks = parseBlocks(files[0].text);
  const byName = (name) => blocks.find((block) => block.name === name);
  const steps = await runChain(
    loadRegistry(files, () => {}),
    [byName("Cat"), byName("shout")],
    { name: "Miso" },
    {},
    "main.js",
    undefined,
    { firstMethodName: "speak", firstMethodValues: { sound: "mrrp" } },
  );
  assert.equal(steps[0].result.label, "Cat.speak");
  assert.deepEqual(steps[0].result.instance, { name: "Miso" });
  assert.equal(steps[0].result.output, "Miso says mrrp");
  assert.equal(steps[1].result.output, "MISO SAYS MRRP");
});
