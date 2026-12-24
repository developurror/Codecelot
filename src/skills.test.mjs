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
  assert.deepEqual(skills.newSkillPath("codecelot.md"), { path: "CODECELOT.md" });
  assert.deepEqual(skills.newSkillPath("tdd.md"), { path: "TDD.md" });
  assert.deepEqual(skills.newSkillPath("teacher.md"), { path: "TEACHER.md" });
  assert.deepEqual(skills.newSkillPath(".cursor/rules/style.mdc"), { path: ".cursor/rules/style.mdc" });
  assert.deepEqual(skills.newSkillPath(".github/muse-instructions.md"),
    { path: ".github/muse-instructions.md" });
  assert.match(skills.newSkillPath("docs/notes.md").error, /must be/);
  assert.match(skills.newSkillPath("../evil").error, /inside the project/);
  assert.match(skills.newSkillPath("").error, /Give the skill a name/);
});

test("enabled paths, load-all state, and summary respect switches", () => {
  const files = skills.normalizeSkillFiles([
    { id: "bundled:CODECELOT.md", path: "CODECELOT.md", label: "Codecelot editor skill",
      kind: "codecelot", enabled: true, bytes: 10, bundled: true, copy: false, written: false },
    { id: "AGENTS.md", path: "AGENTS.md", label: "Agents", kind: "agents",
      enabled: false, bytes: 5, bundled: false, copy: false, written: true },
    { nope: true },
  ]);
  assert.equal(files.length, 2);
  assert.equal(files[0].id, "bundled:CODECELOT.md");
  // Bundled travels as text, never as a harness read path.
  assert.deepEqual(skills.enabledSkillPaths(files), []);
  assert.equal(skills.bundledSkillNeedsEmbed(files), true);
  assert.equal(skills.allSkillsLoaded(files), false);
  assert.equal(skills.someSkillsLoaded(files), true);
  assert.match(skills.skillsSummaryLine(files), /2 skills, 1 loaded/);
  assert.match(skills.skillsSummaryLine([]), /No skills listed/);
  const allOn = files.map((file) => ({ ...file, enabled: true }));
  assert.equal(skills.allSkillsLoaded(allOn), true);
  assert.deepEqual(skills.enabledSkillPaths(allOn), ["AGENTS.md"]);
});

test("bundled and copy count as one loaded version for load all", () => {
  const files = skills.normalizeSkillFiles([
    { id: "bundled:CODECELOT.md", path: "CODECELOT.md", label: "Codecelot editor skill",
      kind: "codecelot", enabled: false, bytes: 10, bundled: true, copy: false, written: false },
    { id: "CODECELOT.md", path: "CODECELOT.md", label: "Codecelot editor skill copy",
      kind: "codecelot", enabled: true, bytes: 12, bundled: false, copy: true, written: true },
    { id: "AGENTS.md", path: "AGENTS.md", label: "Agents", kind: "agents",
      enabled: true, bytes: 5, bundled: false, copy: false, written: true },
  ]);
  // Copy on, bundled off, everything else on: load all is satisfied.
  assert.equal(skills.allSkillsLoaded(files), true);
  assert.equal(skills.bundledSkillNeedsEmbed(files), false);
  assert.deepEqual(skills.enabledSkillPaths(files), ["CODECELOT.md", "AGENTS.md"]);
  assert.match(skills.skillsSummaryLine(files), /3 skills, 2 loaded/);
  const noneOn = files.map((file) => ({ ...file, enabled: false }));
  assert.equal(skills.allSkillsLoaded(noneOn), false);
  assert.equal(skills.someSkillsLoaded(noneOn), false);
});

test("teacher bundled skill has its own icon and group", () => {
  assert.equal(skills.skillKindIcons.teacher, "fa-chalkboard-user");
  const files = skills.normalizeSkillFiles([
    { id: "bundled:TEACHER.md", path: "TEACHER.md", label: "Teacher skill",
      kind: "teacher", enabled: true, bytes: 10, bundled: true, copy: false, written: false, group: "teacher" },
    { id: "TEACHER.md", path: "TEACHER.md", label: "Teacher skill copy",
      kind: "teacher", enabled: false, bytes: 12, bundled: false, copy: true, written: true, group: "teacher" },
  ]);
  // TEACHER.md follows teacher mode, not load-all: alone it does
  // not satisfy (or block) the load-all switch.
  assert.equal(skills.allSkillsLoaded(files), false);
  const withOther = skills.normalizeSkillFiles([
    { id: "AGENTS.md", path: "AGENTS.md", label: "Agents", kind: "agents",
      enabled: true, bytes: 5, bundled: false, copy: false, written: true },
    ...files.map((file) => ({ ...file, enabled: false })),
  ]);
  assert.equal(skills.allSkillsLoaded(withOther), true);
  assert.deepEqual(skills.bundledSkillsToEmbed(files).map((file) => file.path), ["TEACHER.md"]);
});
