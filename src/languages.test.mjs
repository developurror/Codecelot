import { test } from "node:test";
import assert from "node:assert/strict";
import { languages, languageForPath, languageDetected } from "./languages.ts";

test("registry covers Vue, React, Angular, C++, GDScript with licences", () => {
  const ids = languages.map((language) => language.id);
  for (const id of ["typescript", "react", "vue", "angular", "cpp", "gdscript"]) {
    assert.ok(ids.includes(id), id);
  }
  for (const language of languages) {
    assert.ok(language.licence, language.id);
    assert.ok(language.needs, language.id);
    assert.ok(language.serverKind, language.id);
  }
});

test("languageForPath routes by extension", () => {
  assert.equal(languageForPath("src/App.tsx")?.id, "react");
  assert.equal(languageForPath("src/App.vue")?.serverKind, "vue");
  assert.equal(languageForPath("src/app/app.component.html")?.serverKind, "angular");
  assert.equal(languageForPath("Source/Game/Player.cpp")?.serverKind, "cpp");
  assert.equal(languageForPath("Source/Game/Player.h")?.id, "cpp");
  assert.equal(languageForPath("scripts/player.gd")?.serverKind, "gdscript");
  assert.equal(languageForPath("README.md"), null);
});

test("languageDetected matches marker basenames", () => {
  const angular = languages.find((language) => language.id === "angular");
  assert.equal(languageDetected(angular, ["angular.json", "src/main.ts"]), true);
  assert.equal(languageDetected(angular, ["src/main.ts"]), false);
  const godot = languages.find((language) => language.id === "gdscript");
  assert.equal(languageDetected(godot, ["project.godot"]), true);
});
