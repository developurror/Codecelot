import assert from "node:assert/strict";
import test from "node:test";
import {
  automationDefinitions, automationGroups, defaultAutomation,
  isAutomationMode, sanitizeAutomation,
} from "./automation.ts";

test("automation defaults are opt-in for intrusive features", () => {
  assert.equal(defaultAutomation.autoFix, "off");
  assert.equal(defaultAutomation.captureBodies, "off");
  assert.equal(defaultAutomation.eslintFixOnSave, "off");
  assert.equal(defaultAutomation.autoCompletion, true);
  assert.equal(defaultAutomation.autoSnapshots, true);
  assert.equal(defaultAutomation.recheckAfterApply, true);
});

test("sanitizeAutomation migrates legacy booleans to modes", () => {
  const migrated = sanitizeAutomation(undefined, {
    autoFixEnabled: true, captureLiveBodies: false, eslintFixOnSave: true,
  });
  assert.equal(migrated.autoFix, "on");
  assert.equal(migrated.captureBodies, "off");
  assert.equal(migrated.eslintFixOnSave, "on");
  // A saved automation record wins over the legacy booleans.
  const saved = sanitizeAutomation(
    { autoFix: "ask", captureBodies: "ask", autoCompletion: false },
    { autoFixEnabled: true, captureLiveBodies: true },
  );
  assert.equal(saved.autoFix, "ask");
  assert.equal(saved.captureBodies, "ask");
  assert.equal(saved.autoCompletion, false);
  // Junk falls back to defaults, never to on.
  const junk = sanitizeAutomation({ autoFix: "yes", autoSnapshots: "no" }, {});
  assert.equal(junk.autoFix, "off");
  assert.equal(junk.autoSnapshots, true);
});

test("isAutomationMode accepts only off, ask, on", () => {
  assert.equal(isAutomationMode("off"), true);
  assert.equal(isAutomationMode("ask"), true);
  assert.equal(isAutomationMode("on"), true);
  assert.equal(isAutomationMode(true), false);
  assert.equal(isAutomationMode("yes"), false);
});

test("every automation definition has one home tab and groups cover all", () => {
  const ids = automationDefinitions.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  const groups = automationGroups();
  assert.deepEqual(groups.map((group) => group.home),
    ["General", "Agent", "Language support", "Linting"]);
  assert.equal(groups.flatMap((group) => group.definitions).length, ids.length);
  // Semi-manual ask mode exists exactly where a decision point exists.
  assert.deepEqual(
    automationDefinitions.filter((entry) => entry.kind === "mode").map((entry) => entry.id),
    ["captureBodies", "autoFix", "eslintFixOnSave"],
  );
});
