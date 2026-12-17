// ESLint runner tests with a fake project ESLint: resolution,
// normalization, fix-dry-run (never writes), honest unavailable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EslintRunner, resolveEslint, normalizeEslintResult } from "./eslint.mjs";

// fakeEslint mimics eslint --stdin --format json: one fixable error,
// output (fixed text) only with --fix-dry-run. "ignored" in the text
// returns an ignored-file warning; "boom" exits 2 with stderr.
const fakeSource = `
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  if (input.includes("boom")) { console.error("ConfigError: bad plugin"); process.exit(2); }
  const ignored = input.includes("ignored-file");
  const message = ignored
    ? { ruleId: null, severity: 1, message: "File ignored because of a matching ignore pattern.", line: 0, column: 0 }
    : { ruleId: "semi", severity: 1, message: "Missing semicolon.", line: 1, column: 10,
        endLine: 1, endColumn: 11, fix: { range: [9, 9], text: ";" } };
  const report = [{
    filePath: args[args.indexOf("--stdin-filename") + 1],
    messages: [message],
    errorCount: ignored ? 0 : 0, warningCount: ignored ? 0 : 1,
    fixableErrorCount: 0, fixableWarningCount: ignored ? 0 : 1,
  }];
  if (args.includes("--fix-dry-run") && !ignored) report[0].output = input.replace("const a = 1", "const a = 1;");
  console.log(JSON.stringify(report));
  process.exit(ignored ? 0 : 1);
});
`;

async function makeProject({ config = "eslint.config.js", install = true } = {}) {
  const workspace = await mkdtemp(path.join(tmpdir(), "codecelot-eslint-"));
  const projectRoot = path.join(workspace, "demo");
  await mkdir(path.join(projectRoot, "src"), { recursive: true });
  await writeFile(path.join(projectRoot, "src", "main.js"), "const a = 1\n");
  if (config) await writeFile(path.join(projectRoot, config), "export default [];\n");
  if (install) {
    const binDir = path.join(projectRoot, "node_modules", "eslint", "bin");
    await mkdir(binDir, { recursive: true });
    await writeFile(path.join(binDir, "eslint.js"), fakeSource);
  }
  const runner = new EslintRunner({
    workspaceRoot: workspace,
    projectDirFor: (name) => path.join(workspace, name),
    childEnv: () => ({ PATH: process.env.PATH }),
  });
  return { workspace, projectRoot, runner };
}

test("finds project ESLint and config from a nested file", async () => {
  const { projectRoot } = await makeProject();
  const found = resolveEslint(projectRoot, "src/main.js", {});
  assert.match(found.argv[1], /node_modules\/eslint\/bin\/eslint\.js$/);
  assert.equal(found.configPath, "eslint.config.js");
});

test("diagnostics normalize to the editor shape", async () => {
  const { runner } = await makeProject();
  const result = await runner.handle({ project: "demo", path: "src/main.js", text: "const a = 1\n" });
  assert.equal(result.available, true);
  assert.equal(result.configPath, "eslint.config.js");
  assert.equal(result.fixableCount, 1);
  assert.deepEqual(result.diagnostics, [{
    line: 0, character: 9, endLine: 0, endCharacter: 10,
    severity: 2, message: "Missing semicolon.", source: "eslint", code: "semi", fixable: true,
  }]);
  assert.equal(result.fixedText, undefined);
});

test("fix-dry-run returns fixed text and writes nothing", async () => {
  const { runner, projectRoot } = await makeProject();
  const result = await runner.handle({ project: "demo", path: "src/main.js", text: "const a = 1\n", fix: true });
  assert.equal(result.fixedText, "const a = 1;\n");
  assert.equal(await readFile(path.join(projectRoot, "src", "main.js"), "utf8"), "const a = 1\n");
});

test("ignored files say so instead of showing a fake error", async () => {
  const { runner } = await makeProject();
  const result = await runner.handle({ project: "demo", path: "src/main.js", text: "// ignored-file\n" });
  assert.equal(result.available, true);
  assert.equal(result.ignored, true);
  assert.deepEqual(result.diagnostics, []);
});

test("no config and no install are plain unavailable reasons", async () => {
  const noConfig = await makeProject({ config: null });
  const first = await noConfig.runner.handle({ project: "demo", path: "src/main.js", text: "x" });
  assert.equal(first.available, false);
  assert.match(first.reason, /No ESLint config/);

  const noInstall = await makeProject({ install: false });
  const second = await noInstall.runner.handle({ project: "demo", path: "src/main.js", text: "x" });
  assert.equal(second.available, false);
  assert.match(second.reason, /not installed/);
});

test("config failure and unsupported/secret paths are honest", async () => {
  const { runner } = await makeProject();
  const boom = await runner.handle({ project: "demo", path: "src/main.js", text: "// boom\n" });
  assert.equal(boom.available, false);
  assert.match(boom.reason, /bad plugin/);
  const text = await runner.handle({ project: "demo", path: "notes.md", text: "x" });
  assert.match(text.reason, /does not run/);
  const secret = await runner.handle({ project: "demo", path: ".env.js", text: "x" });
  assert.equal(secret.available, false);
  const escape = await runner.handle({ project: "demo", path: "../outside.js", text: "x" });
  assert.equal(escape.available, false);
});

test("normalizeEslintResult caps and cleans messages", () => {
  const result = normalizeEslintResult([{
    messages: [{ ruleId: null, severity: 2, message: "  spaced  ", line: 3, column: 2 }],
    fixableErrorCount: 1, fixableWarningCount: 2,
  }]);
  assert.equal(result.fixableCount, 3);
  assert.equal(result.diagnostics[0].message, "spaced");
  assert.equal(result.diagnostics[0].code, "");
});
