// Codecelot agent sidecar. Runs only inside the agent container, which
// mounts only the workspace. It speaks HTTP to the Codecelot server on the
// internal compose network and ACP (JSON-RPC over stdio) to OpenCode.
// No dependencies: Node standard library only.
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { cp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, watch as watchFs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LspManager } from "./lsp.mjs";
import { EslintRunner } from "./eslint.mjs";
import { ProjectToolRunner } from "./project-tools.mjs";
import { PureBlockRunner } from "./pure-blocks.mjs";
import { TerminalManager } from "./pty.mjs";

const workspaceRoot = process.env.CODECELOT_WORKSPACE_ROOT || "/workspace";
const agentHome = process.env.AGENT_HOME || "/agent-home";
const port = Number(process.env.AGENT_PORT || 8090);
const opencodeBin = process.env.OPENCODE_BIN || "opencode";
// Permission policy for ACP requests: "workspace" (default) allows read/edit
// inside the project and denies the rest; "allow-all" trusts the harness
// fully inside the container; "deny-all" refuses every request.
const permissionPolicy = process.env.AGENT_PERMISSION_POLICY || "workspace";
// Fallback harness model when a prompt request does not name one. Empty
// means the harness default, which may be a paid model the login cannot use.
const defaultModel = (process.env.AGENT_MODEL || "").trim();
const maxCheckpointBytes = 50 * 1024 * 1024;
// Dependency, build-output, and tool-cache folders: checkpoints, diffs,
// and the live-reload watcher skip them (mirrors generatedDirs in
// server/main.go). Copying an Angular .angular/cache into every
// checkpoint was slow and pointless; it regenerates on the next run.
const generatedDirs = new Set([
  "node_modules", ".git", ".codecelot", "bower_components", "jspm_packages",
  ".pnpm-store", ".deno", ".bun", "dist", "build",
  "coverage", "vendor", "target", "out", ".output",
  "bin", "obj", "TestResults", ".vs",
  ".angular", ".next", ".nuxt", ".svelte-kit", ".astro",
  ".docusaurus", ".jekyll-cache", "_site", ".vite", ".cache",
  ".turbo", ".parcel-cache", ".nyc_output", "storybook-static", ".serverless",
  ".terraform", ".gradle", ".kotlin", ".metals", ".bloop",
  ".bsp", ".dart_tool", ".pub-cache", ".build", "Carthage",
  "Pods", "DerivedData", "DerivedDataCache", "Binaries", "Intermediate",
  ".godot", ".import",
  ".stack-work", "dist-newstyle", "_build", ".elixir_ls",
  "zig-cache", ".zig-cache", "zig-out", "nimcache", "buck-out",
  ".bazel", ".scannerwork", ".vscode-test", "test-results", "playwright-report",
  "htmlcov", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
  ".hypothesis", ".ipynb_checkpoints", "__pypackages__", "site-packages", ".tox",
  ".nox", ".venv", "venv", ".bundle", ".m2",
  ".ivy2", ".sbt", ".coursier", ".opam", ".Rproj.user",
  ".julia", ".cxx", ".externalNativeBuild", "cmake-build-debug", "cmake-build-release",
]);
const maxOutputBytes = 256 * 1024;

// localBinDirs lists node_modules/.bin folders from cwd up to the
// project root. Project CLIs (ng, vite, ...) live there, not on the
// container PATH: npm scripts add .bin themselves, a manual "ng serve"
// through sh -c did not, and died with "ng: not found" (exit 127).
function localBinDirs(cwd, root) {
  const dirs = [];
  let current = cwd;
  for (;;) {
    const bin = path.join(current, "node_modules", ".bin");
    if (existsSync(bin)) dirs.push(bin);
    if (!root || current === root) break;
    const parent = path.dirname(current);
    if (parent === current || !parent.startsWith(root)) break;
    current = parent;
  }
  return dirs;
}

// childEnv is the scrubbed environment for harness and command processes:
// no server secrets, home on the private agent volume. binDirs (project
// node_modules/.bin) go first on PATH, like npm run does.
function childEnv(binDirs = []) {
  const basePath = process.env.PATH || "/usr/local/bin:/usr/bin:/bin";
  // CLI modules installed from the Build tab land in
  // $HOME/.local/bin; project-local .bin still wins over them.
  const cliBin = path.join(agentHome, ".local", "bin");
  return {
    PATH: [...binDirs, cliBin, basePath].join(path.delimiter),
    HOME: agentHome,
    XDG_DATA_HOME: path.join(agentHome, ".local", "share"),
    XDG_CONFIG_HOME: path.join(agentHome, ".config"),
    XDG_CACHE_HOME: path.join(agentHome, ".cache"),
    LANG: process.env.LANG || "C.UTF-8",
    TERM: "dumb",
    // Karma finds the agent image Chromium through CHROME_BIN.
    // The scrubbed env dropped it, so ng test died with "No binary
    // for ChromeHeadless" even though the image ships Chromium.
    ...(process.env.CHROME_BIN
      ? { CHROME_BIN: process.env.CHROME_BIN }
      : existsSync("/usr/local/bin/codecelot-chrome")
        ? { CHROME_BIN: "/usr/local/bin/codecelot-chrome" } : {}),
  };
}

// projectDir validates a project name and returns its folder, refusing
// anything that is not one plain folder inside the workspace.
function projectDir(name) {
  const value = String(name || "");
  if (!value.trim() || [...value].length > 64 || value.startsWith(".")
    || value.endsWith(".") || value.endsWith(" ")
    || /[/\\\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("bad project name");
  }
  name = value;
  const dir = path.join(workspaceRoot, name);
  if (!existsSync(dir)) throw new Error(`project "${name}" not found`);
  return dir;
}

// runCommand runs argv without a shell and collects capped output.
// Returns { code, stdout, stderr }.
function runCommand(argv, cwd, timeoutMs = 60000) {
  return new Promise((resolve) => {
    // Own process group: a timed-out ng test must take its Karma and
    // browser children with it, or they linger holding ports/files.
    const child = spawn(argv[0], argv.slice(1), { cwd, env: childEnv(localBinDirs(cwd, cwd)), detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { if (stdout.length < maxOutputBytes) stdout += chunk; });
    child.stderr.on("data", (chunk) => { if (stderr.length < maxOutputBytes) stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + String(error.message) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, timedOut, stdout: stdout.slice(0, maxOutputBytes), stderr: (timedOut ? `${stderr}\n[codecelot] command timed out after ${Math.round(timeoutMs / 1000)}s and was stopped (whole process group).` : stderr).slice(0, maxOutputBytes) }); });
  });
}

// --- Checkpoints -----------------------------------------------------------
// Before the agent may edit, snapshot the project. Git projects get a hidden
// ref (refs/codecelot/checkpoints/<id>) so branch history is untouched;
// other projects get a capped file copy on the agent volume.

function checkpointIndexPath(project) {
  return path.join(agentHome, "checkpoints", project, "index.json");
}

async function readCheckpointIndex(project) {
  try {
    return JSON.parse(await readFile(checkpointIndexPath(project), "utf8"));
  } catch {
    return [];
  }
}

async function writeCheckpointIndex(project, entries) {
  await mkdir(path.dirname(checkpointIndexPath(project)), { recursive: true });
  await writeFile(checkpointIndexPath(project), JSON.stringify(entries, null, 2));
}

// copyProject copies a project tree, skipping dependency/VCS folders and
// refusing past the size cap. Returns total bytes copied.
async function copyProject(fromDir, toDir) {
  let total = 0;
  async function walk(from, to) {
    await mkdir(to, { recursive: true });
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (entry.isDirectory() && generatedDirs.has(entry.name)) continue;
      const fromPath = path.join(from, entry.name);
      const toPath = path.join(to, entry.name);
      if (entry.isDirectory()) await walk(fromPath, toPath);
      else if (entry.isFile()) {
        total += (await stat(fromPath)).size;
        if (total > maxCheckpointBytes) throw new Error("project too large for a copy checkpoint (50 MiB cap)");
        await cp(fromPath, toPath);
      }
    }
  }
  await walk(fromDir, toDir);
  return total;
}

async function makeCheckpoint(project, reason) {
  const dir = projectDir(project);
  const id = new Date().toISOString().replace(/[:.]/g, "-") +
    "-" + Math.random().toString(36).slice(2, 6);
  const entry = { id, at: new Date().toISOString(), reason, kind: "copy" };
  if (existsSync(path.join(dir, ".git"))) {
    const stash = await runCommand(["git", "stash", "create"], dir);
    let sha = stash.stdout.trim();
    if (!sha) {
      const head = await runCommand(["git", "rev-parse", "HEAD"], dir);
      sha = head.stdout.trim();
    }
    if (sha) {
      const ref = `refs/codecelot/checkpoints/${id}`;
      const updated = await runCommand(["git", "update-ref", ref, sha], dir);
      if (updated.code === 0) Object.assign(entry, { kind: "git", ref, sha });
    }
  }
  if (entry.kind === "copy") {
    await copyProject(dir, path.join(agentHome, "checkpoints", project, id, "files"));
  }
  const entries = await readCheckpointIndex(project);
  entries.push(entry);
  await writeCheckpointIndex(project, entries.slice(-50));
  return entry;
}

async function restoreCheckpoint(project, id) {
  const dir = projectDir(project);
  const entries = await readCheckpointIndex(project);
  const entry = entries.find((item) => item.id === id);
  if (!entry) throw new Error("checkpoint not found");
  if (entry.kind === "git") {
    // Restore tracked files from the checkpoint commit. Files created after
    // the checkpoint that git never tracked are left in place.
    const result = await runCommand(
      ["git", "restore", `--source=${entry.sha}`, "--staged", "--worktree", "."],
      dir,
    );
    if (result.code !== 0) throw new Error(result.stderr || "git restore failed");
  } else {
    const filesDir = path.join(agentHome, "checkpoints", project, id, "files");
    for (const name of await readdir(dir)) {
      if (name === ".git" || name === "node_modules") continue;
      await rm(path.join(dir, name), { recursive: true, force: true });
    }
    await copyProject(filesDir, dir);
  }
  return entry;
}

// secretFileName mirrors the server refusal: checkpoint diffs never
// show secret file contents, even though the snapshot holds them.
function secretFileName(name) {
  const base = path.basename(name).toLowerCase();
  return base === ".env" || base.startsWith(".env.") || base.endsWith(".env") ||
    [".pem", ".key", ".p12", ".pfx", ".keystore"].some((suffix) => base.endsWith(suffix)) ||
    base.startsWith("id_rsa") || base.startsWith("id_ed25519") ||
    base.startsWith("credentials") || base === ".npmrc" || base === ".netrc";
}

const maxCheckpointDiffChars = 200000;
const maxCheckpointFileDiffChars = 20000;

// cleanGitDiff rewrites git's a/ b/ headers to the project-relative path
// and caps one file's diff.
function cleanGitDiff(diff, relativePath) {
  const lines = diff.split("\n").filter((line) =>
    !line.startsWith("diff --git") && !line.startsWith("index ") &&
    !line.startsWith("new file mode") && !line.startsWith("deleted file mode") &&
    !line.startsWith("old mode") && !line.startsWith("new mode") &&
    !line.startsWith("similarity index") && !line.startsWith("rename from") &&
    !line.startsWith("rename to"));
  const cleaned = lines.map((line) => {
    if (line.startsWith("--- ")) return `--- a/${relativePath}`;
    if (line.startsWith("+++ ")) return `+++ b/${relativePath}`;
    return line;
  }).join("\n").trimEnd();
  if (cleaned.length > maxCheckpointFileDiffChars) {
    return cleaned.slice(0, maxCheckpointFileDiffChars) + "\n[diff trimmed]";
  }
  return cleaned ? cleaned + "\n" : "";
}

// listProjectFiles walks a tree for checkpoint diffs, skipping
// dependency/VCS folders like the checkpoint copy does.
async function listProjectFiles(root) {
  const files = [];
  async function walk(dir, prefix) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory() && generatedDirs.has(entry.name)) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relative);
      else if (entry.isFile()) files.push(relative);
      if (files.length >= 2000) return;
    }
  }
  await walk(root, "");
  return files.sort();
}

// diffCheckpoint reports what changed since one checkpoint: per-file
// status and unified diff, capped, secret contents hidden.
async function diffCheckpoint(project, id) {
  const dir = projectDir(project);
  const entries = await readCheckpointIndex(project);
  const entry = entries.find((item) => item.id === id);
  if (!entry) throw new Error("checkpoint not found");
  const files = [];
  let totalChars = 0;
  let truncated = false;
  const addFile = (relativePath, status, diff) => {
    if (secretFileName(relativePath)) diff = "[secret file: diff hidden]\n";
    if (totalChars + diff.length > maxCheckpointDiffChars) {
      truncated = true;
      diff = "";
    }
    totalChars += diff.length;
    files.push({ path: relativePath, status, diff });
  };
  if (entry.kind === "git") {
    const statusResult = await runCommand(
      ["git", "diff", "--name-status", entry.sha, "--", "."], dir);
    const seen = new Set();
    for (const line of statusResult.stdout.split("\n").filter(Boolean)) {
      const [code, ...rest] = line.split("\t");
      const relativePath = rest[rest.length - 1];
      if (!relativePath || relativePath.startsWith("node_modules/")) continue;
      seen.add(relativePath);
      const status = code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified";
      const diffResult = await runCommand(
        ["git", "diff", entry.sha, "--", relativePath], dir);
      addFile(relativePath, status, cleanGitDiff(diffResult.stdout, relativePath));
      if (files.length >= 200) { truncated = true; break; }
    }
    // Untracked files git diff cannot see: they were created since.
    const untracked = await runCommand(
      ["git", "ls-files", "--others", "--exclude-standard"], dir);
    for (const relativePath of untracked.stdout.split("\n").filter(Boolean)) {
      if (seen.has(relativePath) || relativePath.startsWith("node_modules/")) continue;
      const diffResult = await runCommand(
        ["git", "diff", "--no-index", "--", "/dev/null", path.join(dir, relativePath)], dir);
      addFile(relativePath, "added", cleanGitDiff(diffResult.stdout, relativePath));
      if (files.length >= 200) { truncated = true; break; }
    }
  } else {
    const filesDir = path.join(agentHome, "checkpoints", project, id, "files");
    const before = new Set(await listProjectFiles(filesDir));
    const after = new Set(await listProjectFiles(dir));
    const all = [...new Set([...before, ...after])].sort();
    for (const relativePath of all) {
      const wasThere = before.has(relativePath);
      const isThere = after.has(relativePath);
      let status = "modified";
      if (!wasThere) status = "added";
      if (!isThere) status = "deleted";
      if (wasThere && isThere) {
        const [oldText, newText] = await Promise.all([
          readFile(path.join(filesDir, relativePath), "utf8").catch(() => null),
          readFile(path.join(dir, relativePath), "utf8").catch(() => null),
        ]);
        if (oldText === newText) continue;
        if (oldText === null || newText === null ||
            oldText.includes("\0") || newText.includes("\0")) {
          addFile(relativePath, status, "[binary or unreadable file]\n");
          continue;
        }
      }
      const diffResult = await runCommand(["git", "diff", "--no-index", "--",
        wasThere ? path.join(filesDir, relativePath) : "/dev/null",
        isThere ? path.join(dir, relativePath) : "/dev/null"], dir);
      addFile(relativePath, status, cleanGitDiff(diffResult.stdout, relativePath));
      if (files.length >= 200) { truncated = true; break; }
    }
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { checkpoint: entry, files, truncated };
}

// --- ACP client ------------------------------------------------------------
// One OpenCode process per prompt: initialize, session/new, session/prompt,
// streamed session/update notifications, permission requests answered by
// policy, session/cancel on disconnect or timeout.

// Codecelot's own MCP tools (agent/mcp-server.mjs) and their permission
// classes. Calls to them are answered allow here because the Codecelot
// server enforces the user's table, confinement, secret refusal, and
// checkpoints itself; asking twice would double-prompt. The env
// deny-all policy still refuses everything.
const codecelotToolClasses = {
  list_files: "read", read_file: "read", search_code: "read",
  list_blocks: "read", read_block: "read", block_wires: "read",
  relationships: "read", list_tests: "read", list_rules: "read", rule_templates: "read",
  network_errors: "read", runtime_errors: "read", live_events: "read",
  performance_report: "read", network_performance: "read",
  project_status: "read", list_checkpoints: "read", monitor_health: "read",
  git_status: "read", git_diff: "read", git_log: "read",
  file_history: "read", list_skills: "read",
  run_tests: "runChecks", run_native_tests: "runChecks", check_rules: "runChecks", run_chain: "runChecks", verify_app: "runChecks",
  list_native_tests: "read",
  proof_obligation: "read",
  edit_file: "write", write_file: "write", propose_change: "write",
  apply_change: "write", propose_skill_change: "write",
  git_stage: "write", git_unstage: "write", git_commit: "write",
  git_branch: "write", git_init: "write",
  install_project: "runProject", run_command: "runProject",
  run_terminal_command: "runProject",
  delete_file: "destructive", stop_command: "destructive",
  restore_checkpoint: "destructive",
};

// codecelotToolName extracts a Codecelot tool name from a harness tool
// title or kind, tolerating the prefixes harnesses add (codecelot_,
// codecelot-, mcp...). Returns "" when the text names no Codecelot tool.
function codecelotToolName(text) {
  for (const token of String(text || "").toLowerCase().split(/[^a-z0-9_-]+/)) {
    let candidate = token.replace(/^[_-]+/, "");
    let stripped = true;
    while (stripped) {
      stripped = false;
      for (const prefix of ["codecelot", "mcp"]) {
        if (candidate.startsWith(prefix + "_") || candidate.startsWith(prefix + "-")) {
          candidate = candidate.slice(prefix.length + 1).replace(/^[_-]+/, "");
          stripped = true;
        }
      }
    }
    if (candidate in codecelotToolClasses) return candidate;
  }
  return "";
}

// codecelotMcpServers is the session/new MCP list: one stdio server, the
// tools wrapper next to this sidecar, told which project it serves and
// where the Codecelot server lives.
function codecelotMcpServers(project) {
  return [{
    name: "codecelot",
    command: process.execPath,
    args: [fileURLToPath(new URL("./mcp-server.mjs", import.meta.url))],
    env: [
      { name: "CODECELOT_PROJECT", value: project },
      { name: "CODECELOT_SERVER_URL", value: process.env.CODECELOT_SERVER_URL || "http://codecelot:8080" },
      { name: "CODECELOT_WORKSPACE_ROOT", value: workspaceRoot },
    ],
  }];
}

// nativeToolClass classes a harness-native tool call the same way the
// Codecelot tools are classed, so one table governs both routes.
function nativeToolClass(kind) {
  switch (kind) {
    case "read": case "search": return "read";
    case "edit": case "move": return "write";
    case "delete": return "destructive";
    case "execute": return "runProject";
    default: return "";
  }
}

// permissionDecision answers one ACP permission request. Codecelot MCP
// tools pass (the server enforces the table). Native calls must stay
// inside the project, never touch secret files, and then follow the
// same allow/ask/deny table through the server's permission check,
// which pauses for the user when the class is set to ask.
async function permissionDecision(params, project, dir) {
  if (permissionPolicy === "allow-all") return { allowed: true, reason: "allow-all policy" };
  if (permissionPolicy === "deny-all") return { allowed: false, reason: "deny-all policy" };
  const toolCall = params.toolCall || {};
  const toolName = codecelotToolName(toolCall.title) || codecelotToolName(toolCall.kind) ||
    codecelotToolName(toolCall.name) || codecelotToolName(toolCall.toolName);
  if (toolName) return { allowed: true, reason: "Codecelot tool; the server enforces permissions", toolName };
  const kind = toolCall.kind || "";
  const toolClass = nativeToolClass(kind);
  if (!toolClass) {
    return { allowed: false, reason: `tool kind "${kind || "unknown"}" is not offered inside the project` };
  }
  const locations = toolCall.locations || [];
  for (const location of locations) {
    const target = path.resolve(dir, location.path || "");
    if (target !== dir && !target.startsWith(dir + path.sep)) {
      return { allowed: false, reason: "path escapes the project folder" };
    }
    if (secretFileName(target)) {
      return { allowed: false, reason: "secret files are always refused" };
    }
  }
  const title = toolCall.title || kind;
  const serverUrl = (process.env.CODECELOT_SERVER_URL || "http://codecelot:8080").replace(/\/+$/, "");
  try {
    const response = await fetch(serverUrl + "/api/agent/permissions/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project, tool: title, class: toolClass,
        summary: `${title} (${kind})`,
        detail: locations.length
          ? "Files: " + locations.map((location) => location.path).join(", ")
          : "Inside the project folder, in the agent container.",
      }),
      signal: AbortSignal.timeout(9.5 * 60 * 1000),
    });
    const body = await response.json().catch(() => ({}));
    if (body.allowed) return { allowed: true, reason: "permission table", toolClass };
    return { allowed: false, reason: body.reason || "refused by the permission table", toolClass };
  } catch (error) {
    return { allowed: false, reason: `permission check unreachable (${error.message}); refused`, toolClass };
  }
}

function pickPermissionOption(options, allowed) {
  const wanted = allowed ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  return options.find((option) => wanted.includes(option.kind)) || options[0];
}

// normalizeUpdate turns one ACP session/update into a Codecelot event.
function normalizeUpdate(params) {
  const update = params.update || {};
  const kind = update.sessionUpdate || "update";
  if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    return { type: "message", text: update.content?.text || "" };
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const locations = (update.locations || []).map((location) => location.path);
    // name names the Codecelot tool behind the call when the title
    // carries one, so the UI can label and light the graph for it.
    const name = codecelotToolName(update.title) || codecelotToolName(update.kind) ||
      codecelotToolName(update.name) || codecelotToolName(update.toolName);
    const writeTools = ["edit_file", "write_file", "apply_change", "delete_file", "restore_checkpoint"];
    const edited = update.status === "completed" &&
      (update.kind === "edit" || update.kind === "delete" || writeTools.includes(name));
    return {
      type: edited ? "file-changed" : "tool",
      // toolCallId lets the UI fold pending/in_progress/completed updates
      // of one call into a single row instead of flooding the chat.
      id: update.toolCallId || "",
      title: update.title || update.kind || "tool",
      ...(name ? { name } : {}),
      status: update.status || "",
      locations,
    };
  }
  if (kind === "plan") return { type: "tool", title: "plan", status: "", locations: [] };
  return { type: "update", title: kind, status: "", locations: [] };
}

// offeredModels lists model values from a session/new result, from the
// configOptions select when present, else the older models list.
function offeredModels(session) {
  const option = (session.configOptions || []).find((item) => item.id === "model");
  if (option?.options?.length) {
    return option.options.map((item) => (typeof item === "string" ? item : item.value)).filter(Boolean);
  }
  return (session.models?.availableModels || []).map((item) => item.modelId).filter(Boolean);
}

// selectModel sets the session model before prompting. Without this the
// harness default may be a model the login cannot use ("Invalid credential").
// Throws a plain error naming the model and any spark/free options offered.
async function selectModel(session, model, request, emit) {
  const offered = offeredModels(session);
  const hint = offered.filter((value) => /spark|free/i.test(value));
  const hintText = hint.length ? ` Offered spark/free models: ${hint.join(", ")}.` : "";
  if (offered.length && !offered.includes(model)) {
    throw new Error(`harness model "${model}" is not offered for this login.${hintText} Change Settings ▸ Harness model.`);
  }
  try {
    await request("session/set_config_option", { sessionId: session.sessionId, configId: "model", value: model });
  } catch (error) {
    throw new Error(`could not select harness model "${model}": ${error.message}.${hintText} Check the login with: docker compose exec agent opencode auth list`);
  }
  emit({ type: "model", model });
}

async function runAcpPrompt(project, prompt, model, emit, isGone) {
  const dir = projectDir(project);
  const checkpoint = await makeCheckpoint(project, "before agent prompt");
  emit({ type: "checkpoint", checkpoint });
  const child = spawn(opencodeBin, ["acp"], { cwd: dir, env: childEnv() });
  let nextId = 1;
  const pending = new Map();
  let buffer = "";
  let sessionId = "";
  let finished = false;

  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ jsonrpc: "2.0", id, method, params });
    });

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id !== undefined && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message || "ACP error"));
        else resolve(message.result);
      } else if (message.method === "session/update") {
        emit(normalizeUpdate(message.params || {}));
      } else if (message.method === "session/request_permission") {
        const params = message.params || {};
        // The decision can pause on the user's approval prompt, so it
        // answers asynchronously; other ACP messages keep flowing.
        permissionDecision(params, project, dir).then((decision) => {
          const option = pickPermissionOption(params.options || [], decision.allowed);
          emit({
            type: "permission",
            title: params.toolCall?.title || params.toolCall?.kind || "tool",
            allowed: decision.allowed,
            reason: decision.reason,
            ...(decision.toolName ? { name: decision.toolName } : {}),
            ...(decision.toolClass ? { toolClass: decision.toolClass } : {}),
          });
          send({
            jsonrpc: "2.0",
            id: message.id,
            result: { outcome: { outcome: "selected", optionId: option?.optionId } },
          });
        });
      } else if (message.method) {
        // fs/*, terminal/* and friends: not offered; the harness has the
        // workspace already inside this container.
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not offered by Codecelot" } });
      }
    }
  });
  let stderrText = "";
  child.stderr.on("data", (chunk) => { if (stderrText.length < maxOutputBytes) stderrText += chunk; });

  const timeoutMs = Number(process.env.AGENT_PROMPT_TIMEOUT_MS || 600000);
  const timer = setTimeout(() => {
    if (sessionId) send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    setTimeout(() => child.kill("SIGKILL"), 5000);
  }, timeoutMs);
  const goneTimer = setInterval(() => {
    if (isGone() && !finished) {
      if (sessionId) send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
      setTimeout(() => child.kill("SIGKILL"), 2000);
      clearInterval(goneTimer);
    }
  }, 500);

  try {
    await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "codecelot", version: "0.0.1" },
    });
    const session = await request("session/new", { cwd: dir, mcpServers: codecelotMcpServers(project) });
    sessionId = session.sessionId;
    if (model) await selectModel(session, model, request, emit);
    const result = await request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prompt }],
    });
    emit({ type: "turn-done", stopReason: result?.stopReason || "end_turn", checkpoint });
  } catch (error) {
    emit({ type: "error", message: String(error.message || error), stderr: stderrText.slice(-2000) });
  } finally {
    finished = true;
    clearTimeout(timer);
    clearInterval(goneTimer);
    child.kill("SIGTERM");
  }
}


// --- Long-running project processes ---------------------------------------
// Package scripts and user-entered manual commands started inside the
// agent container only:
// workspace folder as cwd, scrubbed env, checkpoint first, logs capped.
// Ports they open live inside this container, not on the host; the
// preview proxy below forwards browser requests to them.

const processes = new Map();
let nextProcessId = 1;
const maxProcesses = 4;

// processView is the JSON shape the UI sees for one process.
function processView(entry) {
  return {
    id: entry.id,
    project: entry.project,
    script: entry.script,
    command: entry.command,
    dir: entry.dir,
    status: entry.status,
    startedAt: entry.startedAt,
    exitCode: entry.exitCode,
    exitSignal: entry.exitSignal || null,
    watch: Boolean(entry.watch),
    restarts: entry.restarts || 0,
    lastRestartAt: entry.lastRestartAt || null,
    watchNote: entry.watchNote || "",
    logs: entry.logs,
  };
}

// startProcess validates a package script or a user-entered manual
// command, checkpoints, then spawns it in its own process group so stop
// can kill the whole tree. Manual commands run through sh -c inside the
// agent container only, in a folder confined to the project.
async function startProcess(project, dir, script, command, options = {}) {
  const manualCommand = String(command || "").trim();
  if (Boolean(script) === Boolean(manualCommand)) {
    throw new Error("give either a package script or a manual command");
  }
  if (script && !/^[\w:.-]{1,64}$/.test(script)) throw new Error("bad script name");
  if (manualCommand && (manualCommand.length > 1000 || /[\0\r\n]/.test(manualCommand))) {
    throw new Error("manual command must be one line, at most 1000 characters");
  }
  if (dir && (dir.startsWith("/") || dir.split("/").includes("..") || /[\0\r\n]/.test(dir))) {
    throw new Error("bad command folder");
  }
  const root = await realpath(projectDir(project));
  let cwd;
  try {
    cwd = await realpath(dir ? path.join(root, dir) : root);
    if (!(await stat(cwd)).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new Error(`command folder not found: ${dir || "project root"}`);
  }
  if (cwd !== root && !cwd.startsWith(root + path.sep)) throw new Error("command folder escapes the project");
  if (script) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(cwd, "package.json"), "utf8"));
    } catch {
      throw new Error(`no readable package.json in ${dir || "project root"}`);
    }
    if (!manifest.scripts?.[script]) throw new Error(`package.json has no "${script}" script`);
  }
  const label = script ? `npm run ${script}` : manualCommand;
  const running = [...processes.values()].filter((entry) => entry.status === "running");
  const existing = running.find((entry) => entry.project === project && entry.dir === dir &&
      entry.script === script && entry.command === manualCommand);
  // Starting what is already running is not an error: hand back the
  // live process so the caller reuses it (no new checkpoint either).
  if (existing) {
    if (typeof options.watch === "boolean") setProcessWatch(existing, options.watch);
    return { entry: existing, alreadyRunning: true };
  }
  // Starting a twin while the old one is still stopping frees no
  // port and looks like the stop restarted it; refuse plainly.
  const stopping = [...processes.values()].find((entry) => entry.status === "stopping" &&
      entry.project === project && entry.dir === dir &&
      entry.script === script && entry.command === manualCommand);
  if (stopping) throw new Error(`${label} is still stopping; wait a moment and try again`);
  if (running.length >= maxProcesses) throw new Error(`at most ${maxProcesses} project processes at once; stop one first`);
  const checkpoint = await makeCheckpoint(project, `before ${label}`);
  const entry = {
    id: nextProcessId++,
    project,
    dir,
    script,
    command: manualCommand,
    cwd,
    root,
    label,
    status: "running",
    startedAt: new Date().toISOString(),
    exitCode: null,
    logs: "",
    child: null,
    checkpoint,
    watch: false,
    watcher: null,
    restartTimer: null,
    restarting: false,
    restartQueued: false,
    // Bumped by a user Stop; a restart that started before it must
    // not respawn the process the user just stopped.
    restartGeneration: 0,
    restartTimes: [],
    restarts: 0,
    lastRestartAt: null,
    watchNote: "",
  };
  processes.set(entry.id, entry);
  spawnProcessChild(entry);
  if (options.watch) setProcessWatch(entry, true);
  return { entry, alreadyRunning: false };
}



// angularCliMajor reads the project's declared @angular/cli major
// from the nearest package.json (cwd up to root), "" when undeclared.
function angularCliMajor(cwd, root) {
  let current = cwd;
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(current, "package.json"), "utf8"));
      const spec = manifest.devDependencies?.["@angular/cli"] ?? manifest.dependencies?.["@angular/cli"] ?? "";
      const major = String(spec).match(/(\d+)\./)?.[1];
      if (major) return major;
    } catch { /* no manifest here; keep walking up */ }
    if (!root || current === root) return "";
    const parent = path.dirname(current);
    if (parent === current || !parent.startsWith(root)) return "";
    current = parent;
  }
}

const angularInstallGuidance =
  "Angular CLI (ng) is a project dependency, not a container binary. " +
  "Run Install in the Build tab (npm install) so node_modules/.bin/ng exists, " +
  "then run npm start (ng serve) from Run commands.";

// resolveManualCommand rewrites a bare "ng ..." manual command when
// the project has no local CLI yet: npx fetches @angular/cli (pinned
// to the project's declared major when known) instead of dying with
// "ng: not found". With a local .bin/ng, PATH already resolves it.
function resolveManualCommand(entry) {
  const match = entry.command.match(/^ng(\s+.*)?$/s);
  if (!match) return { command: entry.command, note: "" };
  const localNg = localBinDirs(entry.cwd, entry.root)
    .some((bin) => existsSync(path.join(bin, "ng")));
  if (localNg) return { command: entry.command, note: "" };
  const isAngular = existsSync(path.join(entry.cwd, "angular.json"))
    || existsSync(path.join(entry.root, "angular.json"))
    || angularCliMajor(entry.cwd, entry.root);
  if (!isAngular) return { command: entry.command, note: "" };
  const major = angularCliMajor(entry.cwd, entry.root);
  const pkg = major ? `@angular/cli@${major}` : "@angular/cli";
  return {
    command: `npx --yes --package=${pkg} ng${match[1] ?? ""}`,
    note: `[codecelot] no local ng yet; using npx ${pkg}. ${angularInstallGuidance}\n`,
  };
}

// spawnProcessChild (re)starts one entry's command in its own
// process group. Live-reload restarts reuse the entry (same id, same
// logs) so the UI card and preview stay attached.
function spawnProcessChild(entry) {
  const env = childEnv(localBinDirs(entry.cwd, entry.root));
  const resolved = entry.script ? null : resolveManualCommand(entry);
  if (resolved?.note && !entry.angularNoteShown) {
    entry.angularNoteShown = true;
    entry.logs = (entry.logs + resolved.note).slice(-maxOutputBytes);
  }
  const child = entry.script
    ? spawn("npm", ["run", entry.script], { cwd: entry.cwd, env, detached: true })
    : spawn("/bin/sh", ["-c", resolved.command], { cwd: entry.cwd, env, detached: true });
  entry.child = child;
  entry.closed = false;
  entry.exitSignal = null;
  const appendLog = (chunk) => {
    entry.logs = (entry.logs + chunk).slice(-maxOutputBytes);
  };
  child.stdout.on("data", appendLog);
  child.stderr.on("data", appendLog);
  child.on("error", (error) => {
    if (entry.child !== child) return;
    entry.status = "failed";
    appendLog(`\n${error.message}\n`);
  });
  child.on("close", (code, signal) => {
    if (entry.child !== child) return;
    entry.closed = true;
    entry.exitSignal = signal || null;
    if (entry.status === "running" || entry.status === "stopping") {
      // The wrapper (npm/sh) exiting is not proof the server
      // grandchild died; stopProcess verifies the whole group.
      entry.status = entry.stopRequested ? "stopping" : code === 0 ? "exited" : "failed";
    }
    entry.exitCode = code;
    if (code === 127 && /\bng: (not found|command not found)/.test(entry.logs)
        && !entry.logs.includes("Run Install in the Build tab")) {
      appendLog(`\n[codecelot] ${angularInstallGuidance}\n`);
    }
  });
}

// Live reload: language-agnostic file watcher in the agent container.
// Opt-in per process; any project file save restarts the command, so
// apps need no nodemon/watch script of their own. Generated and data
// folders are ignored so installs/builds/app-written data cannot
// restart-loop the server.
const watchIgnoredDirs = new Set([...generatedDirs, "data"]);
function watchPathIgnored(filename) {
  if (!filename) return false;
  const parts = String(filename).split(/[\\/]/);
  if (parts.some((part) => watchIgnoredDirs.has(part))) return true;
  return /\.(log|tmp|swp|swo)$/.test(parts[parts.length - 1] || "")
    || (parts[parts.length - 1] || "").startsWith(".#");
}

function setProcessWatch(entry, enabled) {
  entry.watch = Boolean(enabled);
  if (!enabled) {
    entry.watcher?.close();
    entry.watcher = null;
    if (entry.restartTimer) clearTimeout(entry.restartTimer);
    entry.restartTimer = null;
    // A queued restart must not fire after watch is turned off. An
    // in-flight restart rechecks entry.watch before respawning.
    entry.restartQueued = false;
    entry.watchNote = "";
    return entry;
  }
  if (entry.watcher) return entry;
  try {
    entry.watcher = watchFs(entry.root, { recursive: true }, (_event, filename) => {
      if (watchPathIgnored(filename)) return;
      if (entry.restartTimer) clearTimeout(entry.restartTimer);
      // Debounce editor save bursts (write+rename+chmod) into one restart.
      entry.restartTimer = setTimeout(() => {
        entry.restartTimer = null;
        void restartProcess(entry, String(filename || "a project file"));
      }, 500);
    });
    entry.watcher.on("error", (error) => {
      entry.watchNote = `live reload watcher failed: ${error.message}`;
      entry.watcher = null;
    });
    entry.watchNote = "watching project files; saves restart this command";
  } catch (error) {
    entry.watch = false;
    entry.watchNote = `live reload unavailable: ${error.message}`;
  }
  return entry;
}

// Restart cap: an app that writes a watched file on every boot would
// otherwise restart-loop forever. Past the cap, live reload disarms
// itself with a note; the process keeps running as-is.
const maxRestartsPerWindow = 10;
const restartWindowMs = 60000;

async function restartProcess(entry, changedFile) {
  // "stopping" here means a user Stop is already in flight (a
  // restart's own stop starts after this check): never resurrect it.
  if (!entry.watch || entry.status === "stopped" || entry.status === "stopping") return;
  if (entry.restarting) { entry.restartQueued = true; return; }
  const now = Date.now();
  entry.restartTimes = entry.restartTimes.filter((at) => now - at < restartWindowMs);
  if (entry.restartTimes.length >= maxRestartsPerWindow) {
    entry.logs = (entry.logs
      + `[live reload] ${maxRestartsPerWindow} restarts in a minute; live reload turned off to break the loop\n`).slice(-maxOutputBytes);
    setProcessWatch(entry, false);
    entry.watchNote = "live reload turned off: too many restarts in a minute (a file the app writes on boot?)";
    return;
  }
  entry.restarting = true;
  const generation = entry.restartGeneration;
  try {
    entry.logs = (entry.logs
      + `\n[live reload] ${changedFile} changed; restarting ${entry.label}\n`).slice(-maxOutputBytes);
    if (entry.status === "running" || entry.status === "stopping") {
      await stopProcess(entry.id, { fromRestart: true });
      // Stop or watch-off during the stop above wins over this
      // restart: a user Stop bumps the generation (and disarms
      // watch), watch-off clears entry.watch. No await between this
      // check and the respawn, so nothing can slip in between.
      if (generation !== entry.restartGeneration || !entry.watch) {
        entry.logs = (entry.logs
          + "[live reload] restart cancelled: stopped or watch turned off\n").slice(-maxOutputBytes);
        if (entry.watch && entry.status === "stopped") {
          // Watch was re-armed after the Stop; a stopped process
          // cannot be restarted by saves, so say so instead of
          // leaving a watcher that never fires.
          setProcessWatch(entry, false);
          entry.watchNote = "stopped during restart; start the command to watch it again";
        }
        return;
      }
      if (entry.status === "running") {
        entry.logs = (entry.logs
          + "[live reload] restart skipped: old process would not stop\n").slice(-maxOutputBytes);
        return;
      }
    }
    entry.stopRequested = false;
    entry.stopPromise = null;
    entry.exitCode = null;
    entry.status = "running";
    entry.startedAt = new Date().toISOString();
    entry.restarts += 1;
    entry.restartTimes.push(Date.now());
    entry.lastRestartAt = entry.startedAt;
    spawnProcessChild(entry);
  } finally {
    entry.restarting = false;
    if (entry.restartQueued) {
      entry.restartQueued = false;
      void restartProcess(entry, changedFile);
    }
  }
}

// stopProcess kills the whole process group and waits until it has
// actually exited: SIGTERM first, SIGKILL after a grace period for
// servers that ignore SIGTERM (npm wrappers included). Returning
// "stopped" before the exit is verified is how a server kept
// serving while every layer claimed it was stopped.
async function stopProcess(id, options = {}) {
  const entry = processes.get(Number(id));
  if (!entry) throw new Error("process not found");
  if (!options.fromRestart) {
    // A user Stop wins over any in-flight live-reload restart, even
    // one already awaiting this same stop: bump the generation so
    // the restart sees the change and does not respawn, and disarm
    // watch so the next save cannot resurrect it either. The
    // restart's own stop (fromRestart) must do neither.
    entry.restartGeneration += 1;
    entry.restartQueued = false;
    if (entry.watch) setProcessWatch(entry, false);
  }
  if (entry.status !== "running" && entry.status !== "stopping") return entry;
  if (entry.stopPromise) return entry.stopPromise;
  entry.stopRequested = true;
  entry.status = "stopping";
  const signalGroup = (signal) => {
    try { process.kill(-entry.child.pid, signal); return true; } catch { /* group gone */ }
    try { return entry.child.kill(signal); } catch { return false; }
  };
  // A zombie is dead: its port is free and SIGKILL cannot clear it.
  // Dev servers leave zombie grandchildren (vite/esbuild, tsx watch)
  // adopted by this sidecar as container PID 1, which Node does not
  // reap; kill(-pgid, 0) then reports the group alive forever, stop
  // "fails", and the card flips back to Running. Scan /proc and only
  // count live (non-zombie) group members.
  const groupAlive = async () => {
    try {
      const pids = await readdir("/proc");
      let sawGroup = false;
      for (const pid of pids) {
        if (!/^\d+$/.test(pid)) continue;
        let statText;
        try { statText = await readFile(`/proc/${pid}/stat`, "utf8"); } catch { continue; }
        // comm in parens may contain spaces/parens; fields after the
        // last ")" are: state ppid pgrp ...
        const fields = statText.slice(statText.lastIndexOf(")") + 2).split(" ");
        if (Number(fields[2]) !== entry.child.pid) continue;
        sawGroup = true;
        if (fields[0] !== "Z" && fields[0] !== "X") return true;
      }
      if (sawGroup) return false; // only zombies left: really stopped
    } catch { /* no /proc: fall through to the signal probe */ }
    try { process.kill(-entry.child.pid, 0); return true; } catch { return false; }
  };
  const waitGroupGone = async (ms) => {
    const deadline = Date.now() + ms;
    while (await groupAlive() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return !await groupAlive();
  };
  entry.stopPromise = (async () => {
    signalGroup("SIGTERM");
    if (!await waitGroupGone(2000)) {
      signalGroup("SIGKILL");
      await waitGroupGone(3000);
    }
    if (!await groupAlive()) {
      entry.status = "stopped";
    } else {
      // Honest state: still alive after SIGKILL (unkillable wait,
      // or a grandchild escaped the group). Callers must not claim
      // the server stopped.
      entry.status = "running";
      entry.stopRequested = false;
      entry.stopPromise = null;
      entry.logs = (entry.logs + "\n[stop failed: process still running after SIGTERM and SIGKILL]\n").slice(-maxOutputBytes);
    }
    return entry;
  })();
  return entry.stopPromise;
}


// --- Agent preview proxy ----------------------------------------------------
// A dev server started here binds localhost inside this container. The
// Codecelot server forwards browser preview requests to /preview/<port>/...
// and this sidecar forwards them to that localhost port, so the app needs
// no --host flag and its port is never published on the host. Guard: only
// unprivileged ports, only loopback. Vite/Node often bind ::1 when asked
// for localhost, while other servers bind 127.0.0.1, so try both.

// Preview request events: every request through the preview proxy is
// recorded in a small ring buffer so the UI can light the graph blocks
// that served it. Poll with ?since=<last id seen>.
const previewEvents = [];
let nextPreviewEventId = 1;
// Revision counter: every create AND every body-merge bumps it, and
// polls ask since=<last revision>. Without it, a proxy event polled
// before the browser report merged its body in was never re-sent, so
// Real input appeared only when timing happened to line up.
let nextPreviewEventRev = 1;
const previewBootId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const maxPreviewEvents = 400;
// Capture state per preview port: armed choice (from the preview URL
// flag or the UI arming a running project's port) plus the open
// page's heartbeat, so the UI can say armed/waiting/connected instead
// of guessing. Memory only, like the events themselves.
const captureState = new Map();
const interceptorVersion = 6;
function captureEntry(port) {
  let entry = captureState.get(port);
  if (!entry) {
    entry = {
      port, armed: false, capture: false, pageCapture: false, uiArmed: false,
      interceptorVersion: 0, lastSeenAt: "", path: "",
    };
    captureState.set(port, entry);
  }
  return entry;
}
function armCapture(port, capture, fromUi = false) {
  const entry = captureEntry(port);
  // The UI setting is the authority once it has armed a port: a
  // preview window opened earlier still carries its old
  // ?__codecelot_capture=0/1 flag, and reloading it must not
  // silently disarm (or re-arm) what the setting now says.
  if (!fromUi && entry.uiArmed) return entry;
  if (fromUi) entry.uiArmed = true;
  entry.armed = true;
  entry.capture = Boolean(capture);
  return entry;
}
function captureStatus() {
  const now = Date.now();
  return {
    bootId: previewBootId,
    interceptorVersion,
    ports: [...captureState.values()].map((entry) => ({
      ...entry,
      pageConnected: Boolean(entry.lastSeenAt)
        && now - Date.parse(entry.lastSeenAt) < 6000,
    })),
  };
}

function recordPreviewEvent(method, appPath, status, port, startedAt, source = "preview", durationMs = null, bodies = null) {
  // The browser interceptor and the proxy can both see one API call
  // (relative /api through Vite's own proxy); keep one copy, merging
  // captured bodies into it when the browser report carries them.
  const duplicate = bodies?.kind === "runtime" || bodies?.kind === "interaction" ? null : previewEvents.slice(-30).find((entry) =>
    entry.kind !== "runtime" && entry.source !== source && entry.method === method && entry.path === appPath &&
    entry.status === status && Date.now() - Date.parse(entry.at) < 5000);
  if (duplicate) {
    if (bodies?.requestBody !== undefined) duplicate.requestBody = bodies.requestBody;
    if (bodies?.responseBody !== undefined) duplicate.responseBody = bodies.responseBody;
    if (bodies?.bodyTruncated) duplicate.bodyTruncated = true;
    for (const field of ["query", "requestHeaders", "responseHeaders",
      "requestSize", "responseSize", "requestBodyMalformed", "responseBodyMalformed"]) {
      if (bodies?.[field] !== undefined) duplicate[field] = bodies[field];
    }
    duplicate.rev = nextPreviewEventRev++;
    duplicate.at = new Date().toISOString();
    return;
  }
  previewEvents.push({
    id: nextPreviewEventId++,
    rev: nextPreviewEventRev++,
    method,
    path: appPath,
    status,
    durationMs: durationMs ?? Math.round(performance.now() - startedAt),
    at: new Date().toISOString(),
    port,
    source,
    ...(bodies?.requestBody !== undefined ? { requestBody: bodies.requestBody } : {}),
    ...(bodies?.responseBody !== undefined ? { responseBody: bodies.responseBody } : {}),
    ...(bodies?.bodyTruncated ? { bodyTruncated: true } : {}),
    ...(bodies?.query ? { query: bodies.query } : {}),
    ...(bodies?.requestHeaders ? { requestHeaders: bodies.requestHeaders } : {}),
    ...(bodies?.responseHeaders ? { responseHeaders: bodies.responseHeaders } : {}),
    ...(bodies?.requestSize !== undefined ? { requestSize: bodies.requestSize } : {}),
    ...(bodies?.responseSize !== undefined ? { responseSize: bodies.responseSize } : {}),
    ...(bodies?.requestBodyMalformed ? { requestBodyMalformed: true } : {}),
    ...(bodies?.responseBodyMalformed ? { responseBodyMalformed: true } : {}),
    ...(bodies?.kind ? { kind: bodies.kind } : {}),
    ...(bodies?.interactionType ? { interactionType: bodies.interactionType } : {}),
    ...(bodies?.targetTag ? { targetTag: bodies.targetTag } : {}),
    ...(bodies?.targetText ? { targetText: bodies.targetText } : {}),
    ...(bodies?.targetHref ? { targetHref: bodies.targetHref } : {}),
    ...(bodies?.runtimeKind ? { runtimeKind: bodies.runtimeKind } : {}),
    ...(bodies?.message ? { message: bodies.message } : {}),
    ...(bodies?.stack ? { stack: bodies.stack } : {}),
    ...(bodies?.sourceFile ? { sourceFile: bodies.sourceFile } : {}),
    ...(bodies?.line ? { line: bodies.line } : {}),
    ...(bodies?.column ? { column: bodies.column } : {}),
  });
  if (previewEvents.length > maxPreviewEvents) {
    // Prune expendable module-load successes first; bodies, errors,
    // and API calls are the evidence and survive a reload flood.
    const score = (entry) =>
      (entry.kind === "runtime" ? 5 : 0)
      + (entry.requestBody !== undefined || entry.responseBody !== undefined ? 4 : 0)
      + (entry.status >= 400 || entry.status === 0 ? 3 : 0)
      + (String(entry.path).startsWith("/api/") ? 2 : 0)
      + (entry.source === "browser" ? 1 : 0);
    const ranked = [...previewEvents].sort((a, b) => score(b) - score(a) || b.id - a.id);
    const keep = new Set(ranked.slice(0, maxPreviewEvents).map((entry) => entry.id));
    for (let index = previewEvents.length - 1; index >= 0; index -= 1) {
      if (!keep.has(previewEvents[index].id)) previewEvents.splice(index, 1);
    }
  }
}

// previewPortAllowed gates every port the preview/capture surface
// accepts: unprivileged only, and never this sidecar's own port —
// proxying to itself would loop requests back into the agent API.
function previewPortAllowed(value) {
  return Number.isInteger(value) && value >= 1024 && value <= 65535 && value !== port;
}

function previewTarget(pathname) {
  const match = pathname.match(/^\/preview\/(\d{1,5})(\/.*)?$/);
  if (!match) return null;
  const targetPort = Number(match[1]);
  if (!previewPortAllowed(targetPort)) return null;
  return { port: targetPort, appPath: match[2] || "/" };
}

// connectPreview tries IPv6 loopback first (Vite's usual localhost bind),
// then IPv4 loopback. Returns a connected socket or both dial errors.
function connectPreview(targetPort) {
  return new Promise((resolve, reject) => {
    // Defense in depth: callers already gate with previewPortAllowed.
    if (!previewPortAllowed(targetPort)) {
      reject(new Error(`preview port ${targetPort} is not allowed`));
      return;
    }
    const failures = [];
    const attempt = (hosts) => {
      if (hosts.length === 0) {
        reject(new Error(failures.join("; ")));
        return;
      }
      const [host, ...rest] = hosts;
      const socket = netConnect(targetPort, host);
      const onError = (error) => {
        failures.push(`${host}: ${error.code || error.message}`);
        socket.destroy();
        attempt(rest);
      };
      socket.once("error", onError);
      socket.once("connect", () => {
        socket.removeListener("error", onError);
        resolve(socket);
      });
    };
    attempt(["::1", "127.0.0.1"]);
  });
}

function previewFailure(response, target, error) {
  if (!response.headersSent) {
    response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
  }
  response.end(
    `Agent preview on port ${target.port} is not answering (${error.message}). ` +
    "Start the dev command and check its logs.\n",
  );
}



// Safe header capture for the Network inspector, only with the same
// opt-in as bodies. Cookie/auth/api-key style values are redacted (the
// name stays, so "session cookie was sent" is visible without the value);
// other values are truncated. Query strings get the same treatment for
// token/password/key style parameters.
const sensitiveHeader = /cookie|authorization|api[-_]?key|token|secret|password|session/i;
function safeHeaders(headers) {
  if (!headers || typeof headers !== "object") return undefined;
  const safe = {};
  for (const [name, value] of Object.entries(headers).slice(0, 40)) {
    const key = String(name).toLowerCase().slice(0, 80);
    if (!/^[a-z0-9-]+$/.test(key)) continue;
    safe[key] = sensitiveHeader.test(key)
      ? "[redacted]"
      : String(Array.isArray(value) ? value.join(", ") : value).slice(0, 512);
  }
  return Object.keys(safe).length ? safe : undefined;
}
function safeQuery(search) {
  const raw = String(search || "").replace(/^\?/, "");
  if (!raw) return undefined;
  const params = new URLSearchParams(raw);
  for (const key of [...params.keys()]) {
    if (sensitiveHeader.test(key)) params.set(key, "[redacted]");
  }
  return params.toString().slice(0, 1024) || undefined;
}
function headerSize(headers) {
  const length = Number(headers?.["content-length"]);
  return Number.isFinite(length) && length >= 0 ? length : undefined;
}

// Live-event interceptor injected into preview HTML. The app often calls
// its API at http://localhost:3000/api/... directly from the browser,
// bypassing this proxy entirely, so no request ever reaches the ring
// buffer. The script wraps fetch/XHR and reports method/path/status
// (bodies and safe headers only when opted in; cookie/auth values redacted) to a same-origin endpoint
// host, which the sidecar records instead of forwarding. No app code
// changes; removing the preview removes the script.
const liveReportPath = "/__codecelot/live-event";
// Ports whose preview page opted into body capture. The flag rides the
// first preview URL, but SPA navigation/reload drops the query string,
// so the choice is remembered here (memory only) until an explicit
// __codecelot_capture=0 preview URL turns it back off.

// Body capture is opt-in: the preview URL carries __codecelot_capture=1
// only when the user enabled it in Settings. Bodies can contain tokens
// or passwords, so capture is bounded (16 KiB each), JSON/text only,
// kept in this ring buffer's memory, and never written to disk.
const maxCapturedBodyChars = 16 * 1024;
function liveInterceptor(captureBodies) {
  return `<script data-codecelot="live-events">(function(){if(window.__codecelotLive)return;window.__codecelotLive=1;
var capture=${captureBodies ? "true" : "false"};
var version=${interceptorVersion};
function heartbeat(){try{fetch("/__codecelot/heartbeat",{method:"POST",headers:{"Content-Type":"application/json"},keepalive:true,
body:JSON.stringify({version:version,capture:capture,path:location.pathname})}).then(function(r){return r.json();}).then(function(state){
if(state&&typeof state.capture==="boolean")capture=state.capture;}).catch(function(){});}catch(e){}}
heartbeat();setInterval(heartbeat,2000);
function parseBody(text,expectJson){if(typeof text!=="string"||!text)return undefined;var truncated=text.length>${maxCapturedBodyChars};var kept=truncated?text.slice(0,${maxCapturedBodyChars}):text;
var trimmed=kept.trim();var looksJson=trimmed.charAt(0)==="{"||trimmed.charAt(0)==="[";
try{return{value:JSON.parse(kept),truncated:truncated};}catch(e){return{value:kept,truncated:truncated,malformed:Boolean(expectJson||looksJson)};}}
function safeHeaderValue(name,value){return /cookie|authorization|api[-_]?key|token|secret|password|session/i.test(name)?"[redacted]":String(value).slice(0,512);}
function headersOf(source){try{var out={};if(!source)return out;
if(typeof source.forEach==="function"){source.forEach(function(value,name){out[String(name).toLowerCase()]=safeHeaderValue(name,value);});return out;}
for(var name in source){if(Object.prototype.hasOwnProperty.call(source,name))out[String(name).toLowerCase()]=safeHeaderValue(name,source[name]);}
return out;}catch(e){return {};}}
function headerText(text){var out={};String(text||"").split(/\\r?\\n/).forEach(function(line){var at=line.indexOf(":");if(at>0){var name=line.slice(0,at).trim().toLowerCase();out[name]=safeHeaderValue(name,line.slice(at+1).trim());}});return out;}
function report(method,url,status,started,detail){try{var u=new URL(url,location.href);var local=["localhost","127.0.0.1","::1","[::1]"].indexOf(u.hostname)>=0||/\\.localhost$/.test(u.hostname);
if(u.pathname.indexOf("/__codecelot/")===0)return;if(u.pathname.indexOf("/api/")!==0&&!local)return;
var payload={method:String(method||"GET").toUpperCase(),path:u.pathname,status:status||0,durationMs:Math.round(performance.now()-started),port:Number(u.port)||0};
if(capture&&detail){for(var key in detail){if(detail[key]!==undefined)payload[key]=detail[key];}
if(u.search)payload.query=u.search.slice(1,1025);}
var body=JSON.stringify(payload);
if(navigator.sendBeacon&&navigator.sendBeacon("${liveReportPath}",new Blob([body],{type:"application/json"})))return;
fetch("${liveReportPath}",{method:"POST",headers:{"Content-Type":"application/json"},body:body,keepalive:true}).catch(function(){});}catch(e){}}
function bodyText(body){if(typeof body==="string")return Promise.resolve(body);
if(body&&typeof URLSearchParams!=="undefined"&&body instanceof URLSearchParams)return Promise.resolve(body.toString());
return Promise.resolve(undefined);}

function reportRuntime(kind,message,stack,filename,line,column){try{
message=String(message||"runtime error").slice(0,1000);stack=String(stack||"").slice(0,8000);
filename=String(filename||"").slice(0,1024);line=Number(line)||0;column=Number(column)||0;
var key=kind+"|"+message+"|"+filename+":"+line;var now=Date.now();
if(window.__codecelotRuntimeSeen&&window.__codecelotRuntimeSeen[key]&&now-window.__codecelotRuntimeSeen[key]<3000)return;
(window.__codecelotRuntimeSeen=window.__codecelotRuntimeSeen||{})[key]=now;
var payload={kind:"runtime",runtimeKind:kind,message:message,stack:stack,sourceFile:filename,line:line,column:column,path:location.pathname};
var body=JSON.stringify(payload);
if(navigator.sendBeacon&&navigator.sendBeacon("${liveReportPath}",new Blob([body],{type:"application/json"})))return;
fetch("${liveReportPath}",{method:"POST",headers:{"Content-Type":"application/json"},body:body,keepalive:true}).catch(function(){});}catch(e){}}
function runtimeLocation(stack){var pattern=/((?:https?:\\/\\/[^\\s()]+|\\/[^\\s()]+)\\.(vue|svelte|[tj]sx?|mjs|cjs)(?:\\?[^\\s():]*)?):(\\d+)(?::(\\d+))?/g;var first=null;var m;
while((m=pattern.exec(String(stack||"")))){var loc={file:m[1],line:Number(m[3]),column:Number(m[4]||0)};if(!first)first=loc;if(m[2]==="vue"||m[2]==="svelte"||m[2]==="ts"||m[2]==="tsx")return loc;}
return first||{file:"",line:0,column:0};}
window.addEventListener("error",function(event){try{
if(!event||(!event.message&&!event.error))return;
var err=event.error;var message=(err&&err.message)||event.message||"runtime error";
var stack=(err&&err.stack)||"";var loc=runtimeLocation(stack);
reportRuntime("error",message,stack,event.filename||loc.file,event.lineno||loc.line,event.colno||loc.column);}catch(e){}});
window.addEventListener("unhandledrejection",function(event){try{
var reason=event&&event.reason;var message=(reason&&reason.message)||String(reason||"unhandled rejection");
var stack=(reason&&reason.stack)||"";var loc=runtimeLocation(stack);
reportRuntime("unhandledrejection",message,stack,loc.file,loc.line,loc.column);}catch(e){}});
var originalWarn=console.warn;
if(originalWarn){console.warn=function(){try{
var text=Array.prototype.map.call(arguments,function(arg){
return arg&&arg.message?String(arg.message):String(arg);}).join(" ");
if(/\\[Vue warn\\]/.test(text)&&/(Unhandled error|error during)/i.test(text)){
var stack="";try{stack=new Error(text).stack||"";}catch(e){}
var loc=runtimeLocation(stack);
reportRuntime("vue-warn",text.slice(0,1000),stack,loc.file,loc.line,loc.column);}}catch(e){}
return originalWarn.apply(this,arguments);};}
function reportInteraction(type,target,earlyHref){try{
var el=target&&target.closest?target.closest("button,a,[role='tab'],[role='button'],input,select,textarea,label,summary"):target;
if(!el||!el.tagName)return;
var tag=String(el.tagName).toLowerCase();
var text="";
if(tag==="input"||tag==="select"||tag==="textarea"){
text=el.getAttribute("aria-label")||el.getAttribute("name")||el.getAttribute("placeholder")||tag;
}else{
text=(el.innerText||el.textContent||"").replace(/\\s+/g," ").trim()
||el.getAttribute("aria-label")||el.getAttribute("title")||tag;
}
var href="";
var anchor=el.closest?el.closest("a[href]"):null;
if(anchor){try{href=new URL(anchor.getAttribute("href"),location.href).pathname;}catch(e){}}
if(!href&&earlyHref)href=earlyHref;
var payload={kind:"interaction",interactionType:type,targetTag:tag,
targetText:String(text).slice(0,120),targetHref:href,path:location.pathname};
var body=JSON.stringify(payload);
if(navigator.sendBeacon&&navigator.sendBeacon("${liveReportPath}",new Blob([body],{type:"application/json"})))return;
fetch("${liveReportPath}",{method:"POST",headers:{"Content-Type":"application/json"},body:body,keepalive:true}).catch(function(){});}catch(e){}}
["click","submit","change"].forEach(function(type){
window.addEventListener(type,function(event){
var target=event.target;
// Capture the anchor href now: router navigation can detach or
// re-render the tab anchor before the delayed report reads it.
var earlyHref="";
try{var anchor=target&&target.closest?target.closest("a[href]"):null;
if(anchor)earlyHref=new URL(anchor.getAttribute("href"),location.href).pathname;}catch(e){}
// Report after the app handler and any router navigation settle,
// so path names the page the interaction landed on.
setTimeout(function(){reportInteraction(type,target,earlyHref);},150);
},true);});
var originalFetch=window.fetch;
if(originalFetch){window.fetch=function(input,init){var started=performance.now();var method=(init&&init.method)||(input&&input.method)||"GET";var url=typeof input==="string"?input:(input&&input.url)||"";
var requestPromise=capture?bodyText(init&&init.body).then(function(text){if(text!==undefined)return text;
if(input&&typeof input!=="string"&&input.clone){return input.clone().text().catch(function(){return undefined;});}return undefined;}):Promise.resolve(undefined);
var requestHeaders=capture?headersOf((init&&init.headers)||(input&&input.headers)):undefined;
return originalFetch.apply(this,arguments).then(function(r){
if(!capture){report(method,url,r.status,started);return r;}
var type=(r.headers&&r.headers.get&&r.headers.get("content-type"))||"";
var responsePromise=/json|text/.test(type)&&r.clone?r.clone().text().catch(function(){return undefined;}):Promise.resolve(undefined);
Promise.all([requestPromise,responsePromise]).then(function(texts){
var req=parseBody(texts[0],/json/i.test(requestHeaders&&requestHeaders["content-type"]||""));
var res=parseBody(texts[1],/json/i.test(type));
report(method,url,r.status,started,{requestBody:req&&req.value,responseBody:res&&res.value,
bodyTruncated:Boolean((req&&req.truncated)||(res&&res.truncated))||undefined,
requestHeaders:requestHeaders,responseHeaders:headersOf(r.headers),
requestSize:typeof texts[0]==="string"?texts[0].length:undefined,
responseSize:typeof texts[1]==="string"?texts[1].length:undefined,
requestBodyMalformed:req&&req.malformed||undefined,responseBodyMalformed:res&&res.malformed||undefined});});
return r;},function(e){report(method,url,0,started,capture?{requestHeaders:requestHeaders}:undefined);throw e;});};}
var X=window.XMLHttpRequest;
if(X){var open=X.prototype.open,send=X.prototype.send;
X.prototype.open=function(m,u){this.__codecelot={method:m,url:u,headers:{}};return open.apply(this,arguments);};
var setHeader=X.prototype.setRequestHeader;
if(setHeader){X.prototype.setRequestHeader=function(name,value){if(this.__codecelot)this.__codecelot.headers[String(name).toLowerCase()]=safeHeaderValue(name,value);return setHeader.apply(this,arguments);};}
X.prototype.send=function(body){var self=this,started=performance.now();var requestText=capture&&typeof body==="string"?body:undefined;
self.addEventListener("loadend",function(){if(!self.__codecelot)return;
var responseText=capture&&(!self.responseType||self.responseType==="text")?self.responseText:undefined;
var responseHeaders=capture&&self.getAllResponseHeaders?headerText(self.getAllResponseHeaders()):undefined;
var req=parseBody(requestText,/json/i.test(self.__codecelot.headers["content-type"]||""));
var res=parseBody(responseText,/json/i.test(responseHeaders&&responseHeaders["content-type"]||""));
report(self.__codecelot.method,self.__codecelot.url,self.status,started,{requestBody:req&&req.value,responseBody:res&&res.value,
bodyTruncated:Boolean((req&&req.truncated)||(res&&res.truncated))||undefined,
requestHeaders:self.__codecelot.headers,responseHeaders:responseHeaders,
requestSize:typeof requestText==="string"?requestText.length:undefined,
responseSize:typeof responseText==="string"?responseText.length:undefined,
requestBodyMalformed:req&&req.malformed||undefined,responseBodyMalformed:res&&res.malformed||undefined});});
return send.apply(this,arguments);};}
})();</script>`;
}

// injectLiveInterceptor puts the script early in <head> so it wraps
// fetch before app code runs.
function injectLiveInterceptor(html, captureBodies = false) {
  if (html.includes('data-codecelot="live-events"')) return html;
  const script = liveInterceptor(captureBodies);
  const head = html.search(/<head\b[^>]*>/i);
  if (head >= 0) {
    const at = html.indexOf(">", head) + 1;
    return html.slice(0, at) + script + html.slice(at);
  }
  const body = html.search(/<body\b[^>]*>/i);
  if (body >= 0) return html.slice(0, body) + script + html.slice(body);
  return script + html;
}

// handleHeartbeat records that an app page with the interceptor is
// open, and answers with the armed capture choice: a page loaded
// before capture was enabled switches capturing on within one
// heartbeat, no reopen needed. Version rides along so a stale page
// (old interceptor) is visible as such.
async function handleHeartbeat(request, response, target) {
  try {
    const body = await readBody(request);
    const entry = captureEntry(target.port);
    entry.lastSeenAt = new Date().toISOString();
    entry.pageCapture = Boolean(body.capture);
    entry.interceptorVersion = Math.max(0, Number(body.version) || 0);
    entry.path = String(body.path || "").slice(0, 512);
    sendJson(response, 200, {
      capture: entry.capture,
      armed: entry.armed,
      interceptorVersion,
    });
  } catch {
    response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("bad heartbeat\n");
  }
}

// handleLiveReport records one browser-reported API call. Guard: known
// methods, plain absolute path, bounded fields; nothing else is stored.
async function handleLiveReport(request, response, target) {
  try {
    const body = await readBody(request);
    if (body.kind === "interaction") {
      const interactionType = ["click", "submit", "change"].includes(body.interactionType)
        ? body.interactionType : "click";
      let appPath = String(body.path || "/").split(/[?#]/)[0].slice(0, 2048);
      if (!appPath.startsWith("/")) appPath = `/${appPath}`;
      const targetHref = String(body.targetHref || "").split(/[?#]/)[0].slice(0, 2048);
      recordPreviewEvent("INTERACTION", appPath, 200, target.port, performance.now(),
        "browser", 0, {
          kind: "interaction", interactionType,
          targetTag: String(body.targetTag || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40),
          targetText: String(body.targetText || "").replace(/\s+/g, " ").trim().slice(0, 120),
          targetHref: targetHref.startsWith("/") ? targetHref : "",
        });
      const seenInteraction = captureEntry(target.port);
      seenInteraction.lastSeenAt = new Date().toISOString();
      if (!seenInteraction.interceptorVersion) seenInteraction.interceptorVersion = interceptorVersion;
      response.writeHead(204);
      response.end();
      return;
    }
    if (body.kind === "runtime") {
      const runtimeKind = ["error", "unhandledrejection", "vue-warn"].includes(body.runtimeKind)
        ? body.runtimeKind : "error";
      const message = String(body.message || "runtime error").slice(0, 1000);
      const stack = String(body.stack || "").slice(0, 8000);
      const sourceFile = String(body.sourceFile || "").slice(0, 1024);
      const line = Math.min(1000000, Math.max(0, Number(body.line) || 0));
      const column = Math.min(1000000, Math.max(0, Number(body.column) || 0));
      let appPath = "/";
      try { appPath = new URL(sourceFile).pathname; } catch {
        appPath = sourceFile.split(/[?#]/)[0] || String(body.path || "/");
      }
      if (!appPath.startsWith("/")) appPath = `/${appPath}`;
      appPath = appPath.slice(0, 2048);
      // Vue warn + unhandled rejection for one throw arrive together:
      // same source line, overlapping message -> one event, richer stack.
      const duplicate = previewEvents.slice(-30).find((entry) =>
        entry.kind === "runtime" && entry.line === line && line > 0
        && (entry.sourceFile === sourceFile || entry.path === appPath)
        && Date.now() - Date.parse(entry.at) < 5000
        && (entry.message.includes(message) || message.includes(entry.message)
          || /Unhandled error|error during/i.test(entry.message)
          || /Unhandled error|error during/i.test(message)));
      const seenRuntime = captureEntry(target.port);
      seenRuntime.lastSeenAt = new Date().toISOString();
      if (!seenRuntime.interceptorVersion) seenRuntime.interceptorVersion = interceptorVersion;
      const recentRuntime = (kind, windowMs) => previewEvents.slice(-30).some((entry) =>
        entry.kind === "runtime" && entry.runtimeKind === kind
        && Date.now() - Date.parse(entry.at) < windowMs);
      if (runtimeKind === "vue-warn"
        && (recentRuntime("error", 5000) || recentRuntime("unhandledrejection", 5000)
          // One throw emits a burst of warns (setup, component update,
          // scheduler flush) in the same tick: keep only the first.
          || recentRuntime("vue-warn", 1500))) {
        // A precise report already covers this throw, or this warn is
        // part of a burst already recorded: drop it.
        response.writeHead(204);
        response.end();
        return;
      }
      if (duplicate) {
        if (message.length > duplicate.message.length
          && !/Unhandled error|error during/i.test(message)) duplicate.message = message;
        if (stack.length > (duplicate.stack || "").length) duplicate.stack = stack;
        // A precise report merged into a warn upgrades it in place.
        if (runtimeKind !== "vue-warn") {
          duplicate.runtimeKind = runtimeKind;
          if (line > 0) { duplicate.line = line; duplicate.column = column; }
          if (sourceFile) duplicate.sourceFile = sourceFile;
          duplicate.path = appPath;
        }
        duplicate.rev = nextPreviewEventRev++;
        duplicate.at = new Date().toISOString();
      } else {
        // A precise error supersedes the vague Vue unhandled warns
        // that preceded it for the same throw. Warn locations point
        // into the runtime chunk, never the app line, so the warn's
        // line must not protect it from superseding.
        if (runtimeKind !== "vue-warn" && line > 0) {
          for (let index = previewEvents.length - 1; index >= 0; index -= 1) {
            const entry = previewEvents[index];
            if (entry.kind === "runtime" && entry.runtimeKind === "vue-warn"
              && Date.now() - Date.parse(entry.at) < 5000) {
              previewEvents.splice(index, 1);
            }
          }
        }
        recordPreviewEvent("ERROR", appPath, 0, target.port, performance.now(),
          "browser", 0, {
            kind: "runtime", runtimeKind, message, stack, sourceFile, line, column,
          });
      }
      response.writeHead(204);
      response.end();
      return;
    }
    const method = String(body.method || "").toUpperCase();
    const appPath = String(body.path || "");
    if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) ||
        !/^\/[^\s?#]{0,2047}$/.test(appPath) || appPath.startsWith("/__codecelot/")) {
      throw new Error("bad live event");
    }
    const status = Math.min(599, Math.max(0, Number(body.status) || 0));
    const durationMs = Math.min(600000, Math.max(0, Number(body.durationMs) || 0));
    const reportedPort = Number(body.port) || target.port;
    // Captured bodies: bounded again here, whatever the page sent.
    const boundedBody = (value) => {
      if (value === undefined) return undefined;
      const text = JSON.stringify(value) ?? "";
      if (text.length <= maxCapturedBodyChars) return value;
      return { __codecelotTruncated: text.slice(0, maxCapturedBodyChars) };
    };
    const bodies = {
      requestBody: boundedBody(body.requestBody),
      responseBody: boundedBody(body.responseBody),
      query: safeQuery(body.query ? `?${String(body.query)}` : ""),
      requestHeaders: safeHeaders(body.requestHeaders),
      responseHeaders: safeHeaders(body.responseHeaders),
      requestSize: Number.isFinite(Number(body.requestSize)) && body.requestSize !== undefined
        ? Math.max(0, Number(body.requestSize)) : undefined,
      responseSize: Number.isFinite(Number(body.responseSize)) && body.responseSize !== undefined
        ? Math.max(0, Number(body.responseSize)) : undefined,
      requestBodyMalformed: Boolean(body.requestBodyMalformed) || undefined,
      responseBodyMalformed: Boolean(body.responseBodyMalformed) || undefined,
      bodyTruncated: Boolean(body.bodyTruncated)
        || JSON.stringify(body.requestBody ?? "").length > maxCapturedBodyChars
        || JSON.stringify(body.responseBody ?? "").length > maxCapturedBodyChars,
    };
    const seen = captureEntry(target.port);
    seen.lastSeenAt = new Date().toISOString();
    if (!seen.interceptorVersion) seen.interceptorVersion = 1;
    recordPreviewEvent(method, appPath, status,
      previewPortAllowed(reportedPort) ? reportedPort : target.port,
      performance.now(), "browser", Math.round(durationMs), bodies);
    response.writeHead(204);
    response.end();
  } catch {
    response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("bad live event\n");
  }
}

// capturedProxyBody bounds a failed preview response body for the
// Network inspector. A Vite module 500 body carries the code error
// (message/frame/loc); without capturing it here, the UI only sees the
// status. Same opt-in and 16 KiB cap as browser-reported bodies.
function capturedProxyBody(text, contentType, field = "responseBody") {
  if (!text) return {};
  const malformedField = field === "requestBody"
    ? "requestBodyMalformed" : "responseBodyMalformed";
  const truncated = text.length > maxCapturedBodyChars;
  const kept = truncated ? text.slice(0, maxCapturedBodyChars) : text;
  const trimmed = kept.trim();
  const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  if (looksJson) {
    try {
      return {
        [field]: JSON.parse(kept),
        ...(truncated ? { bodyTruncated: true } : {}),
      };
    } catch {
      return {
        [field]: kept,
        bodyTruncated: truncated || undefined,
        [malformedField]: true,
      };
    }
  }
  return {
    [field]: kept,
    ...(truncated ? { bodyTruncated: true } : {}),
    ...(/json/i.test(contentType || "") ? { [malformedField]: true } : {}),
  };
}


// probePreviewPath GETs one path on the previewed server, bounded.
// Returns { status, contentType, text } or null when unreachable.
async function probePreviewPath(port, appPath) {
  let socket;
  try { socket = await connectPreview(port); } catch { return null; }
  return new Promise((resolve) => {
    const timer = setTimeout(() => { socket.destroy(); resolve(null); }, 1500);
    const done = (value) => { clearTimeout(timer); resolve(value); };
    const upstream = httpRequest({
      host: "localhost", port, method: "GET", path: appPath,
      headers: { host: `localhost:${port}`, accept: "application/json" },
      createConnection: () => socket,
    }, (reply) => {
      const chunks = [];
      let total = 0;
      reply.on("data", (chunk) => { if (total < 65536) chunks.push(chunk); total += chunk.length; });
      reply.on("end", () => done({
        status: reply.statusCode || 0,
        contentType: String(reply.headers["content-type"] || ""),
        text: Buffer.concat(chunks).toString("utf8"),
      }));
      reply.on("error", () => done(null));
    });
    upstream.on("error", () => done(null));
    upstream.end();
  });
}

// previewRootFallback answers a bare "Cannot GET /" (or empty 404) at
// the preview root: a server-rendered/API-only app has no page there.
// Probe the usual JSON spots; list endpoints when found, else say so
// plainly instead of a blank frame. Custom 404 pages pass through.
async function previewRootFallback(port) {
  for (const appPath of ["/openapi.json", "/api/docs", "/api", "/api/health"]) {
    const probe = await probePreviewPath(port, appPath);
    if (!probe || probe.status >= 400) continue;
    let parsed;
    try { parsed = JSON.parse(probe.text); } catch { continue; }
    const endpoints = parsed && typeof parsed === "object" && parsed.paths
      ? Object.entries(parsed.paths).flatMap(([path, methods]) =>
          Object.keys(methods || {}).map((method) => `${method.toUpperCase()} ${path}`))
      : Array.isArray(parsed?.endpoints) ? parsed.endpoints : undefined;
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        codecelotPreview: "This server has no page at /, but its API answered.",
        api: appPath,
        ...(endpoints ? { endpoints } : { response: parsed }),
      }, null, 2) + "\n",
    };
  }
  return {
    status: 404,
    contentType: "text/plain; charset=utf-8",
    body: `Cannot GET /\n\nThe server on port ${port} is running, but it has no page at / ` +
      "and no JSON API answered at /api, /api/docs, /api/health, or /openapi.json. " +
      "Open a path it does serve (for example /api/todos) in the preview address.\n",
  };
}

function isBareRoot404(status, appPath, method, accept, bodyText) {
  return status === 404 && appPath === "/" && method === "GET"
    && String(accept || "").includes("text/html")
    && (/Cannot GET \//.test(bodyText) || bodyText.trim() === "");
}

// proxyPreviewHttp forwards one HTTP request to the dev server and
// records it as a live event for graph lighting.
async function proxyPreviewHttp(request, response, target, search) {
  if (request.method === "POST" && target.appPath === liveReportPath) {
    handleLiveReport(request, response, target);
    return;
  }
  if (request.method === "POST" && target.appPath === "/__codecelot/heartbeat") {
    handleHeartbeat(request, response, target);
    return;
  }
  const startedAt = performance.now();
  // Opt-in body capture rides on the preview URL; strip it before the
  // app sees the request, and inject the capturing interceptor variant.
  const searchParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const captureFlag = searchParams.get("__codecelot_capture");
  if (captureFlag === "1") armCapture(target.port, true);
  if (captureFlag === "0") armCapture(target.port, false);
  const captureBodies = captureEntry(target.port).capture;
  if (captureFlag !== null) {
    searchParams.delete("__codecelot_capture");
    const rest = searchParams.toString();
    search = rest ? `?${rest}` : "";
  }
  let socket;
  try {
    socket = await connectPreview(target.port);
  } catch (error) {
    recordPreviewEvent(request.method, target.appPath, 502, target.port, startedAt,
      "preview", null, captureBodies ? {
        query: safeQuery(search), requestHeaders: safeHeaders(request.headers),
        requestSize: headerSize(request.headers),
      } : null);
    previewFailure(response, target, error);
    return;
  }
  const headers = { ...request.headers, host: `localhost:${target.port}` };
  // HTML is buffered for interceptor injection; ask for it uncompressed.
  // With body capture on, module/API text is asked uncompressed too, so
  // a failed response body (Vite code error) stays readable.
  const captureReadable = captureBodies && (
    String(headers.accept || "").includes("text/html")
    || /\.(?:vue|svelte|[tj]sx?|mjs|cjs|css|json|html?)$/i.test(target.appPath)
    || target.appPath.startsWith("/api/")
  );
  if (String(headers.accept || "").includes("text/html") || captureReadable) {
    headers["accept-encoding"] = "identity";
  }
  // Tee a bounded copy of a JSON/text request body for the event;
  // the stream itself passes through untouched below.
  const requestChunks = [];
  let requestTotal = 0;
  if (captureBodies && /json|text/i.test(String(request.headers["content-type"] || ""))) {
    request.on("data", (chunk) => {
      requestTotal += chunk.length;
      const kept = requestChunks.reduce((sum, part) => sum + part.length, 0);
      if (kept < maxCapturedBodyChars) {
        requestChunks.push(chunk.subarray(0, maxCapturedBodyChars - kept));
      }
    });
  }
  const upstream = httpRequest({
    host: "localhost",
    port: target.port,
    method: request.method,
    path: target.appPath + search,
    headers,
    createConnection: () => socket,
  }, (reply) => {
    const status = reply.statusCode || 502;
    const contentType = String(reply.headers["content-type"] || "");
    const isHtml = contentType.includes("text/html") && !reply.headers["content-encoding"];
    // Failed text/JSON/HTML bodies are captured (opt-in only) so the
    // Network detail can parse the Vite/code error, and successful
    // JSON bodies too: the proxy sees every preview request, so
    // bodies must not depend on the page interceptor having flipped
    // on. Successful module/page bodies are source code, not stored.
    const wantsBody = captureBodies
      && !reply.headers["content-encoding"]
      && ((status >= 400
        && /json|text|html|javascript|xml/i.test(contentType || "text/plain"))
        || /json/i.test(contentType)
        || (/json|text/i.test(String(request.headers["content-type"] || ""))
          && request.method !== "GET" && request.method !== "HEAD"));
    let recorded = false;
    const record = (extra = {}) => {
      if (recorded) return;
      recorded = true;
      recordPreviewEvent(request.method, target.appPath, status, target.port, startedAt,
        "preview", null, captureBodies ? {
          query: safeQuery(search),
          requestHeaders: safeHeaders(request.headers),
          responseHeaders: safeHeaders(reply.headers),
          requestSize: requestTotal || headerSize(request.headers),
          responseSize: headerSize(reply.headers),
          ...(requestChunks.length
            ? capturedProxyBody(
              Buffer.concat(requestChunks).toString("utf8"),
              String(request.headers["content-type"] || ""), "requestBody")
            : {}),
          ...extra,
        } : null);
    };
    if (!wantsBody) record();
    if (!isHtml && status === 404 && target.appPath === "/" && request.method === "GET"
      && String(headers.accept || "").includes("text/html") && !reply.headers["content-encoding"]) {
      const chunks = [];
      let total = 0;
      reply.on("data", (chunk) => { if (total < 65536) chunks.push(chunk); total += chunk.length; });
      reply.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        if (wantsBody) record({ ...capturedProxyBody(bodyText, contentType), responseSize: total });
        if (isBareRoot404(status, target.appPath, request.method, headers.accept, bodyText)) {
          void previewRootFallback(target.port).then((fallback) => {
            response.writeHead(fallback.status, { "Content-Type": fallback.contentType });
            response.end(fallback.body);
          });
          return;
        }
        const replyHeaders = { ...reply.headers };
        delete replyHeaders["content-length"];
        response.writeHead(status, replyHeaders);
        response.end(bodyText);
      });
      reply.on("error", () => response.destroy());
      return;
    }
    if (!isHtml) {
      response.writeHead(status, reply.headers);
      if (!wantsBody) {
        reply.pipe(response);
        return;
      }
      // Tee the failed body: stream to the browser untouched, keep a
      // bounded copy for the event.
      const chunks = [];
      let kept = 0;
      let total = 0;
      reply.on("data", (chunk) => {
        total += chunk.length;
        if (kept < maxCapturedBodyChars) {
          const slice = chunk.subarray(0, maxCapturedBodyChars - kept);
          chunks.push(slice);
          kept += slice.length;
        }
        response.write(chunk);
      });
      reply.on("end", () => {
        record({
          ...capturedProxyBody(Buffer.concat(chunks).toString("utf8"), contentType),
          ...(total > maxCapturedBodyChars ? { bodyTruncated: true } : {}),
          responseSize: total,
        });
        response.end();
      });
      reply.on("error", () => {
        record({
          ...capturedProxyBody(Buffer.concat(chunks).toString("utf8"), contentType),
          responseSize: total,
        });
        response.destroy();
      });
      return;
    }
    // Buffer HTML (dev pages are small) and inject the interceptor.
    // Past the cap, stream the original bytes through untouched.
    const chunks = [];
    let total = 0;
    let streaming = false;
    reply.on("data", (chunk) => {
      if (streaming) { response.write(chunk); return; }
      chunks.push(chunk);
      total += chunk.length;
      if (total > 4 * 1024 * 1024) {
        streaming = true;
        if (wantsBody) {
          record({
            ...capturedProxyBody(
              Buffer.concat(chunks).subarray(0, maxCapturedBodyChars).toString("utf8"),
              contentType,
            ),
            bodyTruncated: true,
            responseSize: total,
          });
        }
        response.writeHead(status, reply.headers);
        for (const buffered of chunks) response.write(buffered);
        chunks.length = 0;
      }
    });
    reply.on("end", () => {
      if (streaming) { response.end(); return; }
      const originalHtml = Buffer.concat(chunks).toString("utf8");
      if (isBareRoot404(status, target.appPath, request.method, headers.accept, originalHtml)) {
        if (wantsBody) record({ ...capturedProxyBody(originalHtml, contentType), responseSize: total });
        void previewRootFallback(target.port).then((fallback) => {
          response.writeHead(fallback.status, { "Content-Type": fallback.contentType });
          response.end(fallback.body);
        });
        return;
      }
      if (wantsBody) {
        record({
          ...capturedProxyBody(originalHtml, contentType),
          responseSize: total,
        });
      }
      const html = injectLiveInterceptor(originalHtml, captureBodies);
      const replyHeaders = { ...reply.headers };
      delete replyHeaders["content-length"];
      delete replyHeaders.etag;
      // The injected inline script must survive the app's own CSP on
      // this local preview of the user's app.
      const policy = replyHeaders["content-security-policy"];
      if (policy) {
        replyHeaders["content-security-policy"] = /script-src/.test(policy)
          ? policy.replace(/script-src([^;]*)/, (whole, rest) =>
              rest.includes("'unsafe-inline'") ? whole : `script-src${rest} 'unsafe-inline'`)
          : `${policy}; script-src 'self' 'unsafe-inline'`;
      }
      response.writeHead(status, replyHeaders);
      response.end(html);
    });
    reply.on("error", () => {
      if (wantsBody) {
        record({
          ...capturedProxyBody(Buffer.concat(chunks).toString("utf8"), contentType),
          responseSize: total,
        });
      }
      response.destroy();
    });
  });
  upstream.on("error", (error) => {
    recordPreviewEvent(request.method, target.appPath, 502, target.port, startedAt);
    previewFailure(response, target, error);
  });
  request.pipe(upstream);
}

// proxyPreviewUpgrade pipes a websocket upgrade (Vite HMR) through raw.
async function proxyPreviewUpgrade(request, socket, head, target, search) {
  const startedAt = performance.now();
  let upstream;
  try {
    upstream = await connectPreview(target.port);
  } catch {
    recordPreviewEvent(request.method, target.appPath, 502, target.port, startedAt);
    socket.destroy();
    return;
  }
  recordPreviewEvent(request.method, target.appPath, 101, target.port, startedAt);
  const lines = [`${request.method} ${target.appPath + search} HTTP/${request.httpVersion}`];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index];
    const value = name.toLowerCase() === "host" ? `localhost:${target.port}` : request.rawHeaders[index + 1];
    lines.push(`${name}: ${value}`);
  }
  upstream.write(lines.join("\r\n") + "\r\n\r\n");
  if (head?.length) upstream.write(head);
  socket.pipe(upstream);
  upstream.pipe(socket);
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}

// --- HTTP surface (internal network only, no published port) ---------------

function readBody(request, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > maxBytes) reject(new Error("body too large"));
    });
    request.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error("expected JSON")); }
    });
    request.on("error", reject);
  });
}

// Language servers run here, inside the container boundary, because
// they execute project tooling and read project dependencies.
const lspManager = new LspManager({
  workspaceRoot,
  projectDirFor: projectDir,
  childEnv,
});

// Project ESLint also runs here: it executes project config/plugins.
const eslintRunner = new EslintRunner({
  workspaceRoot,
  projectDirFor: projectDir,
  childEnv,
});

// Project Prettier/Biome/Stylelint also run here, explicit clicks
// only: they execute project config/plugins like ESLint does.
const projectToolRunner = new ProjectToolRunner({
  workspaceRoot,
  projectDirFor: projectDir,
  childEnv,
});

// Pure TS/Vue contract blocks run here too: the adapter purity-checks
// and transpiles one function, never the project or its imports.
const pureBlockRunner = new PureBlockRunner({
  workspaceRoot,
  projectDirFor: projectDir,
  childEnv,
});

// Interactive terminal sessions: a real shell on a PTY in this
// container only, starting in the project folder, checkpoint first.
const terminalManager = new TerminalManager({
  workspaceRoot,
  agentHome,
  projectDirFor: projectDir,
  childEnv,
  checkpoint: makeCheckpoint,
});

function sendJson(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://agent");
  const preview = previewTarget(url.pathname);
  if (preview) {
    proxyPreviewHttp(request, response, preview, url.search);
    return;
  }
  try {
    if (request.method === "GET" && url.pathname === "/health") {
      const version = await runCommand([opencodeBin, "--version"], workspaceRoot, 10000);
      sendJson(response, 200, {
        ok: true,
        opencode: version.code === 0
          ? { available: true, version: version.stdout.trim().split("\n")[0] }
          : { available: false, version: "", note: "opencode binary not found in the agent container" },
        workspace: workspaceRoot,
        permissionPolicy,
        defaultModel,
      });
    } else if (request.method === "POST" && url.pathname === "/lsp") {
      // One language action: document(s), diagnostics, completion,
      // hover, definition, references, rename, code actions, status.
      // File text rides along so unsaved edits are what the server
      // sees; the document set is capped again inside the manager.
      const body = await readBody(request, 12 * 1024 * 1024);
      sendJson(response, 200, await lspManager.handle(body));
    } else if (request.method === "POST" && url.pathname === "/eslint") {
      // One ESLint run on the text sent (unsaved edits included);
      // fix:true is the opt-in fix-dry-run, nothing is written here.
      const body = await readBody(request, 3 * 1024 * 1024);
      sendJson(response, 200, await eslintRunner.handle(body));
    } else if (request.method === "POST" && url.pathname === "/project-tools") {
      // One explicit project-tool run (Prettier/Biome/Stylelint) on
      // the text sent, or a status listing. Nothing is written here.
      const body = await readBody(request, 3 * 1024 * 1024);
      sendJson(response, 200, await projectToolRunner.handle(body));
    } else if (request.method === "POST" && url.pathname === "/pure-blocks") {
      // One pure TS/Vue block on a batch of JSON inputs. File text
      // rides along so unsaved edits are checked; the adapter caps
      // text, inputs, and per-call time itself.
      const body = await readBody(request, 8 * 1024 * 1024);
      sendJson(response, 200, await pureBlockRunner.handle(body));
    } else if (request.method === "POST" && url.pathname === "/acp/prompt") {
      const body = await readBody(request);
      if (!body.project || !body.prompt) throw new Error("project and prompt are required");
      const model = String(body.model || "").trim() || defaultModel;
      if (model && !/^[\w./:-]{1,128}$/.test(model)) throw new Error("bad harness model name");
      projectDir(body.project);
      response.writeHead(200, { "Content-Type": "application/x-ndjson" });
      let gone = false;
      request.on("close", () => { gone = true; });
      const emit = (event) => { if (!gone) response.write(JSON.stringify(event) + "\n"); };
      await runAcpPrompt(body.project, String(body.prompt), model, emit, () => gone);
      response.end();
    } else if (request.method === "POST" && url.pathname === "/run") {
      const body = await readBody(request);
      const argv = body.command;
      if (!Array.isArray(argv) || argv.length === 0 || argv.length > 32 ||
          !argv.every((part) => typeof part === "string" && part.length > 0)) {
        throw new Error("command must be an array of words, like [\"npm\", \"test\"]");
      }
      const root = await realpath(projectDir(body.project));
      let dir = root;
      if (body.dir) {
        if (String(body.dir).startsWith("/") || String(body.dir).split("/").includes("..")) {
          throw new Error("bad command folder");
        }
        dir = await realpath(path.join(root, String(body.dir))).catch(() => {
          throw new Error(`command folder not found: ${body.dir}`);
        });
        if (dir !== root && !dir.startsWith(root + path.sep)) {
          throw new Error("command folder escapes the project");
        }
      }
      const checkpoint = await makeCheckpoint(body.project, `before command: ${argv.join(" ")}`);
      const timeoutMs = Math.min(300000, Math.max(1000, Number(body.timeoutMs || 60000)));
      const result = await runCommand(argv, dir, timeoutMs);
      sendJson(response, 200, { ...result, checkpoint });
    } else if (request.method === "POST" && url.pathname === "/process/start") {
      const body = await readBody(request);
      // Omitted watch means "leave it as-is" for an already-running
      // process; only an explicit boolean changes the watch state.
      const { entry, alreadyRunning } = await startProcess(body.project, String(body.dir || ""), String(body.script || ""), String(body.command || ""), { watch: typeof body.watch === "boolean" ? body.watch : undefined });
      sendJson(response, 200, { process: processView(entry), checkpoint: entry.checkpoint, alreadyRunning });
    } else if (request.method === "POST" && url.pathname === "/process/watch") {
      const body = await readBody(request);
      const entry = processes.get(Number(body.id));
      if (!entry) throw new Error("process not found");
      sendJson(response, 200, { process: processView(setProcessWatch(entry, body.watch === true)) });
    } else if (request.method === "POST" && url.pathname === "/process/stop") {
      const body = await readBody(request);
      sendJson(response, 200, { process: processView(await stopProcess(body.id)) });
    } else if (request.method === "GET" && url.pathname === "/process") {
      const project = url.searchParams.get("project") || "";
      const list = [...processes.values()]
        .filter((entry) => !project || entry.project === project)
        .map(processView);
      sendJson(response, 200, { processes: list });
    } else if (request.method === "POST" && url.pathname === "/terminal/start") {
      const body = await readBody(request);
      sendJson(response, 200, await terminalManager.start(body));
    } else if (request.method === "GET" && url.pathname === "/terminal") {
      sendJson(response, 200, { sessions: terminalManager.list(url.searchParams.get("project") || "") });
    } else if (request.method === "GET" && url.pathname === "/terminal/stream") {
      // NDJSON: status, replayed output after ?since=<seq>, then live
      // output/exit events. Disconnecting only unsubscribes; the shell
      // keeps running for reconnect.
      const id = url.searchParams.get("id") || "";
      const since = Math.max(0, Number(url.searchParams.get("since") || 0));
      terminalManager.session(id);
      response.writeHead(200, { "Content-Type": "application/x-ndjson" });
      const send = (event) => {
        if (!response.writableEnded) response.write(JSON.stringify(event) + "\n");
      };
      const unsubscribe = terminalManager.stream(id, since, send);
      if (terminalManager.session(id).status !== "running") {
        unsubscribe();
        response.end();
        return;
      }
      const heartbeat = setInterval(() => send({ type: "heartbeat" }), 25000);
      request.on("close", () => { clearInterval(heartbeat); unsubscribe(); });
    } else if (request.method === "POST" && url.pathname === "/terminal/input") {
      const body = await readBody(request);
      sendJson(response, 200, { session: terminalManager.input(body.id, body.data) });
    } else if (request.method === "POST" && url.pathname === "/terminal/resize") {
      const body = await readBody(request);
      sendJson(response, 200, { session: terminalManager.resize(body.id, body.cols, body.rows) });
    } else if (request.method === "POST" && url.pathname === "/terminal/stop") {
      const body = await readBody(request);
      sendJson(response, 200, { session: terminalManager.stop(body.id) });
    } else if (request.method === "GET" && url.pathname === "/preview-events") {
      const since = Number(url.searchParams.get("since") || 0);
      sendJson(response, 200, {
        events: previewEvents.filter((entry) => entry.rev > since),
        latest: nextPreviewEventRev - 1,
        bootId: previewBootId,
        capture: captureStatus(),
      });
    } else if (request.method === "POST" && url.pathname === "/capture/arm") {
      // The UI arms capture for a running project's port as soon as
      // the runner is up (respecting the opt-in setting), so nobody
      // has to reopen the preview in the right order.
      const body = await readBody(request);
      const ports = (Array.isArray(body.ports) ? body.ports : [body.port])
        .map(Number).filter(previewPortAllowed);
      if (ports.length === 0) throw new Error("give a preview port to arm");
      for (const value of ports) armCapture(value, Boolean(body.capture), true);
      sendJson(response, 200, { capture: captureStatus() });
    } else if (request.method === "GET" && url.pathname === "/cli-modules") {
      // Binaries installed into the agent home from Build > CLI
      // modules, so the UI can mark them installed after a reload.
      let binaries = [];
      try {
        binaries = (await readdir(path.join(agentHome, ".local", "bin"))).sort();
      } catch { /* nothing installed yet */ }
      sendJson(response, 200, { binaries });
    } else if (request.method === "GET" && url.pathname === "/checkpoints") {
      const project = url.searchParams.get("project") || "";
      projectDir(project);
      sendJson(response, 200, { checkpoints: await readCheckpointIndex(project) });
    } else if (request.method === "POST" && url.pathname === "/checkpoints/create") {
      const body = await readBody(request);
      const checkpoint = await makeCheckpoint(body.project, String(body.reason || "before agent change"));
      sendJson(response, 200, { checkpoint });
    } else if (request.method === "POST" && url.pathname === "/checkpoints/diff") {
      const body = await readBody(request);
      sendJson(response, 200, await diffCheckpoint(body.project, body.id));
    } else if (request.method === "POST" && url.pathname === "/checkpoints/restore") {
      const body = await readBody(request);
      const entry = await restoreCheckpoint(body.project, body.id);
      sendJson(response, 200, { restored: entry });
    } else {
      sendJson(response, 404, { error: "unknown agent endpoint" });
    }
  } catch (error) {
    if (!response.headersSent) sendJson(response, 400, { error: String(error.message || error) });
    else response.end();
  }
});

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url, "http://agent");
  const preview = previewTarget(url.pathname);
  if (!preview) {
    socket.destroy();
    return;
  }
  proxyPreviewUpgrade(request, socket, head, preview, url.search);
});

await mkdir(agentHome, { recursive: true }).catch(() => {});
server.listen(port, () => {
  console.log(`codecelot agent sidecar on :${port}, workspace ${workspaceRoot}, policy ${permissionPolicy}`);
});
