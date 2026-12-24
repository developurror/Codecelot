// Harness chat declutter: consecutive tool events become one collapsible
// group instead of a line per pending/in_progress/completed update.
// A chat entry is a list of parts; message text stays its own part.

export interface ToolCall {
  id?: string | number;
  // The model's own call id. Live running/completed events and the
  // final result share it even when the stored event id differs.
  toolCallId?: string;
  title: string;
  status?: string;
  locations?: string[];
  edited?: boolean;
  // Codecelot tools (direct loop and MCP) name themselves and the
  // blocks/files they touched, so chat can label them and the graph can
  // light up like the user clicked there. Write tools also carry the
  // checkpoint taken before the edit, and propose_change its proposal.
  name?: string;
  detail?: string;
  summary?: string;
  blocks?: { file: string; name: string }[];
  files?: string[];
  checkpoint?: string | { id?: string };
  // Failure diagnostics from the direct loop: redacted compact
  // arguments, wall time, and identical-call attempt number.
  argsSummary?: string;
  durationMs?: number;
  attempt?: number;
  diff?: string;
  proposal?: unknown;
}

export type ChatPart =
  | { kind: "text"; text: string }
  | { kind: "tools"; calls: ToolCall[] };

function basename(path: string): string {
  const clean = path.replace(/\/+$/, "");
  return clean.split("/").pop() || clean;
}

// normalizePath makes "/workspace/test/main.js" and "workspace/test/main.js"
// compare equal; legacy entries have no call id, only titles and locations.
function normalizePath(path: string): string {
  return path.replace(/^\/?workspace\//, "").replace(/^\//, "");
}

function isPathTitle(title: string): boolean {
  return title.includes("/");
}

// toolCallKey identifies one call across its status updates. Prefer the
// ACP toolCallId; fall back to the file it touches, then its title.
export function toolCallKey(call: ToolCall): string {
  if (call.toolCallId) return `call:${call.toolCallId}`;
  if (call.id) return `id:${call.id}`;
  const location = call.locations?.[0];
  if (location) return `loc:${normalizePath(location)}`;
  if (isPathTitle(call.title)) return `loc:${normalizePath(call.title)}`;
  return `title:${call.title}`;
}

// mergeToolCall folds a status update into the call seen so far, keeping
// the readable title ("read") over a later path title, and the last status.
function mergeToolCall(previous: ToolCall, next: ToolCall): ToolCall {
  const locations = [...new Set([...(previous.locations ?? []), ...(next.locations ?? [])])];
  if (isPathTitle(next.title) && !locations.includes(next.title)) locations.push(next.title);
  return {
    id: next.id || previous.id,
    toolCallId: next.toolCallId || previous.toolCallId,
    title: isPathTitle(previous.title) && !isPathTitle(next.title) ? next.title : previous.title,
    status: next.status || previous.status,
    locations,
    edited: previous.edited || next.edited,
    name: next.name || previous.name,
    detail: next.detail || previous.detail,
    summary: next.summary || previous.summary,
    blocks: next.blocks?.length ? next.blocks : previous.blocks,
    files: next.files?.length ? next.files : previous.files,
    checkpoint: next.checkpoint || previous.checkpoint,
    argsSummary: next.argsSummary || previous.argsSummary,
    durationMs: next.durationMs ?? previous.durationMs,
    attempt: next.attempt ?? previous.attempt,
    diff: next.diff || previous.diff,
    proposal: next.proposal ?? previous.proposal,
  };
}

// dedupeToolCalls keeps one entry per call, in first-seen order, with the
// final status each call reached.
export function dedupeToolCalls(calls: ToolCall[]): ToolCall[] {
  const byKey = new Map<string, ToolCall>();
  for (const call of calls) {
    const key = toolCallKey(call);
    const previous = byKey.get(key);
    if (previous) {
      byKey.set(key, mergeToolCall(previous, call));
      continue;
    }
    // Legacy lines: "Tool: read · pending" has no location yet; fold it
    // into the first located call with the same title that follows.
    const titleOnlyKey = `title:${call.title}`;
    const titleOnly = key.startsWith("loc:") ? byKey.get(titleOnlyKey) : undefined;
    if (titleOnly) {
      const merged = mergeToolCall(titleOnly, call);
      const entries = [...byKey.entries()].map(([entryKey, entry]) =>
        entryKey === titleOnlyKey ? [key, merged] as [string, ToolCall] : [entryKey, entry] as [string, ToolCall],
      );
      byKey.clear();
      for (const [entryKey, entry] of entries) byKey.set(entryKey, entry);
      continue;
    }
    byKey.set(key, call);
  }
  return [...byKey.values()];
}

// appendToolToParts adds a tool event to the trailing tool group, or starts
// a new group when message text came between tool runs.
export function appendToolToParts(parts: ChatPart[], call: ToolCall): ChatPart[] {
  const last = parts[parts.length - 1];
  if (last?.kind === "tools") {
    return [...parts.slice(0, -1), { kind: "tools", calls: dedupeToolCalls([...last.calls, call]) }];
  }
  return [...parts, { kind: "tools", calls: [call] }];
}

// appendTextToParts adds streamed message text. Text after a tool group
// starts a fresh part so it never glues onto the last tool line.
export function appendTextToParts(parts: ChatPart[], text: string): ChatPart[] {
  if (!text) return parts;
  const last = parts[parts.length - 1];
  if (last?.kind === "text") {
    return [...parts.slice(0, -1), { kind: "text", text: last.text + text }];
  }
  return [...parts, { kind: "text", text }];
}

// clearDraftTextParts drops streamed draft text, keeping tool
// groups. A gate bounce sends the model back; without this its
// restated answer stacks onto the first draft in one bubble.
export function clearDraftTextParts(parts: ChatPart[]): ChatPart[] {
  return parts.filter((part) => part.kind !== "text");
}

// finalChatParts builds the finished bubble: tool groups plus the
// one final answer. Streamed text from earlier rounds (preambles
// beside tool calls, drafts a gate bounce replaced, completion-check
// notices) is dropped, so the same explanation never stacks two or
// three times in one bubble.
export function finalChatParts(parts: ChatPart[], reply: string): ChatPart[] {
  const tools = parts.filter((part) => part.kind === "tools");
  return reply ? [...tools, { kind: "text", text: reply }] : tools;
}

// appendLineToParts adds one status line (checkpoint, model, error, ...)
// as its own paragraph after whatever came before.
export function appendLineToParts(parts: ChatPart[], line: string): ChatPart[] {
  const last = parts[parts.length - 1];
  if (last?.kind === "text" && last.text) {
    const separator = last.text.endsWith("\n") ? "" : "\n";
    return [...parts.slice(0, -1), { kind: "text", text: last.text + separator + line }];
  }
  return [...parts, { kind: "text", text: line }];
}

// toolCallLabel is the short name shown in the group summary, e.g.
// "read main.js" or "edited main.test.js".
export function toolCallLabel(call: ToolCall): string {
  if (call.name) {
    const target = call.blocks?.[0]?.name || (call.files?.[0] ? basename(call.files[0]) : "");
    return target ? `${call.name} ${target}` : call.name;
  }
  const location = call.locations?.[0];
  if (call.edited) return `edited ${basename(location || call.title)}`;
  if (isPathTitle(call.title)) return basename(call.title);
  if (location && basename(location) !== call.title) return `${call.title} ${basename(location)}`;
  return call.title;
}

const maxSummaryLabels = 4;

// summarizeToolCalls is the one collapsed line, e.g.
// "Tools: read main.js, read main.test.js (6 calls)".
export function summarizeToolCalls(calls: ToolCall[]): string {
  const labels = [...new Set(calls.map(toolCallLabel))];
  const shown = labels.slice(0, maxSummaryLabels).join(", ");
  const more = labels.length > maxSummaryLabels ? ", …" : "";
  const count = calls.length === 1 ? "1 call" : `${calls.length} calls`;
  const failed = calls.filter((call) => call.status === "failed" || call.status === "error").length;
  const failedNote = failed ? ` · ${failed} failed` : "";
  return `Tools: ${shown}${more} (${count})${failedNote}`;
}

// toolCallDetail is one expanded row: label, final status, full locations.
export function toolCallDetail(call: ToolCall): string {
  const status = call.status ? ` · ${call.status}` : "";
  const locations = call.locations?.length ? ` (${call.locations.join(", ")})` : "";
  const detailText = call.detail || call.summary;
  const detail = detailText ? ` — ${detailText}` : "";
  return `${toolCallLabel(call)}${status}${detail}${locations}`;
}

// toolCallDiagnostics is the expandable detail under a failed log
// entry: what was asked, how long it took, and whether it was a
// repeat of an identical earlier call this turn.
export function toolCallDiagnostics(call: ToolCall): string[] {
  const lines: string[] = [];
  if (call.argsSummary) lines.push(`arguments: ${call.argsSummary}`);
  if (call.durationMs !== undefined) {
    lines.push(`duration: ${call.durationMs >= 1000 ? `${(call.durationMs / 1000).toFixed(1)}s` : `${Math.round(call.durationMs)}ms`}`);
  }
  if (call.attempt && call.attempt > 1) {
    lines.push(`attempt ${call.attempt} — identical to an earlier call this turn`);
  }
  return lines;
}

export interface AgentToolPerformanceRow {
  name: string; total: number; failed: number; tokens: number;
}
export interface AgentPerformanceSummary {
  calls: number; failed: number; tokens: number; attributedTokens: number;
  rows: AgentToolPerformanceRow[];
}

// agentPerformanceSummary counts tool outcomes per tool name. Providers
// report tokens per turn, never per tool call, so a turn's tokens split
// evenly across its calls: a labelled estimate for comparing categories,
// not an exact per-tool bill. Turns with tokens but no calls stay
// unattributed (tokens - attributedTokens).
export function agentPerformanceSummary(
  entries: { parts?: ChatPart[]; usage?: { totalTokens: number } }[],
): AgentPerformanceSummary {
  const byTool = new Map<string, AgentToolPerformanceRow>();
  let calls = 0; let failed = 0; let tokens = 0; let attributedTokens = 0;
  for (const entry of entries) {
    const entryCalls = (entry.parts ?? [])
      .filter((part) => part.kind === "tools")
      .flatMap((part) => part.calls);
    const entryTokens = Math.max(0, Math.round(entry.usage?.totalTokens ?? 0));
    tokens += entryTokens;
    if (entryCalls.length) attributedTokens += entryTokens;
    const share = entryCalls.length ? Math.floor(entryTokens / entryCalls.length) : 0;
    let remainder = entryCalls.length ? entryTokens - share * entryCalls.length : 0;
    for (const call of entryCalls) {
      const name = call.name ?? call.title;
      const row = byTool.get(name) ?? { name, total: 0, failed: 0, tokens: 0 };
      row.total++; calls++;
      if (call.status === "failed") { row.failed++; failed++; }
      row.tokens += share + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;
      byTool.set(name, row);
    }
  }
  const rows = [...byTool.values()]
    .sort((a, b) => b.failed - a.failed || b.total - a.total || b.tokens - a.tokens);
  return { calls, failed, tokens, attributedTokens, rows };
}

// partsToText flattens parts for storage/history: message text plus one
// summary line per tool group, never the per-status flood.
export function partsToText(parts: ChatPart[]): string {
  return parts
    .map((part) => (part.kind === "text" ? part.text : summarizeToolCalls(part.calls)))
    .filter(Boolean)
    .join("\n");
}

const legacyToolLine = /^(Tool|Edited): (.+?)(?: \(([^)]*)\))?(?: · (\w+))?$/;

// segmentsFromText rebuilds parts from a persisted entry written before
// structured parts existed: consecutive "Tool: ..." lines group and dedupe
// the same way live events do.
export function segmentsFromText(text: string): ChatPart[] {
  let parts: ChatPart[] = [];
  for (const line of text.split("\n")) {
    const match = legacyToolLine.exec(line.trim());
    if (match) {
      parts = appendToolToParts(parts, {
        title: match[2],
        locations: match[3] ? match[3].split(", ").filter(Boolean) : [],
        status: match[4] || "",
        edited: match[1] === "Edited",
      });
    } else if (line) {
      parts = appendLineToParts(parts, line);
    }
  }
  return parts;
}

// checkpointIdOf reads the checkpoint id off a write tool event. The
// server sends the whole checkpoint entry; older events sent the id.
export function checkpointIdOf(call: ToolCall): string {
  if (!call.checkpoint) return "";
  return typeof call.checkpoint === "string" ? call.checkpoint : call.checkpoint.id ?? "";
}

// ChatDisplayEntry is the part of a chat entry that decides what the
// user bubble shows: text is the full prompt sent to the agent (and
// replayed as history), displayText is the friendly request shown.
export interface ChatDisplayEntry {
  text: string;
  displayText?: string;
}

export type DraftKind = "node" | "test" | "rule";

// cleanDraftRequest removes a redundant generated-style lead from the
// user's draft text. The draft box already names the job and target;
// keeping a lead such as "Draft a new unit test in PostCard.vue:"
// would duplicate the generated prefix and could point at the source
// file instead of its matching test file.
export function cleanDraftRequest(kind: DraftKind, text: string): string {
  const leads: Record<DraftKind, RegExp> = {
    node: /^draft (?:a new component|current new node|a new code block|a new node)(?:\s+for\s+(?:the open file|\S+))?\s*:\s*/i,
    test: /^draft a new unit test(?:\s+for\s+.+?)?(?:\s+in\s+\S+)?\s*:\s*/i,
    rule: /^draft a new (?:project-wide rule|rule(?:\s+for\s+\S+)?)\s*:\s*/i,
  };
  let cleaned = text.trim();
  while (leads[kind].test(cleaned)) {
    cleaned = cleaned.replace(leads[kind], "").trim();
  }
  return cleaned;
}

// cleanDuplicatedDraftDisplay repairs a friendly bubble saved before
// cleanDraftRequest existed: generated prefix first, then the same
// draft lead again inside the request, sometimes with a wrong target.
function cleanDuplicatedDraftDisplay(display: string): string {
  const prefixes: { kind: DraftKind; prefix: RegExp }[] = [
    { kind: "test", prefix: /^(Draft a new unit test(?: for .+?)? in .+?):\s*([\s\S]*)$/ },
    { kind: "node", prefix: /^(Draft a new (?:component|code block) for .+?):\s*([\s\S]*)$/ },
    { kind: "rule", prefix: /^(Draft a (?:new )?(?:project-wide rule|rule for .+?)):\s*([\s\S]*)$/ },
  ];
  for (const { kind, prefix } of prefixes) {
    const match = prefix.exec(display.trim());
    if (!match) continue;
    const request = cleanDraftRequest(kind, match[2]);
    return request ? `${match[1]}: ${request}` : display.trim();
  }
  return display.trim();
}

// legacyDraftDisplay recovers the friendly request from a draft prompt
// saved before displayText existed: the template wrapped the user's
// words in instructions meant for the agent, not for the chat bubble.
function legacyDraftDisplay(text: string): string {
  const drafts: { prefix: RegExp; marker: string | string[]; label: string }[] = [
    {
      prefix: /^Draft a new (project-wide rule|rule for .+?): /,
      marker: '. Use file ".codecelot/rules"',
      label: "Draft a $1",
    },
    {
      prefix: /^Draft a new ((?:component|code block) for .+?): /,
      marker: [". Component is universal:", ". Propose it as new code appended to that file"],
      label: "Draft a new $1",
    },
    {
      prefix: /^Draft a new (unit test(?: for .+?)? in .+?): /,
      marker: '. Append it (mode "append")',
      label: "Draft a new $1",
    },
  ];
  for (const draft of drafts) {
    const prefix = draft.prefix.exec(text);
    if (!prefix) continue;
    const markers = Array.isArray(draft.marker) ? draft.marker : [draft.marker];
    const markerAt = markers
      .map((marker) => text.indexOf(marker, prefix[0].length))
      .filter((at) => at >= 0)
      .sort((a, b) => a - b)[0] ?? -1;
    if (markerAt < 0) continue;
    const request = text.slice(prefix[0].length, markerAt).trim().replace(/\.\.$/, ".");
    if (request) return cleanDuplicatedDraftDisplay(`${draft.label.replace("$1", prefix[1])}: ${request}`);
  }
  return "";
}

// chatDisplayText is what a user bubble shows: the stored friendly
// request, else one recovered from a legacy draft template, else the
// text itself. The full prompt stays in text for the agent/history.
export function stripDSML(text: string): string {
  // Spaced variant included: "< | DSML | calls> ... </ | DSML | calls>".
  return text
    .replace(/<\s*\/?\s*[|｜]\s*DSML[\s\S]*?(?:<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*calls\s*>|$)/g, "")
    .trim();
}
export function chatDisplayText(entry: ChatDisplayEntry): string {
  const display = entry.displayText?.trim();
  // Stored display text can carry leaked DSML from a streamed turn;
  // strip it here too, not only on the raw-text path.
  if (display) return stripDSML(cleanDuplicatedDraftDisplay(display));
  return stripDSML(legacyDraftDisplay(entry.text.trim()) || entry.text);
}

// withChatDisplayText fills displayText in on a persisted entry that
// predates it, so saved history carries the friendly request beside
// the full prompt instead of re-deriving it on every render.
export function withChatDisplayText<T extends ChatDisplayEntry>(entry: T): T {
  const stored = entry.displayText?.trim();
  if (stored) {
    const display = cleanDuplicatedDraftDisplay(stored);
    return display === stored ? entry : { ...entry, displayText: display };
  }
  const display = legacyDraftDisplay(entry.text.trim());
  return display && display !== entry.text ? { ...entry, displayText: display } : entry;
}

// ChatStreamEvent is one NDJSON event from a streaming direct turn:
// delta (live text), tool, attempt (fallback/quota/cooldown skip),
// notice, done (final result), or error.
export interface ChatStreamEvent {
  type: string;
  text?: string;
  tool?: ToolCall;
  attempt?: { model?: string; reason?: string; skipped?: boolean };
  message?: string;
  error?: string;
  result?: unknown;
  [key: string]: unknown;
}

// parseChatStreamChunk splits an NDJSON chunk stream into whole
// events, keeping a partial last line in the returned buffer. Bad
// lines are skipped, never fatal: the final done event decides.
export function parseChatStreamChunk(
  buffer: string,
  chunk: string,
): { events: ChatStreamEvent[]; buffer: string } {
  const events: ChatStreamEvent[] = [];
  let rest = buffer + chunk;
  let newline = rest.indexOf("\n");
  while (newline >= 0) {
    const line = rest.slice(0, newline).trim();
    rest = rest.slice(newline + 1);
    newline = rest.indexOf("\n");
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as ChatStreamEvent;
      if (parsed && typeof parsed.type === "string") events.push(parsed);
    } catch {
      // Partial or foreign line: skip it.
    }
  }
  return { events, buffer: rest };
}

// Chat markdown: agent replies use inline code, bold, lists, and
// fenced blocks. Rendering the raw text left backticks and ** in the
// bubble, splitting sentences around values like `--success: #81c784;`.
// This small parser covers that subset; anything else stays literal
// text, and React escapes every span, so model output cannot inject
// markup. Links render only for http(s) targets.
export type ChatInline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bold"; spans: ChatInline[] }
  | { kind: "italic"; spans: ChatInline[] }
  | { kind: "link"; text: string; href: string }
  | { kind: "break" };

export type ChatBlock =
  | { kind: "paragraph"; spans: ChatInline[] }
  | { kind: "heading"; spans: ChatInline[] }
  | { kind: "list"; ordered: boolean; items: ChatInline[][] }
  | { kind: "code"; text: string; language: string };

// parseChatInline splits one line/paragraph into spans. A code span
// opens with a run of backticks and closes with a run of the same
// length, so ``code`` and inline ```css …``` both stay one span and
// punctuation inside (`;`, `{`, `:`) never splits it.
export function parseChatInline(text: string): ChatInline[] {
  const spans: ChatInline[] = [];
  let plain = "";
  const flush = () => {
    if (plain) spans.push({ kind: "text", text: plain });
    plain = "";
  };
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === "`") {
      let run = 0;
      while (text[index + run] === "`") run++;
      const fence = "`".repeat(run);
      const close = text.indexOf(fence, index + run);
      // A longer closing run still closes: models write ```css … ```
      // inline, and the language word belongs to the code, trimmed.
      if (close > index + run) {
        let code = text.slice(index + run, close);
        if (run >= 3) code = code.replace(/^[a-zA-Z][\w-]*\s+/, "");
        if (code.startsWith(" ") && code.endsWith(" ") && code.trim()) {
          code = code.slice(1, -1);
        }
        flush();
        spans.push({ kind: "code", text: code });
        index = close + run;
        while (text[index] === "`") index++;
        continue;
      }
      plain += fence;
      index += run;
      continue;
    }
    if (char === "*" && text[index + 1] === "*") {
      const close = text.indexOf("**", index + 2);
      if (close > index + 2) {
        flush();
        spans.push({ kind: "bold", spans: parseChatInline(text.slice(index + 2, close)) });
        index = close + 2;
        continue;
      }
    }
    if (char === "*" && text[index + 1] && text[index + 1] !== " ") {
      const close = text.indexOf("*", index + 1);
      if (close > index + 1 && text[close - 1] !== " ") {
        flush();
        spans.push({ kind: "italic", spans: parseChatInline(text.slice(index + 1, close)) });
        index = close + 1;
        continue;
      }
    }
    if (char === "[") {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(text.slice(index));
      if (link) {
        flush();
        spans.push({ kind: "link", text: link[1], href: link[2] });
        index += link[0].length;
        continue;
      }
    }
    plain += char;
    index++;
  }
  flush();
  return spans;
}

// sentenceBreaks puts a line break after every sentence in prose, so
// a long answer reads one sentence per line while streaming and in
// the final bubble. Only text spans split: periods inside code spans
// (file names, selectors, values) never break, and abbreviations
// (e.g., i.e., etc.) and initials keep their sentence together.
const sentenceAbbreviations = new Set(["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "fig", "no"]);
function endsSentence(text: string): boolean {
  const match = /([A-Za-z]+(?:\.[A-Za-z]+)*)?[.!?]["'”’)]?$/.exec(text.trimEnd());
  if (!match) return false;
  const word = (match[1] ?? "").toLowerCase();
  return !sentenceAbbreviations.has(word) && word.length !== 1;
}
export function sentenceBreaks(spans: ChatInline[]): ChatInline[] {
  const out: ChatInline[] = [];
  const flatText = (span: ChatInline): string =>
    span.kind === "text" || span.kind === "code" || span.kind === "link"
      ? span.text
      : span.kind === "break" ? "" : span.spans.map(flatText).join("");
  spans.forEach((span, spanIndex) => {
    const next = spans[spanIndex + 1];
    if (span.kind !== "text") {
      out.push(span);
      // Bold/italic ending a sentence: "**Step.** Everything …"
      if ((span.kind === "bold" || span.kind === "italic") && next?.kind === "text"
        && /^\s+[A-Z0-9"'“‘(]/.test(next.text) && endsSentence(flatText(span))) {
        out.push({ kind: "break" });
      }
      return;
    }
    let rest = out[out.length - 1]?.kind === "break" ? span.text.replace(/^\s+/, "") : span.text;
    let searchFrom = 0;
    for (;;) {
      const match = /[.!?]+["'”’)]?\s+(?=[A-Z0-9"'“‘(])/.exec(rest.slice(searchFrom));
      if (!match) break;
      const at = searchFrom + match.index;
      const before = rest.slice(0, at + match[0].trimEnd().length);
      if (!endsSentence(before)) {
        searchFrom = at + match[0].length;
        continue;
      }
      out.push({ kind: "text", text: before }, { kind: "break" });
      rest = rest.slice(at + match[0].length);
      searchFrom = 0;
    }
    // Sentence ending right before a code/bold span: "…line 12. `x` …"
    if (next && next.kind !== "break" && /[.!?]["'”’)]?\s+$/.test(rest) && endsSentence(rest)) {
      out.push({ kind: "text", text: rest.trimEnd() }, { kind: "break" });
    } else if (rest) {
      out.push({ kind: "text", text: rest });
    }
  });
  return out;
}

// parseChatMarkdown splits a reply into blocks: fenced code, headings,
// lists, and paragraphs (blank-line separated, single newlines kept).
export function parseChatMarkdown(text: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flushParagraph = () => {
    const joined = paragraph.join("\n").trim();
    paragraph = [];
    if (joined) blocks.push({ kind: "paragraph", spans: sentenceBreaks(parseChatInline(joined)) });
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = /^\s*```([\w-]*)\s*$/.exec(line);
    if (fence) {
      flushParagraph();
      const code: string[] = [];
      index++;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index++;
      }
      blocks.push({ kind: "code", text: code.join("\n"), language: fence[1] });
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({ kind: "heading", spans: parseChatInline(heading[1].trim()) });
      continue;
    }
    const item = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushParagraph();
      const ordered = item[1] !== undefined;
      const items: ChatInline[][] = [sentenceBreaks(parseChatInline(item[2]))];
      while (index + 1 < lines.length) {
        const next = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(lines[index + 1]);
        if (!next || (next[1] !== undefined) !== ordered) break;
        index++;
        items.push(sentenceBreaks(parseChatInline(next[2])));
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  return blocks;
}

export function closeStaleRunning<T extends {status?: string}>(calls: T[]): T[] { return calls.map((c) => c.status === "running" ? { ...c, status: "interrupted" } : c); }
