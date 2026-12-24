import { test } from "node:test";
import assert from "node:assert/strict";
import { agentPreviewUrl, bootWindowMs, composeServices, cliModules, detectInstallTargets, detectRunConfigs, filterRunConfigs, installCommand, installStatusOf, portFromLogs, portFromUrl, runStatusOf, scriptEntryFile, scriptPort, isDevServerScript, serverPortFromSource } from "./projectRun.ts";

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

test("run status: idle, starting, booting, then running by ready log or age", () => {
  const startedAt = new Date(1_000_000).toISOString();
  const live = { status: "running", startedAt, exitCode: null, logs: "> vite\n" };
  assert.equal(runStatusOf(null).kind, "idle");
  assert.equal(runStatusOf(null, { starting: true }).kind, "booting");
  assert.equal(runStatusOf(live, { now: 1_002_000 }).kind, "booting");
  assert.equal(runStatusOf({ ...live, logs: "VITE ready in 300 ms\n  Local: http://localhost:5173/" }, { now: 1_002_000 }).kind, "running");
  assert.equal(runStatusOf(live, { now: 1_002_000, monitorUp: true }).kind, "running");
  const aged = runStatusOf(live, { now: 1_000_000 + bootWindowMs + 1, monitorUp: false });
  assert.equal(aged.kind, "running");
  assert.match(aged.message, /agent preview/);
});

test("run status: crashed carries exit code and last log lines", () => {
  const crashed = runStatusOf({
    status: "failed",
    startedAt: new Date(0).toISOString(),
    exitCode: 1,
    logs: "line one\nline two\n\nError: port in use\n  at listen\n",
  });
  assert.equal(crashed.kind, "crashed");
  assert.match(crashed.message, /code 1/);
  assert.deepEqual(crashed.errorLines, ["line one", "line two", "Error: port in use", "  at listen"]);
});

test("run status: stopped and finished are neutral, unknown is idle", () => {
  const base = { startedAt: new Date(0).toISOString(), logs: "" };
  assert.equal(runStatusOf({ ...base, status: "stopped", exitCode: null }).kind, "stopped");
  const finished = runStatusOf({ ...base, status: "exited", exitCode: 0 });
  assert.equal(finished.kind, "stopped");
  assert.equal(finished.label, "Finished");
  assert.equal(runStatusOf({ ...base, status: "mystery", exitCode: null }).kind, "idle");
  // Stopping is its own state, never idle: idle mid-stop read as a restart.
  const stopping = runStatusOf({ ...base, status: "stopping", exitCode: null });
  assert.equal(stopping.kind, "stopping");
  assert.equal(stopping.label, "Stopping");
});

test("install targets: lockfile picks manager, node_modules presence reported", () => {
  const targets = detectInstallTargets(
    [
      "client/package.json", "client/package-lock.json",
      "server/package.json", "server/pnpm-lock.yaml",
      "tools/package.json", "tools/yarn.lock",
      "edge/package.json", "edge/bun.lockb",
      "bare/package.json",
      "node_modules/x/package.json",
    ],
    [],
    ["server"],
  );
  assert.deepEqual(targets.map((target) => [target.label, target.manager, target.installed]), [
    ["bare", "npm", false],
    ["client", "npm", false],
    ["edge", "bun", false],
    ["server", "pnpm", true],
    ["tools", "yarn", false],
  ]);
  assert.equal(targets.find((target) => target.label === "client").command, "npm install");
  assert.equal(targets.find((target) => target.label === "server").detail, "pnpm-lock.yaml · node_modules present");
  assert.match(targets.find((target) => target.label === "bare").detail, /no lockfile/);
});

test("install targets: packageManager wins, root folder labelled", () => {
  const targets = detectInstallTargets(
    ["package.json", "package-lock.json"],
    [{ path: "package.json", text: JSON.stringify({ packageManager: "pnpm@9.0.0" }) }],
    [""],
  );
  assert.equal(targets.length, 1);
  assert.equal(targets[0].label, "project root");
  assert.equal(targets[0].manager, "pnpm");
  assert.equal(targets[0].installed, true);
  assert.equal(installCommand("yarn"), "corepack yarn install");
  assert.match(installCommand("bun"), /bun install/);
});

test("install status: installing, installed, failed with error lines", () => {
  const base = { startedAt: new Date(0).toISOString(), logs: "" };
  assert.equal(installStatusOf(null).kind, "idle");
  assert.equal(installStatusOf(null).label, "Not installed");
  assert.equal(installStatusOf(null, { installed: true }).kind, "installed");
  assert.equal(installStatusOf(null, { starting: true }).label, "Installing");
  assert.equal(installStatusOf({ ...base, status: "running", exitCode: null }).kind, "booting");
  assert.equal(installStatusOf({ ...base, status: "exited", exitCode: 0 }).kind, "installed");
  const failed = installStatusOf({ ...base, status: "failed", exitCode: 127, logs: "sh: vite: not found\n" });
  assert.equal(failed.kind, "crashed");
  assert.equal(failed.label, "Install failed");
  assert.deepEqual(failed.errorLines, ["sh: vite: not found"]);
  assert.equal(installStatusOf({ ...base, status: "stopped", exitCode: null }).kind, "stopped");
});

test("watcher alive but app dead reads crashed; later ready line recovers", () => {
  const base = { status: "running", startedAt: new Date(0).toISOString(), exitCode: null };
  const dead = runStatusOf({ ...base, logs: "tsx watch src/index.ts\nError: ENOENT: no such file or directory, mkdir '/data'\n    at Object.mkdirSync (node:fs:1414:26)\n" });
  assert.equal(dead.kind, "crashed");
  assert.match(dead.message, /watcher/);
  assert.match(dead.errorLines[0], /ENOENT/);
  const recovered = runStatusOf({ ...base, logs: "Error: ENOENT: mkdir '/data'\nserver running on port 3000\n" });
  assert.equal(recovered.kind, "running");
});

test("agent preview URL uses localhost subdomain, path fallback elsewhere", () => {
  assert.equal(portFromUrl("http://localhost:5173"), 5173);
  assert.equal(portFromUrl("http://localhost"), undefined);
  assert.equal(portFromUrl("not a url"), undefined);
  assert.equal(
    agentPreviewUrl(5173, { protocol: "http:", hostname: "127.0.0.1", port: "18080" }),
    "http://agent-preview-5173.localhost:18080/",
  );
  assert.equal(
    agentPreviewUrl(5173, { protocol: "http:", hostname: "localhost", port: "18080" }, true),
    "http://agent-preview-5173.localhost:18080/?__codecelot_capture=1",
  );
  assert.equal(
    agentPreviewUrl(5173, { protocol: "https:", hostname: "codecelot.example", port: "" }),
    "/api/agent-preview/5173/",
  );
});

test("plain node server port read from entry source and logs", () => {
  assert.equal(scriptEntryFile("node server.js"), "server.js");
  assert.equal(scriptEntryFile("nodemon src/index.ts"), "src/index.ts");
  assert.equal(scriptEntryFile("vite"), "");
  assert.equal(serverPortFromSource("const PORT = process.env.PORT || 3000;\nserver.listen(PORT);"), 3000);
  assert.equal(serverPortFromSource("app.listen(8080)"), 8080);
  assert.equal(serverPortFromSource("server.listen(process.env.PORT)"), undefined);
  const configs = detectRunConfigs("todo-crud",
    [{ path: "package.json", text: JSON.stringify({ scripts: { start: "node server.js" } }) }],
    [{ path: "server.js", text: "const PORT = process.env.PORT || 3000; server.listen(PORT);" }]);
  assert.equal(configs[0].url, "http://localhost:3000");
  assert.deepEqual(configs[0].ports, [3000]);
  assert.equal(portFromLogs("Server running at http://localhost:3000/"), 3000);
  assert.equal(portFromLogs("listening on port 4000\nrestarted http://127.0.0.1:4001"), 4001);
  assert.equal(portFromLogs("no address yet"), undefined);
});

test("angular start: ng serve is a dev command on port 4200, not hidden by Dev only", () => {
  // Angular CLI's generated package.json: no dev script at all.
  const configs = detectRunConfigs("test-ng", [
    { path: "package.json", text: JSON.stringify({ scripts: { ng: "ng", start: "ng serve", build: "ng build", watch: "ng build --watch --configuration development", test: "ng test" } }) },
  ]);
  assert.deepEqual(configs.map((config) => config.label), ["npm run start"]);
  assert.equal(configs[0].dev, true);
  assert.equal(configs[0].url, "http://localhost:4200");
  assert.deepEqual(
    filterRunConfigs(configs, { devOnly: true, query: "" }).map((config) => config.label),
    ["npm run start"],
  );
  assert.equal(isDevServerScript("start", "ng serve"), true);
  assert.equal(isDevServerScript("start", "node dist/index.js"), false);
  assert.equal(isDevServerScript("preview", "vite preview"), false);
});

test("cli modules: angular detected and pinned to declared major, others available", () => {
  const modules = cliModules(
    ["angular.json", "package.json", "src/main.ts"],
    [{ path: "package.json", text: JSON.stringify({
      scripts: { start: "ng serve" },
      dependencies: { "@angular/core": "^20.1.0" },
      devDependencies: { "@angular/cli": "^20.1.0", typescript: "~5.8.0" },
    }) }],
  );
  const angular = modules.find((module) => module.id === "angular");
  assert.equal(angular.detected, true);
  assert.equal(angular.binary, "ng");
  assert.equal(angular.command, 'npm install --global --prefix "$HOME/.local" @angular/cli@20');
  assert.equal(modules[0].detected, true, "detected modules sort first");
  const vite = modules.find((module) => module.id === "vite");
  assert.equal(vite.detected, false);
  assert.match(vite.command, /npm install --global .* vite$/);
});

test("cli modules: python, go, and rust tools detected from project files", () => {
  const byId = (paths) => new Map(cliModules(paths).map((module) => [module.id, module]));
  assert.equal(byId(["pyproject.toml"]).get("uv").detected, true);
  assert.match(byId(["pyproject.toml"]).get("ruff").command, /pip install --user .* ruff/);
  assert.equal(byId(["go.mod"]).get("air").detected, true);
  assert.match(byId(["go.mod"]).get("delve").command, /go install .*delve/);
  assert.equal(byId(["Cargo.toml", "Trunk.toml"]).get("trunk").detected, true);
  assert.match(byId(["Cargo.toml"]).get("cargo-watch").command, /cargo install --root/);
  assert.equal(byId(["src/main.ts"]).get("angular").detected, false);
});
