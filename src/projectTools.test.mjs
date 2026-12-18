// Screen-side project-tool helpers: labels, summaries, file support.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = await readFile(path.join(here, "projectTools.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const tools = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

test("operation labels and result text", () => {
  assert.equal(tools.operationLabel("Prettier", "format"), "Format with Prettier");
  assert.equal(tools.operationLabel("Biome", "check"), "Check with Biome");
  assert.equal(tools.resultText({ formattedText: "a" }), "a");
  assert.equal(tools.resultText({ fixedText: "b" }), "b");
  assert.equal(tools.resultText({ diagnostics: [] }), null);
});

test("result summaries stay one plain line", () => {
  assert.equal(
    tools.resultSummary("Prettier", "format", { available: true, changed: true, diagnostics: [] }),
    "Formatted with Prettier (unsaved)",
  );
  assert.equal(
    tools.resultSummary("Biome", "format", { available: true, changed: false, diagnostics: [] }),
    "Biome: already formatted",
  );
  assert.equal(
    tools.resultSummary("Stylelint", "check", { available: true, diagnostics: [{}, {}] }),
    "Stylelint: 2 problems",
  );
  assert.equal(
    tools.resultSummary("Stylelint", "check", { available: false, reason: "No Stylelint config", diagnostics: [] }),
    "No Stylelint config",
  );
});

test("file support mirrors the agent", () => {
  assert.equal(tools.toolFileSupported("prettier", "README.md"), true);
  assert.equal(tools.toolFileSupported("biome", "README.md"), false);
  assert.equal(tools.toolFileSupported("stylelint", "App.vue"), true);
});
