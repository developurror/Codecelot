// Parity-round tests: parser edge cases, runner mapping, step session.
import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import {
  callBlock,
  collectTests,
  createStepRun,
  duplicateBlocks,
  loadRegistry,
  locateInStack,
  runGraph,
  stripModuleSyntax,
} from "./runner.ts";

const sink = () => {};

test("parser: multi-line template does not swallow the next block", () => {
  const source = "const tpl = `line1\n} not end\nline3`;\nfunction afterTpl() { return 7; }\n";
  const blocks = parseBlocks(source);
  assert.deepEqual(blocks.map((block) => [block.name, block.startLine, block.endLine]), [
    ["tpl", 1, 3],
    ["afterTpl", 4, 4],
  ]);
});

test("parser: regex brace and division do not break depth", () => {
  const source = "const re = /{/;\nconst div = a / b / c;\nfunction after() { return 8; }\n";
  assert.deepEqual(parseBlocks(source).map((block) => block.name), ["re", "div", "after"]);
});

test("parser: class members, async, arrow inputs, imports", () => {
  const source = [
    'import { helper as h, other } from "./util.js";',
    "export class Cat { constructor(name) { this.name = name; } async meow() { return 'meow'; } static make() { return 1; } get label() { return this.name; } }",
    "export async function later(input) { return input + 1; }",
    "const add = async (a, b = 2) => a + b;",
  ].join("\n");
  const blocks = parseBlocks(source);
  assert.deepEqual(blocks[0].members, ["h", "other"]);
  assert.equal(blocks[0].source, "./util.js");
  assert.deepEqual(blocks[1].members, ["constructor", "meow", "make", "label"]);
  assert.equal(blocks[1].exported, true);
  assert.deepEqual(blocks[2].inputs, ["input"]);
  assert.deepEqual(blocks[3].inputs, ["a", "b"]);
});

test("stripModuleSyntax keeps line numbers", () => {
  const source = 'import { helper } from "./util.js";\n\nexport function useIt() { return helper(); }\n';
  assert.equal(stripModuleSyntax(source).split("\n").length, source.split("\n").length);
});

test("locateInStack maps a throw to its file and line", async () => {
  const files = [
    { path: "util.js", text: "export function helper() { return 1; }\n" },
    { path: "main.js", text: 'import { helper } from "./util.js";\nfunction boom() {\n\tthrow new Error("kaboom");\n}\n' },
  ];
  const result = await callBlock(loadRegistry(files, sink), "boom", {});
  assert.equal(result.ok, false);
  assert.deepEqual(locateInStack(result.stack, files), { file: "main.js", line: 3 });
  assert.equal(locateInStack("Error: nowhere", files), null);
});

test("duplicateBlocks names both files; later definition wins", () => {
  const files = [
    { path: "a.js", text: "function pick() { return 1; }\n" },
    { path: "b.js", text: "function pick() { return 2; }\n" },
  ];
  assert.deepEqual(duplicateBlocks(files), [{ name: "pick", files: ["a.js", "b.js"] }]);
  assert.equal(loadRegistry(files, sink).pick(), 2);
});

test("step run walks dependency order one block at a time", async () => {
  const files = [{
    path: "main.js",
    text: "function total(input) { return double(input) + 1; }\nfunction double(input) { return input.value * 2; }\n",
  }];
  const stepRun = createStepRun(files, "main.js", parseBlocks(files[0].text), { value: 3 }, sink);
  assert.deepEqual(stepRun.order.map((block) => block.name), ["double", "total"]);
  const first = await stepRun.next();
  assert.equal(first.blockName, "double");
  assert.equal(first.output, 6);
  const second = await stepRun.next();
  assert.equal(second.blockName, "total");
  assert.equal(await stepRun.next(), null);
  const all = await runGraph(files, "main.js", parseBlocks(files[0].text), { value: 3 }, sink);
  assert.equal(all.length, 2);
});

test("async blocks and class construction through callBlock", async () => {
  const files = [{
    path: "main.js",
    text: "class Cat { constructor(name) { this.name = name; } meow() { return 'meow'; } }\nasync function later(input) { return input + 1; }\n",
  }];
  const registry = loadRegistry(files, sink);
  assert.deepEqual((await callBlock(registry, "Cat", "black")).output, { name: "black" });
  assert.equal((await callBlock(registry, "later", 1)).output, 2);
});

test("collectTests registers function tests with block names in scope", async () => {
  const files = [
    { path: "main.js", text: "function double(input) { return input * 2; }\n" },
    { path: "main.test.js", text: 'test("double works", () => { assertEqual(double(2), 4); });\n' },
  ];
  const tests = collectTests(files, sink);
  assert.equal(tests.length, 1);
  await tests[0].run();
});
