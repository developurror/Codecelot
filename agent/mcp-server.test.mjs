// Black-box MCP server test: spawns agent/mcp-server.mjs and speaks
// newline JSON-RPC to it, with a fake Codecelot tool server behind it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mcpServerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "mcp-server.mjs");
const allToolNames = [
  "list_files", "read_file", "search_code", "list_blocks", "read_block",
  "block_wires", "relationships", "list_tests", "list_native_tests", "list_rules", "rule_templates",
  "network_errors", "runtime_errors", "live_events",
  "performance_report", "network_performance",
  "set_plan", "update_plan", "edit_file", "write_file", "propose_change", "apply_change", "delete_file",
  "run_tests", "run_native_tests", "check_rules", "proof_obligation", "run_chain", "project_status",
  "install_project", "run_command", "run_terminal_command", "stop_command",
  "verify_app", "monitor_health", "list_checkpoints", "restore_checkpoint",
  "git_status", "git_diff", "git_log", "file_history",
  "git_stage", "git_unstage", "git_commit", "git_branch",
  "list_skills", "propose_skill_change", "git_init",
];

// startMcp spawns the MCP server against one Codecelot server URL and
// returns a tiny JSON-RPC client: request(method, params) resolves with
// the full response message, notify/raw just write a line.
function startMcp(serverUrl) {
  const child = spawn(process.execPath, [mcpServerPath], {
    env: { ...process.env, CODECELOT_SERVER_URL: serverUrl, CODECELOT_PROJECT: "demo" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let buffer = "";
  let nextId = 1;
  const waiters = new Map();
  const unsolicited = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter(message);
      } else {
        unsolicited.push(message);
      }
    }
  });
  const waitFor = (id) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no MCP reply for id ${id}`)), 5000);
    waiters.set(id, (message) => { clearTimeout(timer); resolve(message); });
  });
  return {
    child,
    unsolicited,
    request(method, params) {
      const id = nextId++;
      const reply = waitFor(id);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return reply;
    },
    notify(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    },
    // rawLine sends one unparsed line and waits for the reply with the
    // given id (null for parse errors).
    rawLine(line, id) {
      const reply = waitFor(id);
      child.stdin.write(line + "\n");
      return reply;
    },
    stop() {
      child.kill("SIGKILL");
    },
  };
}

// fakeToolServer stands in for the Go read-tool endpoints and records
// every call body it receives.
async function fakeToolServer() {
  const calls = [];
  const server = createServer(async (request, response) => {
    const sendJson = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && request.url === "/api/agent/tools") {
      sendJson(200, {
        tools: [
          {
            name: "list_files",
            description: "Server definition wins.",
            inputSchema: { type: "object", properties: { path: { type: "string" } } },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          },
          {
            name: "edit_file",
            description: "Server edit definition.",
            inputSchema: { type: "object", properties: { path: { type: "string" } } },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            permission: "write",
          },
          // A tool the wrapper does not know; it must not advertise
          // what it refuses to run.
          { name: "evil_tool", description: "nope", inputSchema: { type: "object", properties: {} } },
        ],
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agent/tools/call") {
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = JSON.parse(text);
      calls.push(body);
      if (body.name === "search_code") {
        sendJson(200, { error: "no matches for that pattern" });
      } else if (body.name === "edit_file") {
        sendJson(200, {
          tool: "edit_file", summary: "Wrote main.js. Checkpoint cp-1 made first.",
          data: { path: "main.js" }, blocks: [{ file: "main.js", name: "loadFeed" }],
          files: ["main.js"], edited: true,
          checkpoint: { id: "cp-1" }, diff: "--- a/main.js\n+++ b/main.js\n+// hi\n",
          eventId: 42,
        });
      } else if (body.name === "read_file") {
        sendJson(200, {
          tool: "read_file", summary: "big file",
          data: { content: "x".repeat(40000) }, blocks: [], files: ["big.txt"],
        });
      } else {
        sendJson(200, {
          tool: body.name, summary: "two files",
          data: { files: ["main.js", "client/App.vue"] },
          blocks: [{ file: "client/App.vue", name: "App" }], files: ["main.js"],
        });
      }
      return;
    }
    sendJson(404, { error: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, calls, url: `http://127.0.0.1:${server.address().port}` };
}

test("initialize negotiates, ping answers, notifications and bad input are handled", async () => {
  const fake = await fakeToolServer();
  const mcp = startMcp(fake.url);
  try {
    const init = await mcp.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.equal(init.result.protocolVersion, "2025-03-26");
    assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
    assert.deepEqual(init.result.serverInfo, { name: "codecelot-tools", version: "0.0.1" });
    assert.match(init.result.instructions, /demo/);
    assert.match(init.result.instructions, /permission table/);
    assert.match(init.result.instructions, /checkpoint first/);
    assert.match(init.result.instructions, /Secret files/);

    mcp.notify("notifications/initialized", {});
    const ping = await mcp.request("ping", {});
    assert.deepEqual(ping.result, {});
    assert.equal(mcp.unsolicited.length, 0);

    const unknown = await mcp.request("resources/list", {});
    assert.equal(unknown.error.code, -32601);

    const parseError = await mcp.rawLine("this is not json", null);
    assert.equal(parseError.id, null);
    assert.equal(parseError.error.code, -32700);
  } finally {
    mcp.stop();
    fake.server.close();
  }
});

test("tools/list uses server definitions, tools/call forwards write tools and refuses unknown ones", async () => {
  const fake = await fakeToolServer();
  const mcp = startMcp(fake.url);
  try {
    const listed = await mcp.request("tools/list", {});
    assert.deepEqual(listed.result.tools.map((tool) => tool.name), ["list_files", "edit_file"]);
    assert.equal(listed.result.tools[0].description, "Server definition wins.");
    // The server's permission class is not part of the MCP tool shape.
    assert.equal(listed.result.tools[1].permission, undefined);

    const called = await mcp.request("tools/call", {
      name: "list_files",
      arguments: { path: "client" },
    });
    assert.equal(called.result.isError, undefined);
    assert.deepEqual(called.result.structuredContent.data.files, ["main.js", "client/App.vue"]);
    assert.deepEqual(JSON.parse(called.result.content[0].text), called.result.structuredContent);
    assert.deepEqual(fake.calls, [{ project: "demo", name: "list_files", arguments: { path: "client" } }]);

    // Server-reported tool failure comes back as an error result.
    const failed = await mcp.request("tools/call", { name: "search_code", arguments: { query: "zzz" } });
    assert.equal(failed.result.isError, true);
    assert.match(failed.result.content[0].text, /no matches/);

    // Write tools forward to the server, which enforces permissions
    // and checkpoints; the result keeps diff/checkpoint/edited.
    const edited = await mcp.request("tools/call", {
      name: "edit_file",
      arguments: { path: "main.js", oldText: "a", newText: "b" },
    });
    assert.equal(edited.result.isError, undefined);
    assert.equal(edited.result.structuredContent.edited, true);
    assert.equal(edited.result.structuredContent.checkpoint.id, "cp-1");
    assert.match(edited.result.structuredContent.diff, /\+\/\/ hi/);

    // Unknown tools are refused here and never forwarded.
    for (const name of ["evil_tool", "nope"]) {
      const refused = await mcp.request("tools/call", { name, arguments: {} });
      assert.equal(refused.result.isError, true);
      assert.match(refused.result.content[0].text, /not a Codecelot tool/);
    }
    assert.equal(fake.calls.length, 3);

    // Oversized results are capped in the text content with a note,
    // while structuredContent keeps the full object.
    const big = await mcp.request("tools/call", { name: "read_file", arguments: { path: "big.txt" } });
    assert.ok(big.result.content[0].text.length <= 16000);
    assert.equal(JSON.parse(big.result.content[0].text).truncated, true);
    assert.equal(big.result.structuredContent.data.content.length, 40000);
  } finally {
    mcp.stop();
    fake.server.close();
  }
});

test("server down: built-in definitions list, calls fail plainly, version falls back", async () => {
  // Port 1 on loopback refuses immediately: the server-down case.
  const mcp = startMcp("http://127.0.0.1:1");
  try {
    const init = await mcp.request("initialize", { protocolVersion: "1999-01-01", capabilities: {} });
    assert.equal(init.result.protocolVersion, "2025-06-18");

    const listed = await mcp.request("tools/list", {});
    assert.deepEqual(listed.result.tools.map((tool) => tool.name), allToolNames);
    const byName = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
    assert.equal(byName.read_file.annotations.readOnlyHint, true);
    assert.equal(byName.edit_file.annotations.readOnlyHint, false);
    assert.equal(byName.delete_file.annotations.destructiveHint, true);
    assert.equal(byName.install_project.annotations.openWorldHint, true);
    for (const tool of listed.result.tools) {
      assert.equal(tool.inputSchema.type, "object");
      assert.ok(tool.description.length > 0);
    }

    const called = await mcp.request("tools/call", { name: "list_files", arguments: {} });
    assert.equal(called.result.isError, true);
    assert.match(called.result.content[0].text, /unreachable/);
  } finally {
    mcp.stop();
  }
});
