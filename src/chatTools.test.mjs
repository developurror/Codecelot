import assert from "node:assert/strict";
import test from "node:test";
import {
  agentPerformanceSummary,
  appendLineToParts,
  chatDisplayText,
  checkpointIdOf,
  cleanDraftRequest,
  clearDraftTextParts,
  finalChatParts,
  appendTextToParts,
  appendToolToParts,
  dedupeToolCalls,
  parseChatInline,
  parseChatMarkdown,
  parseChatStreamChunk,
  partsToText,
  segmentsFromText,
  stripDSML,
  summarizeToolCalls,
  toolCallDetail,
  toolCallDiagnostics,
  withChatDisplayText,
} from "./chatTools.ts";

test("status updates for one call id dedupe to the final status", () => {
  const calls = dedupeToolCalls([
    { id: "a", title: "read", status: "pending", locations: ["/workspace/test/main.js"] },
    { id: "a", title: "read", status: "in_progress", locations: ["/workspace/test/main.js"] },
    { id: "a", title: "workspace/test/main.js", status: "completed" },
    { id: "b", title: "read", status: "completed", locations: ["/workspace/test/main.test.js"] },
  ]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].status, "completed");
  assert.equal(summarizeToolCalls(calls), "Tools: read main.js, read main.test.js (2 calls)");
});

test("consecutive tool events group; message text breaks the group", () => {
  let parts = [];
  parts = appendToolToParts(parts, { id: "1", title: "glob", status: "completed" });
  parts = appendToolToParts(parts, { id: "2", title: "read", status: "completed", locations: ["/w/main.js"] });
  parts = appendTextToParts(parts, "Hello there.");
  parts = appendToolToParts(parts, { id: "3", title: "edit", status: "completed", locations: ["/w/main.js"], edited: true });
  assert.deepEqual(parts.map((part) => part.kind), ["tools", "text", "tools"]);
  assert.equal(parts[0].calls.length, 2);
  assert.equal(parts[1].text, "Hello there.");
  assert.equal(summarizeToolCalls(parts[2].calls), "Tools: edited main.js (1 call)");
});

test("message text after tools is its own part, never glued", () => {
  let parts = appendToolToParts([], { id: "1", title: "read", status: "completed" });
  parts = appendTextToParts(parts, "Hello");
  parts = appendTextToParts(parts, " there.");
  assert.equal(parts.length, 2);
  assert.equal(parts[1].text, "Hello there.");
  assert.equal(partsToText(parts), "Tools: read (1 call)\nHello there.");
});

test("status lines append as paragraphs", () => {
  let parts = appendLineToParts([], "Checkpoint saved (copy).");
  parts = appendToolToParts(parts, { id: "1", title: "glob", status: "completed" });
  parts = appendLineToParts(parts, "Unit tests 1/1 passed.");
  assert.deepEqual(parts.map((part) => part.kind), ["text", "tools", "text"]);
});

test("failed calls are flagged in the summary", () => {
  const summary = summarizeToolCalls([
    { id: "1", title: "read", status: "completed", locations: ["/w/a.js"] },
    { id: "2", title: "bash", status: "failed" },
  ]);
  assert.equal(summary, "Tools: read a.js, bash (2 calls) · 1 failed");
});

test("legacy persisted tool lines group and dedupe like live events", () => {
  const text = [
    "Checkpoint saved (copy). Restore it below if needed.",
    "Tool: glob · pending",
    "Tool: read · pending",
    "Tool: glob · in_progress",
    "Tool: read (/workspace/test) · in_progress",
    "Tool: workspace/test · completed",
    "Tool: read (/workspace/test/main.js) · in_progress",
    "Tool: workspace/test/main.js · completed",
    "Tool: read (/workspace/test/main.test.js) · in_progress",
    "Tool: workspace/test/main.test.js · completed",
    "Hello there.",
    "Unit tests 1/1 passed. Rules 0/0 held.",
  ].join("\n");
  const parts = segmentsFromText(text);
  assert.deepEqual(parts.map((part) => part.kind), ["text", "tools", "text"]);
  const calls = parts[1].calls;
  assert.deepEqual(calls.map((call) => call.status), ["in_progress", "completed", "completed", "completed"]);
  assert.equal(
    summarizeToolCalls(calls),
    "Tools: glob, read test, read main.js, read main.test.js (4 calls)",
  );
  assert.match(parts[2].text, /Hello there\./);
});

test("plain text without tool lines stays one text part", () => {
  const parts = segmentsFromText("Just a reply.\nSecond line.");
  assert.deepEqual(parts, [{ kind: "text", text: "Just a reply.\nSecond line." }]);
});

test("Codecelot read tools label by name and touched block, detail kept", () => {
  const calls = [
    {
      id: "call-1", name: "read_block", title: "read_block", status: "completed",
      detail: "loadFeed (function) in main.js lines 1-3",
      blocks: [{ file: "main.js", name: "loadFeed" }], files: ["main.js"],
    },
    {
      id: "call-2", name: "network_errors", title: "network_errors", status: "completed",
      detail: "1 network errors", files: [],
    },
  ];
  assert.equal(
    summarizeToolCalls(calls),
    "Tools: read_block loadFeed, network_errors (2 calls)",
  );
  assert.match(toolCallDetail(calls[0]), /read_block loadFeed · completed — loadFeed \(function\)/);
});

test("write tool events keep checkpoint and summary through merges", () => {
  const calls = dedupeToolCalls([
    { id: 7, name: "edit_block", title: "edit_block", status: "in_progress", blocks: [{ file: "main.js", name: "Cat" }], files: ["main.js"] },
    { id: 7, name: "edit_block", title: "edit_block", status: "completed", edited: true, summary: "Edited Cat in main.js", checkpoint: "2026-12-16T19:00:00Z-copy" },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].checkpoint, "2026-12-16T19:00:00Z-copy");
  assert.equal(calls[0].edited, true);
  assert.match(toolCallDetail(calls[0]), /edit_block Cat · completed — Edited Cat in main\.js/);
});

test("checkpoint id reads from the checkpoint entry or a bare id", () => {
  assert.equal(checkpointIdOf({ title: "edit", checkpoint: { id: "abc-copy" } }), "abc-copy");
  assert.equal(checkpointIdOf({ title: "edit", checkpoint: "abc-copy" }), "abc-copy");
  assert.equal(checkpointIdOf({ title: "read" }), "");
});

test("chat stream chunks split into whole NDJSON events", () => {
  let parsed = parseChatStreamChunk("", '{"type":"delta","text":"Hel');
  assert.deepEqual(parsed.events, []);
  parsed = parseChatStreamChunk(parsed.buffer, 'lo"}\n{"type":"tool","tool":{"title":"read_block","status":"running"}}\nnot json\n{"type":"done","result":{"reply":"Hello"}}');
  assert.deepEqual(parsed.events.map((event) => event.type), ["delta", "tool"]);
  parsed = parseChatStreamChunk(parsed.buffer, "\n");
  assert.deepEqual(parsed.events.map((event) => event.type), ["done"]);
  assert.equal(parsed.buffer, "");
});

test("live running and completed tool events fold by toolCallId", () => {
  let parts = appendToolToParts([], {
    id: "call-1", toolCallId: "call-1", title: "edit_file", name: "edit_file", status: "running",
  });
  parts = appendToolToParts(parts, {
    id: 42, toolCallId: "call-1", title: "edit_file", name: "edit_file",
    status: "completed", files: ["main.js"], edited: true,
  });
  assert.equal(parts.length, 1);
  assert.equal(parts[0].calls.length, 1);
  assert.equal(parts[0].calls[0].status, "completed");
  assert.equal(summarizeToolCalls(parts[0].calls), "Tools: edit_file main.js (1 call)");
});

test("draft bubbles show the friendly request, not the agent template", () => {
  const rulePrompt = 'Draft a new project-wide rule: Add project rule no console.log, check it.. Use file ".codecelot/rules", mode "append", newCode as the plain-language rule text, and a structured "rule" object: {"kind":"static-forbids"}. Fill every field the request implies.';
  assert.equal(
    chatDisplayText({ text: rulePrompt }),
    "Draft a project-wide rule: Add project rule no console.log, check it.",
  );
  const blockRule = 'Draft a new rule for loadFeed: page never below 1. Use file ".codecelot/rules", mode "append", newCode as the plain-language rule text.';
  assert.equal(
    chatDisplayText({ text: blockRule }),
    "Draft a rule for loadFeed: page never below 1",
  );
  const nodePrompt = 'Draft a new code block for main.js: a clamp helper. Propose it as new code appended to that file (mode "append"). newCode is only the new block.';
  assert.equal(
    chatDisplayText({ text: nodePrompt }),
    "Draft a new code block for main.js: a clamp helper",
  );
  const componentPrompt = "Draft a new component for main.js: a card gallery. Component is universal: choose the form the request and project call for.";
  assert.equal(
    chatDisplayText({ text: componentPrompt }),
    "Draft a new component for main.js: a card gallery",
  );
  const testPrompt = 'Draft a new unit test for clamp in main.test.js: bounds hold. Append it (mode "append"); do not replace clamp. Use exactly test("name", () => { ... }).';
  assert.equal(
    chatDisplayText({ text: testPrompt }),
    "Draft a new unit test for clamp in main.test.js: bounds hold",
  );
  // Stored display text wins; plain chat passes through untouched.
  assert.equal(
    chatDisplayText({ text: rulePrompt, displayText: "Draft a project-wide rule: no console.log" }),
    "Draft a project-wide rule: no console.log",
  );
  assert.equal(chatDisplayText({ text: "hello there" }), "hello there");
});

test("spaced DSML variant is stripped from chat and stored display text", () => {
  const spaced =
    'Checking.\n< | DSML | calls> < | DSML | invoke name="read_file"> < | DSML | parameter name="path" string="true">public/app.js</ | DSML | parameter> </ | DSML | invoke> </ | DSML | calls>';
  assert.equal(stripDSML(spaced), "Checking.");
  assert.equal(chatDisplayText({ text: spaced, displayText: spaced }), "Checking.");
});

test("draft requests drop a redundant lead naming the wrong target", () => {
  // Regression: the friendly bubble showed the generated prefix for
  // PostCard.test.ts, then the user's lead again naming PostCard.vue.
  assert.equal(
    cleanDraftRequest(
      "test",
      "Draft a new unit test in client/src/components/PostCard.vue:\ncreate a test for the PostCard component",
    ),
    "create a test for the PostCard component",
  );
  assert.equal(
    cleanDraftRequest("test", "Draft a new unit test for clamp in main.js: bounds hold"),
    "bounds hold",
  );
  assert.equal(
    cleanDraftRequest("node", "Draft a new code block for main.js: a clamp helper"),
    "a clamp helper",
  );
  assert.equal(
    cleanDraftRequest("node", "Draft a new component for main.js: a card gallery"),
    "a card gallery",
  );
  assert.equal(
    cleanDraftRequest("node", "Draft current new node: a card gallery"),
    "a card gallery",
  );
  assert.equal(
    cleanDraftRequest("rule", "Draft a new project-wide rule: no console.log"),
    "no console.log",
  );
  // Ordinary requests pass through untouched.
  assert.equal(cleanDraftRequest("test", "bounds hold for clamp"), "bounds hold for clamp");
  const duplicated =
    "Draft a new unit test in client/src/components/PostCard.test.ts: Draft a new unit test in client/src/components/PostCard.vue: create a test";
  assert.equal(
    chatDisplayText({ text: "full prompt", displayText: duplicated }),
    "Draft a new unit test in client/src/components/PostCard.test.ts: create a test",
  );
  const repaired = withChatDisplayText({ role: "user", text: "full prompt", displayText: duplicated });
  assert.equal(
    repaired.displayText,
    "Draft a new unit test in client/src/components/PostCard.test.ts: create a test",
  );
});

test("persisted legacy entries gain display text beside the full prompt", () => {
  const prompt = 'Draft a new project-wide rule: no console.log. Use file ".codecelot/rules", mode "append", newCode as the plain-language rule text.';
  const entry = withChatDisplayText({ role: "user", text: prompt });
  assert.equal(entry.text, prompt);
  assert.equal(entry.displayText, "Draft a project-wide rule: no console.log");
  // Already-friendly and plain entries are returned unchanged.
  const friendly = { role: "user", text: prompt, displayText: "Draft a project-wide rule: no console.log" };
  assert.equal(withChatDisplayText(friendly), friendly);
  const plain = { role: "user", text: "hello" };
  assert.equal(withChatDisplayText(plain), plain);
});

test("agent performance splits turn tokens evenly across its tool calls", () => {
  const summary = agentPerformanceSummary([
    { usage: { totalTokens: 100 }, parts: [{ kind: "tools", calls: [
      { title: "read_file", name: "read_file", status: "completed" },
      { title: "read_file", name: "read_file", status: "failed" },
      { title: "edit_file", name: "edit_file", status: "completed" },
    ] }] },
    { usage: { totalTokens: 50 }, parts: [{ kind: "text", text: "no tools" }] },
    { parts: [{ kind: "tools", calls: [{ title: "read_file", name: "read_file", status: "completed" }] }] },
  ]);
  assert.equal(summary.calls, 4);
  assert.equal(summary.failed, 1);
  assert.equal(summary.tokens, 150);
  assert.equal(summary.attributedTokens, 100);
  assert.deepEqual(summary.rows, [
    { name: "read_file", total: 3, failed: 1, tokens: 67 },
    { name: "edit_file", total: 1, failed: 0, tokens: 33 },
  ]);
});

test("failed call diagnostics show arguments, duration, repeat attempt", () => {
  assert.deepEqual(toolCallDiagnostics({
    title: "set_plan", status: "failed",
    argsSummary: 'items=["a", … 2 items]', durationMs: 1234, attempt: 2,
  }), [
    'arguments: items=["a", … 2 items]',
    "duration: 1.2s",
    "attempt 2 — identical to an earlier call this turn",
  ]);
  assert.deepEqual(toolCallDiagnostics({ title: "read_file", durationMs: 42, attempt: 1 }), ["duration: 42ms"]);
  assert.deepEqual(toolCallDiagnostics({ title: "read_file" }), []);
  // Diagnostics survive the running -> failed merge.
  const merged = dedupeToolCalls([
    { id: "x", toolCallId: "x", title: "run_command", status: "running" },
    { id: "y", toolCallId: "x", title: "run_command", status: "failed", argsSummary: 'command="npm test"', durationMs: 500, attempt: 3 },
  ]);
  assert.equal(merged[0].argsSummary, 'command="npm test"');
  assert.equal(merged[0].attempt, 3);
});

test("final parts keep tool groups and one final answer only", () => {
  let parts = appendTextToParts([], "Preamble explanation, first draft.");
  parts = appendToolToParts(parts, { id: "1", title: "read_file", status: "completed" });
  parts = appendTextToParts(parts, "Same explanation restated.");
  const final = finalChatParts(parts, "One final answer.");
  assert.deepEqual(final.map((part) => part.kind), ["tools", "text"]);
  assert.equal(final[1].text, "One final answer.");
});

test("gate bounce reset drops draft text, keeps tool groups", () => {
  let parts = appendTextToParts([], "The bug is feeeetch, explained at length.");
  parts = appendToolToParts(parts, { id: "1", title: "propose_change", status: "failed" });
  parts = appendTextToParts(parts, "Restated explanation.");
  const cleared = clearDraftTextParts(parts);
  assert.deepEqual(cleared.map((part) => part.kind), ["tools"]);
});

test("chat markdown: inline code value stays one span, bold renders", () => {
  const blocks = parseChatMarkdown(
    "**Step: change the colour.** Line 12 defines `--success: #81c784;` and line 257 uses it: `.todo-item.done .todo-title { color: var(--success); }`",
  );
  assert.equal(blocks.length, 1);
  const spans = blocks[0].spans;
  assert.equal(spans[0].kind, "bold");
  assert.deepEqual(
    spans.filter((span) => span.kind === "code").map((span) => span.text),
    ["--success: #81c784;", ".todo-item.done .todo-title { color: var(--success); }"],
  );
  // No raw markers survive into text spans.
  assert.ok(!spans.some((span) => span.kind === "text" && /[`*]/.test(span.text)));
});

test("chat markdown: inline triple fence, fenced block, list, unclosed tick", () => {
  const inline = parseChatInline("uses it: ```css .done { color: green; }``` today");
  assert.deepEqual(inline.filter((span) => span.kind === "code").map((span) => span.text), [".done { color: green; }"]);
  const blocks = parseChatMarkdown("Try:\n\n1. Edit line 257\n2. Change `--success`\n\n```css\n.done { color: pink; }\n```\n\nA stray ` tick stays.");
  assert.deepEqual(blocks.map((block) => block.kind), ["paragraph", "list", "code", "paragraph"]);
  assert.equal(blocks[1].ordered, true);
  assert.equal(blocks[2].text, ".done { color: pink; }");
  assert.match(blocks[3].spans[0].text, /stray ` tick/);
});

test("chat markdown: line break after every sentence, code untouched", () => {
  const blocks = parseChatMarkdown(
    "**Step: change the colour.** Line 12 defines `--success: #81c784;` in `public/styles.css`. Use e.g. a light pink. Your turn: save and reload.",
  );
  const kinds = blocks[0].spans.map((span) => span.kind);
  assert.deepEqual(kinds, ["bold", "break", "text", "code", "text", "code", "text", "break", "text", "break", "text"]);
  assert.equal(blocks[0].spans[3].text, "--success: #81c784;");
  // Streaming partial text renders the same way, no break mid-sentence.
  const partial = parseChatMarkdown("First sentence done. Second still stream");
  assert.deepEqual(partial[0].spans.map((span) => span.kind), ["text", "break", "text"]);
});
