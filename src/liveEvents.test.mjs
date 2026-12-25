import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks } from "./blocks.ts";
import { buildLiveFiles, buildLiveHits, isIgnorablePath, isLiveEventError, isLiveSourcePath, liveEventLabel, matchLiveEvent, parseLogRequestEvents, pickLiveChip } from "./liveEvents.ts";

// Palette-shaped project: Vue client under client/, Express server under
// server/ with route files mounted at /api/<name>.
const files = [
  {
    file: "client/src/components/PostCard.vue",
    text: "<template><article>{{ post.title }}</article></template>\n<script setup>\nconst props = defineProps(['post']);\nfunction open() {}\n</script>",
  },
  {
    file: "client/src/stores/auth.ts",
    text: "import { defineStore } from 'pinia';\nexport const useAuth = defineStore('auth', () => {\n  async function login() { return fetch('/api/auth/login', { method: 'POST' }); }\n  return { login };\n});",
  },
  {
    file: "client/src/main.ts",
    text: "import { createApp } from 'vue';\nconst app = createApp({});\napp.mount('#app');",
  },
  {
    file: "server/src/routes/posts.ts",
    text: [
      "import { Router } from 'express';",
      "const router = Router();",
      "async function listPosts(req, res) { res.json([]); }",
      "async function createPost(req, res) { res.status(201).json({}); }",
      "async function getPost(req, res) { res.json({}); }",
      "router.get('/', listPosts);",
      "router.post('/', requireAuth, createPost);",
      "router.get('/:id', getPost);",
      "export default router;",
    ].join("\n"),
  },
  {
    file: "server/src/routes/auth.ts",
    text: [
      "import { Router } from 'express';",
      "const router = Router();",
      "async function login(req, res) { res.json({}); }",
      "router.post('/login', login);",
      "export default router;",
    ].join("\n"),
  },
].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));

const event = (method, path) => ({
  id: 1, method, path, status: 200, durationMs: 5, at: "", port: 5173, source: "preview",
});
const names = (method, path) => matchLiveEvent(event(method, path), files).map((match) => match.blockName);

test("vite module paths light their file blocks", () => {
  assert.deepEqual(names("GET", "/src/stores/auth.ts"), ["useAuth"]);
  assert.deepEqual(names("GET", "/src/main.ts?t=123"), ["app"]);
  // A .vue file lights its component and script blocks.
  const vue = matchLiveEvent(event("GET", "/src/components/PostCard.vue"), files);
  assert.ok(vue.every((match) => match.file === "client/src/components/PostCard.vue"));
  assert.deepEqual(vue.map((match) => match.blockName), ["PostCard", "props", "open"]);
});

test("api paths light route handlers by method", () => {
  assert.deepEqual(names("GET", "/api/posts"), ["listPosts"]);
  assert.deepEqual(names("POST", "/api/posts"), ["createPost"]);
  assert.deepEqual(names("GET", "/api/posts/42"), ["getPost"]);
  // Server handler plus the client store block that fetched it.
  assert.deepEqual(names("POST", "/api/auth/login"), ["login", "useAuth"]);
});

test("assets and vite internals match nothing", () => {
  for (const path of [
    "/assets/index-abc.css",
    "/node_modules/.vite/deps/vue.js?v=1",
    "/@vite/client",
    "/favicon.ico",
    "/uploads/cat.png",
    "/",
  ]) {
    assert.deepEqual(names("GET", path), [], path);
  }
  assert.equal(isIgnorablePath("/src/main.ts"), false);
});

test("unknown api path stays dark instead of guessing", () => {
  assert.deepEqual(names("GET", "/api/widgets"), []);
});

test("request lines parse from server logs", () => {
  const logs = [
    "palette-server listening on 3000",
    "GET /api/posts 200 12.345 ms - 512",
    '::1 - - [16/Dec/2026] "POST /api/auth/login HTTP/1.1" 200 34',
    "Error: ENOENT mkdir '/data'",
  ].join("\n");
  const events = parseLogRequestEvents(logs, 7);
  assert.equal(events.length, 2);
  assert.deepEqual(
    events.map((entry) => [entry.method, entry.path, entry.status]),
    [["GET", "/api/posts", 200], ["POST", "/api/auth/login", 200]],
  );
  assert.ok(events[0].durationMs > 12);
  assert.deepEqual(names(events[0].method, events[0].path), ["listPosts"]);
});

test("named routers, mounts, inline handlers, and route chains", () => {
  const project = [
    {
      file: "server/src/index.ts",
      text: "import postsRouter from './routes/posts.js';\napp.use('/api/posts', postsRouter);",
    },
    {
      file: "server/src/routes/posts.ts",
      text: [
        "const postsRouter = Router();",
        "async function createPost(req, res) {}",
        "async function updatePost(req, res) {}",
        "postsRouter.post('/', requireAuth, createPost);",
        "postsRouter.route('/:id').put(requireAuth(), updatePost);",
        "postsRouter.delete('/:id', async (req, res) => { await remove(req.params.id); });",
        "export default postsRouter;",
      ].join("\n"),
    },
  ].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const match = (method, path) =>
    matchLiveEvent(event(method, path), project).map((entry) => entry.blockName);
  assert.deepEqual(match("POST", "/api/posts"), ["createPost"]);
  assert.deepEqual(match("PUT", "/api/posts/42"), ["updatePost"]);
  // Inline handler: file-level match, no guessed box.
  assert.deepEqual(match("DELETE", "/api/posts/42"), ["posts"]);
  // Client base URL already carries /api, so it calls /posts.
  assert.deepEqual(match("POST", "/posts"), ["createPost"]);
});

test("browser-reported api calls map like proxied ones", () => {
  const reported = { ...event("POST", "/api/posts"), source: "browser", port: 3000, status: 201 };
  assert.deepEqual(
    matchLiveEvent(reported, files).map((match) => match.blockName),
    ["createPost"],
  );
});

test("generic api(path, { method }) wrapper and req.method dispatch light by method", () => {
  // DeepSeek todo shape: public/app.js talks through one api() wrapper,
  // the create call sits in an anonymous submit handler (not a block),
  // and the server is hand-written node:http dispatch, no router.
  const project = [
    {
      file: "public/app.js",
      text: [
        "async function api(path, options = {}) {",
        "  const res = await fetch(path, { headers: {}, ...options });",
        "  return res.json();",
        "}",
        "async function refresh() { const data = await api('/api/todos'); render(data.todos); }",
        "async function toggleDone(id, done) {",
        "  await api(`/api/todos/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ done }) });",
        "  await refresh();",
        "}",
        "async function saveEdit(id, title) {",
        "  await api(`/api/todos/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) });",
        "}",
        "async function deleteTodo(id) { await api(`/api/todos/${encodeURIComponent(id)}`, { method: 'DELETE' }); }",
        "formEl.addEventListener('submit', async (event) => {",
        "  event.preventDefault();",
        "  await api('/api/todos', { method: 'POST', body: JSON.stringify({ title }) });",
        "});",
      ].join("\n"),
    },
    {
      file: "src/server.js",
      text: [
        "import { createServer } from 'node:http';",
        "export function createApp(store) {",
        "  return createServer(async (req, res) => {",
        "    const pathname = new URL(req.url, 'http://x').pathname;",
        "    const todoMatch = pathname.match(/^\\/api\\/todos\\/([^/]+)$/);",
        "    if (req.method === 'GET' && pathname === '/api/todos') return send(res, store.list());",
        "    if (req.method === 'POST' && pathname === '/api/todos') return send(res, store.create());",
        "    if (req.method === 'PATCH' && todoMatch) return send(res, store.update(todoMatch[1]));",
        "    if (req.method === 'DELETE' && todoMatch) return send(res, store.remove(todoMatch[1]));",
        "  });",
        "}",
      ].join("\n"),
    },
  ].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const match = (method, path, extra = {}) =>
    matchLiveEvent({ ...event(method, path), ...extra }, project).map((entry) => entry.blockName);
  assert.deepEqual(match("GET", "/api/todos"), ["createApp", "refresh"]);
  // Anonymous submit handler is not a block: the api() wrapper lights.
  assert.deepEqual(match("POST", "/api/todos"), ["createApp", "api"]);
  assert.deepEqual(match("PATCH", "/api/todos/42"), ["createApp", "toggleDone", "saveEdit"]);
  // Captured body keys pick the exact PATCH caller.
  assert.deepEqual(match("PATCH", "/api/todos/42", { requestBody: { done: true } }), ["createApp", "toggleDone"]);
  assert.deepEqual(match("PATCH", "/api/todos/42", { requestBody: { title: "x" } }), ["createApp", "saveEdit"]);
  assert.deepEqual(match("DELETE", "/api/todos/42"), ["createApp", "deleteTodo"]);
  // No such route or caller: stays dark.
  assert.deepEqual(match("POST", "/api/todos/42"), []);
  assert.deepEqual(match("PUT", "/api/todos"), []);
});

test("inline express handler lights its enclosing block, fetch method is respected", () => {
  const project = [
    {
      file: "src/server.js",
      text: [
        "export function createApp(app, store) {",
        "  app.post('/api/todos', async (req, res) => { res.json(store.create(req.body)); });",
        "  app.get('/api/todos', async (req, res) => { res.json(store.list()); });",
        "}",
      ].join("\n"),
    },
    {
      file: "public/app.js",
      text: "async function createTodo(title) { return fetch('/api/todos', { method: 'POST', body: JSON.stringify({ title }) }); }",
    },
  ].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const match = (method, path) =>
    matchLiveEvent(event(method, path), project).map((entry) => entry.blockName);
  assert.deepEqual(match("POST", "/api/todos"), ["createApp", "createTodo"]);
  // The POST fetch caller must not light for a GET.
  assert.deepEqual(match("GET", "/api/todos"), ["createApp"]);
});

test("pino json, arrow, and status-first log lines parse", () => {
  const logs = [
    JSON.stringify({ level: 30, req: { method: "POST", url: "/api/posts" }, res: { statusCode: 201 }, responseTime: 7.5 }),
    "PUT /api/posts/42 -> 200 in 3ms",
    "201 POST /api/auth/login",
    "GET /api/posts?limit=5 200 0.012 s",
  ].join("\n");
  const events = parseLogRequestEvents(logs, 9);
  assert.deepEqual(
    events.map((entry) => [entry.method, entry.path, entry.status]),
    [["POST", "/api/posts", 201], ["PUT", "/api/posts/42", 200],
     ["POST", "/api/auth/login", 201], ["GET", "/api/posts", 200]],
  );
  assert.ok(events[0].durationMs > 7);
  assert.ok(events[3].durationMs > 11);
});

test("latest real input matches by route/block and maps body fields", async () => {
  const { latestRealInputForBlock, realInputValues } = await import("./liveEvents.ts");
  const files = [{
    file: "server/src/routes/posts.ts",
    text: "router.post('/', createPost); function createPost(title) { return title; }",
    blocks: parseBlocks("function createPost(title) { return title; }"),
  }];
  const block = files[0].blocks[0];
  const events = [
    { id: 1, method: "POST", path: "/api/posts", status: 201, durationMs: 5, at: "", port: 3000, source: "browser", requestBody: { title: "Old" } },
    { id: 2, method: "POST", path: "/api/posts", status: 201, durationMs: 5, at: "", port: 3000, source: "browser", requestBody: { title: "Real title" }, responseBody: { id: 9, title: "Real title" } },
    { id: 3, method: "GET", path: "/api/users", status: 200, durationMs: 5, at: "", port: 3000, source: "browser", responseBody: { users: [] } },
  ];
  const choice = latestRealInputForBlock(block, files[0].file, events, files);
  assert.equal(choice.event.id, 2);
  assert.deepEqual(choice.values, { title: "Real title" });
  assert.match(choice.label, /^real · POST \/api\/posts 201/);
  assert.deepEqual(realInputValues(["input"], events[1]), { input: { title: "Real title" } });
  assert.equal(latestRealInputForBlock(block, files[0].file, [events[2]], files), null);
});

test("chain blocks match captured api route via api method call", async () => {
  const {
    apiMethodCalls, captureDiagnostics, capturedBodyBytes,
    diagnoseRealInputForBlocks, realResponsesForApiMethods,
  } = await import("./liveEvents.ts");
  const feedVue = [
    "<template><main /></template>",
    "<script setup>",
    "async function loadFeed() { const r = await api.feed(page.value); posts.value.push(...r.posts); }",
    "</script>",
  ].join("\n");
  const chainFiles = [{
    file: "client/src/views/Feed.vue",
    text: feedVue,
    blocks: parseBlocks(feedVue, "client/src/views/Feed.vue"),
  }];
  const feed = chainFiles[0].blocks.find((block) => block.name === "Feed");
  const loadFeed = chainFiles[0].blocks.find((block) => block.name === "loadFeed");
  assert.ok(feed && loadFeed);
  assert.deepEqual(apiMethodCalls(loadFeed.code), [{ client: "api", method: "feed" }]);
  const events = [
    { id: 1, method: "GET", path: "/src/views/Feed.vue", status: 200, durationMs: 4, at: "2026-12-16T16:00:00Z", port: 5173, source: "preview" },
    { id: 2, method: "GET", path: "/api/feed", status: 200, durationMs: 9, at: "2026-12-16T16:00:01Z", port: 3000, source: "browser", responseBody: { posts: [{ id: 9 }], total: 1 } },
  ];
  // First block is the component; the chain as a whole still matches.
  const diagnosis = diagnoseRealInputForBlocks([feed, loadFeed], chainFiles[0].file, events, chainFiles);
  assert.equal(diagnosis.choice.event.id, 2);
  assert.match(diagnosis.choice.matchReason, /api\.feed/);
  assert.deepEqual(
    realResponsesForApiMethods(["feed", "login"], events),
    { feed: { posts: [{ id: 9 }], total: 1 } },
  );
  const diagnostics = captureDiagnostics(events, 12);
  assert.equal(diagnostics.eventsSeen, 12);
  assert.equal(diagnostics.bodiesCaptured, 1);
  assert.equal(diagnostics.responseBodies, 1);
  assert.equal(diagnostics.latest[0].id, 2);
  assert.ok(capturedBodyBytes(events[1].responseBody) > 10);
  // No-match reasons distinguish no bodies from wrong route.
  const noBodies = diagnoseRealInputForBlocks([feed, loadFeed], chainFiles[0].file, [events[0]], chainFiles);
  assert.equal(noBodies.choice, null);
  assert.equal(noBodies.reason, "No captured bodies yet.");
  const wrongRoute = diagnoseRealInputForBlocks([feed, loadFeed], chainFiles[0].file, [
    { ...events[1], id: 3, path: "/api/widgets", responseBody: { widgets: [] } },
  ], chainFiles);
  assert.equal(wrongRoute.choice, null);
  assert.equal(wrongRoute.reason, "No captured body matches Feed / loadFeed.");
});

test("api feed lights Feed component and loadFeed caller plus server handler", async () => {
  const { dedupeLiveEvents } = await import("./liveEvents.ts");
  const feedVue = [
    "<template><main /></template>",
    "<script setup>",
    "import { api } from '../api.ts';",
    "const posts = ref([]);",
    "async function loadFeed() { const r = await api.feed(1); posts.value.push(...r.posts); }",
    "onMounted(loadFeed);",
    "</script>",
  ].join("\n");
  const project = [
    { file: "client/src/views/Feed.vue", text: feedVue },
    { file: "client/src/components/PostCard.vue", text: "<template><article /></template>\n<script setup>\nfunction open() {}\n</script>" },
    { file: "server/src/routes/feed.ts", text: "async function getFeed(req, res) { res.json({}); }\nrouter.get('/', getFeed);" },
  ].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const matches = matchLiveEvent(event("GET", "/api/feed"), project);
  assert.deepEqual(matches.map((match) => match.blockName), ["getFeed", "Feed", "loadFeed"]);
  assert.ok(matches.every((match) => match.blockId));
  // Module load of the open file lights its blocks, query string and all.
  const module = matchLiveEvent(event("GET", "/src/views/Feed.vue?t=123"), project);
  assert.ok(module.some((match) => match.blockName === "Feed"));
  assert.ok(module.some((match) => match.blockName === "loadFeed"));
  assert.ok(module.every((match) => match.file === "client/src/views/Feed.vue"));
  // Proxy + browser copies of one call collapse, body copy wins.
  const deduped = dedupeLiveEvents([
    { ...event("GET", "/api/feed"), id: 1, source: "preview" },
    { ...event("GET", "/api/feed"), id: 2, source: "browser", responseBody: { posts: [] } },
    { ...event("GET", "/src/views/Feed.vue"), id: 3 },
  ]);
  assert.deepEqual(deduped.map((entry) => entry.id), [2, 3]);
});

test("app-shaped loading: live sources include vue/ts, runnable js alone matches nothing", () => {
  // Exactly what App.loadProjectFiles sees: file entries from /api/files,
  // fetched { path, text } sources, projectFiles narrowed to runnable JS.
  const feedVue = [
    "<template><main /></template>",
    "<script setup lang=\"ts\">",
    "import { api } from '../api.ts';",
    "const posts = ref([]);",
    "async function loadFeed() { const r = await api.feed(1); posts.value.push(...r.posts); }",
    "onMounted(loadFeed);",
    "</script>",
  ].join("\n");
  const entries = [
    { path: "client/src/views/Feed.vue", kind: "file" },
    { path: "client/src/components/PostCard.vue", kind: "file" },
    { path: "client/src/api.ts", kind: "file" },
    { path: "server/src/routes/feed.ts", kind: "file" },
    { path: "client/dist/assets/index-abc.js", kind: "file" },
    { path: "client/src/main.js", kind: "file" },
    { path: "README.md", kind: "file" },
    { path: "client/src/views", kind: "folder" },
  ];
  const texts = {
    "client/src/views/Feed.vue": feedVue,
    "client/src/components/PostCard.vue": "<template><article /></template>\n<script setup>\nfunction open() {}\n</script>",
    "client/src/api.ts": "export const api = { feed: (page) => fetch(`/api/feed?page=${page}`) };",
    "server/src/routes/feed.ts": "async function getFeed(req, res) { res.json({}); }\nrouter.get('/', getFeed);",
    "client/dist/assets/index-abc.js": "function bundled() {}",
    "client/src/main.js": "function boot() {}",
  };
  const liveSourceFiles = entries
    .filter((entry) => entry.kind === "file" && isLiveSourcePath(entry.path))
    .map((entry) => ({ path: entry.path, text: texts[entry.path] }));
  assert.deepEqual(liveSourceFiles.map((file) => file.path), [
    "client/src/views/Feed.vue",
    "client/src/components/PostCard.vue",
    "client/src/api.ts",
    "server/src/routes/feed.ts",
    "client/src/main.js",
  ]);
  // The old matcher input: runnable JS only. Palette has none of the
  // relevant blocks there, so /api/feed matched zero — the live bug.
  const runnableOnly = buildLiveFiles(
    liveSourceFiles.filter((file) => /\.(js|mjs|cjs)$/.test(file.path)),
    null,
  );
  assert.deepEqual(matchLiveEvent(event("GET", "/api/feed"), runnableOnly), []);
  // Live source set + open-file overlay (current blocks, as App passes).
  const liveFiles = buildLiveFiles(liveSourceFiles, {
    path: "client/src/views/Feed.vue",
    text: feedVue,
    blocks: parseBlocks(feedVue, "client/src/views/Feed.vue"),
  });
  const considered = liveFiles.reduce((sum, entry) => sum + entry.blocks.length, 0);
  assert.ok(considered >= 6, `blocks considered: ${considered}`);
  // Server handler, component, caller, and the api client block itself.
  assert.deepEqual(
    matchLiveEvent(event("GET", "/api/feed"), liveFiles).map((match) => match.blockName),
    ["getFeed", "Feed", "loadFeed", "api"],
  );
  assert.ok(
    matchLiveEvent(event("GET", "/src/components/PostCard.vue"), liveFiles)
      .some((match) => match.blockName === "PostCard"),
  );
  // Open file is considered even if the source load has not landed yet.
  const overlayOnly = buildLiveFiles([], {
    path: "client/src/views/Feed.vue",
    text: feedVue,
    blocks: parseBlocks(feedVue, "client/src/views/Feed.vue"),
  });
  assert.deepEqual(
    matchLiveEvent(event("GET", "/api/feed"), overlayOnly).map((match) => match.blockName),
    ["Feed", "loadFeed"],
  );
});

test("failed live hits are errors and win a mixed batch", () => {
  const withStatus = (status, source = "browser", path = "/api/feed") => ({
    id: status, method: "GET", path, status, durationMs: 7, at: "", port: 3000, source,
  });
  // Success stays green, including 304 module revalidation.
  for (const status of [200, 201, 204, 301, 304]) {
    assert.equal(isLiveEventError(withStatus(status)), false, `status ${status}`);
  }
  // 4xx/5xx, the preview proxy 502, and browser network status 0 fail.
  for (const status of [400, 401, 404, 500, 502, 503]) {
    assert.equal(isLiveEventError(withStatus(status)), true, `status ${status}`);
  }
  assert.equal(isLiveEventError(withStatus(0, "browser")), true);
  assert.equal(isLiveEventError(withStatus(0, "preview")), true);
  // Bare log lines carry status 0 for "not logged", not a network failure.
  assert.equal(isLiveEventError(withStatus(0, "log")), false);
  assert.equal(liveEventLabel(withStatus(0)), "GET /api/feed 0 network · 7 ms");
  assert.equal(liveEventLabel(withStatus(502)), "GET /api/feed 502 · 7 ms");

  const feedMatch = { file: "client/src/views/Feed.vue", blockId: "Feed", blockName: "Feed", reason: "test" };
  const loadFeedMatch = { file: "client/src/views/Feed.vue", blockId: "loadFeed", blockName: "loadFeed", reason: "test" };
  const moduleOk = {
    event: withStatus(304, "preview", "/src/views/Feed.vue"),
    matches: [feedMatch, loadFeedMatch],
  };
  const apiOk = { event: withStatus(200), matches: [feedMatch, loadFeedMatch] };
  const apiDown = { event: withStatus(0), matches: [feedMatch, loadFeedMatch] };

  // Server stopped, client still serving: successful module load plus
  // failed API call in one batch pulses red, in either order.
  for (const batch of [[moduleOk, apiDown], [apiDown, moduleOk], [apiOk, apiDown]]) {
    const hits = buildLiveHits(batch, 1234);
    assert.equal(hits["client/src/views/Feed.vue::Feed"].ok, false);
    assert.equal(hits["client/src/views/Feed.vue::loadFeed"].ok, false);
    assert.match(hits["client/src/views/Feed.vue::loadFeed"].label, /0 network/);
    assert.equal(pickLiveChip(batch).event.status, 0);
  }
  // Pure success stays green and the chip prefers the API call.
  const okHits = buildLiveHits([moduleOk, apiOk], 1234);
  assert.equal(okHits["client/src/views/Feed.vue::Feed"].ok, true);
  assert.equal(pickLiveChip([moduleOk, apiOk]).event.path, "/api/feed");
  assert.equal(pickLiveChip([]), null);
});

test("network inspector filters, explains status, flags malformed json", async () => {
  const { filterNetworkEvents, formatCapturedBody, statusExplanation, statusMessage, bodyExcerpt } =
    await import("./liveEvents.ts");
  const events = [
    { id: 1, method: "GET", path: "/src/views/Feed.vue", status: 304, durationMs: 2, at: "2026-12-16T18:00:01Z", port: 5173, source: "preview" },
    { id: 2, method: "GET", path: "/api/feed", status: 500, durationMs: 3, at: "2026-12-16T18:00:02Z", port: 3000, source: "browser", responseBody: { error: "boom" } },
    { id: 3, method: "POST", path: "/api/posts", status: 201, durationMs: 4, at: "2026-12-16T18:00:03Z", port: 3000, source: "browser" },
    { id: 4, method: "GET", path: "/api/auth/me", status: 0, durationMs: 1, at: "2026-12-16T18:00:04Z", port: 3000, source: "browser" },
  ];
  assert.deepEqual(filterNetworkEvents(events, "all").map((e) => e.id), [4, 3, 2, 1]);
  assert.deepEqual(filterNetworkEvents(events, "errors").map((e) => e.id), [4, 2]);
  assert.deepEqual(filterNetworkEvents(events, "api").map((e) => e.id), [4, 3, 2]);
  assert.deepEqual(filterNetworkEvents(events, "modules").map((e) => e.id), [1]);
  assert.match(statusExplanation(events[1]), /500 Internal Server Error/);
  assert.match(statusExplanation(events[3]), /Network failure/);
  assert.match(statusExplanation({ ...events[1], status: 401 }), /401 Unauthorized/);
  assert.equal(bodyExcerpt(events[1].responseBody), "boom");
  // Pretty JSON, malformed JSON-shaped text, declared-json plain text,
  // and honest plain text.
  assert.equal(formatCapturedBody({ a: 1 }).text, '{\n  "a": 1\n}');
  const malformed = formatCapturedBody('{"title": }', { "content-type": "application/json" });
  assert.equal(malformed.malformed, true);
  assert.match(malformed.note, /Malformed JSON/);
  assert.equal(formatCapturedBody("not json", { "content-type": "application/json" }).malformed, true);
  assert.equal(formatCapturedBody("plain error text", { "content-type": "text/plain" }).malformed, false);
  assert.equal(formatCapturedBody(undefined).text, "");
  // Detail line is code + message only; JSON bodies flag for the
  // editor's JSON highlighting, plain text does not.
  assert.equal(statusMessage({ ...events[1], status: 200 }), "200 OK");
  assert.equal(statusMessage(events[1]), "500 Internal Server Error");
  assert.equal(statusMessage(events[3]), "0 Network failure");
  assert.equal(formatCapturedBody({ a: 1 }).json, true);
  assert.equal(formatCapturedBody('{"a":1}').json, true);
  assert.equal(malformed.json, true);
  assert.equal(formatCapturedBody("plain error text", { "content-type": "text/plain" }).json, false);
  assert.equal(formatCapturedBody(undefined).json, false);
});

test("network targets find call line, handler, and stack frames", async () => {
  const { networkTargets, stackTraceTargets, faultyLineForMatch } = await import("./liveEvents.ts");
  const feedVue = [
    "<template><main /></template>",          // 1
    "<script setup>",                          // 2
    "import { api } from '../api.ts';",        // 3
    "const posts = ref([]);",                  // 4
    "async function loadFeed() {",             // 5
    "  const r = await api.feed(1);",          // 6
    "  posts.value.push(...r.posts);",         // 7
    "}",                                       // 8
    "</script>",                               // 9
  ].join("\n");
  const feedRoute = [
    "async function getFeed(req, res) {",      // 1
    "  throw new Error('db down');",           // 2
    "}",                                       // 3
    "router.get('/', getFeed);",               // 4
  ].join("\n");
  const project = [
    { file: "client/src/views/Feed.vue", text: feedVue },
    { file: "server/src/routes/feed.ts", text: feedRoute },
  ].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const failed = {
    id: 9, method: "GET", path: "/api/feed", status: 500, durationMs: 3,
    at: "", port: 3000, source: "browser",
    responseBody: {
      error: "db down",
      stack: "Error: db down\n    at getFeed (/app/server/src/routes/feed.ts:2:9)\n    at Layer.handle (/app/node_modules/express/lib/router/layer.js:95:5)",
    },
  };
  const targets = networkTargets(failed, project);
  // Stack frame first (exact throw line), then client caller call line,
  // component, and server handler. node_modules frame dropped.
  assert.deepEqual(
    targets.map((target) => [target.blockName, target.file, target.line]),
    [
      ["getFeed", "server/src/routes/feed.ts", 2],
      ["getFeed", "server/src/routes/feed.ts", 1],
      ["Feed", "client/src/views/Feed.vue", 2],
      ["loadFeed", "client/src/views/Feed.vue", 6],
    ],
  );
  assert.match(targets[0].reason, /stack frame/);
  // Log stack text resolves the same way; unknown files stay out.
  const fromLogs = stackTraceTargets(
    "Error at loadFeed (client/src/views/Feed.vue:6:21) at other (/elsewhere/nope.ts:1:1)",
    project,
  );
  assert.deepEqual(fromLogs.map((target) => [target.blockName, target.line]), [["loadFeed", 6]]);
  const loadFeed = project[0].blocks.find((block) => block.name === "loadFeed");
  assert.equal(
    faultyLineForMatch(failed, { file: project[0].file, blockId: loadFeed.id, blockName: "loadFeed", reason: "api.feed() caller" }, project),
    6,
  );
});

test("debugger network errors scope to active file or chain, toggle collapses", async () => {
  const { debuggerNetworkErrors, toggleNetworkSelection, networkEventKey } =
    await import("./liveEvents.ts");
  const feedVue = [
    "<template><main /></template>",
    "<script setup>",
    "async function loadFeed() { return api.feed(1); }",
    "</script>",
  ].join("\n");
  const project = [
    { file: "client/src/views/Feed.vue", text: feedVue },
    { file: "server/src/routes/feed.ts", text: "async function getFeed(req, res) {}\nrouter.get('/', getFeed);" },
    { file: "server/src/routes/posts.ts", text: "async function createPost(req, res) {}\nrouter.post('/', createPost);" },
  ].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const loadFeed = project[0].blocks.find((block) => block.name === "loadFeed");
  const events = [
    { id: 1, method: "GET", path: "/api/feed", status: 500, durationMs: 3, at: "2026-12-16T18:00:01Z", port: 3000, source: "browser" },
    { id: 2, method: "GET", path: "/api/feed", status: 200, durationMs: 3, at: "2026-12-16T18:00:02Z", port: 3000, source: "browser" },
    { id: 3, method: "POST", path: "/api/posts", status: 500, durationMs: 3, at: "2026-12-16T18:00:03Z", port: 3000, source: "browser" },
    { id: 4, method: "GET", path: "/src/views/Feed.vue", status: 500, durationMs: 3, at: "2026-12-16T18:00:04Z", port: 5173, source: "preview" },
  ];
  // Active file scope: feed failure + Feed.vue module failure, not the
  // unrelated posts failure, never the successful call.
  assert.deepEqual(
    debuggerNetworkErrors(events, project, { file: "client/src/views/Feed.vue" }).map((e) => e.id),
    [4, 1],
  );
  // Chain scope from another file still catches the loadFeed caller
  // (and the Feed.vue module load, which matches loadFeed too).
  assert.deepEqual(
    debuggerNetworkErrors(events, project, { file: "client/src/main.ts", blockIds: [loadFeed.id] }).map((e) => e.id),
    [4, 1],
  );
  // No file, no chain: nothing is in scope.
  assert.deepEqual(debuggerNetworkErrors(events, project, { file: "" }), []);
  // Click selects, click again collapses, another row switches.
  assert.equal(toggleNetworkSelection("", events[0]), networkEventKey(events[0]));
  assert.equal(toggleNetworkSelection(networkEventKey(events[0]), events[0]), "");
  assert.equal(toggleNetworkSelection(networkEventKey(events[0]), events[2]), networkEventKey(events[2]));
});

test("network performance aggregates routes with avg p95 max error rate", async () => {
  const { networkPerformance, slowestNetworkEvents, networkRoutePattern } =
    await import("./liveEvents.ts");
  const make = (id, method, path, status, durationMs) => ({
    id, method, path, status, durationMs, at: "", port: 3000, source: "browser",
  });
  const events = [
    ...Array.from({ length: 20 }, (_, index) =>
      make(index + 1, "GET", "/api/feed", index === 0 ? 500 : 200, (index + 1) * 10)),
    make(21, "GET", "/api/posts/42", 200, 30),
    make(22, "GET", "/api/posts/43", 404, 50),
    make(23, "POST", "/api/posts", 201, 0),
  ];
  const routes = networkPerformance(events);
  // Slowest p95 first; id segments fold into one route.
  assert.equal(networkRoutePattern("/api/posts/42"), "/api/posts/:id");
  assert.deepEqual(routes.map((route) => route.key), ["GET /api/feed", "GET /api/posts/:id", "POST /api/posts"]);
  const feed = routes[0];
  assert.equal(feed.count, 20);
  assert.equal(feed.errors, 1);
  assert.equal(feed.errorRate, 0.05);
  assert.equal(feed.averageMs, 105);
  assert.equal(feed.p95Ms, 190);
  assert.equal(feed.maxMs, 200);
  assert.equal(feed.slowest.id, 20);
  const post = routes[1];
  assert.equal(post.count, 2);
  assert.equal(post.errorRate, 0.5);
  assert.equal(post.averageMs, 40);
  // Untimed route: counted, timings honestly zero.
  assert.equal(routes[2].averageMs, 0);
  assert.deepEqual(slowestNetworkEvents(events, 3).map((e) => e.id), [20, 19, 18]);
  assert.deepEqual(networkPerformance([]), []);
});


test("vite module 500 body parses to exact faulty target and debugger scope", async () => {
  const {
    codeErrorForEvent, debuggerNetworkErrors, networkTargets,
    parseViteErrorBody, statusExplanation,
  } = await import("./liveEvents.ts");
  const lines = [
    "<template><main /></template>",
    "<script setup lang=\"ts\">",
    "const loading = ref(false);",
    "async function loadFeed() {",
  ];
  while (lines.length < 113) lines.push(`  // filler ${lines.length}`);
  lines.push("  loading.value = \"potato\";"); // line 114
  lines.push("}", "</script>");
  const feedVue = lines.join("\n");
  const project = [
    { file: "client/src/views/Feed.vue", text: feedVue },
    { file: "client/src/components/PostCard.vue", text: "<template><article /></template>\n<script setup>\nfunction open() {}\n</script>" },
  ].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const frame = [
    "112 |   // filler",
    "113 |   // filler",
    "> 114 |   loading.value = \"potato\";",
    "      |                     ^",
  ].join("\n");
  const bodies = [
    {
      err: {
        message: "Type 'string' is not assignable to type 'boolean'.",
        id: "/app/client/src/views/Feed.vue",
        plugin: "vite:vue",
        frame,
        loc: { file: "/app/client/src/views/Feed.vue", line: 114, column: 19 },
        stack: "Error: bad type\n    at loadFeed (/app/client/src/views/Feed.vue:114:19)",
      },
    },
    `<html><script>document.body.appendChild(new ErrorOverlay(${JSON.stringify({
      message: "Type 'string' is not assignable to type 'boolean'.",
      id: "/src/views/Feed.vue",
      plugin: "vite:vue",
      frame,
      loc: { line: 114, column: 19 },
    })}))</script></html>`,
    [
      "[vite] Internal server error: Type 'string' is not assignable to type 'boolean'.",
      "  Plugin: vite:vue",
      "  File: /app/client/src/views/Feed.vue:114:19",
      frame,
    ].join("\n"),
  ];
  bodies.forEach((responseBody, index) => {
    const failed = {
      id: 20 + index, method: "GET", path: "/src/views/Feed.vue", status: 500,
      durationMs: 6, at: "2026-12-16T19:13:00Z", port: 5173,
      source: "preview", responseBody,
    };
    const info = codeErrorForEvent(failed);
    assert.match(info.message, /not assignable to type 'boolean'/);
    assert.equal(info.line, 114);
    assert.equal(info.column, 19);
    assert.equal(info.plugin, "vite:vue");
    assert.match(info.frame, /loading\.value = "potato"/);
    // Exact target only: loadFeed at line 114, not every Feed block.
    assert.deepEqual(
      networkTargets(failed, project).map((target) =>
        [target.blockName, target.file, target.line]),
      [["loadFeed", "client/src/views/Feed.vue", 114]],
    );
    // Debugger scope: active Feed.vue file, and chain loadFeed.
    assert.deepEqual(
      debuggerNetworkErrors([failed], project, { file: "client/src/views/Feed.vue" })
        .map((entry) => entry.id),
      [failed.id],
    );
    const loadFeed = project[0].blocks.find((block) => block.name === "loadFeed");
    assert.deepEqual(
      debuggerNetworkErrors([failed], project, {
        file: "client/src/components/PostCard.vue", blockIds: [loadFeed.id],
      }).map((entry) => entry.id),
      [failed.id],
    );
    assert.match(statusExplanation(failed), /Vite could not transform\/load this module/);
  });
  // Frame-only body: line from the frame, file from the module path.
  const frameOnly = parseViteErrorBody(frame, "/src/views/Feed.vue");
  assert.equal(frameOnly.line, 114);
  assert.equal(frameOnly.file, "/src/views/Feed.vue");
  // No body at all: one honest module target, still in Debugger scope.
  const bare = {
    id: 30, method: "GET", path: "/src/views/Feed.vue", status: 500,
    durationMs: 6, at: "", port: 5173, source: "preview",
  };
  assert.equal(networkTargets(bare, project).length, 1);
  // No loc in payload: type-check scan of the failed file finds the
  // exact potato line instead of the <script> tag line.
  assert.equal(networkTargets(bare, project)[0].line, 114);
  assert.equal(networkTargets(bare, project)[0].blockName, "loadFeed");
  assert.match(networkTargets(bare, project)[0].message, /loading\.value is boolean, but "potato" is string/);
  assert.deepEqual(
    debuggerNetworkErrors([bare], project, { file: "client/src/views/Feed.vue" })
      .map((entry) => entry.id),
    [30],
  );
  assert.deepEqual(
    debuggerNetworkErrors([bare], project, { file: "client/src/components/PostCard.vue" }),
    [],
  );
});

test("realistic vite overlay payloads parse to exact line, never try {", async () => {
  const { bodyExcerpt, codeErrorForEvent, networkTargets, parseViteErrorBody } =
    await import("./liveEvents.ts");
  const lines = ["<template><main /></template>", "<script setup lang=\"ts\">",
    "const loading = ref(false);", "async function loadFeed() {", "  try {"];
  while (lines.length < 113) lines.push(`    // filler ${lines.length}`);
  lines.push("    loading.value = \"potato\";"); // line 114
  lines.push("  } catch {}", "}", "</script>");
  const project = [{ file: "client/src/views/Feed.vue", text: lines.join("\n") }]
    .map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const frame = [
    "112 |     // filler",
    "113 |     // filler",
    "> 114 |     loading.value = \"potato\";",
    "      |                     ^",
  ].join("\n");
  const payload = {
    message: "Type 'string' is not assignable to type 'boolean'.",
    stack: "Error: Type 'string' is not assignable to type 'boolean'.\n    at TransformPluginContext.error (file:///app/node_modules/vite/dist/node/chunks/dep.js:1:1)",
    id: "/app/client/src/views/Feed.vue",
    frame, plugin: "vite:vue",
    loc: { file: "/app/client/src/views/Feed.vue", line: 114, column: 19 },
  };
  // Vite error page: style block + ErrorOverlay JSON with < escaped.
  const overlayHtml = [
    "<!DOCTYPE html><html><head><style>.overlay{color:red}</style></head><body>",
    "<script type=\"module\">",
    "import { ErrorOverlay } from '/@vite/client'",
    `document.body.appendChild(new ErrorOverlay(${JSON.stringify(payload).replace(/</g, "\\u003c")}))`,
    "</script></body></html>",
  ].join("\n");
  // JS-literal variant JSON.parse refuses: single quotes + undefined.
  const jsLiteral = `<html><body><script>document.body.appendChild(new ErrorOverlay({` +
    `message: 'Type \\'string\\' is not assignable to type \\'boolean\\'.', id: '/src/views/Feed.vue',` +
    `plugin: 'vite:vue', pluginCode: undefined, frame: ${JSON.stringify(frame)},` +
    `loc: { file: '/app/client/src/views/Feed.vue', line: 114, column: 19 }}))</script></body></html>`;
  // Checker diagnostic text with tilde underline, no pipe frame.
  const checker = [
    "client/src/views/Feed.vue:114:19 - error TS2322: Type 'string' is not assignable to type 'boolean'.",
    "",
    "114     loading.value = \"potato\";",
    "        ~~~~~~~~~~~~~",
  ].join("\n");
  // Unmarked frame + source-line message: no exact loc, fallback scan.
  const vague = { err: { message: "try {", id: "/src/views/Feed.vue",
    frame: "84 | <script setup lang=\"ts\">\n105 |   try {\n114 |   loading.value = \"potato\";" } };
  [overlayHtml, jsLiteral, checker, vague].forEach((responseBody, index) => {
    const failed = { id: 50 + index, method: "GET", path: "/src/views/Feed.vue",
      status: 500, durationMs: 5, at: "", port: 5173, source: "preview", responseBody };
    const targets = networkTargets(failed, project);
    assert.equal(targets[0].line, 114, `body ${index}`);
    assert.equal(targets[0].blockName, "loadFeed", `body ${index}`);
    const info = codeErrorForEvent(failed);
    assert.notEqual(info?.message, "try {");
    assert.notEqual(bodyExcerpt(responseBody), "try {");
  });
  assert.equal(parseViteErrorBody(overlayHtml).line, 114);
  assert.match(parseViteErrorBody(overlayHtml).message, /not assignable/);
  assert.equal(parseViteErrorBody(jsLiteral).line, 114);
  assert.equal(parseViteErrorBody(checker).line, 114);
  assert.match(parseViteErrorBody(checker).message, /not assignable/);
});

test("vite overlay with script + template frames: script primary, template listed", async () => {
  const { codeErrorForEvent, networkTargets, parseViteErrorBody } =
    await import("./liveEvents.ts");
  // Feed.vue: template to line 83, <script> at 84, potato at 114.
  const lines = ["<template>"];
  while (lines.length < 27) lines.push(`  <!-- filler ${lines.length} -->`);
  lines.push(
    "        <v-spacer />", // 28
    "        <v-btn v-if=\"auth.me\" color=\"deep-purple-darken-3\" @click=\"createDialog = true\">", // 29
    "          <v-icon start>mdi-plus</v-icon> New post", // 30
    "        </v-btn>", // 31
    "        <v-btn v-else variant=\"outlined\" @click=\"$router.push('/register')\">", // 32
  );
  while (lines.length < 82) lines.push(`  <!-- filler ${lines.length} -->`);
  lines.push("</template>", "<script setup lang=\"ts\">"); // 83, 84
  lines.push("const loading = ref(false);", "async function loadFeed() {", "  try {");
  while (lines.length < 111) lines.push(`    // filler ${lines.length}`);
  lines.push(
    "  } finally {", // 112
    "    // loading.value = false;", // 113
    "    loading.value = \"potato\"\";", // 114
    "  }", // 115
    "}", // 116
    "</script>",
  );
  assert.equal(lines[83], "<script setup lang=\"ts\">");
  assert.match(lines[113], /potato/);
  const project = [{ file: "client/src/views/Feed.vue", text: lines.join("\n") }]
    .map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  // Exact overlay text from the live screenshot: script frame
  // 112-116 unmarked, template frame 28-32 for loc 31:26.
  const overlay = [
    "[plugin:vite:vue] [vue/compiler-sfc] Unterminated string constant. (31:26)",
    "",
    "/workspace/palette-app/client/src/views/Feed.vue",
    "112|   } finally {",
    "113|     // loading.value = false;",
    "114|     loading.value = \"potato\"\";",
    "115|   }",
    "116| }",
    "",
    "/workspace/palette-app/client/src/views/Feed.vue:31:26",
    "28 |         <v-spacer />",
    "29 |         <v-btn v-if=\"auth.me\" color=\"deep-purple-darken-3\" @click=\"createDialog = true\">",
    "30 |           <v-icon start>mdi-plus</v-icon> New post",
    "   |                          ^",
    "31 |         </v-btn>",
    "32 |         <v-btn v-else variant=\"outlined\" @click=\"$router.push('/register')\">",
    "",
    "    at constructor (/workspace/palette-app/client/node_modules/@babel/parser/lib/index.js:1:1)",
    "    at readStringContents (/workspace/palette-app/client/node_modules/@babel/parser/lib/index.js:2:2)",
  ].join("\n");
  const templateFrame = overlay.split("\n").slice(10, 16).join("\n");
  const bodies = [
    overlay,
    { err: {
      message: overlay,
      id: "/workspace/palette-app/client/src/views/Feed.vue",
      plugin: "vite:vue",
      frame: templateFrame,
      loc: { file: "/workspace/palette-app/client/src/views/Feed.vue", line: 31, column: 26 },
      stack: "Error: Unterminated string constant.\n    at constructor (/workspace/palette-app/client/node_modules/@babel/parser/lib/index.js:1:1)",
    } },
  ];
  bodies.forEach((responseBody, index) => {
    const failed = { id: 60 + index, method: "GET", path: "/src/views/Feed.vue",
      status: 500, durationMs: 6, at: "", port: 5173, source: "preview", responseBody };
    const info = codeErrorForEvent(failed);
    assert.match(info.message, /Unterminated string constant/, `body ${index}`);
    // Both frames parsed, script first, template second; deduped.
    assert.equal(info.frames.length, 2, `body ${index}`);
    assert.match(info.frames[0].frame, /loading\.value = "potato"/);
    assert.equal(info.frames[0].startLine, 112);
    assert.equal(info.frames[0].endLine, 116);
    assert.match(info.frames[1].frame, /v-icon/);
    assert.equal(info.frames[1].line, 31);
    assert.ok(info.locations.some((loc) => loc.line === 31 && loc.column === 26));
    // Primary annotation: script/type line 114 in loadFeed.
    // Secondary: template loc 31, listed once despite loc + frame
    // header + locations all naming it.
    const targets = networkTargets(failed, project);
    assert.deepEqual(
      targets.map((target) => [target.blockName, target.line]),
      [["loadFeed", 114], ["Feed", 31]],
      `body ${index}`,
    );
    assert.match(targets[0].message, /loading\.value is boolean, but "potato" is string/);
    assert.match(targets[1].reason, /template/);
  });
  assert.equal(parseViteErrorBody(overlay).frames.length, 2);
});

test("merged bodies survive polls and module floods; capture status labels", async () => {
  const { mergeCapturedEvents, captureStatusLabel, diagnoseRealInputForBlocks, buildLiveFiles } =
    await import("./liveEvents.ts");
  const base = {
    id: 7, rev: 7, method: "GET", path: "/api/feed", status: 200,
    durationMs: 8, at: "2026-12-16T19:00:00Z", port: 5173, source: "preview",
  };
  // Same id, new revision, body merged in: replaces, never duplicates.
  const merged = mergeCapturedEvents([base], [{
    ...base, rev: 40, at: "2026-12-16T19:00:01Z",
    responseBody: { posts: [{ id: 1 }], total: 1 },
  }]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].responseBody, { posts: [{ id: 1 }], total: 1 });
  // A later copy without the body does not regress it.
  const kept = mergeCapturedEvents(merged, [{ ...base, rev: 41 }]);
  assert.deepEqual(kept[0].responseBody, { posts: [{ id: 1 }], total: 1 });
  // Module flood pruning keeps the API body and the module 500.
  const flood = Array.from({ length: 350 }, (_, index) => ({
    id: 100 + index, method: "GET", path: `/src/mod${index}.ts`, status: 200,
    durationMs: 1, at: `2026-12-16T19:01:${String(index % 60).padStart(2, "0")}Z`,
    port: 5173, source: "preview",
  }));
  const pruned = mergeCapturedEvents([...merged, {
    id: 8, method: "GET", path: "/src/views/Feed.vue", status: 500,
    durationMs: 6, at: "2026-12-16T19:00:02Z", port: 5173, source: "preview",
    responseBody: "vite error",
  }], flood, 300);
  assert.equal(pruned.length, 300);
  assert.ok(pruned.some((event) => event.path === "/api/feed" && event.responseBody));
  assert.ok(pruned.some((event) => event.path === "/src/views/Feed.vue" && event.status === 500));

  assert.equal(captureStatusLabel(null, false, [5173]), "Network monitoring off");
  assert.equal(
    captureStatusLabel(null, true, [5173]),
    "Waiting for preview · port 5173",
  );
  assert.equal(captureStatusLabel(null, true, []), "No network connected");
  const connected = {
    bootId: "b", interceptorVersion: 2,
    ports: [{
      port: 5173, armed: true, capture: true, pageConnected: true,
      pageCapture: true, interceptorVersion: 2, lastSeenAt: "", path: "/",
    }],
  };
  assert.equal(captureStatusLabel(connected, true, [5173]), "Connected · port 5173");

  // Real input from a sibling's api call, stale-labelled by capture time.
  const files = buildLiveFiles([{
    path: "client/src/views/Feed.vue",
    text: [
      "<template><main /></template>",
      "<script setup>",
      "const posts = ref([]);",
      "async function loadFeed() { return api.feed(1); }",
      "</script>",
    ].join("\n"),
  }]);
  const posts = files[0].blocks.find((block) => block.name === "posts");
  const diagnosis = diagnoseRealInputForBlocks(
    [posts], files[0].file, merged, files,
    Date.parse("2026-12-16T19:12:00Z"),
  );
  assert.ok(diagnosis.choice);
  assert.match(diagnosis.choice.label, /real · GET \/api\/feed 200/);
  assert.match(diagnosis.choice.label, /12m ago, may be stale/);
});

test("runtime errors match exact block/line and scope into Debugger", async () => {
  const { codeErrorForEvent, debuggerNetworkErrors, formatCapturedBody, isRuntimeEvent,
    networkTargets, realResponsesForApiMethods, statusExplanation } = await import("./liveEvents.ts");
  const feedText = [
    "<template><main /></template>",
    "<script setup>",
    "const auth = useAuuuuuuuuth();",
    "async function loadFeed() { return api.feed(1); }",
    "</script>",
  ].join("\n");
  const liveFiles = buildLiveFiles([{ path: "client/src/views/Feed.vue", text: feedText }]);
  const runtime = {
    id: 99, kind: "runtime", runtimeKind: "unhandledrejection",
    method: "ERROR", path: "/src/views/Feed.vue", status: 0, durationMs: 0,
    at: "2026-12-16T20:03:00Z", port: 5173, source: "browser",
    message: "ReferenceError: useAuth is not defined",
    stack: "ReferenceError: useAuth is not defined\n    at setup (http://agent-preview-5173.localhost:18080/src/views/Feed.vue:3:14)",
    sourceFile: "http://agent-preview-5173.localhost:18080/src/views/Feed.vue",
    line: 3, column: 14,
  };
  assert.equal(isRuntimeEvent(runtime), true);
  assert.equal(isLiveEventError(runtime), true);
  assert.match(liveEventLabel(runtime), /Runtime error · ReferenceError: useAuth is not defined · Feed\.vue:3:14/);
  assert.match(statusExplanation(runtime), /Runtime error in the running app/);
  assert.deepEqual(matchLiveEvent(runtime, liveFiles).map((match) => match.blockName), ["auth"]);
  const targets = networkTargets(runtime, liveFiles);
  assert.equal(targets[0].blockName, "auth");
  assert.equal(targets[0].line, 3);
  assert.match(targets[0].message, /useAuth is not defined/);
  assert.deepEqual(
    debuggerNetworkErrors([runtime], liveFiles, { file: "client/src/views/Feed.vue" }).map((e) => e.id),
    [99],
  );
  assert.deepEqual(
    debuggerNetworkErrors([runtime], liveFiles, { file: "client/src/views/Login.vue" }),
    [],
  );
  const hits = buildLiveHits([{ event: runtime, matches: matchLiveEvent(runtime, liveFiles) }], 1);
  assert.equal(Object.values(hits)[0].ok, false);

  // Live Palette shape: <script> at line 84, auth at line 90, but the
  // browser reports the runtime error at script-relative line 6 while
  // the setup stack frame carries the exact Feed.vue:90:14.
  const feedLines = [
    "<template>",
    ...Array.from({ length: 81 }, () => "<div />"),
    "</template>",                       // 83
    "<script setup lang=\"ts\">",        // 84
    "", "", "", "", "",                  // 85-89
    "const auth = useAuuuuuuuuth();",    // 90
    "async function loadFeed() { return api.feed(1); }",
    "</script>",
  ];
  assert.equal(feedLines[83], "<script setup lang=\"ts\">");
  assert.equal(feedLines[89], "const auth = useAuuuuuuuuth();");
  const paletteFiles = buildLiveFiles([
    { path: "client/src/views/Feed.vue", text: feedLines.join("\n") },
  ]);
  const relativeRuntime = {
    ...runtime,
    id: 100,
    stack: "ReferenceError: useAuth is not defined\n"
      + "    at setup (http://agent-preview-5173.localhost:18080/src/views/Feed.vue:90:14)\n"
      + "    at callWithErrorHandling (http://agent-preview-5173.localhost:18080/node_modules/@vue/runtime-core/dist/runtime-core.esm-bundler.js:199:19)",
    line: 6, column: 18,
  };
  assert.match(liveEventLabel(relativeRuntime), /Feed\.vue:90:14/);
  assert.equal(codeErrorForEvent(relativeRuntime).line, 90);
  assert.equal(codeErrorForEvent(relativeRuntime).column, 14);
  assert.deepEqual(
    matchLiveEvent(relativeRuntime, paletteFiles).map((match) => match.blockName),
    ["auth"],
  );
  const relativeTargets = networkTargets(relativeRuntime, paletteFiles);
  assert.equal(relativeTargets[0].blockName, "auth");
  assert.equal(relativeTargets[0].line, 90);
  assert.match(relativeTargets[0].reason, /reported line 6 is script-relative/);

  // No usable stack frame: map the script-relative line by the
  // <script> offset instead of annotating template line 6.
  const stacklessRuntime = { ...relativeRuntime, id: 101, stack: "" };
  assert.deepEqual(
    matchLiveEvent(stacklessRuntime, paletteFiles).map((match) => match.blockName),
    ["auth"],
  );
  const stacklessTargets = networkTargets(stacklessRuntime, paletteFiles);
  assert.equal(stacklessTargets[0].blockName, "auth");
  assert.equal(stacklessTargets[0].line, 90);
  assert.match(stacklessTargets[0].reason, /<script> at line 84/);

  // Live shape after deleting blank lines: <script> at 84, auth at 86,
  // total at 90. Reported line is Feed.vue?t=...:6:18 and the setup
  // stack frame is Feed.vue?t=...:86:14. The exact stack line wins;
  // the offset guess (84 + 6 = 90) annotated total instead.
  const { dedupeLiveEvents, stackTraceTargets } = await import("./liveEvents.ts");
  const liveLines = [
    "<template>",
    ...Array.from({ length: 81 }, () => "<div />"),
    "</template>",                       // 83
    "<script setup lang=\"ts\">",        // 84
    "",                                  // 85
    "const auth = useAuth();",           // 86
    "const notify = inject('notify');",  // 87
    "const posts = ref([]);",            // 88
    "const searchUsers = ref([]);",      // 89
    "const total = ref(0);",             // 90
    "</script>",
  ];
  assert.equal(liveLines[85], "const auth = useAuth();");
  assert.equal(liveLines[89], "const total = ref(0);");
  const liveShapeFiles = buildLiveFiles([
    { path: "client/src/views/Feed.vue", text: liveLines.join("\n") },
  ]);
  const stamped = "http://agent-preview-5173.localhost:18080/src/views/Feed.vue?t=1797452654542";
  const liveRuntime = {
    ...runtime,
    id: 102,
    sourceFile: stamped,
    stack: "ReferenceError: useAuth is not defined\n"
      + `    at setup (${stamped}:86:14)\n`
      + "    at callWithErrorHandling (http://agent-preview-5173.localhost:18080/node_modules/.vite/deps/chunk-KOZD35AO.js?v=edcab98f:199:19)",
    line: 6, column: 18,
  };
  assert.match(liveEventLabel(liveRuntime), /Feed\.vue:86:14/);
  assert.ok(!liveEventLabel(liveRuntime).includes("?t="));
  assert.equal(codeErrorForEvent(liveRuntime).line, 86);
  assert.equal(codeErrorForEvent(liveRuntime).column, 14);
  assert.ok(!codeErrorForEvent(liveRuntime).file.includes("?t="));
  assert.deepEqual(
    matchLiveEvent(liveRuntime, liveShapeFiles).map((match) => match.blockName),
    ["auth"],
  );
  const liveTargets = networkTargets(liveRuntime, liveShapeFiles);
  assert.equal(liveTargets[0].blockName, "auth");
  assert.equal(liveTargets[0].line, 86);
  assert.match(liveTargets[0].reason, /reported line 6 is script-relative/);
  assert.deepEqual(
    stackTraceTargets(liveRuntime.stack, liveShapeFiles)
      .map((target) => [target.blockName, target.line]),
    [["auth", 86]],
  );

  // One throw, three reports in a batch: window error (line 6),
  // unhandled rejection (exact stack), Vue warns. One event survives,
  // carrying the exact stack.
  const warn = {
    ...liveRuntime, id: 103, runtimeKind: "vue-warn",
    message: "[Vue warn]: Unhandled error during execution of component update",
    stack: "", line: 2278, column: 13,
    sourceFile: "http://agent-preview-5173.localhost:18080/node_modules/.vite/deps/chunk-KOZD35AO.js?v=edcab98f",
  };
  const rejection = { ...liveRuntime, id: 104, line: 86, column: 14 };
  const dedupedRuntime = dedupeLiveEvents([warn, liveRuntime, rejection]);
  assert.equal(dedupedRuntime.length, 1);
  assert.match(dedupedRuntime[0].stack, /Feed\.vue\?t=\d+:86:14/);
  assert.deepEqual(
    networkTargets(dedupedRuntime[0], liveShapeFiles)
      .map((target) => [target.blockName, target.line]),
    [["auth", 86]],
  );

  // Template render error: const auth commented out at line 86, the
  // template reads auth.me, and the compiled render frame points at
  // line 165 (end of file, past </script>). The annotation belongs on
  // the template usage, with the commented declaration secondary —
  // never end-of-file.
  const templateLines = [
    "<template>",                                       // 1
    "  <main>",                                         // 2
    "    <p v-if=\"auth.me\">Signed in</p>",            // 3
    "  </main>",                                        // 4
    "</template>",                                      // 5
    ...Array.from({ length: 73 }, () => ""),            // 6-78
    "<script setup lang=\"ts\">",                       // 79
    "import { ref } from 'vue';",                       // 80
    "import { useAuth } from '../stores/auth';",        // 81
    "", "", "", "",                                     // 82-85
    "// const auth = useAuth();",                       // 86
    "const posts = ref([]);",                           // 87
    ...Array.from({ length: 76 }, () => ""),            // 88-163
    "</script>",                                        // 164
    "",                                                 // 165
  ];
  assert.equal(templateLines[2].includes("auth.me"), true);
  assert.equal(templateLines[85], "// const auth = useAuth();");
  assert.equal(templateLines.length, 165);
  const templateFiles = buildLiveFiles([
    { path: "client/src/views/Feed.vue", text: templateLines.join("\n") },
  ]);
  const templateRuntime = {
    ...runtime,
    id: 105,
    message: "TypeError: can't access property \"me\", _ctx.auth is undefined",
    stack: "TypeError: can't access property \"me\", _ctx.auth is undefined\n"
      + "    at render (http://agent-preview-5173.localhost:18080/src/views/Feed.vue:165:9)",
    line: 165, column: 9,
  };
  const templateTargets = networkTargets(templateRuntime, templateFiles);
  assert.deepEqual(
    templateTargets.map((target) => [target.blockName, target.line]),
    [["Feed", 3], ["auth", 86]],
  );
  assert.match(templateTargets[0].reason, /template uses auth\.me/);
  assert.match(templateTargets[0].reason, /commented out at line 86/);
  assert.match(templateTargets[1].reason, /commented out here/);
  assert.deepEqual(
    matchLiveEvent(templateRuntime, templateFiles).map((match) => match.blockName),
    ["Feed"],
  );

  // Same error with the declaration deleted outright: template usage
  // stays primary and the reason names the missing declaration.
  const missingLines = templateLines.map((line, index) =>
    index === 85 ? "" : line);
  const missingFiles = buildLiveFiles([
    { path: "client/src/views/Feed.vue", text: missingLines.join("\n") },
  ]);
  const missingTargets = networkTargets(templateRuntime, missingFiles);
  assert.deepEqual(
    missingTargets.map((target) => [target.blockName, target.line]),
    [["Feed", 3]],
  );
  assert.match(missingTargets[0].reason, /no declaration for it exists/);

  // Misspelled identifier: useAuuuuuuuth is on line 86, but the
  // reported Feed.vue:9:18 maps by <script> offset (79 + 9) onto
  // posts at line 88. The exact script occurrence wins over both the
  // offset guess and a stack frame already mapped to line 88; the
  // mapped posts frame does not reappear as a secondary target.
  // Mentions in the template, a comment, and a later second usage do
  // not outrank the line-86 usage nearest the mapped line.
  const identifierLines = [
    "<template>",                                       // 1
    "  <p>useAuuuuuuuth</p>",                           // 2
    ...Array.from({ length: 75 }, () => "<div />"),     // 3-77
    "</template>",                                      // 78
    "<script setup lang=\"ts\">",                       // 79
    "import { inject, onMounted, ref } from 'vue';",    // 80
    "import { api, Post, PublicUser } from '../api';",  // 81
    "import { useAuth } from '../stores/auth';",        // 82
    "import PostCard from '../components/PostCard.vue';", // 83
    "",                                                 // 84
    "// useAuuuuuuuth was the old spelling",            // 85
    "const auth = useAuuuuuuuth();",                    // 86
    "const notify = inject('notify');",                 // 87
    "const posts = ref([]);",                           // 88
    "const searchUsers = ref([]);",                     // 89
    "const again = useAuuuuuuuth();",                   // 90
    "</script>",                                        // 91
  ];
  assert.equal(identifierLines[78], "<script setup lang=\"ts\">");
  assert.equal(identifierLines[85], "const auth = useAuuuuuuuth();");
  assert.equal(identifierLines[87], "const posts = ref([]);");
  const identifierFiles = buildLiveFiles([
    { path: "client/src/views/Feed.vue", text: identifierLines.join("\n") },
  ]);
  const identifierRuntime = {
    ...runtime,
    id: 106,
    message: "ReferenceError: useAuuuuuuuth is not defined",
    stack: "ReferenceError: useAuuuuuuuth is not defined\n"
      + "    at setup (http://agent-preview-5173.localhost:18080/src/views/Feed.vue?t=1797452654542:9:18)",
    sourceFile: "http://agent-preview-5173.localhost:18080/src/views/Feed.vue?t=1797452654542",
    line: 9, column: 18,
  };
  assert.deepEqual(
    matchLiveEvent(identifierRuntime, identifierFiles).map((match) => match.blockName),
    ["auth"],
  );
  const identifierTargets = networkTargets(identifierRuntime, identifierFiles);
  assert.deepEqual(
    identifierTargets.map((target) => [target.blockName, target.line]),
    [["auth", 86]],
  );
  assert.match(identifierTargets[0].reason, /useAuuuuuuuth is not defined here/);
  assert.match(identifierTargets[0].reason, /reported line 9 is script-relative/);
  assert.match(identifierTargets[0].reason, /mapped line 88 superseded/);

  // Same throw with the stack frame already mapped onto posts (88):
  // the identifier occurrence still wins.
  const mappedStackRuntime = {
    ...identifierRuntime,
    id: 107,
    stack: "ReferenceError: useAuuuuuuuth is not defined\n"
      + "    at setup (http://agent-preview-5173.localhost:18080/src/views/Feed.vue?t=1797452654542:88:18)",
  };
  assert.deepEqual(
    networkTargets(mappedStackRuntime, identifierFiles)
      .map((target) => [target.blockName, target.line]),
    [["auth", 86]],
  );
  assert.deepEqual(
    matchLiveEvent(mappedStackRuntime, identifierFiles).map((match) => match.blockName),
    ["auth"],
  );

  // HTML error bodies never feed real inputs / api mocks, even newest.
  const html = "<!DOCTYPE html><html><head><title>Error</title></head><body>[vue/compiler-sfc] Unterminated string constant.</body></html>";
  const events = [
    { id: 1, method: "GET", path: "/api/feed", status: 200, durationMs: 5,
      at: "2026-12-16T20:00:00Z", port: 3000, source: "browser",
      responseBody: { posts: [{ id: 1 }], total: 1 } },
    { id: 2, method: "GET", path: "/api/feed", status: 500, durationMs: 5,
      at: "2026-12-16T20:01:00Z", port: 3000, source: "browser", responseBody: html },
    { id: 3, method: "GET", path: "/api/search", status: 200, durationMs: 5,
      at: "2026-12-16T20:02:00Z", port: 3000, source: "browser", responseBody: html },
  ];
  assert.deepEqual(realResponsesForApiMethods(["feed", "search"], events), {
    feed: { posts: [{ id: 1 }], total: 1 },
  });
  const formatted = formatCapturedBody(html, { "content-type": "application/json" });
  assert.match(formatted.text, /^HTML error page/);
  assert.ok(!formatted.text.includes("<html"));
});

test("server 500 stack log attributes throw line, not sendJson", async () => {
  const { networkTargets } = await import("./liveEvents.ts");
  const lines = ["function sendJson(res, status, payload) {", "  res.end(JSON.stringify(payload));", "}"];
  while (lines.length < 91) lines.push(`// filler ${lines.length}`);
  lines.push("async function handleApi(req, res, store) {"); // 92
  lines.push("  const url = new URL(req.url, 'http://localhost');");
  lines.push("  const pathname = url.pathname.replaaaaace(/\\/+$/, '') || '/';"); // 94
  lines.push("  sendJson(res, 200, { todos: store.list() });", "}");
  const files = [{ file: "src/server.js", text: lines.join("\n") }]
    .map((entry) => ({ ...entry, blocks: parseBlocks(entry.text, entry.file) }));
  const event = { id: 1, method: "GET", path: "/api/todos", status: 500,
    durationMs: 2, at: "2026-12-23T16:00:00Z", port: 3000, source: "preview",
    responseBody: { error: "Internal server error" } };
  const logs = "TypeError: url.pathname.replaaaaace is not a function\n"
    + "    at handleApi (/app/src/server.js:94:33)\n"
    + "    at Server.<anonymous> (/app/src/server.js:150:5)";
  const targets = networkTargets(event, files, logs);
  assert.equal(targets[0].blockName, "handleApi");
  assert.equal(targets[0].line, 94);
  assert.match(targets[0].reason, /^stack frame/);
});

test("preview interaction lights the Angular template handler and route", () => {
  const angularFiles = buildLiveFiles([
    { path: "src/app/tab/tab-component.ts", text: [
      "import { Component } from '@angular/core';",
      "@Component({ selector: 'app-tab', templateUrl: './tab-component.html' })",
      "export class TabComponent {",
      "  showPeaksAndLows = false;",
      "  togglePeaks(): void { this.showPeaksAndLows = !this.showPeaksAndLows; }",
      "}",
    ].join("\n") },
    { path: "src/app/tab/tab-component.html",
      text: '<button (click)="togglePeaks()">Switch</button>' },
    { path: "src/app/app.routes.ts", text: [
      "import { TabComponent } from './tab/tab-component';",
      "export const routes = [{ path: 'tab/:id', component: TabComponent }];",
    ].join("\n") },
  ]);
  const click = {
    id: 1, method: "INTERACTION", path: "/tab/4", status: 200, durationMs: 0,
    at: new Date().toISOString(), port: 4200, source: "browser",
    kind: "interaction", interactionType: "click",
    targetTag: "button", targetText: "Switch", targetHref: "",
  };
  const matches = matchLiveEvent(click, angularFiles);
  assert.equal(matches[0]?.blockName, "togglePeaks");
  assert.equal(matches[0]?.file, "src/app/tab/tab-component.ts");
  assert.equal(isLiveEventError(click), false);
  assert.match(liveEventLabel(click), /click "Switch"/);
  const tabClick = { ...click, id: 2, targetText: "Peaks", targetHref: "/tab/4" };
  const routeMatches = matchLiveEvent(tabClick, angularFiles);
  assert.equal(routeMatches[0]?.blockName, "TabComponent");
  assert.equal(routeMatches[0]?.file, "src/app/tab/tab-component.ts");
  // Tab anchor with bound routerLink and interpolated label, href
  // lost to re-render: label + current route still light the tab.
  const tabFiles = buildLiveFiles([
    { path: "src/app/app.html",
      text: "<a [routerLink]=\"[\'/tab\', id]\">tab {{id}}</a>" },
    { path: "src/app/tab-component/tab-component.ts",
      text: "export class TabComponent { toggleTempType() {} }" },
    { path: "src/app/app.routes.ts", text: [
      "export const routes = [",
      "  { path: '', component: NoTabComponent },",
      "  { path: 'tab/:tabId',",
      "    component: TabComponent },",
      "];",
    ].join("\n") },
  ]);
  const anchorClick = { ...click, id: 3, path: "/tab/2",
    targetTag: "a", targetText: "tab 3", targetHref: "" };
  const anchorMatches = matchLiveEvent(anchorClick, tabFiles);
  assert.ok(anchorMatches.some((match) => match.blockName === "TabComponent"),
    JSON.stringify(anchorMatches));
  // The router block lights beside the routed component.
  assert.ok(anchorMatches.some((match) =>
    match.file === "src/app/app.routes.ts" && match.blockName === "routes"),
    JSON.stringify(anchorMatches));
});

test("tab switch lights router, component, parent, child and injected", () => {
  const files = buildLiveFiles([
    { path: "src/app/app.ts", text: [
      "import { Component } from '@angular/core';",
      "@Component({ selector: 'app-root', templateUrl: './app.html' })",
      "export class App {}",
    ].join("\n") },
    { path: "src/app/app.html",
      text: "<nav>tabs</nav><router-outlet></router-outlet><!-- <app-tab></app-tab> -->" },
    { path: "src/app/tab/tab-component.ts", text: [
      "import { Component, inject } from '@angular/core';",
      "@Component({ selector: 'app-tab', templateUrl: './tab-component.html' })",
      "export class TabComponent {",
      "  private temps = inject(TemperatureService);",
      "  toggleTempType() {}",
      "}",
    ].join("\n") },
    { path: "src/app/tab/tab-component.html",
      text: '<button (click)="toggleTempType()">Switch</button><app-peak-list></app-peak-list>' },
    { path: "src/app/peak/peak-list.ts", text: [
      "import { Component } from '@angular/core';",
      "@Component({ selector: 'app-peak-list', template: '<p>peaks</p>' })",
      "export class PeakListComponent {}",
    ].join("\n") },
    { path: "src/app/temperature.service.ts",
      text: "export class TemperatureService { list() { return []; } }" },
    { path: "src/app/app.routes.ts", text: [
      "import { TabComponent } from './tab/tab-component';",
      "export const routes = [{ path: 'tab/:tabId', component: TabComponent }];",
    ].join("\n") },
  ]);
  const click = {
    id: 9, method: "INTERACTION", path: "/tab/5", status: 200, durationMs: 0,
    at: new Date().toISOString(), port: 4200, source: "browser",
    kind: "interaction", interactionType: "click",
    targetTag: "a", targetText: "tab 5", targetHref: "/tab/5",
  };
  const matches = matchLiveEvent(click, files);
  const names = matches.map((match) => `${match.file}:${match.blockName}`);
  for (const expected of [
    "src/app/tab/tab-component.ts:TabComponent",
    "src/app/app.routes.ts:routes",
    "src/app/app.ts:App",
    "src/app/peak/peak-list.ts:PeakListComponent",
    "src/app/temperature.service.ts:TemperatureService",
  ]) {
    assert.ok(names.includes(expected), `${expected} in ${JSON.stringify(names)}`);
  }
});
