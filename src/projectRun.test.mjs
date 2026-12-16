import { test } from "node:test";
import assert from "node:assert/strict";
import { composeServices, detectRunConfigs, filterRunConfigs, scriptPort } from "./projectRun.ts";

test("package scripts detected with port guesses and host command", () => {
  const configs = detectRunConfigs("palette-app", [
    { path: "client/package.json", text: JSON.stringify({ scripts: { dev: "vite", build: "vite build" } }) },
    { path: "server/package.json", text: JSON.stringify({ scripts: { start: "PORT=4000 node index.js", dev: "tsx watch --port 4100 src/index.ts" } }) },
    { path: "node_modules/x/package.json", text: JSON.stringify({ scripts: { dev: "vite" } }) },
  ]);
  assert.deepEqual(configs.map((config) => config.label), [
    "client/npm run dev",
    "server/npm run dev",
    "server/npm run start",
  ]);
  assert.equal(configs[0].url, "http://localhost:5173");
  assert.equal(configs[1].url, "http://localhost:4100");
  assert.equal(configs[2].hostCommand, "cd workspace/palette-app/server && npm run start");
});

test("compose services and published ports parsed", () => {
  const text = [
    "services:",
    "  web:",
    "    build: .",
    "    ports:",
    '      - "127.0.0.1:18080:8080"',
    "  db:",
    "    image: postgres",
    "    ports:",
    "      - target: 5432",
    "        published: 15432",
    "volumes:",
    "  data:",
  ].join("\n");
  assert.deepEqual(composeServices(text), [
    { name: "web", ports: [18080] },
    { name: "db", ports: [15432] },
  ]);
  const configs = detectRunConfigs("demo", [{ path: "docker-compose.dev.yml", text }]);
  assert.equal(configs[0].url, "http://localhost:18080");
  assert.match(configs[0].hostCommand, /docker compose -f docker-compose\.dev\.yml up web/);
});

test("dockerfile expose and cmd become a host build/run command", () => {
  const configs = detectRunConfigs("demo", [
    { path: "api/Dockerfile", text: "FROM node:24\nEXPOSE 3000/tcp\nCMD [\"node\", \"server.js\"]\n" },
  ]);
  assert.equal(configs.length, 1);
  assert.equal(configs[0].url, "http://localhost:3000");
  assert.match(configs[0].hostCommand, /docker build -f Dockerfile -t demo-api \. && docker run --rm -p 3000:3000 demo-api/);
});

test("scriptPort explicit beats framework default", () => {
  assert.equal(scriptPort("vite --port 9999"), 9999);
  assert.equal(scriptPort("next dev"), 3000);
  assert.equal(scriptPort("node server.js"), undefined);
});

test("dev filter keeps dev scripts and dev compose, hides the rest", () => {
  const compose = "services:\n  web:\n    ports:\n      - \"5173:5173\"\n";
  const configs = detectRunConfigs("palette-app", [
    { path: "client/package.json", text: JSON.stringify({ scripts: { dev: "vite", preview: "vite preview" } }) },
    { path: "server/package.json", text: JSON.stringify({ scripts: { dev: "tsx watch src/index.ts", start: "node dist/index.js" } }) },
    { path: "docker-compose.dev.yml", text: compose },
    { path: "docker-compose.yml", text: compose },
    { path: "Dockerfile", text: "FROM node:24\nCMD [\"node\", \"server.js\"]\n" },
  ]);
  assert.deepEqual(
    filterRunConfigs(configs, { devOnly: true, query: "" }).map((config) => config.label),
    ["client/npm run dev", "server/npm run dev", "docker-compose.dev.yml · web"],
  );
  assert.equal(filterRunConfigs(configs, { devOnly: false, query: "" }).length, 7);
});

test("search keywords all match config text", () => {
  const configs = detectRunConfigs("palette-app", [
    { path: "client/package.json", text: JSON.stringify({ scripts: { dev: "vite", preview: "vite preview" } }) },
    { path: "server/package.json", text: JSON.stringify({ scripts: { dev: "tsx watch src/index.ts" } }) },
  ]);
  assert.deepEqual(
    filterRunConfigs(configs, { devOnly: false, query: "dev client" }).map((config) => config.label),
    ["client/npm run dev"],
  );
  assert.deepEqual(
    filterRunConfigs(configs, { devOnly: true, query: "tsx" }).map((config) => config.label),
    ["server/npm run dev"],
  );
  assert.equal(filterRunConfigs(configs, { devOnly: false, query: "dev missing" }).length, 0);
});
