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
  assert.match(skills.skillsSummaryLine(files, true), /2 skills, 1 loaded/);
  assert.match(skills.skillsSummaryLine(files, false), /loading is off/);
  assert.match(skills.skillsSummaryLine([], true), /No skills listed/);
});

test("unwritten bundled skill is listed, embedded for harness, not read from disk", () => {
  const files = skills.normalizeSkillFiles([
    { path: "SKILLS.md", label: "Codecelot editor skill", kind: "skills",
      enabled: true, bytes: 15951, bundled: true, written: false },
    { path: "AGENTS.md", label: "Agents", kind: "agents", enabled: true, bytes: 5,
      bundled: false, written: true },
  ]);
  assert.equal(files[0].bundled, true);
  assert.equal(files[0].written, false);
  // Harness reads written files only; the bundled text rides along.
  assert.deepEqual(skills.enabledSkillPaths(files), ["AGENTS.md"]);
  assert.equal(skills.bundledSkillNeedsEmbed(files), true);
  assert.match(skills.skillsSummaryLine(files, true), /2 skills, 2 loaded/);
  // Switched off: no embed. Written: read from disk, no embed.
  const off = files.map((file) => file.bundled ? { ...file, enabled: false } : file);
  assert.equal(skills.bundledSkillNeedsEmbed(off), false);
  const written = files.map((file) => file.bundled ? { ...file, written: true } : file);
  assert.equal(skills.bundledSkillNeedsEmbed(written), false);
  assert.deepEqual(skills.enabledSkillPaths(written), ["SKILLS.md", "AGENTS.md"]);
});
