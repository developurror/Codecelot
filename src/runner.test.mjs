// Parity-round tests: parser edge cases, runner mapping, step session.
import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import {
  browserProbeNotes,
  callBlock,
  checkRules,
  collectTests,
  consumerExampleValues,
  createStepRun,
  duplicateBlocks,
  exampleFieldTexts,
  findDataConsumers,
  findImporters,
  isRuleSourcePath,
  loadPreviewRegistry,
  loadRegistry,
  locateInStack,
  locateSyntaxError,
  parseExampleFields,
  runDataConsumers,
  runExample,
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
  assert.deepEqual(duplicateBlocks(files), [{ name: "pick", files: ["a.js", "b.js"], winner: "b.js" }]);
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

test("class member blocks carry editable ranges and inputs", () => {
  const source = "class Cat {\n\tconstructor(name, color) {\n\t\tthis.name = name;\n\t}\n\tmeow(volume) {\n\t\treturn 'meow';\n\t}\n}\n";
  const [cat] = parseBlocks(source);
  assert.deepEqual(cat.memberBlocks.map((member) => member.name), ["constructor", "meow"]);
  const meow = cat.memberBlocks[1];
  assert.equal(meow.startLine, 5);
  assert.equal(meow.endLine, 7);
  assert.deepEqual(meow.inputs, ["volume"]);
  assert.equal(source.slice(meow.startOffset, meow.endOffset), meow.code);
});

test("dotted member call constructs the class and calls the method", async () => {
  const files = [{ path: "main.js", text: "class Cat { meow() { return 'meow'; } }\n" }];
  const registry = loadRegistry(files, sink);
  assert.equal((await callBlock(registry, "Cat.meow", {})).output, "meow");
});

test("syntax error locates file and line", () => {
  const files = [
    { path: "ok.js", text: "function fine() { return 1; }\n" },
    { path: "bad.js", text: "function broken() {\n\tconst value = ;\n\treturn value;\n}\n" },
  ];
  assert.deepEqual(locateSyntaxError(files), { file: "bad.js", line: 2 });
  assert.throws(() => loadRegistry(files, sink), /bad\.js line 2/);
});

test("duplicate blocks name the winner explicitly", () => {
  const files = [
    { path: "a.js", text: "function same() { return 1; }\n" },
    { path: "b.js", text: "function same() { return 2; }\n" },
  ];
  assert.deepEqual(duplicateBlocks(files), [{ name: "same", files: ["a.js", "b.js"], winner: "b.js" }]);
});


test("run input maps to parameters by name, never whole-object into first", async () => {
  const files = [{
    path: "main.js",
    text: [
      "class Cat { constructor(name, color) { this.name = name; this.color = color; } meow() { return 'meow'; } }",
      "function greet(name, color) { return `${name}:${color}`; }",
      "function validateTitle(input) { return input.title.trim(); }",
      "function nextId(todos) { return todos.length + 1; }",
    ].join("\n"),
  }];
  const registry = loadRegistry(files, sink);
  const [cat] = parseBlocks(files[0].text);
  assert.deepEqual(cat.inputs, ["name", "color"]);
  assert.deepEqual((await callBlock(registry, "Cat", { name: "lady", color: "calico" })).output, { name: "lady", color: "calico" });
  const mismatch = await callBlock(registry, "Cat", { title: "Buy milk", todos: [], id: 1 });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /Cat needs run input fields name, color/);
  assert.equal((await callBlock(registry, "greet", { color: "calico", name: "lady" })).output, "lady:calico");
  assert.equal((await callBlock(registry, "validateTitle", { title: "  milk " })).output, "milk");
  assert.equal((await callBlock(registry, "nextId", { todos: [1, 2] })).output, 3);
  const singleMismatch = await callBlock(registry, "nextId", { title: "Buy milk" });
  assert.equal(singleMismatch.ok, false);
  assert.match(singleMismatch.error, /needs run input field todos/);
});

test("run example: function fields, Cat method pick, data value", async () => {
  const files = [{
    path: "main.js",
    text: [
      "class Cat {",
      "\tconstructor(name, color) { this.name = name; this.color = color; this.meows = 0; }",
      "\tmeow(volume) { this.meows += 1; return `${this.name} meows at ${volume}`; }",
      "}",
      "function greet(name, color) { return `${name}:${color}`; }",
      "const answer = 42;",
    ].join("\n"),
  }];
  const registry = loadRegistry(files, sink);
  const blocks = parseBlocks(files[0].text);
  const cat = blocks.find((block) => block.name === "Cat");
  const greet = blocks.find((block) => block.name === "greet");
  const answer = blocks.find((block) => block.name === "answer");

  // Fields prefill from Sample input by name; generic input gets it whole.
  assert.deepEqual(exampleFieldTexts(["name", "color"], { name: "lady", color: "calico", id: 1 }), {
    name: '"lady"',
    color: '"calico"',
  });
  assert.deepEqual(exampleFieldTexts(["input"], { title: "Buy milk" }), { input: '{"title":"Buy milk"}' });
  assert.deepEqual(exampleFieldTexts(["name"], { title: "Buy milk" }), { name: "" });
  assert.deepEqual(parseExampleFields({ name: '"lady"', volume: "3", note: "" }).values, {
    name: "lady",
    volume: 3,
    note: undefined,
  });
  assert.match(parseExampleFields({ name: "lady" }).error, /Field name is not valid JSON/);

  const greeted = await runExample(registry, greet, { values: { name: "lady", color: "calico" } });
  assert.equal(greeted.ok, true);
  assert.equal(greeted.output, "lady:calico");

  const constructed = await runExample(registry, cat, { values: { name: "lady", color: "calico" } });
  assert.equal(constructed.label, "Cat");
  assert.deepEqual(constructed.instance, { name: "lady", color: "calico", meows: 0 });

  const meowed = await runExample(registry, cat, {
    methodName: "meow",
    values: { name: "lady", color: "calico" },
    methodValues: { volume: 3 },
  });
  assert.equal(meowed.label, "Cat.meow");
  assert.equal(meowed.output, "lady meows at 3");
  assert.deepEqual(meowed.instance, { name: "lady", color: "calico", meows: 1 });

  const shown = await runExample(registry, answer, { values: {} });
  assert.equal(shown.ok, true);
  assert.equal(shown.output, 42);
});

test("data used-by trace: bob through greet, useBob, members, tests", async () => {
  const files = [
    {
      path: "main.js",
      text: [
        'export const bob = { name: "Bob", age: 3 };',
        'function greet(person) { return `Hi ${person.name}`; }',
        "function useBob() { return greet(bob); }",
        "const label = bob.name;",
        'function shout(text) { return `${text}!`; }',
        "function announce() { return shout(greet(bob)); }",
        'function shadowed(bob) { return bob.name; }',
        'const notAUse = "bob";',
      ].join("\n"),
    },
    {
      path: "other.js",
      text: [
        'import { bob } from "./main.js";',
        "function showBob() { return bob.age; }",
        "class Greeter {",
        "\tdescribe() { return bob.name; }",
        "}",
      ].join("\n"),
    },
    {
      path: "main.test.js",
      text: 'test("bob greets", () => { assertEqual(greet(bob), "Hi Bob"); });\n',
    },
  ];

  const consumers = findDataConsumers(files, "bob", "main.js");
  const labels = consumers.map((consumer) => consumer.label);
  assert.ok(labels.includes("greet"), labels.join(", "));
  assert.ok(labels.includes("useBob"));
  assert.ok(labels.includes("label"));
  assert.ok(labels.includes("showBob"));
  assert.ok(labels.includes("Greeter.describe"));
  assert.ok(!labels.includes("shadowed"), "parameter named bob shadows the data");
  assert.ok(!labels.includes("notAUse"), "string mention is not a use");
  assert.ok(!labels.includes("bob"), "declaration is not a consumer");

  const greet = consumers.find((consumer) => consumer.label === "greet");
  assert.equal(greet.reference, "call argument");
  assert.equal(greet.via, "useBob");
  assert.ok(greet.leadsTo.includes("useBob"), greet.leadsTo.join(", "));
  assert.ok(greet.leadsTo.includes("announce"));
  assert.ok(labels.indexOf("greet") < labels.indexOf("useBob"), "dependency order");
  assert.ok(labels.indexOf("greet") < labels.indexOf("announce"));

  const testConsumer = consumers.find((consumer) => consumer.isTest);
  assert.equal(testConsumer.file, "main.test.js");
  assert.equal(testConsumer.runnable, false);

  const bobBlock = parseBlocks(files[0].text).find((block) => block.name === "bob");
  const results = await runDataConsumers(files, bobBlock, "main.js", {}, sink);
  const outputByLabel = new Map(results.map((entry) => [entry.consumer.label, entry.result]));
  assert.equal(outputByLabel.get("greet").output, "Hi Bob");
  assert.equal(outputByLabel.get("useBob").output, "Hi Bob");
  assert.equal(outputByLabel.get("announce").output, "Hi Bob!");
  assert.equal(outputByLabel.get("label").output, "Bob");
  assert.equal(outputByLabel.get("showBob").output, 3);
  assert.equal(outputByLabel.get("Greeter.describe").output, "Bob");
  assert.ok(results.every((entry) => entry.result.ok));
  assert.ok(!outputByLabel.has("tests"), "test consumers are listed, not run here");
});

test("consumer values map data by name, fields, generic, and sample", () => {
  const bob = { name: "Bob", age: 3 };
  assert.deepEqual(consumerExampleValues(["bob"], "bob", bob, {}), { bob });
  assert.deepEqual(consumerExampleValues(["person"], "bob", bob, { person: "sample" }, true), { person: bob });
  assert.deepEqual(consumerExampleValues(["input"], "bob", bob, {}), { input: bob });
  assert.deepEqual(consumerExampleValues(["name", "age"], "bob", bob, {}), { name: "Bob", age: 3 });
  assert.deepEqual(
    consumerExampleValues(["person", "punctuation"], "bob", bob, { punctuation: "!" }),
    { person: bob, punctuation: "!" },
  );
});

test("findImporters lists files importing the same module", () => {
  const files = [
    { path: "src/main.js", text: 'import { bob } from "./data.js";\nfunction useIt() { return bob; }\n' },
    { path: "src/other.js", text: 'import { bob, label } from "./data";\n' },
    { path: "src/deep/nested.js", text: 'import { label } from "../data.js";\n' },
    { path: "src/main.test.js", text: 'import { bob } from "./data.js";\n' },
    { path: "src/unrelated.js", text: 'import { thing } from "./thing.js";\n' },
  ];
  const importBlock = parseBlocks(files[0].text).find((block) => block.kind === "import");
  const importers = findImporters(files, "src/main.js", importBlock);
  assert.deepEqual(importers.map((entry) => entry.file), ["src/other.js", "src/deep/nested.js", "src/main.test.js"]);
  assert.deepEqual(importers[0].names, ["bob", "label"]);
  assert.equal(importers[2].isTest, true);
});

test("project static rules scan whole source text, Vue setup included", async () => {
  const feedLines = ["<script setup lang=\"ts\">", "const page = ref(1);"];
  while (feedLines.length < 96) feedLines.push("// filler");
  feedLines.push("console.log();", "</script>", "<template><main /></template>");
  const sources = [
    { path: "client/src/views/Feed.vue", text: feedLines.join("\n") },
    { path: "client/src/api.ts", text: "export const api = {};\n" },
  ];
  const [broken] = await checkRules([], [], {}, [
    { text: "No console.log", kind: "static-forbids", pattern: "console.log" },
  ], {}, sink, undefined, { sourceFiles: sources });
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /client\/src\/views\/Feed\.vue:97/);
  assert.match(broken.detail, /scanned 2 source files/);
  assert.deepEqual(broken.locations, [
    { file: "client/src/views/Feed.vue", line: 97, column: 0, snippet: "console.log();" },
  ]);
  assert.equal(broken.locationCount, 1);

  const [held] = await checkRules([], [], {}, [
    { text: "No debugger", kind: "static-forbids", pattern: "debugger" },
    { text: "Api exists", kind: "static-contains", pattern: "export const api" },
    { text: "Missing marker", kind: "static-contains", pattern: "not-there" },
  ], {}, sink, undefined, { sourceFiles: sources });
  assert.equal(held.ok, true);
  assert.match(held.detail, /no "debugger" in 2 source files/);
});

test("project static contains reports where the text was found", async () => {
  const results = await checkRules([], [], {}, [
    { text: "Api exists", kind: "static-contains", pattern: "export const api" },
    { text: "Missing marker", kind: "static-contains", pattern: "not-there" },
  ], {}, sink, undefined, {
    sourceFiles: [{ path: "client/src/api.ts", text: "// header\nexport const api = {};\n" }],
  });
  assert.equal(results[0].ok, true);
  assert.match(results[0].detail, /client\/src\/api\.ts:2/);
  assert.equal(results[1].ok, false);
  assert.match(results[1].detail, /not found in 1 source file/);
});

test("broken static rules carry every location for Show buttons", async () => {
  const sources = [
    { path: "server/src/index.ts", text: "boot();\n  console.log(\"a\");\nconsole.log(\"b\");\n" },
    { path: "client/src/views/Feed.vue", text: "<script setup>\nconsole.log();\n</script>\n" },
  ];
  const [broken] = await checkRules([], [], {}, [
    { text: "No console.log", kind: "static-forbids", pattern: "console.log" },
  ], {}, sink, undefined, { sourceFiles: sources });
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.locations, [
    { file: "client/src/views/Feed.vue", line: 2, column: 0, snippet: "console.log();" },
    { file: "server/src/index.ts", line: 2, column: 2, snippet: 'console.log("a");' },
    { file: "server/src/index.ts", line: 3, column: 0, snippet: 'console.log("b");' },
  ]);
  assert.equal(broken.locationCount, 3);
});

test("project rules with nothing to check are unchecked, never held on 0", async () => {
  const results = await checkRules([], [], {}, [
    { text: "No console.log", kind: "static-forbids", pattern: "console.log" },
    { text: "Unset pattern", kind: "static-forbids", pattern: "" },
    { text: "Runs clean", kind: "runtime-no-throw", pattern: "" },
  ], {}, sink, undefined, { sourceFiles: [] });
  assert.deepEqual(results.map((result) => result.ok), [null, null, null]);
  assert.match(results[0].detail, /no project source files/);
  assert.match(results[1].detail, /Set the exact text/);
  assert.match(results[2].detail, /no runnable blocks/);
});

test("rule source paths cover code files and skip build, deps, secrets", () => {
  for (const path of ["src/Feed.vue", "src/api.ts", "main.py", "server/main.go", "src/app.css", "Dockerfile"]) {
    assert.equal(isRuleSourcePath(path), true, path);
  }
  for (const path of ["node_modules/pkg/index.js", "dist/app.js", ".codecelot/project.json", ".env", "src/app.min.js", "README.md"]) {
    assert.equal(isRuleSourcePath(path), false, path);
  }
});

test("disabled rules are skipped and labelled, project and block", async () => {
  const files = [{ path: "main.js", text: "function load() { console.log(1); }\n" }];
  const blocks = [{ file: "main.js", blocks: parseBlocks(files[0].text, "main.js") }];
  const results = await checkRules(files, blocks, {
    "main.js::load": [{ text: "No log in load", kind: "static-forbids", pattern: "console.log", enabled: false }],
  }, [
    { text: "No console.log", kind: "static-forbids", pattern: "console.log", enabled: false },
    { text: "Old rule without switch", kind: "static-forbids", pattern: "debugger" },
  ], {}, sink, undefined, { sourceFiles: files });
  assert.equal(results[0].ok, null);
  assert.equal(results[0].label, "disabled");
  assert.match(results[0].detail, /skipped: rule is off/);
  assert.equal(results[1].label, "disabled");
  assert.equal(results[2].ok, true, "absent enabled means on");
});

// Proof step 3: TS/Vue pure functions check through the agent
// adapter executor; impure/unavailable is not checked, never held.
function pureBlock(name, inputs) {
  return {
    id: name, name, kind: "function", startLine: 1, endLine: 1,
    startOffset: 0, endOffset: 10, code: "", inputs, outputs: ["result"],
    exported: true, members: [], memberBlocks: [], source: "", calls: [],
  };
}

test("TS contract-generated runs through the pure executor and shrinks", async () => {
  const batches = [];
  const pureExecutor = async (file, block, inputs) => {
    batches.push(inputs.length);
    return {
      available: true,
      results: inputs.map((input) => ({
        ok: true,
        output: (typeof input === "object" ? input.score : input) > 100 ? 101 : (typeof input === "object" ? input.score : input),
      })),
    };
  };
  const [result] = await checkRules([], [{
    file: "src/score.ts",
    blocks: [pureBlock("clampScore", ["score"])],
  }], {
    "src/score.ts::clampScore": [{
      text: "score stays in range", kind: "contract-generated", pattern: "",
      pre: "score >= 0", post: "result >= 0 && result <= 100",
      domain: '{"score":{"min":0,"max":500}}', seed: 3, cases: 50,
    }],
  }, [], {}, sink, undefined, { pureExecutor });
  assert.equal(result.ok, false);
  assert.equal(result.label, "generated cases");
  assert.equal(result.evidence.counterexample.score, 101);
  assert.ok(batches[0] > 1, "generated cases batch into one adapter request");
});

test("Vue contract-bounded holds exhaustively through the pure executor", async () => {
  const pureExecutor = async (file, block, inputs) => ({
    available: true,
    results: inputs.map((input) => ({ ok: true, output: Math.max(1, (typeof input === "object" ? input.page : input) + 1) })),
  });
  const [result] = await checkRules([], [{
    file: "src/views/Feed.vue",
    blocks: [pureBlock("nextPage", ["page"])],
  }], {
    "src/views/Feed.vue::nextPage": [{
      text: "page result is never below 1", kind: "contract-bounded", pattern: "",
      post: "result >= 1", domain: '{"page":{"min":0,"max":5}}',
    }],
  }, [], {}, sink, undefined, { pureExecutor });
  assert.equal(result.ok, true);
  assert.equal(result.label, "bounded exhaustive");
  assert.match(result.detail, /pure TS\/Vue adapter/);
});

test("proof drift guard compares the model with a TS block", async () => {
  const pureExecutor = async (file, block, inputs) => ({
    available: true,
    results: inputs.map((input) => ({ ok: true, output: Math.min(100, Math.max(0, typeof input === "object" ? input.score : input)) })),
  });
  const proofChecker = async () => ({ status: "unsat" });
  const [result] = await checkRules([], [{
    file: "src/score.ts",
    blocks: [pureBlock("clampScore", ["score"])],
  }], {
    "src/score.ts::clampScore": [{
      text: "clamped", kind: "contract-proof", pattern: "",
      post: "result >= 0 && result <= 100",
      domain: '{"score":{"min":-10,"max":500}}',
      model: "result == min(100, max(0, score))", cases: 20,
    }],
  }, [], {}, sink, proofChecker, { pureExecutor });
  assert.equal(result.ok, true);
  assert.match(result.label, /proof checked \(model\)/);
  assert.equal(result.evidence.drift.status, "held");
});

test("impure TS block is not checked with the adapter reason", async () => {
  const pureExecutor = async () => ({
    available: false,
    reason: 'the block calls api.get() on an import from "./api"; the pure adapter does not load imports',
    results: [],
  });
  const [result] = await checkRules([], [{
    file: "src/feed.ts",
    blocks: [pureBlock("loadPage", ["page"])],
  }], {
    "src/feed.ts::loadPage": [{
      text: "page result is never below 1", kind: "contract-generated", pattern: "",
      post: "result >= 1", domain: '{"page":{"min":0,"max":5}}', cases: 10,
    }],
  }, [], {}, sink, undefined, { pureExecutor });
  assert.equal(result.ok, null);
  assert.equal(result.label, "not checked yet");
  assert.match(result.detail, /does not load imports/);
});

test("TS block without the agent container is not checked, with the start hint", async () => {
  const [result] = await checkRules([], [{
    file: "src/score.ts",
    blocks: [pureBlock("clampScore", ["score"])],
  }], {
    "src/score.ts::clampScore": [{
      text: "clamped", kind: "contract-bounded", pattern: "",
      post: "result <= 100", domain: '{"score":{"min":0,"max":5}}',
    }],
  }, [], {}, sink);
  assert.equal(result.ok, null);
  assert.match(result.detail, /agent container/);
});

test("project contract rule only matches blocks with the domain inputs", async () => {
  const called = [];
  const pureExecutor = async (file, block, inputs) => {
    called.push(block.name);
    return {
      available: true,
      results: inputs.map((input) => ({
        ok: true,
        output: Math.max(1, typeof input === "object"
          ? input.page ?? input.input ?? input.user
          : input),
      })),
    };
  };
  const blocksByFile = [{
    file: "src/views/Feed.vue",
    blocks: [
      pureBlock("nextPage", ["page"]),
      pureBlock("formatDate", ["date"]),
      pureBlock("publicUser", ["user"]),
      pureBlock("genericInput", ["input"]),
      pureBlock("genericData", ["data"]),
      pureBlock("genericOptions", ["options"]),
      pureBlock("genericProps", ["props"]),
    ],
  }];
  const [held] = await checkRules([], blocksByFile, {}, [{
    text: "page result is never below 1", kind: "contract-generated", pattern: "",
    post: "result >= 1", domain: '{"page":{"min":0,"max":5}}', cases: 10,
    savedCounterexamples: [{ user: 0 }, { page: 0, user: 0 }, { page: 0 }],
  }], {}, sink, undefined, { pureExecutor, sourceFiles: [] });
  assert.equal(held.ok, true);
  assert.match(held.detail, /held on 1 block/);
  assert.deepEqual(called, ["nextPage"], "page domain never substitutes onto user or generic inputs");
  assert.deepEqual(held.evidence.savedCounterexamples, [{ page: 0 }]);
  assert.equal(held.evidence.clearedSavedCounterexamples, 2);
  assert.equal(held.evidence.replayedSavedCounterexamples, 1);

  called.length = 0;
  const [unmatched] = await checkRules([], blocksByFile, {}, [{
    text: "score clamped", kind: "contract-generated", pattern: "",
    post: "result <= 100", domain: '{"score":{"min":0,"max":5}}', cases: 10,
    savedCounterexamples: [{ user: 0 }],
  }], {}, sink, undefined, { pureExecutor, sourceFiles: [] });
  assert.equal(unmatched.ok, null);
  assert.match(unmatched.detail, /no runnable or pure TS\/Vue block takes exactly/);
  assert.match(unmatched.detail, /score/);
  assert.deepEqual(called, []);
  assert.deepEqual(unmatched.evidence.savedCounterexamples, []);
  assert.equal(unmatched.evidence.clearedSavedCounterexamples, 1);

  // Generic and user parameters do match when the domain names them.
  for (const name of ["input", "user"]) {
    called.length = 0;
    const [exact] = await checkRules([], blocksByFile, {}, [{
      text: `${name} result is never below 1`, kind: "contract-generated", pattern: "",
      post: "result >= 1", domain: JSON.stringify({ [name]: { min: 0, max: 5 } }), cases: 5,
    }], {}, sink, undefined, { pureExecutor, sourceFiles: [] });
    assert.equal(exact.ok, true, name);
    assert.deepEqual(called, [name === "input" ? "genericInput" : "publicUser"]);
  }
});

test("block contract domain names are never substituted onto other inputs", async () => {
  let calls = 0;
  const pureExecutor = async () => {
    calls += 1;
    return { available: true, results: [{ ok: true, output: 0 }] };
  };
  const [result] = await checkRules([], [{
    file: "server/src/db.ts",
    blocks: [pureBlock("publicUser", ["user"])],
  }], {
    "server/src/db.ts::publicUser": [{
      text: "page result is never below 1", kind: "contract-generated", pattern: "",
      post: "result >= 1", domain: '{"page":{"min":0,"max":200}}', cases: 10,
      savedCounterexamples: [{ user: 0 }],
    }],
  }, [], {}, sink, undefined, { pureExecutor });
  assert.equal(result.ok, null);
  assert.match(result.detail, /Domain names page, but publicUser takes user/);
  assert.match(result.detail, /never substituted/);
  assert.equal(calls, 0);
  assert.deepEqual(result.evidence.savedCounterexamples, []);
  assert.equal(result.evidence.clearedSavedCounterexamples, 1);
});


// Poorly defined rules do not run: no executor call, not checked,
// stale saved counterexample cleared, plain fixes in the detail.
test("project rule definition errors block checking without running it", async () => {
  let calls = 0;
  const pureExecutor = async () => { calls += 1; return { available: true, results: [] }; };
  const [result] = await checkRules([], [{
    file: "server/src/db.ts",
    blocks: [pureBlock("publicUser", ["user"])],
  }], {}, [{
    text: "The page result is never below 1.", kind: "contract-generated",
    pre: "score >= 0", post: "result >= 1", invariant: "balance >= 0",
    domain: "{}", model: "result == min(100, max(0, score))",
    cases: 100, seed: 1, savedCounterexamples: [{ user: 0 }],
  }], {}, sink, undefined, { pureExecutor, sourceFiles: [] });
  assert.equal(calls, 0);
  assert.equal(result.ok, null);
  assert.match(result.detail, /rule definition needs fixing/);
  assert.match(result.detail, /Rename score to page/);
  assert.match(result.detail, /stale saved counterexample cleared/);
  assert.ok(result.validationIssues.some((issue) => issue.severity === "error"));
  assert.deepEqual(result.evidence.savedCounterexamples, []);
});

// A model/post mismatch is a warning: checking still runs and shows
// the counterexample instead of hiding behind the definition.
test("warning-only rule still checks and carries the warning", async () => {
  const pureExecutor = async (file, block, inputs) => ({
    available: true,
    results: inputs.map((input) => ({ ok: true, output: typeof input === "object" ? input.page : input })),
  });
  const [result] = await checkRules([], [{
    file: "src/feed.ts",
    blocks: [pureBlock("loadPage", ["page"])],
  }], {
    "src/feed.ts::loadPage": [{
      text: "The page result is never below 1.", kind: "contract-generated",
      post: "result >= 1", domain: '{"page":{"min":0,"max":200}}',
      model: "result == min(100, max(0, page))", cases: 100, seed: 1,
    }],
  }, [], {}, sink, undefined, { pureExecutor });
  assert.equal(result.ok, false);
  assert.match(result.detail, /definition warning: model: Model can return 0\.\.100, but the promise requires result >= 1/);
  assert.ok(result.validationIssues.some((issue) => issue.severity === "warning"));
});

test("project proof rule code-proves exact-input blocks, sat is broken", async () => {
  const files = [{ path: "score.js", text: "export function clampScore(score) { return Math.min(100, Math.max(0, score)); }\n" }];
  const blocks = [{ file: "score.js", blocks: parseBlocks(files[0].text, "score.js") }];
  const rule = {
    text: "clamped", kind: "contract-proof", pattern: "",
    post: "result >= 0 && result <= 100",
    domain: '{"score":{"min":-10,"max":500}}',
  };
  const [held] = await checkRules(files, blocks, {}, [rule], {}, sink,
    async () => ({ status: "unsat" }), { sourceFiles: files });
  assert.equal(held.ok, true);
  assert.equal(held.label, "proof checked (code subset)");
  assert.match(held.detail, /clampScore/);
  const [broken] = await checkRules(files, blocks, {}, [rule], {}, sink,
    async () => ({ status: "sat", model: "score = 101" }), { sourceFiles: files });
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /counterexample in the code body/);
  assert.equal(broken.locations[0].file, "score.js");
  // No solver: translated but not checked, never a pass.
  const [unchecked] = await checkRules(files, blocks, {}, [rule], {}, sink,
    undefined, { sourceFiles: files });
  assert.equal(unchecked.ok, null);
  assert.match(unchecked.detail, /no solver is connected/);
});

test("unsupported body without a model is not checked with the reason", async () => {
  const files = [{ path: "score.js", text: "export function total(score) { let sum = 0; for (let i = 0; i < score; i++) sum += i; return sum; }\n" }];
  const blocks = [{ file: "score.js", blocks: parseBlocks(files[0].text, "score.js") }];
  const [result] = await checkRules(files, blocks, {
    "score.js::total": [{
      text: "total is never negative", kind: "contract-proof", pattern: "",
      post: "result >= 0", domain: '{"score":{"min":0,"max":10}}',
    }],
  }, [], {}, sink, async () => ({ status: "unsat" }), { sourceFiles: files });
  assert.equal(result.ok, null);
  assert.equal(result.label, "not checked yet");
  assert.match(result.detail, /code-body proof does not cover|finding a simple pure/);
  assert.match(result.detail, /state a result model/);
});

test("language-scoped static rule only scans matching files", async () => {
  const sourceFiles = [
    { path: "main.go", text: "package main\nfunc main() { println(\"x\") }\n" },
    { path: "app.js", text: "console.log(1);\n" },
  ];
  const [goRule, jsRule, pyRule] = await checkRules([], [], {}, [
    { text: "No console.log in Go", kind: "static-forbids", pattern: "console.log", language: "go" },
    { text: "No console.log in JS", kind: "static-forbids", pattern: "console.log", language: "javascript" },
    { text: "No console.log in Python", kind: "static-forbids", pattern: "console.log", language: "python" },
  ], {}, sink, undefined, { sourceFiles });
  assert.equal(goRule.ok, true, "Go files have no console.log; JS file is out of scope");
  assert.equal(jsRule.ok, false);
  assert.equal(jsRule.locations[0].file, "app.js");
  assert.equal(pyRule.ok, null, "no Python files: not checked, never held");
  assert.match(pyRule.detail, /no Python source files/);
});

// Performance depth: measured runs count nested block calls, not only
// the top-level call Codecelot makes.
test("measured registry counts nested and recursive calls", async () => {
  const { PerformanceCollector } = await import("./performance.ts");
  const files = [{
    path: "main.js",
    text: [
      "export function helper(value) { return value + 1; }",
      "export const twice = (value) => helper(value) + helper(value);",
      "export function countdown(value) { return value <= 0 ? 0 : countdown(value - 1) + 1; }",
      "export class Cat { constructor(name) { this.name = name; } }",
      "export function makeCat(name) { return new Cat(name); }",
    ].join("\n") + "\n",
  }];
  const collector = new PerformanceCollector();
  const registry = loadRegistry(files, sink, collector);
  const result = await callBlock(registry, "twice", 1, "main.js");
  assert.equal(result.ok, true);
  assert.equal(result.output, 4);
  assert.equal((await callBlock(registry, "countdown", 3, "main.js")).output, 3);
  const cat = await callBlock(registry, "makeCat", { name: "lady" }, "main.js");
  assert.equal(cat.ok, true);
  assert.equal(cat.output.name, "lady");
  const { blocks } = collector.snapshot();
  assert.equal(blocks["main.js::helper"].calls, 2);
  assert.equal(blocks["main.js::twice"].calls, 1);
  assert.equal(blocks["main.js::countdown"].calls, 4);
  assert.equal(blocks["main.js::Cat"].calls, 1);
  assert.equal(blocks["main.js::makeCat"].calls, 1);
});

test("measured graph run counts sibling calls in Vue preview registry", async () => {
  const { PerformanceCollector } = await import("./performance.ts");
  const text = [
    "<template><div /></template>",
    "<script setup>",
    "function helper(value) { return value + 1; }",
    "function total(value) { return helper(value) + helper(value); }",
    "</script>",
  ].join("\n");
  const files = [{ path: "Feed.vue", text }];
  const blocks = parseBlocks(text, "Feed.vue");
  const collector = new PerformanceCollector();
  const results = await runGraph(files, "Feed.vue", blocks, { value: 1 }, sink, {}, collector);
  assert.ok(results.some((result) => result.blockName === "total" && result.ok));
  const { blocks: measured } = collector.snapshot();
  assert.ok(measured["Feed.vue::helper"].calls >= 2, JSON.stringify(measured));
  assert.ok(measured["Feed.vue::total"].calls >= 1);
});

test("checkRules: static project rule does not load Node top-level code", async () => {
  const files = [{
    path: "main.js",
    text: "const http = require('node:http');\nconst path = require('node:path');\nconst css = '@media (prefers-color-scheme: dark) {}';\nhttp.createServer(() => {}).listen(3000);\n",
  }];
  const results = await checkRules(
    files, [{ file: "main.js", blocks: parseBlocks(files[0].text) }], {},
    [{ text: "dark mode media query present", kind: "static-contains", pattern: "prefers-color-scheme: dark" }],
    {}, sink, undefined, { sourceFiles: files },
  );
  assert.equal(results[0].ok, true);
});

test("P1-5 clamp trio: exact model breaks buggy, range alone holds, mismatch not checked", async () => {
  const source = [
    "export function clampGood(value) { if (value < 0) return 0; if (value > 100) return 100; return value; }",
    "export function clampBuggy(value) { if (value < 0) return 0; if (value > 100) return 99; return value; }",
    "export function clampUnsupported(values) { let t = 0; for (const v of values) t += v; return t; }",
  ].join("\n");
  const files = [{ path: "main.js", text: source }];
  const blocks = [{ file: "main.js", blocks: parseBlocks(source) }];
  const exact = { text: "Clamp result is exact.", kind: "contract-generated",
    post: "result >= 0 && result <= 100", domain: '{"value":{"min":-200,"max":300}}',
    model: "result == min(100, max(0, value))", cases: 100, seed: 1, enabled: true };
  const [broken] = await checkRules(files, blocks, {}, [exact], null, sink);
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /clampBuggy/);
  const rangeOnly = { ...exact, text: "Every function must return a number between 0 and 100.", model: "" };
  const [held] = await checkRules(files, blocks, {}, [rangeOnly], null, sink);
  assert.equal(held.ok, true); // 99 is inside 0..100; range alone cannot catch it
  const mismatch = { ...exact, pre: "score >= 0", model: "result == min(100, max(0, score))" };
  const [unchecked] = await checkRules(files, blocks, {}, [mismatch], null, sink);
  assert.equal(unchecked.ok, null);
  assert.equal(unchecked.label, "not checked yet");
});

test("ESM Node server file: pure blocks run, Node calls say not probed", async () => {
  const text = [
    "import { createServer } from 'node:http';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "import { resolve, dirname } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "const dataFile = resolve(dirname(fileURLToPath(import.meta.url)), 'data.json');",
    "function validateTitle(input) { return { title: input.title.trim() }; }",
    "function loadTodos() { return JSON.parse(readFileSync(dataFile, 'utf8')); }",
    "function saveTodos(todos) { writeFileSync(dataFile, JSON.stringify(todos)); return todos.length; }",
    "const server = createServer((req, res) => res.end('ok'));",
    "server.listen(3000);",
  ].join("\n");
  const files = [{ path: "esm-server-probe.js", text }];
  const lines = [];
  const collect = (line) => lines.push(line);
  // No "resolve is not defined": path math is real under the probe root.
  const registry = loadRegistry(files, collect);
  assert.equal(registry.dataFile, "/browser-probe/data.json");
  assert.equal(registry.server.listening, false);
  // The honest note shows once, however often the registry reloads.
  loadRegistry(files, collect);
  assert.equal(lines.filter((line) => line.startsWith("Browser probe:")).length, 1);
  assert.match(lines[0], /no server was started/);
  assert.equal(browserProbeNotes(files).length, 1);

  const results = await runGraph(files, files[0].path, parseBlocks(text), { title: " milk ", todos: [] }, collect);
  const byName = Object.fromEntries(results.map((result) => [result.blockName, result]));
  assert.equal(byName.validateTitle.ok, true);
  assert.deepEqual(byName.validateTitle.output, { title: "milk" });
  // File blocks skip honestly, never with invented data or a save.
  assert.equal(byName.loadTodos.ok, true);
  assert.match(byName.loadTodos.skipped, /node:fs readFileSync is not probed in the browser/);
  assert.doesNotMatch(byName.loadTodos.skipped, /is not defined/);
  assert.equal(byName.saveTodos.ok, true);
  assert.match(byName.saveTodos.skipped, /node:fs writeFileSync is not probed/);
});

test("top-level Node file read: graph probes block by block, pure still runs", async () => {
  const text = [
    "import { readFileSync } from 'node:fs';",
    "import { resolve } from 'node:path';",
    "const todos = JSON.parse(readFileSync(resolve(process.cwd(), 'data.json'), 'utf8'));",
    "function countTodos(input) { return input.todos.length; }",
  ].join("\n");
  const files = [{ path: "esm-top-level-read.js", text }];
  const lines = [];
  const results = await runGraph(
    files, files[0].path, parseBlocks(text), { todos: [1, 2] }, (line) => lines.push(line),
  );
  const byName = Object.fromEntries(results.map((result) => [result.blockName, result]));
  assert.equal(byName.countTodos.ok, true);
  assert.equal(byName.countTodos.output, 2);
  assert.equal(byName.todos.ok, true);
  assert.match(byName.todos.skipped, /not probed in the browser/);
  assert.ok(lines.some((line) => line.includes("probing esm-top-level-read.js block by block")));
});

test("package server wiring loads inert; package call in a block is not probed", async () => {
  const text = [
    "import express from 'express';",
    "const app = express();",
    "app.use(express.json());",
    "app.get('/todos', (req, res) => res.json([]));",
    "function validateTitle(input) { return input.title.trim(); }",
    "function startAgain() { return app.listen(3001); }",
    "app.listen(3000);",
  ].join("\n");
  const files = [{ path: "express-probe.js", text }];
  const results = await runGraph(files, files[0].path, parseBlocks(text), { title: " x " }, sink);
  const byName = Object.fromEntries(results.map((result) => [result.blockName, result]));
  assert.equal(byName.validateTitle.ok, true);
  assert.equal(byName.startAgain.ok, true);
  assert.match(byName.startAgain.skipped, /not probed in the browser/);
});

test("preview registry labels Node imports instead of mocking them", async () => {
  const text = [
    "import { readFileSync } from 'node:fs';",
    "import { resolve } from 'node:path';",
    "function dataPath() { return resolve('data.json'); }",
    "function loadTodos() { return readFileSync(dataPath(), 'utf8'); }",
  ].join("\n");
  const files = [{ path: "preview-node-probe.js", text }];
  const blocks = parseBlocks(text);
  const { registry, specs } = loadPreviewRegistry(files, files[0].path, blocks, blocks, {}, sink);
  assert.match(specs.find((spec) => spec.name === "resolve").description, /computed for real/);
  assert.match(specs.find((spec) => spec.name === "readFileSync").description, /not probed/);
  assert.equal((await callBlock(registry, "dataPath", {})).output, "/browser-probe/data.json");
  const loaded = await callBlock(registry, "loadTodos", {});
  assert.equal(loaded.ok, false);
  assert.match(loaded.error, /node:fs readFileSync is not probed/);
});

test("browser shape still probes exactly as before, with no probe note", async () => {
  const text = [
    "const palette = ['red', 'blue'];",
    "function pickColor(input) { return palette[input.index % palette.length]; }",
    "function labelColor(input) { return `color: ${pickColor(input)}`; }",
  ].join("\n");
  const files = [{ path: "palette-probe.js", text }];
  const lines = [];
  const results = await runGraph(
    files, files[0].path, parseBlocks(text), { index: 3 }, (line) => lines.push(line),
  );
  assert.ok(results.every((result) => result.ok));
  assert.equal(results.find((result) => result.blockName === "labelColor").output, "color: blue");
  assert.deepEqual(browserProbeNotes(files), []);
  assert.ok(!lines.some((line) => line.startsWith("Browser probe:")));
});

test("registry loads dependencies first: no false TodoStore TDZ", () => {
  const files = [
    { path: "main.js", text: "import { TodoStore } from './src/store.js';\nimport { createServer } from './src/server.js';\nconst store = new TodoStore();\nconst server = createServer(store);" },
    { path: "src/server.js", text: "import { TodoStore } from './store.js';\nexport function createServer(store) { return store instanceof TodoStore; }" },
    { path: "src/store.js", text: "export class TodoStore { list() { return []; } }" },
  ];
  const registry = loadRegistry(files, sink);
  assert.equal(typeof registry.TodoStore, "function");
  assert.equal(registry.server, true);
});
