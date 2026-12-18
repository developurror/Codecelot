import assert from "node:assert/strict";
import test from "node:test";
import {
  chainJobResult,
  diffLineKind,
  diffLines,
  firstChainValues,
  jsonSafeValue,
  permissionRows,
  ruleJobResult,
  testJobResult,
  testMatchesJob,
  withPermission,
} from "./agentTools.ts";

const permissionsData = {
  permissions: { read: "allow", write: "ask", destructive: "deny" },
  classes: [
    { id: "read", label: "Read", description: "Look at files", mode: "deny" },
    { id: "write", label: "Write", description: "Edit files", mode: "allow" },
    { id: "runProject", label: "Run project", description: "Start apps", mode: "allow" },
    { id: "destructive", label: "Destructive", description: "Delete things", mode: "ask" },
  ],
};

test("permission rows prefer saved modes, then class modes", () => {
  const rows = permissionRows(permissionsData);
  assert.deepEqual(rows.map((row) => [row.id, row.mode]), [
    ["read", "allow"],
    ["write", "ask"],
    ["runProject", "allow"],
    ["destructive", "deny"],
  ]);
  assert.deepEqual(permissionRows(null), []);
});

test("withPermission changes one class and keeps the rest", () => {
  assert.deepEqual(withPermission(permissionsData, "write", "deny"), {
    read: "allow",
    write: "deny",
    runProject: "allow",
    destructive: "deny",
  });
});

test("diff lines classify add, remove, context, and meta", () => {
  assert.equal(diffLineKind("+++ b/main.js"), "meta");
  assert.equal(diffLineKind("--- a/main.js"), "meta");
  assert.equal(diffLineKind("@@ -1,2 +1,2 @@"), "meta");
  assert.equal(diffLineKind("diff --git a/main.js b/main.js"), "meta");
  assert.equal(diffLineKind("+const cat = 1;"), "add");
  assert.equal(diffLineKind("-const cat = 0;"), "remove");
  assert.equal(diffLineKind(" const dog = 2;"), "context");
  const capped = diffLines("+a\n+b\n+c\n", 2);
  assert.deepEqual(capped.lines.map((line) => line.text), ["+a", "+b"]);
  assert.equal(capped.hidden, 1);
});

test("jsonSafeValue caps and names what JSON cannot carry", () => {
  const value = { name: "cat", run: () => 1, missing: undefined, big: 10n };
  value.self = value;
  assert.deepEqual(jsonSafeValue(value), {
    name: "cat",
    run: "[function]",
    missing: null,
    big: "10",
    self: "[circular]",
  });
  assert.match(jsonSafeValue("x".repeat(3000)), /… \(3000 chars\)$/);
});

test("test job result counts, names failures, and lights blocks", () => {
  const result = testJobResult([
    { ok: true, error: "", test: { file: "main.test.js", blockName: "Cat", description: "meows" } },
    { ok: false, error: "expected mew", test: { file: "main.test.js", blockName: "Cat", description: "mews" } },
  ], (name) => (name === "Cat" ? "main.js" : undefined));
  assert.equal(result.summary, "1/2 tests passed");
  assert.deepEqual(result.data.failures, [
    { file: "main.test.js", block: "Cat", title: "mews", error: "expected mew" },
  ]);
  assert.deepEqual(result.blocks, [{ file: "main.js", name: "Cat" }]);
  assert.deepEqual(result.files, ["main.test.js"]);
});

test("rule job result counts unchecked apart from passed", () => {
  const result = ruleJobResult([
    { ok: true, scope: "Cat", rule: { text: "meows" }, detail: "held" },
    { ok: false, scope: "Dog", rule: { text: "barks" }, detail: "broken by Dog",
      locations: [{ file: "main.js", line: 3, column: 2, snippet: "console.log(1);" }],
      locationCount: 1 },
    { ok: null, scope: "project", rule: { text: "tidy" }, detail: "not checked" },
    { ok: null, scope: "project", rule: { text: "paused" }, label: "disabled", detail: "skipped: rule is off" },
  ], (scope) => (scope === "project" ? undefined : "main.js"));
  assert.equal(result.summary, "1/4 rules held, 1 broken, 1 unchecked, 1 skipped (disabled)");
  assert.equal(result.data.unchecked, 1);
  assert.equal(result.data.disabled, 1);
  assert.deepEqual(result.data.failures, [
    { file: "main.js", block: "Dog", rule: "barks", error: "broken by Dog",
      locations: [{ file: "main.js", line: 3, column: 2, snippet: "console.log(1);" }],
      locationCount: 1 },
  ]);
  assert.deepEqual(result.data.results[1].locations, [
    { file: "main.js", line: 3, column: 2, snippet: "console.log(1);" },
  ]);
});

test("chain job result caps output and names the stopped step", () => {
  const result = chainJobResult([
    { file: "main.js", name: "loadFeed", ok: true, output: { posts: [1, 2] }, error: "", durationMs: 1.26 },
    { file: "main.js", name: "renderFeed", ok: false, output: undefined, error: "boom", durationMs: 0.5 },
  ], 3);
  assert.equal(result.summary, "Chain stopped at renderFeed: boom (1/3 steps passed)");
  assert.deepEqual(result.data.steps[0].output, { posts: [1, 2] });
  assert.equal(result.data.steps[0].durationMs, 1.3);
  assert.equal(result.data.steps[1].output, null);
});

test("test filter matches source file and block title", () => {
  const testCase = { file: "src/main.test.js", blockName: "", description: "Cat meows" };
  assert.equal(testMatchesJob(testCase, { file: "src/main.js" }), true);
  assert.equal(testMatchesJob(testCase, { file: "src/main.test.js", block: "Cat" }), true);
  assert.equal(testMatchesJob(testCase, { file: "src/other.js" }), false);
  assert.equal(testMatchesJob(testCase, { block: "Dog" }), false);
  assert.equal(testMatchesJob(testCase, {}), true);
});

test("first chain values map by name, whole input for one parameter", () => {
  assert.deepEqual(firstChainValues(["title", "todos"], { title: "x", extra: 1 }), { title: "x" });
  assert.deepEqual(firstChainValues(["input"], { title: "x" }), { input: { title: "x" } });
  assert.deepEqual(firstChainValues(["input"], { input: 3 }), { input: 3 });
  assert.deepEqual(firstChainValues(["title"], {}), {});
});


test("ruleJobResult exposes invalid definitions with fixes", () => {
  const out = ruleJobResult([{ scope: "project",
    rule: { text: "The page result is never below 1.", kind: "contract-generated" },
    ok: null, label: "not checked yet", detail: "definition needs fixing",
    validationIssues: [{ severity: "error", field: "domain",
      message: "Domain is empty.", suggestion: "Add page to the domain." }] }], () => undefined);
  assert.equal(out.data.unchecked, 1);
  assert.equal(out.data.invalid.length, 1);
  assert.equal(out.data.invalid[0].validationIssues[0].field, "domain");
  assert.equal(out.data.results[0].validationIssues[0].severity, "error");
  assert.match(out.summary, /1 invalid definition/);
});

test("chain job result carries debugger snapshots, hits, watches, evaluations", () => {
  const result = chainJobResult([
    {
      file: "main.js", name: "loadFeed", ok: true, input: { page: 1 },
      output: { posts: [1] }, error: "", durationMs: 1,
      snapshot: { phase: "after", blockName: "loadFeed" },
      callPath: [{ label: "loadFeed" }],
      breakpointHits: [{ file: "main.js", block: "loadFeed", message: "hit" }],
      logpoints: [{ message: "[loadFeed] page=1" }],
      watches: [{ expression: "length(result.posts)", value: 1 }],
    },
  ], 1, {
    snapshots: [{ phase: "after" }],
    evaluations: [{ expression: "length(result.posts)", ok: true, value: 1, error: "" }],
    breakpointHits: [{ message: "hit" }],
    note: "Agent run: hits recorded, execution continued.",
  });
  assert.equal(result.data.steps[0].snapshot.phase, "after");
  assert.equal(result.data.steps[0].watches[0].value, 1);
  assert.equal(result.data.evaluations[0].value, 1);
  assert.match(result.data.debuggerNote, /continued/);
});
