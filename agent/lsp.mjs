// Language servers (LSP) inside the agent container. One session per
// project and language kind: TypeScript/JavaScript through
// typescript-language-server (Apache-2.0) and Vue through Volar
// (@vue/language-server, MIT). Project dependencies win when they can
// run standalone; otherwise the servers bundled in the agent image are
// used, with the project's own TypeScript and Vue types. No VS Code
// extensions, proprietary or otherwise: LSP is the open standard.
//
// Vue note: @vue/language-server 3.x only works in hybrid mode, where
// it asks the client to forward tsserver requests to a TypeScript
// server running @vue/typescript-plugin. That bridge did not produce
// diagnostics or completion in testing, so the bundled server is
// 2.2.10, the last line with a standalone mode (hybridMode: false).
// A project copy is used only when it is 2.x; a 3.x project copy is
// named in the status note and the bundled server runs instead, still
// against the project's TypeScript SDK and Vue types.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const maxDiagnostics = 200;
const maxCompletionItems = 100;
const requestTimeoutMs = 20000;
const maxSessions = 4;

// languageIdForPath names the LSP language for one file, "" when no
// server here speaks it.
export function languageIdForPath(filePath) {
  if (/\.vue$/i.test(filePath)) return "vue";
  if (/\.tsx$/i.test(filePath)) return "typescriptreact";
  if (/\.ts$/i.test(filePath)) return "typescript";
  if (/\.jsx$/i.test(filePath)) return "javascriptreact";
  if (/\.(js|mjs|cjs)$/i.test(filePath)) return "javascript";
  return "";
}

// serverKindForPath picks which server owns one file: "vue" or
// "typescript", "" when neither does.
export function serverKindForPath(filePath) {
  const languageId = languageIdForPath(filePath);
  if (languageId === "vue") return "vue";
  return languageId ? "typescript" : "";
}

// isSecretPath refuses language help on secret files, same spirit as
// the agent read tools: the editor may show them, servers do not get
// their contents.
export function isSecretPath(filePath) {
  const name = path.basename(filePath);
  return /^\.env($|\.)/i.test(name) || /\.(pem|key)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa)/i.test(name) || /credentials/i.test(name) ||
    name === ".npmrc" || name === ".netrc";
}

// ancestorDirs lists folders from one file's folder up to the project
// root, nearest first, so nested packages (client/, server/) find
// their own node_modules before the root's.
export function ancestorDirs(projectDir, filePath) {
  const dirs = [];
  let current = path.dirname(path.join(projectDir, filePath));
  while (true) {
    dirs.push(current);
    if (current === projectDir) break;
    const parent = path.dirname(current);
    if (parent === current || !parent.startsWith(projectDir)) break;
    current = parent;
  }
  return dirs;
}

// findPackage looks for node_modules/<name> from the file's folder up
// to the project root. Returns the package folder or "".
function findPackage(projectDir, filePath, name) {
  for (const dir of ancestorDirs(projectDir, filePath)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
  }
  return "";
}

// packageVersion reads one installed package's version, "" when unknown.
function packageVersion(packageDir) {
  try {
    return String(JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")).version ?? "");
  } catch {
    return "";
  }
}

// bundledDir is where the agent image installs the fallback servers:
// global npm packages under /usr/local/lib/node_modules. Tests point
// CODECELOT_LSP_DIR at a fixture instead.
export function bundledDir(env = process.env) {
  return env.CODECELOT_LSP_DIR || "/usr/local/lib/node_modules";
}

// resolveServer decides what to spawn for one file. Returns
// { argv, source, serverLabel, note, tsdk, tsserverPath } or
// { unavailable: "plain reason" } when nothing can run.
export function resolveServer(projectDir, filePath, env = process.env) {
  const kind = serverKindForPath(filePath);
  if (!kind) return { unavailable: `no language server for ${path.basename(filePath)} yet (TypeScript, JavaScript, and Vue only)` };
  if (isSecretPath(filePath)) return { unavailable: "language server stays off secret files" };
  // Test hook: a fake server command as JSON, e.g.
  // {"typescript":["node","/tmp/fake-lsp.mjs"]}. Internal only.
  if (env.CODECELOT_LSP_COMMAND_JSON) {
    try {
      const commands = JSON.parse(env.CODECELOT_LSP_COMMAND_JSON);
      if (Array.isArray(commands[kind]) && commands[kind].length) {
        return { argv: commands[kind], source: "test", serverLabel: "fake language server", note: "", tsdk: "", tsserverPath: "" };
      }
    } catch { /* fall through to real resolution */ }
  }
  const bundled = bundledDir(env);
  const projectTypescript = findPackage(projectDir, filePath, "typescript");
  const bundledTypescript = path.join(bundled, "typescript");
  const tsdk = projectTypescript
    ? path.join(projectTypescript, "lib")
    : existsSync(path.join(bundledTypescript, "lib", "tsserver.js"))
      ? path.join(bundledTypescript, "lib")
      : "";
  const tsserverPath = tsdk ? path.join(tsdk, "tsserver.js") : "";
  if (!tsdk) {
    return { unavailable: "no TypeScript found in the project or the agent image; install dependencies or rebuild the agent container" };
  }
  if (kind === "vue") {
    const projectServer = findPackage(projectDir, filePath, "@vue/language-server");
    const projectVersion = projectServer ? packageVersion(projectServer) : "";
    const projectBin = projectServer ? path.join(projectServer, "bin", "vue-language-server.js") : "";
    if (projectServer && existsSync(projectBin) && /^2\./.test(projectVersion)) {
      return {
        argv: [process.execPath, projectBin, "--stdio", `--tsdk=${tsdk}`],
        source: "project", serverLabel: `@vue/language-server ${projectVersion} (project)`,
        note: "", tsdk, tsserverPath,
      };
    }
    const bundledBin = path.join(bundled, "@vue", "language-server", "bin", "vue-language-server.js");
    if (!existsSync(bundledBin)) {
      return { unavailable: "Vue language server not in the agent image; rebuild it with docker compose --profile agent up --build" };
    }
    const bundledVersion = packageVersion(path.join(bundled, "@vue", "language-server"));
    return {
      argv: [process.execPath, bundledBin, "--stdio", `--tsdk=${tsdk}`],
      source: "bundled",
      serverLabel: `@vue/language-server ${bundledVersion || "2.x"} (bundled, standalone)`,
      note: projectServer
        ? `project @vue/language-server ${projectVersion || "?"} needs a tsserver bridge Codecelot does not run yet, so the bundled standalone server is used with the project's TypeScript`
        : "bundled server, project TypeScript and Vue types",
      tsdk, tsserverPath,
    };
  }
  const projectServer = findPackage(projectDir, filePath, "typescript-language-server");
  const projectBin = projectServer ? path.join(projectServer, "lib", "cli.mjs") : "";
  if (projectServer && existsSync(projectBin)) {
    return {
      argv: [process.execPath, projectBin, "--stdio"],
      source: "project",
      serverLabel: `typescript-language-server ${packageVersion(projectServer)} (project)`,
      note: "", tsdk, tsserverPath,
    };
  }
  const bundledBin = path.join(bundled, "typescript-language-server", "lib", "cli.mjs");
  if (!existsSync(bundledBin)) {
    return { unavailable: "TypeScript language server not in the agent image; rebuild it with docker compose --profile agent up --build" };
  }
  return {
    argv: [process.execPath, bundledBin, "--stdio"],
    source: "bundled",
    serverLabel: `typescript-language-server ${packageVersion(path.join(bundled, "typescript-language-server"))} (bundled)`,
    note: projectTypescript ? "bundled server, project TypeScript" : "bundled server and TypeScript",
    tsdk, tsserverPath,
  };
}

// fileUri turns an absolute path into a file:// URI.
export function fileUri(absolutePath) {
  return "file://" + absolutePath.split(path.sep).map(encodeURIComponent).join("/");
}

// uriToPath turns a file:// URI back into a path, "" for other schemes.
export function uriToPath(uri) {
  if (!String(uri).startsWith("file://")) return "";
  try {
    return decodeURIComponent(new URL(uri).pathname);
  } catch {
    return "";
  }
}

// normalizeDiagnostics caps and flattens publishDiagnostics params for
// the screen: 1-based line for display stays the caller's job, ranges
// here are LSP 0-based exactly as sent.
export function normalizeDiagnostics(diagnostics) {
  return (Array.isArray(diagnostics) ? diagnostics : []).slice(0, maxDiagnostics).map((entry) => ({
    line: entry.range?.start?.line ?? 0,
    character: entry.range?.start?.character ?? 0,
    endLine: entry.range?.end?.line ?? entry.range?.start?.line ?? 0,
    endCharacter: entry.range?.end?.character ?? entry.range?.start?.character ?? 0,
    severity: entry.severity ?? 1,
    message: String(entry.message ?? "").slice(0, 500),
    source: String(entry.source ?? ""),
    code: entry.code === undefined ? "" : String(entry.code),
  }));
}

// documentationText flattens LSP documentation (string or MarkupContent)
// to plain text, capped.
function documentationText(value) {
  if (!value) return "";
  const text = typeof value === "string" ? value : String(value.value ?? "");
  return text.slice(0, 1000);
}

// normalizeCompletion flattens a completion result (array or list) to
// the fields the popup needs. Snippet placeholders are stripped to
// their default text: the editor inserts plain text only.
export function normalizeCompletion(result) {
  const items = Array.isArray(result) ? result : result?.items ?? [];
  return items.slice(0, maxCompletionItems).map((item) => {
    const edit = item.textEdit?.newText ? item.textEdit : null;
    const rawInsert = edit?.newText ?? item.insertText ?? item.label ?? "";
    return {
      label: String(item.label ?? "").slice(0, 120),
      kind: item.kind ?? 0,
      detail: String(item.detail ?? "").slice(0, 160),
      documentation: documentationText(item.documentation),
      filterText: String(item.filterText ?? item.label ?? ""),
      insertText: stripSnippet(String(rawInsert)),
      editRange: edit ? {
        startLine: edit.range.start.line, startCharacter: edit.range.start.character,
        endLine: edit.range.end.line, endCharacter: edit.range.end.character,
      } : null,
    };
  }).filter((item) => item.label);
}

// stripSnippet turns "$1", "${1:default}", "$0" into plain text.
export function stripSnippet(text) {
  return text
    .replace(/\$\{\d+:([^}]*)\}/g, "$1")
    .replace(/\$\{\d+\|([^,|}]*)(?:,[^}]*)?\|\}/g, "$1")
    .replace(/\$\d+/g, "")
    .replace(/\\\$/g, "$");
}

// normalizeHover flattens hover contents to one capped plain string.
export function normalizeHover(result) {
  if (!result?.contents) return "";
  const contents = result.contents;
  const parts = Array.isArray(contents) ? contents : [contents];
  return parts
    .map((part) => typeof part === "string" ? part : String(part.value ?? ""))
    .join("\n\n")
    .trim()
    .slice(0, 2000);
}

// normalizeDefinitions flattens definition results (Location,
// LocationLink, arrays, null) to project-relative targets the editor
// can open. Targets outside the project keep only their file name.
export function normalizeDefinitions(result, projectDir) {
  const entries = !result ? [] : Array.isArray(result) ? result : [result];
  return entries.slice(0, 20).map((entry) => {
    const uri = entry.uri ?? entry.targetUri ?? "";
    const range = entry.range ?? entry.targetSelectionRange ?? entry.targetRange ?? {};
    const absolute = uriToPath(uri);
    const relative = absolute && absolute.startsWith(projectDir + path.sep)
      ? path.relative(projectDir, absolute).split(path.sep).join("/")
      : "";
    return {
      path: relative,
      name: absolute ? path.basename(absolute) : "",
      line: range.start?.line ?? 0,
      character: range.start?.character ?? 0,
    };
  }).filter((entry) => entry.name);
}

const clientCapabilities = {
  textDocument: {
    synchronization: { didSave: true },
    publishDiagnostics: { relatedInformation: false },
    completion: {
      completionItem: {
        snippetSupport: false,
        documentationFormat: ["markdown", "plaintext"],
        resolveSupport: { properties: [] },
      },
    },
    hover: { contentFormat: ["markdown", "plaintext"] },
    definition: { linkSupport: true },
  },
  workspace: { configuration: true, executeCommand: {} },
};

// LspSession is one running language server for one project and kind.
class LspSession {
  constructor(manager, project, projectDir, kind, resolved) {
    this.manager = manager;
    this.project = project;
    this.projectDir = projectDir;
    this.kind = kind;
    this.resolved = resolved;
    this.documents = new Map(); // uri -> { version, text }
    this.diagnostics = new Map(); // uri -> normalized diagnostics
    this.pending = new Map();
    this.nextId = 0;
    this.buffer = Buffer.alloc(0);
    this.ready = null;
    this.dead = "";
    this.lastUsed = Date.now();
    this.child = spawn(resolved.argv[0], resolved.argv.slice(1), {
      cwd: projectDir,
      env: manager.childEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.on("data", (chunk) => this.onData(chunk));
    this.child.stderr.on("data", () => {}); // server logs are not user errors
    this.child.on("error", (error) => { this.dead = String(error.message || error); });
    this.child.on("close", (code) => {
      if (!this.dead) this.dead = `language server exited (code ${code ?? "?"})`;
      for (const { reject } of this.pending.values()) reject(new Error(this.dead));
      this.pending.clear();
    });
  }

  send(message) {
    const text = JSON.stringify(message);
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.slice(0, headerEnd).toString("utf8");
      const length = Number(header.match(/Content-Length:\s*(\d+)/i)?.[1] ?? 0);
      if (!length || this.buffer.length < headerEnd + 4 + length) return;
      const body = this.buffer.slice(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
      this.buffer = this.buffer.slice(headerEnd + 4 + length);
      let message;
      try { message = JSON.parse(body); } catch { continue; }
      this.onMessage(message);
    }
  }

  onMessage(message) {
    if (message.id !== undefined && this.pending.has(message.id)) {
      const { resolve, reject } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) reject(new Error(String(message.error.message ?? "language server error")));
      else resolve(message.result ?? null);
      return;
    }
    if (message.method && message.id !== undefined) {
      // Server-to-client request. Answer plainly; never let the server
      // wait on a capability Codecelot does not offer.
      let result = null;
      if (message.method === "workspace/configuration") {
        result = (message.params?.items ?? []).map((item) =>
          item?.section === "vue.server.excludeStyleLanguages" ? [] : {});
      } else if (message.method === "workspace/applyEdit") {
        result = { applied: false, failureReason: "Codecelot does not apply server edits yet" };
      }
      this.send({ jsonrpc: "2.0", id: message.id, result });
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      this.diagnostics.set(message.params.uri, normalizeDiagnostics(message.params.diagnostics));
    } else if (message.method === "tsserver/request") {
      // Volar 3.x hybrid mode asks the client to forward this to a
      // tsserver with the Vue plugin. Answering null keeps it from
      // hanging; resolution avoids 3.x servers in the first place.
      const seq = Array.isArray(message.params?.[0]) ? message.params[0][0] : message.params?.[0];
      this.send({ jsonrpc: "2.0", method: "tsserver/response", params: [[seq, null]] });
    }
  }

  request(method, params) {
    if (this.dead) return Promise.reject(new Error(this.dead));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`language server did not answer ${method} in time`));
      }, requestTimeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    if (!this.dead) this.send({ jsonrpc: "2.0", method, params });
  }

  async start() {
    if (!this.ready) {
      this.ready = (async () => {
        const initializationOptions = this.kind === "vue"
          ? { vue: { hybridMode: false }, typescript: { tsdk: this.resolved.tsdk } }
          : { tsserver: { fallbackPath: this.resolved.tsserverPath } };
        await this.request("initialize", {
          processId: null,
          rootUri: fileUri(this.projectDir),
          workspaceFolders: [{ uri: fileUri(this.projectDir), name: this.project }],
          capabilities: clientCapabilities,
          initializationOptions,
        });
        this.notify("initialized", {});
      })();
      this.ready.catch(() => { this.ready = null; });
    }
    return this.ready;
  }

  // syncDocument opens the file in the server or sends its full new
  // text. Full sync keeps this simple; editor files are capped at 2 MiB.
  async syncDocument(filePath, text) {
    await this.start();
    const uri = fileUri(path.join(this.projectDir, filePath));
    const existing = this.documents.get(uri);
    if (!existing) {
      this.documents.set(uri, { version: 1, text });
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: languageIdForPath(filePath), version: 1, text },
      });
    } else if (existing.text !== text) {
      existing.version += 1;
      existing.text = text;
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: existing.version },
        contentChanges: [{ text }],
      });
    }
    this.lastUsed = Date.now();
    return uri;
  }

  diagnosticsFor(filePath) {
    const uri = fileUri(path.join(this.projectDir, filePath));
    return this.diagnostics.get(uri) ?? [];
  }

  stop() {
    try { this.child.kill("SIGKILL"); } catch { /* already gone */ }
  }
}

// LspManager owns the sessions. The sidecar calls handle() with one
// action object from the UI and returns plain JSON.
export class LspManager {
  constructor({ workspaceRoot, projectDirFor, childEnv, env = process.env }) {
    this.workspaceRoot = workspaceRoot;
    this.projectDirFor = projectDirFor;
    this.childEnv = childEnv;
    this.env = env;
    this.sessions = new Map(); // project::kind -> LspSession
  }

  sessionFor(project, filePath) {
    const projectDir = this.projectDirFor(project);
    const kind = serverKindForPath(filePath);
    const resolved = resolveServer(projectDir, filePath, this.env);
    if (resolved.unavailable) return { unavailable: resolved.unavailable, kind, projectDir };
    const key = `${project}::${kind}`;
    let session = this.sessions.get(key);
    if (session?.dead) {
      this.sessions.delete(key);
      session = null;
    }
    if (!session) {
      if (this.sessions.size >= maxSessions) {
        const oldest = [...this.sessions.entries()]
          .sort((left, right) => left[1].lastUsed - right[1].lastUsed)[0];
        if (oldest) {
          oldest[1].stop();
          this.sessions.delete(oldest[0]);
        }
      }
      session = new LspSession(this, project, projectDir, kind, resolved);
      this.sessions.set(key, session);
    }
    return { session, kind, projectDir, resolved: session.resolved };
  }

  statusOf(project, filePath, extra = {}) {
    const found = this.sessionFor(project, filePath);
    if (found.unavailable) {
      return { available: false, kind: found.kind, note: found.unavailable, diagnostics: [], ...extra };
    }
    return {
      available: true,
      kind: found.kind,
      server: found.resolved.serverLabel,
      source: found.resolved.source,
      note: found.resolved.note,
      diagnostics: found.session.diagnosticsFor(filePath),
      ...extra,
    };
  }

  // handle runs one UI action: document (open/change + diagnostics),
  // diagnostics (poll), completion, hover, definition, status.
  async handle(body) {
    const project = String(body.project ?? "");
    const filePath = String(body.path ?? "");
    if (!project || !filePath || filePath.startsWith("/") || filePath.split("/").includes("..")) {
      throw new Error("project and a project-relative path are required");
    }
    const action = String(body.action ?? "status");
    if (action === "status") return this.statusOf(project, filePath);
    const found = this.sessionFor(project, filePath);
    if (found.unavailable) {
      return { available: false, kind: found.kind, note: found.unavailable, diagnostics: [], items: [], hover: "", definitions: [] };
    }
    const { session } = found;
    const text = typeof body.text === "string" ? body.text : null;
    if (action === "document") {
      if (text === null) throw new Error("document action needs the file text");
      await session.syncDocument(filePath, text);
      // Diagnostics publish asynchronously; a short wait lets the
      // common case answer in one round trip. The UI also polls.
      await new Promise((resolve) => setTimeout(resolve, 350));
      return this.statusOf(project, filePath);
    }
    if (action === "diagnostics") {
      if (text !== null) await session.syncDocument(filePath, text);
      return this.statusOf(project, filePath);
    }
    const position = {
      line: Math.max(0, Number(body.line ?? 0)),
      character: Math.max(0, Number(body.character ?? 0)),
    };
    const uri = text !== null
      ? await session.syncDocument(filePath, text)
      : fileUri(path.join(found.projectDir, filePath));
    if (action === "completion") {
      const result = await session.request("textDocument/completion", {
        textDocument: { uri },
        position,
        context: body.triggerCharacter
          ? { triggerKind: 2, triggerCharacter: String(body.triggerCharacter) }
          : { triggerKind: 1 },
      });
      return this.statusOf(project, filePath, { items: normalizeCompletion(result) });
    }
    if (action === "hover") {
      const result = await session.request("textDocument/hover", { textDocument: { uri }, position });
      return this.statusOf(project, filePath, { hover: normalizeHover(result) });
    }
    if (action === "definition") {
      const result = await session.request("textDocument/definition", { textDocument: { uri }, position });
      return this.statusOf(project, filePath, { definitions: normalizeDefinitions(result, found.projectDir) });
    }
    throw new Error(`unknown language action: ${action}`);
  }
}
