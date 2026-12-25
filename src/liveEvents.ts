// Live graph lighting: requests through the agent preview proxy (and
// request lines parsed from process logs) mapped back to code blocks, so
// poking the running app flashes the boxes that served it. Pure helpers:
// events and parsed files in, matches out. Heuristic by design — a module
// path names its file exactly, an API path is matched against route
// registrations and handler names, and anything unsure matches nothing
// rather than lighting the wrong box.

import { parseBlocks, type CodeBlock } from "./blocks.ts";
import { findTypeMismatches } from "./editor.ts";
import { htmlBodySummary, isHtmlBody } from "./displayValue.ts";
import { isGeneratedPath } from "./generatedPaths.ts";

export interface LiveRequestEvent {
  id: number;
  // Revision within one sidecar boot. A proxy event first seen without a
  // body gets a new revision when the browser report merges the body in,
  // so the next poll (since=<last revision>) actually receives it.
  rev?: number;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  at: string;
  port: number;
  source: "preview" | "log" | "browser";
  // Captured JSON bodies, only when the user opted in (Settings) and the
  // preview interceptor saw them. Bounded by the sidecar; memory only.
  requestBody?: unknown;
  responseBody?: unknown;
  bodyTruncated?: boolean;
  // Network-inspector detail, captured with the same opt-in as bodies.
  // Header values for cookie/auth/api-key style names arrive redacted.
  query?: string;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestSize?: number;
  responseSize?: number;
  requestBodyMalformed?: boolean;
  responseBodyMalformed?: boolean;
  // Runtime errors reported by the preview interceptor (window error,
  // unhandled rejection, Vue unhandled-error warn). kind absent means a
  // plain request event; runtime events carry message/stack/source line
  // instead of a meaningful method/status.
  kind?: "request" | "runtime" | "interaction";
  // Preview interaction (click/submit/change) reported by the
  // interceptor, so client-side handlers light the graph even when
  // no network request follows. Text is the clicked element's label,
  // never an input value.
  interactionType?: string;
  targetTag?: string;
  targetText?: string;
  targetHref?: string;
  runtimeKind?: string; // "error" | "unhandledrejection" | "vue-warn"
  message?: string;
  stack?: string;
  sourceFile?: string; // raw filename/URL the browser reported
  line?: number; // 1-based source line, 0/absent when unknown
  column?: number;
}

// isRuntimeEvent separates browser runtime errors from requests.
export function isRuntimeEvent(event: LiveRequestEvent): boolean {
  return event.kind === "runtime";
}

export function isInteractionEvent(event: LiveRequestEvent): boolean {
  return event.kind === "interaction";
}

export interface LiveFile {
  file: string;
  text: string;
  blocks: CodeBlock[];
}

// isLiveSourcePath picks files worth matching live traffic against.
// Wider than the runner's runnable set (.js/.mjs/.cjs): a Vue/TS app's
// blocks live in .vue/.ts files, and matching only runnable JS left
// Palette with zero candidates. Build output stays out.
export function isLiveSourcePath(path: string): boolean {
  if (!/\.(?:js|jsx|ts|tsx|mjs|cjs|vue|svelte|html?)$/i.test(path)) return false;
  if (/\.min\.(?:js|mjs|cjs)$/i.test(path)) return false;
  return !isGeneratedPath(path);
}

// buildLiveFiles turns App-shaped project files ({ path, text }) into
// matcher input, overlaying the open file's current text/blocks so the
// file on screen is always considered even before a reload lands.
export function buildLiveFiles(
  files: { path: string; text: string }[],
  current?: { path: string; text: string; blocks: CodeBlock[] } | null,
): LiveFile[] {
  const byPath = new Map<string, LiveFile>();
  for (const file of files) {
    if (!isLiveSourcePath(file.path)) continue;
    byPath.set(file.path, {
      file: file.path,
      text: file.text,
      blocks: parseBlocks(file.text, file.path),
    });
  }
  if (current?.path && isLiveSourcePath(current.path)) {
    byPath.set(current.path, {
      file: current.path,
      text: current.text,
      blocks: current.blocks,
    });
  }
  return [...byPath.values()];
}

export interface LiveMatch {
  file: string;
  blockId: string; // "" when the file matched but has no parsed blocks
  blockName: string;
  reason: string;
  line?: number; // exact call/dispatch line when the matcher found one
}

// Extensions that are never a code block: assets, fonts, sourcemaps.
const staticPattern = /\.(?:css|scss|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|map|txt|xml|json|wasm|mp4|webm|mp3|wav)$/i;
const modulePattern = /\.(?:vue|svelte|tsx?|jsx?|mjs|cjs)$/i;

// cleanPath drops the query/hash and decodes escapes, keeping one slash.
export function cleanPath(raw: string): string {
  let path = String(raw || "/").split(/[?#]/)[0];
  try { path = decodeURIComponent(path); } catch { /* keep raw */ }
  if (!path.startsWith("/")) path = `/${path}`;
  return path.replace(/\/{2,}/g, "/");
}

// isIgnorablePath covers assets and Vite internals: they say nothing
// about which block ran.
export function isIgnorablePath(raw: string): boolean {
  const path = cleanPath(raw);
  if (staticPattern.test(path)) return true;
  if (path.includes("/node_modules/") || path.startsWith("/@vite/") || path.startsWith("/@fs/")) return true;
  if (path === "/favicon.ico" || path.endsWith("/__vite_ping")) return true;
  return false;
}

function segments(path: string): string[] {
  return cleanPath(path).split("/").filter(Boolean);
}

// singular trims a trailing s for posts/post style matching.
function singular(word: string): string {
  return word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
}

function isTestFile(file: string): boolean {
  return /\.(?:test|spec)\.[tj]sx?$/.test(file);
}

// moduleMatches maps a Vite module path (/src/stores/auth.ts) to the
// project file it came from (client/src/stores/auth.ts): the request path
// is a suffix of the file path, because Vite serves from the package
// root, not the project root. Longest suffix wins.
function moduleMatches(path: string, files: LiveFile[]): LiveMatch[] {
  const wanted = segments(path).join("/");
  let best: LiveFile[] = [];
  let bestLength = 0;
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    const fileSegments = entry.file.split("/");
    // Try every suffix of the file path against the request path.
    for (let start = 0; start < fileSegments.length; start += 1) {
      if (fileSegments.slice(start).join("/") === wanted && wanted.length > bestLength) {
        best = [entry];
        bestLength = wanted.length;
      }
    }
  }
  return best.flatMap((entry) => entry.blocks.length
    ? entry.blocks
      .filter((block) => block.kind !== "import")
      .map((block) => ({ file: entry.file, blockId: block.id, blockName: block.name, reason: `module ${path}` }))
    : [{ file: entry.file, blockId: "", blockName: entry.file.split("/").pop() ?? entry.file, reason: `module ${path}` }]);
}

// pathPatternMatches checks a route pattern (/posts/:id) against a real
// path (/posts/42): :param and * segments match anything.
function pathPatternMatches(pattern: string, path: string): boolean {
  const wanted = segments(pattern);
  const actual = segments(path);
  if (wanted.length !== actual.length) return false;
  return wanted.every((part, index) => part.startsWith(":") || part === "*" || part === actual[index]);
}

interface Registration {
  method: string;
  route: string;
  handlers: string[];
  index: number; // offset in file text, for enclosing-block lighting
}

// balancedArgs returns the inside of the paren pair opening at openIndex.
function balancedArgs(text: string, openIndex: number): string {
  let depth = 0;
  let index = openIndex;
  while (index < text.length) {
    const character = text[index];
    if (character === '"' || character === "'" || character === "`") {
      index += 1;
      while (index < text.length && text[index] !== character) {
        if (text[index] === "\\") index += 1;
        index += 1;
      }
    } else if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, index);
    }
    index += 1;
  }
  return text.slice(openIndex + 1);
}

const handlerNoise = new Set([
  "req", "res", "next", "request", "reply", "async", "function", "return",
  "await", "new", "true", "false", "null", "undefined",
]);

// handlerNames pulls handler identifiers from registration arguments,
// including member handlers (auth.login) and middleware calls
// (requireAuth()); inline (req, res) => bodies contribute nothing.
function handlerNames(args: string): string[] {
  let rest = args.replace(/^\s*["'`][^"'`]*["'`]\s*,?/, "");
  // An inline handler body is not a handler name list; stop before it.
  const inlineAt = rest.search(/(?:async\s*)?\([^)]*\)\s*=>|\bfunction\s*\(/);
  if (inlineAt >= 0) rest = rest.slice(0, inlineAt);
  const names: string[] = [];
  for (const match of rest.matchAll(/(?:[A-Za-z_$][\w$]*\.)?([A-Za-z_$][\w$]*)/g)) {
    if (!handlerNoise.has(match[1]) && !names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

// routeRegistrations reads route registrations from one file's text:
// router.get('/posts', requireAuth, listPosts), named routers
// (postsRouter.post('/', createPost)), inline handlers, and
// router.route('/').get(listPosts).post(createPost) chains.
function routeRegistrations(text: string): Registration[] {
  const registrations: Registration[] = [];
  const receiverOk = (receiver: string) =>
    /^(?:router|app|server|fastify|routes?)$/i.test(receiver) || /Router$/.test(receiver);
  const pattern = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|all|use|route)\s*\(/g;
  for (const match of text.matchAll(pattern)) {
    if (!receiverOk(match[1]) || match.index === undefined) continue;
    const open = match.index + match[0].length - 1;
    const args = balancedArgs(text, open);
    const route = args.match(/^\s*["'`]([^"'`]+)["'`]/)?.[1];
    if (!route) continue;
    if (match[2] !== "route") {
      registrations.push({
        method: match[2].toUpperCase(), route,
        handlers: handlerNames(args), index: match.index,
      });
      continue;
    }
    // .route('/x').get(handler).post(handler) chain until the semicolon.
    const chain = text.slice(open + 1 + args.length + 1).split(";")[0];
    for (const link of chain.matchAll(/\.(get|post|put|patch|delete|all)\s*\(/g)) {
      if (link.index === undefined) continue;
      const linkArgs = balancedArgs(chain, link.index + link[0].length - 1);
      registrations.push({
        method: link[1].toUpperCase(), route,
        handlers: handlerNames(`'${route}', ${linkArgs}`), index: match.index,
      });
    }
  }
  return registrations;
}

// mountPrefixes resolves app.use('/api/posts', postsRouter) mounts to
// the file postsRouter was imported from, so registrations in that file
// match under their real mount instead of a guessed one.
function mountPrefixes(files: LiveFile[]): Map<string, string[]> {
  const mounts = new Map<string, string[]>();
  const stripExtension = (path: string) => path.replace(/\.(?:[tj]sx?|mjs|cjs|vue)$/i, "").replace(/\/index$/, "");
  for (const entry of files) {
    const imports = new Map<string, string>();
    for (const match of entry.text.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/g)) {
      imports.set(match[1], match[2]);
    }
    for (const registration of routeRegistrations(entry.text)) {
      if (registration.method !== "USE") continue;
      for (const handler of registration.handlers) {
        const source = imports.get(handler);
        if (!source || !source.startsWith(".")) continue;
        const dir = entry.file.split("/").slice(0, -1);
        for (const part of source.split("/")) {
          if (part === "..") dir.pop();
          else if (part !== ".") dir.push(part);
        }
        const wanted = stripExtension(dir.join("/"));
        const target = files.find((file) => stripExtension(file.file) === wanted);
        if (!target) continue;
        const list = mounts.get(target.file) ?? [];
        if (!list.includes(registration.route)) list.push(registration.route);
        mounts.set(target.file, list);
      }
    }
  }
  return mounts;
}

// enclosingBlock is the smallest parsed block containing an offset, so a
// call inside loadFeed lights loadFeed, not the whole Feed component.
function enclosingBlock(entry: LiveFile, offset: number): CodeBlock | null {
  let best: CodeBlock | null = null;
  for (const block of entry.blocks) {
    if (block.kind === "import") continue;
    if (offset < block.startOffset || offset >= block.endOffset) continue;
    if (!best || block.endOffset - block.startOffset < best.endOffset - best.startOffset) best = block;
  }
  return best;
}

function lineAt(text: string, offset: number): number {
  return text.slice(0, offset).split("\n").length;
}

// callPathPattern turns a literal/template call path into a route
// pattern: /api/todos/${encodeURIComponent(id)} -> /api/todos/:param,
// full URLs lose their origin, query strings drop.
function callPathPattern(raw: string): string {
  let path = raw.replace(/^https?:\/\/[^/]+/i, "");
  path = path.split(/[?#]/)[0];
  if (!path.startsWith("/") && !path.startsWith("${")) path = `/${path}`;
  return path.split("/").map((part) =>
    part.includes("${") ? ":param" : part).join("/");
}

// callPathMatches also accepts a base-URL interpolation up front
// (`${API}/todos`): the known tail must match the path tail.
function callPathMatches(pattern: string, path: string): boolean {
  if (pathPatternMatches(pattern, path)) return true;
  const wanted = segments(pattern);
  const actual = segments(path);
  if (wanted[0] !== ":param" || wanted.length < 2 || wanted.length > actual.length) return false;
  const tail = wanted.slice(1);
  return tail.every((part, index) =>
    part.startsWith(":") || part === "*" || part === actual[actual.length - tail.length + index]);
}

// methodFromArgs reads { method: 'PATCH' } out of a call's arguments.
function methodFromArgs(args: string): string | null {
  return args.match(/\bmethod\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]/i)?.[1].toUpperCase() ?? null;
}

// bodyKeysFromArgs reads the keys of body: JSON.stringify({ done }) so a
// captured { done: true } body can pick toggleDone over saveEdit when
// both PATCH the same route.
function bodyKeysFromArgs(args: string): string[] {
  const at = args.search(/JSON\.stringify\s*\(\s*\{/);
  if (at < 0) return [];
  const open = args.indexOf("{", at);
  let depth = 0;
  let end = args.length;
  for (let index = open; index < args.length; index += 1) {
    if (args[index] === "{") depth += 1;
    else if (args[index] === "}") {
      depth -= 1;
      if (depth === 0) { end = index; break; }
    }
  }
  const inner = args.slice(open + 1, end);
  return [...inner.matchAll(/(?:^|[{,])\s*([A-Za-z_$][\w$]*)\s*(?::|,|$)/g)].map((match) => match[1]);
}

// fetchWrapperNames finds project functions that forward their first
// argument to fetch/axios (async function api(path, options) { fetch(path,
// ...) }), including wrappers around wrappers. Calls through them carry
// the real path and method: api('/api/todos', { method: 'POST' }).
function fetchWrapperNames(files: LiveFile[]): Set<string> {
  const wrappers = new Set(["api", "apiFetch", "fetchJson", "httpRequest", "requestJson", "apiCall"]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const entry of files) {
      if (isTestFile(entry.file)) continue;
      for (const block of entry.blocks) {
        if (block.kind === "import" || !block.code || wrappers.has(block.name)) continue;
        const param = block.inputs[0];
        if (!param) continue;
        const escaped = param.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const forwards = new RegExp(
          `\\b(?:fetch|axios(?:\\.\\w+)?|${[...wrappers].join("|")})\\s*\\(\\s*(?:${escaped}\\b|\`[^\`]*\\$\\{${escaped}\\})`,
        );
        if (forwards.test(block.code)) {
          wrappers.add(block.name);
          grew = true;
        }
      }
    }
  }
  return wrappers;
}

interface CallSite {
  offset: number;
  callee: string;
  method: string;
  pattern: string;
  bodyKeys: string[];
}

// callSites reads request call sites with a literal/template path from
// file text: fetch/axios, generic wrappers api(path, { method }), and
// member verbs client.post(path). Server registrations (app.post,
// router.get) are not client calls and stay out.
function callSites(text: string, wrappers: Set<string>): CallSite[] {
  const sites: CallSite[] = [];
  const literal = (quoteGroup: number) =>
    "([\"'\\x60])((?:\\\\.|(?!\\" + quoteGroup + ")[\\s\\S])*?)\\" + quoteGroup;
  const plain = new RegExp(
    String.raw`\b(fetch|axios|${[...wrappers].join("|")})\s*\(\s*${literal(2)}`, "g");
  const member = new RegExp(
    String.raw`\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|head|options|request|fetch|call|api)\s*\(\s*${literal(3)}`, "g");
  const collect = (callee: string, verb: string | null, rawPath: string, index: number, open: number) => {
    const pattern = callPathPattern(rawPath);
    if (!pattern.startsWith("/") && !pattern.startsWith(":param")) return;
    if (pattern === "/" || /\.(?:css|png|jpe?g|svg|ico|woff2?)$/i.test(pattern)) return;
    const args = balancedArgs(text, open);
    sites.push({
      offset: index, callee,
      method: verb ?? methodFromArgs(args) ?? "GET",
      pattern, bodyKeys: bodyKeysFromArgs(args),
    });
  };
  for (const match of text.matchAll(plain)) {
    if (match.index === undefined) continue;
    // A definition (function api(path) ...) has no literal path, but a
    // default parameter could; never count the definition itself.
    if (/\bfunction\s*$/.test(text.slice(Math.max(0, match.index - 12), match.index))) continue;
    collect(match[1], null, match[3], match.index,
      match.index + match[1].length + text.slice(match.index + match[1].length).search(/\(/));
  }
  for (const match of text.matchAll(member)) {
    if (match.index === undefined) continue;
    const receiver = match[1];
    if (/^(?:router|app|server|fastify|routes?)$/i.test(receiver) || /Router$/.test(receiver)) continue;
    const verb = /^(?:get|post|put|patch|delete|head|options)$/.test(match[2])
      ? match[2].toUpperCase() : null;
    const clientish = /^(?:api|client|http|service|request)$/i.test(receiver)
      || /(?:Api|Client|Service)$/.test(receiver) || wrappers.has(receiver);
    if (!clientish && !match[4].startsWith("/api/")) continue;
    const callee = `${receiver}.${match[2]}`;
    collect(callee, verb, match[4], match.index,
      match.index + callee.length + text.slice(match.index + callee.length).search(/\(/));
  }
  return sites.sort((left, right) => left.offset - right.offset);
}

// regexRoutePattern turns /^\/api\/todos\/([^/]+)$/ into /api/todos/:param.
function regexRoutePattern(source: string): string | null {
  const path = source
    .replace(/^\^/, "").replace(/\$$/, "")
    .replace(/\\\//g, "/")
    .replace(/\((?:\?:)?[^)]*\)/g, ":param")
    .replace(/\\d\+/g, ":param")
    .replace(/\.\*/g, "*");
  return path.startsWith("/") ? path : null;
}

// dispatchPathMatches: :param is one segment, a trailing * (from
// startsWith('/api/todos/')) is one or more.
function dispatchPathMatches(pattern: string, path: string): boolean {
  const wanted = segments(pattern);
  const actual = segments(path);
  if (wanted[wanted.length - 1] === "*") {
    const head = wanted.slice(0, -1);
    return actual.length > head.length
      && head.every((part, index) => part.startsWith(":") || part === actual[index]);
  }
  return pathPatternMatches(pattern, path);
}

interface Dispatch {
  method: string;
  pattern: string;
  offset: number; // method check offset, for enclosing block + line
  branchAt: number; // where the branch body starts, for handler names
}

// methodDispatches reads hand-written node:http routing: a method check
// (req.method === 'POST', ['GET'].includes(req.method), switch case)
// paired with a path check (pathname === '/api/todos', startsWith, a
// regex match variable like todoMatch) in the same condition, nested
// one level, or a { method, path } route-table row.
function methodDispatches(text: string): Dispatch[] {
  const dispatches: Dispatch[] = [];
  // Regex route variables: const todoMatch = pathname.match(/^...$/).
  const varPatterns = new Map<string, string>();
  for (const match of text.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*?(?:\.match\s*\(\s*|\.exec\s*\(\s*|\.test\s*\(\s*|=\s*)\/((?:\\.|[^/\\\n\[]|\[(?:\\.|[^\]\\\n])*\])+)\/[a-z]*/g)) {
    const pattern = regexRoutePattern(match[2]);
    if (pattern) varPatterns.set(match[1], pattern);
  }
  interface Check { offset: number; end: number; method?: string; pattern?: string }
  const methodChecks: Check[] = [];
  const pathChecks: Check[] = [];
  const methodPattern = /(?:[A-Za-z_$][\w$]*\.)?method\s*===?\s*["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]|["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]\s*===?\s*(?:[A-Za-z_$][\w$]*\.)?method\b/g;
  for (const match of text.matchAll(methodPattern)) {
    if (match.index === undefined) continue;
    methodChecks.push({ offset: match.index, end: match.index + match[0].length, method: match[1] ?? match[2] });
  }
  for (const match of text.matchAll(
    /\[([^\]]*)\]\s*\.\s*includes\s*\(\s*(?:[A-Za-z_$][\w$]*\.)?method\s*\)/g)) {
    if (match.index === undefined) continue;
    for (const verb of match[1].matchAll(/["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]/g)) {
      methodChecks.push({ offset: match.index, end: match.index + match[0].length, method: verb[1] });
    }
  }
  const pathPattern = /(?:[A-Za-z_$][\w$]*\.)?(?:pathname|path|url)\s*===?\s*["'`](\/[^"'`]*)["'`]|["'`](\/[^"'`]*)["'`]\s*===?\s*(?:[A-Za-z_$][\w$]*\.)?(?:pathname|path|url)\b/g;
  for (const match of text.matchAll(pathPattern)) {
    if (match.index === undefined) continue;
    pathChecks.push({ offset: match.index, end: match.index + match[0].length, pattern: cleanPath(match[1] ?? match[2]) });
  }
  for (const match of text.matchAll(
    /(?:[A-Za-z_$][\w$]*\.)?(?:pathname|path|url)\s*\.\s*startsWith\s*\(\s*["'`](\/[^"'`]*)["'`]\s*\)/g)) {
    if (match.index === undefined) continue;
    const base = cleanPath(match[1]).replace(/\/$/, "");
    pathChecks.push({ offset: match.index, end: match.index + match[0].length, pattern: `${base}/*` });
  }
  for (const match of text.matchAll(
    /\/((?:\\.|[^/\\\n\[]|\[(?:\\.|[^\]\\\n])*\])+)\/[a-z]*\s*\.\s*test\s*\(\s*(?:[A-Za-z_$][\w$]*\.)?(?:pathname|path|url)\s*\)/g)) {
    if (match.index === undefined) continue;
    const pattern = regexRoutePattern(match[1]);
    if (pattern) pathChecks.push({ offset: match.index, end: match.index + match[0].length, pattern });
  }
  // Same-condition pairing: no statement boundary between the checks.
  const between = (left: Check, right: Check) => {
    const [first, second] = left.offset < right.offset ? [left, right] : [right, left];
    return text.slice(first.end, second.offset);
  };
  for (const methodCheck of methodChecks) {
    let paired = false;
    for (const pathCheck of pathChecks) {
      const gap = between(methodCheck, pathCheck);
      if (gap.length > 300 || /[;{}]/.test(gap)) continue;
      dispatches.push({
        method: methodCheck.method!, pattern: pathCheck.pattern!,
        offset: methodCheck.offset,
        branchAt: Math.max(methodCheck.end, pathCheck.end),
      });
      paired = true;
    }
    if (paired) continue;
    // Route variable in the same condition: if (todoMatch && method...).
    const windowStart = Math.max(
      text.lastIndexOf(";", methodCheck.offset),
      text.lastIndexOf("{", methodCheck.offset),
      text.lastIndexOf("}", methodCheck.offset)) + 1;
    const windowEnd = Math.min(
      ...[";", "{"].map((mark) => {
        const at = text.indexOf(mark, methodCheck.end);
        return at < 0 ? text.length : at;
      }));
    const window = text.slice(windowStart, windowEnd);
    for (const [name, pattern] of varPatterns) {
      if (new RegExp(`\\b${name}\\b`).test(window)) {
        dispatches.push({
          method: methodCheck.method!, pattern,
          offset: methodCheck.offset, branchAt: methodCheck.end,
        });
        paired = true;
      }
    }
    if (paired) continue;
    // Nested one level: if (pathname === '/api/todos') { if (method...) }
    // or the reverse. The outer check sits before an unmatched brace.
    const outer = [...pathChecks]
      .filter((check) => check.offset < methodCheck.offset && methodCheck.offset - check.end < 600)
      .sort((left, right) => right.offset - left.offset)[0];
    if (outer) {
      const gap = text.slice(outer.end, methodCheck.offset);
      const opens = (gap.match(/\{/g) ?? []).length;
      const closes = (gap.match(/\}/g) ?? []).length;
      if (opens > closes) {
        dispatches.push({
          method: methodCheck.method!, pattern: outer.pattern!,
          offset: methodCheck.offset, branchAt: methodCheck.end,
        });
      }
    }
  }
  // switch (req.method) { case 'POST': if (pathname === ...) ... }
  const switchAt = text.search(/\bswitch\s*\(\s*(?:[A-Za-z_$][\w$]*\.)?method\s*\)/);
  if (switchAt >= 0) {
    const cases = [...text.slice(switchAt).matchAll(
      /\bcase\s+["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]\s*:/g)];
    cases.forEach((match, index) => {
      if (match.index === undefined) return;
      const start = switchAt + match.index;
      const end = index + 1 < cases.length
        ? switchAt + (cases[index + 1].index ?? text.length) : text.length;
      for (const pathCheck of pathChecks) {
        if (pathCheck.offset > start && pathCheck.offset < end) {
          dispatches.push({
            method: match[1], pattern: pathCheck.pattern!,
            offset: start, branchAt: pathCheck.end,
          });
        }
      }
    });
  }
  // Route-table rows: { method: 'POST', path: '/api/todos', handler }.
  for (const match of text.matchAll(
    /\{\s*(?:method\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]\s*,\s*(?:path|route|url)\s*:\s*["'`](\/[^"'`]*)["'`]|(?:path|route|url)\s*:\s*["'`](\/[^"'`]*)["'`]\s*,\s*method\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`])/g)) {
    if (match.index === undefined) continue;
    dispatches.push({
      method: match[1] ?? match[4], pattern: cleanPath(match[2] ?? match[3]),
      offset: match.index, branchAt: match.index + match[0].length,
    });
  }
  return dispatches;
}

// apiMatches maps /api/posts to route handler blocks. A registration in
// routes/posts.ts for '/' or '/posts' serves /api/posts once mounted;
// handler names in the registration pick the exact block. When no
// registration names a handler, fall back to name scoring (listPosts,
// createPost, login) with a threshold, so weak guesses stay dark.
function apiMatches(event: LiveRequestEvent, path: string, files: LiveFile[]): LiveMatch[] {
  const matches: LiveMatch[] = [];
  const seen = new Set<string>();
  const add = (file: string, block: CodeBlock, reason: string, line?: number) => {
    const key = `${file}::${block.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ file, blockId: block.id, blockName: block.name, reason, line });
  };
  const eventMethod = event.method.toUpperCase();

  const mounts = mountPrefixes(files);
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    const base = (entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
    for (const registration of routeRegistrations(entry.text)) {
      // USE rows are mounts, resolved by mountPrefixes, not handlers.
      if (registration.method === "USE") continue;
      if (registration.method !== "ALL" &&
          registration.method !== event.method.toUpperCase()) continue;
      // Mount guesses: the route as written, or under /api/<file base>
      // (routes/posts.ts mounted at /api/posts). A bare /api prefix guess
      // would let '/:id' swallow '/api/posts', so it is not offered.
      const suffix = registration.route === "/" ? "" : registration.route;
      const candidates = [
        registration.route,
        `/api/${base}${suffix}`,
        `/${base}${suffix}`,
        ...(mounts.get(entry.file) ?? []).map((mount) => `${mount.replace(/\/$/, "")}${suffix}`),
      ];
      if (!candidates.some((candidate) => pathPatternMatches(candidate, path))) continue;
      const named = entry.blocks.filter(
        (block) => block.kind !== "import" && registration.handlers.includes(block.name),
      );
      for (const block of named) add(entry.file, block, `${registration.method} ${registration.route} in ${entry.file}`);
      // Inline handler: the block enclosing the registration (createApp
      // wiring app.post('/api/todos', async (req, res) => ...)) is the
      // honest target; then a block named like the file; then file-level.
      if (named.length === 0 && registration.method !== "USE") {
        const enclosing = enclosingBlock(entry, registration.index);
        const routerBlock = entry.blocks.find((block) => singular(block.name.toLowerCase()) === singular(base.toLowerCase()));
        if (enclosing) {
          add(entry.file, enclosing, `${registration.method} ${registration.route} in ${entry.file}`,
            lineAt(entry.text, registration.index));
        } else if (routerBlock) {
          add(entry.file, routerBlock, `${registration.method} ${registration.route} in ${entry.file}`);
        } else if (!matches.some((match) => match.file === entry.file)) {
          // Inline handler with no named block: file-level match still
          // shows in the live chip, honestly without a guessed box.
          matches.push({ file: entry.file, blockId: "", blockName: base, reason: `${registration.method} ${registration.route} in ${entry.file}` });
        }
      }
    }
  }
  // Hand-written dispatch: req.method === 'POST' && pathname === ...
  // in a node:http handler, no router registration to read.
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    for (const dispatch of methodDispatches(entry.text)) {
      if (dispatch.method !== eventMethod) continue;
      if (!dispatchPathMatches(dispatch.pattern, path)) continue;
      const reason = `${dispatch.method} ${dispatch.pattern} dispatch in ${entry.file}`;
      const line = lineAt(entry.text, dispatch.offset);
      // Handler blocks called in the branch win over the enclosing
      // dispatch block, same as named route handlers. The branch is
      // one statement or one { } block — never the code after it.
      const rest = entry.text.slice(dispatch.branchAt, dispatch.branchAt + 600);
      const blockOpen = rest.search(/\)\s*\{/);
      const firstSemi = rest.indexOf(";");
      let branch = rest.split(";")[0];
      if (blockOpen >= 0 && blockOpen < 120 && (firstSemi < 0 || blockOpen < firstSemi)) {
        const open = dispatch.branchAt + rest.indexOf("{", blockOpen);
        let depth = 0;
        let end = entry.text.length;
        for (let index = open; index < entry.text.length; index += 1) {
          if (entry.text[index] === "{") depth += 1;
          else if (entry.text[index] === "}") {
            depth -= 1;
            if (depth === 0) { end = index; break; }
          }
        }
        branch = entry.text.slice(open, end);
      }
      const handlers = entry.blocks.filter((block) => {
        if (block.kind === "import") return false;
        if (block === enclosingBlock(entry, dispatch.offset)) return false;
        const name = block.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(?<![\\w$.])${name}\\s*\\(`).test(branch)
          || new RegExp(`\\bhandler\\s*:\\s*${name}\\b`).test(rest.slice(0, 160));
      });
      if (handlers.length > 0) {
        for (const block of handlers) add(entry.file, block, reason, line);
        continue;
      }
      const enclosing = enclosingBlock(entry, dispatch.offset);
      if (enclosing) add(entry.file, enclosing, reason, line);
      else if (!matches.some((match) => match.file === entry.file)) {
        const base = (entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
        matches.push({ file: entry.file, blockId: "", blockName: base, reason, line });
      }
    }
  }
  // Client callers light too: loadFeed calling api.feed() is the block
  // the user is watching in Feed.vue, even though the server route
  // handler also matched. The component block in the same .vue file
  // (Feed) lights with its caller. Literal fetch('/api/...') counts,
  // and so does a generic wrapper: api('/api/todos', { method: 'POST' })
  // or api(`/api/todos/${id}`, { method: 'PATCH' }) — method and
  // template path come from the call, not the wrapper definition.
  const wrappers = fetchWrapperNames(files);
  const bodyKeys = event.requestBody && typeof event.requestBody === "object"
    && !Array.isArray(event.requestBody)
    ? Object.keys(event.requestBody as Record<string, unknown>) : [];
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    const base = (entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
    interface Candidate {
      offset: number; block: CodeBlock; reason: string; line?: number; keys: string[];
    }
    const candidates: Candidate[] = [];
    for (const site of callSites(entry.text, wrappers)) {
      if (site.method !== eventMethod) continue;
      if (!callPathMatches(site.pattern, path)) continue;
      let block = enclosingBlock(entry, site.offset);
      // Anonymous handler (form submit) is not a block: the wrapper
      // block itself is the client box that ran.
      if (!block && wrappers.has(site.callee)) {
        block = entry.blocks.find((candidate) => candidate.name === site.callee) ?? null;
      }
      if (!block) continue;
      candidates.push({
        offset: site.offset, block, keys: site.bodyKeys,
        reason: `${site.callee}() caller for ${site.method} ${site.pattern}`,
        line: lineAt(entry.text, site.offset),
      });
    }
    // Captured body keys pick the exact caller among same-route calls
    // (PATCH { done } is toggleDone, PATCH { title } is saveEdit).
    const overlapping = candidates.filter((candidate) =>
      candidate.keys.some((key) => bodyKeys.includes(key)));
    const kept = bodyKeys.length > 0 && overlapping.length > 0
      ? candidates.filter((candidate) =>
        candidate.keys.length === 0 || overlapping.includes(candidate))
      : candidates;
    for (const block of entry.blocks) {
      if (block.kind === "import" || !block.code) continue;
      const call = apiMethodCalls(block.code).find((entryCall) => eventMatchesApiMethod(event, entryCall.method));
      if (!call) continue;
      const at = block.code.indexOf(`${call.client}.${call.method}`);
      kept.push({
        offset: block.startOffset + Math.max(0, at), block, keys: [],
        reason: `${call.client}.${call.method}() caller`,
      });
    }
    kept.sort((left, right) =>
      left.offset - right.offset || left.block.startOffset - right.block.startOffset);
    for (const candidate of kept) {
      add(entry.file, candidate.block, candidate.reason, candidate.line);
      const component = entry.blocks.find((other) =>
        other.id !== candidate.block.id && other.name.toLowerCase() === base.toLowerCase());
      if (component) add(entry.file, component, `component of ${candidate.block.name}`);
    }
  }
  if (matches.length > 0) return matches;

  // Name-scoring fallback: /api/posts -> listPosts/createPost by method,
  // /api/auth/login -> login.
  const parts = segments(path).filter((part) => part !== "api" && !/^\d+$/.test(part));
  if (parts.length === 0) return matches;
  const resource = singular(parts[0].toLowerCase());
  const action = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : "";
  const methodVerbs: Record<string, string[]> = {
    GET: ["list", "get", "fetch", "show", "find", "read"],
    POST: ["create", "add", "new", "post"],
    PUT: ["update", "edit", "put", "replace"],
    PATCH: ["update", "edit", "patch"],
    DELETE: ["delete", "remove", "destroy"],
  };
  const verbs = methodVerbs[event.method.toUpperCase()] ?? [];
  let bestScore = 0;
  let best: { file: string; block: CodeBlock }[] = [];
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    const base = singular((entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "").toLowerCase());
    for (const block of entry.blocks) {
      if (block.kind !== "function") continue;
      const name = block.name.toLowerCase();
      let score = 0;
      if (action && name === action) score += 6;
      if (name.includes(resource)) score += 3;
      if (base === resource) score += 2;
      if (verbs.some((verb) => name.startsWith(verb))) score += 2;
      if (score > bestScore) { bestScore = score; best = [{ file: entry.file, block }]; }
      else if (score === bestScore && score > 0) best.push({ file: entry.file, block });
    }
  }
  if (bestScore >= 5) {
    for (const entry of best) add(entry.file, entry.block, `name match for ${event.method} ${path}`);
  }
  return matches;
}

function normalizeLabel(text: string): string {
  return text.replace(/\{\{[\s\S]*?\}\}/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ").trim().toLowerCase();
}

function blockForMember(entry: LiveFile, member: string): CodeBlock | null {
  return entry.blocks.find((block) =>
    block.name === member || block.members.includes(member)
    || block.memberBlocks.some((item) => item.name === member)
    // One-line methods can miss member parsing; the definition shape
    // in the block code still names the owner class.
    || new RegExp(`(^|\\n)\\s*(?:public\\s+|private\\s+|protected\\s+|async\\s+)*${member}\\s*\\(`).test(block.code)) ?? null;
}

// Involved-node expansion for interactions: a state change lights
// every part that took part — the component, its parents (selector
// use or the router-outlet host), its template children, and the
// services it injects — not only the handler or routed component.
function selectorOf(entry: LiveFile, block: CodeBlock): string {
  const before = entry.text.slice(Math.max(0, block.startOffset - 800), block.startOffset);
  return before.match(/selector\s*:\s*['"]([^'"]+)['"]/)?.[1]
    ?? entry.text.match(/selector\s*:\s*['"]([^'"]+)['"]/)?.[1] ?? "";
}

function templateOf(entry: LiveFile, block: CodeBlock, files: LiveFile[]): string {
  const inline = entry.text.slice(Math.max(0, block.startOffset - 800), block.endOffset)
    .match(/template\s*:\s*`([\s\S]*?)`/)?.[1];
  if (inline) return inline;
  const base = entry.file.replace(/\.(ts|js|tsx|jsx)$/i, "");
  return files.find((candidate) =>
    candidate.file.replace(/\.html?$/i, "") === base
    && /\.html?$/i.test(candidate.file))?.text ?? "";
}

function definitionOf(files: LiveFile[], name: string):
  { entry: LiveFile; block: CodeBlock } | null {
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    const block = entry.blocks.find((item) =>
      item.name === name && item.kind !== "import");
    if (block) return { entry, block };
  }
  return null;
}

function ownerOfTemplate(entry: LiveFile, files: LiveFile[]):
  { entry: LiveFile; block: CodeBlock } | null {
  const own = entry.blocks.find((block) => block.kind === "class")
    ?? entry.blocks.find((block) => block.kind !== "import" && /^[A-Z]/.test(block.name));
  if (own) return { entry, block: own };
  const base = entry.file.replace(/\.html?$/i, "");
  const sibling = files.find((candidate) =>
    candidate.file.replace(/\.(ts|js|tsx|jsx)$/i, "") === base
    && candidate.file !== entry.file);
  const block = sibling?.blocks.find((item) => item.kind === "class")
    ?? sibling?.blocks.find((item) => item.kind !== "import" && /^[A-Z]/.test(item.name));
  return sibling && block ? { entry: sibling, block } : null;
}

function injectedNames(entry: LiveFile, block: CodeBlock): string[] {
  const region = entry.text.slice(Math.max(0, block.startOffset - 200), block.endOffset);
  const names = new Set<string>();
  for (const match of region.matchAll(/\binject\s*\(\s*([A-Z][\w$]*)/g)) names.add(match[1]);
  const ctor = region.match(/constructor\s*\(([\s\S]*?)\)\s*\{/)?.[1] ?? "";
  for (const match of ctor.matchAll(/:\s*([A-Z][\w$]*)/g)) names.add(match[1]);
  for (const match of region.matchAll(
    /(?:private|public|protected|readonly)\s+[\w$]+\s*:\s*([A-Z][\w$]*)/g)) {
    names.add(match[1]);
  }
  names.delete(block.name);
  return [...names];
}

function expandInvolved(
  matches: LiveMatch[],
  files: LiveFile[],
  add: (file: string, block: CodeBlock | null, blockName: string, reason: string) => void,
): void {
  const selectorOwners = new Map<string, { entry: LiveFile; block: CodeBlock }>();
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    for (const block of entry.blocks) {
      if (block.kind === "import") continue;
      const selector = selectorOf(entry, block);
      if (selector) selectorOwners.set(selector, { entry, block });
    }
  }
  type Node = { entry: LiveFile; block: CodeBlock };
  const queue: Node[] = [];
  const visited = new Set<string>();
  const enqueue = (node: Node | null) => {
    if (!node) return;
    const key = `${node.entry.file}::${node.block.id}`;
    if (visited.has(key) || visited.size >= 24) return;
    visited.add(key);
    queue.push(node);
  };
  for (const match of [...matches]) {
    const entry = files.find((candidate) => candidate.file === match.file);
    const block = entry?.blocks.find((item) => item.id === match.blockId);
    if (entry && block && block.kind !== "import") enqueue({ entry, block });
  }
  while (queue.length > 0) {
    const { entry, block } = queue.shift() as Node;
    const selector = selectorOf(entry, block);
    // Injected services.
    for (const name of injectedNames(entry, block)) {
      const target = definitionOf(files, name);
      if (target) {
        add(target.entry.file, target.block, name, `injected into ${block.name}`);
        enqueue(target);
      }
    }
    // Template children: <app-child> selectors and PascalCase tags.
    const template = templateOf(entry, block, files)
      .replace(/<!--[\s\S]*?-->/g, "");
    for (const match of template.matchAll(/<([A-Za-z][\w-]*)/g)) {
      const child = selectorOwners.get(match[1])
        ?? (/^[A-Z]/.test(match[1]) ? definitionOf(files, match[1]) : null);
      if (child && child.block.id !== block.id) {
        add(child.entry.file, child.block, child.block.name,
          `child of ${block.name}`);
        enqueue(child);
      }
    }
    // Parents: a template using this selector, or hosting the
    // router-outlet this component renders into.
    for (const candidate of files) {
      if (isTestFile(candidate.file)) continue;
      const text = candidate.text.replace(/<!--[\s\S]*?-->/g, "");
      const usesSelector = selector !== ""
        && new RegExp(`<${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s>/]`).test(text);
      const hostsOutlet = selector !== "" && /<router-outlet[\s>/]/.test(text);
      if (!usesSelector && !hostsOutlet) continue;
      const parent = ownerOfTemplate(candidate, files);
      if (parent && parent.block.id !== block.id) {
        add(parent.entry.file, parent.block, parent.block.name,
          usesSelector ? `parent of ${block.name}` : `router-outlet host of ${block.name}`);
        enqueue(parent);
      }
    }
  }
}

// interactionMatches maps one preview click/submit/change to the
// handler it ran: Angular template event bindings ((click)="save()")
// matched by the clicked element's label, Vue/Svelte @click and
// on:click bindings, plain onclick, and router navigation matched
// against route definitions (path: 'tab/:id', component: Tab).
export function interactionMatches(event: LiveRequestEvent, files: LiveFile[]): LiveMatch[] {
  const matches: LiveMatch[] = [];
  const seen = new Set<string>();
  const add = (file: string, block: CodeBlock | null, blockName: string, reason: string) => {
    const key = `${file}::${block?.id ?? blockName}`;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ file, blockId: block?.id ?? "", blockName, reason });
  };
  const label = normalizeLabel(event.targetText ?? "");
  const bindingPattern = /(?:\((?:click|submit|change|input|keyup|keydown|ngSubmit)\)|@(?:click|submit|change|input)|on:(?:click|submit|change|input)|onclick)\s*=\s*"\s*(?:this\.)?([A-Za-z_$][\w$]*)\s*\(/g;
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    for (const match of entry.text.matchAll(bindingPattern)) {
      const method = match[1];
      const at = match.index ?? 0;
      const tagStart = entry.text.lastIndexOf("<", at);
      const tagEnd = entry.text.indexOf(">", at);
      if (tagStart < 0 || tagEnd < 0) continue;
      const tag = entry.text.slice(tagStart, tagEnd + 1);
      const tagName = tag.match(/^<([A-Za-z][\w-]*)/)?.[1] ?? "";
      const closeAt = tagName ? entry.text.indexOf(`</${tagName}>`, tagEnd) : -1;
      const inner = closeAt > tagEnd ? entry.text.slice(tagEnd + 1, closeAt) : "";
      const innerLabel = normalizeLabel(inner);
      const attrLabel = normalizeLabel(
        tag.match(/(?:aria-label|title|id|name)\s*=\s*"([^"]*)"/)?.[1] ?? "");
      const labelHit = Boolean(label) && (innerLabel === label
        || (innerLabel.length >= 2 && label.includes(innerLabel))
        || (label.length >= 2 && innerLabel.includes(label))
        || (attrLabel !== "" && attrLabel === label));
      if (!labelHit) continue;
      // Handler lives in the same file (inline template / Vue /
      // Svelte) or the sibling component file (tab.html -> tab.ts).
      let owner: LiveFile | undefined = entry;
      let block = blockForMember(entry, method);
      if (!block) {
        const base = entry.file.replace(/\.html?$/i, "");
        owner = files.find((candidate) =>
          candidate.file.replace(/\.(ts|js)$/i, "") === base
          && blockForMember(candidate, method));
        block = owner ? blockForMember(owner, method) : null;
      }
      if (owner && block) {
        add(owner.file, block, method, `${event.interactionType ?? "click"} "${event.targetText}" in ${entry.file}`);
      } else if (/\.html?$/i.test(entry.file)) {
        add(entry.file, null, method, `${event.interactionType ?? "click"} "${event.targetText}"`);
      }
    }
  }
  // Router navigation: /tab/4 against path: 'tab/:id' definitions.
  // Runs beside handler matching: a tab anchor has no (click)
  // binding, and its label ("tab 3") matches the template anchor
  // text ("tab {{id}}") through its routerLink.
  const targetPath = cleanPath(event.targetHref || event.path);
  const routeComponent = (routePath: string) => {
    for (const entry of files) {
      if (isTestFile(entry.file)) continue;
      for (const match of entry.text.matchAll(/path\s*:\s*['"]([^'"]*)['"]/g)) {
        const route = `/${match[1].replace(/^\/+/, "")}`;
        if (!pathPatternMatches(route, routePath)) continue;
        const window = entry.text.slice(match.index ?? 0, (match.index ?? 0) + 400);
        const component = window.match(
          /(?:component|loadComponent)\s*:\s*(?:\(\)\s*=>\s*import\([^)]*\)\.then\(\s*\(?\w+\)?\s*=>\s*\w+\.)?([A-Z][\w$]*)/,
        )?.[1] ?? "";
        if (!component) continue;
        // Definition wins over the routes file's import block of
        // the same name, so the component itself lights up.
        const owner = files.find((candidate) =>
          candidate.blocks.some((block) =>
            block.name === component && block.kind !== "import"))
          ?? files.find((candidate) =>
            candidate.blocks.some((block) => block.name === component));
        const block = owner?.blocks.find((item) =>
          item.name === component && item.kind !== "import")
          ?? owner?.blocks.find((item) => item.name === component) ?? null;
        if (owner && block) {
          add(owner.file, block, component, `route ${route} -> ${routePath}`);
          // The router took part too: light the routes block that
          // holds this definition and its import of the component.
          const routeLine = entry.text.slice(0, match.index ?? 0).split("\n").length;
          // Parsed data blocks can end before a multiline routes
          // array does; fall back to the last block above the line.
          const routesBlock = entry.blocks.find((item) =>
            item.kind !== "import"
            && routeLine >= item.startLine && routeLine <= item.endLine)
            ?? [...entry.blocks].reverse().find((item) =>
              item.kind !== "import" && item.startLine <= routeLine);
          if (routesBlock) {
            add(entry.file, routesBlock, routesBlock.name,
              `router for ${routePath}`);
          }
          const importBlock = entry.blocks.find((item) =>
            item.kind === "import"
            && (item.name === component || item.members.includes(component)));
          if (importBlock) {
            add(entry.file, importBlock, component,
              `router import of ${component}`);
          }
          return;
        }
      }
    }
  };
  // Template routerLink anchors: static routerLink="/tab/3",
  // bound [routerLink]="['/tab', id]" / [routerLink]="'/tab/' + id".
  for (const entry of files) {
    if (isTestFile(entry.file) || !/\.(?:html?|vue|svelte)$/i.test(entry.file)) continue;
    for (const match of entry.text.matchAll(/\[?routerLink\]?\s*=\s*"([^"]*)"/g)) {
      const at = match.index ?? 0;
      const tagStart = entry.text.lastIndexOf("<", at);
      const tagEnd = entry.text.indexOf(">", at);
      if (tagStart < 0 || tagEnd < 0) continue;
      const tagName = entry.text.slice(tagStart, tagEnd + 1)
        .match(/^<([A-Za-z][\w-]*)/)?.[1] ?? "";
      const closeAt = tagName ? entry.text.indexOf(`</${tagName}>`, tagEnd) : -1;
      const innerLabel = normalizeLabel(
        closeAt > tagEnd ? entry.text.slice(tagEnd + 1, closeAt) : "");
      const labelHit = Boolean(label) && innerLabel !== ""
        && (innerLabel === label || label.startsWith(`${innerLabel} `)
          || innerLabel.startsWith(`${label} `));
      const segments = [...match[1].matchAll(/'([^']*)'|"([^"]*)"/g)]
        .map((part) => part[1] ?? part[2] ?? "");
      const linkedPath = cleanPath(
        segments.join("/").replace(/\/{2,}/g, "/") || match[1]);
      const hrefHit = targetPath !== "/" && (pathPatternMatches(
        linkedPath.includes(":") ? linkedPath : `${linkedPath}/:param`, targetPath)
        || linkedPath === targetPath);
      if (!labelHit && !hrefHit) continue;
      // Bound segments miss the id value; the clicked href/path
      // carries it, so route matching uses that when present.
      routeComponent(targetPath !== "/" ? targetPath : linkedPath);
    }
  }
  routeComponent(targetPath);
  expandInvolved(matches, files, add);
  return matches;
}

// matchLiveEvent maps one request event to the blocks that likely served
// it. Module paths name their file; /api paths name route handlers; a
// path whose first segment names a route file (client base URL already
// included /api, so it calls /posts) or any mutation also tries route
// matching. Page loads and assets match nothing.
export function matchLiveEvent(event: LiveRequestEvent, files: LiveFile[]): LiveMatch[] {
  if (isInteractionEvent(event)) return interactionMatches(event, files);
  if (isRuntimeEvent(event)) {
    // Stack frame first: the browser-reported line can be
    // script-relative in a .vue file (Feed.vue?t=...:6 for the auth
    // block at file line 86), while the setup stack frame is exact.
    const target = runtimeTarget(event, files);
    return target ? [{
      file: target.file, blockId: target.blockId,
      blockName: target.blockName, reason: target.reason,
    }] : [];
  }
  const path = cleanPath(event.path);
  if (isIgnorablePath(path)) return [];
  if (modulePattern.test(path)) return moduleMatches(path, files);
  if (path.startsWith("/api/") || path === "/api") return apiMatches(event, path, files);
  const first = segments(path)[0]?.toLowerCase() ?? "";
  const routeBases = new Set(files
    .filter((entry) => /(?:^|\/)routes?\//.test(entry.file))
    .map((entry) => singular((entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "").toLowerCase())));
  if (routeBases.has(singular(first)) || !["GET", "HEAD", "OPTIONS"].includes(event.method.toUpperCase())) {
    return apiMatches(event, path, files);
  }
  return [];
}

// dedupeLiveEvents collapses the proxy + browser reports of one call
// (same method/path/status in one poll batch) to a single event,
// preferring the copy that carries a captured body. A reload can land
// hundreds of module events in one batch; lighting each copy would
// churn state and timers without changing what the user sees.
export function dedupeLiveEvents(events: LiveRequestEvent[]): LiveRequestEvent[] {
  // One throw arrives as a precise error/rejection plus vague Vue
  // warns (setup, component update, scheduler flush). When the precise
  // report is in the batch, the warns are noise: drop them.
  const preciseRuntime = events.filter((event) =>
    isRuntimeEvent(event) && event.runtimeKind !== "vue-warn");
  const kept = events.filter((event) => {
    if (!isRuntimeEvent(event) || event.runtimeKind !== "vue-warn") return true;
    const at = Date.parse(event.at);
    return !preciseRuntime.some((precise) => {
      const preciseAt = Date.parse(precise.at);
      return Number.isNaN(at) || Number.isNaN(preciseAt)
        || Math.abs(preciseAt - at) < 5000;
    });
  });
  const byKey = new Map<string, LiveRequestEvent>();
  for (const event of kept) {
    // Same throw reported as window error + unhandled rejection: the
    // reported lines differ (script-relative vs exact) and the source
    // URL carries a changing ?t= stamp, so neither belongs in the key.
    const key = isInteractionEvent(event)
      ? `interaction ${event.source} ${event.id}`
      : isRuntimeEvent(event)
        ? `runtime ${(event.sourceFile || event.path).split(/[?#]/)[0]} ${event.message ?? ""}`
        : `${event.method.toUpperCase()} ${cleanPath(event.path)} ${event.status}`;
    const previous = byKey.get(key);
    if (!previous) { byKey.set(key, event); continue; }
    // Merge, never drop: whichever copy carries a body/headers wins
    // those fields, the other copy fills the rest.
    byKey.set(key, {
      ...previous,
      ...event,
      requestBody: event.requestBody ?? previous.requestBody,
      responseBody: event.responseBody ?? previous.responseBody,
      requestHeaders: event.requestHeaders ?? previous.requestHeaders,
      responseHeaders: event.responseHeaders ?? previous.responseHeaders,
      query: event.query ?? previous.query,
      bodyTruncated: event.bodyTruncated || previous.bodyTruncated || undefined,
      message: event.message ?? previous.message,
      // Keep the richer stack: it carries the exact setup frame.
      stack: (event.stack?.length ?? 0) >= (previous.stack?.length ?? 0)
        ? event.stack ?? previous.stack : previous.stack,
      sourceFile: event.sourceFile ?? previous.sourceFile,
      line: event.line ?? previous.line,
      column: event.column ?? previous.column,
    });
  }
  return [...byKey.values()];
}

export interface CapturePortStatus {
  port: number;
  armed: boolean; // capture choice remembered/armed for this port
  capture: boolean; // bodies/headers capture on for this port
  pageConnected: boolean; // interceptor heartbeat seen recently
  pageCapture: boolean; // what the open page itself is capturing
  interceptorVersion: number; // 0 = no heartbeat yet (old page)
  lastSeenAt: string;
  path: string;
}

export interface CaptureStatus {
  bootId: string;
  interceptorVersion: number; // version this sidecar injects
  ports: CapturePortStatus[];
}

// captureStatusLabel is the one-line armed/waiting/connected summary
// shown in Debugger, Monitor, and Input source, so "is capture even
// on?" is answered where the user is looking.
export function captureStatusLabel(
  status: CaptureStatus | null,
  captureEnabled: boolean,
  runningPorts: number[] = [],
): string {
  if (!captureEnabled) return "Network monitoring off";
  const ports = status?.ports ?? [];
  const relevant = runningPorts.length
    ? ports.filter((entry) => runningPorts.includes(entry.port))
    : ports;
  const connected = relevant.find((entry) => entry.pageConnected);
  if (connected) {
    // The proxy captures bodies itself once armed, so an armed port
    // is connected even before the page heartbeat flips its flag.
    return connected.pageCapture || connected.capture
      ? `Connected · port ${connected.port}`
      : `Connected · capture starting · port ${connected.port}`;
  }
  const armed = relevant.find((entry) => entry.armed && entry.capture)
    ?? (runningPorts.length ? { port: runningPorts[0] } : null);
  if (armed) {
    return `Waiting for preview · port ${armed.port}`;
  }
  return "No network connected";
}

// eventKeepScore ranks events when the buffer must prune: bodies,
// errors, and API calls are the evidence; successful module loads from
// a reload flood are expendable. Pruning by age alone evicted the
// /api/feed body (and the module 500) under hundreds of module events.
function eventKeepScore(event: LiveRequestEvent): number {
  let score = 0;
  if (isRuntimeEvent(event)) score += 5;
  if (event.requestBody !== undefined || event.responseBody !== undefined) score += 4;
  if (isLiveEventError(event)) score += 3;
  if (networkEventKind(event) === "api") score += 2;
  if (event.source === "browser") score += 1;
  return score;
}

// mergeCapturedEvents folds one poll batch into the events already
// held: same source+id replaces (a merged body arrives as a new
// revision of the same id), fields never regress to missing, and
// pruning keeps bodies/errors/API over module-load floods.
export function mergeCapturedEvents(
  previous: LiveRequestEvent[],
  incoming: LiveRequestEvent[],
  limit = 300,
): LiveRequestEvent[] {
  const byKey = new Map<string, LiveRequestEvent>();
  for (const event of previous) byKey.set(`${event.source}:${event.id}`, event);
  for (const event of incoming) {
    const key = `${event.source}:${event.id}`;
    const old = byKey.get(key);
    byKey.set(key, old ? {
      ...old,
      ...event,
      requestBody: event.requestBody ?? old.requestBody,
      responseBody: event.responseBody ?? old.responseBody,
      requestHeaders: event.requestHeaders ?? old.requestHeaders,
      responseHeaders: event.responseHeaders ?? old.responseHeaders,
      query: event.query ?? old.query,
    } : event);
  }
  const all = [...byKey.values()].sort((left, right) =>
    String(left.at).localeCompare(String(right.at)) || left.id - right.id);
  if (all.length <= limit) return all;
  const ranked = [...all].sort((left, right) =>
    eventKeepScore(right) - eventKeepScore(left)
    || String(right.at).localeCompare(String(left.at))
    || right.id - left.id);
  const keep = new Set(ranked.slice(0, limit).map((event) => `${event.source}:${event.id}`));
  return all.filter((event) => keep.has(`${event.source}:${event.id}`));
}

// parseLogRequestEvents extracts request lines from server process logs:
// morgan style (GET /api/posts 200 12.3 ms), quoted access-log style
// ("POST /api/posts HTTP/1.1" 201), arrow style (POST /api/posts -> 201
// in 5ms), status-first (201 POST /api/posts), Fastify/pino JSON lines
// ({"req":{"method":"POST","url":"/api/posts"},"res":{"statusCode":201},
// "responseTime":5}), and bare API lines (POST /api/posts).
// Ids are negative and stable per line so the UI can dedupe across polls.
export function parseLogRequestEvents(logs: string, processId: number): LiveRequestEvent[] {
  const events: LiveRequestEvent[] = [];
  const lines = String(logs || "").split("\n");
  const push = (index: number, method: string, path: string, status = 0, durationMs = 0) => {
    events.push({
      id: -(processId * 100000 + index + 1),
      method: method.toUpperCase(),
      path: cleanPath(path.replace(/["',]+$/, "")),
      status,
      durationMs,
      at: "",
      port: 0,
      source: "log",
    });
  };
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const req = (parsed.req ?? parsed.request ?? parsed) as Record<string, unknown>;
        const res = (parsed.res ?? parsed.response ?? {}) as Record<string, unknown>;
        const method = String(req.method ?? parsed.method ?? "");
        const url = String(req.url ?? req.path ?? parsed.url ?? "");
        if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(method) && url.startsWith("/")) {
          push(index, method, url,
            Number(res.statusCode ?? parsed.statusCode ?? parsed.status ?? 0) || 0,
            Number(parsed.responseTime ?? parsed.durationMs ?? parsed.elapsed ?? 0) || 0);
          return;
        }
      } catch { /* not JSON; fall through to text patterns */ }
    }
    const duration = (value: string | undefined, unit: string | undefined) =>
      value ? Number(value) * (unit === "s" ? 1000 : 1) : 0;
    const match =
      line.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*?)(?:\s+HTTP\/[\d.]+)?["']?\s+(?:->\s*)?(\d{3})\b(?:\s+(?:in\s+)?([\d.]+)\s*(ms|s)\b)?/i) ??
      line.match(/\b(\d{3})\b[^\n]*?\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)/i);
    if (match && match.length > 4) {
      push(index, match[1], match[2], Number(match[3]), duration(match[4], match[5]));
      return;
    }
    if (match) {
      push(index, match[2], match[3], Number(match[1]));
      return;
    }
    const bare = line.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/api\/\S*)/i);
    if (bare) push(index, bare[1], bare[2]);
  });
  return events;
}

// isLiveEventError separates a failed request from a successful one.
// HTTP 4xx/5xx (including the preview proxy's 502 when the app server is
// down) is an error. Browser/preview status 0 is a rejected fetch/XHR,
// i.e. a network failure. A bare log line also carries status 0, but
// there it means "status not logged", so it stays neutral/success.
export function isLiveEventError(event: LiveRequestEvent): boolean {
  if (isInteractionEvent(event)) return false;
  if (isRuntimeEvent(event)) return true;
  return event.status >= 400 || (event.status === 0 && event.source !== "log");
}

// liveEventLabel is the one-line status text for a request.
export function liveEventLabel(event: LiveRequestEvent): string {
  if (isInteractionEvent(event)) {
    const label = String(event.targetText || event.targetTag || "element").replace(/\s+/g, " ").trim();
    return `${event.interactionType ?? "click"} "${label.slice(0, 60)}" ${cleanPath(event.path)}`;
  }
  if (isRuntimeEvent(event)) {
    const message = String(event.message || "runtime error").replace(/\s+/g, " ").trim();
    const clipped = message.length > 140 ? `${message.slice(0, 139)}…` : message;
    // Prefer the exact stack-frame line over a script-relative
    // reported line (Feed.vue:86:14, not Feed.vue?t=...:6:18).
    const stackLocation = runtimeStackLocation(event);
    const line = stackLocation?.line || event.line;
    const column = stackLocation?.column || event.column;
    const where = line
      ? ` · ${(event.sourceFile || event.path).split(/[?#]/)[0].split("/").pop()}:${line}${column ? `:${column}` : ""}`
      : "";
    return `Runtime error · ${clipped}${where}`;
  }
  const status = event.status
    ? ` ${event.status}`
    : isLiveEventError(event) ? " 0 network" : "";
  const ms = event.durationMs > 0 ? ` · ${Math.round(event.durationMs)} ms` : "";
  return `${event.method} ${cleanPath(event.path)}${status}${ms}`;
}

// LiveHit is what the graph keeps for one lit block: when it lit, the
// request label for its status line, and whether that request failed.
// Failed hits render red; successful hits render green.
export interface LiveHit {
  at: number;
  label: string;
  ok: boolean;
}

export interface MatchedLiveEvent {
  event: LiveRequestEvent;
  matches: LiveMatch[];
}

function liveEventPriority(event: LiveRequestEvent): number {
  // Error beats success in a mixed batch; among equals an API call is
  // more informative than a module load.
  return (isRuntimeEvent(event) ? 4 : 0)
    + (isLiveEventError(event) ? 2 : 0)
    + (cleanPath(event.path).startsWith("/api/") ? 1 : 0);
}

// buildLiveHits folds one poll batch into per-block hits. A reload can
// land a successful module load and a failed API call for the same
// blocks in one batch (server stopped, client still serving): the error
// must win, in either order, or the failure pulses green.
export function buildLiveHits(
  matched: MatchedLiveEvent[],
  at: number,
): Record<string, LiveHit> {
  const hits: Record<string, LiveHit> = {};
  const priorities = new Map<string, number>();
  for (const { event, matches } of matched) {
    const priority = liveEventPriority(event);
    const hit: LiveHit = { at, label: liveEventLabel(event), ok: !isLiveEventError(event) };
    for (const match of matches) {
      if (!match.blockId) continue;
      const key = `${match.file}::${match.blockId}`;
      if ((priorities.get(key) ?? -1) > priority) continue;
      priorities.set(key, priority);
      hits[key] = hit;
    }
  }
  return hits;
}

// pickLiveChip chooses the batch entry the graph chip reports: a failed
// API call first, then any failure, then a successful API call over a
// module load, then the latest entry.
export function pickLiveChip(matched: MatchedLiveEvent[]): MatchedLiveEvent | null {
  let best: MatchedLiveEvent | null = null;
  let bestPriority = -1;
  for (const entry of matched) {
    const priority = liveEventPriority(entry.event);
    if (priority >= bestPriority) {
      best = entry;
      bestPriority = priority;
    }
  }
  return best;
}



// --- Network inspector ----------------------------------------------------
// Pure detail helpers for the Debugger Network section: filtering,
// status wording, body formatting, and mapping a failed request back to
// the exact editor line (client call site, server handler, or a stack
// frame quoted in the body/logs).

export type NetworkFilter = "all" | "errors" | "api" | "modules";

export function networkEventKind(event: LiveRequestEvent): "api" | "module" | "runtime" | "other" {
  if (isRuntimeEvent(event)) return "runtime";
  const path = cleanPath(event.path);
  if (modulePattern.test(path)) return "module";
  if (path.startsWith("/api/") || path === "/api" || event.source === "browser") return "api";
  return "other";
}

export function filterNetworkEvents(
  events: LiveRequestEvent[],
  filter: NetworkFilter,
): LiveRequestEvent[] {
  const sorted = events.filter((event) => !isInteractionEvent(event))
    .sort((left, right) =>
      String(right.at).localeCompare(String(left.at)) || right.id - left.id);
  if (filter === "all") return sorted;
  if (filter === "errors") return sorted.filter((event) => isLiveEventError(event));
  return sorted.filter((event) => networkEventKind(event) === (filter === "api" ? "api" : "module"));
}

// networkEventKey identifies one row across tabs; source matters because
// preview, browser, and log ids come from different counters.
export function networkEventKey(event: LiveRequestEvent): string {
  return `${event.source}:${event.id}`;
}

// toggleNetworkSelection is click-to-inspect, click-again-to-collapse,
// shared by Monitor, Debugger, and Performance slowest rows.
export function toggleNetworkSelection(
  currentKey: string,
  event: LiveRequestEvent,
): string {
  const key = networkEventKey(event);
  return currentKey === key ? "" : key;
}

export interface DebuggerNetworkScope {
  file: string;
  blockIds?: string[];
}

// debuggerNetworkErrors is the Debugger tab's scoped view: failed
// requests only, and only ones related to the active file or the
// selected node / graph chain. Related means a matched block lives in
// the active file, a matched block is in the chain, a Vite/code error
// loc or stack frame points into the active file, or the failed module
// path itself is the active file. The full list stays in
// Performance ▸ Monitor, beside the route timings.
export function debuggerNetworkErrors(
  events: LiveRequestEvent[],
  files: LiveFile[],
  scope: DebuggerNetworkScope,
): LiveRequestEvent[] {
  const blockIds = new Set(scope.blockIds ?? []);
  return filterNetworkEvents(events, "errors").filter((event) => {
    const matches = matchLiveEvent(event, files);
    if (matches.some((match) =>
      (scope.file && match.file === scope.file)
      || (match.blockId && blockIds.has(match.blockId)))) return true;
    // Exact targets cover Vite loc/frame bodies and stack frames,
    // including a module error whose graph match is another file.
    const targets = networkTargets(event, files);
    if (targets.some((target) =>
      (scope.file && target.file === scope.file)
      || (target.blockId && blockIds.has(target.blockId)))) return true;
    if (!scope.file) return false;
    // Failed module for the active file, even before its blocks load.
    const modulePath = cleanPath(event.path).replace(/^\//, "");
    return networkEventKind(event) === "module"
      && (scope.file === modulePath || scope.file.endsWith(`/${modulePath}`));
  });
}

export interface NetworkRoutePerformance {
  key: string;
  method: string;
  route: string;
  count: number;
  errors: number;
  errorRate: number; // 0..1
  averageMs: number;
  p95Ms: number;
  maxMs: number;
  slowest: LiveRequestEvent | null;
}

// networkRoutePattern folds id-like segments so /api/posts/42 and
// /api/posts/43 aggregate as one route: /api/posts/:id.
export function networkRoutePattern(path: string): string {
  return cleanPath(path).split("/").map((part) =>
    /^\d+$/.test(part)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part)
    || /^[0-9a-f]{16,}$/i.test(part)
      ? ":id"
      : part,
  ).join("/") || "/";
}

function percentile95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)];
}

// networkPerformance aggregates captured requests per method+route for
// the Performance tab. Timings use events that carry a duration; count
// and error rate use every event in the route. Slowest route first.
export function networkPerformance(
  events: LiveRequestEvent[],
): NetworkRoutePerformance[] {
  const groups = new Map<string, LiveRequestEvent[]>();
  for (const event of events) {
    if (isRuntimeEvent(event)) continue;
    const key = `${event.method.toUpperCase()} ${networkRoutePattern(event.path)}`;
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([key, group]) => {
    const durations = group
      .map((event) => event.durationMs)
      .filter((duration) => Number.isFinite(duration) && duration > 0);
    const errors = group.filter((event) => isLiveEventError(event)).length;
    const slowest = group.reduce<LiveRequestEvent | null>((best, event) =>
      !best || event.durationMs > best.durationMs ? event : best, null);
    const [method, ...routeParts] = key.split(" ");
    return {
      key,
      method,
      route: routeParts.join(" "),
      count: group.length,
      errors,
      errorRate: group.length ? errors / group.length : 0,
      averageMs: durations.length
        ? durations.reduce((sum, duration) => sum + duration, 0) / durations.length
        : 0,
      p95Ms: percentile95(durations),
      maxMs: durations.length ? Math.max(...durations) : 0,
      slowest,
    };
  }).sort((left, right) =>
    right.p95Ms - left.p95Ms || right.maxMs - left.maxMs || right.count - left.count);
}

// slowestNetworkEvents is the individual-request list under the route
// table: slowest timed requests first.
export function slowestNetworkEvents(
  events: LiveRequestEvent[],
  limit = 10,
): LiveRequestEvent[] {
  return events
    .filter((event) => !isRuntimeEvent(event)
      && Number.isFinite(event.durationMs) && event.durationMs > 0)
    .sort((left, right) => right.durationMs - left.durationMs || right.id - left.id)
    .slice(0, limit);
}

const statusText: Record<number, string> = {
  0: "Network failure — no response arrived (server stopped, refused, or unreachable).",
  101: "101 Switching Protocols — websocket/HMR upgrade.",
  200: "200 OK — the request succeeded.",
  201: "201 Created — the server created the resource.",
  204: "204 No Content — success with an empty response body.",
  301: "301 Moved Permanently — follow the Location header.",
  302: "302 Found — temporary redirect; follow the Location header.",
  304: "304 Not Modified — cached copy is still current.",
  400: "400 Bad Request — the server rejected the request shape or values. Check the request body.",
  401: "401 Unauthorized — missing or expired sign-in/session.",
  403: "403 Forbidden — signed in, but not allowed to do this.",
  404: "404 Not Found — no route/resource at this path. Check the path and route registration.",
  405: "405 Method Not Allowed — path exists, this HTTP method does not.",
  409: "409 Conflict — the request clashes with current server state.",
  422: "422 Unprocessable Content — well-formed request, invalid values. Check the request body.",
  429: "429 Too Many Requests — rate limited; retry later.",
  500: "500 Internal Server Error — server code threw. Check the response body and server logs/stack trace.",
  502: "502 Bad Gateway — a proxy could not reach the app server (often: server stopped).",
  503: "503 Service Unavailable — server up but not ready/overloaded.",
  504: "504 Gateway Timeout — the app server took too long to answer.",
};

export function statusExplanation(event: LiveRequestEvent): string {
  if (isRuntimeEvent(event)) {
    return `Runtime error in the running app (${event.runtimeKind || "error"}). `
      + "The faulty block and exact source line are below; the stack shows how it was reached.";
  }
  if (event.status === 0 && event.source === "log") {
    return "Status not logged — this request line came from process logs without a status code.";
  }
  if (networkEventKind(event) === "module" && event.status >= 400) {
    return event.status === 404
      ? "404 Not Found — Vite could not find this module. Check the import path."
      : `${event.status} — Vite could not transform/load this module. Check the code error and faulty line below.`;
  }
  return statusText[event.status]
    ?? (event.status >= 500 ? `${event.status} — server-side error. Check the response body and server logs.`
      : event.status >= 400 ? `${event.status} — client/request error. Check path, method, and request body.`
      : event.status >= 300 ? `${event.status} — redirect/cache response.`
      : `${event.status} — successful response.`);
}

// statusMessage is the short detail line: response code and its
// standard message only ("200 OK"), no explanation sentence.
export function statusMessage(event: LiveRequestEvent): string {
  if (isRuntimeEvent(event)) return "Runtime error";
  if (event.status === 0) return "0 Network failure";
  const known = statusText[event.status]?.split(" — ")[0];
  if (known) return known;
  const phrase = event.status >= 500 ? "Server error"
    : event.status >= 400 ? "Client error"
    : event.status >= 300 ? "Redirect"
    : event.status >= 200 ? "Success" : "Response";
  return `${event.status} ${phrase}`;
}

export interface FormattedBody {
  text: string;
  malformed: boolean;
  note: string;
  json: boolean; // highlight with the editor's JSON rules
}

// formatCapturedBody pretty-prints JSON and flags malformed JSON: a body
// declared (or shaped) as JSON that does not parse. Plain text that was
// never meant as JSON is shown as-is, unflagged.
export function formatCapturedBody(
  value: unknown,
  headers?: Record<string, string>,
  malformedFlag = false,
): FormattedBody {
  if (value === undefined) return { text: "", malformed: false, note: "", json: false };
  const contentType = Object.entries(headers ?? {})
    .find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "";
  if (isHtmlBody(value)) {
    return {
      text: htmlBodySummary(value),
      malformed: /json/i.test(contentType) || malformedFlag,
      note: "HTML page where data was expected; summarized here, not dumped. "
        + "The code error section above names the faulty line when known.",
      json: false,
    };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");
    if (looksJson) {
      try {
        return { text: JSON.stringify(JSON.parse(trimmed), null, 2), malformed: false, note: "", json: true };
      } catch (error) {
        return {
          text: value,
          malformed: true,
          note: `Malformed JSON: ${error instanceof Error ? error.message : "does not parse"}`,
          json: true,
        };
      }
    }
    if (malformedFlag || /json/i.test(contentType)) {
      return { text: value, malformed: true, note: `Declared ${contentType || "JSON"} but the body is not valid JSON.`, json: true };
    }
    return { text: value, malformed: false, note: "", json: false };
  }
  const record = plainRecord(value);
  if (record && typeof record.__codecelotTruncated === "string") {
    return {
      text: record.__codecelotTruncated,
      malformed: false,
      note: "Body was truncated at the capture limit; shown raw.",
      json: /^\s*[{[]/.test(record.__codecelotTruncated),
    };
  }
  try {
    return { text: JSON.stringify(value, null, 2) ?? String(value), malformed: malformedFlag, note: malformedFlag ? "Captured as malformed JSON." : "", json: true };
  } catch {
    return { text: String(value), malformed: malformedFlag, note: "", json: false };
  }
}

// bodyExcerpt is the short human part of a body for annotations: an
// error/message field when present, else the first text line.
export function bodyExcerpt(value: unknown, limit = 220): string {
  if (value === undefined) return "";
  if (isHtmlBody(value)) return htmlBodySummary(value);
  const codeError = parseViteErrorBody(value);
  if (codeError?.message && isMeaningfulErrorMessage(codeError.message)) {
    const oneLine = codeError.message.replace(/\s+/g, " ").trim();
    return oneLine.length > limit ? `${oneLine.slice(0, limit - 1)}…` : oneLine;
  }
  const record = plainRecord(value);
  const picked = record
    ? [record.error, record.message, record.detail].find((entry) => typeof entry === "string" && entry.trim())
    : undefined;
  const text = typeof picked === "string" ? picked
    : typeof value === "string" ? value
    : (() => { try { return JSON.stringify(value) ?? ""; } catch { return String(value); } })();
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > limit ? `${oneLine.slice(0, limit - 1)}…` : oneLine;
}

export interface NetworkTarget {
  file: string;
  blockId: string;
  blockName: string;
  line: number; // 1-based file line to highlight; 0 when unknown
  reason: string;
  message?: string; // exact diagnosis when known (type-check fallback)
}

function blockAtLine(entry: LiveFile, line: number): CodeBlock | undefined {
  // Smallest containing block wins: a Vue component block wraps the
  // whole script, the function inside it is the exact frame owner.
  const containing = entry.blocks
    .filter((block) => block.kind !== "import" && line >= block.startLine && line <= block.endLine)
    .sort((left, right) => (left.endLine - left.startLine) - (right.endLine - right.startLine));
  return containing[0] ?? entry.blocks.find((block) => block.kind !== "import");
}

// stackTraceTargets parses stack frames from text (response body, log
// output) and resolves each frame path to a project file + block + line.
// Frames outside the project (node_modules, node internals) are dropped.
export function stackTraceTargets(text: string, files: LiveFile[]): NetworkTarget[] {
  const targets: NetworkTarget[] = [];
  const seen = new Set<string>();
  // Vite HMR stamps module URLs (Feed.vue?t=1797452654542:86:14): the
  // query sits between the extension and the line, and must not stop
  // the frame from parsing — that exact stack line beats any offset
  // guess from the script-relative reported line.
  // Colons stay in the path class: stack URLs carry scheme + port
  // (http://agent-preview-5173.localhost:18080/src/views/Feed.vue).
  const framePattern = /(?:\(|\s|^)((?:[A-Za-z]:)?[^\s()'"?#]+\.(?:[tj]sx?|mjs|cjs|vue|svelte))(?:\?[^\s():'"]*)?:(\d+)(?::(\d+))?\)?/g;
  for (const match of String(text || "").matchAll(framePattern)) {
    const rawPath = match[1].replace(/\\/g, "/").replace(/^file:\/\//, "");
    if (rawPath.includes("/node_modules/") || rawPath.startsWith("node:")) continue;
    const line = Number(match[2]);
    if (!line) continue;
    const best = resolveLiveFile(rawPath, files);
    if (!best) continue;
    const block = blockAtLine(best, line);
    const key = `${best.file}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      file: best.file,
      blockId: block?.id ?? "",
      blockName: block?.name ?? (best.file.split("/").pop() ?? best.file),
      line,
      reason: `stack frame ${best.file}:${line}`,
    });
    if (targets.length >= 8) break;
  }
  return targets;
}

// stackTextOf collects stack-looking text from a captured body: stack /
// error / message string fields, or a plain-text body with frames.
export function stackTextOf(value: unknown): string {
  if (typeof value === "string") return value;
  const record = plainRecord(value);
  if (!record) return "";
  return [
    record.stack, record.error, record.message, record.detail,
    stackTextOf(record.err),
    typeof record.error === "object" ? stackTextOf(record.error) : "",
  ]
    .filter((entry): entry is string => typeof entry === "string" && Boolean(entry))
    .join("\n");
}

// --- Vite / code errors ---------------------------------------------------
// A failed module load (GET /src/views/Feed.vue 500) carries the real
// diagnosis in its body or the dev-server log: message, plugin, frame,
// and loc { file, line, column }. Shapes seen in the wild: a plain
// object, { err: {...} } HMR payloads, the HTML error-overlay page with
// the payload embedded as JSON, and plain text with a code frame.
// Parse all of them to one shape so the detail view and the editor
// annotation can name the exact faulty line.
export interface CodeErrorFrame {
  frame: string;
  file: string; // raw path from the frame header, "" when none
  line: number; // exact line from header loc / marker, 0 when unmarked
  column: number;
  startLine: number; // first numbered line in the frame
  endLine: number; // last numbered line in the frame
}

export interface CodeErrorLocation {
  file: string;
  line: number;
  column: number;
}

export interface CodeErrorInfo {
  message: string;
  file: string; // raw path as reported; resolve against project files
  line: number; // 1-based, 0 when unknown
  column: number;
  frame: string; // all frames joined, for simple display
  frames: CodeErrorFrame[]; // every frame in the payload, in order
  locations: CodeErrorLocation[]; // every file:line:col in the payload
  stack: string;
  plugin: string;
}

function cleanErrorText(text: string): string {
  return String(text || "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\r\n?/g, "\n");
}

// isMeaningfulErrorMessage rejects source lines ("try {", "}", a frame
// row) masquerading as a diagnosis in annotations.
export function isMeaningfulErrorMessage(message: string): boolean {
  const text = String(message || "").trim();
  if (text.length < 4) return false;
  if (/^(?:try|catch|finally|else|do)\s*\{?$/.test(text)) return false;
  if (/^[{}();]+$/.test(text)) return false;
  if (/^>?\s*\d+\s*[|│]/.test(text)) return false;
  if (/^(?:import|export|const|let|var|function|return|await|throw)\b/.test(text)
    && !/error|failed|cannot|not assignable/i.test(text)) return false;
  if (/^<\/?[a-z][^>]*>$/i.test(text)) return false;
  return true;
}

// htmlToText keeps <pre> diagnosis text, drops style/script payloads
// (the embedded payload is parsed before this runs).
function htmlToText(text: string): string {
  // Only a real HTML document is stripped: a plain-text overlay's
  // template frame legitimately contains <v-btn> source lines.
  if (!/<(?:html|head|body|style|script)\b/i.test(text)) return text;
  return text
    .replace(/<style\b[\s\S]*?<\/style>/gi, "\n")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|pre|li|h\d|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n");
}

// framesFromText reads every code frame in a payload. Vite/Vue
// overlays can carry two: the script frame around the faulty line
// (112-116, often unmarked) and a template frame for the reported
// loc (28-32, caret marked). Both are kept, in payload order:
//   112 |   } catch { ... }
// > 114 |   loading.value = "potato";
//       |                     ^
function framesFromText(text: string): CodeErrorFrame[] {
  const lines = text.split("\n");
  // Babel/Vue: "> 114 | code" + caret. esbuild: "114 │ code".
  // Checker: "114 code" + "    ~~~~~" underline. Only a marked line
  // (>, caret, or underline) or a header loc is exact; the first
  // context line of an unmarked frame is not.
  const frameLine = /^\s*(>?)\s*(\d+)\s*(?:[|│:]\s?|\s{1,})(.*)$/;
  const underline = /^\s*(?:[|│]\s*)?[\^~]{1,}\s*$/;
  const headerLoc = new RegExp(
    String.raw`^\s*(${String.raw`[^\s():'"<>]+\.(?:[tj]sx?|mjs|cjs|vue|svelte)`})(?::(\d+)(?::(\d+))?)?\s*$`,
  );
  const frames: CodeErrorFrame[] = [];
  let group: string[] = [];
  let header = "";
  let headerFile = "";
  let headerLine = 0;
  let headerColumn = 0;
  let marked = 0;
  let lastNumbered = 0;
  let startLine = 0;
  let endLine = 0;
  const flush = () => {
    if (!group.length) return;
    frames.push({
      frame: (header ? [header, ...group] : group).join("\n"),
      file: headerFile,
      line: headerLine || marked,
      column: headerColumn,
      startLine,
      endLine,
    });
    group = []; header = ""; headerFile = "";
    headerLine = 0; headerColumn = 0; marked = 0;
    lastNumbered = 0; startLine = 0; endLine = 0;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(frameLine);
    const hasPipe = /^\s*>?\s*\d+\s*[|│]/.test(line);
    const nextUnderline = underline.test(lines[index + 1] ?? "");
    if (match && (hasPipe || match[1] === ">" || nextUnderline)) {
      if (!group.length) {
        // A path header directly above the frame names its file and,
        // when present, the exact loc the frame illustrates.
        const above = (lines[index - 1] ?? "").trim();
        const headerMatch = above.match(headerLoc);
        if (headerMatch && !headerMatch[1].includes("/node_modules/")) {
          header = above;
          headerFile = headerMatch[1];
          headerLine = Number(headerMatch[2] ?? 0);
          headerColumn = Number(headerMatch[3] ?? 0);
        }
      }
      group.push(line);
      lastNumbered = Number(match[2]);
      if (!startLine) startLine = lastNumbered;
      endLine = lastNumbered;
      if (match[1] === ">" || nextUnderline) marked = lastNumbered;
    } else if (underline.test(line) && group.length) {
      group.push(line);
      if (!marked) marked = lastNumbered;
    } else if (group.length) {
      flush();
    }
  }
  flush();
  // The same frame can arrive twice (message + frame field): dedupe.
  const seen = new Set<string>();
  return frames.filter((entry) => {
    const key = entry.frame.replace(/\s+/g, " ").trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// mergeFrames dedupes frames collected from several payload fields.
function mergeFrames(...lists: CodeErrorFrame[][]): CodeErrorFrame[] {
  const seen = new Set<string>();
  const merged: CodeErrorFrame[] = [];
  for (const entry of lists.flat()) {
    const numbered = entry.frame.split("\n")
      .filter((line) => /^\s*>?\s*\d+\s*[|│]/.test(line) || /^\s*[|│]\s*[\^~]+\s*$/.test(line))
      .join("\n").replace(/\s+/g, " ").trim();
    const key = numbered || entry.frame.replace(/\s+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged;
}

// frameFromText is the single-frame view older callers expect: the
// first marked frame's line, else the first frame with no exact line.
function frameFromText(text: string): { frame: string; line: number } {
  const frames = framesFromText(text);
  const marked = frames.find((entry) => entry.line > 0);
  return {
    frame: frames.map((entry) => entry.frame).join("\n\n"),
    line: marked?.line ?? 0,
  };
}

const codeFilePattern = String.raw`[^\s()'"<>?#]+\.(?:[tj]sx?|mjs|cjs|vue|svelte)(?:\?[^\s():'"<>]*)?`;

// locationFromText reads "File: /app/.../Feed.vue:114:23", esbuild's
// "src/views/Feed.vue:114:23:", and stack-frame paths.
function locationFromText(text: string): { file: string; line: number; column: number } {
  const patterns = [
    new RegExp(String.raw`(?:^|\n)\s*(?:File|file|Location|location):\s*(${codeFilePattern}):(\d+)(?::(\d+))?`),
    // Checker: client/src/views/Feed.vue:114:19 - error TS2322: ...
    new RegExp(String.raw`(?:^|\n)\s*(${codeFilePattern}):(\d+):(\d+)\s*-\s*error\b`),
    // Checker alt: Feed.vue(114,19): error TS2322
    new RegExp(String.raw`(${codeFilePattern})\((\d+),(\d+)\)\s*:\s*error\b`),
    new RegExp(String.raw`(?:^|\n)\s*(${codeFilePattern}):(\d+):(\d+):`),
    new RegExp(String.raw`\bat\s+[^\n()]*\((${codeFilePattern}):(\d+)(?::(\d+))?\)`),
    new RegExp(String.raw`(?:\(|\s|^)(${codeFilePattern}):(\d+)(?::(\d+))?\)?`),
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(new RegExp(pattern.source, "g"))) {
      if (match[1].includes("/node_modules/")) continue;
      return { file: match[1].split(/[?#]/)[0], line: Number(match[2]), column: Number(match[3] ?? 0) };
    }
  }
  // JSON-ish loc embedded in text: "loc":{"file":"...","line":114}
  const loc = text.match(/"?loc"?\s*:\s*\{[^}]*\}/);
  if (loc) {
    const line = loc[0].match(/"?line"?\s*:\s*(\d+)/);
    const column = loc[0].match(/"?column"?\s*:\s*(\d+)/);
    const file = loc[0].match(/"?(?:file|path|filename)"?\s*:\s*"([^"]+)"/);
    if (line) return { file: file?.[1] ?? "", line: Number(line[1]), column: Number(column?.[1] ?? 0) };
  }
  return { file: "", line: 0, column: 0 };
}

// locationsFromText reads every file:line:col in a payload (frame
// headers, checker lines, stack frames), deduped, node_modules out.
function locationsFromText(text: string): CodeErrorLocation[] {
  const pattern = new RegExp(String.raw`(${codeFilePattern}):(\d+)(?::(\d+))?`, "g");
  const seen = new Set<string>();
  const locations: CodeErrorLocation[] = [];
  for (const match of text.matchAll(pattern)) {
    if (match[1].includes("/node_modules/")) continue;
    const location = {
      file: match[1].split(/[?#]/)[0],
      line: Number(match[2]),
      column: Number(match[3] ?? 0),
    };
    if (!location.line) continue;
    const key = `${location.file}:${location.line}:${location.column}`;
    if (seen.has(key)) continue;
    seen.add(key);
    locations.push(location);
  }
  return locations;
}

function mergeLocations(...lists: CodeErrorLocation[][]): CodeErrorLocation[] {
  const seen = new Set<string>();
  const merged: CodeErrorLocation[] = [];
  for (const entry of lists.flat()) {
    const key = `${entry.file}:${entry.line}:${entry.column}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged;
}

// messageFromText picks the human first line out of Vite/log text.
function messageFromText(text: string): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const prefixed = line.match(
      /^(?:\[vite\]\s*)?(?:Internal server error|Pre-transform error|Transform error|Error)[:\s]+(.+)$/i,
    ) ?? line.match(/^(?:✘\s*)?\[ERROR\]\s*(.+)$/);
    if (prefixed && isMeaningfulErrorMessage(prefixed[1])) return prefixed[1].trim().slice(0, 300);
  }
  // Diagnostic lines beat generic first lines.
  for (const line of lines) {
    const diagnostic = line.match(/error\s+TS\d+:\s*(.+)$/i)
      ?? line.match(/^(.*(?:not assignable|cannot find|is not defined|unexpected token|failed to (?:parse|transform|compile)|syntaxerror|typeerror|referenceerror).*)$/i);
    if (diagnostic && isMeaningfulErrorMessage(diagnostic[1])) {
      return diagnostic[1].replace(/^\[vite\]\s*/i, "").slice(0, 300);
    }
  }
  for (const line of lines) {
    if (/^>?\s*\d+\s*[|│]/.test(line) || /^[|│]?\s*[\^~]+$/.test(line)) continue;
    if (/^\d+\s+\S.*[;{}]$/.test(line)) continue; // checker frame row
    if (/^(?:File|Plugin|Location):/i.test(line)) continue;
    if (new RegExp(String.raw`^${codeFilePattern}:\d+`).test(line)) continue;
    if (/^at\s+/.test(line)) continue;
    if (!isMeaningfulErrorMessage(line)) continue;
    if (/transform failed/i.test(line)) continue;
    if (/^(?:document\.|window\.|new ErrorOverlay|ErrorOverlay\()/.test(line)) continue;
    return line.replace(/^\[vite\]\s*/i, "").slice(0, 300);
  }
  return "";
}

// parseViteErrorText parses plain-text / log Vite errors.
export function parseViteErrorText(text: string, fallbackFile = ""): CodeErrorInfo | null {
  const cleaned = cleanErrorText(text);
  if (!cleaned.trim()) return null;
  const embedded = embeddedCodeError(cleaned, fallbackFile);
  const plain = htmlToText(cleaned);
  if (embedded && (embedded.line || isMeaningfulErrorMessage(embedded.message))) {
    // The rendered page text can carry frames the payload fields
    // split apart; keep every frame/location from both.
    const frames = mergeFrames(embedded.frames, framesFromText(plain));
    return {
      ...embedded,
      frame: frames.map((entry) => entry.frame).join("\n\n") || embedded.frame,
      frames,
      locations: mergeLocations(embedded.locations, locationsFromText(plain)),
    };
  }
  const location = locationFromText(plain);
  const frames = mergeFrames(framesFromText(plain), embedded?.frames ?? []);
  const frame = frameFromText(plain);
  const plugin = plain.match(/(?:^|\n)\s*Plugin:\s*([^\n]+)/)?.[1]?.trim()
    ?? plain.match(/\[plugin:([^\]]+)\]/)?.[1]?.trim() ?? "";
  const message = messageFromText(plain) || (embedded?.message ?? "");
  const line = location.line || frame.line;
  if (!message && !line && !frame.frame) return null;
  return {
    message,
    file: location.file || embedded?.file || (line ? fallbackFile : ""),
    line,
    column: location.column || (embedded?.column ?? 0),
    frame: frames.map((entry) => entry.frame).join("\n\n") || frame.frame || (embedded?.frame ?? ""),
    frames,
    locations: mergeLocations(locationsFromText(plain), embedded?.locations ?? []),
    stack: /\bat\s+\S+/.test(plain) ? plain.trim().slice(0, 4000) : (embedded?.stack ?? ""),
    plugin: plugin || (embedded?.plugin ?? ""),
  };
}

// balancedJsonObject extracts the {...} starting at start, honouring
// strings, so an embedded overlay payload can be JSON.parsed.
function balancedJsonObject(text: string, start: number): string {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (character === "\\") index += 1;
      else if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return "";
}

// jsStringField reads one string field from a JS object literal
// (unquoted keys, single quotes, undefined neighbours) that JSON.parse
// refuses. Returns "" when absent.
function jsStringField(text: string, name: string): string {
  const key = new RegExp(String.raw`(?:"${name}"|'${name}'|\b${name})\s*:\s*`);
  const at = text.search(key);
  if (at < 0) return "";
  let index = at + text.slice(at).match(key)![0].length;
  const quote = text[index];
  if (quote !== '"' && quote !== "'" && quote !== "`") return "";
  index += 1;
  let out = "";
  while (index < text.length) {
    const character = text[index];
    if (character === "\\") {
      const next = text[index + 1] ?? "";
      if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else if (next === "r") out += "\r";
      else if (next === "u" && /^[0-9a-f]{4}$/i.test(text.slice(index + 2, index + 6))) {
        out += String.fromCharCode(Number.parseInt(text.slice(index + 2, index + 6), 16));
        index += 4;
      } else out += next;
      index += 2;
    } else if (character === quote) break;
    else { out += character; index += 1; }
  }
  return out;
}

// codeErrorFromJsLiteral extracts the diagnosis fields directly when
// the overlay payload is a JS literal, not strict JSON.
function codeErrorFromJsLiteral(text: string, fallbackFile: string): CodeErrorInfo | null {
  const message = jsStringField(text, "message");
  const frameText = jsStringField(text, "frame") || jsStringField(text, "codeFrame");
  const stack = jsStringField(text, "stack");
  const plugin = jsStringField(text, "plugin") || jsStringField(text, "pluginName");
  let file = jsStringField(text, "id") || jsStringField(text, "file");
  let line = 0;
  let column = 0;
  const locAt = text.search(/\bloc\s*:\s*\{/);
  if (locAt >= 0) {
    const brace = text.indexOf("{", locAt);
    const locText = balancedJsonObject(text, brace);
    file = jsStringField(locText, "file") || file;
    line = Number(locText.match(/\bline\s*:\s*(\d+)/)?.[1] ?? 0);
    column = Number(locText.match(/\bcolumn\s*:\s*(\d+)/)?.[1] ?? 0);
  }
  const frames = mergeFrames(
    framesFromText(frameText), framesFromText(message), framesFromText(stack),
  );
  const frame = frameText ? frameFromText(frameText) : { frame: "", line: 0 };
  if (!line) line = frame.line || frames.find((entry) => entry.line > 0)?.line || 0;
  if (!line) {
    const location = locationFromText(`${message}\n${stack}`);
    if (location.line) { file = file || location.file; line = location.line; column = column || location.column; }
  }
  if (!message && !frameText && !line) return null;
  return {
    message: (isMeaningfulErrorMessage(message) ? messageFromText(message) || message : messageFromText(stack)).slice(0, 300),
    file: file || (line ? fallbackFile : ""),
    line, column,
    frame: frames.map((entry) => entry.frame).join("\n\n")
      || frameText || frame.frame || (message ? frameFromText(message).frame : ""),
    frames,
    locations: mergeLocations(
      locationsFromText(message), locationsFromText(frameText), locationsFromText(stack),
      line ? [{ file: file || fallbackFile, line, column }] : [],
    ),
    stack: stack.slice(0, 4000),
    plugin,
  };
}

// embeddedCodeError finds the payload inside Vite's HTML error page:
// new ErrorOverlay({ message, stack, id, frame, loc }) and friends.
function embeddedCodeError(text: string, fallbackFile: string): CodeErrorInfo | null {
  const markers = ["ErrorOverlay(", '"err":', "'err':", "err:", '"payload":', "payload:", "__vite__error", "createErrorOverlay("];
  for (const marker of markers) {
    let from = 0;
    while (from < text.length) {
      const at = text.indexOf(marker, from);
      if (at < 0) break;
      const brace = text.indexOf("{", at + marker.length);
      if (brace < 0) break;
      const json = balancedJsonObject(text, brace);
      if (json) {
        try {
          const parsed = JSON.parse(json) as unknown;
          const info = codeErrorFromRecord(parsed, 0, fallbackFile);
          if (info && (info.line || isMeaningfulErrorMessage(info.message))) return info;
        } catch { /* JS literal: extract fields below */ }
        const literal = codeErrorFromJsLiteral(json, fallbackFile);
        if (literal && (literal.line || isMeaningfulErrorMessage(literal.message))) return literal;
      }
      from = at + marker.length;
    }
  }
  const jsonParse = text.match(/JSON\.parse\(("(?:\\.|[^"\\])*")\)/);
  if (jsonParse) {
    try {
      const inner = JSON.parse(jsonParse[1]) as string;
      return parseViteErrorBody(inner, fallbackFile);
    } catch { /* not embedded JSON */ }
  }
  // Any embedded object carrying message + loc/frame/plugin.
  if (/"message"\s*:/.test(text) && /"(?:loc|frame|plugin)"\s*:/.test(text)) {
    const literal = codeErrorFromJsLiteral(text, fallbackFile);
    if (literal && (literal.line || isMeaningfulErrorMessage(literal.message))) return literal;
  }
  return null;
}

function stringField(record: Record<string, unknown>, names: string[]): string {
  for (const name of names) {
    if (typeof record[name] === "string" && record[name].trim()) return record[name];
  }
  return "";
}

function numberField(record: Record<string, unknown>, names: string[]): number {
  for (const name of names) {
    const value = Number(record[name]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

// codeErrorFromRecord reads { message, stack, id, frame, plugin,
// loc: { file, line, column } } and nested { err } / { error } shapes.
function codeErrorFromRecord(
  value: unknown,
  depth: number,
  fallbackFile: string,
): CodeErrorInfo | null {
  if (depth > 4) return null;
  if (typeof value === "string") return parseViteErrorText(value, fallbackFile);
  if (Array.isArray(value)) {
    for (const entry of value) {
      const info = codeErrorFromRecord(entry, depth + 1, fallbackFile);
      if (info) return info;
    }
    return null;
  }
  const record = plainRecord(value);
  if (!record) return null;
  if (typeof record.__codecelotTruncated === "string") {
    return parseViteErrorText(record.__codecelotTruncated, fallbackFile);
  }
  for (const key of ["err", "error", "payload", "cause"]) {
    const nested = record[key];
    if (nested && typeof nested === "object") {
      const info = codeErrorFromRecord(nested, depth + 1, fallbackFile);
      if (info && (info.line || info.message)) return info;
    }
  }
  const loc = plainRecord(record.loc) ?? plainRecord(record.location)
    ?? plainRecord(record.position) ?? plainRecord(record.range) ?? {};
  const locStart = plainRecord(loc.start) ?? {};
  let file = stringField(record, ["file", "id", "path", "filename"])
    || stringField(loc, ["file", "path", "filename"]);
  let line = numberField(loc, ["line", "lineno", "lineNumber"])
    || numberField(locStart, ["line", "lineno", "lineNumber"])
    || numberField(record, ["line", "lineno", "lineNumber"]);
  let column = numberField(loc, ["column", "col", "columnNumber"])
    || numberField(locStart, ["column", "col", "columnNumber"])
    || numberField(record, ["column", "col", "columnNumber"]);
  if (typeof record.loc === "string") {
    const location = locationFromText(record.loc);
    if (location.line) { file = file || location.file; line = line || location.line; column = column || location.column; }
  }
  if (Array.isArray(record.loc) && Number(record.loc[0]) > 0) {
    line = line || Number(record.loc[0]);
    column = column || Number(record.loc[1] ?? 0);
  }
  const fileLocation = file.match(new RegExp(String.raw`^(${codeFilePattern}):(\d+)(?::(\d+))?$`));
  if (fileLocation) {
    file = fileLocation[1];
    line = line || Number(fileLocation[2]);
    column = column || Number(fileLocation[3] ?? 0);
  }
  const rawMessage = stringField(record, ["message", "errorMessage", "title"])
    || (typeof record.error === "string" ? record.error : "");
  const message = isMeaningfulErrorMessage(rawMessage)
    ? messageFromText(rawMessage) || rawMessage.split("\n")[0]
    : "";
  const stack = stringField(record, ["stack"]);
  const frameText = stringField(record, ["frame", "codeFrame"]);
  // The message itself can be the whole overlay text (script frame +
  // template frame); the frame field often holds only one of them.
  const frames = mergeFrames(
    framesFromText(rawMessage), framesFromText(frameText), framesFromText(stack),
  );
  const frame = frameText ? frameFromText(frameText) : { frame: "", line: 0 };
  if (!line && frame.line) line = frame.line;
  if (!line) line = frames.find((entry) => entry.line > 0)?.line ?? 0;
  if (!line && rawMessage) {
    const messageFrame = frameFromText(rawMessage);
    if (messageFrame.line) line = messageFrame.line;
    const location = locationFromText(rawMessage);
    if (location.line) {
      file = file || location.file;
      line = location.line;
      column = column || location.column;
    }
  }
  if (!line && stack) {
    const location = locationFromText(stack);
    if (location.line) {
      file = file || location.file;
      line = location.line;
      column = column || location.column;
    }
  }
  if (!rawMessage && !stack && !frameText && !line) return null;
  return {
    message: (message || messageFromText(stack)).slice(0, 300),
    file: file || (line ? fallbackFile : ""),
    line,
    column,
    frame: frames.map((entry) => entry.frame).join("\n\n")
      || frameText || frame.frame || (rawMessage ? frameFromText(rawMessage).frame : ""),
    frames,
    locations: mergeLocations(
      locationsFromText(rawMessage), locationsFromText(frameText), locationsFromText(stack),
      line ? [{ file: file || fallbackFile, line, column }] : [],
    ),
    stack: stack.slice(0, 4000),
    plugin: stringField(record, ["plugin", "pluginName"]),
  };
}

// parseViteErrorBody parses a captured response/request body of any
// shape: object, JSON string, HTML overlay page, or plain text.
export function parseViteErrorBody(value: unknown, fallbackFile = ""): CodeErrorInfo | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return codeErrorFromRecord(JSON.parse(trimmed) as unknown, 0, fallbackFile);
      } catch { /* fall through to text */ }
    }
    return parseViteErrorText(value, fallbackFile);
  }
  return codeErrorFromRecord(value, 0, fallbackFile);
}

// codeErrorForEvent is the parsed code error for one request: captured
// body first, then relevant dev-server log text. Module events pass
// their path as the fallback file for frame-only errors.
export function codeErrorForEvent(
  event: LiveRequestEvent,
  extraText = "",
): CodeErrorInfo | null {
  if (isRuntimeEvent(event)) {
    const stackLocation = runtimeStackLocation(event);
    const line = stackLocation?.line || event.line || 0;
    const column = stackLocation?.column || event.column || 0;
    const sourceFile = (event.sourceFile || event.path).split(/[?#]/)[0];
    return {
      message: event.message ?? "",
      file: sourceFile,
      line,
      column,
      frame: "",
      frames: [],
      locations: line
        ? [{ file: sourceFile, line, column }]
        : [],
      stack: event.stack ?? "",
      plugin: "",
    };
  }
  const fallback = networkEventKind(event) === "module" ? cleanPath(event.path) : "";
  const fromBody = parseViteErrorBody(event.responseBody, fallback)
    ?? parseViteErrorBody(event.requestBody, fallback);
  const fromLogs = extraText ? parseViteErrorText(extraText, fallback) : null;
  if (!fromBody) return fromLogs;
  if (!fromLogs) return fromBody;
  return {
    message: (isMeaningfulErrorMessage(fromBody.message) ? fromBody.message : "") || fromLogs.message || fromBody.message,
    file: fromBody.file || fromLogs.file,
    line: fromBody.line || fromLogs.line,
    column: fromBody.column || fromLogs.column,
    frame: mergeFrames(fromBody.frames, fromLogs.frames)
      .map((entry) => entry.frame).join("\n\n") || fromBody.frame || fromLogs.frame,
    frames: mergeFrames(fromBody.frames, fromLogs.frames),
    locations: mergeLocations(fromBody.locations, fromLogs.locations),
    stack: fromBody.stack || fromLogs.stack,
    plugin: fromBody.plugin || fromLogs.plugin,
  };
}

// resolveLiveFile maps a reported path (/app/client/src/views/Feed.vue,
// /src/views/Feed.vue, file://..., /@fs/...) to a project file. Longest
// suffix wins; a unique basename is the last resort.
function resolveLiveFile(rawPath: string, files: LiveFile[]): LiveFile | undefined {
  let raw = cleanErrorText(rawPath).trim().replace(/\\/g, "/");
  try { raw = decodeURIComponent(raw); } catch { /* keep raw */ }
  raw = raw.replace(/^file:\/\//, "").split(/[?#]/)[0];
  if (/^https?:\/\//i.test(raw)) {
    try { raw = new URL(raw).pathname; } catch { /* keep raw */ }
  }
  raw = raw.replace(/^\/@fs\//, "/").replace(/^\.\//, "");
  if (!raw || raw.includes("/node_modules/") || raw.startsWith("node:")) return undefined;
  const bare = raw.replace(/^\//, "");
  let best: LiveFile | undefined;
  for (const entry of files) {
    if (raw === entry.file || raw.endsWith(`/${entry.file}`)
      || entry.file.endsWith(`/${bare}`) || entry.file === bare) {
      if (!best || entry.file.length > best.file.length) best = entry;
    }
  }
  if (best) return best;
  const base = bare.split("/").pop() ?? "";
  const candidates = files.filter((entry) => entry.file.split("/").pop() === base);
  return candidates.length === 1 ? candidates[0] : undefined;
}

// scriptLineRanges lists the <script> sections of a Vue/Svelte file
// as whole-file line ranges, so a target line can be classed as
// script (code) or template.
function scriptLineRanges(entry: LiveFile): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const lines = entry.text.split("\n");
  let open = 0;
  lines.forEach((line, index) => {
    if (!open && /<script\b[^>]*>/.test(line)) open = index + 1;
    else if (open && /<\/script>/.test(line)) {
      ranges.push([open, index + 1]);
      open = 0;
    }
  });
  if (open) ranges.push([open, lines.length]);
  return ranges;
}

function lineKind(entry: LiveFile, line: number): "script" | "template" | "code" {
  if (!/\.(?:vue|svelte)$/i.test(entry.file)) return "code";
  return scriptLineRanges(entry).some(([from, to]) => line >= from && line <= to)
    ? "script" : "template";
}

// runtimeStackLocation reads the exact line/column for the reported
// source file out of the stack text. Browsers report a runtime error
// in a .vue file at a script-relative line (Feed.vue?t=...:6:18) while
// the setup stack frame carries the whole-file line
// (Feed.vue?t=...:86:14) — the HMR query stamp sits between the file
// name and the line in both.
function runtimeStackLocation(
  event: LiveRequestEvent,
): { line: number; column: number } | null {
  const base = (event.sourceFile || event.path).split(/[?#]/)[0].split("/").pop() ?? "";
  if (!base || !event.stack) return null;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}(?:\\?[^\\s():]*)?:(\\d+)(?::(\\d+))?`, "g");
  const matches = [...event.stack.matchAll(pattern)]
    .map((match) => ({ line: Number(match[1]), column: Number(match[2] ?? 0) }))
    .filter((location) => location.line > 0);
  // The throw frame is first in the stack: that is the exact line,
  // ahead of any caller frames in the same file.
  return matches[0] ?? null;
}

// runtimeScriptRange is the <script setup> section when present, else
// the first <script> section: setup code is where runtime errors in a
// component originate.
function runtimeScriptRange(entry: LiveFile): [number, number] | undefined {
  const lines = entry.text.split("\n");
  let open = 0;
  let openIsSetup = false;
  let first: [number, number] | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!open) {
      const tag = line.match(/<script\b[^>]*>/);
      if (tag) {
        open = index + 1;
        openIsSetup = /\bsetup\b/.test(tag[0]);
      }
    } else if (/<\/script>/.test(line)) {
      const range: [number, number] = [open, index + 1];
      if (openIsSetup) return range;
      first ??= range;
      open = 0;
      openIsSetup = false;
    }
  }
  if (open) {
    const range: [number, number] = [open, lines.length];
    if (openIsSetup) return range;
    first ??= range;
  }
  return first;
}

// sectionLineRanges lists one SFC section's whole-file line ranges.
function sectionLineRanges(entry: LiveFile, tag: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const lines = entry.text.split("\n");
  let open = 0;
  lines.forEach((line, index) => {
    if (!open && new RegExp(`<${tag}\\b[^>]*>`).test(line)) open = index + 1;
    else if (open && new RegExp(`</${tag}>`).test(line)) {
      ranges.push([open, index + 1]);
      open = 0;
    }
  });
  if (open) ranges.push([open, lines.length]);
  return ranges;
}

// templateRuntimeTargets maps a Vue render error naming _ctx.<name>
// (compiled template code) back to the template line using <name>.
// The render stack frame points at end-of-file (past </script>), so
// it must never be the annotation. A commented-out or missing script
// declaration is the secondary target / named in the reason.
function templateRuntimeTargets(
  event: LiveRequestEvent,
  files: LiveFile[],
): NetworkTarget[] {
  const text = `${event.message ?? ""}\n${event.stack ?? ""}`;
  const context = text.match(/(?:_ctx|\$setup)\.([A-Za-z_$][\w$]*)/);
  if (!context) return [];
  const name = context[1];
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const property = text.match(/can't access property "([^"]+)"/i)?.[1]
    ?? text.match(/Cannot read propert(?:y|ies) of undefined \(reading '([^']+)'\)/)?.[1]
    ?? text.match(new RegExp(`(?:_ctx|\\$setup)\\.${escapedName}\\.([A-Za-z_$][\\w$]*)`))?.[1]
    ?? "";
  const stackFile = stackTraceTargets(event.stack ?? "", files)[0]?.file ?? "";
  const entry = resolveLiveFile(event.sourceFile || event.path, files)
    ?? files.find((file) => file.file === stackFile);
  if (!entry || !/\.vue$/i.test(entry.file)) return [];
  const lines = entry.text.split("\n");
  const scriptRanges = scriptLineRanges(entry);
  const styleRanges = sectionLineRanges(entry, "style");
  const inRanges = (ranges: Array<[number, number]>, line: number) =>
    ranges.some(([from, to]) => line >= from && line <= to);
  const usagePattern = property
    ? new RegExp(`\\b${escapedName}\\s*\\.\\s*${property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`)
    : new RegExp(`\\b${escapedName}\\b`);
  const namePattern = new RegExp(`\\b${escapedName}\\b`);
  const templateLines = lines
    .map((lineText, index) => ({ lineText, line: index + 1 }))
    .filter(({ lineText, line }) => !inRanges(scriptRanges, line)
      && !inRanges(styleRanges, line)
      && !/^\s*<!--/.test(lineText));
  const usage = templateLines.find(({ lineText }) => usagePattern.test(lineText))
    ?? templateLines.find(({ lineText }) => namePattern.test(lineText));
  let commentedLine = 0;
  let declaredLine = 0;
  for (const [from, to] of scriptRanges) {
    for (let line = from; line <= to; line += 1) {
      const lineText = lines[line - 1] ?? "";
      if (!commentedLine && new RegExp(
        `^\\s*(?://+|/\\*+|\\*)\\s*(?:export\\s+)?(?:const|let|var|function|class)\\s+${escapedName}\\b`,
      ).test(lineText)) commentedLine = line;
      if (!declaredLine && (new RegExp(
        `^\\s*(?:export\\s+)?(?:const|let|var|function|class)\\s+${escapedName}\\b`,
      ).test(lineText)
        || new RegExp(`^\\s*(?:const|let|var)\\s*\\{[^}]*\\b${escapedName}\\b`).test(lineText)
        || new RegExp(`^\\s*import\\b[^;]*\\b${escapedName}\\b[^;]*\\bfrom\\b`).test(lineText))) {
        declaredLine = line;
      }
    }
  }
  const base = (entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
  const component = entry.blocks.find((block) =>
    block.name.toLowerCase() === base.toLowerCase());
  const declarationNote = commentedLine
    ? `its declaration is commented out at line ${commentedLine}`
    : declaredLine
      ? `it is declared at line ${declaredLine} but undefined at render`
      : "no declaration for it exists in the script";
  const targets: NetworkTarget[] = [];
  if (usage) {
    targets.push({
      file: entry.file,
      blockId: component?.id ?? "",
      blockName: component?.name ?? base,
      line: usage.line,
      reason: `template uses ${name}${property ? `.${property}` : ""} `
        + `but ${name} is undefined: ${declarationNote}`,
      message: event.message,
    });
  }
  const secondaryLine = commentedLine || declaredLine;
  if (secondaryLine && secondaryLine !== usage?.line) {
    targets.push({
      file: entry.file,
      blockId: component?.id ?? "",
      blockName: name,
      line: secondaryLine,
      reason: commentedLine
        ? `declaration of ${name} is commented out here`
        : `${name} is declared here but undefined at render`,
      message: event.message,
    });
  }
  return targets;
}

// isEndOfFileLine reports a target on the closing </script> / last
// line: a compiled render frame, never a useful annotation.
function isEndOfFileLine(files: LiveFile[], target: NetworkTarget): boolean {
  const entry = files.find((file) => file.file === target.file);
  if (!entry) return false;
  const lines = entry.text.split("\n");
  if (target.line >= lines.length) return true;
  return /^<\/script>$/.test((lines[target.line - 1] ?? "").trim())
    && lines.slice(target.line).every((line) => !line.trim());
}

// undefinedIdentifierName reads the missing name out of a runtime
// ReferenceError: "useAuuuuuuuth is not defined" (Firefox/Chrome),
// "Can't find variable: useAuuuuuuuth" (Safari), or a TDZ access.
function undefinedIdentifierName(event: LiveRequestEvent): string {
  const text = event.message || (event.stack ?? "").split("\n")[0] || "";
  return text.match(/\b([A-Za-z_$][\w$]*)\s+is not defined\b/)?.[1]
    ?? text.match(/Can't find variable:\s*([A-Za-z_$][\w$]*)/)?.[1]
    ?? text.match(/Cannot access '([A-Za-z_$][\w$]*)' before initialization/)?.[1]
    ?? "";
}

// identifierRuntimeTarget finds the exact script line using the
// undefined identifier. Live: useAuuuuuuuth sits on line 86, but the
// reported Feed.vue:9:18 mapped by <script> offset (79 + 9) onto
// posts at line 88. The identifier occurrence is exact evidence; the
// stack/offset line only anchors which occurrence to pick when the
// name is used more than once (nearest wins, earlier breaks ties).
// Imports, comments, strings, property names, and the declaration
// name itself are not usages.
function identifierRuntimeTarget(
  event: LiveRequestEvent,
  files: LiveFile[],
  fallback: NetworkTarget | null,
): NetworkTarget | null {
  const name = undefinedIdentifierName(event);
  if (!name) return null;
  const stackFile = stackTraceTargets(event.stack ?? "", files)[0]?.file ?? "";
  const entry = resolveLiveFile(event.sourceFile || event.path, files)
    ?? files.find((file) => file.file === stackFile);
  if (!entry) return null;
  const lines = entry.text.split("\n");
  const ranges = /\.(?:vue|svelte)$/i.test(entry.file)
    ? scriptLineRanges(entry)
    : [[1, lines.length] as [number, number]];
  if (!ranges.length) return null;
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const occurrencePattern = new RegExp(`\\b${escapedName}\\b`, "g");
  const anchor = fallback && fallback.file === entry.file && fallback.line > 0
    ? fallback.line : 0;
  const occurrences: Array<{ line: number; column: number }> = [];
  for (const [from, to] of ranges) {
    let inBlockComment = false;
    for (let line = from; line <= to; line += 1) {
      let lineText = lines[line - 1] ?? "";
      if (inBlockComment) {
        const end = lineText.indexOf("*/");
        if (end < 0) continue;
        lineText = lineText.slice(end + 2);
        inBlockComment = false;
      }
      const blockStart = lineText.indexOf("/*");
      if (blockStart >= 0 && lineText.indexOf("*/", blockStart + 2) < 0) {
        lineText = lineText.slice(0, blockStart);
        inBlockComment = true;
      }
      // Drop quoted strings and trailing comments so a mention in
      // prose never outranks the real usage.
      lineText = lineText
        .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, (quoted) => " ".repeat(quoted.length))
        .replace(/\/\/.*$/, "");
      if (/^\s*import\b/.test(lineText)) continue;
      for (const match of lineText.matchAll(occurrencePattern)) {
        const index = match.index ?? 0;
        const before = lineText.slice(0, index);
        const after = lineText.slice(index + name.length);
        if (/\.\s*$/.test(before)) continue; // property name
        if (/^\s*:/.test(after) && /[{,]\s*$/.test(before)) continue; // object key
        if (/\b(?:const|let|var|function|class)\s+$/.test(before)) continue; // declaration name
        occurrences.push({ line, column: index + 1 });
      }
    }
  }
  if (!occurrences.length) return null;
  occurrences.sort((left, right) => {
    const leftDistance = anchor ? Math.abs(left.line - anchor) : left.line;
    const rightDistance = anchor ? Math.abs(right.line - anchor) : right.line;
    return leftDistance - rightDistance
      || left.line - right.line
      || Math.abs(left.column - (event.column ?? 0))
        - Math.abs(right.column - (event.column ?? 0));
  });
  const { line } = occurrences[0];
  const block = blockAtLine(entry, line);
  const reported = event.line && event.line !== line
    ? `; reported line ${event.line} is script-relative` : "";
  const mapped = anchor && anchor !== line
    ? `; mapped line ${anchor} superseded` : "";
  return {
    file: entry.file,
    blockId: block?.id ?? "",
    blockName: block?.name ?? (entry.file.split("/").pop() ?? entry.file),
    line,
    reason: `runtime error ${entry.file}:${line} `
      + `(${name} is not defined here${reported}${mapped})`,
    message: event.message,
  };
}

// runtimeTarget maps a browser runtime error to its exact block/line.
// A template usage wins first; then the exact script occurrence of an
// undefined identifier; then the stack frame when it resolves into
// the project: live, the reported line was Feed.vue?t=...:6:18
// (script-relative) while the setup stack frame said
// Feed.vue?t=...:86:14, the auth block. The <script> offset guess
// (84 + 6 = 90, the total block) is only the fallback when no stack
// frame resolves.
function runtimeTarget(
  event: LiveRequestEvent,
  files: LiveFile[],
): NetworkTarget | null {
  const templateTargets = templateRuntimeTargets(event, files);
  if (templateTargets.length) return templateTargets[0];
  const fallback = mappedRuntimeTarget(event, files);
  return identifierRuntimeTarget(event, files, fallback) ?? fallback;
}

// mappedRuntimeTarget is the stack-frame / <script>-offset mapping:
// exact when the stack carries a whole-file line, a guess when the
// reported line is script-relative.
function mappedRuntimeTarget(
  event: LiveRequestEvent,
  files: LiveFile[],
): NetworkTarget | null {
  const entry = resolveLiveFile(event.sourceFile || event.path, files);
  const stackTargets = stackTraceTargets(event.stack ?? "", files);
  if (stackTargets.length) {
    const inEntry = entry
      ? stackTargets.filter((target) => target.file === entry.file) : [];
    // A script/code frame in the reported file beats a template-line
    // frame (script-relative line read as template) and caller frames
    // in other files; stack order breaks ties (throw frame first).
    const preferred = inEntry.find((target) =>
      entry && lineKind(entry, target.line) !== "template")
      ?? inEntry[0] ?? stackTargets[0];
    let line = preferred.line;
    let blockId = preferred.blockId;
    let blockName = preferred.blockName;
    if (entry && preferred.file === entry.file
      && /\.(?:vue|svelte)$/i.test(entry.file)) {
      const range = runtimeScriptRange(entry);
      if (range && line < range[0] && range[0] + line <= range[1]) {
        // The stack frame itself is script-relative: map it into the
        // script instead of annotating a template line.
        line = range[0] + line;
        const block = blockAtLine(entry, line);
        blockId = block?.id ?? blockId;
        blockName = block?.name ?? blockName;
      }
    }
    const stackLocation = runtimeStackLocation(event);
    const column = stackLocation?.line === preferred.line
      ? stackLocation.column : event.column;
    const relative = entry && event.line && preferred.file === entry.file
      && event.line !== line
      ? ` (reported line ${event.line} is script-relative)` : "";
    return {
      ...preferred,
      blockId,
      blockName,
      line,
      reason: `runtime error ${preferred.file}:${line}`
        + `${column ? `:${column}` : ""}${relative}`,
      message: event.message,
    };
  }
  if (!entry || !event.line) return null;
  let line = event.line;
  let mapped = "";
  if (/\.(?:vue|svelte)$/i.test(entry.file)) {
    const range = runtimeScriptRange(entry);
    if (range && line < range[0]) {
      const candidate = range[0] + line;
      if (candidate <= range[1]) {
        mapped = ` (reported line ${event.line} is script-relative, <script> at line ${range[0]})`;
        line = candidate;
      }
    }
  }
  const block = blockAtLine(entry, line);
  return {
    file: entry.file,
    blockId: block?.id ?? "",
    blockName: block?.name ?? (entry.file.split("/").pop() ?? entry.file),
    line,
    reason: `runtime error ${entry.file}:${line}`
      + `${event.column ? `:${event.column}` : ""}${mapped}`,
    message: event.message,
  };
}

// viteErrorTargets is every jump target from a Vite/code error: all
// frame/loc locations in the payload, deduped, script/code frames
// first and template frames secondary. Vue compiler locs can be
// script-relative: "(31:26)" with <script> at line 84 is file line
// 114, which the script frame (112-116) confirms; the same loc read
// as a template line (31) stays listed, but never primary.
export function viteErrorTargets(
  event: LiveRequestEvent,
  files: LiveFile[],
  extraText = "",
): NetworkTarget[] {
  const info = codeErrorForEvent(event, extraText);
  if (!info) return [];
  // A stack-only API error keeps its stack-frame targets below; the
  // exact loc targets are for module/Vite errors (plugin or frame).
  const exactLoc = networkEventKind(event) === "module" || Boolean(info.plugin || info.frame);
  const scored: Array<{ target: NetworkTarget; score: number; order: number }> = [];
  let order = 0;
  const add = (rawFile: string, line: number, column: number, reason: string, score: number) => {
    if (!line) return;
    const entry = resolveLiveFile(rawFile || info.file || cleanPath(event.path), files);
    if (!entry) return;
    const block = blockAtLine(entry, line);
    scored.push({
      target: {
        file: entry.file,
        blockId: block?.id ?? "",
        blockName: block?.name ?? (entry.file.split("/").pop() ?? entry.file),
        line,
        reason,
      },
      score,
      order: order++,
    });
    void column;
  };
  if (exactLoc) {
    // Script-relative loc confirmed by a script frame's range wins.
    const entry = resolveLiveFile(info.file || cleanPath(event.path), files);
    if (entry && info.line && /\.(?:vue|svelte)$/i.test(entry.file)) {
      for (const [scriptStart] of scriptLineRanges(entry)) {
        const candidate = scriptStart + info.line - 1;
        const inFrame = info.frames.some((frame) =>
          candidate >= frame.startLine && candidate <= frame.endLine
          && lineKind(entry, frame.startLine) === "script");
        if (candidate !== info.line && inFrame) {
          add(entry.file, candidate, info.column,
            `script frame ${entry.file}:${candidate} (loc ${info.line}:${info.column} is script-relative, <script> at line ${scriptStart})`,
            0);
        }
      }
    }
    for (const frame of info.frames) {
      if (!frame.line) continue;
      const frameEntry = resolveLiveFile(frame.file || info.file || cleanPath(event.path), files);
      const kind = frameEntry ? lineKind(frameEntry, frame.line) : "code";
      add(frame.file, frame.line, frame.column,
        `${kind} frame ${frameEntry?.file ?? frame.file}:${frame.line}`,
        kind === "template" ? 3 : 1);
    }
    if (info.line) {
      const kind = entry ? lineKind(entry, info.line) : "code";
      add(info.file, info.line, info.column,
        `Vite error ${entry?.file ?? info.file}:${info.line}${info.column ? `:${info.column}` : ""}`,
        kind === "template" ? 3 : 1);
    }
    for (const location of info.locations) {
      const locEntry = resolveLiveFile(location.file, files);
      const kind = locEntry ? lineKind(locEntry, location.line) : "code";
      add(location.file, location.line, location.column,
        `${kind} location ${locEntry?.file ?? location.file}:${location.line}`,
        kind === "template" ? 3 : 2);
    }
  }
  if (info.stack) {
    for (const target of stackTraceTargets(info.stack, files)) {
      scored.push({ target, score: 4, order: order++ });
    }
  }
  scored.sort((left, right) => left.score - right.score || left.order - right.order);
  const targets: NetworkTarget[] = [];
  const seen = new Set<string>();
  for (const { target } of scored) {
    const key = `${target.file}:${target.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
  }
  return targets;
}

// faultyLineForMatch finds the exact line inside a matched block: the
// api.method()/fetch call for a client caller, the route registration or
// handler start for a server handler, else the block start.
export function faultyLineForMatch(
  event: LiveRequestEvent,
  match: LiveMatch,
  files: LiveFile[],
): number {
  const entry = files.find((file) => file.file === match.file);
  const block = entry?.blocks.find((candidate) => candidate.id === match.blockId);
  if (!entry || !block) return match.line ?? 0;
  // Wrapper/dispatch matches carry the exact call line already.
  if (match.line && !/^component of /.test(match.reason)) return match.line;
  // The component block wraps the whole script; its caller block owns
  // the exact call line, so the component points at its own start.
  const base = (entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
  if (/^component of /.test(match.reason)
    || (/\.vue$/i.test(entry.file) && block.name.toLowerCase() === base.toLowerCase())) {
    return block.startLine;
  }
  const lines = block.code.split("\n");
  const path = cleanPath(event.path);
  const callIndex = lines.findIndex((line) => {
    const calls = apiMethodCalls(line);
    if (calls.some((call) => eventMatchesApiMethod(event, call.method))) return true;
    const literal = line.match(/(?:fetch|axios(?:\.\w+)?)\s*\(\s*["'`]([^"'`]+)["'`]/);
    return Boolean(literal && cleanPath(literal[1]) === path);
  });
  if (callIndex >= 0) return block.startLine + callIndex;
  // Server handler: registration line naming this handler, when the
  // block itself has no client call. Handler definition is the fallback.
  if (/route|handler|name match/i.test(match.reason) || /(?:^|\/)routes?\//.test(entry.file)) {
    const fileLines = entry.text.split("\n");
    const registration = fileLines.findIndex((line) =>
      new RegExp(`\\.(?:get|post|put|patch|delete|all|use|route)\\s*\\(`).test(line)
      && new RegExp(`\\b${block.name}\\b`).test(line));
    // Highlight the handler body start over the registration when both
    // exist: the throw lives in the handler, not the wiring.
    void registration;
    return block.startLine;
  }
  return block.startLine;
}

// networkTargets is every jump target for one event: Vite/code error
// loc first (most exact), then stack frames, then matched blocks with
// their faulty line. A failed module with an exact loc lists only that
// target, not every block in the file.
export function networkTargets(
  event: LiveRequestEvent,
  files: LiveFile[],
  extraStackText = "",
): NetworkTarget[] {
  if (isRuntimeEvent(event)) {
    const targets: NetworkTarget[] = [...templateRuntimeTargets(event, files)];
    if (!targets.length) {
      const primary = runtimeTarget(event, files);
      if (primary) targets.push(primary);
    }
    // An exact identifier target supersedes the mapped throw frame
    // (posts at line 88 for useAuuuuuuuth at line 86): listing that
    // frame as a secondary target would reintroduce the wrong line.
    // Later caller frames in the same file still list.
    const identifierPrimary = targets[0]?.reason.includes("is not defined here")
      ? targets[0] : null;
    let skippedMappedFrame = false;
    for (const target of stackTraceTargets(event.stack ?? "", files)) {
      // A template render frame lands on </script>/end-of-file: with a
      // template usage target in hand, that frame adds nothing.
      if (targets.length && isEndOfFileLine(files, target)) continue;
      if (identifierPrimary && !skippedMappedFrame
        && target.file === identifierPrimary.file
        && target.line !== identifierPrimary.line) {
        skippedMappedFrame = true;
        continue;
      }
      if (!targets.some((entry2) => entry2.file === target.file && entry2.line === target.line)) {
        targets.push(target);
      }
    }
    return targets;
  }
  const exact = viteErrorTargets(event, files, extraStackText);
  const stack = [
    ...stackTraceTargets(stackTextOf(event.responseBody), files),
    ...stackTraceTargets(stackTextOf(event.requestBody), files),
    ...stackTraceTargets(extraStackText, files),
  ];
  const seen = new Set<string>();
  const targets: NetworkTarget[] = [];
  for (const target of [...exact, ...stack]) {
    const key = `${target.file}:${target.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
  }
  if (networkEventKind(event) === "module" && isLiveEventError(event)) {
    // Scan the failed file for a primitive type mismatch
    // (loading.value = "potato" on ref(false)) even when the payload
    // carried a loc: Vue locs can land on a template line while the
    // script frame holds the real fault. A mismatch is the primary
    // annotation, with a real message; every other frame/loc target
    // stays listed after it, deduped.
    const entry = resolveLiveFile(cleanPath(event.path), files)
      ?? (targets[0] ? files.find((file) => file.file === targets[0].file) : undefined);
    if (entry) {
      const issue = findTypeMismatches(entry.text)[0];
      if (issue) {
        const block = blockAtLine(entry, issue.line);
        const primary: NetworkTarget = {
          file: entry.file,
          blockId: block?.id ?? "",
          blockName: block?.name ?? (entry.file.split("/").pop() ?? entry.file),
          line: issue.line,
          reason: `type check in failed module ${entry.file}:${issue.line}`,
          message: `Type error: ${issue.message}`,
        };
        return [
          primary,
          ...targets.filter((target) =>
            !(target.file === primary.file && target.line === primary.line)),
        ];
      }
    }
    if (targets.length) return targets;
    // No loc/body: one honest file-level target (the component block),
    // not every block the module load lit.
    const matches = matchLiveEvent(event, files);
    const match = matches.find((entry) => entry.blockId) ?? matches[0];
    if (!match) return targets;
    const matchEntry = files.find((file) => file.file === match.file);
    const block = matchEntry?.blocks.find((candidate) => candidate.id === match.blockId);
    return [{
      file: match.file,
      blockId: match.blockId,
      blockName: match.blockName,
      line: block?.startLine ?? 0,
      reason: isLiveEventError(event) ? `module load failed: ${cleanPath(event.path)}` : match.reason,
    }];
  }
  if (networkEventKind(event) === "module") return targets;
  for (const match of matchLiveEvent(event, files)) {
    const line = faultyLineForMatch(event, match, files);
    const key = `${match.file}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      file: match.file,
      blockId: match.blockId,
      blockName: match.blockName,
      line,
      reason: match.reason,
    });
  }
  return targets;
}

// RealInputChoice is the latest captured live event that can feed a block,
// with the values mapped onto its parameters.
export interface RealInputChoice {
  event: LiveRequestEvent;
  values: Record<string, unknown>;
  body: unknown; // response body when present, else request body
  label: string;
  matchReason: string;
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

// isUsableRealBody rejects bodies that must never feed a run as data:
// HTML error pages (Vite overlay captured where JSON was expected) and
// runtime-error payloads. Failed-status bodies are filtered by callers.
export function isUsableRealBody(value: unknown): boolean {
  return value !== undefined && !isHtmlBody(value);
}

function usableEventBodies(event: LiveRequestEvent): LiveRequestEvent {
  return {
    ...event,
    requestBody: isUsableRealBody(event.requestBody) ? event.requestBody : undefined,
    responseBody: isUsableRealBody(event.responseBody) ? event.responseBody : undefined,
  };
}

// realInputValues maps a captured body onto parameter names. Request
// fields win for inputs; response fields fill the rest.
export function realInputValues(
  parameters: string[],
  event: LiveRequestEvent,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const request = plainRecord(event.requestBody);
  const response = plainRecord(event.responseBody);
  for (const name of parameters) {
    if (parameters.length === 1 && ["input", "data", "options", "props"].includes(name)) {
      values[name] = event.requestBody ?? event.responseBody;
    } else if (request && name in request) values[name] = request[name];
    else if (response && name in response) values[name] = response[name];
    else values[name] = undefined;
  }
  if (parameters.length === 1 && values[parameters[0]] === undefined) {
    values[parameters[0]] = event.requestBody ?? event.responseBody;
  }
  return values;
}

// capturedBodyBytes is the JSON size of one captured body, for the
// capture status list. Zero means no body was captured.
export function capturedBodyBytes(value: unknown): number {
  if (value === undefined) return 0;
  try {
    return new TextEncoder().encode(JSON.stringify(value) ?? "").length;
  } catch {
    return 0;
  }
}

export interface CaptureDiagnostics {
  eventsSeen: number;
  bodiesCaptured: number;
  requestBodies: number;
  responseBodies: number;
  latest: LiveRequestEvent[];
}

// captureDiagnostics summarizes the events the UI has actually received,
// so "none captured" can be checked instead of guessed at.
export function captureDiagnostics(
  events: LiveRequestEvent[],
  eventsSeen = events.length,
  latestCount = 6,
): CaptureDiagnostics {
  const sorted = [...events].sort((left, right) =>
    right.id - left.id || String(right.at).localeCompare(String(left.at)));
  return {
    eventsSeen: Math.max(eventsSeen, events.length),
    bodiesCaptured: events.filter((event) =>
      event.requestBody !== undefined || event.responseBody !== undefined).length,
    requestBodies: events.filter((event) => event.requestBody !== undefined).length,
    responseBodies: events.filter((event) => event.responseBody !== undefined).length,
    latest: sorted.slice(0, latestCount),
  };
}

// nameTokens splits loadFeed / get_posts / Feed into lowercase words.
function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.toLowerCase())
    .filter(Boolean);
}

const apiVerbTokens = new Set([
  "get", "fetch", "load", "list", "read", "find", "show", "create", "add",
  "new", "post", "update", "edit", "put", "patch", "delete", "remove",
  "destroy", "save", "submit", "send", "request", "call",
]);

// meaningfulTokens drops verbs: loadFeed and api.getFeed both want "feed".
function meaningfulTokens(name: string): string[] {
  const tokens = nameTokens(name).filter((token) => !apiVerbTokens.has(token));
  return tokens.length ? tokens : nameTokens(name);
}

export interface ApiMethodCall {
  client: string;
  method: string;
}

// apiMethodCalls reads api.feed(...) / client.getPosts(...) style calls
// from block code. Those method names are the bridge between a client
// block and the captured route that served it (/api/feed, /api/posts).
export function apiMethodCalls(code: string): ApiMethodCall[] {
  const calls: ApiMethodCall[] = [];
  const pattern = /\b(api|client|http|service|request|[A-Za-z_$][\w$]*(?:Api|Client|Service))\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
  for (const match of String(code || "").matchAll(pattern)) {
    if (!calls.some((call) => call.client === match[1] && call.method === match[2])) {
      calls.push({ client: match[1], method: match[2] });
    }
  }
  return calls;
}

// eventMatchesApiMethod checks one captured path against an api method
// name: api.feed matches /api/feed and /feed/2, api.getPosts matches
// /api/posts, api.loadFeedPage matches /api/feed.
export function eventMatchesApiMethod(event: LiveRequestEvent, method: string): boolean {
  const parts = segments(event.path).map((part) => singular(part.toLowerCase()));
  const wanted = meaningfulTokens(method).map((token) => singular(token));
  if (wanted.length === 0) return false;
  // Whole method as one segment (feed, posts, login), or every
  // meaningful token present as a segment (user + profile).
  return parts.includes(singular(method.toLowerCase()))
    || wanted.every((token) => parts.includes(token))
    || wanted.some((token) => token.length > 2 && parts.includes(token));
}

// realResponsesForApiMethods picks, per api method name, the newest
// captured response body whose path matches that method. This is what
// lets api.feed() return the real /api/feed body in an isolated run
// even when the chain's first block is the Feed component itself.
export function realResponsesForApiMethods(
  methods: string[],
  events: LiveRequestEvent[],
): Record<string, unknown> {
  const responses: Record<string, unknown> = {};
  const candidates = events
    .filter((event) => !isRuntimeEvent(event) && event.status < 400
      && isUsableRealBody(event.responseBody))
    .sort((left, right) => String(right.at).localeCompare(String(left.at)) || right.id - left.id);
  for (const method of methods) {
    const event = candidates.find((entry) => eventMatchesApiMethod(entry, method));
    if (event) responses[method] = event.responseBody;
  }
  return responses;
}

// realInputAgeLabel marks stale real input honestly: a body captured
// minutes ago is still usable, but it is not the app's current state.
export function realInputAgeLabel(event: LiveRequestEvent, now = Date.now()): string {
  const at = Date.parse(event.at);
  if (Number.isNaN(at)) return "";
  const ageMs = now - at;
  if (ageMs < 60_000) return "";
  const minutes = Math.round(ageMs / 60_000);
  const time = new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return minutes < 60
    ? ` · captured ${time} (${minutes}m ago, may be stale)`
    : ` · captured ${time} (${Math.round(minutes / 60)}h ago, may be stale)`;
}

export interface RealInputDiagnosis {
  choice: RealInputChoice | null;
  reason: string;
  apiMethods: string[];
  wantedTokens: string[];
}

// diagnoseRealInputForBlocks finds the newest captured event with a body
// that can feed any block in a chain, and says plainly why not when
// there is none. Matching, widest last: live graph match, route named
// like a block/file, api method call in any chain block (api.feed ->
// /api/feed), block-name tokens (loadFeed -> feed).
export function diagnoseRealInputForBlocks(
  blocks: CodeBlock[],
  file: string,
  events: LiveRequestEvent[],
  files: LiveFile[],
  now = Date.now(),
): RealInputDiagnosis {
  const focus = blocks.length ? blocks : [];
  const first = focus[0];
  const base = singular((file.split("/").pop() ?? "").replace(/\.[^.]+$/, "").toLowerCase());
  // Any matching captured body counts: the selected block may be a
  // data ref (posts) whose sibling loadFeed makes the api.feed() call.
  const siblingBlocks = files.find((entry) => entry.file === file)?.blocks ?? [];
  const calls = [...focus, ...siblingBlocks.filter((block) =>
    !focus.some((entry) => entry.id === block.id))]
    .flatMap((block) => apiMethodCalls(block.code));
  const apiMethods = [...new Set(calls.map((call) => call.method))];
  const wantedTokens = [...new Set([
    ...focus.flatMap((block) => meaningfulTokens(block.name)),
    ...(base ? [base] : []),
    ...apiMethods.flatMap((method) => meaningfulTokens(method)),
  ].map((token) => singular(token)))];
  const withBodies = events
    .filter((event) => !isRuntimeEvent(event) && event.status < 400
      && (isUsableRealBody(event.requestBody) || isUsableRealBody(event.responseBody)))
    .sort((left, right) => String(right.at).localeCompare(String(left.at)) || right.id - left.id);

  for (const event of withBodies) {
    const matches = matchLiveEvent(event, files);
    const pathParts = segments(event.path).map((part) => singular(part.toLowerCase()));
    let matchReason = "";
    const call = calls.find((entry) => eventMatchesApiMethod(event, entry.method));
    if (call) matchReason = `${call.client}.${call.method}() call matches ${cleanPath(event.path)}`;
    if (!matchReason) {
      const graphMatch = matches.find((match) =>
        focus.some((block) => match.blockName === block.name
          && (match.file === file || match.blockId === block.id)));
      if (graphMatch) matchReason = `graph match: ${graphMatch.reason}`;
    }
    if (!matchReason && wantedTokens.some((token) => pathParts.includes(token))) {
      matchReason = `route names ${focus.map((block) => block.name).join(" / ") || base}`;
    }
    if (!matchReason && focus.some((block) => block.kind === "data")
      && matches.some((match) => match.file === file)) {
      matchReason = `captured call from ${file}`;
    }
    if (!matchReason || !first) continue;
    return {
      choice: {
        event,
        values: realInputValues(first.inputs, usableEventBodies(event)),
        body: isUsableRealBody(event.responseBody) ? event.responseBody : event.requestBody,
        label: `real · ${liveEventLabel(event)}${realInputAgeLabel(event, now)}`,
        matchReason,
      },
      reason: matchReason,
      apiMethods,
      wantedTokens,
    };
  }

  const names = focus.map((block) => block.name).join(" / ") || base || "this block";
  let reason: string;
  if (events.length === 0) {
    reason = "No network connected.";
  } else if (withBodies.length === 0) {
    reason = "No captured bodies yet.";
  } else {
    reason = `No captured body matches ${names}.`;
  }
  return { choice: null, reason, apiMethods, wantedTokens };
}

// latestRealInputForBlocks is the choice-only form of the diagnosis.
export function latestRealInputForBlocks(
  blocks: CodeBlock[],
  file: string,
  events: LiveRequestEvent[],
  files: LiveFile[],
): RealInputChoice | null {
  return diagnoseRealInputForBlocks(blocks, file, events, files).choice;
}

// latestRealInputForBlock finds the newest captured event with a body
// that matches one block. Null when nothing real was captured, so the
// UI honestly falls back to mocks.
export function latestRealInputForBlock(
  block: CodeBlock,
  file: string,
  events: LiveRequestEvent[],
  files: LiveFile[],
): RealInputChoice | null {
  return latestRealInputForBlocks([block], file, events, files);
}
