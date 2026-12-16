import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import { buildMockEnvironment, collectMockNames, mockForName, primitiveFor } from "./mocks.ts";
import { loadPreviewRegistry, runChain, stripTypes } from "./runner.ts";

const feedVue = `<template><div>{{ posts.length }}</div></template>
<script setup lang="ts">
import { ref, computed } from "vue";
import { api } from "../api";
import PostCard from "../components/PostCard.vue";
import { useAuthStore } from "../stores/auth";
const auth = useAuthStore();
const posts = ref([]);
const total = ref(0);
const page = ref(1);
const loading = ref(false);
const searching = ref(false);
async function loadFeed() {
  loading.value = true;
  try {
    const feedResponse = await api.feed(page.value);
    posts.value.push(...feedResponse.posts);
    total.value = feedResponse.total;
  } catch (error) { notify((error as Error).message, 'error'); }
  finally { loading.value = false; }
}
function notify(message, status) { return { message, status }; }
</script>`;

test("mock names come from imports and free identifiers, not siblings", () => {
  const blocks = parseBlocks(feedVue, "client/src/views/Feed.vue");
  const loadFeed = blocks.find((block) => block.name === "loadFeed");
  const names = collectMockNames([loadFeed], blocks);
  assert.ok(names.includes("api"));
  assert.ok(names.includes("ref"));
  assert.ok(!names.includes("posts"));
  assert.ok(!names.includes("notify"));
});

test("api mock shape is guessed from fields read off the response", async () => {
  const made = mockForName("api", "const r = await api.feed(page.value); r.posts; r.total;");
  const response = await made.value.feed(1);
  assert.equal(response.total, 1);
  assert.equal(response.posts.length, 1);
  assert.equal(response.posts[0].id, 1);
  assert.equal(made.spec.kind, "api");
});

test("primitive, store, router, and notify mocks follow names and use", async () => {
  assert.equal(primitiveFor("page"), 1);
  assert.equal(primitiveFor("loading"), false);
  assert.equal(primitiveFor("searchQuery"), "mock-searchquery");
  const auth = mockForName("auth", "auth.me; auth.isAuthenticated;");
  assert.equal(auth.value.me.username, "mock-user");
  assert.equal(auth.value.isAuthenticated, true);
  const router = mockForName("router", "router.push('/x'); router.currentRoute.value.params;");
  await router.value.push("/x");
  assert.equal(router.value.currentRoute.value.path, "/");
  const notify = mockForName("notify", "notify('hi', 'error');");
  assert.deepEqual(notify.value("hi", "error"), { message: "hi", status: "error" });
});

test("stripTypes removes casts and annotations", () => {
  assert.equal(stripTypes("notify((error as Error).message)"), "notify((error).message)");
  assert.match(stripTypes("async function f(page: number): Promise<void> {}"), /function f\(page\)/);
});

test("Feed component and loadFeed run isolated with mocks, no not-found", async () => {
  const files = [{ path: "client/src/views/Feed.vue", text: feedVue }];
  const blocks = parseBlocks(feedVue, files[0].path);
  const feed = blocks.find((block) => block.name === "Feed");
  const loadFeed = blocks.find((block) => block.name === "loadFeed");
  assert.ok(feed && loadFeed);
  const { registry, specs } = loadPreviewRegistry(files, files[0].path, blocks, [feed, loadFeed], {}, () => {});
  assert.ok(specs.some((spec) => spec.name === "api" && spec.source === "mock"));
  const steps = await runChain(registry, [feed, loadFeed], {}, undefined, files[0].path);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].result.ok, true, steps[0].result.error);
  assert.equal(steps[1].result.ok, true, steps[1].result.error);
  assert.ok(steps[1].mocksUsed.some((spec) => spec.name === "api"));
  // Shared ref state: loadFeed pushed the mock post into posts.
  assert.equal(registry.posts.value.length, 1);
  assert.equal(registry.total.value, 1);
  assert.equal(registry.loading.value, false);
});

test("overrides and real responses replace mock values and relabel", async () => {
  const files = [{ path: "client/src/views/Feed.vue", text: feedVue }];
  const blocks = parseBlocks(feedVue, files[0].path);
  const loadFeed = blocks.find((block) => block.name === "loadFeed");
  const real = { posts: [{ id: 9, title: "Real" }], total: 7 };
  const { registry, specs } = loadPreviewRegistry(
    files, files[0].path, blocks, [loadFeed], { realResponse: real }, () => {},
  );
  assert.equal(specs.find((spec) => spec.name === "api").source, "real");
  const steps = await runChain(registry, [loadFeed], {}, undefined, files[0].path);
  assert.equal(steps[0].result.ok, true, steps[0].result.error);
  assert.equal(registry.posts.value[0].title, "Real");
  assert.equal(registry.total.value, 7);

  const environment = buildMockEnvironment(["page"], "page", { overrides: { page: 3 } });
  assert.equal(environment.values.page, 3);
  assert.equal(environment.specs[0].source, "override");
});

test("per-method real responses only replace the matching api method", async () => {
  const environment = buildMockEnvironment(
    ["api"],
    "await api.feed(1); await api.login({});",
    { realResponses: { feed: { posts: [{ id: 9, title: "Real" }], total: 1 } } },
  );
  assert.equal(environment.specs[0].source, "real");
  assert.deepEqual(await environment.values.api.feed(1), { posts: [{ id: 9, title: "Real" }], total: 1 });
  const login = await environment.values.api.login({});
  assert.notDeepEqual(login, { posts: [{ id: 9, title: "Real" }], total: 1 });
  assert.ok(login.user || login.token || login.ok);
});

test("api mock flags an HTML error body instead of returning it as data", async () => {
  const html = "<!DOCTYPE html><html><head><style>" + "x".repeat(3000)
    + "</style></head><body>[vue/compiler-sfc] Unterminated string constant.</body></html>";
  const environment = buildMockEnvironment(
    ["api"], "await api.search('x');", { realResponses: { search: html } },
  );
  assert.match(environment.specs[0].description, /HTML error page instead of JSON/);
  assert.match(JSON.stringify(environment.specs[0].preview), /HTML error page/);
  assert.ok(!JSON.stringify(environment.specs[0].preview).includes("<style"));
  await assert.rejects(
    () => environment.values.api.search("x"),
    /api\.search\(\) returned an HTML error page instead of JSON/,
  );
});
