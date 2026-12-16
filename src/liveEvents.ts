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
  if (!captureEnabled) return "capture off (Settings ▸ General)";
  const ports = status?.ports ?? [];
  const relevant = runningPorts.length
    ? ports.filter((entry) => runningPorts.includes(entry.port))
    : ports;
  const connected = relevant.find((entry) => entry.pageConnected);
  if (connected) {
    return connected.pageCapture
      ? `capture armed · page connected (port ${connected.port}, interceptor v${connected.interceptorVersion})`
      : `capture armed · page connected but not capturing yet (port ${connected.port}) — it switches on within a few seconds, or reopen the agent preview`;
  }
  const armed = relevant.find((entry) => entry.armed && entry.capture)
    ?? (runningPorts.length ? { port: runningPorts[0] } : null);
  if (armed) {
    return `capture armed for port ${armed.port} · waiting for the app page — open the agent preview`;
  }
  return "capture on · waiting for a running project port to arm";
}

// eventKeepScore ranks events when the buffer must prune: bodies,
// errors, and API calls are the evidence; successful module loads from
// a reload flood are expendable. Pruning by age alone evicted the
// /api/feed body (and the module 500) under hundreds of module events.
function eventKeepScore(event: LiveRequestEvent): number {
  let score = 0;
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



// --- Network inspector ----------------------------------------------------
// Pure detail helpers for the Debugger Network section: filtering,
// status wording, body formatting, and mapping a failed request back to
// the exact editor line (client call site, server handler, or a stack
// frame quoted in the body/logs).

export type NetworkFilter = "all" | "errors" | "api" | "modules";

export function networkEventKind(event: LiveRequestEvent): "api" | "module" | "other" {
  const path = cleanPath(event.path);
  if (modulePattern.test(path)) return "module";
  if (path.startsWith("/api/") || path === "/api" || event.source === "browser") return "api";
  return "other";
}

export function filterNetworkEvents(
  events: LiveRequestEvent[],
  filter: NetworkFilter,
): LiveRequestEvent[] {
  const sorted = [...events].sort((left, right) =>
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
// Run project ▸ Monitor; timings stay in Performance.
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
    .filter((event) => Number.isFinite(event.durationMs) && event.durationMs > 0)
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

export interface FormattedBody {
  text: string;
  malformed: boolean;
  note: string;
}

// formatCapturedBody pretty-prints JSON and flags malformed JSON: a body
// declared (or shaped) as JSON that does not parse. Plain text that was
// never meant as JSON is shown as-is, unflagged.
export function formatCapturedBody(
  value: unknown,
  headers?: Record<string, string>,
  malformedFlag = false,
): FormattedBody {
  if (value === undefined) return { text: "", malformed: false, note: "" };
  const contentType = Object.entries(headers ?? {})
    .find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");
    if (looksJson) {
      try {
        return { text: JSON.stringify(JSON.parse(trimmed), null, 2), malformed: false, note: "" };
      } catch (error) {
        return {
          text: value,
          malformed: true,
          note: `Malformed JSON: ${error instanceof Error ? error.message : "does not parse"}`,
        };
      }
    }
    if (malformedFlag || /json/i.test(contentType)) {
      return { text: value, malformed: true, note: `Declared ${contentType || "JSON"} but the body is not valid JSON.` };
    }
    return { text: value, malformed: false, note: "" };
  }
  const record = plainRecord(value);
  if (record && typeof record.__codecelotTruncated === "string") {
    return {
      text: record.__codecelotTruncated,
      malformed: false,
      note: "Body was truncated at the capture limit; shown raw.",
    };
  }
  try {
    return { text: JSON.stringify(value, null, 2) ?? String(value), malformed: malformedFlag, note: malformedFlag ? "Captured as malformed JSON." : "" };
  } catch {
    return { text: String(value), malformed: malformedFlag, note: "" };
  }
}

// bodyExcerpt is the short human part of a body for annotations: an
// error/message field when present, else the first text line.
export function bodyExcerpt(value: unknown, limit = 220): string {
  if (value === undefined) return "";
  const codeError = parseViteErrorBody(value);
  if (codeError?.message) {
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
  const framePattern = /(?:\(|\s|^)((?:[A-Za-z]:)?[^\s():'"]+\.(?:[tj]sx?|mjs|cjs|vue)):(\d+)(?::(\d+))?\)?/g;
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
export interface CodeErrorInfo {
  message: string;
  file: string; // raw path as reported; resolve against project files
  line: number; // 1-based, 0 when unknown
  column: number;
  frame: string;
  stack: string;
  plugin: string;
}

function cleanErrorText(text: string): string {
  return String(text || "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\r\n?/g, "\n");
}

// frameFromText reads a code frame:
//   112 |   } catch { ... }
// > 114 |   loading.value = "potato";
//       |                     ^
function frameFromText(text: string): { frame: string; line: number } {
  const lines = text.split("\n");
  const frameLine = /^\s*(>?)\s*(\d+)\s*[|│]/;
  const frameLines: string[] = [];
  let marked = 0;
  let first = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(frameLine);
    const caret = /^\s*[|│]?\s*\^/.test(lines[index]);
    if (match) {
      frameLines.push(lines[index]);
      if (!first) first = Number(match[2]);
      if (match[1] === ">") marked = Number(match[2]);
      const next = lines[index + 1] ?? "";
      if (/^\s*[|│]?\s*\^/.test(next)) marked = Number(match[2]);
    } else if (caret && frameLines.length) {
      frameLines.push(lines[index]);
    } else if (frameLines.length && lines[index].trim() === "") {
      break;
    }
  }
  return { frame: frameLines.join("\n"), line: marked || first };
}

const codeFilePattern = String.raw`[^\s():'"<>]+\.(?:[tj]sx?|mjs|cjs|vue|svelte)`;

// locationFromText reads "File: /app/.../Feed.vue:114:23", esbuild's
// "src/views/Feed.vue:114:23:", and stack-frame paths.
function locationFromText(text: string): { file: string; line: number; column: number } {
  const patterns = [
    new RegExp(String.raw`(?:^|\n)\s*(?:File|file|Location|location):\s*(${codeFilePattern}):(\d+)(?::(\d+))?`),
    new RegExp(String.raw`(?:^|\n)\s*(${codeFilePattern}):(\d+):(\d+):`),
    new RegExp(String.raw`(?:\(|\s|^)(${codeFilePattern}):(\d+)(?::(\d+))?\)?`),
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && !match[1].includes("/node_modules/")) {
      return { file: match[1], line: Number(match[2]), column: Number(match[3] ?? 0) };
    }
  }
  return { file: "", line: 0, column: 0 };
}

// messageFromText picks the human first line out of Vite/log text.
function messageFromText(text: string): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const prefixed = line.match(
      /^(?:\[vite\]\s*)?(?:Internal server error|Pre-transform error|Transform error|Error)[:\s]+(.+)$/i,
    ) ?? line.match(/^(?:✘\s*)?\[ERROR\]\s*(.+)$/);
    if (prefixed) return prefixed[1].trim().slice(0, 300);
  }
  for (const line of lines) {
    if (/^\d+\s*[|│]/.test(line) || /^[|│]?\s*\^/.test(line)) continue;
    if (/^(?:File|Plugin|Location):/i.test(line)) continue;
    if (new RegExp(String.raw`^${codeFilePattern}:\d+`).test(line)) continue;
    if (/^at\s+/.test(line)) continue;
    if (/^<|^(?:import|export|const|let|var|function)\b/.test(line)) continue;
    if (/transform failed/i.test(line)) continue;
    return line.replace(/^\[vite\]\s*/i, "").slice(0, 300);
  }
  return "";
}

// parseViteErrorText parses plain-text / log Vite errors.
export function parseViteErrorText(text: string, fallbackFile = ""): CodeErrorInfo | null {
  const cleaned = cleanErrorText(text);
  if (!cleaned.trim()) return null;
  const embedded = embeddedCodeError(cleaned, fallbackFile);
  if (embedded) return embedded;
  const location = locationFromText(cleaned);
  const frame = frameFromText(cleaned);
  const plugin = cleaned.match(/(?:^|\n)\s*Plugin:\s*([^\n]+)/)?.[1]?.trim()
    ?? cleaned.match(/\[plugin:([^\]]+)\]/)?.[1]?.trim() ?? "";
  const message = messageFromText(cleaned);
  const line = location.line || frame.line;
  if (!message && !line && !frame.frame) return null;
  return {
    message,
    file: location.file || (line ? fallbackFile : ""),
    line,
    column: location.column,
    frame: frame.frame,
    stack: /\bat\s+\S+/.test(cleaned) ? cleaned.trim().slice(0, 4000) : "",
    plugin,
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

// embeddedCodeError finds the payload inside Vite's HTML error page:
// new ErrorOverlay({ message, stack, id, frame, loc }) and friends.
function embeddedCodeError(text: string, fallbackFile: string): CodeErrorInfo | null {
  const markers = ["ErrorOverlay(", '"err":', "'err':", "err:", '"payload":'];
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
          if (info && (info.line || info.message)) return info;
        } catch { /* keep looking */ }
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
    ?? plainRecord(record.position) ?? {};
  let file = stringField(record, ["file", "id", "path", "filename"])
    || stringField(loc, ["file", "path", "filename"]);
  let line = numberField(loc, ["line", "lineno"]) || numberField(record, ["line", "lineno"]);
  let column = numberField(loc, ["column", "col"]) || numberField(record, ["column", "col"]);
  const fileLocation = file.match(new RegExp(String.raw`^(${codeFilePattern}):(\d+)(?::(\d+))?$`));
  if (fileLocation) {
    file = fileLocation[1];
    line = line || Number(fileLocation[2]);
    column = column || Number(fileLocation[3] ?? 0);
  }
  const message = stringField(record, ["message", "errorMessage", "title"])
    || (typeof record.error === "string" ? record.error : "");
  const stack = stringField(record, ["stack"]);
  const frameText = stringField(record, ["frame", "codeFrame"]);
  const frame = frameText ? frameFromText(frameText) : { frame: "", line: 0 };
  if (!line && frame.line) line = frame.line;
  if (!line && message) {
    const location = locationFromText(message);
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
  if (!message && !stack && !frameText && !line) return null;
  return {
    message: (message || messageFromText(stack)).slice(0, 300),
    file: file || (line ? fallbackFile : ""),
    line,
    column,
    frame: frameText || frame.frame,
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
  const fallback = networkEventKind(event) === "module" ? cleanPath(event.path) : "";
  const fromBody = parseViteErrorBody(event.responseBody, fallback)
    ?? parseViteErrorBody(event.requestBody, fallback);
  const fromLogs = extraText ? parseViteErrorText(extraText, fallback) : null;
  if (!fromBody) return fromLogs;
  if (!fromLogs) return fromBody;
  return {
    message: fromBody.message || fromLogs.message,
    file: fromBody.file || fromLogs.file,
    line: fromBody.line || fromLogs.line,
    column: fromBody.column || fromLogs.column,
    frame: fromBody.frame || fromLogs.frame,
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

// viteErrorTargets is the exact jump target from a Vite/code error:
// loc/frame line first, then stack frames from the same payload.
export function viteErrorTargets(
  event: LiveRequestEvent,
  files: LiveFile[],
  extraText = "",
): NetworkTarget[] {
  const info = codeErrorForEvent(event, extraText);
  if (!info) return [];
  const targets: NetworkTarget[] = [];
  const seen = new Set<string>();
  const add = (target: NetworkTarget) => {
    const key = `${target.file}:${target.line}:${target.blockId}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push(target);
  };
  // A stack-only API error keeps its stack-frame targets below; the
  // exact loc target is for module/Vite errors (plugin or frame).
  const exactLoc = networkEventKind(event) === "module" || Boolean(info.plugin || info.frame);
  if (info.line && exactLoc) {
    const entry = resolveLiveFile(info.file || cleanPath(event.path), files);
    if (entry) {
      const block = blockAtLine(entry, info.line);
      add({
        file: entry.file,
        blockId: block?.id ?? "",
        blockName: block?.name ?? (entry.file.split("/").pop() ?? entry.file),
        line: info.line,
        reason: `Vite error ${entry.file}:${info.line}${info.column ? `:${info.column}` : ""}`,
      });
    }
  }
  if (info.stack) {
    for (const target of stackTraceTargets(info.stack, files)) add(target);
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
  if (!entry || !block) return 0;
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
  const exact = viteErrorTargets(event, files, extraStackText);
  const stack = [
    ...stackTraceTargets(stackTextOf(event.responseBody), files),
    ...stackTraceTargets(stackTextOf(event.requestBody), files),
    ...stackTraceTargets(extraStackText, files),
  ];
  const seen = new Set<string>();
  const targets: NetworkTarget[] = [];
  for (const target of [...exact, ...stack]) {
    const key = `${target.file}:${target.line}:${target.blockId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
  }
  if (networkEventKind(event) === "module") {
    if (targets.length) return targets;
    // No loc/body: one honest file-level target (the component block),
    // not every block the module load lit.
    const matches = matchLiveEvent(event, files);
    const match = matches.find((entry) => entry.blockId) ?? matches[0];
    if (!match) return targets;
    const entry = files.find((file) => file.file === match.file);
    const block = entry?.blocks.find((candidate) => candidate.id === match.blockId);
    return [{
      file: match.file,
      blockId: match.blockId,
      blockName: match.blockName,
      line: block?.startLine ?? 0,
      reason: isLiveEventError(event) ? `module load failed: ${cleanPath(event.path)}` : match.reason,
    }];
  }
  for (const match of matchLiveEvent(event, files)) {
    const line = faultyLineForMatch(event, match, files);
    const key = `${match.file}:${line}:${match.blockId}`;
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
    .filter((event) => event.requestBody !== undefined || event.responseBody !== undefined)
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
        values: realInputValues(first.inputs, event),
        body: event.responseBody ?? event.requestBody,
        label: `real · ${liveEventLabel(event)}${realInputAgeLabel(event, now)}`,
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
      + "Check the capture status above: if the page is not connected, open the agent preview; "
      + "if it is connected, poke the part of the app that makes a fetch/XHR API call.";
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
