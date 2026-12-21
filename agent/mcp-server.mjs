// Codecelot tools MCP server. Speaks MCP (JSON-RPC 2.0, one message per
// line) on stdio to the harness, and forwards tool calls to the Codecelot
// server's tool endpoints: read, run checks, write, run project, and
// destructive tools. The server owns the permission table (allow/ask/deny
// per class), project confinement, secret refusal, and checkpoint-before-
// write; this wrapper only refuses names that are not Codecelot tools.
// No dependencies: Node standard library only. Stdout carries protocol
// messages only; logs go to stderr.

const serverUrl = (process.env.CODECELOT_SERVER_URL || "http://codecelot:8080").replace(/\/+$/, "");
const project = process.env.CODECELOT_PROJECT || "";
const supportedProtocolVersions = ["2024-11-05", "2025-03-26", "2025-06-18"];
const latestProtocolVersion = "2025-06-18";
// Tool list is a quick local lookup; a slow answer means the server is
// down, so fall back to the built-in definitions instead of hanging.
const listTimeoutMs = 2000;
// A call can wait on a permission prompt, an install, or the editor
// running tests, so the cap is generous; the server times out first.
const callTimeoutMs = 10 * 60 * 1000;
// Result text cap: keeps one tool result from flooding the model's
// context. structuredContent still carries the full result object.
const maxResultTextChars = 16000;

const readOnlyAnnotations = {
  readOnlyHint: true, destructiveHint: false,
  idempotentHint: true, openWorldHint: false,
};
const checkAnnotations = {
  readOnlyHint: false, destructiveHint: false,
  idempotentHint: true, openWorldHint: false,
};
const writeAnnotations = {
  readOnlyHint: false, destructiveHint: false,
  idempotentHint: false, openWorldHint: false,
};
const destructiveAnnotations = {
  readOnlyHint: false, destructiveHint: true,
  idempotentHint: false, openWorldHint: false,
};
const runAnnotations = {
  readOnlyHint: false, destructiveHint: false,
  idempotentHint: false, openWorldHint: true,
};

// objectSchema builds one tool input schema from { name: [type, text] }
// properties (a third element merges extra schema, for arrays/objects)
// and the required names.
function objectSchema(properties, required = []) {
  const built = {};
  for (const [name, [type, description, extra]] of Object.entries(properties)) {
    built[name] = { type, description, ...(extra || {}) };
  }
  return { type: "object", properties: built, required, additionalProperties: false };
}

const fileProperty = ["string", "Project-relative file path, for example src/views/Feed.vue."];
const blockNameProperty = ["string", "Block (function or component) name."];
const limitProperty = ["integer", "Maximum number of entries to return."];
const argvProperty = ["array", "Command words, run without a shell.", { items: { type: "string" } }];
const proposalProperties = {
  title: ["string", "Short title for the change, one short phrase."],
  file: fileProperty,
  path: fileProperty,
  blockName: blockNameProperty,
  mode: ["string", "append, replace, or file (whole file)."],
  newCode: ["string", "Complete new code for the block, append, or whole file."],
  content: ["string", "Complete whole-file content."],
  oldText: ["string", "Existing text to replace; whitespace differences are matched when unique."],
  newText: ["string", "Text that replaces oldText."],
  contextBefore: ["string", "Optional exact text before the edit, to pin which occurrence."],
  contextAfter: ["string", "Optional exact text after the edit, to pin which occurrence."],
  description: ["string", "One short sentence: what the change does. Never repeat tool or draft instructions."],
  rule: ["object", "Structured rule for file .codecelot/rules: text, kind, pattern, pre/post/invariant, domain object, model, cases, seed. Accept stores it in .codecelot/project.json and checks it.", {
    properties: {
      text: { type: "string" }, kind: { type: "string" }, pattern: { type: "string" },
      pre: { type: "string" }, post: { type: "string" }, invariant: { type: "string" },
      domain: { type: "object", additionalProperties: true },
      model: { type: "string" }, template: { type: "string" },
      seed: { type: "integer" }, cases: { type: "integer" }, enabled: { type: "boolean" },
    },
    required: ["text", "kind"], additionalProperties: false,
  }],
};

// Built-in tool definitions, used when the Codecelot server cannot be
// reached for tools/list so discovery still works. The server's own
// definitions win whenever it answers.
const builtInTools = [
  { name: "list_files", annotations: readOnlyAnnotations,
    description: "List the project's files. Read-only.",
    inputSchema: objectSchema({
      path: ["string", "Folder to list, project-relative. Empty lists the whole project."],
      limit: limitProperty,
    }) },
  { name: "read_file", annotations: readOnlyAnnotations,
    description: "Read one project file's text. Secret files (.env, keys) are refused. Read-only.",
    inputSchema: objectSchema({
      path: fileProperty,
      startLine: ["integer", "First line to return, 1-based."],
      endLine: ["integer", "Last line to return, inclusive."],
    }, ["path"]) },
  { name: "search_code", annotations: readOnlyAnnotations,
    description: "Search the project's code for literal text and return matching lines. Read-only.",
    inputSchema: objectSchema({
      query: ["string", "Literal text to search for."],
      path: ["string", "Folder to limit the search to, project-relative."],
      limit: limitProperty,
    }, ["query"]) },
  { name: "list_blocks", annotations: readOnlyAnnotations,
    description: "List the graph blocks (functions and components) in the project, or in one file. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, limit: limitProperty }) },
  { name: "read_block", annotations: readOnlyAnnotations,
    description: "Read one graph block: its code, description, tests, and rules. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, name: blockNameProperty }, ["name"]) },
  { name: "block_wires", annotations: readOnlyAnnotations,
    description: "List the wires (calls and data flow) into and out of one graph block. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, name: blockNameProperty }) },
  { name: "relationships", annotations: readOnlyAnnotations,
    description: "Show file relationships: imports between project files and the blocks each file exports. Read-only.",
    inputSchema: objectSchema({ file: fileProperty }) },
  { name: "list_tests", annotations: readOnlyAnnotations,
    description: "List the project's unit tests, plus nativeSuites (the project's own runner detected from package.json/project files, with exact commands) and chosenSuite (the suite the user picked). Use that suite and command; never guess a runner. testPlacement names where tests belong. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, block: blockNameProperty }) },
  { name: "list_native_tests", annotations: readOnlyAnnotations,
    description: "The project's native test suite: runners detected from package.json/project files (Vitest, Jest, pytest, go test, cargo test) with dir, exact command, and evidence, plus chosenSuite, the suite the user chose in the Unit tests panel (or detected default). Run it with run_native_tests; never guess a runner or invent a command. testPlacement names where tests belong. Read-only.",
    inputSchema: objectSchema({}) },
  { name: "list_rules", annotations: readOnlyAnnotations,
    description: "List the project's rules with honest check labels, contract clauses, saved counterexamples, and validationIssues for poorly defined rules. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, block: blockNameProperty }) },
  { name: "rule_templates", annotations: readOnlyAnnotations,
    description: "List contract rule templates, or build one editable rule for a template id and block input name. Templates are starting points, not claims. Read-only.",
    inputSchema: objectSchema({
      template: ["string", "Optional template id, for example sorted."],
      input: ["string", "Optional block input name the rule should name."],
    }) },
  { name: "network_errors", annotations: readOnlyAnnotations,
    description: "List recent failed network requests from the running preview. Read-only.",
    inputSchema: objectSchema({ limit: limitProperty }) },
  { name: "runtime_errors", annotations: readOnlyAnnotations,
    description: "List recent runtime errors from the running preview. Read-only.",
    inputSchema: objectSchema({ limit: limitProperty }) },
  { name: "live_events", annotations: readOnlyAnnotations,
    description: "List recent live events (requests and runtime errors) from the running preview. Read-only.",
    inputSchema: objectSchema({ limit: limitProperty }) },
  { name: "performance_report", annotations: readOnlyAnnotations,
    description: "Report measured per-block performance from saved graph/chain/test runs: calls, self-time average/total/last/p95/max, share/heat, baseline regression, budget breaches, errors, heap delta when measured. Read-only.",
    inputSchema: objectSchema({}) },
  { name: "network_performance", annotations: readOnlyAnnotations,
    description: "Report per-route request timing from live capture: average, p95, max, calls, errors. Read-only.",
    inputSchema: objectSchema({}) },
  { name: "set_plan", annotations: checkAnnotations,
    description: "Record the plan before changing anything: one item per part of the request. Write/check results report what remains; do not claim done with open items.",
    inputSchema: objectSchema({
      items: ["array", "Plan items, strings or {id, text}.", { items: {} }],
    }, ["items"]) },
  { name: "update_plan", annotations: checkAnnotations,
    description: "Move one plan item to todo, doing, done, or blocked. Done requires evidence; blocked requires the exact blocker.",
    inputSchema: objectSchema({
      id: ["string", "Plan item id."],
      status: ["string", "todo, doing, done, or blocked."],
      evidence: ["string", "Required for done/blocked."],
    }, ["id", "status"]) },
  { name: "edit_file", annotations: writeAnnotations,
    description: "Replace text in one project file. Exact oldText first; indentation/trailing-whitespace/blank-line/line-ending differences still match when the region is unique, with newText reindented. contextBefore/contextAfter anchors pin which occurrence. A checkpoint is made before writing; the result carries the diff. Secret files are refused. Tests go in the matching test file beside the source, never in-source (see test placement contract).",
    inputSchema: objectSchema({
      path: fileProperty,
      oldText: ["string", "Existing text to replace."],
      newText: ["string", "Replacement text."],
      expectedOccurrences: ["integer", "How many times oldText must occur, default 1."],
      contextBefore: ["string", "Optional exact text before the edit, to pin which occurrence."],
      contextAfter: ["string", "Optional exact text after the edit, to pin which occurrence."],
    }, ["path", "oldText", "newText"]) },
  { name: "write_file", annotations: destructiveAnnotations,
    description: "Write a whole project file, creating folders as needed. A checkpoint is made before writing; the result carries the diff. Secret files are refused. Tests go in the matching test file beside the source, never in-source (see test placement contract).",
    inputSchema: objectSchema({
      path: fileProperty,
      content: ["string", "Complete file content."],
      createOnly: ["boolean", "Refuse when the file already exists."],
    }, ["path", "content"]) },
  { name: "propose_change", annotations: writeAnnotations,
    description: "Propose a change for the user to Accept or Reject in chat, with a diff. Nothing is written until they accept. Use file+mode+newCode, path+content, or path+oldText+newText. For a rule, file is .codecelot/rules with a structured rule object; Accept stores and checks it. Poorly defined rules are refused with plain fixes to redraft. Tests go in the matching test file beside the source, never in-source (see test placement contract).",
    inputSchema: objectSchema(proposalProperties) },
  { name: "apply_change", annotations: writeAnnotations,
    description: "Apply a change now: file+mode+newCode, path+content, or path+oldText+newText. A checkpoint is made before writing; the result carries the diff. Rules go through propose_change instead. Tests go in the matching test file beside the source, never in-source (see test placement contract).",
    inputSchema: objectSchema(proposalProperties) },
  { name: "delete_file", annotations: destructiveAnnotations,
    description: "Delete one project file. A checkpoint is made first. Secret files are refused.",
    inputSchema: objectSchema({ path: fileProperty }, ["path"]) },
  { name: "run_tests", annotations: checkAnnotations,
    description: "Run the project's unit tests in the editor, optionally for one file or block. Results light the graph.",
    inputSchema: objectSchema({ file: fileProperty, block: blockNameProperty }) },
  { name: "run_native_tests", annotations: checkAnnotations,
    description: "Run the project's native test suite in the agent container (same runner and choice as the Unit tests panel): Vitest, Jest, pytest, go test, cargo test, or the user's custom command. No arguments runs the chosen suite from list_native_tests; never guess a runner. Optional runner plus dir, or command for custom. Returns counts and failure names; exit code decides pass/fail.",
    inputSchema: objectSchema({
      runner: ["string", "Optional runner override: vitest, jest, pytest, go, cargo, or custom."],
      dir: ["string", "Optional project-relative folder for the override."],
      command: ["string", "Custom command line when runner is custom, run as words without a shell."],
    }) },
  { name: "check_rules", annotations: checkAnnotations,
    description: "Check the project's rules in the editor, optionally for one file or block. Saved counterexamples replay first; model drift is a stale-model failure. Broken results carry locations (file, line, column, snippet). Poorly defined rules do not run; they return validationIssues with plain fixes.",
    inputSchema: objectSchema({ file: fileProperty, block: blockNameProperty }) },
  { name: "proof_obligation", annotations: checkAnnotations,
    description: "Export SMT-LIB proof obligations for contract-proof rules. Exporting is not proving; check_rules runs Z3 on a translated simple pure JS/TS/Vue body (proof checked, code subset) or on the stated model with the drift guard.",
    inputSchema: objectSchema({ file: fileProperty, block: blockNameProperty }) },
  { name: "run_chain", annotations: checkAnnotations,
    description: "Run a graph chain in the editor debugger: blocks in order, each output feeding the next input. Optional breakpoints (block/line, condition, logpoint), watches, evaluate expressions, and pauseOnError return recorded hits, logpoints, per-block snapshots, watch values, and the lit call path; agent runs continue past hits, only the editor UI holds a pause between blocks (line breakpoints pause before their containing block, not mid-line). Expressions are safe and read-only.",
    inputSchema: objectSchema({
      blocks: ["array", "Blocks to run, in order, each {file, name}.", {
        items: {
          type: "object",
          properties: {
            file: { type: "string", description: "Project-relative file." },
            name: { type: "string", description: "Block name." },
          },
          required: ["name"], additionalProperties: false,
        },
      }],
      input: ["object", "Input values for the first block.", { additionalProperties: true }],
      breakpoints: ["array", "Breakpoints {file, blockName, line, condition, logpoint, enabled}, max 50.", {
        items: {
          type: "object",
          properties: {
            file: { type: "string" }, blockName: { type: "string" }, block: { type: "string" },
            line: { type: "integer" }, kind: { type: "string" },
            condition: { type: "string" }, logpoint: { type: "string" },
            enabled: { type: "boolean" },
          },
          additionalProperties: false,
        },
      }],
      watches: ["array", "Watch expressions per snapshot, max 20.", { items: { type: ["string", "object"] } }],
      evaluate: ["array", "Safe expressions against the last snapshot, max 20.", { items: { type: "string" } }],
      pauseOnError: ["boolean", "Record an error snapshot and call path on failure."],
    }, ["blocks"]) },
  { name: "project_status", annotations: checkAnnotations,
    description: "Project run status: processes in the agent container and recent checkpoints.",
    inputSchema: objectSchema({}) },
  { name: "install_project", annotations: runAnnotations,
    description: "Install project dependencies in the agent container. A checkpoint is made first.",
    inputSchema: objectSchema({
      dir: ["string", "Folder holding package.json, empty for project root."],
      waitSeconds: ["integer", "Seconds to wait for completion, default 120."],
    }) },
  { name: "run_command", annotations: runAnnotations,
    description: "Run a project command in the agent container: package script, manual command line, or argv without a shell. A checkpoint is made first.",
    inputSchema: objectSchema({
      script: ["string", "package.json script name."],
      command: ["string", "Manual command line."],
      argv: argvProperty,
      dir: ["string", "Project-relative folder to run in."],
      waitSeconds: ["integer", "Seconds to wait for exit, default 0 for scripts."],
      timeoutSeconds: ["integer", "Kill an argv command after this long, default 60."],
    }) },
  { name: "run_terminal_command", annotations: runAnnotations,
    description: "Run one argv command without a shell inside the agent container, confined to the project. A checkpoint is made first.",
    inputSchema: objectSchema({
      argv: argvProperty,
      dir: ["string", "Project-relative folder to run in."],
      timeoutSeconds: ["integer", "Kill after this long, default 60."],
    }, ["argv"]) },
  { name: "stop_command", annotations: destructiveAnnotations,
    description: "Stop one running project process by id.",
    inputSchema: objectSchema({ id: ["integer", "Process id."] }, ["id"]) },
  { name: "verify_app", annotations: checkAnnotations,
    description: "Deterministically verify the running app: health plus self-cleaning CRUD smoke (create/list/toggle/rename/delete a marked item). Localhost URLs only; a pass closes matching plan items.",
    inputSchema: objectSchema({
      url: ["string", "Localhost app URL, for example http://localhost:3000."],
      collectionPath: ["string", "Optional API collection path; default discovers /api/todos, /api/items, /api/tasks."],
      crud: ["boolean", "Run the CRUD cycle, default true."],
    }, ["url"]) },
  { name: "monitor_health", annotations: checkAnnotations,
    description: "Check whether the user's app answers on a localhost URL.",
    inputSchema: objectSchema({
      url: ["string", "Localhost URL, for example http://localhost:5173."],
    }, ["url"]) },
  { name: "list_checkpoints", annotations: checkAnnotations,
    description: "List checkpoints for this project, newest last.",
    inputSchema: objectSchema({}) },
  { name: "restore_checkpoint", annotations: destructiveAnnotations,
    description: "Restore the project to one checkpoint by id, undoing changes since it.",
    inputSchema: objectSchema({ id: ["string", "Checkpoint id."] }, ["id"]) },
  { name: "git_status", annotations: checkAnnotations,
    description: "Git status: branch, staged/unstaged/untracked files, branches, recent log. Local only; no remote/push/pull tools, no credentials.",
    inputSchema: objectSchema({}) },
  { name: "git_diff", annotations: checkAnnotations,
    description: "Unified diff for one project file; staged true diffs the index. Untracked files diff against empty.",
    inputSchema: objectSchema({
      path: fileProperty,
      staged: ["boolean", "Diff the staged index instead of the working tree."],
    }, ["path"]) },
  { name: "git_log", annotations: checkAnnotations,
    description: "Recent Git commits (hash, author, date, subject).",
    inputSchema: objectSchema({ limit: ["integer", "How many commits, default 30."] }) },
  { name: "file_history", annotations: checkAnnotations,
    description: "Timeline snapshots saved for one file, newest first. With id, returns that snapshot's diff against the current file. Restoring is a user action in the History tab.",
    inputSchema: objectSchema({
      path: fileProperty,
      id: ["string", "Optional snapshot id from a previous file_history call."],
    }, ["path"]) },
  { name: "git_stage", annotations: writeAnnotations,
    description: "Stage project files for the next commit (git add). Secret files are refused.",
    inputSchema: objectSchema({
      paths: ["array", "Project-relative file paths to stage.", { items: { type: "string" } }],
    }, ["paths"]) },
  { name: "git_unstage", annotations: writeAnnotations,
    description: "Unstage project files, keeping working-tree content.",
    inputSchema: objectSchema({
      paths: ["array", "Project-relative file paths to unstage.", { items: { type: "string" } }],
    }, ["paths"]) },
  { name: "git_commit", annotations: writeAnnotations,
    description: "Commit staged files with a message. Hooks/signing not run; identity from authorName/authorEmail or repo local config; no push, no credentials.",
    inputSchema: objectSchema({
      message: ["string", "Commit message."],
      authorName: ["string", "Commit author name, when the repo has none configured."],
      authorEmail: ["string", "Commit author email, when the repo has none configured."],
    }, ["message"]) },
  { name: "git_branch", annotations: writeAnnotations,
    description: "Create a branch (create true, switch true to also switch), or switch to an existing one (name alone).",
    inputSchema: objectSchema({
      name: ["string", "Branch name."],
      create: ["boolean", "Create the branch."],
      switch: ["boolean", "Switch to it after creating."],
    }, ["name"]) },
  { name: "list_skills", annotations: checkAnnotations,
    description: "List agent skills with enabled-for-loading state. Four bundled skills always appear as virtual CODECELOT.md, RULE.md, TDD.md, and TEACHER.md (teacher mode, loads only on teacher/learn turns) (bundled true, written false — their text is in your prompt when enabled); a written file with the same name is its copy and bundled/copy never load together. The user toggles loading in the Skills tab.",
    inputSchema: objectSchema({}) },
  { name: "propose_skill_change", annotations: writeAnnotations,
    description: "Propose an improvement to one agent skill file for user Accept/Reject with diff. Path must be a skill file. Nothing written until accepted; accepting checkpoints first. path+content or path+oldText+newText.",
    inputSchema: objectSchema({
      title: ["string", "Short title."],
      path: fileProperty,
      content: ["string", "Complete new skill file content."],
      oldText: ["string", "Exact existing text."],
      newText: ["string", "Replacement text."],
      description: ["string", "What and why."],
    }, ["path"]) },
  { name: "git_init", annotations: writeAnnotations,
    description: "Start a Git repository in the project folder (git init -b main). No remote is added.",
    inputSchema: objectSchema({}) },
].map((tool) => ({ ...tool, annotations: { ...tool.annotations } }));

const toolNames = new Set(builtInTools.map((tool) => tool.name));

// send writes one JSON-RPC message to stdout.
function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

// sendResult / sendError answer one request id.
function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}
function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

// toolError is an MCP tool result flagged as an error, with a plain
// message the model can act on.
function toolError(text) {
  return { content: [{ type: "text", text }], isError: true };
}

// fetchJson calls the Codecelot server and returns { ok, status, body }.
// Network failures and timeouts throw; callers turn them into fallbacks
// or plain tool errors.
async function fetchJson(pathname, options, timeoutMs) {
  const response = await fetch(serverUrl + pathname, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* plain-text body stays null */ }
  return { ok: response.ok, status: response.status, body, text };
}

// listTools asks the server for its tool definitions and keeps only
// Codecelot tools this wrapper knows how to run. Any failure (server
// down, bad shape, nothing left after filtering) falls back to the
// built-ins.
async function listTools() {
  try {
    const { ok, body } = await fetchJson("/api/agent/tools", { method: "GET" }, listTimeoutMs);
    const fetched = ok && Array.isArray(body?.tools) ? body.tools : [];
    const knownTools = fetched
      .filter((tool) => tool && toolNames.has(tool.name))
      .map((tool) => {
        const { permission, ...rest } = tool;
        return {
          ...rest,
          inputSchema: tool.inputSchema || { type: "object", properties: {} },
          annotations: tool.annotations || { ...readOnlyAnnotations },
        };
      });
    if (knownTools.length) return knownTools;
    process.stderr.write("codecelot mcp: server tool list empty or unusable, using built-in definitions\n");
  } catch (error) {
    process.stderr.write(`codecelot mcp: tool list fetch failed (${error.message}), using built-in definitions\n`);
  }
  return builtInTools;
}

// callTool runs one tool on the server, which applies the permission
// table. Unknown names are refused here, before any request is made.
async function callTool(params) {
  const name = params?.name;
  if (!toolNames.has(name)) {
    return toolError(
      `"${String(name || "")}" is not a Codecelot tool and was not run. ` +
      `Available tools: ${[...toolNames].join(", ")}.`,
    );
  }
  let reply;
  try {
    reply = await fetchJson("/api/agent/tools/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project, name, arguments: params.arguments || {} }),
    }, callTimeoutMs);
  } catch (error) {
    return toolError(`Codecelot server unreachable at ${serverUrl} (${error.message}). The ${name} tool did not run.`);
  }
  if (!reply.ok || reply.body?.error) {
    const detail = reply.body?.error || reply.text.trim() || `HTTP ${reply.status}`;
    return toolError(`The ${name} tool failed: ${detail}`);
  }
  const result = reply.body;
  let text = JSON.stringify(result);
  if (text.length > maxResultTextChars) {
    // Keep the envelope valid JSON with status/summary/plan whole;
    // blind slicing ate exactly the evidence at the tail.
    text = JSON.stringify({
      tool: result.tool, status: result.status, summary: result.summary,
      plan: result.plan, verified: result.verified, files: result.files,
      edited: result.edited, truncated: true,
      note: "result trimmed; narrow the request to see the rest",
      preview: text.slice(0, 12000),
    });
  }
  const failed = result.status === "failed" || result.status === "unchecked";
  return { content: [{ type: "text", text }], structuredContent: result, ...(failed ? { isError: true } : {}) };
}

// initializeResult negotiates the protocol version: echo the client's
// when supported, else answer with the newest this server speaks.
function initializeResult(params) {
  const asked = params?.protocolVersion;
  return {
    protocolVersion: supportedProtocolVersions.includes(asked) ? asked : latestProtocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "codecelot-tools", version: "0.0.1" },
    instructions:
      `Codecelot tools for the "${project || "current"}" project: read files, graph blocks and ` +
      "wires, tests, rules, errors, and performance; run tests, rules, and graph chains in the " +
      "editor; edit or write files; install and run the project in its container. The user's " +
      "permission table (allow/ask/deny per class) decides what runs: ask pauses for their " +
      "answer in the editor, deny refuses plainly. Writes and commands checkpoint first, so " +
      "name the checkpoint when you changed something. Secret files (.env, keys) are always " +
      "refused. Prefer these tools over asking the user to paste context you can fetch yourself, " +
      "and verify fixes with run_tests or check_rules.",
  };
}

// handleMessage answers one parsed JSON-RPC message. Notifications (no
// id) never get a reply.
async function handleMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    sendError(null, -32600, "invalid request");
    return;
  }
  const { id, method, params } = message;
  if (id === undefined) return; // notification: notifications/initialized and friends
  if (typeof method !== "string") {
    sendError(id, -32600, "invalid request");
    return;
  }
  switch (method) {
    case "initialize":
      sendResult(id, initializeResult(params));
      break;
    case "ping":
      sendResult(id, {});
      break;
    case "tools/list":
      sendResult(id, { tools: await listTools() });
      break;
    case "tools/call":
      sendResult(id, await callTool(params || {}));
      break;
    default:
      sendError(id, -32601, `method not found: ${method}`);
  }
}

// Read newline-delimited messages from stdin and handle them in order,
// so a slow tool call cannot reorder replies.
let buffer = "";
let queue = Promise.resolve();
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    queue = queue.then(async () => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        sendError(null, -32700, "parse error");
        return;
      }
      // A batch array is not part of current MCP, but answering each
      // entry costs nothing and keeps older clients working.
      const messages = Array.isArray(message) ? message : [message];
      for (const entry of messages) await handleMessage(entry);
    }).catch((error) => {
      process.stderr.write(`codecelot mcp: handler failed: ${error.stack || error.message}\n`);
    });
  }
});
process.stdin.on("end", () => {
  queue.then(() => process.exit(0));
});

process.stderr.write(`codecelot mcp: tools for project "${project}" via ${serverUrl}\n`);
