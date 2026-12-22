import assert from "node:assert/strict";
import test from "node:test";
import { parseBlocks } from "./blocks.ts";
import { appGroupOf, buildScopeGraph, categoryOf, pushScopeTrail, scopeDown, scopeNodeEntryPoints, scopeNodeHasError, scopeUp } from "./graphScopes.ts";
import { findEntryPoints } from "./entryPoints.ts";

const file = (path, text) => ({ path, text, blocks: parseBlocks(text, path) });
const project = [
  file("client/src/App.vue", `<script setup>
import { loadFeed } from "./api.js";
export function refresh() { return fetch("/api/feed"); }
</script>`),
  file("client/src/api.js", `export function loadFeed() { return fetch("/api/feed"); }`),
  file("server/src/index.js", `import express from "express";
const app = express();
app.get("/api/feed", (req, res) => res.json([]));
export function start() { app.listen(3000); }`),
  file("server/src/store.js", `export class Store { list() { return []; } }`),
];

test("scope levels nest block < component < app < architecture", () => {
  assert.equal(scopeUp("block"), "component");
  assert.equal(scopeUp("component"), "app");
  assert.equal(scopeUp("app"), "architecture");
  assert.equal(scopeUp("architecture"), null);
  assert.equal(scopeDown("architecture"), "app");
  assert.equal(scopeDown("app"), "component");
  assert.equal(scopeDown("component"), "block");
  assert.equal(scopeDown("block"), null);
  assert.equal(appGroupOf("apps/web/src/main.ts"), "apps/web");
  assert.equal(appGroupOf("server.js"), "project");
  assert.equal(categoryOf("client"), "Frontend");
  assert.equal(categoryOf("server"), "Backend / API");
});

test("component scope: file nodes, import and API wires, drill to blocks", () => {
  const graph = buildScopeGraph("component", project);
  assert.equal(graph.nodes.length, 4);
  const app = graph.nodes.find((node) => node.label === "App.vue");
  assert.equal(app.drillScope, "block");
  assert.equal(app.drillFile, "client/src/App.vue");
  assert.ok(graph.wires.some((wire) => wire.kind === "import" && wire.to === "file:client/src/api.js"));
  assert.ok(graph.wires.some((wire) => wire.kind === "api" && wire.to === "file:server/src/index.js"));
  const store = graph.nodes.find((node) => node.label === "store.js");
  assert.match(store.kind, /class Store/);
});

test("component scope focus narrows to one app group", () => {
  const graph = buildScopeGraph("component", project, "server");
  assert.deepEqual(graph.nodes.map((node) => node.label).sort(), ["index.js", "store.js"]);
});

test("app scope: client and server groups wired by the API call", () => {
  const graph = buildScopeGraph("app", project);
  assert.deepEqual(graph.nodes.map((node) => node.label).sort(), ["client", "server"]);
  const server = graph.nodes.find((node) => node.label === "server");
  assert.equal(server.kind, "server / API");
  assert.match(server.detail, /serves \/api\/feed/);
  assert.equal(server.drillScope, "component");
  assert.equal(server.focus, "server");
  assert.ok(graph.wires.some((wire) => wire.from === "app:client" && wire.to === "app:server" && wire.kind === "api"));
});

test("architecture scope: system parts plus external packages", () => {
  const graph = buildScopeGraph("architecture", project);
  const labels = graph.nodes.map((node) => node.label);
  assert.ok(labels.includes("Frontend"));
  assert.ok(labels.includes("Backend / API"));
  assert.ok(labels.includes("External packages"));
  assert.ok(graph.wires.some((wire) => wire.to === "arch:External" && wire.kind === "external"));
  assert.ok(graph.wires.some((wire) => wire.from === "arch:Frontend" && wire.to === "arch:Backend / API"));
});

test("error file highlights its box at every scope level", () => {
  for (const scope of ["component", "app", "architecture"]) {
    const graph = buildScopeGraph(scope, project);
    const hit = graph.nodes.filter((node) => scopeNodeHasError(node, ["server/src/index.js"]));
    assert.equal(hit.length, 1, scope);
    assert.equal(graph.nodes.filter((node) => scopeNodeHasError(node, ["nope.js"])).length, 0, scope);
    assert.equal(graph.nodes.filter((node) => scopeNodeHasError(node, [])).length, 0, scope);
  }
});

test("entry points highlight their box at every scope level", () => {
  const entries = project.flatMap((entry) =>
    findEntryPoints(entry.blocks, project, entry.path));
  assert.ok(entries.length > 0);
  assert.ok(entries.every((entry) => entry.file));
  for (const scope of ["component", "app", "architecture"]) {
    const graph = buildScopeGraph(scope, project);
    const bearing = graph.nodes.filter((node) => scopeNodeEntryPoints(node, entries).length > 0);
    assert.ok(bearing.length > 0, scope);
    const covered = bearing.flatMap((node) => scopeNodeEntryPoints(node, entries));
    assert.equal(covered.length, entries.length, scope);
  }
});

test("delve trail records down-steps, dedupes top, caps length", () => {
  let trail = [];
  trail = pushScopeTrail(trail, { scope: "architecture", focus: "", selectedNode: "arch:Frontend", file: "client/src/App.vue" });
  trail = pushScopeTrail(trail, { scope: "architecture", focus: "", selectedNode: "arch:Frontend", file: "client/src/App.vue" });
  assert.equal(trail.length, 1);
  trail = pushScopeTrail(trail, { scope: "app", focus: "client", selectedNode: "app:client", file: "client/src/App.vue" });
  assert.deepEqual(trail.map((step) => step.scope), ["architecture", "app"]);
  for (let i = 0; i < 30; i += 1) {
    trail = pushScopeTrail(trail, { scope: "component", focus: `g${i}`, selectedNode: "", file: "" });
  }
  assert.equal(trail.length, 20);
});
