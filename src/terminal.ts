// Pure helpers for the interactive terminal panel: session shapes,
// base64 byte coding for the NDJSON stream, size estimation, and
// stream-line parsing. The PTY itself lives in the agent container.

// TerminalSession is the sidecar's view of one shell session.
export type TerminalSession = {
  id: number;
  project: string;
  dir: string;
  shell: string;
  status: "running" | "exited";
  exitCode: number | null;
  exitSignal: number | null;
  cols: number;
  rows: number;
  startedAt: string;
  lastSeq: number;
};

// TerminalEvent is one NDJSON line from the output stream.
export type TerminalEvent = {
  type: "status" | "output" | "exit" | "heartbeat";
  seq?: number;
  data?: string;
  code?: number | null;
  signal?: number | null;
  session?: TerminalSession;
  replayTruncated?: boolean;
};

// encodeTerminalInput turns keystrokes/paste text into base64 bytes.
// Args: text from xterm onData. Returns base64 string.
export function encodeTerminalInput(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

// decodeTerminalOutput turns one base64 output chunk back into bytes
// for xterm write(). Returns an empty array on bad input.
export function decodeTerminalOutput(data: string): Uint8Array {
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return new Uint8Array();
  }
}

// terminalSizeForPixels estimates cols/rows that fit a pixel box.
// Args: widthPx, heightPx, charWidthPx, lineHeightPx.
// Returns { cols, rows } clamped like the sidecar clamps them.
export function terminalSizeForPixels(
  widthPx: number,
  heightPx: number,
  charWidthPx: number,
  lineHeightPx: number,
): { cols: number; rows: number } {
  const cols = Math.floor(widthPx / Math.max(1, charWidthPx));
  const rows = Math.floor(heightPx / Math.max(1, lineHeightPx));
  return {
    cols: Math.min(400, Math.max(20, cols || 20)),
    rows: Math.min(200, Math.max(5, rows || 5)),
  };
}

// parseTerminalStreamChunk splits streamed NDJSON text into complete
// events plus the leftover partial line for the next chunk.
// Args: leftover from last call, new text. Returns { events, leftover }.
export function parseTerminalStreamChunk(
  leftover: string,
  chunk: string,
): { events: TerminalEvent[]; leftover: string } {
  const text = leftover + chunk;
  const lines = text.split("\n");
  const rest = lines.pop() ?? "";
  const events: TerminalEvent[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as TerminalEvent;
      if (parsed && typeof parsed.type === "string") events.push(parsed);
    } catch { /* partial or foreign line: skip, never crash the panel */ }
  }
  return { events, leftover: rest };
}

// terminalSessionLabel names one session tab. Args: session, index.
// Returns a short label like "bash 1" or "bash 2 · exited".
export function terminalSessionLabel(session: TerminalSession, index: number): string {
  const base = `${session.shell || "shell"} ${index + 1}`;
  return session.status === "exited" ? `${base} · exited` : base;
}
