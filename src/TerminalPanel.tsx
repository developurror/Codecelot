// Interactive terminal panel (Console tab). Each session is a real
// shell on a PTY in the agent container; xterm.js renders colours,
// prompts, and full-screen programs here. Sessions keep running when
// the tab or project changes: output replays from the sidecar buffer.
import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  decodeTerminalOutput, encodeTerminalInput, parseTerminalStreamChunk,
  terminalSessionLabel, terminalSizeForPixels, type TerminalSession,
} from "./terminal.ts";

const terminalFontSize = 13;
const terminalLineHeight = 1.2;

// terminalApi is the panel's small JSON client for the terminal routes.
async function terminalApi<T>(target: string, body?: unknown): Promise<T> {
  const response = await fetch(target, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(parsed.error ?? `request failed (${response.status})`);
  return parsed as T;
}

// charWidthPx measures one monospace character at the terminal font.
function charWidthPx(): number {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return terminalFontSize * 0.6;
  context.font = `${terminalFontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  return context.measureText("MMMMMMMMMM").width / 10 || terminalFontSize * 0.6;
}

// TerminalView owns one xterm instance and its output stream.
function TerminalView({ session, active, onStatus }: {
  session: TerminalSession;
  active: boolean;
  onStatus: (session: TerminalSession) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const terminal = new Terminal({
      cursorBlink: true,
      scrollback: 5000,
      fontSize: terminalFontSize,
      lineHeight: terminalLineHeight,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      theme: {
        background: "#0b0e14",
        foreground: "#d6deeb",
        cursor: "#7fd8a4",
        selectionBackground: "#2a3a52",
      },
    });
    terminalRef.current = terminal;
    terminal.open(host);

    // Fit: estimate cols/rows from the box, resize xterm and the PTY.
    let lastSize = { cols: 0, rows: 0 };
    let resizeTimer = 0;
    const fit = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      const size = terminalSizeForPixels(
        rect.width - 8, rect.height - 4,
        charWidthPx(), terminalFontSize * terminalLineHeight,
      );
      if (size.cols === lastSize.cols && size.rows === lastSize.rows) return;
      lastSize = size;
      terminal.resize(size.cols, size.rows);
      void terminalApi("/api/agent/terminal/resize", { id: session.id, ...size })
        .catch(() => { /* session may have exited; stream says so */ });
    };
    fit();
    const observer = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(fit, 80);
    });
    observer.observe(host);

    // Input: batch keystrokes briefly, send in order.
    let inputBuffer = "";
    let inputTimer = 0;
    let inputChain: Promise<unknown> = Promise.resolve();
    const flushInput = () => {
      if (!inputBuffer) return;
      const text = inputBuffer;
      inputBuffer = "";
      // Chunk large pastes under the sidecar input cap, in order.
      for (let index = 0; index < text.length; index += 16000) {
        const data = encodeTerminalInput(text.slice(index, index + 16000));
        inputChain = inputChain
          .then(() => terminalApi("/api/agent/terminal/input", { id: session.id, data }))
          .catch(() => { /* exited session: stream status covers it */ });
      }
    };
    const dataSubscription = terminal.onData((text) => {
      inputBuffer += text;
      window.clearTimeout(inputTimer);
      inputTimer = window.setTimeout(flushInput, 10);
    });

    // Output stream with reconnect: resume from the last sequence
    // number so a proxy timeout or tab switch loses nothing.
    const abort = new AbortController();
    let lastSeq = 0;
    let exited = false;
    const connect = async () => {
      while (!abort.signal.aborted && !exited) {
        try {
          const response = await fetch(
            `/api/agent/terminal/stream?id=${session.id}&since=${lastSeq}`,
            { signal: abort.signal },
          );
          if (!response.ok || !response.body) throw new Error("stream failed");
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let leftover = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const parsed = parseTerminalStreamChunk(leftover, decoder.decode(value, { stream: true }));
            leftover = parsed.leftover;
            for (const event of parsed.events) {
              if (event.seq) lastSeq = Math.max(lastSeq, event.seq);
              if (event.type === "output" && event.data) {
                terminal.write(decodeTerminalOutput(event.data));
              } else if (event.type === "status" && event.session) {
                statusRef.current(event.session);
                if (event.replayTruncated && lastSeq === 0) {
                  terminal.write("\r\n[earlier output trimmed]\r\n");
                }
              } else if (event.type === "exit") {
                exited = true;
                if (event.session) statusRef.current(event.session);
                const label = event.signal
                  ? `signal ${event.signal}` : `exit code ${event.code ?? "?"}`;
                terminal.write(`\r\n[session ended: ${label}]\r\n`);
              }
            }
          }
        } catch {
          if (abort.signal.aborted) return;
        }
        if (!exited && !abort.signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
    };
    void connect();
    if (activeRef.current) terminal.focus();

    return () => {
      abort.abort();
      observer.disconnect();
      window.clearTimeout(resizeTimer);
      window.clearTimeout(inputTimer);
      dataSubscription.dispose();
      terminal.dispose();
      terminalRef.current = null;
    };
    // One xterm per session id; project/tab changes unmount the view
    // but the shell keeps running in the agent container.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  useEffect(() => {
    if (active) terminalRef.current?.focus();
  }, [active]);

  return (
    <div
      ref={hostRef}
      className="terminalHost"
      style={{ display: active ? "block" : "none" }}
      aria-label={`Terminal session ${session.id}`}
    />
  );
}

// TerminalPanel lists/starts/closes sessions for the open project.
// Props: project name ("" when none), onSessionChange refreshes the
// file tree/checkpoints after a session starts or ends.
export function TerminalPanel({ project, onSessionChange }: {
  project: string;
  onSessionChange: () => void;
}) {
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [activeId, setActiveId] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changeRef = useRef(onSessionChange);
  changeRef.current = onSessionChange;

  const refresh = useCallback(async () => {
    if (!project) {
      setSessions([]);
      return;
    }
    try {
      const result = await terminalApi<{ sessions: TerminalSession[] }>(
        `/api/agent/terminal?project=${encodeURIComponent(project)}`,
      );
      setSessions(result.sessions);
      setActiveId((current) =>
        result.sessions.some((session) => session.id === current)
          ? current
          : result.sessions[result.sessions.length - 1]?.id ?? 0);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "terminal unavailable");
    }
  }, [project]);

  useEffect(() => { void refresh(); }, [refresh]);

  const start = async () => {
    if (!project || busy) return;
    setBusy(true);
    try {
      const result = await terminalApi<{ session: TerminalSession }>(
        "/api/agent/terminal/start", { project, cols: 100, rows: 30 },
      );
      setSessions((previous) => [...previous, result.session]);
      setActiveId(result.session.id);
      setError("");
      changeRef.current();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "could not start terminal");
    } finally {
      setBusy(false);
    }
  };

  const close = async (id: number) => {
    try {
      await terminalApi("/api/agent/terminal/stop", { id });
    } catch { /* already gone */ }
    setSessions((previous) => {
      const next = previous.filter((session) => session.id !== id);
      if (activeId === id) setActiveId(next[next.length - 1]?.id ?? 0);
      return next;
    });
    changeRef.current();
  };

  const updateStatus = useCallback((updated: TerminalSession) => {
    setSessions((previous) => previous.map((session) =>
      session.id === updated.id ? { ...session, ...updated } : session));
  }, []);

  return (
    <div className="terminalBox">
      <div className="terminalHeader">
        <span>
          Terminal{" "}
          <span
            className="lightbulb"
            title="Real shell in the agent container, project folder. Checkpoint first. Ctrl-C, arrows, colours, and resize work."
          >
            <i className="fa-solid fa-lightbulb" aria-hidden="true" />
          </span>
        </span>
        <button
          type="button"
          className="iconButton"
          title="New terminal session"
          disabled={busy || !project}
          onClick={() => void start()}
        >
          {busy ? <span className="spinner" /> : <i className="fa-solid fa-plus" aria-hidden="true" />}
          {" "}New
        </button>
      </div>
      {sessions.length > 0 ? (
        <div className="terminalTabs" role="tablist" aria-label="Terminal sessions">
          {sessions.map((session, index) => (
            <span
              key={session.id}
              className={session.id === activeId ? "terminalTab active" : "terminalTab"}
            >
              <button
                type="button"
                role="tab"
                aria-selected={session.id === activeId}
                title={session.status === "running" ? "Running" : "Exited"}
                onClick={() => setActiveId(session.id)}
              >
                <span className={session.status === "running" ? "terminalDot running" : "terminalDot"} />
                {terminalSessionLabel(session, index)}
              </button>
              <button
                type="button"
                className="terminalTabClose"
                title="Close session"
                aria-label={`Close ${terminalSessionLabel(session, index)}`}
                onClick={() => void close(session.id)}
              >
                <i className="fa-solid fa-xmark" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {error ? <p className="panelText terminalError">{error}</p> : null}
      {sessions.length === 0 && !error ? <p className="panelText">No terminal session.</p> : null}
      {sessions.map((session) => (
        <TerminalView
          key={session.id}
          session={session}
          active={session.id === activeId}
          onStatus={updateStatus}
        />
      ))}
    </div>
  );
}
