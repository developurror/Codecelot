import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Regression: the layout useState initializer runs immediately, so it
// must not reference consts declared below it (TDZ ReferenceError in
// the browser, which TypeScript does not flag inside a closure).
test("layout initializer does not use later-declared collapsed consts", () => {
  const source = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const initializerStart = source.indexOf("useState<LayoutState>");
  assert.notEqual(initializerStart, -1);
  for (const name of ["toolsCollapsed", "editorCollapsed"]) {
    const declaration = source.indexOf(`const ${name} =`);
    assert.notEqual(declaration, -1);
    const useMatch = new RegExp(`(?<![\\w.])${name}\\b`).exec(source.slice(initializerStart));
    const useInInitializer = useMatch ? initializerStart + useMatch.index : -1;
    assert.ok(
      useInInitializer === -1 || useInInitializer > declaration,
      `${name} is used in the layout initializer before its declaration`,
    );
  }
  // Migration reads the old settings fields instead.
  assert.match(source, /initial\.collapsed\.tools = settings\.inspectorCollapsed;/);
  assert.match(source, /initial\.collapsed\.editor = settings\.editorCollapsed;/);
});
