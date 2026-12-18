// Real PTY integration: shell prompt, colours, resize, Ctrl-C,
// history recall, replay, confinement, and exit, through the manager
// the sidecar uses. Needs python3 (agent image installs it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  TerminalManager, clampTerminalSize, decodeTerminalInput,
} from "./pty.mjs";

const encode = (text) => Buffer.from(text).toString("base64");
const decodeEvents = (events) => events
  .filter((event) => event.type === "output")
  .map((event) => Buffer.from(event.data, "base64").toString("utf8"))
  .join("");

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("size clamp and input validation", () => {
  assert.deepEqual(clampTerminalSize(1000, 1), { cols: 400, rows: 5 });
  assert.deepEqual(clampTerminalSize("wide", undefined), { cols: 100, rows: 30 });
  assert.equal(decodeTerminalInput(encode("ls\n")).toString(), "ls\n");
  assert.throws(() => decodeTerminalInput("not base64!"), /base64/);
  assert.throws(() => decodeTerminalInput(encode("x".repeat(70000))), /too large/);
});

test("interactive shell: prompt, colour, resize, Ctrl-C, history, replay, exit", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-pty-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "demo");
  await mkdir(path.join(project, "client"), { recursive: true });
  let checkpoints = 0;
  const manager = new TerminalManager({
    workspaceRoot: workspace,
    agentHome: path.join(root, "agent-home"),
    projectDirFor: (name) => {
      if (name !== "demo") throw new Error("bad project name");
      return project;
    },
    childEnv: () => ({
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: path.join(root, "agent-home"),
      LANG: "C.UTF-8",
      TERM: "dumb",
    }),
    checkpoint: async () => ({ id: `checkpoint-${++checkpoints}` }),
  });

  await assert.rejects(
    () => manager.start({ project: "demo", dir: "../outside" }),
    /bad terminal folder|escapes/,
  );
  await assert.rejects(
    () => manager.start({ project: "other" }),
    /bad project name/,
  );

  const started = await manager.start({ project: "demo", cols: 80, rows: 24 });
  assert.equal(started.checkpoint.id, "checkpoint-1");
  assert.equal(started.session.status, "running");
  const id = started.session.id;

  const events = [];
  const unsubscribe = manager.stream(id, 0, (event) => events.push(event));
  const output = () => decodeEvents(events);

  manager.input(id, encode("pwd; echo home=$HOME; printf '\\033[31mred\\033[0m\\n'; tty; stty size\n"));
  await waitFor(() => output().includes("24 80"), "initial size");
  assert.ok(output().includes(project), "shell starts in the project folder");
  assert.ok(output().includes("terminal-home"), "terminal HOME is separate from harness home");
  assert.ok(output().includes("\x1b[31mred\x1b[0m"), "ANSI colour passes through");
  assert.match(output(), /\/dev\/(pts|ttys)\//, "shell owns a real tty");

  manager.resize(id, 111, 33);
  manager.input(id, encode("stty size\n"));
  await waitFor(() => output().includes("33 111"), "resized size");

  manager.input(id, encode("sleep 30\n"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  manager.input(id, encode("\x03echo alive-after-ctrl-c\n"));
  await waitFor(() => output().includes("alive-after-ctrl-c"), "Ctrl-C interrupts sleep");

  // Up arrow recalls the last command from shell history.
  manager.input(id, encode("\x1b[A\n"));
  await waitFor(
    () => output().split("alive-after-ctrl-c").length >= 4,
    "history recall reruns the command",
  );

  // Replay from a sequence number returns only newer events, and a
  // fresh subscriber from 0 sees the whole session again.
  const lastSeq = manager.session(id).seq;
  const replayed = [];
  manager.stream(id, lastSeq - 1, (event) => replayed.push(event));
  assert.ok(replayed.every((event) => event.type === "status" || event.seq > lastSeq - 1));
  const full = [];
  const unsubscribeFull = manager.stream(id, 0, (event) => full.push(event));
  assert.ok(decodeEvents(full).includes("alive-after-ctrl-c"));
  unsubscribeFull();

  manager.input(id, encode("exit 7\n"));
  await waitFor(() => manager.session(id).status === "exited", "shell exit");
  assert.equal(manager.session(id).exitCode, 7);
  assert.ok(events.some((event) => event.type === "exit" && event.code === 7));
  assert.throws(() => manager.input(id, encode("ls\n")), /exited/);
  unsubscribe();

  const closed = manager.stop(id);
  assert.equal(closed.id, id);
  assert.equal(manager.list("demo").length, 0);
  assert.throws(() => manager.session(id), /not found/);
});

test("session cap and stop", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "codecelot-pty-"));
  const workspace = path.join(root, "workspace");
  const project = path.join(workspace, "demo");
  await mkdir(project, { recursive: true });
  const manager = new TerminalManager({
    workspaceRoot: workspace,
    agentHome: path.join(root, "agent-home"),
    projectDirFor: () => project,
    childEnv: () => ({ PATH: process.env.PATH || "/usr/bin:/bin", HOME: root }),
  });
  const ids = [];
  for (let index = 0; index < 4; index += 1) {
    ids.push((await manager.start({ project: "demo" })).session.id);
  }
  await assert.rejects(() => manager.start({ project: "demo" }), /at most 4/);
  for (const id of ids) manager.stop(id);
  assert.equal(manager.list().length, 0);
});
