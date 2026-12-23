// Debugger entry points: where a graph run can honestly start. A block
// is a starting point when something outside it calls it: another file,
// a route registration/dispatch (GET /api/todos -> handler), an export,
// or top-level wiring in its own file (refresh(); addEventListener).
// With no external caller, roots nobody in the file calls are the
// candidates. Several candidates means the user picks one; the graph
// never silently forces one static sample through every block.

import type { CodeBlock } from "./blocks.ts";

export interface EntryPoint {
  file: string;
  blockId: string;
  blockName: string;
  label: string; // "GET /api/todos", "exported", "called at top level"
  reason: string;
}

export interface EntryFile {
  path: string;
  text: string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// topLevelText is the file text outside every block: wiring, event
// listeners, and the final refresh() call live there.
function topLevelText(blocks: CodeBlock[], text: string): string {
  const lines = text.split("\n");
  const inside = new Set<number>();
  for (const block of blocks) {
    for (let line = block.startLine; line <= block.endLine; line += 1) inside.add(line);
  }
  return lines.filter((_line, index) => !inside.has(index + 1)).join("\n");
}

export interface RouteRegistration {
  method: string; // as written: "get", "post", "use", ...
  path: string;
  handler: string | null; // last argument's name, null for inline handlers
  index: number; // offset of the registration in the text
}

// splitTopLevelArgs splits a call's argument list on top-level commas,
// respecting nested (), [], {} and strings; comments are blanked out.
function splitTopLevelArgs(text: string): string[] {
  const args: string[] = [];
  const clean = [...text];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
    } else if (char === "/" && (text[index + 1] === "/" || text[index + 1] === "*")) {
      const close = text[index + 1] === "/"
        ? text.indexOf("\n", index)
        : text.indexOf("*/", index + 2);
      const stop = close < 0 ? text.length
        : text[index + 1] === "/" ? close : close + 2;
      for (let at = index; at < stop; at += 1) {
        if (clean[at] !== "\n") clean[at] = " ";
      }
      index = stop - 1;
    } else if (char === "(" || char === "[" || char === "{") {
      depth += 1;
    } else if (char === ")" || char === "]" || char === "}") {
      depth -= 1;
    } else if (char === "," && depth === 0) {
      args.push(clean.slice(start, index).join(""));
      start = index + 1;
    }
  }
  args.push(clean.slice(start).join(""));
  return args;
}

// handlerNameFromArg names the block an argument refers to: a plain
// identifier, the last segment of a member (ctrl.createTodo), or the
// last element of a handler array. Inline arrows/calls name no block.
function handlerNameFromArg(arg: string): string | null {
  const trimmed = arg.trim().replace(/\s+as\s+[\w$.<>[\]]+$/, "").replace(/!$/, "");
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const elements = splitTopLevelArgs(trimmed.slice(1, -1));
    return handlerNameFromArg(elements[elements.length - 1] ?? "");
  }
  return trimmed.match(/^(?:[A-Za-z_$][\w$]*\s*\.\s*)*([A-Za-z_$][\w$]*)$/)?.[1] ?? null;
}

// routeRegistrations finds app.post('/api/todos', auth, createTodo)
// style registrations. The handler is the LAST argument: earlier
// identifier arguments are middleware (auth), not the handler.
export function routeRegistrations(text: string): RouteRegistration[] {
  const registrations: RouteRegistration[] = [];
  for (const match of text.matchAll(
    /\b(?:app|router|server|api)\s*\.\s*(get|post|put|patch|delete|all|use)\s*\(/gi,
  )) {
    const openIndex = match.index + match[0].length - 1;
    // Balanced (...) after the method, strings respected, so an inline
    // arrow body cannot end the argument list early.
    let depth = 0;
    let quote = "";
    let closeIndex = -1;
    for (let index = openIndex; index < text.length; index += 1) {
      const char = text[index];
      if (quote) {
        if (char === "\\") index += 1;
        else if (char === quote) quote = "";
      } else if (char === '"' || char === "'" || char === "`") {
        quote = char;
      } else if (char === "/" && text[index + 1] === "/") {
        while (index < text.length && text[index] !== "\n") index += 1;
      } else if (char === "/" && text[index + 1] === "*") {
        index = text.indexOf("*/", index + 2);
        if (index < 0) break;
        index += 1;
      } else if (char === "(") {
        depth += 1;
      } else if (char === ")") {
        depth -= 1;
        if (depth === 0) { closeIndex = index; break; }
      }
    }
    if (closeIndex < 0) continue;
    const args = splitTopLevelArgs(text.slice(openIndex + 1, closeIndex));
    // Leading string literal is the path (also covers '/api/' + name).
    const path = args[0]?.trim().match(/^["'`]([^"'`]+)["'`]/)?.[1];
    if (!path || args.length < 2) continue;
    registrations.push({
      method: match[1], path, index: match.index,
      handler: handlerNameFromArg(args[args.length - 1]),
    });
  }
  return registrations;
}

// routeLabelsFor finds METHOD /route labels whose handler is this block:
// app.post('/api/todos', createTodo), router.get(...), and hand-written
// dispatch (req.method === 'POST' && pathname === '/api/todos') calling
// the handler in the same branch.
function routeLabelsFor(name: string, texts: string[]): string[] {
  const labels: string[] = [];
  const add = (label: string) => { if (!labels.includes(label)) labels.push(label); };
  const escaped = escapeRegExp(name);
  for (const text of texts) {
    for (const registration of routeRegistrations(text)) {
      if (registration.handler === name) {
        add(`${registration.method.toUpperCase()} ${registration.path}`);
      }
    }
    // Dispatch: method check, then this handler called nearby.
    for (const match of text.matchAll(
      /(?:req(?:uest)?\.method\s*===?\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]|case\s+["'`](GET|POST|PUT|PATCH|DELETE)["'`]\s*:)/g,
    )) {
      const method = match[1] ?? match[2];
      const window = text.slice(match.index, match.index + 600);
      const route = window.match(/(?:pathname|url|path)\s*===?\s*["'`](\/[^"'`]*)["'`]/)?.[1]
        ?? window.match(/["'`](\/api\/[^"'`]*)["'`]/)?.[1];
      if (new RegExp(`\\b${escaped}\\s*\\(`).test(window)) {
        add(route ? `${method} ${route}` : method);
      }
    }
  }
  return labels;
}

// findEntryPoints lists the starting points of one file, external
// callers first. An empty list means no clear starting point at all.
export function findEntryPoints(
  blocks: CodeBlock[],
  files: EntryFile[],
  filePath: string,
): EntryPoint[] {
  const runnable = blocks.filter((block) => block.kind === "function" || block.kind === "class");
  const ownText = files.find((file) => file.path === filePath)?.text
    ?? blocks.map((block) => block.code).join("\n");
  const otherTexts = files.filter((file) => file.path !== filePath).map((file) => file.text);
  const topLevel = topLevelText(blocks, ownText);
  const calledInFile = new Set(blocks.flatMap((block) => block.calls));

  const external: EntryPoint[] = [];
  for (const block of runnable) {
    const labels = routeLabelsFor(block.name, [ownText, ...otherTexts]);
    const escaped = escapeRegExp(block.name);
    const calledOutside = otherTexts.some((text) =>
      new RegExp(`\\b${escaped}\\s*\\(`).test(text)
      || new RegExp(`\\bimport\\b[^;]*\\b${escaped}\\b`).test(text));
    const wiredAtTop = new RegExp(`\\b${escaped}\\s*\\(`).test(topLevel);
    if (labels.length) {
      external.push({
        file: filePath, blockId: block.id, blockName: block.name,
        label: labels.join(", "), reason: `route handler for ${labels.join(", ")}`,
      });
    } else if (calledOutside) {
      external.push({
        file: filePath, blockId: block.id, blockName: block.name,
        label: "called from another file", reason: "external caller in another file",
      });
    } else if (block.exported) {
      external.push({
        file: filePath, blockId: block.id, blockName: block.name,
        label: "exported", reason: "exported for callers outside this file",
      });
    } else if (wiredAtTop) {
      external.push({
        file: filePath, blockId: block.id, blockName: block.name,
        label: "top-level wiring", reason: "called by top-level code or an event listener in this file",
      });
    }
  }
  if (external.length) return external;

  // No external caller: roots nobody in the file calls.
  return runnable
    .filter((block) => !calledInFile.has(block.name))
    .map((block) => ({
      file: filePath, blockId: block.id, blockName: block.name,
      label: "starting point", reason: "nothing in this file calls it",
    }));
}

// reachableBlocks is the entry block plus everything it transitively
// calls or reads, in file order. A graph run from one starting point
// touches only these, never unrelated blocks with forced input.
export function reachableBlocks(entry: CodeBlock, blocks: CodeBlock[]): CodeBlock[] {
  const byName = new Map(blocks.map((block) => [block.name, block]));
  const included = new Set<string>([entry.id]);
  const queue = [entry];
  while (queue.length) {
    const block = queue.shift() as CodeBlock;
    const names = new Set(block.calls);
    for (const candidate of blocks) {
      if (candidate.kind === "data"
        && new RegExp(`\\b${escapeRegExp(candidate.name)}\\b`).test(block.code)) {
        names.add(candidate.name);
      }
    }
    for (const name of names) {
      const target = byName.get(name);
      if (target && !included.has(target.id)) {
        included.add(target.id);
        queue.push(target);
      }
    }
  }
  return blocks.filter((block) => included.has(block.id));
}

// domBlockReason says why a block cannot honestly run in the browser
// probe: it touches the page DOM (document/window/storage, an element
// captured with getElementById, element properties on a free *El name).
// Such blocks are skipped as not probed, never failed on a null element
// the editor page does not have. Live events show their real runs.
export function domBlockReason(block: CodeBlock, fileBlocks: CodeBlock[] = []): string | null {
  const code = block.code;
  if (block.kind === "data"
    && /\bdocument\s*\.\s*(?:getElementById|querySelector|querySelectorAll|createElement|body|head)\b/.test(code)) {
    return "DOM element from the running page";
  }
  if (/\b(?:document|window|localStorage|sessionStorage|navigator)\s*\./.test(code)) {
    return "touches the page DOM";
  }
  const domData = new Set(fileBlocks
    .filter((entry) => entry.kind === "data"
      && /\bdocument\s*\.\s*(?:getElementById|querySelector|querySelectorAll|createElement)\b/.test(entry.code))
    .map((entry) => entry.name));
  for (const name of domData) {
    if (name !== block.name && new RegExp(`\\b${escapeRegExp(name)}\\b`).test(code)) {
      return `uses DOM element ${name} from the running page`;
    }
  }
  // Free element-shaped names: errorEl.textContent, listEl.appendChild.
  for (const match of code.matchAll(/\b([A-Za-z_$][\w$]*(?:El|Element))\s*\.\s*(?:textContent|innerHTML|hidden|value|classList|dataset|appendChild|addEventListener|focus|select|style)\b/g)) {
    const name = match[1];
    if (block.inputs.includes(name)) continue;
    if (new RegExp(`\\b(?:const|let|var)\\s+${escapeRegExp(name)}\\b`).test(code)) continue;
    return `uses DOM element ${name} from the running page`;
  }
  return null;
}
