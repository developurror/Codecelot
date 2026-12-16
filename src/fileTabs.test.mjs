import assert from "node:assert/strict";
import test from "node:test";
import {
  closeTab,
  openTab,
  pickInitialFile,
  pinTab,
  remapTabs,
  removeTabsUnder,
  sanitizeTabs,
} from "./fileTabs.ts";

test("preview tab is replaced by the next preview, pinned tabs stay", () => {
  let tabs = openTab([], "src/main.ts", false);
  tabs = openTab(tabs, "src/auth.ts", true);
  assert.deepEqual(tabs, [
    { path: "src/main.ts", preview: false },
    { path: "src/auth.ts", preview: true },
  ]);
  tabs = openTab(tabs, "src/feed.ts", true);
  assert.deepEqual(tabs, [
    { path: "src/main.ts", preview: false },
    { path: "src/feed.ts", preview: true },
  ]);
});

test("double-click or edit pins: reopening pinned, pinTab", () => {
  let tabs = openTab([], "a.js", true);
  tabs = openTab(tabs, "a.js", false);
  assert.deepEqual(tabs, [{ path: "a.js", preview: false }]);
  tabs = openTab(tabs, "b.js", true);
  tabs = pinTab(tabs, "b.js");
  tabs = openTab(tabs, "c.js", true);
  assert.deepEqual(tabs.map((tab) => tab.path), ["a.js", "b.js", "c.js"]);
  assert.equal(tabs[1].preview, false);
});

test("closing active tab activates right neighbour, then left, then none", () => {
  const tabs = [
    { path: "a.js", preview: false },
    { path: "b.js", preview: false },
    { path: "c.js", preview: true },
  ];
  assert.equal(closeTab(tabs, "b.js", "b.js").active, "c.js");
  assert.equal(closeTab(tabs, "c.js", "c.js").active, "b.js");
  assert.equal(closeTab(tabs, "a.js", "b.js").active, "b.js");
  assert.equal(closeTab([tabs[0]], "a.js", "a.js").active, "");
});

test("move remaps tabs, delete removes subtree tabs", () => {
  const tabs = [
    { path: "src/a.js", preview: false },
    { path: "src/deep/b.js", preview: true },
    { path: "other.js", preview: false },
  ];
  assert.deepEqual(
    remapTabs(tabs, "src", "app").map((tab) => tab.path),
    ["app/a.js", "app/deep/b.js", "other.js"],
  );
  assert.deepEqual(removeTabsUnder(tabs, "src").map((tab) => tab.path), ["other.js"]);
});

test("saved tabs are sanitized against existing files", () => {
  const saved = [
    { path: "gone.js", preview: false },
    { path: "a.js", preview: true },
    { path: "a.js", preview: false },
    { path: "b.js", preview: true },
    "c.js",
    null,
  ];
  assert.deepEqual(sanitizeTabs(saved, ["a.js", "b.js", "c.js"]), [
    { path: "a.js", preview: true },
    { path: "b.js", preview: false },
    { path: "c.js", preview: false },
  ]);
  assert.deepEqual(sanitizeTabs("nope", ["a.js"]), []);
});

test("initial file prefers last active, then entry point, not dotfiles", () => {
  const palette = [
    ".dockerignore",
    "Dockerfile",
    "client/src/main.ts",
    "client/src/App.vue",
    "server/src/index.ts",
    "client/src/stores/auth.test.ts",
  ];
  assert.equal(pickInitialFile(palette), "client/src/main.ts");
  assert.equal(pickInitialFile(palette, "client/src/App.vue"), "client/src/App.vue");
  assert.equal(pickInitialFile(palette, "deleted.js"), "client/src/main.ts");
  assert.equal(pickInitialFile([".dockerignore", "README.md"]), "README.md");
  assert.equal(pickInitialFile([]), "");
});
