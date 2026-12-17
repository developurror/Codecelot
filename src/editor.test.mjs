import assert from "node:assert/strict";
import test from "node:test";
import {
  findTypeMismatches,
  insertLineSpacer,
  paddedOffsetToReal,
  realOffsetToPadded,
  spacerForLine,
  stripLineSpacer,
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
