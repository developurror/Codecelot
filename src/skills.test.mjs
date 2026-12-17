// Skills tab helpers, transpiled in memory like other src tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = await readFile(path.join(here, "skills.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const skills = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

test("new skill names become skills/<name>.md, shaped paths kept", () => {
  assert.deepEqual(skills.newSkillPath("testing"), { path: "skills/testing.md" });
  assert.deepEqual(skills.newSkillPath("testing.md"), { path: "skills/testing.md" });
  assert.deepEqual(skills.newSkillPath("AGENTS.md"), { path: "AGENTS.md" });
  assert.deepEqual(skills.newSkillPath(".cursor/rules/style.mdc"), { path: ".cursor/rules/style.mdc" });
  assert.deepEqual(skills.newSkillPath(".github/muse-instructions.md"),
    { path: ".github/muse-instructions.md" });
  assert.match(skills.newSkillPath("docs/notes.md").error, /must be/);
  assert.match(skills.newSkillPath("../evil").error, /inside the project/);
  assert.match(skills.newSkillPath("").error, /Give the skill a name/);
});

test("enabled paths and summary respect toggles and the master switch", () => {
  const files = skills.normalizeSkillFiles([
    { path: "SKILLS.md", label: "Skills", kind: "skills", enabled: true, bytes: 10 },
    { path: "AGENTS.md", label: "Agents", kind: "agents", enabled: false, bytes: 5 },
    { nope: true },
  ]);
  assert.equal(files.length, 2);
  assert.deepEqual(skills.enabledSkillPaths(files), ["SKILLS.md"]);
  assert.match(skills.skillsSummaryLine(files, true), /2 skill files, 1 loaded/);
  assert.match(skills.skillsSummaryLine(files, false), /loading is off/);
  assert.match(skills.skillsSummaryLine([], true), /No agent skill files/);
});
