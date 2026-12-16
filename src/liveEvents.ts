// Live graph lighting: requests through the agent preview proxy (and
// request lines parsed from process logs) mapped back to code blocks, so
// poking the running app flashes the boxes that served it. Pure helpers:
// events and parsed files in, matches out. Heuristic by design — a module
// path names its file exactly, an API path is matched against route
// registrations and handler names, and anything unsure matches nothing
// rather than lighting the wrong box.

import type { CodeBlock } from "./blocks.ts";

export interface LiveRequestEvent {
  id: number;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  at: string;
  port: number;
  source: "preview" | "log";
}

export interface LiveFile {
  file: string;
  text: string;
  blocks: CodeBlock[];
}

export interface LiveMatch {
  file: string;
  blockId: string; // "" when the file matched but has no parsed blocks
  blockName: string;
  reason: string;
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
}

// routeRegistrations reads router.get('/posts', requireAuth, listPosts)
// style lines from one file's text, handler identifiers included.
function routeRegistrations(text: string): Registration[] {
  const registrations: Registration[] = [];
  const pattern = /\b(?:router|app|server|fastify)\.(get|post|put|patch|delete|all|use)\s*\(\s*["'`]([^"'`]+)["'`]([^)]*)\)/g;
  for (const match of text.matchAll(pattern)) {
    const handlers = [...match[3].matchAll(/[A-Za-z_$][\w$]*/g)].map((entry) => entry[0]);
    registrations.push({ method: match[1].toUpperCase(), route: match[2], handlers });
  }
  return registrations;
}

// apiMatches maps /api/posts to route handler blocks. A registration in
// routes/posts.ts for '/' or '/posts' serves /api/posts once mounted;
// handler names in the registration pick the exact block. When no
// registration names a handler, fall back to name scoring (listPosts,
// createPost, login) with a threshold, so weak guesses stay dark.
function apiMatches(event: LiveRequestEvent, path: string, files: LiveFile[]): LiveMatch[] {
  const matches: LiveMatch[] = [];
  const seen = new Set<string>();
  const add = (file: string, block: CodeBlock, reason: string) => {
    const key = `${file}::${block.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ file, blockId: block.id, blockName: block.name, reason });
  };

  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    const base = (entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
    for (const registration of routeRegistrations(entry.text)) {
      if (registration.method !== "ALL" && registration.method !== "USE" &&
          registration.method !== event.method.toUpperCase()) continue;
      // Mount guesses: the route as written, or under /api/<file base>
      // (routes/posts.ts mounted at /api/posts). A bare /api prefix guess
      // would let '/:id' swallow '/api/posts', so it is not offered.
      const candidates = [
        registration.route,
        `/api/${base}${registration.route === "/" ? "" : registration.route}`,
        `/${base}${registration.route === "/" ? "" : registration.route}`,
      ];
      if (!candidates.some((candidate) => pathPatternMatches(candidate, path))) continue;
      const named = entry.blocks.filter((block) => registration.handlers.includes(block.name));
      for (const block of named) add(entry.file, block, `${registration.method} ${registration.route} in ${entry.file}`);
      // Inline handler: light the file's function blocks is too broad;
      // the router/data block named like the file is the honest target.
      if (named.length === 0 && registration.method !== "USE") {
        const routerBlock = entry.blocks.find((block) => singular(block.name.toLowerCase()) === singular(base.toLowerCase()));
        if (routerBlock) add(entry.file, routerBlock, `${registration.method} ${registration.route} in ${entry.file}`);
      }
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

// matchLiveEvent maps one request event to the blocks that likely served
// it. Module paths name their file; /api paths name route handlers;
// anything else (page loads, assets) matches nothing.
export function matchLiveEvent(event: LiveRequestEvent, files: LiveFile[]): LiveMatch[] {
  const path = cleanPath(event.path);
  if (isIgnorablePath(path)) return [];
  if (modulePattern.test(path)) return moduleMatches(path, files);
  if (path.startsWith("/api/") || path === "/api") return apiMatches(event, path, files);
  return [];
}

// parseLogRequestEvents extracts request lines from server process logs:
// morgan/express style (GET /api/posts 200 12.3 ms), quoted access-log
// style ("GET /api/posts HTTP/1.1" 200), and bare (GET /api/posts -> 200).
// Ids are negative and stable per line so the UI can dedupe across polls.
export function parseLogRequestEvents(logs: string, processId: number): LiveRequestEvent[] {
  const events: LiveRequestEvent[] = [];
  const lines = String(logs || "").split("\n");
  lines.forEach((line, index) => {
    const match =
      line.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*?)(?:\s+HTTP\/[\d.]+)?["']?\s+(?:->\s*)?(\d{3})\b(?:\s+([\d.]+)\s*ms)?/) ??
      line.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/api\/\S*)/);
    if (!match) return;
    events.push({
      id: -(processId * 100000 + index + 1),
      method: match[1],
      path: cleanPath(match[2]),
      status: match[3] ? Number(match[3]) : 0,
      durationMs: match[4] ? Number(match[4]) : 0,
      at: "",
      port: 0,
      source: "log",
    });
  });
  return events;
}

// liveEventLabel is the one-line status text for a request.
export function liveEventLabel(event: LiveRequestEvent): string {
  const status = event.status ? ` ${event.status}` : "";
  const ms = event.durationMs > 0 ? ` · ${Math.round(event.durationMs)} ms` : "";
  return `${event.method} ${cleanPath(event.path)}${status}${ms}`;
}
