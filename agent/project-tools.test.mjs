// Project-tool tests: fake Prettier/Biome/Stylelint commands speaking
// the real stdin contracts, plus nearest-install/config resolution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ProjectToolRunner, byteOffsetToPosition, normalizeBiomeResult,
  normalizeStylelintResult, resolveProjectTool, toolFileSupported,
} from "./project-tools.mjs";

const fakePrettier = `#!/usr/bin/env node
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  if (input.includes("broken")) {
    process.stderr.write("[error] main.ts: SyntaxError: Unexpected token\\n");
    process.exit(2);
  }
  process.stdout.write(input.replace("const  x=1\\n", "const x = 1;\\n"));
});
`;

const fakeBiome = `#!/usr/bin/env node
import { readFileSync } from "node:fs";
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  if (args[0] === "format") {
    process.stdout.write(input.replace("const  x=1\\n", "const x = 1;\\n"));
    return;
  }
  if (args.includes("--write")) {
    process.stdout.write(input.replace("var x", "let x"));
    process.stderr.write("Fixed 1 file.\\n");
    return;
  }
  const fileArg = args.find((arg) => arg.endsWith(".ts") && !arg.includes("stdin"));
  if (fileArg) input = readFileSync(fileArg, "utf8");
  const offset = Buffer.byteLength(input.slice(0, input.indexOf("var")));
  process.stdout.write(JSON.stringify({ diagnostics: [{
    category: "lint/style/useConst",
    severity: "warning",
    description: "Use const instead of var.",
    location: { span: [offset, offset + 3] },
  }] }));
  process.exit(1);
});
`;

const fakeStylelint = `#!/usr/bin/env node
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const warnings = input.includes("color: red")
    ? [{ line: 1, column: 6, endLine: 1, endColumn: 9, rule: "color-named",
         severity: "error", text: "Unexpected named color \\"red\\" (color-named)", fix: true }]
    : [];
  process.stderr.write(JSON.stringify([{ warnings, ignored: false }]));
  if (args.includes("--fix")) process.stdout.write(input.replace("red", "#f00"));
  process.exit(warnings.length ? 2 : 0);
});
`;

async function makeRunner() {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-tools-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "demo");
  await mkdir(project, { recursive: true });
  const bins = {};
  for (const [tool, source] of Object.entries({
    prettier: fakePrettier, biome: fakeBiome, stylelint: fakeStylelint,
  })) {
    const bin = path.join(root, `fake-${tool}.mjs`);
    await writeFile(bin, source);
    await chmod(bin, 0o755);
    bins[tool] = [process.execPath, bin];
  }
  const runner = new ProjectToolRunner({
    workspaceRoot: workspace,
    projectDirFor: (name) => {
      if (name !== "demo") throw new Error("bad project name");
      return project;
    },
    childEnv: () => ({ PATH: process.env.PATH }),
    env: { CODECELOT_PROJECT_TOOLS_COMMAND_JSON: JSON.stringify(bins) },
  });
  return { runner, project };
}

test("tool file support mirrors the menu", () => {
  assert.equal(toolFileSupported("prettier", "src/App.vue"), true);
  assert.equal(toolFileSupported("biome", "src/App.vue"), false);
  assert.equal(toolFileSupported("stylelint", "src/style.css"), true);
  assert.equal(toolFileSupported("stylelint", "src/main.ts"), false);
});

test("prettier formats stdin, failure is plain, file untouched", async () => {
  const { runner, project } = await makeRunner();
  await writeFile(path.join(project, "main.ts"), "const  x=1\n");
  const formatted = await runner.handle({
    action: "run", project: "demo", path: "main.ts",
    text: "const  x=1\n", tool: "prettier", operation: "format",
  });
  assert.equal(formatted.available, true);
  assert.equal(formatted.formattedText, "const x = 1;\n");
  assert.equal(formatted.changed, true);
  assert.equal(await readFile(path.join(project, "main.ts"), "utf8"), "const  x=1\n");
  const broken = await runner.handle({
    action: "run", project: "demo", path: "main.ts",
    text: "broken", tool: "prettier", operation: "format",
  });
  assert.equal(broken.available, false);
  assert.match(broken.reason, /SyntaxError/);
});

test("biome format, check with byte spans, and fix", async () => {
  const { runner } = await makeRunner();
  const formatted = await runner.handle({
    action: "run", project: "demo", path: "main.ts",
    text: "const  x=1\n", tool: "biome", operation: "format",
  });
  assert.equal(formatted.formattedText, "const x = 1;\n");
  const checked = await runner.handle({
    action: "run", project: "demo", path: "main.ts",
    text: "const s = 'é';\nvar x = 1;\n", tool: "biome", operation: "check",
  });
  assert.equal(checked.available, true);
  assert.equal(checked.diagnostics.length, 1);
  assert.equal(checked.diagnostics[0].line, 1);
  assert.equal(checked.diagnostics[0].character, 0);
  assert.equal(checked.diagnostics[0].severity, 2);
  assert.equal(checked.diagnostics[0].code, "lint/style/useConst");
  const fixed = await runner.handle({
    action: "run", project: "demo", path: "main.ts",
    text: "var x = 1;\n", tool: "biome", operation: "fix",
  });
  assert.equal(fixed.fixedText, "let x = 1;\n");
  assert.equal(fixed.changed, true);
});

test("stylelint check reads stderr JSON, fix returns text", async () => {
  const { runner, project } = await makeRunner();
  await writeFile(path.join(project, "style.css"), "a { color: red; }\n");
  const checked = await runner.handle({
    action: "run", project: "demo", path: "style.css",
    text: "a { color: red; }\n", tool: "stylelint", operation: "check",
  });
  assert.equal(checked.available, true);
  assert.equal(checked.diagnostics[0].severity, 1);
  assert.equal(checked.diagnostics[0].code, "color-named");
  assert.doesNotMatch(checked.diagnostics[0].message, /\(color-named\)/);
  assert.equal(checked.fixableCount, 1);
  const fixed = await runner.handle({
    action: "run", project: "demo", path: "style.css",
    text: "a { color: red; }\n", tool: "stylelint", operation: "fix",
  });
  assert.equal(fixed.fixedText, "a { color: #f00; }\n");
  assert.equal(await readFile(path.join(project, "style.css"), "utf8"), "a { color: red; }\n");
});

test("status, secret, outside, and wrong-operation refusals", async () => {
  const { runner } = await makeRunner();
  const status = await runner.handle({
    action: "status", project: "demo", path: "style.css", text: "",
  });
  assert.deepEqual(
    status.tools.map((tool) => [tool.id, tool.available]),
    [["prettier", true], ["biome", true], ["stylelint", true]],
  );
  const secret = await runner.handle({
    action: "run", project: "demo", path: ".env",
    text: "x", tool: "prettier", operation: "format",
  });
  assert.equal(secret.available, false);
  const outside = await runner.handle({
    action: "run", project: "demo", path: "../outside.ts",
    text: "x", tool: "prettier", operation: "format",
  });
  assert.match(outside.reason, /inside the project/);
  const wrong = await runner.handle({
    action: "run", project: "demo", path: "main.ts",
    text: "x", tool: "prettier", operation: "check",
  });
  assert.match(wrong.reason, /does not offer check/);
});

test("resolution finds nearest install and config, names gaps", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-tools-resolve-"));
  const project = path.join(root, "demo");
  const client = path.join(project, "client");
  await mkdir(path.join(client, "node_modules", "prettier", "bin"), { recursive: true });
  await mkdir(path.join(client, "src"), { recursive: true });
  await writeFile(path.join(client, "node_modules", "prettier", "package.json"), '{"version":"3.4.2"}');
  await writeFile(path.join(client, "node_modules", "prettier", "bin", "prettier.cjs"), "");
  await writeFile(path.join(client, ".prettierrc"), "{}");
  const found = resolveProjectTool("prettier", project, "client/src/main.ts", {});
  assert.match(found.serverLabel, /Prettier 3\.4\.2 \(project\)/);
  assert.equal(found.configPath, "client/.prettierrc");
  assert.equal(found.cwd, client);

  const missing = resolveProjectTool("biome", project, "client/src/main.ts", {});
  assert.match(missing.unavailable, /not installed/);

  // Stylelint installed without config: named, not run into an error.
  await mkdir(path.join(client, "node_modules", "stylelint", "bin"), { recursive: true });
  await writeFile(path.join(client, "node_modules", "stylelint", "package.json"), '{"version":"16.0.0"}');
  await writeFile(path.join(client, "node_modules", "stylelint", "bin", "stylelint.mjs"), "");
  const noConfig = resolveProjectTool("stylelint", project, "client/src/style.css", {});
  assert.match(noConfig.unavailable, /No Stylelint config/);
  await writeFile(path.join(client, "package.json"), '{"stylelint":{"rules":{}}}');
  const withKey = resolveProjectTool("stylelint", project, "client/src/style.css", {});
  assert.equal(withKey.configPath, "client/package.json");
});

test("normalizers handle byte offsets and message shapes", () => {
  assert.deepEqual(byteOffsetToPosition("éé\nvar", 5), { line: 1, character: 0 });
  const biome = normalizeBiomeResult(JSON.stringify({ diagnostics: [{
    category: "lint/a", severity: "error",
    message: [{ content: "Bad " }, { content: "thing" }],
    location: { span: { start: 0, end: 2 } },
  }] }), "var x");
  assert.equal(biome.diagnostics[0].message, "Bad thing");
  assert.equal(normalizeStylelintResult("not json"), null);
});
