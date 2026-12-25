// LSP manager tests with a fake language server speaking real
// Content-Length framing: initialize, didOpen/didChange, diagnostics
// publish, completion, hover, definition, and a server-to-client
// configuration request the manager must answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LspManager, diskDocuments, languageIdForPath, mergeReferenceEdits,
  normalizeCompletion, normalizeDefinitions, normalizeWorkspaceEdit,
  resolveServer, serverKindForPath, stripSnippet, wordAtPosition,
} from "./lsp.mjs";

const fakeSource = `#!/usr/bin/env node
let buffer = Buffer.alloc(0);
function send(message) {
  const text = JSON.stringify(message);
  process.stdout.write("Content-Length: " + Buffer.byteLength(text) + "\\r\\n\\r\\n" + text);
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\\r\\n\\r\\n");
    if (headerEnd < 0) break;
    const length = Number(buffer.slice(0, headerEnd).toString().match(/Content-Length: (\\d+)/i)[1]);
    if (buffer.length < headerEnd + 4 + length) break;
    const message = JSON.parse(buffer.slice(headerEnd + 4, headerEnd + 4 + length).toString());
    buffer = buffer.slice(headerEnd + 4 + length);
    if (message.method === "initialize") {
      send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
    } else if (message.method === "textDocument/didOpen" || message.method === "textDocument/didChange") {
      const uri = message.params.textDocument.uri;
      const text = message.params.textDocument.text ?? message.params.contentChanges[0].text;
      const bad = text.includes("potato");
      send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: bad ? [{
        range: { start: { line: 0, character: 13 }, end: { line: 0, character: 21 } },
        severity: 1, source: "ts", code: 2322,
        message: "Type 'string' is not assignable to type 'number'.",
      }] : [] } });
    } else if (message.method === "textDocument/completion") {
      // Ask the client for configuration first; completion waits on it.
      send({ jsonrpc: "2.0", id: 900, method: "workspace/configuration", params: { items: [{ section: "vue.server.excludeStyleLanguages" }] } });
      globalThis.completionId = message.id;
    } else if (message.id === 900) {
      send({ jsonrpc: "2.0", id: globalThis.completionId, result: { items: [
        { label: "name", kind: 10, detail: "string", insertText: "name", additionalTextEdits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "import { name } from './name';\\n" }] },
        { label: "push", kind: 2, insertText: "push($1)$0" },
      ] } });
    } else if (message.method === "textDocument/hover") {
      send({ jsonrpc: "2.0", id: message.id, result: { contents: { kind: "markdown", value: "\\n\\u0060\\u0060\\u0060typescript\\nconst count: number\\n\\u0060\\u0060\\u0060\\n" } } });
    } else if (message.method === "textDocument/references") {
      const base = message.params.textDocument.uri.replace(/main\.ts$/, "");
      send({ jsonrpc: "2.0", id: message.id, result: [
        { uri: base + "main.ts", range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } } },
        { uri: base + "other.ts", range: { start: { line: 0, character: 13 }, end: { line: 0, character: 18 } } },
      ] });
    } else if (message.method === "textDocument/prepareRename") {
      send({ jsonrpc: "2.0", id: message.id, result: message.params.position.character < 20
        ? { range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } }, placeholder: "count" }
        : null });
    } else if (message.method === "textDocument/rename") {
      const base = message.params.textDocument.uri.replace(/main\.ts$/, "");
      const edit = (line, character) => ({
        range: { start: { line, character }, end: { line, character: character + 5 } },
        newText: message.params.newName,
      });
      if (message.params.newName === "moved") {
        send({ jsonrpc: "2.0", id: message.id, result: { documentChanges: [
          { kind: "rename", oldUri: base + "main.ts", newUri: base + "renamed.ts" },
        ] } });
      } else {
        send({ jsonrpc: "2.0", id: message.id, result: { changes: {
          [base + "main.ts"]: [edit(0, 6)],
          [base + "other.ts"]: [edit(0, 13)],
        } } });
      }
    } else if (message.method === "textDocument/codeAction") {
      const uri = message.params.textDocument.uri;
      send({ jsonrpc: "2.0", id: message.id, result: [
        { title: "Add missing import", kind: "quickfix", isPreferred: true, edit: { changes: {
          [uri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "import './x';\\n" }],
        } } },
        { title: "Organize imports", kind: "source.organizeImports", command: { title: "Organize", command: "_organize", arguments: [uri] } },
        { title: "Extract helper", kind: "refactor.extract", data: { id: 7 } },
        { title: "Unavailable fix", kind: "quickfix", disabled: { reason: "needs a type" } },
      ] });
    } else if (message.method === "codeAction/resolve") {
      const uri = "file:///unused";
      send({ jsonrpc: "2.0", id: message.id, result: {
        title: message.params.title, kind: message.params.kind,
        edit: { changes: {} }, data: message.params.data,
      } });
      void uri;
    } else if (message.method === "workspace/executeCommand") {
      globalThis.executeId = message.id;
      const uri = message.params.arguments[0];
      send({ jsonrpc: "2.0", id: 901, method: "workspace/applyEdit", params: { edit: { changes: {
        [uri]: [{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } }, newText: "// organized\\n" }],
      } } } });
    } else if (message.id === 901) {
      send({ jsonrpc: "2.0", id: globalThis.executeId, result: null });
    } else if (message.method === "textDocument/definition") {
      const uri = message.params.textDocument.uri.replace(/main\\.ts$/, "other.ts");
      send({ jsonrpc: "2.0", id: message.id, result: [{ uri, range: { start: { line: 4, character: 2 }, end: { line: 4, character: 7 } } }] });
    }
  }
});
`;

async function makeManager() {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-lsp-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "demo");
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, "main.ts"), "const count: number = 1;\n");
  await writeFile(path.join(project, "other.ts"), "export const total = count + 1;\n");
  const fakeBin = path.join(root, "fake-lsp.mjs");
  await writeFile(fakeBin, fakeSource);
  await chmod(fakeBin, 0o755);
  const manager = new LspManager({
    workspaceRoot: workspace,
    projectDirFor: (name) => {
      if (name !== "demo") throw new Error("bad project name");
      return project;
    },
    childEnv: () => ({ PATH: process.env.PATH }),
    env: { CODECELOT_LSP_COMMAND_JSON: JSON.stringify({ typescript: [process.execPath, fakeBin] }) },
  });
  return { manager, project };
}

test("language ids and server kinds", () => {
  assert.equal(languageIdForPath("client/src/views/Feed.vue"), "vue");
  assert.equal(languageIdForPath("a/b.tsx"), "typescriptreact");
  assert.equal(languageIdForPath("a/b.mjs"), "javascript");
  // A TypeScript/JavaScript pick must not open plain JS as typescript
  // (Node server.js false positives: http/fs/process/implicit-any).
  assert.equal(languageIdForPath("server.js", "typescript"), "javascript");
  assert.equal(languageIdForPath("server.ts", "typescript"), "typescript");
  assert.equal(languageIdForPath("app.jsx", "react"), "javascriptreact");
  assert.equal(languageIdForPath("README.md"), "markdown");
  assert.equal(serverKindForPath("Feed.vue"), "vue");
  assert.equal(serverKindForPath("main.ts"), "typescript");
  assert.equal(serverKindForPath("style.css"), "css");
});

test("document sync publishes diagnostics, fix clears them", async () => {
  const { manager } = await makeManager();
  const bad = await manager.handle({
    action: "document", project: "demo", path: "main.ts",
    text: "const count: number = \"potato\";\n",
  });
  assert.equal(bad.available, true);
  assert.equal(bad.diagnostics.length, 1);
  assert.equal(bad.diagnostics[0].severity, 1);
  assert.match(bad.diagnostics[0].message, /not assignable/);
  const fixed = await manager.handle({
    action: "document", project: "demo", path: "main.ts",
    text: "const count: number = 1;\n",
  });
  assert.deepEqual(fixed.diagnostics, []);
  for (const session of manager.sessions.values()) session.stop();
});

test("completion, hover, and definition round-trip", async () => {
  const { manager } = await makeManager();
  const text = "const user = { name: 'a' };\nuser.\n";
  const completion = await manager.handle({
    action: "completion", project: "demo", path: "main.ts", text,
    line: 1, character: 5, triggerCharacter: ".",
  });
  assert.deepEqual(completion.items.map((item) => item.label), ["name", "push"]);
  assert.equal(completion.items[1].insertText, "push()"); // snippet stripped
  const hover = await manager.handle({
    action: "hover", project: "demo", path: "main.ts", text, line: 0, character: 8,
  });
  assert.match(hover.hover, /const count: number/);
  const definition = await manager.handle({
    action: "definition", project: "demo", path: "main.ts", text, line: 0, character: 8,
  });
  assert.equal(definition.definitions[0].path, "other.ts");
  assert.equal(definition.definitions[0].line, 4);
  assert.equal(completion.items[0].additionalEdits.length, 1);
  assert.match(completion.items[0].additionalEdits[0].newText, /import \{ name \}/);
  for (const session of manager.sessions.values()) session.stop();
});

test("unsupported and secret files are honestly unavailable", async () => {
  const { manager } = await makeManager();
  const css = await manager.handle({ action: "status", project: "demo", path: "notes.txt" });
  assert.equal(css.available, false);
  assert.match(css.note, /no language server/);
  const secret = await manager.handle({ action: "status", project: "demo", path: ".env" });
  assert.equal(secret.available, false);
});

test("resolution prefers project servers and names the Volar 3.x case", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-lsp-resolve-"));
  const project = path.join(root, "demo");
  const bundled = path.join(root, "bundled");
  // Bundled fallback set.
  for (const dir of [
    path.join(bundled, "typescript", "lib"),
    path.join(bundled, "typescript-language-server", "lib"),
    path.join(bundled, "@vue", "language-server", "bin"),
  ]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(bundled, "typescript", "package.json"), '{"version":"5.9.3"}');
  await writeFile(path.join(bundled, "typescript", "lib", "tsserver.js"), "");
  await writeFile(path.join(bundled, "typescript-language-server", "package.json"), '{"version":"6.1.0"}');
  await writeFile(path.join(bundled, "typescript-language-server", "lib", "cli.mjs"), "");
  await writeFile(path.join(bundled, "@vue", "language-server", "package.json"), '{"version":"2.2.10"}');
  await writeFile(path.join(bundled, "@vue", "language-server", "bin", "vue-language-server.js"), "");
  const env = { CODECELOT_LSP_DIR: bundled };

  await mkdir(path.join(project, "client", "src"), { recursive: true });
  const ts = resolveServer(project, "client/src/main.ts", env);
  assert.equal(ts.source, "bundled");
  assert.match(ts.serverLabel, /typescript-language-server 6\.1\.0/);

  // Project TypeScript is used for the SDK even with a bundled server.
  const projectTs = path.join(project, "client", "node_modules", "typescript");
  await mkdir(path.join(projectTs, "lib"), { recursive: true });
  await writeFile(path.join(projectTs, "package.json"), '{"version":"5.8.0"}');
  await writeFile(path.join(projectTs, "lib", "tsserver.js"), "");
  const vue = resolveServer(project, "client/src/Feed.vue", env);
  assert.equal(vue.source, "bundled");
  assert.equal(vue.tsdk, path.join(projectTs, "lib"));

  // A project Volar 3.x is named, bundled standalone still runs.
  const projectVue = path.join(project, "client", "node_modules", "@vue", "language-server");
  await mkdir(path.join(projectVue, "bin"), { recursive: true });
  await writeFile(path.join(projectVue, "package.json"), '{"version":"3.4.3"}');
  await writeFile(path.join(projectVue, "bin", "vue-language-server.js"), "");
  const vue3 = resolveServer(project, "client/src/Feed.vue", env);
  assert.equal(vue3.source, "bundled");
  assert.match(vue3.note, /3\.4\.3 needs a tsserver bridge/);

  // A project Volar 2.x wins.
  await writeFile(path.join(projectVue, "package.json"), '{"version":"2.2.10"}');
  const vue2 = resolveServer(project, "client/src/Feed.vue", env);
  assert.equal(vue2.source, "project");
});

test("normalizers cap and flatten", () => {
  assert.equal(stripSnippet("push(${1:value})$0"), "push(value)");
  const items = normalizeCompletion([{ label: "a" }, { label: "" }]);
  assert.equal(items.length, 1);
  const definitions = normalizeDefinitions(
    { targetUri: "file:///elsewhere/lib.ts", targetSelectionRange: { start: { line: 1, character: 0 } } },
    "/workspace/demo",
  );
  assert.equal(definitions[0].path, "");
  assert.equal(definitions[0].name, "lib.ts");
  const unsupported = normalizeWorkspaceEdit(
    { documentChanges: [{ kind: "create", uri: "file:///workspace/demo/new.ts" }] },
    "/workspace/demo",
  );
  assert.deepEqual(unsupported.files, []);
  assert.match(unsupported.unsupported[0], /create new\.ts/);
});

test("multi-file diagnostics, references, rename, and code actions", async () => {
  const { manager } = await makeManager();
  const documents = [
    { path: "main.ts", text: "const count: number = 1;\n" },
    { path: "other.ts", text: "const total: number = \"potato\";\n" },
  ];
  const synced = await manager.handle({
    action: "documents", project: "demo", path: "main.ts",
    text: documents[0].text, documents, completeDocuments: true,
  });
  assert.deepEqual(synced.diagnostics, []);
  assert.equal(synced.projectDiagnostics.length, 1);
  assert.equal(synced.projectDiagnostics[0].path, "other.ts");
  assert.deepEqual(synced.projectDiagnosticCounts, { errors: 1, warnings: 0, files: 1 });

  const references = await manager.handle({
    action: "references", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 8, documents,
  });
  assert.equal(references.references.length, 2);
  assert.equal(references.references[1].path, "other.ts");
  assert.match(references.references[1].snippet, /potato/);

  const prepared = await manager.handle({
    action: "prepareRename", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 8, documents,
  });
  assert.equal(prepared.prepareRename.placeholder, "count");
  const notRenameable = await manager.handle({
    action: "prepareRename", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 30, documents,
  });
  assert.equal(notRenameable.prepareRename, null);

  const renamed = await manager.handle({
    action: "rename", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 8, newName: "total", documents,
  });
  assert.equal(renamed.workspaceEdit.editCount, 2);
  assert.deepEqual(
    renamed.workspaceEdit.files.map((file) => file.path),
    ["main.ts", "other.ts"],
  );
  const moved = await manager.handle({
    action: "rename", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 8, newName: "moved", documents,
  });
  assert.match(moved.workspaceEdit.unsupported[0], /rename main\.ts/);

  const actions = await manager.handle({
    action: "codeActions", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 8, documents,
  });
  assert.equal(actions.codeActions.length, 4);
  assert.equal(actions.codeActions[0].isPreferred, true);
  assert.equal(actions.codeActions[0].edit.files[0].path, "main.ts");
  assert.equal(actions.codeActions[1].command.command, "_organize");
  assert.deepEqual(actions.codeActions[2].data, { id: 7 });
  assert.equal(actions.codeActions[3].disabledReason, "needs a type");

  const resolved = await manager.handle({
    action: "resolveCodeAction", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 8,
    codeAction: actions.codeActions[2], documents,
  });
  assert.equal(resolved.codeActions[0].title, "Extract helper");

  const executed = await manager.handle({
    action: "executeCodeAction", project: "demo", path: "main.ts",
    text: documents[0].text, line: 0, character: 8,
    command: actions.codeActions[1].command, documents,
  });
  assert.equal(executed.workspaceEdit.files[0].path, "main.ts");
  assert.match(executed.workspaceEdit.files[0].edits[0].newText, /organized/);

  // A complete set without other.ts closes it: stale diagnostics go.
  const shrunk = await manager.handle({
    action: "documents", project: "demo", path: "main.ts",
    text: documents[0].text, documents: [documents[0]], completeDocuments: true,
  });
  assert.deepEqual(shrunk.projectDiagnostics, []);
  for (const session of manager.sessions.values()) session.stop();
});

test("routing covers Angular templates, C++, GDScript, React", async () => {
  // Plain HTML uses the HTML server; Angular routing needs the
  // project (angular.json) or an explicit Angular pick. Component
  // .ts goes to the TypeScript session, template .html to ngserver.
  assert.equal(serverKindForPath("src/app/app.component.html"), "html");
  assert.equal(serverKindForPath("src/app/app.component.html", "angular"), "angular");
  assert.equal(serverKindForPath("src/app/tab.ts", "angular"), "typescript");
  assert.equal(languageIdForPath("src/app/tab.ts", "angular"), "typescript");
  assert.equal(languageIdForPath("src/app/tab.html", "angular"), "html");
  const ngRoot = await mkdtemp(path.join(tmpdir(), "codecelot-ngroute-"));
  await writeFile(path.join(ngRoot, "angular.json"), "{}");
  assert.equal(serverKindForPath("src/app/tab.html", "", ngRoot), "angular");
  assert.equal(serverKindForPath("src/app/tab.ts", "", ngRoot), "typescript");
  assert.equal(languageIdForPath("src/app/app.component.html"), "html");
  assert.equal(serverKindForPath("Source/Player.cpp"), "cpp");
  assert.equal(serverKindForPath("Source/Player.h"), "cpp");
  assert.equal(languageIdForPath("Source/Player.c"), "c");
  assert.equal(serverKindForPath("scripts/player.gd"), "gdscript");
  assert.equal(serverKindForPath("src/App.tsx"), "typescript");
  assert.equal(serverKindForPath("main.py"), "python");
  assert.equal(serverKindForPath("main.go"), "go");
  assert.equal(serverKindForPath("src/main.rs"), "rust");
  assert.equal(serverKindForPath("App.svelte"), "svelte");
  assert.equal(serverKindForPath("Main.java"), "java");
  assert.equal(serverKindForPath("notes.txt", "python"), "python");
  assert.equal(languageIdForPath("notes.txt", "rust"), "rust");
  assert.equal(serverKindForPath("notes.txt", "bogus"), "");
});

async function angularFixture(coreVersion, { projectServer = false, bundledVersion = "22.3.4" } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-ng-"));
  const bundled = await mkdtemp(path.join(tmpdir(), "codecelot-bundled-"));
  await mkdir(path.join(root, "src/app"), { recursive: true });
  await writeFile(path.join(root, "angular.json"), "{}");
  const core = path.join(root, "node_modules/@angular/core");
  await mkdir(core, { recursive: true });
  await writeFile(path.join(core, "package.json"), JSON.stringify({ version: coreVersion }));
  if (projectServer) {
    const server = path.join(root, "node_modules/@angular/language-server");
    await mkdir(path.join(server, "bin"), { recursive: true });
    await writeFile(path.join(server, "package.json"), JSON.stringify({ version: coreVersion }));
    await writeFile(path.join(server, "bin/ngserver"), "");
  }
  const bundledServer = path.join(bundled, "@angular/language-server");
  await mkdir(path.join(bundledServer, "bin"), { recursive: true });
  await writeFile(path.join(bundledServer, "package.json"), JSON.stringify({ version: bundledVersion }));
  await writeFile(path.join(bundledServer, "bin/ngserver"), "");
  return { root, bundled };
}

test("angular: bundled ngserver only on major match, project copy wins", async () => {
  const match = await angularFixture("22.1.0");
  const resolved = resolveServer(match.root, "src/app/app.component.html",
    { CODECELOT_LSP_DIR: match.bundled });
  assert.equal(resolved.source, "bundled");
  assert.ok(resolved.argv.includes("--tsProbeLocations"));
  assert.ok(resolved.argv.some((arg) => arg.endsWith("bin/ngserver")));

  const mismatch = await angularFixture("19.2.0");
  const refused = resolveServer(mismatch.root, "src/app/app.component.html",
    { CODECELOT_LSP_DIR: mismatch.bundled });
  assert.match(refused.unavailable, /needs @angular\/language-server 19\.x/);

  // Bundled per-major copy: Angular 20 project, bundled root is 22,
  // angular-20 prefix copy matches and wins.
  const perMajor = await angularFixture("20.1.1");
  const prefixServer = path.join(perMajor.bundled,
    "angular-20/lib/node_modules/@angular/language-server");
  await mkdir(path.join(prefixServer, "bin"), { recursive: true });
  await writeFile(path.join(prefixServer, "package.json"),
    JSON.stringify({ version: "20.3.0" }));
  await writeFile(path.join(prefixServer, "bin/ngserver"), "");
  const matched = resolveServer(perMajor.root, "src/app/app.component.html",
    { CODECELOT_LSP_DIR: perMajor.bundled });
  assert.equal(matched.source, "bundled");
  assert.match(matched.serverLabel, /20\.3\.0/);
  assert.ok(matched.argv.some((arg) => arg.includes("angular-20")));

  const own = await angularFixture("19.2.0", { projectServer: true });
  const project = resolveServer(own.root, "src/app/app.component.html",
    { CODECELOT_LSP_DIR: own.bundled });
  assert.equal(project.source, "project");
});

test("angular: plain HTML and uninstalled Angular are named, not faked", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-html-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  const plain = resolveServer(root, "src/index.html", {});
  assert.match(plain.unavailable, /vscode-html-language-server/);
  await writeFile(path.join(root, "angular.json"), "{}");
  const uninstalled = resolveServer(root, "src/index.html", {});
  assert.match(uninstalled.unavailable, /dependencies are not installed/);
});

test("cpp: clangd resolution names a missing compile database", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-cpp-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  const fakeClangd = path.join(root, "clangd");
  await writeFile(fakeClangd, "");
  const noDb = resolveServer(root, "src/main.cpp", { CODECELOT_CLANGD: fakeClangd });
  assert.equal(noDb.argv[0], fakeClangd);
  assert.match(noDb.note, /no compile_commands\.json/);
  await writeFile(path.join(root, "compile_commands.json"), "[]");
  const withDb = resolveServer(root, "src/main.cpp", { CODECELOT_CLANGD: fakeClangd });
  assert.ok(withDb.argv.some((arg) => arg.startsWith("--compile-commands-dir=")));
  const missing = resolveServer(root, "src/main.cpp", { CODECELOT_CLANGD: "/nope/clangd" });
  // /usr/bin/clangd may exist on the test machine; either way it is
  // a real binary or a plain rebuild message, never a fake server.
  assert.ok(missing.unavailable ? /rebuild/.test(missing.unavailable) : missing.argv[0].endsWith("clangd"));
});

test("gdscript: Godot endpoint defaults and validation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-gd-"));
  const resolved = resolveServer(root, "player.gd", {});
  assert.deepEqual(resolved.tcp, { host: "host.docker.internal", port: 6005 });
  const bad = resolveServer(root, "player.gd", { CODECELOT_GODOT_LSP_PORT: "99999" });
  assert.match(bad.unavailable, /not valid/);
});

test("gdscript: unreachable Godot is an honest unavailable state", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-gd-"));
  const manager = new LspManager({
    workspaceRoot: root,
    projectDirFor: () => root,
    childEnv: () => process.env,
    env: { CODECELOT_GODOT_LSP_HOST: "127.0.0.1", CODECELOT_GODOT_LSP_PORT: "1" },
  });
  await assert.rejects(
    manager.handle({ action: "document", project: "demo", path: "player.gd", text: "extends Node\n" }),
    /Godot LSP not reachable/,
  );
  for (const session of manager.sessions.values()) session.stop();
});

test("gdscript: fake Godot LSP over TCP answers diagnostics and completion", async () => {
  const { createServer } = await import("node:net");
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    const send = (message) => {
      const text = JSON.stringify(message);
      socket.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
    };
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) break;
        const length = Number(buffer.slice(0, headerEnd).toString().match(/Content-Length: (\d+)/i)[1]);
        if (buffer.length < headerEnd + 4 + length) break;
        const message = JSON.parse(buffer.slice(headerEnd + 4, headerEnd + 4 + length).toString());
        buffer = buffer.slice(headerEnd + 4 + length);
        if (message.method === "initialize") {
          send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
        } else if (message.method === "textDocument/didOpen") {
          assert.equal(message.params.textDocument.languageId, "gdscript");
          send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: {
            uri: message.params.textDocument.uri,
            diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
              severity: 2, source: "gdscript", message: "unused" }],
          } });
        } else if (message.method === "textDocument/completion") {
          send({ jsonrpc: "2.0", id: message.id, result: [{ label: "queue_free", kind: 2 }] });
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-gd-"));
  const manager = new LspManager({
    workspaceRoot: root,
    projectDirFor: () => root,
    childEnv: () => process.env,
    env: { CODECELOT_GODOT_LSP_HOST: "127.0.0.1", CODECELOT_GODOT_LSP_PORT: String(server.address().port) },
  });
  try {
    const status = await manager.handle({
      action: "document", project: "demo", path: "player.gd", text: "extends Node\n",
    });
    assert.equal(status.available, true);
    assert.match(status.server, /Godot LSP/);
    assert.equal(status.diagnostics[0].message, "unused");
    const completion = await manager.handle({
      action: "completion", project: "demo", path: "player.gd",
      text: "extends Node\n", line: 0, character: 0,
    });
    assert.equal(completion.items[0].label, "queue_free");
  } finally {
    for (const session of manager.sessions.values()) session.stop();
    server.close();
  }
});

test("mergeReferenceEdits completes a definition-only rename", () => {
  const texts = new Map([
    ["src/app/tab/tab.component.ts", "export class TabComponent {}\n"],
    ["src/app/app.routes.ts",
      'import { TabComponent } from "./tab/tab.component";\n'
      + "export const routes = [{ component: TabComponent }];\n"],
    ["src/app/alias.ts",
      'import { TabComponent as Tab } from "./tab/tab.component";\n'
      + "export const alias = Tab;\n"],
    ["src/app/tab/tab.component.html", "<p>{{ title }}</p>\n"],
  ]);
  const definitionOnly = {
    files: [{
      path: "src/app/tab/tab.component.ts",
      edits: [{
        startLine: 0, startCharacter: 13, endLine: 0, endCharacter: 25,
        newText: "TabComponent1",
      }],
    }],
    unsupported: [], editCount: 1,
  };
  const references = [
    { path: "src/app/tab/tab.component.ts", line: 0, character: 13, endLine: 0, endCharacter: 25 },
    { path: "src/app/app.routes.ts", line: 0, character: 9, endLine: 0, endCharacter: 21 },
    { path: "src/app/app.routes.ts", line: 1, character: 36, endLine: 1, endCharacter: 48 },
    { path: "src/app/alias.ts", line: 0, character: 9, endLine: 0, endCharacter: 21 },
    { path: "src/app/alias.ts", line: 1, character: 21, endLine: 1, endCharacter: 24 },
  ];
  const merged = mergeReferenceEdits(
    definitionOnly, references, texts, "TabComponent", "TabComponent1",
  );
  assert.deepEqual(merged.files.map((file) => file.path), [
    "src/app/alias.ts",
    "src/app/app.routes.ts",
    "src/app/tab/tab.component.ts",
  ]);
  // Routes import + use, alias import specifier only (local alias
  // uses keep their name), definition once.
  assert.equal(merged.editCount, 4);
  assert.equal(
    merged.files.find((file) => file.path.endsWith("app.routes.ts")).edits.length, 2,
  );
  assert.equal(
    merged.files.find((file) => file.path.endsWith("alias.ts")).edits.length, 1,
  );
  assert.deepEqual(
    wordAtPosition("export class TabComponent {}", { line: 0, character: 15 }),
    {
      word: "TabComponent",
      range: { startLine: 0, startCharacter: 13, endLine: 0, endCharacter: 25 },
    },
  );
  assert.equal(wordAtPosition("const x = 1;", { line: 0, character: 8 }), null);
});

test("diskDocuments reads project sources for whole-project actions", async () => {
  const { project } = await makeManager();
  await mkdir(path.join(project, "src"), { recursive: true });
  await mkdir(path.join(project, "node_modules", "pkg"), { recursive: true });
  await writeFile(path.join(project, "src", "routes.ts"), "export const routes = [];\n");
  await writeFile(path.join(project, "node_modules", "pkg", "index.ts"), "export {};\n");
  const documents = diskDocuments(project, new Set(["typescript"]));
  assert.deepEqual(documents.map((document) => document.path).sort(), [
    "main.ts", "other.ts", "src/routes.ts",
  ]);
});

test("references and rename cover disk files the editor did not send", async () => {
  const { manager } = await makeManager();
  // No documents at all: disk augmentation syncs other.ts, so the
  // reference snippet and rename edit include it.
  const references = await manager.handle({
    action: "references", project: "demo", path: "main.ts",
    text: "const count: number = 1;\n", line: 0, character: 8,
  });
  assert.equal(references.references.length, 2);
  assert.match(references.references[1].snippet, /export const total/);
  const renamed = await manager.handle({
    action: "rename", project: "demo", path: "main.ts",
    text: "const count: number = 1;\n", line: 0, character: 8, newName: "total",
  });
  assert.deepEqual(
    renamed.workspaceEdit.files.map((file) => file.path),
    ["main.ts", "other.ts"],
  );
  for (const session of manager.sessions.values()) session.stop();
});

test("scan rename fallback and signature hover fallback", async () => {
  const { scanRenameEdits, signatureFromTexts } = await import("./lsp.mjs");
  const texts = new Map([
    ["src/app/tab-component/tab-component.ts",
      "export class TabComponent {\n  public range: number = 0;\n  toggleTempType(): void {}\n}\n"],
    ["src/app/tab-component/tab-component.html",
      '<button (click)="toggleTempType()">Switch</button>\n'],
    ["src/app/app.routes.ts",
      "import { TabComponent } from './tab-component/tab-component';\n"],
  ]);
  const { mergeImportScanEdits } = await import("./lsp.mjs");
  const definitionOnly = { files: [{ path: "src/app/tab-component/tab-component.ts",
    edits: [{ startLine: 0, startCharacter: 13, endLine: 0, endCharacter: 25,
      newText: "PanelComponent" }] }], unsupported: [], editCount: 1 };
  const completed = mergeImportScanEdits(
    definitionOnly, texts, "TabComponent", "PanelComponent");
  assert.ok(completed.files.some((file) => file.path === "src/app/app.routes.ts"),
    JSON.stringify(completed));
  const edit = scanRenameEdits(texts, "toggleTempType", "switchTempType");
  assert.equal(edit.editCount, 2);
  assert.deepEqual(edit.files.map((file) => file.path), [
    "src/app/tab-component/tab-component.html",
    "src/app/tab-component/tab-component.ts",
  ]);
  assert.equal(signatureFromTexts(texts, "range"), "public range: number = 0;");
  assert.equal(signatureFromTexts(texts, "toggleTempType"), "toggleTempType(): void {}");
});
