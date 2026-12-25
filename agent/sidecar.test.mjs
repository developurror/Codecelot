// Black-box sidecar test with a fake OpenCode ACP process. The fake reads
// fake-mode.txt in the project folder: "ok", "missing-model", "set-fails",
// "mcp-permission" (asks permission for a Codecelot read tool mid-turn),
// "mcp-write-permission" (same for a write tool), or "native-edit"
// (asks permission for a harness-native edit inside the project).
// It logs every ACP method to acp-log.jsonl in the project folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sidecarPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "sidecar.mjs");
const fakeSource = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const mode = readFileSync("fake-mode.txt", "utf8").trim();
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    appendFileSync("acp-log.jsonl", JSON.stringify(message) + "\\n");
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
    const fail = (text) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: text } }) + "\\n");
    if (message.method === "initialize") reply({ protocolVersion: 1 });
    else if (message.method === "session/new") reply({
      sessionId: "fake-session",
      configOptions: [{ id: "model", type: "select", currentValue: "opencode/muse-spark-1.3",
        options: mode === "missing-model"
          ? [{ value: "opencode/muse-spark-1.3" }, { value: "opencode/muse-ember-1.1-free" }]
          : [{ value: "opencode/muse-spark-1.3" }, { value: "opencode/muse-spark-1.3-contributor-free" }] }],
    });
    else if (message.method === "session/set_config_option") {
      if (mode === "set-fails") fail("Invalid credential"); else reply({});
    }
    else if (message.method === "session/prompt" &&
        (mode === "mcp-permission" || mode === "mcp-write-permission" || mode === "native-edit")) {
      // Stream one tool call, then ask permission for it. The prompt
      // reply waits for the permission answer (handled below).
      globalThis.promptId = message.id;
      const shapes = {
        "mcp-permission": { title: "codecelot_network_errors", kind: "other", locations: [] },
        "mcp-write-permission": { title: "codecelot_edit_file", kind: "edit", locations: [{ path: "main.js" }] },
        "native-edit": { title: "Edit main.js", kind: "edit", locations: [{ path: "main.js" }] },
      };
      const shape = shapes[mode];
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "fake-session",
        update: { sessionUpdate: "tool_call", toolCallId: "call-1",
          title: shape.title, kind: shape.kind, status: "pending", locations: shape.locations },
      } }) + "\\n");
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: {
        sessionId: "fake-session",
        toolCall: { toolCallId: "call-1", title: shape.title, kind: shape.kind, locations: shape.locations },
        options: [
          { optionId: "allow", name: "Allow once", kind: "allow_once" },
          { optionId: "reject", name: "Reject once", kind: "reject_once" },
        ],
      } }) + "\\n");
    }
    else if (message.method === "session/prompt") reply({ stopReason: "end_turn" });
    else if (message.id === 99 && message.result) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: globalThis.promptId,
        result: { stopReason: "end_turn" } }) + "\\n");
    }
  }
});
`;

// runPrompt starts the sidecar against a temp workspace and posts one prompt.
// Returns { events, calls, workspace } with the ACP messages the fake received.
async function runPrompt(mode, port, body, extraEnv = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-sidecar-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "demo");
  await mkdir(path.join(project, "client"), { recursive: true });
  await writeFile(path.join(project, "main.js"), "export const x = 1;\n");
  await writeFile(path.join(project, "fake-mode.txt"), mode);
  const fakeBin = path.join(root, "fake-opencode.mjs");
  await writeFile(fakeBin, fakeSource);
  await chmod(fakeBin, 0o755);
  const sidecar = spawn(process.execPath, [sidecarPath], {
    env: {
      ...process.env,
      CODECELOT_WORKSPACE_ROOT: workspace,
      AGENT_HOME: path.join(root, "agent-home"),
      AGENT_PORT: String(port),
      OPENCODE_BIN: fakeBin,
      ...extraEnv,
    },
    stdio: "ignore",
  });
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        const health = await fetch(`http://127.0.0.1:${port}/health`);
        if (health.ok) break;
      } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const response = await fetch(`http://127.0.0.1:${port}/acp/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: "demo", prompt: "say hi", ...body }),
    });
    const events = (await response.text()).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const calls = (await readFile(path.join(project, "acp-log.jsonl"), "utf8"))
      .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    return { events, calls, workspace };
  } finally {
    sidecar.kill("SIGKILL");
  }
}

test("requested model is set before the prompt", async () => {
  const { events, calls, workspace } = await runPrompt("ok", 18101, { model: "opencode/muse-spark-1.3-contributor-free" });
  const methods = calls.map((call) => call.method);
  assert.deepEqual(methods, ["initialize", "session/new", "session/set_config_option", "session/prompt"]);
  // session/new hands the harness the Codecelot read-tools MCP server:
  // node running mcp-server.mjs next to the sidecar, project in its env.
  const mcpServers = calls[1].params.mcpServers;
  assert.equal(mcpServers.length, 1);
  assert.equal(mcpServers[0].name, "codecelot");
  assert.match(mcpServers[0].command, /node(\.exe)?$/);
  assert.equal(mcpServers[0].args.length, 1);
  assert.ok(mcpServers[0].args[0].endsWith("mcp-server.mjs"));
  const mcpEnv = Object.fromEntries(mcpServers[0].env.map((entry) => [entry.name, entry.value]));
  assert.equal(mcpEnv.CODECELOT_PROJECT, "demo");
  assert.ok(mcpEnv.CODECELOT_SERVER_URL);
  assert.equal(mcpEnv.CODECELOT_WORKSPACE_ROOT, workspace);
  assert.deepEqual(calls[2].params, {
    sessionId: "fake-session",
    configId: "model",
    value: "opencode/muse-spark-1.3-contributor-free",
  });
  assert.ok(events.some((event) => event.type === "model" && event.model.endsWith("contributor-free")));
  assert.ok(events.some((event) => event.type === "turn-done"));
});

test("model not offered fails plainly and never prompts", async () => {
  const { events, calls } = await runPrompt("missing-model", 18102, { model: "opencode/muse-spark-1.3-contributor-free" });
  assert.ok(!calls.some((call) => call.method === "session/prompt"));
  const error = events.find((event) => event.type === "error");
  assert.match(error.message, /not offered/);
  assert.match(error.message, /muse-ember-1\.1-free/);
});

test("set_config_option failure names the model and the auth check", async () => {
  const { events, calls } = await runPrompt("set-fails", 18103, { model: "opencode/muse-spark-1.3-contributor-free" });
  assert.ok(!calls.some((call) => call.method === "session/prompt"));
  const error = events.find((event) => event.type === "error");
  assert.match(error.message, /could not select harness model/);
  assert.match(error.message, /opencode auth list/);
});

test("Codecelot tools pass permission (server enforces), unless the policy denies all", async () => {
  const allowed = await runPrompt("mcp-permission", 18106, {});
  const permission = allowed.events.find((event) => event.type === "permission");
  assert.equal(permission.allowed, true);
  // The streamed tool call names the read tool for the UI.
  const tool = allowed.events.find((event) => event.type === "tool");
  assert.equal(tool.name, "network_errors");
  assert.equal(tool.title, "codecelot_network_errors");
  assert.ok(allowed.events.some((event) => event.type === "turn-done"));

  const denied = await runPrompt("mcp-permission", 18107, {}, { AGENT_PERMISSION_POLICY: "deny-all" });
  assert.equal(denied.events.find((event) => event.type === "permission").allowed, false);

  // Write tools pass here too: the Codecelot server applies the
  // allow/ask/deny table, so the sidecar must not double-prompt.
  const write = await runPrompt("mcp-write-permission", 18108, {},
    { CODECELOT_SERVER_URL: "http://127.0.0.1:1" });
  const writePermission = write.events.find((event) => event.type === "permission");
  assert.equal(writePermission.allowed, true);
  assert.equal(writePermission.name, "edit_file");
  assert.equal(write.events.find((event) => event.type === "tool").name, "edit_file");
});

test("native harness edits follow the server permission table", async () => {
  const { createServer } = await import("node:http");
  const checks = [];
  let allow = false;
  const permissionServer = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    checks.push(JSON.parse(text));
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(allow
      ? { allowed: true }
      : { allowed: false, reason: "refused: write tools are set to deny" }));
  });
  await new Promise((resolve) => permissionServer.listen(0, "127.0.0.1", resolve));
  const serverUrl = `http://127.0.0.1:${permissionServer.address().port}`;
  try {
    const denied = await runPrompt("native-edit", 18109, {}, { CODECELOT_SERVER_URL: serverUrl });
    const deniedEvent = denied.events.find((event) => event.type === "permission");
    assert.equal(deniedEvent.allowed, false);
    assert.equal(deniedEvent.toolClass, "write");
    assert.match(deniedEvent.reason, /set to deny/);
    assert.equal(checks[0].class, "write");
    assert.equal(checks[0].project, "demo");

    allow = true;
    const allowed = await runPrompt("native-edit", 18110, {}, { CODECELOT_SERVER_URL: serverUrl });
    assert.equal(allowed.events.find((event) => event.type === "permission").allowed, true);
  } finally {
    permissionServer.close();
  }
});

test("checkpoint create and diff show changes, secrets hidden, run honours dir", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-sidecar-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "demo");
  await mkdir(path.join(project, "client"), { recursive: true });
  await writeFile(path.join(project, "main.js"), "export const x = 1;\n");
  await writeFile(path.join(project, "gone.txt"), "bye\n");
  await writeFile(path.join(project, ".env"), "SECRET=one\n");
  const sidecar = spawn(process.execPath, [sidecarPath], {
    env: {
      ...process.env,
      CODECELOT_WORKSPACE_ROOT: workspace,
      AGENT_HOME: path.join(root, "agent-home"),
      AGENT_PORT: "18111",
    },
    stdio: "ignore",
  });
  const call = async (method, target, body) => {
    const response = await fetch(`http://127.0.0.1:18111${target}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      try { if ((await fetch("http://127.0.0.1:18111/health")).ok) break; } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const created = await call("POST", "/checkpoints/create",
      { project: "demo", reason: "before edit_file: main.js" });
    assert.equal(created.status, 200);
    const checkpointId = created.body.checkpoint.id;
    assert.ok(checkpointId);

    await writeFile(path.join(project, "main.js"), "export const x = 2;\n");
    await writeFile(path.join(project, "new.txt"), "fresh\n");
    await writeFile(path.join(project, ".env"), "SECRET=two\n");
    const { rm } = await import("node:fs/promises");
    await rm(path.join(project, "gone.txt"));

    const diff = await call("POST", "/checkpoints/diff", { project: "demo", id: checkpointId });
    assert.equal(diff.status, 200);
    const byPath = Object.fromEntries(diff.body.files.map((file) => [file.path, file]));
    assert.equal(byPath["main.js"].status, "modified");
    assert.match(byPath["main.js"].diff, /-export const x = 1;/);
    assert.match(byPath["main.js"].diff, /\+export const x = 2;/);
    assert.equal(byPath["new.txt"].status, "added");
    assert.equal(byPath["gone.txt"].status, "deleted");
    assert.match(byPath[".env"].diff, /secret file: diff hidden/);
    assert.ok(!JSON.stringify(diff.body).includes("SECRET=two"));

    const ran = await call("POST", "/run",
      { project: "demo", command: ["pwd"], dir: "client" });
    assert.equal(ran.status, 200);
    assert.ok(ran.body.stdout.trim().endsWith(path.join("demo", "client")));
    assert.ok(ran.body.checkpoint.id);
    const escaped = await call("POST", "/run",
      { project: "demo", command: ["pwd"], dir: "../outside" });
    assert.equal(escaped.status, 400);
  } finally {
    sidecar.kill("SIGKILL");
  }
});

test("package script process starts, logs, and stops", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-sidecar-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "demo");
  await mkdir(path.join(project, "client"), { recursive: true });
  await writeFile(path.join(project, "package.json"), JSON.stringify({
    scripts: { dev: "node -e \"console.log('dev up'); setInterval(() => {}, 1000)\"" },
  }));
  const sidecar = spawn(process.execPath, [sidecarPath], {
    env: { ...process.env, CODECELOT_WORKSPACE_ROOT: workspace, AGENT_HOME: path.join(root, "agent-home"), AGENT_PORT: "18104" },
    stdio: "ignore",
  });
  const call = async (method, target, body) => {
    const response = await fetch(`http://127.0.0.1:18104${target}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      try { if ((await fetch("http://127.0.0.1:18104/health")).ok) break; } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const bad = await call("POST", "/process/start", { project: "demo", script: "nope" });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /no "nope" script/);
    const started = await call("POST", "/process/start", { project: "demo", script: "dev" });
    assert.equal(started.body.process.status, "running");
    assert.ok(started.body.checkpoint.id);
    const duplicate = await call("POST", "/process/start", { project: "demo", script: "dev" });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.alreadyRunning, true);
    assert.equal(duplicate.body.process.id, started.body.process.id);
    assert.equal(duplicate.body.checkpoint.id, started.body.checkpoint.id);
    let logs = "";
    for (let attempt = 0; attempt < 50 && !logs.includes("dev up"); attempt++) {
      const listed = await call("GET", "/process?project=demo");
      logs = listed.body.processes[0]?.logs ?? "";
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(logs, /dev up/);
    const stopped = await call("POST", "/process/stop", { id: started.body.process.id });
    assert.equal(stopped.body.process.status, "stopped");
    const escape = await call("POST", "/process/start", {
      project: "demo", dir: "../outside", command: "echo nope",
    });
    assert.equal(escape.status, 400);
    const manual = await call("POST", "/process/start", {
      project: "demo",
      dir: "client",
      command: "node -e \"console.log('manual up'); setInterval(() => {}, 1000)\"",
    });
    assert.equal(manual.body.process.status, "running");
    assert.equal(manual.body.process.dir, "client");
    assert.match(manual.body.process.command, /manual up/);
    assert.ok(manual.body.checkpoint.id);
    const manualDuplicate = await call("POST", "/process/start", {
      project: "demo",
      dir: "client",
      command: "node -e \"console.log('manual up'); setInterval(() => {}, 1000)\"",
    });
    assert.equal(manualDuplicate.status, 200);
    assert.equal(manualDuplicate.body.alreadyRunning, true);
    assert.equal(manualDuplicate.body.process.id, manual.body.process.id);
    let manualLogs = "";
    for (let attempt = 0; attempt < 50 && !manualLogs.includes("manual up"); attempt++) {
      const listed = await call("GET", "/process?project=demo");
      manualLogs = listed.body.processes.find((entry) => entry.id === manual.body.process.id)?.logs ?? "";
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(manualLogs, /manual up/);
    const manualStopped = await call("POST", "/process/stop", { id: manual.body.process.id });
    assert.equal(manualStopped.body.process.status, "stopped");
    // A server that ignores SIGTERM must still stop (SIGKILL
    // escalation) and the stop call must wait for the real exit
    // instead of claiming stopped while it keeps serving.
    const stubborn = await call("POST", "/process/start", {
      project: "demo",
      command: "node -e \"process.on('SIGTERM', () => {}); console.log('stubborn up'); setInterval(() => {}, 1000)\"",
    });
    assert.equal(stubborn.body.process.status, "running");
    let stubbornLogs = "";
    for (let attempt = 0; attempt < 50 && !stubbornLogs.includes("stubborn up"); attempt++) {
      const listed = await call("GET", "/process?project=demo");
      stubbornLogs = listed.body.processes.find((entry) => entry.id === stubborn.body.process.id)?.logs ?? "";
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(stubbornLogs, /stubborn up/);
    const stubbornStopped = await call("POST", "/process/stop", { id: stubborn.body.process.id });
    assert.equal(stubbornStopped.body.process.status, "stopped");
    assert.ok(["SIGTERM", "SIGKILL"].includes(stubbornStopped.body.process.exitSignal));
    const afterStop = await call("GET", "/process?project=demo");
    assert.equal(afterStop.body.processes.find((entry) => entry.id === stubborn.body.process.id)?.status, "stopped");
    // Stopping again is idempotent, not an error.
    const stoppedAgain = await call("POST", "/process/stop", { id: stubborn.body.process.id });
    assert.equal(stoppedAgain.body.process.status, "stopped");
    // Watcher shape (vite/esbuild, tsx watch): a grandchild dies and
    // stays a zombie in the group while the parent keeps serving.
    // A zombie is dead; stop must not wait on it or flip back to
    // running (the palette-app "Stop restarts it" bug).
    const zombie = await call("POST", "/process/start", {
      project: "demo",
      command: "python3 -c \"import os,time,sys; os.fork() or os._exit(0); print('zombie-parent up', flush=True); time.sleep(60)\"",
    });
    assert.equal(zombie.body.process.status, "running");
    let zombieLogs = "";
    for (let attempt = 0; attempt < 50 && !zombieLogs.includes("zombie-parent up"); attempt++) {
      const listed = await call("GET", "/process?project=demo");
      zombieLogs = listed.body.processes.find((entry) => entry.id === zombie.body.process.id)?.logs ?? "";
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(zombieLogs, /zombie-parent up/);
    const stopStarted = Date.now();
    const zombieStopped = await call("POST", "/process/stop", { id: zombie.body.process.id });
    assert.equal(zombieStopped.body.process.status, "stopped");
    assert.ok(Date.now() - stopStarted < 4000, "stop waited on a zombie grandchild");
    // Live reload: opt-in watcher restarts the command on a project
    // file save, ignores data/ writes, and manual stop disarms it.
    const watched = await call("POST", "/process/start", {
      project: "demo", script: "dev", watch: true,
    });
    assert.equal(watched.body.process.watch, true);
    assert.equal(watched.body.process.restarts, 0);
    await mkdir(path.join(project, "data"), { recursive: true });
    await writeFile(path.join(project, "data", "todos.json"), "[]");
    await new Promise((resolve) => setTimeout(resolve, 900));
    let listed = await call("GET", "/process?project=demo");
    assert.equal(
      listed.body.processes.find((entry) => entry.id === watched.body.process.id)?.restarts, 0,
      "data/ write must not restart");
    await writeFile(path.join(project, "main.js"), "export const x = 2;\n");
    let restarts = 0;
    for (let attempt = 0; attempt < 60 && restarts < 1; attempt++) {
      listed = await call("GET", "/process?project=demo");
      restarts = listed.body.processes.find((entry) => entry.id === watched.body.process.id)?.restarts ?? 0;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(restarts, 1, "file save restarted the watched command");
    const watchedEntry = listed.body.processes.find((entry) => entry.id === watched.body.process.id);
    assert.equal(watchedEntry.status, "running");
    assert.match(watchedEntry.logs, /\[live reload\] main\.js changed/);
    assert.ok(watchedEntry.lastRestartAt);
    const unwatched = await call("POST", "/process/watch", { id: watched.body.process.id, watch: false });
    assert.equal(unwatched.body.process.watch, false);
    await writeFile(path.join(project, "main.js"), "export const x = 3;\n");
    await new Promise((resolve) => setTimeout(resolve, 900));
    listed = await call("GET", "/process?project=demo");
    assert.equal(
      listed.body.processes.find((entry) => entry.id === watched.body.process.id)?.restarts, 1,
      "watch off: save must not restart");
    const watchedStopped = await call("POST", "/process/stop", { id: watched.body.process.id });
    assert.equal(watchedStopped.body.process.status, "stopped");
  } finally {
    sidecar.kill("SIGKILL");
  }
});

test("preview proxy forwards HTTP and websocket upgrade to IPv6-only localhost app", async () => {
  const { createServer, request: httpRequest } = await import("node:http");
  const app = createServer((request, response) => {
    if (request.url.startsWith("/src/views/Feed.vue")) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end("[vite] Internal server error: Type 'string' is not assignable to type 'boolean'.\n  Plugin: vite:vue\n  File: /app/client/src/views/Feed.vue:114:19\n> 114 |   loading.value = \"potato\";\n      |                     ^\n");
      return;
    }
    if (request.url.startsWith("/api/todos")) {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        let received = null;
        try { received = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* GET */ }
        response.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "sid=sekrit" });
        response.end(JSON.stringify({ todos: [{ id: 1, title: "cat" }], received }));
      });
      return;
    }
    if (request.url === "/") {
      response.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Security-Policy": "default-src 'self'; script-src 'self'",
      });
      response.end("<html><head><title>Palette</title></head><body>hi</body></html>");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end(`app ${request.url} host=${request.headers.host}`);
  });
  app.on("upgrade", (request, socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (chunk) => socket.write(`echo:${chunk}`));
  });
  await new Promise((resolve) => app.listen(0, "::1", resolve));
  const appPort = app.address().port;
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-sidecar-"));
  const workspace = path.join(root, "workspace");
  await mkdir(path.join(workspace, "demo"), { recursive: true });
  const sidecar = spawn(process.execPath, [sidecarPath], {
    env: { ...process.env, CODECELOT_WORKSPACE_ROOT: workspace, AGENT_HOME: path.join(root, "agent-home"), AGENT_PORT: "18105" },
    stdio: "ignore",
  });
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      try { if ((await fetch("http://127.0.0.1:18105/health")).ok) break; } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const page = await fetch(`http://127.0.0.1:18105/preview/${appPort}/src/main.ts?import`);
    assert.equal(page.status, 200);
    assert.equal(await page.text(), `app /src/main.ts?import host=localhost:${appPort}`);
    const refused = await fetch("http://127.0.0.1:18105/preview/80/");
    assert.equal(refused.status, 404);
    // The proxied request landed in the live-events ring buffer.
    const listed = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    assert.equal(listed.events.length, 1);
    assert.deepEqual(
      [listed.events[0].method, listed.events[0].path, listed.events[0].status, listed.events[0].port],
      ["GET", "/src/main.ts", 200, appPort],
    );
    const none = await (await fetch(`http://127.0.0.1:18105/preview-events?since=${listed.latest}`)).json();
    assert.equal(none.events.length, 0);
    // HTML gets the live-event interceptor; CSP lets the inline script run.
    const html = await fetch(`http://127.0.0.1:18105/preview/${appPort}/`, {
      headers: { Accept: "text/html" },
    });
    const htmlText = await html.text();
    assert.match(htmlText, /data-codecelot="live-events"/);
    assert.match(htmlText, /__codecelot\/live-event/);
    assert.match(htmlText, /reportInteraction/);
    assert.match(html.headers.get("content-security-policy"), /unsafe-inline/);
    // A browser-reported API call (client calling localhost:3000 directly)
    // is recorded, not forwarded to the dev server.
    const report = await fetch(`http://127.0.0.1:18105/preview/${appPort}/__codecelot/live-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "POST", path: "/api/posts", status: 201, durationMs: 9, port: 3000 }),
    });
    assert.equal(report.status, 204);
    const bad = await fetch(`http://127.0.0.1:18105/preview/${appPort}/__codecelot/live-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "POST", path: "https://evil.example/api", status: 200 }),
    });
    assert.equal(bad.status, 400);
    const after = await (await fetch(`http://127.0.0.1:18105/preview-events?since=${listed.latest}`)).json();
    const reported = after.events.find((entry) => entry.source === "browser");
    assert.deepEqual(
      [reported.method, reported.path, reported.status, reported.port],
      ["POST", "/api/posts", 201, 3000],
    );
    // Opt-in body capture: flag stripped before the app, capturing
    // interceptor injected, reported bodies stored bounded.
    const captureHtml = await (await fetch(
      `http://127.0.0.1:18105/preview/${appPort}/?__codecelot_capture=1`,
      { headers: { Accept: "text/html" } },
    )).text();
    assert.match(captureHtml, /var capture=true/);
    // SPA navigation/reload drops the query: capture choice is
    // remembered for this port until an explicit =0 turns it off.
    const rememberedHtml = await (await fetch(`http://127.0.0.1:18105/preview/${appPort}/`, {
      headers: { Accept: "text/html" },
    })).text();
    assert.match(rememberedHtml, /var capture=true/);
    assert.match(captureHtml, /requestHeaders/);
    // The injected script must parse as browser JS (template-literal
    // escapes included), or capture silently never runs.
    const injected = captureHtml.match(/<script data-codecelot="live-events">([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(() => new Function(injected));
    assert.match(captureHtml, /\[redacted\]/);
    // Proxy capture: safe headers + query, cookie/auth/token redacted.
    await fetch(`http://127.0.0.1:18105/preview/${appPort}/api/header-check?token=sekrit&page=1`, {
      headers: { Cookie: "palette.sid=sekrit", Authorization: "Bearer sekrit", "X-Test": "visible" },
    });
    const headerEvents = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    const headerEvent = headerEvents.events.find((entry) => entry.path === "/api/header-check");
    assert.equal(headerEvent.requestHeaders.cookie, "[redacted]");
    assert.equal(headerEvent.requestHeaders.authorization, "[redacted]");
    assert.equal(headerEvent.requestHeaders["x-test"], "visible");
    assert.match(headerEvent.query, /token=%5Bredacted%5D/);
    assert.match(headerEvent.query, /page=1/);
    assert.ok(!JSON.stringify(headerEvent).includes("sekrit"));
    // Failed module body is captured through the proxy (opt-in), so the
    // UI can parse the Vite code error loc/frame.
    const moduleError = await fetch(`http://127.0.0.1:18105/preview/${appPort}/src/views/Feed.vue`);
    assert.equal(moduleError.status, 500);
    assert.match(await moduleError.text(), /loading\.value = "potato"/);
    const moduleEvents = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    const moduleEvent = moduleEvents.events.find((entry) => entry.path === "/src/views/Feed.vue");
    assert.equal(moduleEvent.status, 500);
    assert.match(moduleEvent.responseBody, /Internal server error/);
    assert.match(moduleEvent.responseBody, /Feed\.vue:114:19/);
    assert.ok(moduleEvent.responseSize > 50);
    const plainHtml = await (await fetch(`http://127.0.0.1:18105/preview/${appPort}/?__codecelot_capture=0`, {
      headers: { Accept: "text/html" },
    })).text();
    assert.match(plainHtml, /var capture=false/);
    // Capture off: the same failed module records no body.
    const moduleErrorOff = await fetch(`http://127.0.0.1:18105/preview/${appPort}/src/views/Feed.vue`);
    assert.equal(moduleErrorOff.status, 500);
    await moduleErrorOff.text();
    const moduleEventsOff = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    const moduleOffEvents = moduleEventsOff.events.filter((entry) => entry.path === "/src/views/Feed.vue");
    assert.equal(moduleOffEvents.length, 2);
    assert.equal(moduleOffEvents[1].responseBody, undefined);
    // Proxy + browser seeing the same call merge into one event that
    // keeps the captured body.
    await fetch(`http://127.0.0.1:18105/preview/${appPort}/api/merge-check`);
    await fetch(`http://127.0.0.1:18105/preview/${appPort}/__codecelot/live-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        method: "GET", path: "/api/merge-check", status: 200, durationMs: 3, port: 3000,
        responseBody: { merged: true },
      }),
    });
    const merged = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    const mergeEvents = merged.events.filter((entry) => entry.path === "/api/merge-check");
    assert.equal(mergeEvents.length, 1);
    assert.deepEqual(mergeEvents[0].responseBody, { merged: true });
    const bodyReport = await fetch(`http://127.0.0.1:18105/preview/${appPort}/__codecelot/live-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        method: "GET", path: "/api/feed", status: 200, durationMs: 4, port: 3000,
        query: "page=1&token=sekrit",
        requestHeaders: { cookie: "palette.sid=sekrit", accept: "application/json" },
        responseHeaders: { "content-type": "application/json", "set-cookie": "palette.sid=sekrit" },
        requestSize: 0, responseSize: 42,
        responseBody: { posts: [{ id: 9, title: "Real" }], total: 1 },
      }),
    });
    assert.equal(bodyReport.status, 204);
    const withBodies = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    const feedEvent = withBodies.events.find((entry) => entry.path === "/api/feed");
    assert.deepEqual(feedEvent.responseBody, { posts: [{ id: 9, title: "Real" }], total: 1 });
    // Browser-reported headers/query are re-redacted server-side.
    assert.equal(feedEvent.requestHeaders.cookie, "[redacted]");
    assert.equal(feedEvent.responseHeaders["set-cookie"], "[redacted]");
    assert.equal(feedEvent.responseHeaders["content-type"], "application/json");
    assert.match(feedEvent.query, /token=%5Bredacted%5D/);
    assert.equal(feedEvent.responseSize, 42);
    assert.ok(!JSON.stringify(feedEvent).includes("sekrit"));
    // Preview interaction: a click with no network request still
    // lands as an event the graph can match to its handler.
    const interaction = await fetch(`http://127.0.0.1:18105/preview/${appPort}/__codecelot/live-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "interaction", interactionType: "click", targetTag: "button",
        targetText: "Switch", targetHref: "", path: "/tab/4",
      }),
    });
    assert.equal(interaction.status, 204);
    const interactionEvents = (await (await fetch(
      "http://127.0.0.1:18105/preview-events?since=0")).json())
      .events.filter((entry) => entry.kind === "interaction");
    assert.equal(interactionEvents.length, 1);
    assert.equal(interactionEvents[0].targetText, "Switch");
    assert.equal(interactionEvents[0].path, "/tab/4");
    // Auto-arm + heartbeat: arming a port is remembered, the page
    // heartbeat reports version/capture and is told the armed choice
    // (dynamic switch-on without reopening), and status rides along
    // with preview-events.
    const armed = await (await fetch("http://127.0.0.1:18105/capture/arm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ports: [appPort], capture: true }),
    })).json();
    assert.equal(armed.capture.ports.find((entry) => entry.port === appPort).capture, true);
    const heartbeat = await (await fetch(
      `http://127.0.0.1:18105/preview/${appPort}/__codecelot/heartbeat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: 2, capture: false, path: "/" }),
      },
    )).json();
    assert.equal(heartbeat.capture, true);
    assert.equal(heartbeat.interceptorVersion, 6);
    const statusEvents = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    assert.ok(statusEvents.bootId);
    const portStatus = statusEvents.capture.ports.find((entry) => entry.port === appPort);
    assert.equal(portStatus.pageConnected, true);
    assert.equal(portStatus.pageCapture, false);
    assert.equal(portStatus.interceptorVersion, 2); // page-reported version
    // UI arm is the authority: reloading an old preview window whose
    // URL still carries __codecelot_capture=0 must not disarm it.
    const staleWindowHtml = await (await fetch(
      `http://127.0.0.1:18105/preview/${appPort}/?__codecelot_capture=0`,
      { headers: { Accept: "text/html" } },
    )).text();
    assert.match(staleWindowHtml, /var capture=true/);
    // Proxy captures successful JSON bodies/headers itself, so they
    // do not depend on the page interceptor flipping on.
    await fetch(`http://127.0.0.1:18105/preview/${appPort}/api/todos`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: "sid=sekrit" },
      body: JSON.stringify({ title: "new todo" }),
    });
    await fetch(`http://127.0.0.1:18105/preview/${appPort}/api/todos`);
    const todoEvents = (await (await fetch(
      "http://127.0.0.1:18105/preview-events?since=0")).json())
      .events.filter((entry) => entry.path === "/api/todos");
    const posted = todoEvents.find((entry) => entry.method === "POST");
    assert.deepEqual(posted.requestBody, { title: "new todo" });
    assert.deepEqual(posted.responseBody.todos, [{ id: 1, title: "cat" }]);
    assert.equal(posted.requestHeaders.cookie, "[redacted]");
    assert.equal(posted.responseHeaders["set-cookie"], "[redacted]");
    assert.ok(posted.requestSize > 0 && posted.responseSize > 0);
    const fetched = todoEvents.find((entry) => entry.method === "GET");
    assert.deepEqual(fetched.responseBody.todos, [{ id: 1, title: "cat" }]);
    assert.ok(!JSON.stringify(todoEvents).includes("sekrit"));
    // Merged body re-delivery: proxy event polled first, browser body
    // merges later under the same id with a new revision, so a poll
    // since the old latest receives it.
    await fetch(`http://127.0.0.1:18105/preview/${appPort}/api/rev-check`);
    const beforeMerge = await (await fetch("http://127.0.0.1:18105/preview-events?since=0")).json();
    const revBefore = beforeMerge.events.find((entry) => entry.path === "/api/rev-check");
    assert.equal(revBefore.responseBody, undefined);
    await fetch(`http://127.0.0.1:18105/preview/${appPort}/__codecelot/live-event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        method: "GET", path: "/api/rev-check", status: 200, durationMs: 2,
        port: 3000, responseBody: { rev: true },
      }),
    });
    const afterMerge = await (await fetch(
      `http://127.0.0.1:18105/preview-events?since=${beforeMerge.latest}`,
    )).json();
    const revAfter = afterMerge.events.find((entry) => entry.path === "/api/rev-check");
    assert.ok(revAfter, "merged event re-delivered by revision");
    assert.equal(revAfter.id, revBefore.id);
    assert.ok(revAfter.rev > revBefore.rev);
    assert.deepEqual(revAfter.responseBody, { rev: true });
    // Runtime errors: interceptor hooks window error/unhandledrejection
    // and Vue unhandled warns; reports land as runtime events, and a
    // precise error supersedes the vague Vue warn for the same throw.
    assert.match(captureHtml, /addEventListener\("error"/);
    assert.match(captureHtml, /unhandledrejection/);
    assert.match(captureHtml, /Vue warn/);
    const reportRuntime = (body) => fetch(
      `http://127.0.0.1:18105/preview/${appPort}/__codecelot/live-event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    // Warn burst for one throw: locations point into the runtime
    // chunk, and Vue emits several (setup, update, scheduler).
    await reportRuntime({
      kind: "runtime", runtimeKind: "vue-warn",
      message: "[Vue warn]: Unhandled error during execution of setup function",
      stack: "", sourceFile: "http://agent-preview-5173.localhost:18080/node_modules/.vite/deps/chunk-KOZD35AO.js?v=edcab98f",
      line: 2278, column: 13, path: "/",
    });
    await reportRuntime({
      kind: "runtime", runtimeKind: "vue-warn",
      message: "[Vue warn]: Unhandled error during execution of component update",
      stack: "", sourceFile: "http://agent-preview-5173.localhost:18080/node_modules/.vite/deps/chunk-KOZD35AO.js?v=edcab98f",
      line: 2278, column: 13, path: "/",
    });
    // Precise report: reported line is script-relative with an HMR
    // query stamp; the setup stack frame carries the exact line.
    const runtimeReport = await reportRuntime({
      kind: "runtime", runtimeKind: "unhandledrejection",
      message: "ReferenceError: useAuth is not defined",
      stack: "ReferenceError: useAuth is not defined\n    at setup (http://agent-preview-5173.localhost:18080/src/views/Feed.vue?t=1797452654542:86:14)",
      sourceFile: "http://agent-preview-5173.localhost:18080/src/views/Feed.vue?t=1797452654542",
      line: 6, column: 18, path: "/",
    });
    assert.equal(runtimeReport.status, 204);
    // A warn arriving after the precise report is dropped too.
    await reportRuntime({
      kind: "runtime", runtimeKind: "vue-warn",
      message: "[Vue warn]: Unhandled error during execution of scheduler flush",
      stack: "", sourceFile: "", line: 0, column: 0, path: "/",
    });
    const runtimeEvents = (await (await fetch(
      "http://127.0.0.1:18105/preview-events?since=0",
    )).json()).events.filter((entry) => entry.kind === "runtime");
    assert.equal(runtimeEvents.length, 1);
    assert.equal(runtimeEvents[0].runtimeKind, "unhandledrejection");
    assert.equal(runtimeEvents[0].path, "/src/views/Feed.vue");
    assert.equal(runtimeEvents[0].line, 6);
    assert.match(runtimeEvents[0].stack, /Feed\.vue\?t=\d+:86:14/);
    assert.match(runtimeEvents[0].message, /useAuth is not defined/);
    const echoed = await new Promise((resolve, reject) => {
      const upgrade = httpRequest({
        host: "127.0.0.1", port: 18105, path: `/preview/${appPort}/hmr`,
        headers: { Connection: "Upgrade", Upgrade: "websocket" },
      });
      upgrade.on("upgrade", (response, socket) => {
        socket.write("ping");
        socket.on("data", (chunk) => { socket.destroy(); resolve(String(chunk)); });
      });
      upgrade.on("error", reject);
      upgrade.end();
    });
    assert.equal(echoed, "echo:ping");
  } finally {
    sidecar.kill("SIGKILL");
    app.close();
  }
});

test("preview root fallback lists API endpoints, else plain Cannot GET", async () => {
  const { createServer } = await import("node:http");
  const api = createServer((request, response) => {
    if (request.url === "/openapi.json") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ paths: { "/api/todos": { get: {}, post: {} } } }));
      return;
    }
    response.writeHead(404, { "Content-Type": "text/html" });
    response.end("<pre>Cannot GET /</pre>");
  });
  const bare = createServer((request, response) => {
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("");
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => bare.listen(0, "127.0.0.1", resolve));
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-sidecar-"));
  const workspace = path.join(root, "workspace");
  await mkdir(path.join(workspace, "demo"), { recursive: true });
  const sidecar = spawn(process.execPath, [sidecarPath], {
    env: { ...process.env, CODECELOT_WORKSPACE_ROOT: workspace, AGENT_HOME: path.join(root, "agent-home"), AGENT_PORT: "18110" },
    stdio: "ignore",
  });
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      try { if ((await fetch("http://127.0.0.1:18110/health")).ok) break; } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const listed = await fetch(`http://127.0.0.1:18110/preview/${api.address().port}/`, { headers: { Accept: "text/html" } });
    assert.equal(listed.status, 200);
    assert.match(listed.headers.get("content-type"), /application\/json/);
    assert.deepEqual((await listed.json()).endpoints, ["GET /api/todos", "POST /api/todos"]);
    const plain = await fetch(`http://127.0.0.1:18110/preview/${bare.address().port}/`, { headers: { Accept: "text/html" } });
    assert.equal(plain.status, 404);
    assert.match(plain.headers.get("content-type"), /text\/plain/);
    assert.match(await plain.text(), /^Cannot GET \//);
  } finally {
    sidecar.kill("SIGKILL");
    api.close();
    bare.close();
  }
});

test("manual ng serve resolves local .bin, else npx @angular/cli with install guidance", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-sidecar-ng-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "test-ng");
  const fakeBin = path.join(root, "fake-bin");
  await mkdir(path.join(project, "node_modules", ".bin"), { recursive: true });
  await mkdir(fakeBin, { recursive: true });
  await writeFile(path.join(project, "angular.json"), "{}");
  await writeFile(path.join(project, "package.json"), JSON.stringify({
    scripts: { start: "ng serve" },
    devDependencies: { "@angular/cli": "^20.1.0" },
  }));
  const localNg = path.join(project, "node_modules", ".bin", "ng");
  await writeFile(localNg, "#!/bin/sh\necho \"local ng $@ up\"\nsleep 60\n");
  await chmod(localNg, 0o755);
  await mkdir(path.join(root, "agent-home", ".local", "bin"), { recursive: true });
  await writeFile(path.join(root, "agent-home", ".local", "bin", "fakecli"), "#!/bin/sh\n");
  const fakeNpx = path.join(fakeBin, "npx");
  await writeFile(fakeNpx, "#!/bin/sh\necho \"fake npx $@\"\nsleep 60\n");
  await chmod(fakeNpx, 0o755);
  const sidecar = spawn(process.execPath, [sidecarPath], {
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      CODECELOT_WORKSPACE_ROOT: workspace,
      AGENT_HOME: path.join(root, "agent-home"),
      AGENT_PORT: "18111",
    },
    stdio: "ignore",
  });
  const call = async (method, target, body) => {
    const response = await fetch(`http://127.0.0.1:18111${target}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const logsFor = async (id, needle) => {
    let logs = "";
    for (let attempt = 0; attempt < 50 && !logs.includes(needle); attempt++) {
      const listed = await call("GET", "/process?project=test-ng");
      logs = listed.body.processes.find((entry) => entry.id === id)?.logs ?? "";
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return logs;
  };
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      try { if ((await fetch("http://127.0.0.1:18111/health")).ok) break; } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const cli = await call("GET", "/cli-modules");
    assert.deepEqual(cli.body.binaries, ["fakecli"]);
    // Installed project: manual "ng serve" finds node_modules/.bin/ng.
    const local = await call("POST", "/process/start", { project: "test-ng", command: "ng serve" });
    assert.equal(local.body.process.status, "running");
    assert.match(await logsFor(local.body.process.id, "local ng"), /local ng serve up/);
    await call("POST", "/process/stop", { id: local.body.process.id });
    // Not installed: same command falls back to npx, pinned to the
    // declared Angular major, and says how to install for real.
    const { rm } = await import("node:fs/promises");
    await rm(localNg);
    const fallback = await call("POST", "/process/start", { project: "test-ng", command: "ng serve" });
    assert.equal(fallback.body.process.status, "running");
    const logs = await logsFor(fallback.body.process.id, "fake npx");
    assert.match(logs, /no local ng yet; using npx @angular\/cli@20/);
    assert.match(logs, /Run Install in the Build tab/);
    assert.match(logs, /fake npx --yes --package=@angular\/cli@20 ng serve/);
    await call("POST", "/process/stop", { id: fallback.body.process.id });
  } finally {
    sidecar.kill("SIGKILL");
  }
});
