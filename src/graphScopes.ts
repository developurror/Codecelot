// Graph scope levels: the same project seen at four heights.
// block (one file's boxes) < component/class (files) < app/server/API
// (runnable groups) < architecture (the whole system). Pure model:
// files + parsed blocks in, nodes + aggregated wires out.

import type { CodeBlock } from "./blocks.ts";

export type GraphScope = "block" | "component" | "app" | "architecture";

export const graphScopes: { id: GraphScope; label: string; hint: string }[] = [
  { id: "block", label: "Blocks", hint: "Individual code blocks in the open file" },
  { id: "component", label: "Components", hint: "Components, classes and files across the project" },
  { id: "app", label: "Apps / APIs", hint: "Applications, servers and APIs in the project" },
  { id: "architecture", label: "Architecture", hint: "Global architecture of the whole project system" },
];

export interface ScopeFile {
  path: string;
  text: string;
  blocks: CodeBlock[];
}

export interface ScopeNode {
  id: string;
  label: string;
  kind: string;
  detail: string;
  files: string[];
  blockCount: number;
  drillScope: GraphScope | null; // scope a double-click opens
  drillFile: string; // file a double-click opens, when drilling to blocks
  focus: string; // group focus a double-click sets, "" for none
  x: number;
  y: number;
}

export interface ScopeWire {
  key: string;
  from: string;
  to: string;
  label: string;
  kind: "import" | "call" | "api" | "external";
  count: number;
}

export interface ScopeGraph {
  nodes: ScopeNode[];
  wires: ScopeWire[];
}

const codeFile = /\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte)$/;

// appGroupOf names the runnable group a file belongs to: its first
// folder (client/, server/, api/, apps/web/…), or the project root.
export function appGroupOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) return "project";
  if ((parts[0] === "apps" || parts[0] === "packages" || parts[0] === "services") && parts.length > 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

// categoryOf places an app group in the architecture view.
export function categoryOf(group: string): string {
  const name = group.toLowerCase();
  if (/test|spec|e2e/.test(name)) return "Tests";
  if (/client|front|web|ui|app$|apps\//.test(name)) return "Frontend";
  if (/server|api|backend|service/.test(name)) return "Backend / API";
  if (/data|db|database|model|store/.test(name)) return "Data";
  if (/shared|common|lib|util|packages\//.test(name)) return "Shared";
  return "Project";
}

// resolveImport maps a relative import source to a project file path.
function resolveImport(fromFile: string, source: string, paths: Set<string>): string {
  if (!source.startsWith(".")) return "";
  const base = fromFile.split("/").slice(0, -1);
  for (const part of source.split("/")) {
    if (part === "..") base.pop();
    else if (part !== ".") base.push(part);
  }
  const joined = base.join("/");
  const candidates = [
    joined,
    ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue", ".svelte"].map((ext) => joined + ext),
    ...["/index.ts", "/index.tsx", "/index.js", "/index.vue"].map((ext) => joined + ext),
    joined.replace(/\.js$/, ".ts"),
  ];
  return candidates.find((candidate) => paths.has(candidate)) ?? "";
}

// apiCalls lists endpoint paths a file fetches ("/api/todos" style).
function apiCalls(text: string): string[] {
  return [...text.matchAll(/(?:fetch|axios\.\w+|\.get|\.post|\.put|\.patch|\.delete)\s*\(\s*[`"'](\/[^`"']*)/g)]
    .map((match) => match[1].split("?")[0].replace(/\$\{[^}]*\}/g, ":id"));
}

// apiRoutes lists endpoint paths a file serves (app.get("/api/…")).
function apiRoutes(text: string): string[] {
  return [...text.matchAll(/\.(?:get|post|put|patch|delete|use)\s*\(\s*[`"'](\/[^`"']*)/g)]
    .map((match) => match[1].replace(/:[^/]+/g, ":id"));
}

function routeMatches(call: string, route: string): boolean {
  const callParts = call.split("/").filter(Boolean);
  const routeParts = route.split("/").filter(Boolean);
  if (routeParts.length === 0) return false;
  return routeParts.every((part, index) => part === ":id" || part === callParts[index]);
}

interface RawWire { from: string; to: string; label: string; kind: ScopeWire["kind"] }

// fileWires finds import, cross-file call, API and external wires
// between files. Node ids are supplied by the caller's grouping.
function fileWires(files: ScopeFile[], nodeOf: (file: ScopeFile) => string): RawWire[] {
  const paths = new Set(files.map((file) => file.path));
  const wires: RawWire[] = [];
  const routes = files.flatMap((file) => apiRoutes(file.text).map((route) => ({ route, file })));
  for (const file of files) {
    const from = nodeOf(file);
    for (const block of file.blocks) {
      if (block.kind !== "import" || !block.source) continue;
      const target = resolveImport(file.path, block.source, paths);
      if (target) {
        const targetFile = files.find((entry) => entry.path === target);
        if (targetFile) wires.push({ from, to: nodeOf(targetFile), label: `imports ${block.members.join(", ") || block.name}`, kind: "import" });
      } else if (!block.source.startsWith(".")) {
        wires.push({ from, to: `external:${block.source.split("/")[0]}`, label: `uses ${block.source}`, kind: "external" });
      }
    }
    for (const call of apiCalls(file.text)) {
      const served = routes.find((entry) => entry.file.path !== file.path && routeMatches(call, entry.route));
      if (served) wires.push({ from, to: nodeOf(served.file), label: `calls ${call}`, kind: "api" });
    }
  }
  return wires;
}

// aggregate merges raw wires between the same pair, counting repeats.
function aggregate(raw: RawWire[], nodeIds: Set<string>): ScopeWire[] {
  const merged = new Map<string, ScopeWire>();
  for (const wire of raw) {
    if (wire.from === wire.to || !nodeIds.has(wire.from) || !nodeIds.has(wire.to)) continue;
    const key = `${wire.from}->${wire.to}:${wire.kind}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count += 1;
      if (!existing.label.includes(wire.label)) existing.label = `${existing.label} · ${wire.label}`.slice(0, 160);
    } else {
      merged.set(key, { key, from: wire.from, to: wire.to, label: wire.label, kind: wire.kind, count: 1 });
    }
  }
  return [...merged.values()];
}

function placed(nodes: Omit<ScopeNode, "x" | "y">[]): ScopeNode[] {
  return nodes.map((node, index) => ({
    ...node,
    x: 40 + (index % 3) * 380,
    y: 40 + Math.floor(index / 3) * 300,
  }));
}

// buildScopeGraph builds the component, app or architecture graph.
// focus narrows component scope to one app group (drill-down target).
export function buildScopeGraph(scope: Exclude<GraphScope, "block">, files: ScopeFile[], focus = ""): ScopeGraph {
  const code = files.filter((file) => codeFile.test(file.path));
  if (scope === "component") {
    const shown = focus ? code.filter((file) => appGroupOf(file.path) === focus) : code;
    const nodes = placed(shown.map((file) => {
      const classes = file.blocks.filter((block) => block.kind === "class").map((block) => block.name);
      const exported = file.blocks.filter((block) => block.exported).map((block) => block.name);
      return {
        id: `file:${file.path}`,
        label: file.path.split("/").pop() ?? file.path,
        kind: classes.length ? `class ${classes.join(", ")}` : file.path.endsWith(".vue") ? "component" : "module",
        detail: `${file.path} · ${file.blocks.length} blocks${exported.length ? ` · exports ${exported.join(", ")}` : ""}`,
        files: [file.path],
        blockCount: file.blocks.length,
        drillScope: "block" as GraphScope,
        drillFile: file.path,
        focus: "",
      };
    }));
    const ids = new Set(nodes.map((node) => node.id));
    const wires = aggregate(fileWires(shown, (file) => `file:${file.path}`), ids);
    return { nodes, wires };
  }

  const groups = new Map<string, ScopeFile[]>();
  for (const file of code) {
    const group = appGroupOf(file.path);
    groups.set(group, [...(groups.get(group) ?? []), file]);
  }
  if (scope === "app") {
    const nodes = placed([...groups.entries()].map(([group, groupFiles]) => {
      const routes = groupFiles.flatMap((file) => apiRoutes(file.text));
      return {
        id: `app:${group}`,
        label: group,
        kind: routes.length ? "server / API" : /client|front|web|ui/.test(group) ? "frontend app" : "app",
        detail: `${groupFiles.length} files · ${groupFiles.reduce((sum, file) => sum + file.blocks.length, 0)} blocks${routes.length ? ` · serves ${[...new Set(routes)].slice(0, 4).join(", ")}` : ""}`,
        files: groupFiles.map((file) => file.path),
        blockCount: groupFiles.reduce((sum, file) => sum + file.blocks.length, 0),
        drillScope: "component" as GraphScope,
        drillFile: "",
        focus: group,
      };
    }));
    const ids = new Set(nodes.map((node) => node.id));
    const wires = aggregate(fileWires(code, (file) => `app:${appGroupOf(file.path)}`), ids);
    return { nodes, wires };
  }

  // Architecture: categories of apps, plus external packages/services.
  const categories = new Map<string, ScopeFile[]>();
  for (const file of code) {
    const category = categoryOf(appGroupOf(file.path));
    categories.set(category, [...(categories.get(category) ?? []), file]);
  }
  const external = new Set<string>();
  for (const file of code) {
    for (const block of file.blocks) {
      if (block.kind === "import" && block.source && !block.source.startsWith(".")) {
        external.add(block.source.split("/")[0]);
      }
    }
  }
  const nodes = placed([
    ...[...categories.entries()].map(([category, categoryFiles]) => ({
      id: `arch:${category}`,
      label: category,
      kind: "system part",
      detail: `${[...new Set(categoryFiles.map((file) => appGroupOf(file.path)))].join(", ")} · ${categoryFiles.length} files`,
      files: categoryFiles.map((file) => file.path),
      blockCount: categoryFiles.reduce((sum, file) => sum + file.blocks.length, 0),
      drillScope: "app" as GraphScope,
      drillFile: "",
      focus: "",
    })),
    ...(external.size ? [{
      id: "arch:External",
      label: "External packages",
      kind: "outside the project",
      detail: [...external].slice(0, 8).join(", "),
      files: [],
      blockCount: 0,
      drillScope: null,
      drillFile: "",
      focus: "",
    }] : []),
  ]);
  const ids = new Set(nodes.map((node) => node.id));
  const raw = fileWires(code, (file) => `arch:${categoryOf(appGroupOf(file.path))}`)
    .map((wire) => wire.kind === "external" ? { ...wire, to: "arch:External" } : wire);
  return { nodes, wires: aggregate(raw, ids) };
}

const scopeOrder: GraphScope[] = ["block", "component", "app", "architecture"];

// scopeUp returns the scope one level up (zoom out), or null at the top.
export function scopeUp(scope: GraphScope): GraphScope | null {
  const index = scopeOrder.indexOf(scope);
  return index >= 0 && index < scopeOrder.length - 1 ? scopeOrder[index + 1] : null;
}

// scopeDown returns the scope one level down (zoom in), or null at Blocks.
export function scopeDown(scope: GraphScope): GraphScope | null {
  const index = scopeOrder.indexOf(scope);
  return index > 0 ? scopeOrder[index - 1] : null;
}

// scopeNodeHasError reports whether a scope box contains any file
// with a current error, so a failure stays highlighted at every
// scope level (Components, Apps / APIs, Architecture), not only on
// the block that failed.
export function scopeNodeHasError(node: ScopeNode, errorFiles: Iterable<string>): boolean {
  const files = new Set(errorFiles);
  return node.files.some((file) => files.has(file));
}

// scopeNodeEntryPoints lists starting points inside a scope box, so
// Components / Apps / Architecture highlight where a run can begin,
// same as Blocks does for one file.
export function scopeNodeEntryPoints<T extends { file: string }>(node: ScopeNode, entries: T[]): T[] {
  const files = new Set(node.files);
  return entries.filter((entry) => files.has(entry.file));
}

export interface ScopeTrailStep {
  scope: GraphScope;
  focus: string;
  selectedNode: string;
  file: string;
}

// pushScopeTrail records where delve came from (cap 20, no dup top),
// so Back restores scope, focus, selection and open file exactly.
export function pushScopeTrail(trail: ScopeTrailStep[], step: ScopeTrailStep): ScopeTrailStep[] {
  const top = trail[trail.length - 1];
  if (top && top.scope === step.scope && top.focus === step.focus
    && top.selectedNode === step.selectedNode && top.file === step.file) return trail;
  return [...trail, step].slice(-20);
}
