// External caller nodes: who calls a starting point from outside it.
// Luna-style circles in the graph, distinct from internal boxes: a
// route (GET /api/todos), a caller block in another file, top-level
// wiring / an event listener in the same file, or "outside the
// project" for an export nobody here calls yet. Each carries the data
// it sends in (call arguments / route) and what it does with the
// result coming back, read from the call site, never invented.

import { parseBlocks, type CodeBlock } from "./blocks.ts";
import { findEntryPoints, type EntryFile, type EntryPoint } from "./entryPoints.ts";

export type ExternalCallerKind = "route" | "file" | "top-level" | "event" | "outside";

export interface ExternalCaller {
  id: string;
  entryBlockId: string;
  entryBlockName: string;
  entryLabel: string;
  kind: ExternalCallerKind;
  // Circle label: "GET /api/todos", "main.js · boot", "submit listener".
  label: string;
  callerName: string; // enclosing block, or "" for wiring/routes
  callerFile: string;
  callerLine: number; // 1-based call/registration line, 0 when outside
  callText: string; // the call site line, trimmed
  incoming: string; // data sent into the entry block
  outgoing: string; // what happens to the result coming back
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clip = (text: string, max = 160) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

// callArguments reads the balanced (...) after a call at `index`
// (index of the opening paren), so incoming data is the real text.
function callArguments(text: string, openIndex: number): string {
  let depth = 0;
  for (let index = openIndex; index < text.length && index < openIndex + 600; index += 1) {
    const char = text[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, index).trim();
    }
  }
  return text.slice(openIndex + 1, openIndex + 200).trim();
}

// outgoingFor reads what the call site does with the result: returned,
// stored in a variable, sent as a response, or not captured.
function outgoingFor(lineBefore: string, entryName: string): string {
  const before = lineBefore.trim();
  if (/\breturn\s+(?:await\s*)?$/.test(before)) return `returns ${entryName}() result to its own caller`;
  const stored = before.match(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s*)?$/);
  if (stored) return `result stored in ${stored[1]}`;
  const assigned = before.match(/([A-Za-z_$][\w$.]*)\s*=\s*(?:await\s*)?$/);
  if (assigned) return `result assigned to ${assigned[1]}`;
  if (/\b(?:res|response)\s*\.\s*(?:json|send|end)\s*\(\s*(?:await\s*)?$/.test(before)) {
    return "result sent back as the HTTP response";
  }
  return "return value not captured at this call site";
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function enclosingBlock(blocks: CodeBlock[], line: number): CodeBlock | null {
  return blocks
    .filter((block) => line >= block.startLine && line <= block.endLine)
    .sort((left, right) => (left.endLine - left.startLine) - (right.endLine - right.startLine))[0]
    ?? null;
}

// findExternalCallers lists the outside callers of every starting
// point of one file. Internal callers (another block in the same
// file) are already wires, so they never become circles.
export function findExternalCallers(
  blocks: CodeBlock[],
  files: EntryFile[],
  filePath: string,
  entries: EntryPoint[] = findEntryPoints(blocks, files, filePath),
): ExternalCaller[] {
  const callers: ExternalCaller[] = [];
  const seen = new Set<string>();
  const seenIds = new Set<string>();
  const add = (caller: ExternalCaller) => {
    const key = `${caller.entryBlockId}|${caller.kind}|${caller.callerFile}|${caller.callerLine}|${caller.label}`;
    if (seen.has(key)) return;
    seen.add(key);
    // Ids must be unique per file + label: PATCH and PUT branches on
    // one dispatch line otherwise share an id, and duplicate React
    // keys made circles duplicate and stick across file switches.
    let id = `${filePath}::${caller.id}::${caller.label}`;
    for (let suffix = 2; seenIds.has(id); suffix += 1) id = `${filePath}::${caller.id}::${caller.label}#${suffix}`;
    seenIds.add(id);
    callers.push({ ...caller, id });
  };
  const parsedByFile = new Map(files.map((file) => [file.path, parseBlocks(file.text, file.path)]));

  for (const entry of entries) {
    const name = entry.blockName;
    const escaped = escapeRegExp(name);
    let found = 0;

    for (const file of files) {
      const fileBlocks = file.path === filePath ? blocks : parsedByFile.get(file.path) ?? [];
      // Route registration naming this handler: app.post('/x', handler).
      for (const match of file.text.matchAll(
        /\b(?:app|router|server|api)\s*\.\s*(get|post|put|patch|delete|all|use)\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*(?:async\s*)?\(?[^)]*?\)?\s*(?:=>|,)?\s*([A-Za-z_$][\w$]*)?/gi,
      )) {
        if (match[3] !== name) continue;
        const line = lineOf(file.text, match.index);
        const label = `${match[1].toUpperCase()} ${match[2]}`;
        add({
          id: `${entry.blockId}::route::${file.path}:${line}`,
          entryBlockId: entry.blockId, entryBlockName: name, entryLabel: entry.label,
          kind: "route", label, callerName: "", callerFile: file.path, callerLine: line,
          callText: clip(file.text.split("\n")[line - 1]?.trim() ?? label),
          incoming: `${label} request (req, res)`,
          outgoing: "handler writes the HTTP response (res)",
        });
        found += 1;
      }
      // Hand-written dispatch: req.method === 'POST' … handler(…).
      for (const match of file.text.matchAll(
        /(?:req(?:uest)?\.method\s*===?\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]|case\s+["'`](GET|POST|PUT|PATCH|DELETE)["'`]\s*:)/g,
      )) {
        const window = file.text.slice(match.index, match.index + 600);
        if (!new RegExp(`\\b${escaped}\\s*\\(`).test(window)) continue;
        const route = window.match(/(?:pathname|url|path)\s*===?\s*["'`](\/[^"'`]*)["'`]/)?.[1]
          ?? window.match(/["'`](\/api\/[^"'`]*)["'`]/)?.[1];
        const label = route ? `${match[1] ?? match[2]} ${route}` : (match[1] ?? match[2]);
        const line = lineOf(file.text, match.index);
        add({
          id: `${entry.blockId}::route::${file.path}:${line}`,
          entryBlockId: entry.blockId, entryBlockName: name, entryLabel: entry.label,
          kind: "route", label, callerName: "", callerFile: file.path, callerLine: line,
          callText: clip(file.text.split("\n")[line - 1]?.trim() ?? label),
          incoming: `${label} request (req, res)`,
          outgoing: "handler writes the HTTP response (res)",
        });
        found += 1;
      }
      // Plain call sites.
      for (const match of file.text.matchAll(new RegExp(`\\b${escaped}\\s*\\(`, "g"))) {
        const line = lineOf(file.text, match.index);
        const lineText = file.text.split("\n")[line - 1] ?? "";
        // The declaration itself is not a caller.
        if (new RegExp(`\\b(?:function|class)\\s+${escaped}\\b`).test(lineText)) continue;
        const enclosing = enclosingBlock(fileBlocks, line);
        const sameFile = file.path === filePath;
        if (sameFile && enclosing && enclosing.id !== entry.blockId) continue; // internal wire
        if (enclosing && enclosing.name === name && sameFile) continue; // recursion
        const args = callArguments(file.text, match.index + match[0].length - 1);
        const before = lineText.slice(0, Math.max(0, lineText.indexOf(name)));
        const lookback = file.text.slice(Math.max(0, match.index - 400), match.index);
        const listenerAt = lookback.lastIndexOf("addEventListener");
        const insideListener = listenerAt >= 0 && !lookback.slice(listenerAt).includes("});");
        const eventMatch = lineText.match(/addEventListener\s*\(\s*["'`]([^"'`]+)["'`]/)
          ?? (insideListener
            ? lookback.slice(listenerAt).match(/addEventListener\s*\(\s*["'`]([^"'`]+)["'`]/)
            : null);
        const kind: ExternalCallerKind = !sameFile ? "file" : eventMatch ? "event" : "top-level";
        add({
          id: `${entry.blockId}::${kind}::${file.path}:${line}`,
          entryBlockId: entry.blockId, entryBlockName: name, entryLabel: entry.label,
          kind,
          label: kind === "event"
            ? `${eventMatch?.[1]} listener`
            : kind === "file"
              ? `${file.path.split("/").pop()}${enclosing ? ` · ${enclosing.name}` : ""}`
              : "top-level wiring",
          callerName: enclosing?.name ?? "",
          callerFile: file.path, callerLine: line,
          callText: clip(lineText.trim()),
          incoming: args ? clip(args) : "no arguments",
          outgoing: outgoingFor(before, name),
        });
        found += 1;
      }
      // Passed by reference: addEventListener('click', handler).
      for (const match of file.text.matchAll(
        new RegExp(`addEventListener\\s*\\(\\s*["'\`]([^"'\`]+)["'\`]\\s*,\\s*${escaped}\\b`, "g"),
      )) {
        const line = lineOf(file.text, match.index);
        add({
          id: `${entry.blockId}::event::${file.path}:${line}`,
          entryBlockId: entry.blockId, entryBlockName: name, entryLabel: entry.label,
          kind: "event", label: `${match[1]} listener`, callerName: "",
          callerFile: file.path, callerLine: line,
          callText: clip(file.text.split("\n")[line - 1]?.trim() ?? ""),
          incoming: `${match[1]} event object`,
          outgoing: "return value not captured (event handler)",
        });
        found += 1;
      }
    }

    if (found === 0) {
      add({
        id: `${entry.blockId}::outside`,
        entryBlockId: entry.blockId, entryBlockName: name, entryLabel: entry.label,
        kind: "outside", label: "outside the project", callerName: "",
        callerFile: "", callerLine: 0, callText: "",
        incoming: `arguments a caller outside this project passes to ${name}()`,
        outgoing: `whatever ${name}() returns goes back outside the project`,
      });
    }
  }
  return callers.slice(0, 40);
}

// externalCallerActive: a circle lights with its entry block — a live
// hit on the entry, or a manual run result for it. Error wins.
export function externalCallerState(
  caller: ExternalCaller,
  liveHit: { ok: boolean } | undefined,
  runResult: { ok: boolean; skipped?: string } | undefined,
): "idle" | "live" | "error" | "ran" {
  if (liveHit) return liveHit.ok ? "live" : "error";
  if (runResult) return runResult.ok ? "ran" : "error";
  return "idle";
}

// Direction: a real caller (route, other file, wiring, listener)
// sends data INTO this file, so its circle sits in the incoming band
// above the file's nodes. An "outside the project" circle is where
// an export's result goes OUT to a consumer nobody here calls, so it
// sits in the outgoing band below.
export type ExternalCallerDirection = "incoming" | "outgoing";
export function externalCallerDirection(caller: ExternalCaller): ExternalCallerDirection {
  return caller.kind === "outside" ? "outgoing" : "incoming";
}

// Stable layout key for a dragged circle: entry + kind + label +
// caller file, no line numbers, so editing code above the call site
// does not lose the user's placement.
export function externalCallerLayoutKey(caller: ExternalCaller): string {
  // Incoming text separates same-label callers (two submit listeners
  // into api with different paths) so one drag cannot stack them.
  return `external:${caller.entryBlockName}:${caller.kind}:${caller.label}:${caller.callerFile}:${clip(caller.incoming ?? "", 60)}`;
}

// endpointTargetForCaller: a client call like
// api('/api/todos', { method: 'POST' }) crosses to the server
// handler for that endpoint. Jump should land on that handler
// method, not the await api(...) line in the client.
export function endpointTargetForCaller(
  caller: Pick<ExternalCaller, "incoming" | "callText" | "callerFile">,
  files: EntryFile[],
): { file: string; line: number; blockName: string; label: string } | null {
  const text = `${caller.incoming} ${caller.callText}`;
  const path = text.match(/["'`](\/[^"'`\s]*)["'`]/)?.[1]?.replace(/\$\{[^}]*\}/g, ":param");
  if (!path || !path.startsWith("/api")) return null;
  const method = (text.match(/method\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]/i)?.[1]
    ?? "GET").toUpperCase();
  const basePath = path.split("/:")[0];
  for (const file of files) {
    if (file.path === caller.callerFile) continue;
    const blocks = parseBlocks(file.text, file.path);
    // Registration: app.post('/api/todos', handler)
    for (const match of file.text.matchAll(
      /\b(?:app|router|server|api)\s*\.\s*(get|post|put|patch|delete|all)\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*(?:async\s*)?\(?[^)]*?\)?\s*(?:=>|,)?\s*([A-Za-z_$][\w$]*)?/gi,
    )) {
      if (match[1].toUpperCase() !== method && match[1].toLowerCase() !== "all") continue;
      if (match[2] !== path && match[2] !== basePath && !path.startsWith(`${match[2]}/`)) continue;
      const line = lineOf(file.text, match.index);
      return { file: file.path, line, blockName: match[3] ?? enclosingBlock(blocks, line)?.name ?? "", label: `${method} ${path}` };
    }
    // Hand-written dispatch: req.method === 'POST' near pathname check.
    for (const match of file.text.matchAll(
      /(?:req(?:uest)?\.method\s*===?\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]|case\s+["'`](GET|POST|PUT|PATCH|DELETE)["'`]\s*:)/g,
    )) {
      if ((match[1] ?? match[2]) !== method) continue;
      const around = file.text.slice(Math.max(0, match.index - 500), match.index + 700);
      if (!around.includes(basePath)) continue;
      const line = lineOf(file.text, match.index);
      return { file: file.path, line, blockName: enclosingBlock(blocks, line)?.name ?? "", label: `${method} ${path}` };
    }
    // Regex route + method branch: /^\/api\/todos\/.../ then PATCH.
    if (file.text.includes(basePath.replaceAll("/", "\\/")) || file.text.includes(basePath)) {
      for (const match of file.text.matchAll(
        new RegExp(`req(?:uest)?\\.method\\s*===?\\s*["'\`]${method}["'\`]`, "g"),
      )) {
        const line = lineOf(file.text, match.index);
        const name = enclosingBlock(blocks, line)?.name ?? "";
        if (name) return { file: file.path, line, blockName: name, label: `${method} ${path}` };
      }
    }
  }
  return null;
}

export interface ExternalCallerLayout {
  x: number;
  y: number;
  direction: ExternalCallerDirection;
}

// layoutExternalCallers places circles in two orderly bands: incoming
// in rows above the topmost block, outgoing in rows below the
// bottommost block, each row sorted left-to-right by its entry box so
// wires mostly drop straight down/up. Saved (dragged) positions win.
export function layoutExternalCallers(
  callers: ExternalCaller[],
  blockPositions: Record<string, { x: number; y: number }>,
  saved: Record<string, { x: number; y: number }> = {},
): Record<string, ExternalCallerLayout> {
  const points = Object.values(blockPositions);
  const minX = points.length ? Math.min(...points.map((point) => point.x)) : 40;
  const minY = points.length ? Math.min(...points.map((point) => point.y)) : 40;
  const maxY = points.length ? Math.max(...points.map((point) => point.y)) : 40;
  const blockHeight = 280;
  const circleWidth = 185;
  const slotWidth = 215;
  const rowHeight = 185;
  const columns = Math.max(1, Math.floor(((points.length
    ? Math.max(...points.map((point) => point.x)) + 300 - minX
    : slotWidth)) / slotWidth));
  const layout: Record<string, ExternalCallerLayout> = {};
  for (const direction of ["incoming", "outgoing"] as const) {
    const band = callers
      .filter((caller) => externalCallerDirection(caller) === direction)
      .sort((left, right) =>
        (blockPositions[left.entryBlockId]?.x ?? 0) - (blockPositions[right.entryBlockId]?.x ?? 0)
        || left.entryBlockName.localeCompare(right.entryBlockName)
        || left.label.localeCompare(right.label));
    band.forEach((caller, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      // Strict slot grid: centring over entries let neighbouring
      // circles overlap, burying some under others (unselectable).
      const x = minX + column * slotWidth + (slotWidth - circleWidth) / 2;
      const y = direction === "incoming"
        ? minY - 190 - row * rowHeight
        : maxY + blockHeight + 60 + row * rowHeight;
      const kept = saved[externalCallerLayoutKey(caller)];
      layout[caller.id] = kept
        ? { x: kept.x, y: kept.y, direction }
        : { x: Math.round(x), y: Math.round(y), direction };
    });
  }
  return layout;
}

// callerTargetBlock: the block a Jump to caller should land on —
// the named caller block when known, else the smallest block
// enclosing the call line. Null for top-level wiring / listeners
// (no caller method exists; jump lands on the wiring line itself).
export function callerTargetBlock(
  blocks: CodeBlock[],
  caller: Pick<ExternalCaller, "callerName" | "callerLine">,
): CodeBlock | null {
  if (caller.callerName) {
    const named = blocks.find((block) => block.name === caller.callerName);
    if (named) return named;
  }
  if (!caller.callerLine) return null;
  return enclosingBlock(blocks, caller.callerLine);
}
