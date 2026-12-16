// Codecelot read-tools MCP server. Speaks MCP (JSON-RPC 2.0, one message
// per line) on stdio to the harness, and forwards tool calls to the
// Codecelot server's read-tool endpoints. Read-only by construction: only
// the 14 named read tools can be called, anything else is refused here and
// never reaches the server. No dependencies: Node standard library only.
// Stdout carries protocol messages only; logs go to stderr.

const serverUrl = (process.env.CODECELOT_SERVER_URL || "http://codecelot:8080").replace(/\/+$/, "");
const project = process.env.CODECELOT_PROJECT || "";
const supportedProtocolVersions = ["2024-11-05", "2025-03-26", "2025-06-18"];
const latestProtocolVersion = "2025-06-18";
// Tool list is a quick local lookup; a slow answer means the server is
// down, so fall back to the built-in definitions instead of hanging.
const listTimeoutMs = 2000;
const callTimeoutMs = 30000;
// Result text cap: keeps one tool result from flooding the model's
// context. structuredContent still carries the full result object.
const maxResultTextChars = 16000;

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// objectSchema builds one tool input schema from { name: [type, text] }
// properties and the required names.
function objectSchema(properties, required = []) {
  const built = {};
  for (const [name, [type, description]] of Object.entries(properties)) {
    built[name] = { type, description };
  }
  return { type: "object", properties: built, required, additionalProperties: false };
}

const fileProperty = ["string", "Project-relative file path, for example src/views/Feed.vue."];
const blockNameProperty = ["string", "Block (function or component) name."];
const limitProperty = ["integer", "Maximum number of entries to return."];

// Built-in tool definitions, used when the Codecelot server cannot be
// reached for tools/list so discovery still works. The server's own
// definitions win whenever it answers.
const builtInTools = [
  {
    name: "list_files",
    description: "List the project's files. Read-only.",
    inputSchema: objectSchema({
      path: ["string", "Folder to list, project-relative. Empty lists the whole project."],
      limit: limitProperty,
    }),
  },
  {
    name: "read_file",
    description: "Read one project file's text. Read-only.",
    inputSchema: objectSchema({
      path: fileProperty,
      startLine: ["integer", "First line to return, 1-based."],
      endLine: ["integer", "Last line to return, inclusive."],
    }, ["path"]),
  },
  {
    name: "search_code",
    description: "Search the project's code for a text or pattern and return matching lines. Read-only.",
    inputSchema: objectSchema({
      query: ["string", "Literal text to search for."],
      path: ["string", "Folder to limit the search to, project-relative."],
      limit: limitProperty,
    }, ["query"]),
  },
  {
    name: "list_blocks",
    description: "List the graph blocks (functions and components) in the project, or in one file. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, limit: limitProperty }),
  },
  {
    name: "read_block",
    description: "Read one graph block: its code, description, tests, and rules. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, name: blockNameProperty }, ["name"]),
  },
  {
    name: "block_wires",
    description: "List the wires (calls and data flow) into and out of one graph block. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, name: blockNameProperty }),
  },
  {
    name: "relationships",
    description: "Show file relationships: imports between project files and the blocks each file exports. Read-only.",
    inputSchema: objectSchema({ file: fileProperty }),
  },
  {
    name: "list_tests",
    description: "List the project's unit tests and their last results. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, block: blockNameProperty }),
  },
  {
    name: "list_rules",
    description: "List the project's rules and laws and their last check results. Read-only.",
    inputSchema: objectSchema({ file: fileProperty, block: blockNameProperty }),
  },
  {
    name: "network_errors",
    description: "List recent failed network requests from the running preview. Read-only.",
    inputSchema: objectSchema({ limit: limitProperty }),
  },
  {
    name: "runtime_errors",
    description: "List recent runtime errors from the running preview. Read-only.",
    inputSchema: objectSchema({ limit: limitProperty }),
  },
  {
    name: "live_events",
    description: "List recent live events (requests and runtime errors) from the running preview. Read-only.",
    inputSchema: objectSchema({ limit: limitProperty }),
  },
  {
    name: "performance_report",
    description: "Report measured per-block performance from saved graph and test runs. Read-only.",
    inputSchema: objectSchema({}),
  },
  {
    name: "network_performance",
    description: "Report per-route request timing from live capture: average, p95, max, calls, errors. Read-only.",
    inputSchema: objectSchema({}),
  },
].map((tool) => ({ ...tool, annotations: { ...readOnlyAnnotations } }));

const readToolNames = new Set(builtInTools.map((tool) => tool.name));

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

// listTools asks the server for its tool definitions and keeps only the
// read tools this wrapper is allowed to run. Any failure (server down,
// bad shape, nothing left after filtering) falls back to the built-ins.
async function listTools() {
  try {
    const { ok, body } = await fetchJson("/api/agent/tools", { method: "GET" }, listTimeoutMs);
    const fetched = ok && Array.isArray(body?.tools) ? body.tools : [];
    const readTools = fetched
      .filter((tool) => tool && readToolNames.has(tool.name))
      .map((tool) => ({
        ...tool,
        inputSchema: tool.inputSchema || { type: "object", properties: {} },
        annotations: tool.annotations || { ...readOnlyAnnotations },
      }));
    if (readTools.length) return readTools;
    process.stderr.write("codecelot mcp: server tool list empty or unusable, using built-in definitions\n");
  } catch (error) {
    process.stderr.write(`codecelot mcp: tool list fetch failed (${error.message}), using built-in definitions\n`);
  }
  return builtInTools;
}

// callTool runs one read tool on the server. Write or unknown tools are
// refused here, before any request is made.
async function callTool(params) {
  const name = params?.name;
  if (!readToolNames.has(name)) {
    return toolError(
      `"${String(name || "")}" is not a Codecelot read tool and was not run. ` +
      `Available read tools: ${[...readToolNames].join(", ")}.`,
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
    const note = `\n[truncated: result was ${text.length} characters, showing the first part. Narrow the request to see the rest.]`;
    text = text.slice(0, maxResultTextChars - note.length) + note;
  }
  return { content: [{ type: "text", text }], structuredContent: result };
}

// initializeResult negotiates the protocol version: echo the client's
// when supported, else answer with the newest this server speaks.
function initializeResult(params) {
  const asked = params?.protocolVersion;
  return {
    protocolVersion: supportedProtocolVersions.includes(asked) ? asked : latestProtocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "codecelot-read-tools", version: "0.0.1" },
    instructions:
      `Read-only Codecelot tools for the "${project || "current"}" project: files, graph blocks ` +
      "and wires, tests, rules, network and runtime errors, live events, and performance. " +
      "These tools only read; they never change code, run commands, or write files. " +
      "Prefer them over asking the user to paste context you can fetch yourself.",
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

process.stderr.write(`codecelot mcp: read tools for project "${project}" via ${serverUrl}\n`);
