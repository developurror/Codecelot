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
  // Completion popup open on dirty text holds diagnostics, so a
  // half-typed directive is not flagged while choosing. Clean text
  // (saved) syncs promptly even with the popup open.
  assert.equal(lsp.diagnosticsSyncDelay("idle", true, 2500, true), -2);
  assert.equal(lsp.diagnosticsSyncDelay("save", true, 2500, true), -2);
  assert.equal(lsp.diagnosticsSyncDelay("idle", false, 2500, true), 250);
  assert.equal(lsp.diagnosticsSyncDelay("idle", true, 2500, false), 2500);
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

test("completion applies additional edits like auto-import", () => {
  const text = "const user = makeUser();\nuser.na";
  const item = {
    label: "name", filterText: "name", insertText: "name", editRange: null,
    additionalEdits: [{
      startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 0,
      newText: "import { makeUser } from './users';\n",
    }],
  };
  const applied = lsp.applyCompletion(text, text.length, item);
  assert.equal(
    applied.text,
    "import { makeUser } from './users';\nconst user = makeUser();\nuser.name",
  );
  assert.equal(applied.caret, applied.text.length);
});

test("text and workspace edits refuse overlap and unsupported ops", () => {
  const edit = (start, end, newText) => ({
    startLine: 0, startCharacter: start, endLine: 0, endCharacter: end, newText,
  });
  assert.equal(lsp.applyTextEdits("const count = 1;", [edit(6, 11, "total")]), "const total = 1;");
  assert.equal(lsp.applyTextEdits("const count = 1;", [edit(6, 11, "a"), edit(8, 10, "b")]), null);
  assert.equal(lsp.applyTextEdits("short", [edit(0, 99, "x")]), null);
  const texts = new Map([["a.ts", "count"], ["b.ts", "count + 1"]]);
  const changed = lsp.applyWorkspaceEdit(texts, {
    files: [
      { path: "a.ts", edits: [edit(0, 5, "total")] },
      { path: "b.ts", edits: [edit(0, 5, "total")] },
    ],
    unsupported: [], editCount: 2,
  });
  assert.deepEqual([...changed.entries()], [["a.ts", "total"], ["b.ts", "total + 1"]]);
  assert.equal(lsp.applyWorkspaceEdit(texts, {
    files: [], unsupported: ["create new.ts"], editCount: 0,
  }), null);
  assert.equal(lsp.applyWorkspaceEdit(texts, {
    files: [{ path: "missing.ts", edits: [edit(0, 1, "x")] }],
    unsupported: [], editCount: 1,
  }), null);
});

test("word at caret and project diagnostics helpers", () => {
  assert.deepEqual(lsp.wordAtCaret("const count = 1;", 8), { word: "count", start: 6, end: 11 });
  assert.equal(lsp.wordAtCaret("a + b", 2).word, "");
  const preview = lsp.definitionPreviewLines("a\nb\nc\nd\ne", 2, 1, 1);
  assert.deepEqual(preview, { startLine: 1, targetLine: 2, lines: ["b", "c", "d"] });
  assert.equal(lsp.definitionPreviewLines("a\nb", 99).targetLine, 1);
  const rows = [
    { path: "b.ts", diagnostics: [{ severity: 2, line: 0 }] },
    { path: "a.ts", diagnostics: [{ severity: 2, line: 3 }, { severity: 1, line: 1 }] },
  ];
  assert.deepEqual(
    lsp.flattenProjectDiagnostics(rows).map((row) => `${row.path}:${row.diagnostic.severity}`),
    ["a.ts:1", "a.ts:2", "b.ts:2"],
  );
  assert.deepEqual(
    lsp.projectDiagnosticCounts({ projectDiagnostics: rows }),
    { errors: 1, warnings: 2, files: 2 },
  );
});

test("completion popup uses measured metrics and tab stops", () => {
  const measured = lsp.completionPopupPosition({
    text: "ab\tposts.", caret: 9, scrollTop: 0, scrollLeft: 0,
    width: 800, height: 600, lineHeight: 24, paddingTop: 10,
    paddingLeft: 20, lineTextWidth: 123, tabSize: 4, popupWidth: 300,
  });
  assert.equal(measured.left, 143);
  assert.equal(measured.below, true);
  assert.equal(measured.top, 10 + 24 + 6);
  const tabbed = lsp.completionPopupPosition({
    text: "\tposts.", caret: 7, scrollTop: 100, scrollLeft: 0,
    width: 800, height: 600, charWidth: 10, tabSize: 4,
  });
  // Tab to column 4, then 6 chars: 14 + 10 * 10.
  assert.equal(tabbed.left, 114);
});

test("rename preview rows name every file and line, template included", () => {
  const edit = {
    files: [
      { path: "src/app/tab/tab-component.html", edits: [
        { startLine: 0, startCharacter: 17, endLine: 0, endCharacter: 28, newText: "togglePeaksAndLows" }] },
      { path: "src/app/tab/tab-component.ts", edits: [
        { startLine: 2, startCharacter: 2, endLine: 2, endCharacter: 13, newText: "togglePeaksAndLows" }] },
    ],
    unsupported: [], editCount: 2,
  };
  const texts = new Map([
    ["src/app/tab/tab-component.html", '<button (click)="togglePeaks()">Switch</button>'],
    ["src/app/tab/tab-component.ts", "export class TabComponent {\n  show = false;\n  togglePeaks(): void {}\n}"],
  ]);
  const rows = lsp.renamePreviewRows(edit, texts);
  assert.deepEqual(rows.map((row) => `${row.path}:${row.line}`), [
    "src/app/tab/tab-component.html:1",
    "src/app/tab/tab-component.ts:3",
  ]);
  assert.match(rows[0].after, /togglePeaksAndLows/);
  assert.match(rows[1].before, /togglePeaks\(\): void/);
});

test("resolveModuleSpecifier maps relative imports to project files", () => {
  const paths = [
    "src/app/app.routes.ts",
    "src/app/tab/tab.component.ts",
    "src/app/shared/index.ts",
    "src/app/data.json",
  ];
  assert.equal(
    lsp.resolveModuleSpecifier("src/app/app.routes.ts", "./tab/tab.component", paths),
    "src/app/tab/tab.component.ts",
  );
  assert.equal(
    lsp.resolveModuleSpecifier("src/app/tab/tab.component.ts", "../shared", paths),
    "src/app/shared/index.ts",
  );
  assert.equal(lsp.resolveModuleSpecifier("src/app/app.routes.ts", "@angular/core", paths), "");
  assert.equal(lsp.resolveModuleSpecifier("src/app/app.routes.ts", "./missing", paths), "");
});

test("completion context covers template interpolation and bindings", () => {
  const at = (text, file = "src/app/tab/tab-component.html") =>
    lsp.completionContext(text, text.length, file);
  assert.deepEqual(at("<h3>{{"), { trigger: "", fragment: "" });
  assert.deepEqual(at("<h3>{{ tab"), { trigger: "", fragment: "tab" });
  assert.deepEqual(at('<button (click)="'), { trigger: "", fragment: "" });
  assert.deepEqual(at('<button (click)="tog'), { trigger: "", fragment: "tog" });
  assert.deepEqual(at('<div *ngIf="pea'), { trigger: "", fragment: "pea" });
  assert.deepEqual(at('<div [title]="tem'), { trigger: "", fragment: "tem" });
  assert.deepEqual(at("@if (pea"), { trigger: "", fragment: "pea" });
  assert.deepEqual(at("this.tem", "src/app/tab/tab-component.ts"),
    { trigger: ".", fragment: "tem" });
  assert.deepEqual(at("<app-lo"), { trigger: "", fragment: "app-lo" });
  assert.deepEqual(at("<div ng"), { trigger: "", fragment: "ng" });
  assert.deepEqual(at("<div [ng"), { trigger: "", fragment: "ng" });
  assert.deepEqual(at("<button (click)="), { trigger: "", fragment: "" });
  assert.equal(lsp.incompleteTemplateAtCaret(
    '<button (click)="tog', 21, "src/app/tab/tab-component.html"), true);
  assert.equal(lsp.incompleteTemplateAtCaret(
    "<app-lo", 7, "src/app/app.html"), true);
  assert.equal(lsp.incompleteTemplateAtCaret(
    "<p>done</p>", 11, "src/app/app.html"), false);
  assert.equal(at("<p>plain text"), null);
  assert.equal(at("const value = pea", "src/app/tab/tab-component.ts"), null);
});

test("file rename follows exported symbol naming", () => {
  assert.deepEqual(
    lsp.fileRenameForSymbol("src/app/tab-component/tab-component.ts", "TabComponent", "PanelComponent"),
    { from: "src/app/tab-component/tab-component.ts",
      to: "src/app/tab-component/panel-component.ts",
      oldBase: "tab-component", newBase: "panel-component" });
  assert.equal(
    lsp.fileRenameForSymbol("src/app/tab-component/tab-component.ts", "toggleTempType", "switchTempType"),
    null);
  const texts = new Map([
    ["src/app/app.routes.ts", "import { TabComponent } from './tab-component/tab-component';\n"],
    ["src/app/tab-component/tab-component.spec.ts", "import { TabComponent } from './tab-component';\n"],
  ]);
  const edits = lsp.importPathEdits(texts, "tab-component", "panel-component");
  assert.equal(edits.editCount, 2);
  const merged = lsp.mergeWorkspaceEdits(edits, edits);
  assert.equal(merged.editCount, 2);
});
