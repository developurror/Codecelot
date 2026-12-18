import assert from "node:assert/strict";
import test from "node:test";
import {
  applyFileBasics,
  buildConnections,
  classifyConfigPath,
  editorConfigGlobMatch,
  editorConfigProperties,
  effectiveEditorSettings,
  importSpecifiers,
  parseEditorConfig,
  parseJsonc,
  resolveImportPath,
  treeWireMinWidth,
  nearestTsConfig,
  nearestViteConfig,
  treeWirePaths,
  tsConfigInfo,
  viteConfigInfo,
} from "./languageSupport.ts";

const fallbackLint = {
  indentStyle: "tabs",
  indentWidth: 2,
  importsFirst: true,
  trimTrailing: true,
  applyWhileTyping: false,
};

function config(kind, path, content = "") {
  return { kind, label: kind, path, detail: "", content };
}

test("classifyConfigPath recognises the existing conventions", () => {
  assert.equal(classifyConfigPath(".editorconfig").kind, "editorconfig");
  assert.equal(classifyConfigPath("client/tsconfig.json").kind, "tsconfig");
  assert.equal(classifyConfigPath("jsconfig.json").label, "JavaScript config");
  assert.equal(classifyConfigPath(".vscode/settings.json").kind, "vscode");
  assert.equal(classifyConfigPath("eslint.config.mjs").label, "ESLint flat config");
  assert.equal(classifyConfigPath(".eslintrc.json").label, "ESLint legacy config");
  assert.equal(classifyConfigPath(".prettierrc").kind, "prettier");
  assert.equal(classifyConfigPath("prettier.config.js").kind, "prettier");
  assert.equal(classifyConfigPath("biome.jsonc").kind, "biome");
  assert.equal(classifyConfigPath("client/vite.config.ts").kind, "vite");
  assert.equal(classifyConfigPath(".stylelintrc.yml").kind, "stylelint");
  assert.equal(classifyConfigPath("AGENTS.md").kind, "agent-markdown");
  assert.equal(classifyConfigPath("CLAUDE.md").kind, "agent-markdown");
  assert.equal(classifyConfigPath(".cursor/rules/style.mdc").kind, "agent-markdown");
  assert.equal(classifyConfigPath(".github/muse-instructions.md").kind, "agent-markdown");
  assert.equal(classifyConfigPath("skills/testing.md").kind, "agent-markdown");
  assert.equal(classifyConfigPath("src/main.ts"), null);
  assert.equal(classifyConfigPath("README.md"), null);
});

test("parseJsonc handles comments and trailing commas", () => {
  const parsed = parseJsonc(`{
    // a comment
    "compilerOptions": { "strict": true, /* block */ "target": "ES2022", },
  }`);
  assert.equal(parsed.compilerOptions.strict, true);
  assert.equal(parsed.compilerOptions.target, "ES2022");
  assert.equal(parseJsonc("{nope"), null);
});

test("editorconfig globs match the documented shapes", () => {
  assert.ok(editorConfigGlobMatch("*", "src/main.ts"));
  assert.ok(editorConfigGlobMatch("*.{ts,vue}", "src/views/Feed.vue"));
  assert.ok(!editorConfigGlobMatch("*.{ts,vue}", "src/main.js"));
  assert.ok(editorConfigGlobMatch("src/**", "src/a/b.ts"));
  assert.ok(!editorConfigGlobMatch("src/**", "server/a.ts"));
  assert.ok(editorConfigGlobMatch("Makefile", "tools/Makefile"));
  assert.ok(editorConfigGlobMatch("*.{1..3}.txt", "a.2.txt"));
  assert.ok(!editorConfigGlobMatch("*.{1..3}.txt", "a.9.txt"));
  assert.ok(editorConfigGlobMatch("[!a]*.ts", "b.ts"));
  assert.ok(!editorConfigGlobMatch("[!a]*.ts", "a.ts"));
});

test("editorconfig merges nearest folder, later section, root stops upward", () => {
  const configs = [
    config("editorconfig", ".editorconfig", [
      "root = true",
      "[*]",
      "indent_style = space",
      "indent_size = 2",
      "[*.md]",
      "trim_trailing_whitespace = false",
    ].join("\n")),
    config("editorconfig", "client/.editorconfig", [
      "[*.{ts,vue}]",
      "indent_size = 4",
      "end_of_line = crlf",
    ].join("\n")),
  ];
  const properties = editorConfigProperties(configs, "client/src/main.ts");
  assert.equal(properties.indent_style.value, "space");
  assert.equal(properties.indent_style.source, ".editorconfig");
  assert.equal(properties.indent_size.value, "4");
  assert.equal(properties.indent_size.source, "client/.editorconfig");
  assert.equal(properties.end_of_line.value, "crlf");
  const markdown = editorConfigProperties(configs, "README.md");
  assert.equal(markdown.trim_trailing_whitespace.value, "false");

  const rooted = [
    config("editorconfig", ".editorconfig", "[*]\nindent_size = 8\n"),
    config("editorconfig", "client/.editorconfig", "root = true\n[*]\nindent_style = tab\n"),
  ];
  const inside = editorConfigProperties(rooted, "client/src/main.ts");
  assert.equal(inside.indent_style.value, "tab");
  assert.equal(inside.indent_size, undefined);
});

test("parseEditorConfig reads root and sections", () => {
  const file = parseEditorConfig(".editorconfig", "# hi\nroot = true\n\n[*]\nindent_style = tab ; comment\n");
  assert.equal(file.root, true);
  assert.equal(file.sections[0].properties.indent_style, "tab");
});

test("effective settings layer tsconfig, vscode, then editorconfig with sources", () => {
  const configs = [
    config("tsconfig", "tsconfig.json", JSON.stringify({
      compilerOptions: { newLine: "crlf", strict: true },
    })),
    config("vscode", ".vscode/settings.json", JSON.stringify({
      "editor.tabSize": 4,
      "editor.insertSpaces": true,
      "files.insertFinalNewline": true,
      "[typescript]": { "editor.tabSize": 3 },
    })),
    config("editorconfig", ".editorconfig", "[*]\nindent_size = 2\ntrim_trailing_whitespace = false\n"),
  ];
  const effective = effectiveEditorSettings(configs, "src/main.ts", fallbackLint, true);
  assert.equal(effective.lint.indentStyle, "spaces");
  assert.equal(effective.sources.indentStyle, ".vscode/settings.json");
  // EditorConfig indent_size wins over the VS Code tab size.
  assert.equal(effective.lint.indentWidth, 2);
  assert.equal(effective.sources.indentWidth, ".editorconfig");
  assert.equal(effective.lint.trimTrailing, false);
  assert.equal(effective.endOfLine, "crlf");
  assert.equal(effective.sources.endOfLine, "tsconfig.json");
  assert.equal(effective.insertFinalNewline, true);

  const off = effectiveEditorSettings(configs, "src/main.ts", fallbackLint, false);
  assert.equal(off.lint.indentStyle, "tabs");
  assert.equal(off.endOfLine, "");
});

test("applyFileBasics honours eol and final newline", () => {
  const crlf = { lint: fallbackLint, endOfLine: "crlf", insertFinalNewline: true, sources: {} };
  assert.equal(applyFileBasics("a\nb", crlf), "a\r\nb\r\n");
  const bare = { lint: fallbackLint, endOfLine: "lf", insertFinalNewline: false, sources: {} };
  assert.equal(applyFileBasics("a\r\nb\r\n\r\n", bare), "a\nb");
  const untouched = { lint: fallbackLint, endOfLine: "", insertFinalNewline: null, sources: {} };
  assert.equal(applyFileBasics("a\r\nb", untouched), "a\nb");
});

test("tsconfig aliases and baseUrl resolve imports", () => {
  const info = tsConfigInfo(config("tsconfig", "client/tsconfig.json", JSON.stringify({
    compilerOptions: {
      baseUrl: ".",
      paths: { "@/*": ["src/*"], "@lib": ["src/lib/index.ts"] },
    },
  })));
  const paths = new Set([
    "client/src/api.ts",
    "client/src/lib/index.ts",
    "client/src/views/Feed.vue",
    "client/src/stores/auth.ts",
  ]);
  assert.equal(resolveImportPath("client/src/views/Feed.vue", "@/api", paths, info), "client/src/api.ts");
  assert.equal(resolveImportPath("client/src/views/Feed.vue", "@lib", paths, info), "client/src/lib/index.ts");
  assert.equal(resolveImportPath("client/src/views/Feed.vue", "../stores/auth", paths, info), "client/src/stores/auth.ts");
  assert.equal(resolveImportPath("client/src/views/Feed.vue", "../stores/auth.js", paths, info), "client/src/stores/auth.ts");
  assert.equal(resolveImportPath("client/src/views/Feed.vue", "vue", paths, info), "");
  assert.equal(resolveImportPath("client/src/views/Feed.vue", "./Missing", paths, info), "");
});

test("importSpecifiers keeps imported and local names apart", () => {
  assert.deepEqual(
    importSpecifiers('import Feed, { loadFeed as load, type Post } from "./Feed.vue";'),
    [
      { imported: "loadFeed", local: "load" },
      { imported: "Post", local: "Post" },
      { imported: "default", local: "Feed" },
    ],
  );
  assert.deepEqual(importSpecifiers('import * as api from "./api";'), [{ imported: "*", local: "api" }]);
  assert.deepEqual(importSpecifiers('import "./styles.css";'), []);
});

test("connections wire TS and Vue imports, aliases, defaults, re-exports", () => {
  const files = [
    {
      path: "client/src/api.ts",
      text: "export const api = { feed() { return []; } };\nexport interface Post { id: number }\n",
    },
    {
      path: "client/src/views/Feed.vue",
      text: [
        "<template><div /></template>",
        "<script setup>",
        'import { api } from "@/api";',
        'import PostCard from "../components/PostCard.vue";',
        "function loadFeed() { return api.feed(); }",
        "</script>",
      ].join("\n"),
    },
    {
      path: "client/src/components/PostCard.vue",
      text: "<template><article /></template>\n<script setup>\nconst props = defineProps({ post: Object });\n</script>\n",
    },
    {
      path: "client/src/index.ts",
      text: 'export { api } from "./api";\nexport * from "./stores/auth";\n',
    },
    {
      path: "client/src/stores/auth.ts",
      text: "export const useAuth = () => ({});\n",
    },
  ];
  const configs = [
    config("tsconfig", "client/tsconfig.json", JSON.stringify({
      compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } },
    })),
  ];
  const { rows, byFile } = buildConnections(files, configs);
  const labels = rows.map((row) => row.label);
  assert.ok(labels.some((label) => label.includes("Feed.vue → imports api from client/src/api.ts")), labels.join("\n"));
  assert.ok(labels.some((label) => label.includes("PostCard (default) from client/src/components/PostCard.vue")), labels.join("\n"));
  assert.ok(labels.some((label) => label.includes("index.ts → re-exports api from client/src/api.ts")), labels.join("\n"));
  assert.ok(labels.some((label) => label.includes("re-exports * from client/src/stores/auth.ts")), labels.join("\n"));
  assert.deepEqual(byFile.get("client/src/api.ts").importedBy.sort(), [
    "client/src/index.ts",
    "client/src/views/Feed.vue",
  ]);
  assert.ok(byFile.get("client/src/api.ts").exportedNames.includes("api"));
  assert.ok(byFile.get("client/src/components/PostCard.vue").exportedNames.includes("default"));
});

test("tree wires run in the tree gutter and hide on a slim panel", () => {
  const rows = [
    { key: "a", kind: "import", label: "main.js imports crudConfirmation from toast.js", fromFile: "src/main.js", toFile: "src/toast.js", blockName: "crudConfirmation" },
    // Same pair again (another import statement) must not double-draw.
    { key: "a2", kind: "import", label: "main.js imports showCrudToast from toast.js", fromFile: "src/main.js", toFile: "src/toast.js", blockName: "showCrudToast" },
    { key: "b", kind: "test", label: "main.test.js tests validateTitle", fromFile: "src/main.test.js", toFile: "src/main.js", blockName: "validateTitle" },
    // Endpoint not visible in the tree (collapsed/filtered): no wire.
    { key: "c", kind: "import", label: "main.js imports x from hidden.js", fromFile: "src/main.js", toFile: "src/hidden.js", blockName: "x" },
  ];
  const centers = new Map([["src/main.js", 20], ["src/toast.js", 200], ["src/main.test.js", 260]]);
  const wires = treeWirePaths(rows, centers, 420, "src/main.js");
  assert.equal(wires.length, 2);
  const importWire = wires.find((wire) => wire.kind === "import");
  assert.equal(importWire.sourceY, 200);
  assert.equal(importWire.targetY, 20);
  assert.ok(importWire.focused);
  // Angular path: dot beside the source row, bend lane near the
  // panel's right edge, arrowhead beside the importer.
  assert.match(importWire.path, /^M 348 200 H 394 V 20 H 355$/);
  // Overlapping spans take different lanes, spread left from the edge.
  const testWire = wires.find((wire) => wire.kind === "test");
  assert.notEqual(testWire.laneX, importWire.laneX);
  assert.ok(Math.abs(testWire.laneX - importWire.laneX) >= 7);
  assert.ok(Math.min(testWire.laneX, importWire.laneX) >= 420 - 12 - 14);
  // Slim panel: no wires at all (badges remain in the rows).
  assert.deepEqual(treeWirePaths(rows, centers, treeWireMinWidth - 1, "src/main.js"), []);
  assert.ok(treeWirePaths(rows, centers, treeWireMinWidth, "src/main.js").length > 0);
});

test("tree wire endpoints hug row content, bend lanes spread from the panel edge", () => {
  const rows = [
    { key: "a", kind: "import", label: "Feed.vue imports api", fromFile: "views/Feed.vue", toFile: "api.ts", blockName: "api" },
    { key: "b", kind: "import", label: "router.ts imports Feed", fromFile: "router.ts", toFile: "views/Feed.vue", blockName: "default" },
    { key: "c", kind: "import", label: "main.ts imports router", fromFile: "main.ts", toFile: "router.ts", blockName: "default" },
  ];
  // Screenshot shape: wide panel, deepest rows' badges end near 390px,
  // shallower rows end sooner. Depth is already in contentRight.
  const anchors = new Map([
    ["views/Feed.vue", { y: 300, contentRight: 390 }],
    ["api.ts", { y: 520, contentRight: 250 }],
    ["router.ts", { y: 580, contentRight: 300 }],
    ["main.ts", { y: 550, contentRight: 260 }],
  ]);
  const wires = treeWirePaths(rows, anchors, 770, "views/Feed.vue");
  assert.equal(wires.length, 3);
  for (const wire of wires) {
    // Bend lanes run near the panel's right edge, clear of the rows.
    assert.ok(wire.laneX >= 770 - 12 - 2 * 14, `${wire.key} lane ${wire.laneX}`);
    assert.ok(wire.laneX <= 770 - 12, `${wire.key} lane ${wire.laneX}`);
  }
  // The longest span takes the edge lane itself.
  assert.equal(Math.max(...wires.map((wire) => wire.laneX)), 770 - 12);
  const feedWire = wires.find((wire) => wire.key === "a");
  // Dot and arrowhead stay beside the row content, not the edge.
  assert.equal(feedWire.sourceRight, 250);
  assert.equal(feedWire.targetRight, 390);
  assert.match(feedWire.path, /^M 254 520 H \d+ V 300 H 401$/);
  // Overlapping lanes keep readable separation, spread from the edge.
  const overlapping = wires
    .filter((wire) =>
      Math.min(wire.sourceY, wire.targetY) <= 550 && Math.max(wire.sourceY, wire.targetY) >= 550)
    .sort((left, right) => left.laneX - right.laneX);
  for (let index = 1; index < overlapping.length; index += 1) {
    assert.ok(overlapping[index].laneX - overlapping[index - 1].laneX >= 7);
  }
});

test("many overlapping tree wires spread lanes left from the edge without crossing content", () => {
  // Screenshot shape: a dozen views all importing one api file.
  const rows = [];
  const anchors = new Map([["api.ts", { y: 600, contentRight: 250 }]]);
  for (let index = 0; index < 12; index += 1) {
    rows.push({
      key: `v${index}`, kind: "import", label: `view${index} imports api`,
      fromFile: `views/view${index}.vue`, toFile: "api.ts", blockName: "api",
    });
    anchors.set(`views/view${index}.vue`, { y: 100 + index * 30, contentRight: 390 });
  }
  const wires = treeWirePaths(rows, anchors, 770, "");
  assert.equal(wires.length, 12);
  const lanes = wires.map((wire) => wire.laneX).sort((left, right) => left - right);
  // Every lane distinct, anchored at the edge, stepping left evenly.
  assert.equal(new Set(lanes).size, 12);
  assert.equal(lanes[11], 770 - 12);
  for (let index = 1; index < lanes.length; index += 1) {
    assert.equal(lanes[index] - lanes[index - 1], 14);
  }
  // Endpoints still hug the rows: dot by api.ts, arrows by the views.
  for (const wire of wires) {
    assert.equal(wire.sourceRight, 250);
    assert.equal(wire.targetRight, 390);
  }
  // In a narrower panel the lanes compress but stay right of content.
  const narrow = treeWirePaths(rows, anchors, 500, "");
  const narrowLanes = narrow.map((wire) => wire.laneX);
  assert.equal(Math.max(...narrowLanes), 500 - 12);
  assert.ok(Math.min(...narrowLanes) >= 390 + 14, `leftmost lane ${Math.min(...narrowLanes)}`);
  assert.equal(new Set(narrowLanes).size, 12);
});

test("tsconfig extends merges inherited options with origin folders", () => {
  const configs = [
    config("tsconfig", "tsconfig.base.json", JSON.stringify({
      compilerOptions: {
        strict: true, target: "ES2022", newLine: "lf",
        baseUrl: ".", paths: { "@/*": ["src/*"] },
      },
    })),
    config("tsconfig", "client/tsconfig.json", JSON.stringify({
      extends: "../tsconfig.base",
      compilerOptions: { target: "ES2020" },
    })),
  ];
  const info = nearestTsConfig(configs, "client/src/main.ts");
  assert.equal(info.strict, true);
  assert.equal(info.target, "ES2020"); // child wins
  assert.equal(info.newLine, "lf");
  // Inherited paths keep pointing at the base config's folder.
  assert.deepEqual(info.paths, { "@/*": ["src/*"] });
  const paths = new Set(["src/api.ts", "client/src/main.ts"]);
  assert.equal(resolveImportPath("client/src/main.ts", "@/api", paths, info), "src/api.ts");
});

test("tsconfig extends array, package base, cycle, and unresolved", () => {
  const configs = [
    config("tsconfig", "node_modules/@tsconfig/node20/tsconfig.json", JSON.stringify({
      compilerOptions: { strict: true, module: "NodeNext" },
    })),
    config("tsconfig", "a/tsconfig.json", JSON.stringify({
      extends: ["@tsconfig/node20", "../b/tsconfig.json", "./missing.json"],
      compilerOptions: { strict: false },
    })),
    config("tsconfig", "b/tsconfig.json", JSON.stringify({
      extends: "../a/tsconfig.json",
      compilerOptions: { target: "ES2021" },
    })),
  ];
  const info = tsConfigInfo(configs[1], configs);
  assert.equal(info.strict, false);
  assert.equal(info.module, "NodeNext");
  assert.equal(info.target, "ES2021");
  assert.deepEqual(info.unresolvedExtends, ["./missing.json"]);
  // The node_modules base is never a file's own nearest config.
  assert.equal(nearestTsConfig(configs, "src/main.ts"), null);
});

test("vite aliases parse statically in object and array form", () => {
  const objectForm = viteConfigInfo(config("vite", "client/vite.config.ts", `
    import path from "node:path";
    export default defineConfig({
      resolve: {
        alias: {
          "@": path.resolve(__dirname, "src"),
          "@lib": "/src/lib",
          dynamic: makePath("x"),
        },
      },
    });
  `));
  assert.deepEqual(objectForm.aliases.map((alias) => [alias.find, alias.replacement]), [
    ["@", "client/src"],
    ["@lib", "client/src/lib"],
  ]);
  const arrayForm = viteConfigInfo(config("vite", "vite.config.js", `
    export default {
      resolve: { alias: [
        { find: /^@\\/(.*)$/, replacement: "src/$1" },
        { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
        { find: "~", replacement: resolve(import.meta.dirname, "assets") },
      ] },
    };
  `));
  assert.equal(arrayForm.aliases.length, 3);
  const paths = new Set(["src/api.ts", "src/lib/util.ts", "assets/logo.ts"]);
  assert.equal(resolveImportPath("src/main.ts", "@/api", paths, null, arrayForm), "src/api.ts");
  assert.equal(resolveImportPath("src/main.ts", "~/logo", paths, null, arrayForm), "assets/logo.ts");
  // First matching alias wins, as in Vite.
  const ordered = viteConfigInfo(config("vite", "vite.config.js", `
    export default { resolve: { alias: [
      { find: "@", replacement: "./first" },
      { find: "@", replacement: "./second" },
    ] } };
  `));
  assert.equal(
    resolveImportPath("main.ts", "@/api", new Set(["first/api.ts", "second/api.ts"]), null, ordered),
    "first/api.ts",
  );
});

test("connections resolve through vite aliases", () => {
  const files = [
    { path: "client/src/main.ts", text: "import { api } from '@/api';\n" },
    { path: "client/src/api.ts", text: "export const api = 1;\n" },
  ];
  const configs = [config("vite", "client/vite.config.ts", `
    export default { resolve: { alias: { "@": "/src" } } };
  `)];
  assert.equal(nearestViteConfig(configs, "client/src/main.ts").aliases.length, 1);
  const { rows } = buildConnections(files, configs);
  assert.equal(rows.some((row) => row.toFile === "client/src/api.ts"), true);
});
