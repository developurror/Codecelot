// Pure TS/Vue block adapter tests: palette-like functions run,
// imports and side effects are honestly not checked.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { PureBlockRunner } from "./pure-blocks.mjs";

const runner = new PureBlockRunner({
  workspaceRoot: "/tmp",
  projectDirFor: () => process.cwd(),
  childEnv: () => ({}),
});

function run(block, inputs) {
  return runner.handle({ project: "demo", block, inputs });
}

test("TypeScript clamp with helper and constant runs on a batch", async () => {
  const reply = await run({
    file: "client/src/score.ts",
    text: [
      "const MAX_SCORE = 100;",
      "function cap(score: number): number { return Math.min(MAX_SCORE, score); }",
      "export function clampScore(score: number): number {",
      "  return Math.max(0, cap(score));",
      "}",
    ].join("\n"),
    blockName: "clampScore",
    inputs: ["score"],
  }, [{ score: -5 }, { score: 42 }, { score: 150 }]);
  assert.equal(reply.available, true, reply.reason);
  assert.deepEqual(reply.results.map((result) => result.output), [0, 42, 100]);
});

test("Vue script-setup pure function ignores component state it does not use", async () => {
  const reply = await run({
    file: "client/src/views/Feed.vue",
    text: [
      '<script setup lang="ts">',
      'import { ref, computed } from "vue";',
      "const page = ref(1);",
      "const label = computed(() => `page ${page.value}`);",
      "function nextPage(page: number): number { return Math.max(1, page + 1); }",
      "function clampScore(score: number): number { return Math.min(100, Math.max(0, score)); }",
      "</script>",
      "<template><main>{{ label }}</main></template>",
    ].join("\n"),
    blockName: "nextPage",
    inputs: ["page"],
  }, [{ page: 0 }, { page: 2 }]);
  assert.equal(reply.available, true, reply.reason);
  assert.deepEqual(reply.results.map((result) => result.output), [1, 3]);
});

test("type-only imports are fine; value imports are not checked", async () => {
  const typed = await run({
    file: "src/page.ts",
    text: 'import type { Page } from "./types";\nexport function pageNumber(page: Page): number { return Math.max(1, page.number); }',
    blockName: "pageNumber",
    inputs: ["page"],
  }, [{ page: { number: 0 } }]);
  assert.equal(typed.available, true, typed.reason);
  assert.equal(typed.results[0].output, 1);

  const imported = await run({
    file: "src/feed.ts",
    text: 'import { api } from "./api";\nexport function loadPage(page: number) { return api.get(`/feed?page=${page}`); }',
    blockName: "loadPage",
    inputs: ["page"],
  }, [{ page: 1 }]);
  assert.equal(imported.available, false);
  assert.match(imported.reason, /import/);
  assert.match(imported.reason, /api/);
});

test("side effects are refused with the reason named", async () => {
  const cases = [
    ["fetch", "export function load(page: number) { return fetch(`/feed?page=${page}`); }", /fetch/],
    ["show", "export function show(page: number) { console.log(page); return page; }", /console/],
    ["mutateInput", "export function add(items: number[]) { items.push(1); return items; }", /push|mutate/],
    ["sortInput", "export function sorted(items: number[]) { return items.sort(); }", /sort|mutate/],
    ["random", "export function pick(page: number) { return page + Math.random(); }", /random/],
    ["later", "export async function later(page: number) { return page + 1; }", /async/],
  ];
  for (const [blockName, text, reasonPattern] of cases) {
    const reply = await run(
      { file: "src/x.ts", text, blockName, inputs: ["page"] },
      [{ page: 1, items: [2, 1] }],
    );
    assert.equal(reply.available, false, `${blockName} should be unavailable`);
    assert.match(reply.reason, reasonPattern, blockName);
  }
});

test("fresh local copies may mutate; inputs stay untouched", async () => {
  const input = { items: [3, 1, 2] };
  const reply = await run({
    file: "src/sort.ts",
    text: "export function sortedCopy(items: number[]): number[] { const copy = [...items]; copy.sort((a, b) => a - b); return copy; }",
    blockName: "sortedCopy",
    inputs: ["items"],
  }, [input]);
  assert.equal(reply.available, true, reply.reason);
  assert.deepEqual(reply.results[0].output, [1, 2, 3]);
  assert.deepEqual(input.items, [3, 1, 2]);
});

test("static class method runs; instance method needs this and is refused", async () => {
  const text = [
    "export class Score {",
    "  static clamp(score: number): number { return Math.min(100, Math.max(0, score)); }",
    "  label(score: number): string { return `${this.prefix}${score}`; }",
    "  prefix = 'score ';",
    "}",
  ].join("\n");
  const stat = await run(
    { file: "src/score.ts", text, blockName: "Score.clamp", inputs: ["score"] },
    [{ score: 150 }],
  );
  assert.equal(stat.available, true, stat.reason);
  assert.equal(stat.results[0].output, 100);
  const instance = await run(
    { file: "src/score.ts", text, blockName: "Score.label", inputs: ["score"] },
    [{ score: 5 }],
  );
  assert.equal(instance.available, false);
  assert.match(instance.reason, /this|instance/);
});

test("Options API method snippet runs without the component", async () => {
  const reply = await run({
    file: "src/Feed.vue",
    text: "<script>export default { methods: { nextPage(page) { return Math.max(1, page + 1); } } }</script>",
    blockName: "nextPage",
    inputs: ["page"],
    code: "nextPage(page) { return Math.max(1, page + 1); }",
  }, [{ page: 0 }]);
  assert.equal(reply.available, true, reply.reason);
  assert.equal(reply.results[0].output, 1);
});

test("secret files and project escapes are refused", async () => {
  const secret = await run(
    { file: ".env.ts", text: "export function f(x: number) { return x; }", blockName: "f", inputs: ["x"] },
    [{ x: 1 }],
  );
  assert.equal(secret.available, false);
  assert.match(secret.reason, /secret/);
  const escape = await run(
    { file: "../outside.ts", text: "export function f(x: number) { return x; }", blockName: "f", inputs: ["x"] },
    [{ x: 1 }],
  );
  assert.equal(escape.available, false);
  assert.match(escape.reason, /inside the project/);
});

test("a looping block times out per input instead of hanging", async () => {
  const reply = await run(
    { file: "src/loop.ts", text: "export function spin(x: number) { while (true) {} return x; }", blockName: "spin", inputs: ["x"] },
    [{ x: 1 }],
  );
  assert.equal(reply.available, true, reply.reason);
  assert.equal(reply.results[0].ok, false);
  assert.match(reply.results[0].error, /timed out/);
});

test("non-JSON output is a per-input error, not a crash", async () => {
  const reply = await run(
    { file: "src/fn.ts", text: "export function make(x: number) { return () => x; }", blockName: "make", inputs: ["x"] },
    [{ x: 1 }],
  );
  assert.equal(reply.available, true, reply.reason);
  assert.equal(reply.results[0].ok, false);
  assert.match(reply.results[0].error, /JSON/);
});

test("adapter resolves bundled TypeScript from the repo in tests", async () => {
  const reply = await run({
    file: path.join("src", "id.ts"),
    text: "export const identity = (value: number): number => value;",
    blockName: "identity",
    inputs: ["value"],
  }, [{ value: 7 }]);
  assert.equal(reply.available, true, reply.reason);
  assert.match(reply.server, /TypeScript/);
  assert.equal(reply.results[0].output, 7);
});
