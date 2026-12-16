import assert from "node:assert/strict";
import test from "node:test";
import {
  expandableTreePaths,
  isTreePathExpanded,
  remapTreeExpansion,
  removeTreeExpansionUnder,
  sanitizeTreeExpansion,
  setAllTreePathsExpanded,
  toggleTreePath,
} from "./treeExpansion.ts";

test("defaults apply until toggled, first toggle flips the default", () => {
  assert.equal(isTreePathExpanded({}, "src", true), true);
  assert.equal(isTreePathExpanded({}, "src/main.js", false), false);
  // Default-open folder collapses on first click; default-closed file opens.
  assert.deepEqual(toggleTreePath({}, "src", true), { src: false });
  assert.deepEqual(toggleTreePath({}, "src/main.js", false), { "src/main.js": true });
  // Toggling back restores the effective state.
  assert.deepEqual(toggleTreePath({ src: false }, "src", true), { src: true });
  assert.deepEqual(toggleTreePath({}, "", true), {});
});

test("collapse all / expand all record explicit choices for every path", () => {
  const paths = ["src", "src/main.js", "tests"];
  assert.deepEqual(setAllTreePathsExpanded(paths, false), {
    src: false,
    "src/main.js": false,
    tests: false,
  });
  assert.deepEqual(setAllTreePathsExpanded(paths, true), {
    src: true,
    "src/main.js": true,
    tests: true,
  });
});

test("saved choices are sanitized against existing paths", () => {
  const saved = { src: false, "gone.js": true, tests: "yes", "src/main.js": true };
  assert.deepEqual(sanitizeTreeExpansion(saved, ["src", "src/main.js", "tests"]), {
    src: false,
    "src/main.js": true,
  });
  assert.deepEqual(sanitizeTreeExpansion("nope", ["src"]), {});
  assert.deepEqual(sanitizeTreeExpansion(null, ["src"]), {});
});

test("move remaps choices, delete removes subtree choices", () => {
  const expansion = { src: false, "src/main.js": true, tests: false };
  assert.deepEqual(remapTreeExpansion(expansion, "src", "app"), {
    app: false,
    "app/main.js": true,
    tests: false,
  });
  assert.deepEqual(removeTreeExpansionUnder(expansion, "src"), { tests: false });
});

test("expandable paths include implied ancestor folders", () => {
  const entries = [
    { path: "client/src/main.ts", kind: "file" },
    { path: "client/src/components", kind: "folder" },
    { path: "README.md", kind: "file" },
  ];
  assert.deepEqual(expandableTreePaths(entries).sort(), [
    "README.md",
    "client",
    "client/src",
    "client/src/components",
    "client/src/main.ts",
  ]);
});
