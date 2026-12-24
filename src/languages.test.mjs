import { test } from "node:test";
import assert from "node:assert/strict";
import {
  frameworkCatalog, languageGroups, languagePreviewGroups, languages, languageForPath,
  detectedProjectLanguage, languageDetected, resolveLanguage, sanitizeLanguageSettings,
  withFileLanguage, withProjectLanguage,
} from "./languages.ts";
import { exampleForFramework, exampleForLanguage } from "./languageExamples.ts";
import { highlightCode } from "./editor.ts";

test("registry hierarchy covers languages and frameworks with licences", () => {
  const ids = languages.map((language) => language.id);
  for (const id of [
    "typescript", "react", "vue", "angular", "svelte", "astro", "cpp",
    "gdscript", "python", "go", "rust", "html", "css", "json", "yaml",
    "java", "kotlin", "csharp", "php", "ruby", "swift", "dart", "elixir",
    "haskell", "scala", "lua", "zig",
  ]) assert.ok(ids.includes(id), id);
  for (const language of languages) {
    assert.ok(language.category, language.id);
    assert.ok(language.licence, language.id);
    assert.ok(language.needs, language.id);
    assert.ok(language.serverKind, language.id);
    assert.ok(language.dap, language.id);
    assert.ok(["bundled", "connect", "external"].includes(language.status), language.id);
  }
  const js = languageGroups().find((group) => group.category === "TypeScript / JavaScript");
  assert.equal(js.entries[0].framework, undefined);
  assert.ok(js.entries.some((entry) => entry.framework === "React"));
  assert.ok(js.frameworks.some((framework) => framework.label === "Next.js"));
  const cpp = languageGroups().find((group) => group.category === "C / C++");
  assert.ok(cpp.frameworks.some((framework) => framework.label === "Unreal Engine"));
});

test("languageForPath routes by extension and Angular detection", () => {
  assert.equal(languageForPath("src/App.tsx")?.id, "react");
  assert.equal(languageForPath("src/App.vue")?.serverKind, "vue");
  assert.equal(languageForPath("src/app/app.component.html")?.id, "html");
  assert.equal(
    languageForPath("src/app/app.component.html", ["angular.json"])?.serverKind,
    "angular",
  );
  assert.equal(languageForPath("Source/Game/Player.cpp")?.serverKind, "cpp");
  assert.equal(languageForPath("scripts/player.gd")?.serverKind, "gdscript");
  assert.equal(languageForPath("main.py")?.id, "python");
  assert.equal(languageForPath("main.go")?.id, "go");
  assert.equal(languageForPath("src/main.rs")?.id, "rust");
  assert.equal(languageForPath("Dockerfile")?.id, "dockerfile");
  assert.equal(languageForPath("README.md")?.id, "markdown");
  assert.equal(languageForPath("notes.txt"), null);
});

test("manual picks: file wins, auto beats project, project fills unknown", () => {
  let settings = sanitizeLanguageSettings({
    autoDetect: true,
    projects: { demo: { project: "python", files: { "notes.txt": "rust" } } },
  });
  assert.equal(resolveLanguage(settings, "demo", "main.ts").language.id, "typescript");
  assert.equal(resolveLanguage(settings, "demo", "main.ts").source, "auto");
  assert.equal(resolveLanguage(settings, "demo", "data.bin").language.id, "python");
  assert.equal(resolveLanguage(settings, "demo", "notes.txt").language.id, "rust");
  settings = { ...settings, autoDetect: false };
  assert.equal(resolveLanguage(settings, "demo", "main.ts").language.id, "python");
  assert.equal(resolveLanguage(settings, "demo", "notes.txt").language.id, "rust");
  settings = withFileLanguage(settings, "demo", "main.ts", "none");
  assert.equal(resolveLanguage(settings, "demo", "main.ts").language, null);
  settings = withProjectLanguage(settings, "demo", "go");
  assert.equal(resolveLanguage(settings, "demo", "data.bin").language.id, "go");
  assert.deepEqual(
    sanitizeLanguageSettings({ projects: { x: { project: "nope", files: { "../a": "go" } } } }),
    { autoDetect: true, projects: {} },
  );
});

test("every language/framework has a highlighted preview example", () => {
  for (const language of languages) {
    const code = exampleForLanguage(language.id);
    assert.ok(code.length > 20, language.id);
    const tokens = highlightCode(code, "", language.id);
    assert.equal(tokens.map((token) => token.text).join(""), code, language.id);
    assert.ok(
      tokens.some((token) => ["tok-keyword", "tok-string", "tok-comment", "tok-property", "tok-class"].includes(token.className)),
      `${language.id} has syntax colours`,
    );
  }
  for (const framework of frameworkCatalog) {
    const code = exampleForFramework(framework.label);
    assert.ok(code.length > 20, framework.label);
    const group = languageGroups().find((entry) => entry.category === framework.category);
    const languageId = framework.label === "Nuxt" ? "vue" : group.entries[0].id;
    const tokens = highlightCode(code, "", languageId);
    assert.equal(tokens.map((token) => token.text).join(""), code, framework.label);
    assert.ok(tokens.some((token) => token.className === "tok-keyword"), framework.label);
  }
  const angular = highlightCode(exampleForLanguage("angular"), "", "angular");
  assert.ok(angular.some((token) => token.text === "*ngIf" && token.className === "tok-keyword"));
  const python = highlightCode(exampleForLanguage("python"), "", "python");
  assert.ok(python.some((token) => token.text.startsWith("#") && token.className === "tok-comment"));
  assert.ok(python.some((token) => token.text === "class" && token.className === "tok-keyword"));
});

test("languageDetected matches marker basenames", () => {
  const angular = languages.find((language) => language.id === "angular");
  assert.equal(languageDetected(angular, ["angular.json", "src/main.ts"]), true);
  assert.equal(languageDetected(angular, ["src/main.ts"]), false);
});

test("preview dropdown groups frameworks without a tall duplicate list", () => {
  const groups = languagePreviewGroups(["angular.json", "next.config.ts", "project.godot"], "angular");
  const js = groups.find((group) => group.category === "TypeScript / JavaScript");
  assert.equal(js.options[0].label, "TypeScript / JavaScript");
  assert.ok(js.options.some((option) =>
    option.value === "language:angular" && option.label.includes("open file")));
  assert.ok(js.options.some((option) =>
    option.value === "framework:Next.js" && option.label.includes("detected")));
  const gdscript = groups.find((group) => group.category === "GDScript");
  assert.equal(gdscript.options.filter((option) => option.label.includes("Godot")).length, 1);
  assert.match(gdscript.options[0].detail, /connect.*Godot editor LSP.*detected/);
});

test("registry syntax table covers every language with reserved words", async () => {
  const { languageSyntax, languageSyntaxForPath } = await import("./languages.ts");
  for (const language of languages) {
    assert.ok(languageSyntax[language.id], language.id);
  }
  assert.ok(languageSyntaxForPath("public/app.js").syntax.reserved.includes("async"));
  assert.ok(languageSyntaxForPath("main.py").syntax.reserved.includes("async"));
  assert.ok(languageSyntaxForPath("main.py").syntax.builtins.includes("print"));
  assert.ok(languageSyntaxForPath("main.go").syntax.reserved.includes("go"));
  assert.ok(languageSyntaxForPath("src/main.rs").syntax.reserved.includes("async"));
  assert.ok(languageSyntaxForPath("Player.cpp").syntax.reserved.includes("sizeof"));
  assert.ok(languageSyntaxForPath("player.gd").syntax.reserved.includes("await"));
  // Framework macros/runes are builtins only in their own file type.
  for (const macro of ["defineProps", "defineEmits", "defineExpose", "withDefaults", "defineOptions", "defineModel", "defineSlots"]) {
    assert.ok(languageSyntaxForPath("src/Card.vue").syntax.builtins.includes(macro), macro);
    assert.ok(!languageSyntaxForPath("src/card.ts").syntax.builtins.includes(macro), macro);
  }
  for (const rune of ["$state", "$derived", "$effect", "$props", "$bindable", "$inspect", "$host"]) {
    assert.ok(languageSyntaxForPath("src/Card.svelte").syntax.builtins.includes(rune), rune);
    assert.ok(!languageSyntaxForPath("src/card.ts").syntax.builtins.includes(rune), rune);
  }
  assert.ok(languageSyntaxForPath("src/main.zig").syntax.builtins.includes("@import"));
  assert.equal(languageSyntaxForPath("notes.txt"), null);
});

test("angular project: component and template default to Angular", () => {
  const paths = ["angular.json", "package.json", "tsconfig.json",
    "src/app/tab/tab-component.ts", "src/app/tab/tab-component.html"];
  assert.equal(languageForPath("src/app/tab/tab-component.ts", paths)?.id, "angular");
  assert.equal(languageForPath("src/app/tab/tab-component.html", paths)?.id, "angular");
  assert.equal(languageForPath("src/app/tab/tab-component.ts")?.id, "typescript");
  assert.equal(detectedProjectLanguage(paths)?.id, "angular");
  assert.equal(detectedProjectLanguage(["tsconfig.json"])?.id, "typescript");
  const resolved = resolveLanguage(
    { autoDetect: true, projects: {} }, "test-ng",
    "src/app/tab/tab-component.ts", paths);
  assert.equal(resolved.language?.id, "angular");
  assert.equal(resolved.source, "auto");
});
