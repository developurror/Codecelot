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
    const rank = (name: string) => /(^|:)dev($|:)/.test(name) ? 0 : ["start", "preview", "serve"].indexOf(name) + 1;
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
      dev: /(^|:)dev($|:)/.test(name),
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
