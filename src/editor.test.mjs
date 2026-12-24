import assert from "node:assert/strict";
import test from "node:test";
import {
  bindingFromEvent,
  calledFunctionAt,
  definitionSymbolAt,
  defaultShortcuts,
  editorOffsetAtPoint,
  findTypeMismatches, findUndefinedCalls,
  formatBinding,
  insertLineSpacer,
  insertLineSpacers,
  matchesBinding,
  paddedOffsetToReal,
  realOffsetToPadded,
  sanitizeShortcuts,
  spacerForLine,
  stripLineSpacer,
  stripLineSpacers,
  tokensByLineWithMatches,
} from "./editor.ts";

const source = "one\ntwo\nthree\nfour";
const spacer = spacerForLine(source, 2, 4);
const padded = insertLineSpacer(source, spacer);

test("spacer sits at the end of the error line and pads blank lines", () => {
  assert.equal(spacer.start, 7);
  assert.equal(padded, "one\ntwo\n\n\n\n\nthree\nfour");
  assert.equal(spacerForLine(source, 99, 2).start, source.length);
  assert.equal(spacerForLine(source, 0, 2).start, 3);
});

test("offset mapping round-trips outside the spacer, collapses inside", () => {
  for (const offset of [0, 3, 7, 8, 12, source.length]) {
    assert.equal(paddedOffsetToReal(realOffsetToPadded(offset, spacer), spacer), offset);
  }
  assert.equal(realOffsetToPadded(8, spacer), 12);
  assert.equal(paddedOffsetToReal(9, spacer), 7);
  assert.equal(paddedOffsetToReal(11, spacer), 7);
});

test("edits above and below the spacer strip back to real text", () => {
  assert.equal(stripLineSpacer(padded, `x${padded}`, spacer), `x${source}`);
  assert.equal(stripLineSpacer(padded, `${padded}!`, spacer), `${source}!`);
  const below = padded.replace("three", "3");
  assert.equal(stripLineSpacer(padded, below, spacer), "one\ntwo\n3\nfour");
  const above = padded.replace("one", "1");
  assert.equal(stripLineSpacer(padded, above, spacer), "1\ntwo\nthree\nfour");
});

test("typing inside the spacer inserts at the end of the line above", () => {
  const typed = `${padded.slice(0, 9)}x${padded.slice(9)}`;
  assert.equal(stripLineSpacer(padded, typed, spacer), "one\ntwox\nthree\nfour");
});

test("backspace at the line below the spacer joins it to the error line", () => {
  const deleted = padded.slice(0, 11) + padded.slice(12);
  assert.equal(stripLineSpacer(padded, deleted, spacer), "one\ntwothree\nfour");
});

test("selection delete spanning the spacer keeps the real parts straight", () => {
  const deleted = padded.slice(0, 5) + padded.slice(14);
  assert.equal(stripLineSpacer(padded, deleted, spacer), "one\ntree\nfour");
});

test("unchanged padded text returns the real text", () => {
  assert.equal(stripLineSpacer(padded, padded, spacer), source);
});

test("stacked spacers map offsets and strip edits", () => {
  const text = "one\ntwo\nthree\nfour";
  const spacers = [spacerForLine(text, 2, 4), spacerForLine(text, 2, 16), spacerForLine(text, 4, 2)];
  const paddedText = insertLineSpacers(text, spacers);
  assert.equal(paddedText, `one\ntwo${"\n".repeat(20)}\nthree\nfour\n\n`);
  for (const offset of [0, 3, 7, 8, 13, text.length]) {
    assert.equal(paddedOffsetToReal(realOffsetToPadded(offset, spacers), spacers), offset);
  }
  assert.equal(paddedOffsetToReal(20, spacers), 7);
  assert.equal(stripLineSpacers(paddedText, paddedText, spacers), text);
  assert.equal(stripLineSpacers(paddedText, `${paddedText}!`, spacers), `${text}!`);
  assert.equal(stripLineSpacers(paddedText, `x${paddedText}`, spacers), `x${text}`);
});

test("calledFunctionAt finds calls, not declarations or strings", () => {
  const text = [
    "const total = clampScore(score);",
    "await api.feed(page.value);",
    "const item = makeItem<Todo>(input);",
    "function clampScore(value) { return value; }",
    "if (ready) loadFeed();",
    "const label = \"loadFeed()\";",
    "// loadFeed()",
    "const plain = total;",
  ].join("\n");
  assert.deepEqual(calledFunctionAt(text, text.indexOf("clampScore") + 2), {
    name: "clampScore",
    start: text.indexOf("clampScore"),
    end: text.indexOf("clampScore") + "clampScore".length,
    line: 1,
  });
  assert.equal(calledFunctionAt(text, text.indexOf("feed") + 1)?.name, "feed");
  assert.equal(calledFunctionAt(text, text.indexOf("makeItem") + 1)?.name, "makeItem");
  assert.equal(calledFunctionAt(text, text.lastIndexOf("clampScore") + 1), null);
  assert.equal(calledFunctionAt(text, text.indexOf("if") + 1), null);
  assert.equal(calledFunctionAt(text, text.indexOf("loadFeed();") + 1)?.name, "loadFeed");
  assert.equal(calledFunctionAt(text, text.indexOf('"loadFeed') + 2), null);
  assert.equal(calledFunctionAt(text, text.indexOf("// loadFeed") + 4), null);
  assert.equal(calledFunctionAt(text, text.lastIndexOf("total") + 1), null);

  const vue = '<button @click="loadFeed">Load</button>\n<button @click="select(post)">Pick</button>';
  assert.equal(calledFunctionAt(vue, vue.indexOf("loadFeed") + 1)?.name, "loadFeed");
  assert.equal(calledFunctionAt(vue, vue.indexOf("select") + 1)?.name, "select");
  assert.equal(calledFunctionAt(vue, vue.indexOf("post") + 1), null);

  const method = "class Feed {\n\tasync loadFeed() { return 1; }\n}";
  assert.equal(calledFunctionAt(method, method.indexOf("loadFeed") + 1), null);
});

test("editorOffsetAtPoint maps mouse cells through tabs and scroll", () => {
  const text = "one\n\ttwo()\nthree";
  const metrics = {
    scrollLeft: 0, scrollTop: 0, lineHeight: 20,
    paddingTop: 12, paddingLeft: 14, charWidth: 10, tabSize: 4,
  };
  // Second line, tab to column 4, then t/w/o at columns 4/5/6.
  assert.equal(editorOffsetAtPoint(text, 14 + 55, 12 + 25, metrics), text.indexOf("two") + 1);
  assert.equal(editorOffsetAtPoint(text, 14 + 75, 12 + 25, metrics), text.indexOf("two") + 3);
  assert.equal(editorOffsetAtPoint(text, 14 + 500, 12 + 25, metrics), null);
  assert.equal(editorOffsetAtPoint(text, 4, 12 + 25, metrics), null);
  assert.equal(
    editorOffsetAtPoint(text, 14 + 55, 12 + 5, { ...metrics, scrollTop: 20 }),
    text.indexOf("two") + 1,
  );
});

test("peek hover range flags only the called name", () => {
  const text = "loadFeed(); loadMore();";
  const lines = tokensByLineWithMatches(text, [], -1, { start: 0, end: 8 });
  assert.equal(lines[0].find((token) => token.peekHover)?.text, "loadFeed");
  assert.equal(lines[0].filter((token) => token.peekHover).length, 1);
});

test("code actions default to Alt+Enter and migrate the old Ctrl+. default", () => {
  assert.equal(defaultShortcuts.codeActions, "alt+enter");
  assert.equal(formatBinding(defaultShortcuts.codeActions), "Alt+Enter");
  assert.equal(
    bindingFromEvent({ key: "Enter", ctrlKey: false, metaKey: false, altKey: true, shiftKey: false }),
    "alt+enter",
  );
  assert.equal(
    matchesBinding(
      { key: "Enter", ctrlKey: false, metaKey: false, altKey: true, shiftKey: false },
      defaultShortcuts.codeActions,
    ),
    true,
  );
  assert.equal(
    matchesBinding(
      { key: "Enter", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
      defaultShortcuts.codeActions,
    ),
    false,
  );

  const migrated = sanitizeShortcuts({ codeActions: "ctrl+.", find: "ctrl+shift+f" });
  assert.equal(migrated.codeActions, "alt+enter");
  assert.equal(migrated.find, "ctrl+shift+f");

  const custom = sanitizeShortcuts({ codeActions: "ctrl+shift+enter", save: 42 });
  assert.equal(custom.codeActions, "ctrl+shift+enter");
  assert.equal(sanitizeShortcuts({ codeActions: "ctrl+." }, false).codeActions, "ctrl+.");
  assert.equal(custom.save, defaultShortcuts.save);
  assert.deepEqual(sanitizeShortcuts(null), defaultShortcuts);
});


test("type check catches loading.value = \"potato\" on ref(false) at its file line", () => {
  // Feed.vue-shaped: template first, script after, assignment on line 114.
  const lines = [
    "<template><main>{{ posts.length }}</main></template>",
    "<script setup lang=\"ts\">",
    "const loading = ref(false);",
    "const page = ref<number>(1);",
    "let count: number = 0;",
    "const label: string = \"feed\";",
    "const ready: Ref<boolean> = ref(false);",
    "async function loadFeed() {",
  ];
  while (lines.length < 113) lines.push(`  // filler ${lines.length}`);
  lines.push("  loading.value = \"potato\";"); // line 114
  lines.push(
    "  page.value = \"2\";",
    "  count = true;",
    "  label = 3;",
    "  ready.value = \"yes\";",
    "  loading.value = false;",
    "  page.value = 2;",
    "}",
    "</script>",
  );
  const issues = findTypeMismatches(lines.join("\n"));
  assert.deepEqual(
    issues.map((issue) => [issue.line, issue.target, issue.expected, issue.actual]),
    [
      [114, "loading.value", "boolean", "string"],
      [115, "page.value", "number", "string"],
      [116, "count", "number", "boolean"],
      [117, "label", "string", "number"],
      [118, "ready.value", "boolean", "string"],
    ],
  );
  assert.equal(issues[0].message, "loading.value is boolean, but \"potato\" is string.");
});

test("type check catches declaration initializers and leaves unsure code alone", () => {
  const source = [
    "const count: number = \"potato\";",
    "const loading = ref<boolean>(\"potato\");",
    "const maybe = ref<boolean | null>(null);",
    "maybe.value = null;",
    "maybe.value = true;",
    "let either: boolean | string = true;",
    "either = \"ok\";",
    "const name = ref(\"feed\");",
    "if (name.value === 3) {}",
    "// name.value = 3;",
    "const note = \"name.value = 3\";",
    "state.loading = \"potato\";",
    "loading.value = computeValue();",
  ].join("\n");
  assert.deepEqual(
    findTypeMismatches(source).map((issue) => [issue.line, issue.target]),
    [[1, "count"], [2, "loading.value"]],
  );
});

test("annotation line mapping accounts for the Vue script offset", async () => {
  const { annotationDisplayLine } = await import("./editor.ts");
  // Feed component block: script tag at file line 74, code shown from
  // there (blank first line, imports on display line 2). The potato
  // assignment at file line 114 is display line 41.
  assert.equal(annotationDisplayLine(114, { startLine: 74, endLine: 161 }, 88), 41);
  assert.equal(annotationDisplayLine(75, { startLine: 74, endLine: 161 }, 88), 2);
  assert.equal(annotationDisplayLine(10, { startLine: 74, endLine: 161 }, 88), -1);
  assert.equal(annotationDisplayLine(200, { startLine: 74, endLine: 161 }, 88), -1);
  assert.equal(annotationDisplayLine(114, null, 200), 114);
});

test("lint keeps Vue imports inside <script setup>, not at file top", async () => {
  const { defaultLint, lintCode } = await import("./editor.ts");
  const feed = [
    "<template><main>{{ posts.length }}</main></template>",
    "",
    '<script setup lang="ts">',
    'import { ref } from "vue";',
    'import { useAuth } from "../stores/auth";',
    "const auth = useAuth();",
    "</script>",
    "",
  ].join("\n");
  assert.equal(lintCode(feed, defaultLint), feed);
});

test("lint moves stray imports above the template back into the script", async () => {
  const { defaultLint, lintCode } = await import("./editor.ts");
  // The broken Feed.vue shape: imports at lines 1-2, script far below.
  const broken = [
    'import { ref } from "vue";',
    'import { useAuth } from "../stores/auth";',
    "",
    "<template><main>{{ posts.length }}</main></template>",
    "",
    '<script setup lang="ts">',
    "const auth = useAuth();",
    "const loading = ref(false);",
    "</script>",
    "",
  ].join("\n");
  const fixed = lintCode(broken, defaultLint);
  assert.equal(fixed, [
    "<template><main>{{ posts.length }}</main></template>",
    "",
    '<script setup lang="ts">',
    'import { ref } from "vue";',
    'import { useAuth } from "../stores/auth";',
    "const auth = useAuth();",
    "const loading = ref(false);",
    "</script>",
    "",
  ].join("\n"));
  assert.equal(lintCode(fixed, defaultLint), fixed);
});

test("lint moves a late import to the top of its script section only", async () => {
  const { defaultLint, lintCode } = await import("./editor.ts");
  const source = [
    "<template><main /></template>",
    "<script setup>",
    "const auth = useAuth();",
    'import { useAuth } from "../stores/auth";',
    "</script>",
    "",
  ].join("\n");
  assert.equal(lintCode(source, defaultLint), [
    "<template><main /></template>",
    "<script setup>",
    'import { useAuth } from "../stores/auth";',
    "const auth = useAuth();",
    "</script>",
    "",
  ].join("\n"));
});

test("lint still moves imports to the top of a plain file", async () => {
  const { defaultLint, lintCode } = await import("./editor.ts");
  const source = 'const x = 1;\nimport { y } from "./y";\n';
  assert.equal(lintCode(source, defaultLint), 'import { y } from "./y";\n\nconst x = 1;\n');
  const alreadyTop = 'import { y } from "./y";\n\nconst x = 1;\n';
  assert.equal(lintCode(alreadyTop, defaultLint), alreadyTop);
});

test("insertImportStatement and appendCodeToFile stay inside the script", async () => {
  const { appendCodeToFile, insertImportStatement } = await import("./editor.ts");
  const feed = [
    "<template><main /></template>",
    '<script setup lang="ts">',
    'import { ref } from "vue";',
    "const loading = ref(false);",
    "</script>",
    "<style>.x { color: red; }</style>",
    "",
  ].join("\n");
  assert.equal(
    insertImportStatement(feed, 'import { useAuth } from "../stores/auth";'),
    feed.replace('<script setup lang="ts">\n', '<script setup lang="ts">\nimport { useAuth } from "../stores/auth";\n'),
  );
  assert.equal(
    appendCodeToFile(feed, "const page = ref(1);"),
    feed.replace("const loading = ref(false);\n</script>", "const loading = ref(false);\n\nconst page = ref(1);\n</script>"),
  );
  assert.equal(insertImportStatement("const x = 1;\n", 'import { y } from "./y";'), 'import { y } from "./y";\nconst x = 1;\n');
  assert.equal(appendCodeToFile("const x = 1;\n", "const y = 2;"), "const x = 1;\n\nconst y = 2;\n");
});

test("stray repair dedupes against the script and itself", async () => {
  const { defaultLint, lintCode, repairStrayImports } = await import("./editor.ts");
  // Broken Feed.vue shape, with useAuth already inside the script and the
  // stray ref import written twice above the template.
  const broken = [
    'import { ref } from "vue";',
    "import {useAuth} from '../stores/auth'",
    'import { ref } from "vue";',
    "",
    "<template><main>{{ posts.length }}</main></template>",
    "",
    '<script setup lang="ts">',
    'import { useAuth } from "../stores/auth";',
    "const auth = useAuth();",
    "const loading = ref(false);",
    "</script>",
    "",
  ].join("\n");
  const fixed = [
    "<template><main>{{ posts.length }}</main></template>",
    "",
    '<script setup lang="ts">',
    'import { ref } from "vue";',
    'import { useAuth } from "../stores/auth";',
    "const auth = useAuth();",
    "const loading = ref(false);",
    "</script>",
    "",
  ].join("\n");
  assert.equal(repairStrayImports(broken), fixed);
  assert.equal(lintCode(broken, defaultLint), fixed);
  assert.equal(repairStrayImports(fixed), fixed);
});

test("stray repair runs with Imports first off, script order kept", async () => {
  const { defaultLint, lintCode } = await import("./editor.ts");
  const broken = [
    'import { ref } from "vue";',
    "",
    "<template><main /></template>",
    "<script setup>",
    "const auth = useAuth();",
    'import { useAuth } from "../stores/auth";',
    "const loading = ref(false);",
    "</script>",
    "",
  ].join("\n");
  // The stray moves inside; the script's own late import is not reordered.
  assert.equal(lintCode(broken, { ...defaultLint, importsFirst: false }), [
    "<template><main /></template>",
    "<script setup>",
    'import { ref } from "vue";',
    "const auth = useAuth();",
    'import { useAuth } from "../stores/auth";',
    "const loading = ref(false);",
    "</script>",
    "",
  ].join("\n"));
});

test("import-shaped template and comment text is not a stray import", async () => {
  const { defaultLint, lintCode, repairStrayImports } = await import("./editor.ts");
  const feed = [
    "<!-- import { example } from \"./example\"; -->",
    "<template>",
    "\t<pre>",
    'import { example } from "./example";',
    "\t</pre>",
    "\t<template v-if=\"ready\"><main /></template>",
    "</template>",
    '<script setup lang="ts">',
    'import { ref } from "vue";',
    "const ready = ref(true);",
    "</script>",
    "",
  ].join("\n");
  assert.equal(repairStrayImports(feed), feed);
  assert.equal(lintCode(feed, defaultLint), feed);
});

test("find matches keep syntax token classes", async () => {
  const { findMatches, tokensByLineWithMatches } = await import("./editor.ts");
  const text = 'const label = "fun";\nfunction run() {}';
  const matches = findMatches(text, "fun", { caseSensitive: false, wholeWord: false, regex: false });
  const lines = tokensByLineWithMatches(text, matches, 0);
  const flat = lines.flat();
  // Reassembled text is unchanged and matched pieces keep their class.
  assert.equal(lines.map((line) => line.map((token) => token.text).join("")).join("\n"), text);
  const matched = flat.filter((token) => token.match);
  assert.ok(matched.some((token) => token.className === "tok-string" && token.currentMatch));
  assert.ok(matched.some((token) => token.className === "tok-keyword"));
});

test("lint leaves alignment, template literals, and <pre> whitespace alone", async () => {
  const { defaultLint, lintCode } = await import("./editor.ts");
  const spaces = { ...defaultLint, indentStyle: "spaces", indentWidth: 2, importsFirst: false };
  const source = [
    "<template>",
    "  <v-text-field",
    "       label=\"aligned\"",
    "  />",
    "  <pre>",
    "   keep   ",
    "  </pre>",
    "</template>",
    "<script setup>",
    "const text = `first",
    "   keep   ",
    "`;",
    "  const ok = true;",
    "</script>",
    "",
  ].join("\n");
  assert.equal(lintCode(source, spaces), source);
});

test("highlighting follows the file: C++ and GDScript rules", async () => {
  const { highlightCode, highlightKind } = await import("./editor.ts");
  assert.equal(highlightKind("Player.cpp"), "cpp");
  assert.equal(highlightKind("player.gd"), "gdscript");
  assert.equal(highlightKind("App.tsx"), "script");
  const cpp = highlightCode("#include <vector>\nclass Player { public: int hp; };\n", "Player.cpp");
  assert.ok(cpp.some((t) => t.text.includes("#include") && t.className === "tok-keyword"));
  assert.ok(cpp.some((t) => t.text === "class" && t.className === "tok-keyword"));
  assert.ok(cpp.some((t) => t.text === "int" && t.className === "tok-keyword"));
  const gd = highlightCode("# comment\n@export var speed := 10\nfunc _ready():\n\t$Sprite2D.show()\n", "player.gd");
  assert.ok(gd.some((t) => t.text === "# comment" && t.className === "tok-comment"));
  assert.ok(gd.some((t) => t.text === "@export" && t.className === "tok-keyword"));
  assert.ok(gd.some((t) => t.text === "func" && t.className === "tok-keyword"));
  assert.ok(gd.some((t) => t.text === "$Sprite2D" && t.className === "tok-property"));
  // JSON keys are properties, string values stay strings, numbers
  // and literals keep their editor colours (network bodies reuse this).
  const json = highlightCode('{"title": "cat", "done": true, "count": 2}', "body.json");
  assert.ok(json.some((t) => t.text === '"title"' && t.className === "tok-property"));
  assert.ok(json.some((t) => t.text === '"cat"' && t.className === "tok-string"));
  assert.ok(json.some((t) => t.text === "2" && t.className === "tok-number"));
});

test("undefined call flagged on save shape, declared/global/member not", () => {
  const src = "async function api(p){ const r = await feeeetch(p); return fetch(p); }\nconst x = helper(1); function helper(a){ return a; }\nconst o = { run(){ return 1; } }; o.run();";
  assert.deepEqual(findUndefinedCalls(src).map((i) => [i.name, i.line]), [["feeeetch", 1]]);
});

test("undefined call: async arrow is reserved, not a call (toggleDone shape)", () => {
  const src = [
    "async function toggleDone(id, done) {",
    "  await guard(async () => {",
    "    await api(`/api/todos/${id}`, { method: 'PATCH' });",
    "  });",
    "}",
    "function guard(fn) { return fn(); }",
    "async function api(path) { return fetch(path); }",
    "const run = async (x) => x + 1;",
    "class Store { async save() { return 1; } get size() { return 0; } }",
  ].join("\n");
  assert.deepEqual(findUndefinedCalls(src, "public/app.js"), []);
  assert.deepEqual(findUndefinedCalls(src), []);
  const broken = src.replace("fetch(path)", "feeeetch(path)");
  assert.deepEqual(
    findUndefinedCalls(broken, "public/app.js").map((i) => [i.name, i.line]),
    [["feeeetch", 7]],
  );
});

test("undefined call: reserved words and builtins per language via registry", () => {
  const cases = [
    ["main.py", [
      "import os",
      "async def load(path):",
      "    async with open(path) as handle:",
      "        data = await handle.read()",
      "    print(len(data), os.getcwd())",
      "    return [transform(item) for item in data]",
      "def transform(item):",
      "    return str(item)",
      "run = lambda value: transform(value)",
    ].join("\n"), []],
    ["main.py", "async def load():\n    return await feeeetch()\n", [["feeeetch", 2]]],
    ["main.go", [
      "package main",
      "import \"fmt\"",
      "func worker(done chan bool) { done <- true }",
      "func main() {",
      "  items := make([]string, 0)",
      "  defer fmt.Println(len(items))",
      "  go worker(make(chan bool))",
      "  if len(items) > 0 { println(items[0]) }",
      "}",
    ].join("\n"), []],
    ["main.go", "package main\nfunc main() { feeeetch() }\n", [["feeeetch", 2]]],
    ["src/main.rs", [
      "async fn load() -> Option<String> { Some(String::new()) }",
      "fn main() {",
      "  let mut items = Vec::new();",
      "  items.push(1);",
      "  match load() { Some(value) => println!(\"{}\", value), None => {} }",
      "  if let Ok(value) = parse() { drop(value); }",
      "}",
      "fn parse() -> Result<i32, String> { Ok(1) }",
    ].join("\n"), []],
    ["src/main.rs", "fn main() { feeeetch(); }\n", [["feeeetch", 1]]],
    ["Player.cpp", [
      "#include <vector>",
      "static int count() { return sizeof(int); }",
      "int main() {",
      "  std::vector<int> items;",
      "  auto total = static_cast<long>(count());",
      "  if (total > 0) { printf(\"%ld\", total); }",
      "  return 0;",
      "}",
    ].join("\n"), []],
    ["Player.cpp", "int main() { return feeeetch(); }\n", [["feeeetch", 1]]],
    ["player.gd", [
      "extends Node",
      "func _ready():",
      "  await get_tree().create_timer(1.0).timeout",
      "  print(len([1, 2]))",
      "  for index in range(3):",
      "    print(index)",
    ].join("\n"), []],
    ["Main.java", [
      "public class Main {",
      "  public static void main(String[] args) {",
      "    System.out.println(args.length);",
      "    var total = helper(1);",
      "  }",
      "  static int helper(int value) { return value * 2; }",
      "}",
    ].join("\n"), []],
  ];
  for (const [file, src, expected] of cases) {
    assert.deepEqual(
      findUndefinedCalls(src, file).map((i) => [i.name, i.line]),
      expected, file,
    );
  }
});

test("undefined call: data, docs, and unknown files are not checked", () => {
  assert.deepEqual(findUndefinedCalls("{\"run\": \"feeeetch()\"}", "data.json"), []);
  assert.deepEqual(findUndefinedCalls("# Notes\n\nCall feeeetch() here.\n", "README.md"), []);
  assert.deepEqual(findUndefinedCalls("feeeetch()", "notes.txt"), []);
  assert.deepEqual(findUndefinedCalls("<p>feeeetch()</p>", "index.html"), []);
});

test("undefined call: Vue macros, Svelte runes, Zig @builtins are built in", () => {
  const vue = [
    "<template><p>{{ label }}</p></template>",
    "<script setup lang=\"ts\">",
    "const props = withDefaults(defineProps({ label: String }), { label: 'x' });",
    "const emit = defineEmits(['save']);",
    "defineExpose({ props });",
    "defineOptions({ name: 'Card' });",
    "const model = defineModel();",
    "const slots = defineSlots();",
    "</script>",
  ].join("\n");
  assert.deepEqual(findUndefinedCalls(vue, "src/Card.vue"), []);

  const svelte = [
    "<script>",
    "let count = $state(0);",
    "let doubled = $derived(count * 2);",
    "$effect(() => { $inspect(count); });",
    "let { label = $bindable() } = $props();",
    "let host = $host();",
    "</script>",
  ].join("\n");
  assert.deepEqual(findUndefinedCalls(svelte, "src/Card.svelte"), []);

  const zig = [
    "const std = @import(\"std\");",
    "pub fn main() void {",
    "    const count: u32 = @intCast(3);",
    "    _ = @sizeOf(u32);",
    "    @compileLog(count);",
    "    if (count == 0) @panic(\"empty\");",
    "}",
  ].join("\n");
  assert.deepEqual(findUndefinedCalls(zig, "src/main.zig"), []);

  // The same names outside their framework/language still flag, and a
  // plain undefined call in Zig still flags: the exemption is scoped.
  assert.deepEqual(
    findUndefinedCalls("const props = defineProps({});", "src/card.ts").map((issue) => issue.name),
    ["defineProps"],
  );
  assert.deepEqual(
    findUndefinedCalls("let count = $state(0);", "src/card.ts").map((issue) => issue.name),
    ["$state"],
  );
  assert.deepEqual(
    findUndefinedCalls("pub fn main() void { feeeetch(); }", "src/main.zig").map((issue) => issue.name),
    ["feeeetch"],
  );
});

test("definitionSymbolAt finds imports, module paths, and template symbols", () => {
  const routes = [
    'import { TabComponent } from "./tab/tab.component";',
    "export const routes = [{ path: \"tab\", component: TabComponent }];",
    "const label = \"TabComponent\";",
    "// TabComponent in a comment",
  ].join("\n");
  assert.equal(
    definitionSymbolAt(routes, routes.indexOf("TabComponent") + 2)?.name,
    "TabComponent",
  );
  assert.equal(
    definitionSymbolAt(routes, routes.indexOf("./tab") + 3)?.name,
    "./tab/tab.component",
  );
  assert.equal(
    definitionSymbolAt(routes, routes.lastIndexOf("component: TabComponent") + 13)?.name,
    "TabComponent",
  );
  assert.equal(definitionSymbolAt(routes, routes.indexOf('"TabComponent"') + 2), null);
  assert.equal(definitionSymbolAt(routes, routes.indexOf("// TabComponent") + 4), null);
  assert.equal(definitionSymbolAt(routes, routes.indexOf("import") + 2), null);
  assert.equal(definitionSymbolAt(routes, routes.indexOf("const") + 2), null);

  const template = '<app-tab *ngIf="ready" [title]="heading" (click)="save()">{{ heading }}</app-tab><p>text</p>';
  const at = (needle) => definitionSymbolAt(template, template.indexOf(needle) + 1, { template: true })?.name;
  assert.equal(at("app-tab"), "app-tab");
  assert.equal(at("ngIf"), "ngIf");
  assert.equal(at("title"), "title");
  assert.equal(at("heading"), "heading");
  assert.equal(at("save"), "save");
  assert.equal(definitionSymbolAt(template, template.indexOf("<p>") + 1, { template: true }), null);
});
