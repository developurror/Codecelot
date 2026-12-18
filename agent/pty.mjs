// Interactive terminal sessions for the agent sidecar.
//
// Each session is a real shell on a real PTY (agent/pty-helper.py),
// inside this container only: the workspace is the only host folder
// mounted, there is no Docker socket, and the shell starts in the
// project folder with a scrubbed environment. The browser never picks
// the shell, argv, environment, or a folder outside the project.
//
// Output is kept in a capped replay buffer with sequence numbers, so
// the UI can reconnect (tab switch, proxy timeout) and resume where it
// left off instead of losing the session.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const maxTerminalSessions = 4;
export const maxTerminalReplayBytes = 512 * 1024;
export const maxTerminalInputBytes = 64 * 1024;

// clampTerminalSize keeps a client-supplied size inside sane bounds.
// Args: cols, rows. Returns { cols, rows }.
export function clampTerminalSize(cols, rows) {
  const clamp = (value, low, high, fallback) => {
    const number = Math.floor(Number(value));
    return Number.isFinite(number) ? Math.min(high, Math.max(low, number)) : fallback;
  };
  return { cols: clamp(cols, 20, 400, 100), rows: clamp(rows, 5, 200, 30) };
}

// decodeTerminalInput validates one base64 input chunk from the UI.
// Returns a Buffer; throws a plain error on bad or oversized input.
export function decodeTerminalInput(data) {
  if (typeof data !== "string" || data.length > Math.ceil(maxTerminalInputBytes / 3) * 4 + 4) {
    throw new Error("terminal input too large");
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error("terminal input must be base64");
  const buffer = Buffer.from(data, "base64");
  if (buffer.length > maxTerminalInputBytes) throw new Error("terminal input too large");
  return buffer;
}

export class TerminalManager {
  // Options: workspaceRoot, agentHome, projectDirFor(name) -> folder,
  // childEnv() -> scrubbed env, checkpoint(project, reason) optional,
  // pythonBin / shellBin / helperPath overrides for tests.
  constructor(options) {
    this.workspaceRoot = options.workspaceRoot;
    this.agentHome = options.agentHome;
    this.projectDirFor = options.projectDirFor;
    this.childEnv = options.childEnv;
    this.checkpoint = options.checkpoint || null;
    this.pythonBin = options.pythonBin || process.env.CODECELOT_PYTHON_BIN || "python3";
    this.shellBin = options.shellBin || process.env.CODECELOT_SHELL_BIN ||
      (existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh");
    this.helperPath = options.helperPath ||
      fileURLToPath(new URL("./pty-helper.py", import.meta.url));
    this.sessions = new Map();
    this.nextId = 1;
  }

  // sessionView is the JSON shape the UI sees (no process handles).
  sessionView(session) {
    return {
      id: session.id,
      project: session.project,
      dir: session.dir,
      shell: path.basename(session.shell),
      status: session.status,
      exitCode: session.exitCode,
      exitSignal: session.exitSignal,
      cols: session.cols,
      rows: session.rows,
      startedAt: session.startedAt,
      lastSeq: session.seq,
    };
  }

  list(project = "") {
    return [...this.sessions.values()]
      .filter((session) => !project || session.project === project)
      .map((session) => this.sessionView(session));
  }

  session(id) {
    const session = this.sessions.get(Number(id));
    if (!session) throw new Error("terminal session not found");
    return session;
  }

  // start validates the project/folder, checkpoints, then spawns the
  // PTY helper. Args: { project, dir, cols, rows }.
  // Returns { session, checkpoint }.
  async start(body) {
    const project = String(body.project || "");
    const dir = String(body.dir || "");
    if (dir && (dir.startsWith("/") || dir.split("/").includes("..") || /[\0\r\n]/.test(dir))) {
      throw new Error("bad terminal folder");
    }
    const running = [...this.sessions.values()].filter((session) => session.status === "running");
    if (running.length >= maxTerminalSessions) {
      throw new Error(`at most ${maxTerminalSessions} terminal sessions at once; close one first`);
    }
    const root = await realpath(this.projectDirFor(project));
    let cwd;
    try {
      cwd = await realpath(dir ? path.join(root, dir) : root);
      if (!(await stat(cwd)).isDirectory()) throw new Error("not a folder");
    } catch {
      throw new Error(`terminal folder not found: ${dir || "project root"}`);
    }
    if (cwd !== root && !cwd.startsWith(root + path.sep)) {
      throw new Error("terminal folder escapes the project");
    }
    const { cols, rows } = clampTerminalSize(body.cols, body.rows);
    const checkpoint = this.checkpoint
      ? await this.checkpoint(project, "before terminal session")
      : null;

    // History lives on the private agent volume, per project, so arrow
    // keys recall earlier sessions without writing into the project.
    // HOME is a terminal-only folder, not the harness home, so project
    // scripts run here cannot read harness logins.
    const terminalHome = path.join(this.agentHome, "terminal-home");
    const historyDir = path.join(terminalHome, "history");
    await mkdir(historyDir, { recursive: true }).catch(() => {});
    const env = {
      ...this.childEnv(),
      HOME: terminalHome,
      XDG_DATA_HOME: path.join(terminalHome, ".local", "share"),
      XDG_CONFIG_HOME: path.join(terminalHome, ".config"),
      XDG_CACHE_HOME: path.join(terminalHome, ".cache"),
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      SHELL: this.shellBin,
      HISTFILE: path.join(historyDir, `${project}.history`),
    };
    const child = spawn(
      this.pythonBin,
      [this.helperPath, cwd, this.shellBin, String(cols), String(rows)],
      { cwd, env },
    );
    const session = {
      id: this.nextId++,
      project,
      dir,
      shell: this.shellBin,
      status: "running",
      exitCode: null,
      exitSignal: null,
      cols,
      rows,
      startedAt: new Date().toISOString(),
      seq: 0,
      replay: [],
      replayBytes: 0,
      replayTruncated: false,
      subscribers: new Set(),
      child,
      buffer: "",
    };
    this.sessions.set(session.id, session);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      session.buffer += chunk;
      let newline;
      while ((newline = session.buffer.indexOf("\n")) >= 0) {
        const line = session.buffer.slice(0, newline).trim();
        session.buffer = session.buffer.slice(newline + 1);
        if (line) this.handleHelperEvent(session, line);
      }
    });
    child.stderr.on("data", (chunk) => {
      this.record(session, { type: "output", data: Buffer.from(String(chunk)).toString("base64") });
    });
    child.on("error", (error) => {
      this.record(session, {
        type: "output",
        data: Buffer.from(`\r\nterminal failed to start: ${error.message}\r\n`).toString("base64"),
      });
      this.finish(session, null, null);
    });
    child.on("close", () => {
      if (session.status === "running") this.finish(session, session.exitCode, session.exitSignal);
    });
    return { session: this.sessionView(session), checkpoint };
  }

  // handleHelperEvent folds one helper line into the session.
  handleHelperEvent(session, line) {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === "output" && typeof event.data === "string") {
      this.record(session, { type: "output", data: event.data });
    } else if (event.type === "exit") {
      this.finish(session, event.code ?? null, event.signal ?? null);
    }
  }

  // record appends one event to the replay buffer and live subscribers.
  record(session, event) {
    const entry = { seq: ++session.seq, ...event };
    session.replay.push(entry);
    session.replayBytes += entry.data ? entry.data.length : 64;
    while (session.replayBytes > maxTerminalReplayBytes && session.replay.length > 1) {
      const dropped = session.replay.shift();
      session.replayBytes -= dropped.data ? dropped.data.length : 64;
      session.replayTruncated = true;
    }
    for (const send of session.subscribers) send(entry);
    return entry;
  }

  // finish marks a session exited once and tells subscribers.
  finish(session, code, signal) {
    if (session.status !== "running") return;
    session.status = "exited";
    session.exitCode = code;
    session.exitSignal = signal;
    this.record(session, { type: "exit", code, signal, session: this.sessionView(session) });
  }

  // sendToHelper writes one command line to the PTY helper.
  sendToHelper(session, command) {
    if (session.status !== "running") throw new Error("terminal session has exited");
    session.child.stdin.write(JSON.stringify(command) + "\n");
  }

  // input forwards keystrokes/paste (base64) to the shell.
  input(id, data) {
    const session = this.session(id);
    const buffer = decodeTerminalInput(data);
    if (buffer.length === 0) return this.sessionView(session);
    this.sendToHelper(session, { type: "input", data: buffer.toString("base64") });
    return this.sessionView(session);
  }

  // resize sets the PTY window size; the shell gets SIGWINCH.
  resize(id, cols, rows) {
    const session = this.session(id);
    const size = clampTerminalSize(cols, rows);
    session.cols = size.cols;
    session.rows = size.rows;
    if (session.status === "running") {
      this.sendToHelper(session, { type: "resize", ...size });
    }
    return this.sessionView(session);
  }

  // stop ends the shell (SIGHUP, then SIGKILL in the helper) and
  // removes the session. Closing an exited session just removes it.
  stop(id) {
    const session = this.session(id);
    if (session.status === "running") {
      try { this.sendToHelper(session, { type: "stop" }); } catch { /* already gone */ }
      const child = session.child;
      setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 2000).unref();
    }
    this.sessions.delete(session.id);
    return this.sessionView(session);
  }

  // stream replays events after `since`, then sends live ones through
  // send(event) until unsubscribe() is called. A status event first
  // carries the session view and whether replay was trimmed.
  stream(id, since, send) {
    const session = this.session(id);
    send({
      type: "status",
      session: this.sessionView(session),
      replayTruncated: session.replayTruncated,
    });
    for (const entry of session.replay) {
      if (entry.seq > since) send(entry);
    }
    if (session.status !== "running") return () => {};
    session.subscribers.add(send);
    return () => session.subscribers.delete(send);
  }
}
