// Detect how a project runs: package.json scripts, compose services,
// Dockerfile. Pure parsing, no execution. Codecelot never runs Docker:
// compose/Dockerfile configs produce a host command to copy, and the
// monitor watches the exposed localhost address.

export interface RunConfigFile {
  path: string;
  text: string;
}

export interface RunConfig {
  id: string;
  kind: "package" | "compose" | "dockerfile";
  path: string; // config file, project-relative
  dir: string; // folder holding it, "" for project root
  label: string;
  detail: string;
  script?: string; // package kind: npm script name
  service?: string; // compose kind: service name
  ports: number[]; // host ports the app should answer on
  url: string; // suggested monitor URL, "" when no port known
  hostCommand: string; // exact command to run on the host
  dev: boolean; // development command, shown by the default filter
}

export interface ManualRunCommand {
  id: string;
  command: string;
  dir: string; // project-relative folder, "" for project root
  url: string; // monitor address, "" when none
}

// RunProcessState is the part of an agent process the status needs.
export interface RunProcessState {
  status: string; // running | failed | exited | stopped
  startedAt: string;
  exitCode: number | null;
  logs: string;
}

export type RunStatusKind = "idle" | "booting" | "running" | "stopping" | "crashed" | "stopped" | "installed";

export interface RunStatus {
  kind: RunStatusKind;
  label: string;
  message: string;
  errorLines: string[]; // last log lines, crashed only
}

// How long a live process may stay "booting" with no ready sign before
// we call it running on process-alive alone. The agent container does
// not publish its port to the host, so the monitor cannot be the only
// ready sign for agent-run commands.
export const bootWindowMs = 15000;

const readyPattern = /(ready in|local:\s*https?:|listening|server (is )?running|compiled successfully|started server|app running|watching for)/i;

// A watcher (tsx watch, nodemon) stays alive after the app itself dies,
// so a fatal error in the logs means crashed even while status is
// "running". Only clear fatal shapes count, and a later ready line
// (watcher restarted the app) wins.
const fatalPattern = /(Error: (ENOENT|EADDRINUSE|EACCES)|Cannot find module|ERR_MODULE_NOT_FOUND|UnhandledPromiseRejection|uncaught exception)/;

function fatalLogLines(logs: string): string[] | null {
  const lines = logs.split("\n").map((line) => line.trimEnd());
  let fatalIndex = -1;
  let readyIndex = -1;
  lines.forEach((line, index) => {
    if (fatalPattern.test(line)) fatalIndex = index;
    if (readyPattern.test(line)) readyIndex = index;
  });
  if (fatalIndex < 0 || readyIndex > fatalIndex) return null;
  return lines.slice(fatalIndex, fatalIndex + 4).filter((line) => line.trim());
}

// portFromUrl reads the explicit port from a monitor URL, "" port = none.
export function portFromUrl(url: string): number | undefined {
  try {
    const port = Number(new URL(url).port);
    return port >= 1024 && port <= 65535 ? port : undefined;
  } catch {
    return undefined;
  }
}

function validPort(raw: string | undefined): number | undefined {
  const port = Number(raw);
  return port >= 1024 && port <= 65535 ? port : undefined;
}

// portFromLogs reads the address a running server printed, e.g.
// "listening on http://localhost:3000" or "Server running on port 3000".
// Last match wins: a watcher restart prints the new address last.
export function portFromLogs(logs: string): number | undefined {
  let found: number | undefined;
  for (const match of logs.matchAll(/(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::\]):(\d{2,5})\b/gi)) {
    found = validPort(match[1]) ?? found;
  }
  if (found) return found;
  for (const match of logs.matchAll(/\b(?:listening|running|started|ready)\b[^\n]*?\bport\s*[:=]?\s*(\d{2,5})\b/gi)) {
    found = validPort(match[1]) ?? found;
  }
  return found;
}

// serverPortFromSource reads a plain Node server's own port choice:
// listen(3000), listen(PORT) with PORT = process.env.PORT || 3000, or
// const port = 3000. Only literal defaults; env-only ports stay unknown
// until the running server prints its address (portFromLogs).
export function serverPortFromSource(text: string): number | undefined {
  const listenLiteral = text.match(/\.listen\(\s*(\d{2,5})\b/);
  if (listenLiteral) return validPort(listenLiteral[1]);
  const envDefault = text.match(/process\.env\.PORT\s*(?:\|\||\?\?)\s*(\d{2,5})\b/);
  if (envDefault) return validPort(envDefault[1]);
  const named = text.match(/\b(?:const|let|var)\s+(?:PORT|port)\s*=\s*(\d{2,5})\b/);
  if (named) return validPort(named[1]);
  return undefined;
}

// scriptEntryFile is the file a node-ish script runs ("node server.js",
// "nodemon src/index.ts"), "" for framework CLIs (vite, next, ...).
export function scriptEntryFile(command: string): string {
  const match = command.match(/\b(?:node|nodemon|tsx|ts-node|bun|deno run)\b[^&|;]*?\s([\w./-]+\.(?:mjs|cjs|js|mts|cts|ts))\b/);
  return match ? match[1].replace(/^\.\//, "") : "";
}

// agentPreviewUrl is where the browser opens an agent-run dev server.
// The agent-preview-<port>.localhost host keeps the app path at the root,
// so absolute asset URLs and HMR websockets work; *.localhost resolves to
// this machine. When Codecelot itself is not on localhost, fall back to
// the path route on the same origin.
export function agentPreviewUrl(
  port: number,
  location: { protocol: string; hostname: string; port: string },
  captureBodies = false,
): string {
  // Opt-in live body capture: send the flag only when on. An explicit
  // =0 baked into a window's URL would disarm capture on every reload
  // of that window, even after the setting was turned on; toggling
  // off is armed by the UI directly instead. The sidecar strips the
  // flag before the app sees the request and remembers the choice
  // for this port so SPA navigation/reload keeps capturing.
  const query = captureBodies ? "?__codecelot_capture=1" : "";
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1" || location.hostname.endsWith(".localhost")) {
    const hostPort = location.port ? `:${location.port}` : "";
    return `${location.protocol}//agent-preview-${port}.localhost${hostPort}/${query}`;
  }
  return `/api/agent-preview/${port}/${query}`;
}

function lastLogLines(logs: string, count: number): string[] {
  return logs.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim()).slice(-count);
}

// runStatusOf turns one agent process (or none) into the card status:
// grey idle, yellow booting, green running, red crashed, neutral stopped.
export function runStatusOf(
  process: RunProcessState | null | undefined,
  options: { starting?: boolean; monitorUp?: boolean | null; now?: number } = {},
): RunStatus {
  if (options.starting) {
    return { kind: "booting", label: "Booting", message: "Starting in the agent container…", errorLines: [] };
  }
  if (!process) {
    return { kind: "idle", label: "Not running", message: "", errorLines: [] };
  }
  if (process.status === "failed") {
    return {
      kind: "crashed",
      label: "Crashed",
      message: process.exitCode !== null ? `Exited with code ${process.exitCode}.` : "The command failed.",
      errorLines: lastLogLines(process.logs, 4),
    };
  }
  if (process.status === "stopping") {
    // Not "Not running": the group is being killed and verified.
    // Showing idle here made a slow stop look like a restart when
    // the status flipped back.
    return { kind: "stopping", label: "Stopping", message: "Killing the whole process tree…", errorLines: [] };
  }
  if (process.status === "stopped") {
    return { kind: "stopped", label: "Stopped", message: "Stopped from Codecelot.", errorLines: [] };
  }
  if (process.status === "exited") {
    return {
      kind: "stopped",
      label: "Finished",
      message: process.exitCode !== null ? `Exited with code ${process.exitCode}.` : "The command finished.",
      errorLines: [],
    };
  }
  if (process.status !== "running") {
    return { kind: "idle", label: "Not running", message: "", errorLines: [] };
  }
  const fatal = fatalLogLines(process.logs);
  if (fatal) {
    return {
      kind: "crashed",
      label: "Crashed",
      message: "Fatal error in the logs. A watcher may still be running; Stop command ends it.",
      errorLines: fatal,
    };
  }
  const started = Date.parse(process.startedAt);
  const age = Number.isNaN(started) ? bootWindowMs : (options.now ?? Date.now()) - started;
  if (options.monitorUp) {
    return { kind: "running", label: "Running", message: "Monitor is answering.", errorLines: [] };
  }
  if (readyPattern.test(process.logs)) {
    return { kind: "running", label: "Running", message: "Ready line seen in the logs.", errorLines: [] };
  }
  if (age < bootWindowMs) {
    return { kind: "booting", label: "Booting", message: "Process started, waiting for a ready sign…", errorLines: [] };
  }
  return {
    kind: "running",
    label: "Running",
    message: options.monitorUp === false
      ? "Process is alive; the host monitor is not answering. Use Open agent preview for agent-run apps."
      : "Process is alive.",
    errorLines: [],
  };
}

// isRunConfigPath says whether a project file can describe how to run.
export function isRunConfigPath(path: string): boolean {
  const base = path.split("/").pop() ?? "";
  return (
    base === "package.json" ||
    /(^|\.)(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(base) ||
    base === "Dockerfile" ||
    base.startsWith("Dockerfile.")
  );
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

// hostDir is the folder a host command should run in, relative to the
// Codecelot folder the user cloned. Workspace folder name is assumed
// "workspace" (the compose default); the command says so plainly.
function hostDir(project: string, dir: string): string {
  return dir ? `workspace/${project}/${dir}` : `workspace/${project}`;
}

function urlForPort(port: number | undefined): string {
  return port ? `http://localhost:${port}` : "";
}

// scriptPort guesses the port a package script serves on: explicit
// --port / PORT= wins, then well-known dev servers by name.
// isDevServerScript says whether a package script starts a dev
// server, whatever its name. Angular's default is start: "ng serve",
// so name-only detection hid it behind the Dev only filter and left
// a manual "ng serve" (which then failed: ng is a project-local CLI,
// not a container binary) as the apparent way to run it.
export function isDevServerScript(name: string, command: string): boolean {
  if (/(^|:)dev($|:)/.test(name)) return true;
  return /\bng\s+serve\b/.test(command)
    || /\bvite\b(?!\s+(build|preview)\b)/.test(command)
    || /\b(next|nuxt|astro|svelte-kit|remix|quasar)\s+dev\b/.test(command)
    || /\breact-scripts\s+start\b/.test(command)
    || /\bvue-cli-service\s+serve\b/.test(command)
    || /\bwebpack(-dev-server|\s+serve)\b/.test(command)
    || /\bgatsby\s+develop\b/.test(command)
    || /\bionic\s+serve\b/.test(command)
    || /\b(nodemon|tsx\s+watch)\b/.test(command);
}

export function scriptPort(script: string): number | undefined {
  const explicit = script.match(/--port[= ](\d{2,5})/) ?? script.match(/\bPORT=(\d{2,5})\b/);
  if (explicit) return Number(explicit[1]);
  if (/\bvite\b/.test(script)) return 5173;
  if (/\bnext\b/.test(script)) return 3000;
  if (/\bnuxt\b/.test(script)) return 3000;
  if (/\bng serve\b/.test(script)) return 4200;
  if (/\breact-scripts\b/.test(script)) return 3000;
  if (/\bastro\b/.test(script)) return 4321;
  return undefined;
}

function packageConfigs(project: string, file: RunConfigFile, sourceFiles: RunConfigFile[] = []): RunConfig[] {
  let parsed: { name?: string; scripts?: Record<string, string> };
  try {
    parsed = JSON.parse(file.text) as typeof parsed;
  } catch {
    return [];
  }
  const scripts = parsed.scripts ?? {};
  const dir = dirOf(file.path);
  const configs: RunConfig[] = [];
  const names = Object.keys(scripts).filter(
    (name) => ["dev", "start", "preview", "serve"].includes(name) || /(^|:)dev($|:)/.test(name),
  ).sort((left, right) => {
    const rank = (name: string) => isDevServerScript(name, scripts[name] ?? "") ? 0 : ["start", "preview", "serve"].indexOf(name) + 1;
    return rank(left) - rank(right) || left.localeCompare(right);
  });
  for (const name of names) {
    const command = scripts[name];
    if (!command) continue;
    // A plain "node server.js" names no port; read it from the entry
    // file (same folder) so SSR/API servers get preview + monitor too.
    const entry = scriptEntryFile(command);
    const entryPath = entry ? (dir ? `${dir}/${entry}` : entry) : "";
    const entryText = sourceFiles.find((source) => source.path === entryPath)?.text;
    const port = scriptPort(command) ?? (entryText ? serverPortFromSource(entryText) : undefined);
    configs.push({
      id: `package:${file.path}:${name}`,
      kind: "package",
      path: file.path,
      dir,
      label: `${dir ? `${dir}/` : ""}npm run ${name}`,
      detail: command,
      script: name,
      ports: port ? [port] : [],
      url: urlForPort(port),
      hostCommand: `cd ${hostDir(project, dir)} && npm run ${name}`,
      dev: isDevServerScript(name, command),
    });
  }
  return configs;
}

// composeServices parses just enough YAML: service names under
// "services:" and their published host ports ("8080:80", "127.0.0.1:8080:80",
// long syntax published:). Not a YAML parser; unknown shapes are skipped.
export function composeServices(text: string): { name: string; ports: number[] }[] {
  const services: { name: string; ports: number[] }[] = [];
  let inServices = false;
  let current: { name: string; ports: number[] } | null = null;
  let inPorts = false;
  for (const line of text.split("\n")) {
    if (/^services:\s*$/.test(line)) { inServices = true; continue; }
    if (inServices && /^\S/.test(line)) break; // next top-level key
    if (!inServices) continue;
    const service = line.match(/^ {2}([\w.-]+):\s*$/);
    if (service) {
      current = { name: service[1], ports: [] };
      services.push(current);
      inPorts = false;
      continue;
    }
    if (!current) continue;
    if (/^ {4}ports:\s*$/.test(line)) { inPorts = true; continue; }
    if (/^ {4}\S/.test(line)) inPorts = false;
    if (!inPorts) continue;
    const published = line.match(/published:\s*"?(\d{2,5})"?/);
    if (published) { current.ports.push(Number(published[1])); continue; }
    const mapping = line.match(/-\s*"?([\d.]+:)?(\d{2,5}):\d{2,5}/);
    if (mapping) current.ports.push(Number(mapping[2]));
  }
  return services;
}

function composeConfigs(project: string, file: RunConfigFile): RunConfig[] {
  const dir = dirOf(file.path);
  const base = file.path.split("/").pop() ?? file.path;
  return composeServices(file.text).map((service) => ({
    id: `compose:${file.path}:${service.name}`,
    kind: "compose" as const,
    path: file.path,
    dir,
    label: `${dir ? `${dir}/` : ""}${base} · ${service.name}`,
    detail: service.ports.length
      ? `publishes localhost:${service.ports.join(", localhost:")}`
      : "no published port found",
    service: service.name,
    ports: service.ports,
    url: urlForPort(service.ports[0]),
    hostCommand: `cd ${hostDir(project, dir)} && docker compose -f ${base} up ${service.name}`,
    dev: /(^|[._-])dev([._-]|$)/i.test(base) || /(^|[._-])dev([._-]|$)/i.test(service.name),
  }));
}

function dockerfileConfig(project: string, file: RunConfigFile): RunConfig[] {
  const dir = dirOf(file.path);
  const base = file.path.split("/").pop() ?? file.path;
  const ports: number[] = [];
  let command = "";
  for (const line of file.text.split("\n")) {
    const expose = line.match(/^\s*EXPOSE\s+(.+)$/i);
    if (expose) {
      for (const token of expose[1].split(/\s+/)) {
        const port = Number(token.split("/")[0]);
        if (port > 0 && port < 65536) ports.push(port);
      }
    }
    const cmd = line.match(/^\s*(CMD|ENTRYPOINT)\s+(.+)$/i);
    if (cmd) command = cmd[2].trim();
  }
  const image = `${project}-${(dir || "app").replace(/[^\w.-]+/g, "-")}`.toLowerCase();
  const publish = ports.length ? ` -p ${ports[0]}:${ports[0]}` : "";
  return [{
    id: `dockerfile:${file.path}`,
    kind: "dockerfile",
    path: file.path,
    dir,
    label: `${dir ? `${dir}/` : ""}${base}`,
    detail: command ? `CMD ${command}` : "no CMD found",
    ports,
    url: urlForPort(ports[0]),
    hostCommand: `cd ${hostDir(project, dir)} && docker build -f ${base} -t ${image} . && docker run --rm${publish} ${image}`,
    dev: /(^|[._-])dev([._-]|$)/i.test(base),
  }];
}

// detectRunConfigs lists every way the project says it can run,
// package scripts first (runnable in the agent container), then compose,
// then Dockerfiles (host commands only, Codecelot has no Docker socket).
export function detectRunConfigs(project: string, files: RunConfigFile[], sourceFiles: RunConfigFile[] = []): RunConfig[] {
  const usable = files.filter((file) => isRunConfigPath(file.path) && !file.path.includes("node_modules/"));
  const byKind = (kind: RunConfig["kind"]) =>
    usable.flatMap((file) =>
      kind === "package" && file.path.endsWith("package.json")
        ? packageConfigs(project, file, sourceFiles)
        : kind === "compose" && /(^|\/)([\w.-]*\.)?(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(file.path)
          ? composeConfigs(project, file)
          : kind === "dockerfile" && /(^|\/)Dockerfile/.test(file.path)
            ? dockerfileConfig(project, file)
            : [],
    );
  return [...byKind("package"), ...byKind("compose"), ...byKind("dockerfile")];
}

// filterRunConfigs applies the Dev only toggle, then every search keyword
// must appear somewhere in the config's visible text.
export function filterRunConfigs(
  configs: RunConfig[],
  options: { devOnly: boolean; query: string },
): RunConfig[] {
  const keywords = options.query.toLowerCase().split(/\s+/).filter(Boolean);
  return configs.filter((config) => {
    if (options.devOnly && !config.dev) return false;
    const text = [
      config.kind, config.path, config.dir, config.label, config.detail,
      config.script ?? "", config.service ?? "", config.url, config.hostCommand,
      config.dev ? "dev development" : "",
    ].join(" ").toLowerCase();
    return keywords.every((keyword) => text.includes(keyword));
  });
}

// --- Project install -------------------------------------------------------
// One target per package.json folder. The lockfile picks the manager;
// packageManager in package.json wins when present. Installs run in the
// agent container through the same process registry as run commands, so
// node_modules lands in the workspace folder on disk.

export type InstallManager = "npm" | "pnpm" | "yarn" | "bun";

export interface InstallTarget {
  id: string;
  dir: string; // folder holding package.json, "" for project root
  label: string;
  manager: InstallManager;
  lockfile: string; // "" when none found
  command: string; // exact command run in the agent container
  installed: boolean; // node_modules folder present beside package.json
  detail: string;
}

// Lockfile name to manager, in the order checked when several exist.
const lockfileManagers: [string, InstallManager][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
];

// installCommand is what the agent container runs. pnpm/yarn go through
// corepack (ships with Node, honours packageManager); bun is fetched as an
// npm package because the agent image has no bun binary.
export function installCommand(manager: InstallManager): string {
  if (manager === "pnpm") return "corepack pnpm install";
  if (manager === "yarn") return "corepack yarn install";
  if (manager === "bun") return "npm exec --yes --package=bun -- bun install";
  return "npm install";
}

function declaredManager(text: string | undefined): InstallManager | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { packageManager?: string };
    const name = (parsed.packageManager ?? "").split("@")[0];
    return (["npm", "pnpm", "yarn", "bun"] as const).find((manager) => manager === name);
  } catch {
    return undefined;
  }
}

// detectInstallTargets lists installable package.json folders from the
// project file paths, the package.json texts already fetched for run
// configs, and the folders the server saw a node_modules in.
export function detectInstallTargets(
  paths: string[],
  packageFiles: RunConfigFile[] = [],
  nodeModulesDirs: string[] = [],
): InstallTarget[] {
  const pathSet = new Set(paths);
  const textByPath = new Map(packageFiles.map((file) => [file.path, file.text]));
  const installedDirs = new Set(nodeModulesDirs);
  const targets: InstallTarget[] = [];
  for (const path of paths) {
    if (!path.endsWith("package.json") || path.includes("node_modules/")) continue;
    const dir = dirOf(path);
    const inDir = (name: string) => (dir ? `${dir}/${name}` : name);
    const lock = lockfileManagers.find(([name]) => pathSet.has(inDir(name)));
    const manager = declaredManager(textByPath.get(path)) ?? lock?.[1] ?? "npm";
    const installed = installedDirs.has(dir);
    targets.push({
      id: `install:${path}`,
      dir,
      label: dir || "project root",
      manager,
      lockfile: lock?.[0] ?? "",
      command: installCommand(manager),
      installed,
      detail: [
        lock ? lock[0] : "no lockfile, npm default",
        installed ? "node_modules present" : "node_modules missing",
      ].join(" · "),
    });
  }
  return targets.sort((left, right) => left.dir.localeCompare(right.dir));
}

// installStatusOf maps an install process onto the run-card gear colours:
// yellow spinning while installing, green installed, red failed.
export function installStatusOf(
  process: RunProcessState | null | undefined,
  options: { starting?: boolean; installed?: boolean } = {},
): RunStatus {
  if (options.starting || process?.status === "running") {
    return { kind: "booting", label: "Installing", message: "Installing in the agent container…", errorLines: [] };
  }
  if (process?.status === "failed") {
    return {
      kind: "crashed",
      label: "Install failed",
      message: process.exitCode !== null ? `Exited with code ${process.exitCode}.` : "The install failed.",
      errorLines: lastLogLines(process.logs, 4),
    };
  }
  if (process?.status === "exited" && process.exitCode === 0) {
    return { kind: "installed", label: "Installed", message: "Dependencies installed into node_modules on disk.", errorLines: [] };
  }
  if (process?.status === "stopped") {
    return { kind: "stopped", label: "Stopped", message: "Install stopped from Codecelot.", errorLines: [] };
  }
  if (options.installed) {
    return { kind: "installed", label: "Installed", message: "node_modules is present.", errorLines: [] };
  }
  return { kind: "idle", label: "Not installed", message: "Run Install before the dev command.", errorLines: [] };
}

// --- Framework / language CLI modules --------------------------------------
// Optional CLI tools installed into the agent container's private home
// ($HOME/.local/bin, on PATH for run/manual/terminal commands), for
// frameworks whose CLI is normally project-local (ng, vite, ...) or a
// language tool the image does not bundle (uv, air, cargo-watch).
// Project-local node_modules/.bin still wins on PATH; this is the
// fallback when dependencies are not installed or a project has no
// local CLI. Installing never touches the project folder.

export interface CliModule {
  id: string;
  label: string;
  binary: string; // command name once installed
  detail: string;
  command: string; // exact install command run in the agent container
  detected: boolean; // project files/deps point at this CLI
  reason: string; // why detected, "" when not
}

interface CliCatalogEntry {
  id: string;
  label: string;
  binary: string;
  detail: string;
  npmPackage?: string; // install via npm --global --prefix $HOME/.local
  installCommand?: string; // non-npm ecosystems, exact command
  files?: string[]; // basenames that detect it
  deps?: string[]; // package.json dependency names that detect it
  scriptPattern?: RegExp;
  versionFrom?: string[]; // deps whose major pins the npm install
}

const cliCatalog: CliCatalogEntry[] = [
  { id: "angular", label: "Angular CLI", binary: "ng", detail: "ng serve / ng build / ng generate", npmPackage: "@angular/cli", files: ["angular.json"], deps: ["@angular/cli", "@angular/core"], scriptPattern: /\bng\s+(serve|build|test)\b/, versionFrom: ["@angular/cli", "@angular/core"] },
  { id: "angular-language-server", label: "Angular language server", binary: "ngserver", detail: "template diagnostics/completion for Angular majors newer than the bundled 17-22", npmPackage: "@angular/language-server", files: ["angular.json"], deps: ["@angular/core"], versionFrom: ["@angular/core"] },
  { id: "vite", label: "Vite", binary: "vite", detail: "vite dev server and build", npmPackage: "vite", files: ["vite.config.ts", "vite.config.js", "vite.config.mjs"], deps: ["vite"], scriptPattern: /\bvite\b/ },
  { id: "next", label: "Next.js", binary: "next", detail: "next dev / next build", npmPackage: "next", files: ["next.config.ts", "next.config.js", "next.config.mjs"], deps: ["next"], scriptPattern: /\bnext\s+(dev|build|start)\b/ },
  { id: "nuxt", label: "Nuxt", binary: "nuxt", detail: "nuxt dev / nuxt build", npmPackage: "nuxt", files: ["nuxt.config.ts", "nuxt.config.js"], deps: ["nuxt"], scriptPattern: /\bnuxt\s+(dev|build)\b/ },
  { id: "vue", label: "Vue CLI", binary: "vue", detail: "vue create / vue serve (legacy Vue projects)", npmPackage: "@vue/cli", files: ["vue.config.js", "vue.config.ts"], deps: ["@vue/cli-service"], scriptPattern: /\bvue-cli-service\b/ },
  { id: "sveltekit", label: "SvelteKit", binary: "svelte-kit", detail: "svelte-kit sync / dev tooling", npmPackage: "@sveltejs/kit", files: ["svelte.config.js", "svelte.config.ts"], deps: ["@sveltejs/kit"], scriptPattern: /\bsvelte-kit\b/ },
  { id: "astro", label: "Astro", binary: "astro", detail: "astro dev / astro build", npmPackage: "astro", files: ["astro.config.mjs", "astro.config.ts", "astro.config.js"], deps: ["astro"], scriptPattern: /\bastro\s+(dev|build)\b/ },
  { id: "nest", label: "Nest CLI", binary: "nest", detail: "nest start / nest generate", npmPackage: "@nestjs/cli", files: ["nest-cli.json"], deps: ["@nestjs/cli", "@nestjs/core"], scriptPattern: /\bnest\s+(start|build)\b/ },
  { id: "ionic", label: "Ionic CLI", binary: "ionic", detail: "ionic serve / ionic build", npmPackage: "@ionic/cli", files: ["ionic.config.json"], deps: ["@ionic/angular", "@ionic/react", "@ionic/vue"], scriptPattern: /\bionic\s+serve\b/ },
  { id: "expo", label: "Expo CLI", binary: "expo", detail: "expo start (React Native)", npmPackage: "expo", files: ["app.json", "app.config.js", "app.config.ts"], deps: ["expo"], scriptPattern: /\bexpo\s+start\b/ },
  { id: "prisma", label: "Prisma", binary: "prisma", detail: "prisma migrate / prisma generate / prisma studio", npmPackage: "prisma", files: ["schema.prisma"], deps: ["prisma"], scriptPattern: /\bprisma\s+(migrate|generate|studio)\b/ },
  { id: "tailwind", label: "Tailwind CSS", binary: "tailwindcss", detail: "tailwindcss CLI build/watch", npmPackage: "@tailwindcss/cli", files: ["tailwind.config.js", "tailwind.config.ts"], deps: ["tailwindcss"], scriptPattern: /\btailwindcss\b/ },
  { id: "gatsby", label: "Gatsby", binary: "gatsby", detail: "gatsby develop / gatsby build", npmPackage: "gatsby", files: ["gatsby-config.js", "gatsby-config.ts"], deps: ["gatsby"], scriptPattern: /\bgatsby\s+(develop|build)\b/ },
  { id: "remix", label: "Remix", binary: "remix", detail: "remix vite:dev / remix build", npmPackage: "@remix-run/dev", deps: ["@remix-run/dev", "@remix-run/node"], scriptPattern: /\bremix\s+(vite:dev|build)\b/ },
  { id: "storybook", label: "Storybook", binary: "storybook", detail: "storybook dev / storybook build", npmPackage: "storybook", deps: ["storybook", "@storybook/react", "@storybook/angular", "@storybook/vue3"], scriptPattern: /\bstorybook\s+(dev|build)\b/ },
  { id: "playwright", label: "Playwright", binary: "playwright", detail: "playwright test (browsers install separately)", npmPackage: "@playwright/test", files: ["playwright.config.ts", "playwright.config.js"], deps: ["@playwright/test"], scriptPattern: /\bplaywright\s+test\b/ },
  { id: "eslint", label: "ESLint", binary: "eslint", detail: "eslint linting CLI", npmPackage: "eslint", files: ["eslint.config.js", "eslint.config.mjs", "eslint.config.ts", ".eslintrc.json", ".eslintrc.js"], deps: ["eslint"], scriptPattern: /\beslint\b/ },
  { id: "typescript", label: "TypeScript", binary: "tsc", detail: "tsc compiler CLI", npmPackage: "typescript", files: ["tsconfig.json"], deps: ["typescript"], scriptPattern: /\btsc\b/ },
  { id: "uv", label: "uv (Python)", binary: "uv", detail: "uv run / uv sync Python package manager", installCommand: "python3 -m pip install --user --break-system-packages uv", files: ["pyproject.toml", "uv.lock"] },
  { id: "ruff", label: "Ruff (Python)", binary: "ruff", detail: "ruff check / ruff format", installCommand: "python3 -m pip install --user --break-system-packages ruff", files: ["pyproject.toml", "ruff.toml", ".ruff.toml", "requirements.txt"] },
  { id: "poetry", label: "Poetry (Python)", binary: "poetry", detail: "poetry install / poetry run", installCommand: "python3 -m pip install --user --break-system-packages poetry", files: ["poetry.lock", "pyproject.toml"] },
  { id: "air", label: "Air (Go live reload)", binary: "air", detail: "air rebuilds and reruns a Go app on save", installCommand: "GOBIN=\"$HOME/.local/bin\" go install github.com/air-verse/air@latest", files: ["go.mod", ".air.toml"] },
  { id: "delve", label: "Delve (Go debugger)", binary: "dlv", detail: "dlv debug / dlv test", installCommand: "GOBIN=\"$HOME/.local/bin\" go install github.com/go-delve/delve/cmd/dlv@latest", files: ["go.mod"] },
  { id: "cargo-watch", label: "cargo-watch (Rust)", binary: "cargo-watch", detail: "cargo watch -x run (compiles from source, slow first install)", installCommand: "cargo install --root \"$HOME/.local\" cargo-watch", files: ["Cargo.toml"] },
  { id: "trunk", label: "Trunk (Rust/WASM)", binary: "trunk", detail: "trunk serve for Rust web apps (compiles from source)", installCommand: "cargo install --root \"$HOME/.local\" trunk", files: ["Trunk.toml"] },
  { id: "wasm-pack", label: "wasm-pack (Rust/WASM)", binary: "wasm-pack", detail: "wasm-pack build (compiles from source)", installCommand: "cargo install --root \"$HOME/.local\" wasm-pack", files: ["Cargo.toml"] },
];

function majorOfSpec(spec: string | undefined): string {
  return String(spec ?? "").match(/(\d+)\./)?.[1] ?? "";
}

// cliModules lists the whole catalog for a project: detected modules
// first (with the reason), the rest available to install anyway.
// npm installs pin to the declared major when the project names one,
// so a container-global ng matches the project's Angular major.
export function cliModules(paths: string[], packageFiles: RunConfigFile[] = []): CliModule[] {
  const basenames = new Set(paths.map((path) => path.split("/").pop() ?? path));
  const deps: Record<string, string> = {};
  const scripts: string[] = [];
  for (const file of packageFiles) {
    try {
      const parsed = JSON.parse(file.text) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        scripts?: Record<string, string>;
      };
      Object.assign(deps, parsed.dependencies ?? {}, parsed.devDependencies ?? {});
      scripts.push(...Object.values(parsed.scripts ?? {}));
    } catch { /* unreadable package.json: file detection still works */ }
  }
  const modules = cliCatalog.map((entry) => {
    const fileHit = entry.files?.find((name) => basenames.has(name));
    const depHit = entry.deps?.find((name) => name in deps);
    const scriptHit = entry.scriptPattern && scripts.some((script) => entry.scriptPattern!.test(script));
    const reason = fileHit ? `${fileHit} in project`
      : depHit ? `${depHit} in package.json`
        : scriptHit ? "used by a package script" : "";
    let command = entry.installCommand ?? "";
    if (entry.npmPackage) {
      const major = (entry.versionFrom ?? [entry.npmPackage])
        .map((name) => majorOfSpec(deps[name])).find(Boolean) ?? "";
      command = `npm install --global --prefix "$HOME/.local" ${entry.npmPackage}${major ? `@${major}` : ""}`;
    }
    return {
      id: entry.id,
      label: entry.label,
      binary: entry.binary,
      detail: entry.detail,
      command,
      detected: Boolean(reason),
      reason,
    };
  });
  return modules.sort((left, right) =>
    Number(right.detected) - Number(left.detected) || left.label.localeCompare(right.label));
}
