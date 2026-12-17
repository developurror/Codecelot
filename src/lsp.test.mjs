// Screen-side LSP helpers, tested through the TypeScript compiler the
// same way other src modules are: transpile in memory, import, assert.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = await readFile(path.join(here, "lsp.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const lsp = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

test("positions round-trip, including past the end", () => {
  const text = "one\ntwo three\nfour";
  assert.deepEqual(lsp.offsetToPosition(text, 8), { line: 1, character: 4 });
  assert.equal(lsp.positionToOffset(text, 1, 4), 8);
  assert.equal(lsp.positionToOffset(text, 99, 99), text.length);
  assert.deepEqual(lsp.offsetToPosition(text, 9999), { line: 2, character: 4 });
});

test("completion filter and apply replace the typed fragment", () => {
  const items = [
    { label: "name", filterText: "name", insertText: "name", editRange: null },
    { label: "namespace", filterText: "namespace", insertText: "namespace", editRange: null },
    { label: "push", filterText: "push", insertText: "push()", editRange: null },
  ];
  assert.deepEqual(
    lsp.filterCompletionItems(items, "na").map((item) => item.label),
    ["name", "namespace"],
  );
  const text = "user.na";
  const applied = lsp.applyCompletion(text, text.length, items[0]);
  assert.equal(applied.text, "user.name");
  assert.equal(applied.caret, "user.name".length);
});

test("server edit range wins when present", () => {
  const text = "const x = user.na";
  const item = {
    label: "name", filterText: "name", insertText: "name",
    editRange: { startLine: 0, startCharacter: 15, endLine: 0, endCharacter: 17 },
  };
  assert.equal(lsp.applyCompletion(text, text.length, item).text, "const x = user.name");
});

test("diagnostics land on the smallest containing block", () => {
  const blocks = [
    { id: "feed", name: "Feed", startLine: 84, endLine: 220 },
    { id: "load", name: "loadFeed", startLine: 100, endLine: 130 },
    { id: "auth", name: "auth", startLine: 86, endLine: 86 },
  ];
  const diagnostics = [
    { line: 113, character: 2, endLine: 113, endCharacter: 9, severity: 1, message: "potato", source: "ts", code: "2322" },
    { line: 85, character: 14, endLine: 85, endCharacter: 22, severity: 1, message: "useAuth", source: "ts", code: "2304" },
    { line: 10, character: 0, endLine: 10, endCharacter: 4, severity: 2, message: "template", source: "vue", code: "" },
  ];
  const byBlock = lsp.diagnosticsByBlock(diagnostics, blocks);
  assert.deepEqual(byBlock.get("load").map((entry) => entry.message), ["potato"]);
  assert.deepEqual(byBlock.get("auth").map((entry) => entry.message), ["useAuth"]);
  assert.equal(byBlock.has("feed"), false); // line 11 is in no block here
  assert.equal(lsp.worstSeverity(diagnostics), 1);
  assert.equal(lsp.diagnosticSeverityLabel(2), "warning");
});

test("hover fences strip, kinds name plainly", () => {
  assert.equal(
    lsp.hoverPlainText("\n```typescript\nconst count: number\n```\n"),
    "const count: number",
  );
  assert.equal(lsp.completionKindLabel(3), "function");
  assert.equal(lsp.lspFileSupported("client/src/views/Feed.vue"), true);
  assert.equal(lsp.lspFileSupported("README.md"), false);
});

test("diagnostics wait for idle or save, completion delays clamp", () => {
  assert.equal(lsp.diagnosticsSyncDelay("idle", true, 2500), 2500);
  assert.equal(lsp.diagnosticsSyncDelay("save", true, 2500), -1);
  assert.equal(lsp.diagnosticsSyncDelay("save", false, 2500), 250);
  assert.equal(lsp.diagnosticsSyncDelay("idle", true, 10), 500);
  assert.equal(lsp.clampLspDelay("nope", 350, 0, 2000), 350);
  assert.equal(lsp.clampLspDelay(99999, 350, 0, 2000), 2000);
});

test("stale completion range replaces typed suffix, not duplicates it", () => {
  const item = {
    label: "value", filterText: "value", insertText: "value",
    editRange: { startLine: 0, startCharacter: 6, endLine: 0, endCharacter: 6 },
  };
  const applied = lsp.applyCompletion("posts.va", "posts.va".length, item);
  assert.equal(applied.text, "posts.value");
});

test("completion popup anchors above the caret line", () => {
  const text = Array.from({ length: 30 }, (_, i) => `line${i}`).join("\n") + "\nposts.";
  const pos = lsp.completionPopupPosition({
    text, caret: text.length, scrollTop: 0, scrollLeft: 0, width: 800, height: 600,
  });
  assert.equal(pos.below, false);
  // Caret line top is 12 + 30 * 20.15; popup bottom sits 6px above it.
  assert.ok(Math.abs(pos.top - (12 + 30 * 20.15 - 6)) < 1);
  assert.ok(pos.left >= 8 && pos.left < 200);
  const top = lsp.completionPopupPosition({
    text: "posts.", caret: 6, scrollTop: 0, scrollLeft: 0, width: 800, height: 600,
  });
  assert.equal(top.below, true);
});
