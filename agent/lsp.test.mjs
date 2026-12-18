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
  LspManager, languageIdForPath, normalizeCompletion, normalizeDefinitions,
  normalizeWorkspaceEdit, resolveServer, serverKindForPath, stripSnippet,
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
  assert.equal(languageIdForPath("README.md"), "");
  assert.equal(serverKindForPath("Feed.vue"), "vue");
  assert.equal(serverKindForPath("main.ts"), "typescript");
  assert.equal(serverKindForPath("style.css"), "");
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
  const css = await manager.handle({ action: "status", project: "demo", path: "style.css" });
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
