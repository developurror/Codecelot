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
  assert.match(noBodies.reason, /none carried a body/);
  const wrongRoute = diagnoseRealInputForBlocks([feed, loadFeed], chainFiles[0].file, [
    { ...events[1], id: 3, path: "/api/widgets", responseBody: { widgets: [] } },
  ], chainFiles);
  assert.equal(wrongRoute.choice, null);
  assert.match(wrongRoute.reason, /none match Feed \/ loadFeed/);
  assert.match(wrongRoute.reason, /api\.feed\(\)/);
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
