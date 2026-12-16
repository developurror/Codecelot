import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks } from "./blocks.ts";
import { isIgnorablePath, matchLiveEvent, parseLogRequestEvents } from "./liveEvents.ts";

// Palette-shaped project: Vue client under client/, Express server under
// server/ with route files mounted at /api/<name>.
const files = [
  {
    file: "client/src/components/PostCard.vue",
    text: "<template><article>{{ post.title }}</article></template>\n<script setup>const props = defineProps(['post']);</script>",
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
].map((entry) => ({ ...entry, blocks: parseBlocks(entry.text) }));

const event = (method, path) => ({
  id: 1, method, path, status: 200, durationMs: 5, at: "", port: 5173, source: "preview",
});
const names = (method, path) => matchLiveEvent(event(method, path), files).map((match) => match.blockName);

test("vite module paths light their file blocks", () => {
  assert.deepEqual(names("GET", "/src/stores/auth.ts"), ["useAuth"]);
  assert.deepEqual(names("GET", "/src/main.ts?t=123"), ["app"]);
  // A .vue file has no parsed blocks; the file itself is the match.
  const vue = matchLiveEvent(event("GET", "/src/components/PostCard.vue"), files);
  assert.equal(vue.length, 1);
  assert.equal(vue[0].file, "client/src/components/PostCard.vue");
  assert.equal(vue[0].blockId, "");
});

test("api paths light route handlers by method", () => {
  assert.deepEqual(names("GET", "/api/posts"), ["listPosts"]);
  assert.deepEqual(names("POST", "/api/posts"), ["createPost"]);
  assert.deepEqual(names("GET", "/api/posts/42"), ["getPost"]);
  assert.deepEqual(names("POST", "/api/auth/login"), ["login"]);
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
