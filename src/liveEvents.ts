// Live graph lighting: requests through the agent preview proxy (and
// request lines parsed from process logs) mapped back to code blocks, so
// poking the running app flashes the boxes that served it. Pure helpers:
// events and parsed files in, matches out. Heuristic by design — a module
// path names its file exactly, an API path is matched against route
// registrations and handler names, and anything unsure matches nothing
// rather than lighting the wrong box.

import { parseBlocks, type CodeBlock } from "./blocks.ts";

export interface LiveRequestEvent {
  id: number;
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
  if (!/\.(?:js|jsx|ts|tsx|mjs|cjs|vue|svelte)$/i.test(path)) return false;
  if (/\.min\.(?:js|mjs|cjs)$/i.test(path)) return false;
  return !/(?:^|\/)(?:node_modules|dist|build|coverage|vendor|\.git|\.codecelot)(?:\/|$)/.test(path);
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
        handlers: handlerNames(args),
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
        handlers: handlerNames(`'${route}', ${linkArgs}`),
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
      // Inline handler: light the file's function blocks is too broad;
      // the router/data block named like the file is the honest target.
      if (named.length === 0 && registration.method !== "USE") {
        const routerBlock = entry.blocks.find((block) => singular(block.name.toLowerCase()) === singular(base.toLowerCase()));
        if (routerBlock) add(entry.file, routerBlock, `${registration.method} ${registration.route} in ${entry.file}`);
        else if (!matches.some((match) => match.file === entry.file)) {
          // Inline handler with no named block: file-level match still
          // shows in the live chip, honestly without a guessed box.
          matches.push({ file: entry.file, blockId: "", blockName: base, reason: `${registration.method} ${registration.route} in ${entry.file}` });
        }
      }
    }
  }
  // Client callers light too: loadFeed calling api.feed() is the block
  // the user is watching in Feed.vue, even though the server route
  // handler also matched. The component block in the same .vue file
  // (Feed) lights with its caller. Literal fetch('/api/...') counts too.
  for (const entry of files) {
    if (isTestFile(entry.file)) continue;
    const base = (entry.file.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
    for (const block of entry.blocks) {
      if (block.kind === "import" || !block.code) continue;
      const call = apiMethodCalls(block.code).find((entryCall) => eventMatchesApiMethod(event, entryCall.method));
      const literal = [...block.code.matchAll(/(?:fetch|axios(?:\.\w+)?)\s*\(\s*["'`]([^"'`]+)["'`]/g)]
        .some((match) => cleanPath(match[1]) === path);
      if (!call && !literal) continue;
      add(entry.file, block, call ? `${call.client}.${call.method}() caller` : `fetch ${path} caller`);
      const component = entry.blocks.find((candidate) =>
        candidate.id !== block.id && candidate.name.toLowerCase() === base.toLowerCase());
      if (component) add(entry.file, component, `component of ${block.name}`);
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
// it. Module paths name their file; /api paths name route handlers; a
// path whose first segment names a route file (client base URL already
// included /api, so it calls /posts) or any mutation also tries route
// matching. Page loads and assets match nothing.
export function matchLiveEvent(event: LiveRequestEvent, files: LiveFile[]): LiveMatch[] {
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
  const byKey = new Map<string, LiveRequestEvent>();
  for (const event of events) {
    const key = `${event.method.toUpperCase()} ${cleanPath(event.path)} ${event.status}`;
    const previous = byKey.get(key);
    if (!previous) { byKey.set(key, event); continue; }
    const previousHasBody = previous.requestBody !== undefined || previous.responseBody !== undefined;
    const eventHasBody = event.requestBody !== undefined || event.responseBody !== undefined;
    if (eventHasBody && !previousHasBody) byKey.set(key, event);
  }
  return [...byKey.values()];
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
  return event.status >= 400 || (event.status === 0 && event.source !== "log");
}

// liveEventLabel is the one-line status text for a request.
export function liveEventLabel(event: LiveRequestEvent): string {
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
  return (isLiveEventError(event) ? 2 : 0)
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
    .filter((event) => event.responseBody !== undefined)
    .sort((left, right) => right.id - left.id);
  for (const method of methods) {
    const event = candidates.find((entry) => eventMatchesApiMethod(entry, method));
    if (event) responses[method] = event.responseBody;
  }
  return responses;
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
): RealInputDiagnosis {
  const focus = blocks.length ? blocks : [];
  const first = focus[0];
  const base = singular((file.split("/").pop() ?? "").replace(/\.[^.]+$/, "").toLowerCase());
  const calls = focus.flatMap((block) => apiMethodCalls(block.code));
  const apiMethods = [...new Set(calls.map((call) => call.method))];
  const wantedTokens = [...new Set([
    ...focus.flatMap((block) => meaningfulTokens(block.name)),
    ...(base ? [base] : []),
    ...apiMethods.flatMap((method) => meaningfulTokens(method)),
  ].map((token) => singular(token)))];
  const withBodies = events
    .filter((event) => event.requestBody !== undefined || event.responseBody !== undefined)
    .sort((left, right) => right.id - left.id);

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
        values: realInputValues(first.inputs, event),
        body: event.responseBody ?? event.requestBody,
        label: `real · ${liveEventLabel(event)}`,
        matchReason,
      },
      reason: matchReason,
      apiMethods,
      wantedTokens,
    };
  }

  const names = focus.map((block) => block.name).join(" / ") || base || "this block";
  const lookingFor = [
    ...calls.map((call) => `${call.client}.${call.method}()`),
    ...wantedTokens.map((token) => `/${token}`),
  ];
  let reason: string;
  if (events.length === 0) {
    reason = "No preview events seen yet. Open the agent preview and poke the app; requests should appear in Capture status.";
  } else if (withBodies.length === 0) {
    reason = `${events.length} preview event${events.length === 1 ? "" : "s"} seen, but none carried a body. `
      + "The open preview page likely loaded before capture was enabled (non-capturing interceptor), "
      + "or the app made no fetch/XHR API call. Reopen the agent preview, then poke the app.";
  } else {
    const seen = [...new Set(withBodies.slice(0, 4).map((event) => liveEventLabel(event)))].join(", ");
    reason = `Captured bodies exist (${seen}), but none match ${names}`
      + (lookingFor.length ? ` (looking for ${[...new Set(lookingFor)].join(", ")})` : "")
      + ". Poke the part of the app that calls it, or check the path in Capture status.";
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
