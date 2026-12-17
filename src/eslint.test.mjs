// ESLint client helpers, transpiled in memory like other src tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = await readFile(path.join(here, "eslint.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const eslint = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

const diagnostic = (line, severity, sourceName) => ({
  line, character: 0, endLine: line, endCharacter: 1,
  severity, message: "m", source: sourceName, code: "",
});

test("supported extensions mirror the runner", () => {
  assert.equal(eslint.eslintFileSupported("src/App.vue"), true);
  assert.equal(eslint.eslintFileSupported("src/main.mts"), true);
  assert.equal(eslint.eslintFileSupported("README.md"), false);
});

test("merge keeps sources, sorts by position; counts split ESLint", () => {
  const merged = eslint.mergeDiagnostics(
    [diagnostic(4, 1, "ts")],
    [diagnostic(1, 2, "eslint"), diagnostic(4, 2, "eslint")],
  );
  assert.deepEqual(merged.map((entry) => [entry.line, entry.source]),
    [[1, "eslint"], [4, "ts"], [4, "eslint"]]);
  assert.deepEqual(eslint.diagnosticCounts(merged),
    { errors: 1, warnings: 2, eslintErrors: 0, eslintWarnings: 2 });
});

test("status label is honest in every state", () => {
  assert.match(eslint.eslintStatusLabel(null, false, true), /off/);
  assert.match(eslint.eslintStatusLabel(null, true, false), /does not lint/);
  assert.match(eslint.eslintStatusLabel(
    { available: false, reason: "ESLint is not installed", diagnostics: [], fixableCount: 0 },
    true, true), /not installed/);
  assert.match(eslint.eslintStatusLabel(
    { available: true, ignored: true, diagnostics: [], fixableCount: 0 }, true, true), /ignores/);
  assert.match(eslint.eslintStatusLabel(
    { available: true, configPath: "eslint.config.js", diagnostics: [diagnostic(0, 2, "eslint")], fixableCount: 1 },
    true, true), /1 problem, 1 fixable \(eslint\.config\.js\)/);
});

test("normalize defends against partial replies", () => {
  assert.deepEqual(eslint.normalizeEslintResult(null),
    { available: false, reason: undefined, configPath: undefined, diagnostics: [], fixableCount: 0, fixedText: undefined, ignored: false });
});
