// Client-side runner: executes project JS in the browser, like the Space.
// Module syntax is stripped and every block is collected into one registry,
// so blocks can call each other across files. No server, no dependencies.

import { parseBlocks, type CodeBlock } from "./blocks.ts";
import { chainInputValues } from "./chain.ts";
import { displayValue } from "./displayValue.ts";
import {
  boundedInputs, contractHolds, contractValuesEqual, domainSize,
  formatRuleValidationIssues, generatedInputs as contractInputs, modelResult, parseDomain,
  normalizeRuleLanguage, proofObligation, ruleAppliesToLanguage, ruleLanguageForPath,
  ruleLanguageLabel, ruleValidationErrors, shrinkCounterexample, validateModel,
  validateRuleDefinition,
  type DriftEvidence, type ProofEvidence, type RuleValidationIssue,
} from "./proof.ts";
import { translateCodeBody, type CodeProofSource } from "./codeProof.ts";
import {
  callPathFromBlocks, callPathFromStack, debugContext, makeSnapshot,
  matchingBreakpoints, watchRowsForSnapshots,
  type Breakpoint, type BreakpointHit, type CallPathEntry,
  type DebugPause, type DebugResume, type DebugSnapshot, type WatchPin,
  type WatchValue,
} from "./debugger.ts";
import type { PerformanceCollector } from "./performance.ts";
import {
  buildMockEnvironment,
  collectMockNames,
  mocksUsedBy,
  primitiveFor,
  refInitial,
  type MockSpec,
} from "./mocks.ts";

export type { MockSpec } from "./mocks.ts";
import { domBlockReason } from "./entryPoints.ts";

export interface ProjectFile {
  path: string;
  text: string;
}

export interface RunResult {
  blockName: string;
  file: string;
  ok: boolean;
  input: unknown;
  output: unknown;
  error: string;
  stack: string;
  durationMs: number;
  mocksUsed?: MockSpec[]; // isolated-run mocks this block touched
  unavailable?: string; // pure adapter could not run it: not checked, not broken
  skipped?: string; // not probed (DOM/Node): honest skip, never a failure
}

// PureBlockExecutor runs one TS/Vue block on a batch of adapted JSON
// inputs in the agent container (see src/pureBlocks.ts). Available
// false carries the plain not-checked reason: impure block, imports,
// side effects, or the agent container being down.
export interface PureBlockCallResult {
  ok: boolean;
  output?: unknown;
  error?: string;
}
export interface PureBlockBatchResult {
  available: boolean;
  reason?: string;
  results: PureBlockCallResult[];
}
export type PureBlockExecutor = (
  file: string,
  block: CodeBlock,
  inputs: unknown[],
) => Promise<PureBlockBatchResult>;

export interface TestCase {
  file: string;
  blockName: string;
  description: string;
  input?: unknown;
  expected?: unknown;
  expectedError?: string;
  run?: () => unknown;
}

export interface TestResult {
  test: TestCase;
  ok: boolean;
  error: string;
  stack: string;
  durationMs: number;
}

export type RuleKind =
  | "static-contains" | "static-forbids" | "runtime-no-throw" | "generated-no-throw"
  | "contract-generated" | "contract-bounded" | "contract-proof";

// Rule is one plain-language promise plus how it is checked. Contract
// kinds add pre/post/invariant expressions over input names, result,
// output, and old (the input before the call); domain is JSON naming
// each input's values or range; model is the result expression the
// SMT proof obligation proves the postcondition for.
export interface Rule {
  text: string;
  kind: RuleKind;
  pattern: string;
  enabled?: boolean; // absent means on; off rules are skipped, labelled disabled
  pre?: string;
  post?: string;
  invariant?: string;
  domain?: string;
  model?: string;
  seed?: number;
  cases?: number;
  template?: string;
  language?: string; // optional scope: javascript/typescript/vue/python/go/rust
  savedCounterexamples?: Record<string, unknown>[];
}

export type { ProofEvidence, RuleValidationIssue } from "./proof.ts";
export {
  normalizeRuleLanguage, ruleAppliesToLanguage, ruleLanguageForPath,
  ruleLanguageLabel, ruleLanguages, validateRuleDefinition,
} from "./proof.ts";

// ProofChecker sends one SMT-LIB obligation to a solver (the server's
// Z3 endpoint). Absent or failing means unchecked, never proven.
export type ProofChecker = (obligation: string) => Promise<{
  status: "sat" | "unsat" | "unknown" | "unavailable";
  model?: string;
  detail?: string;
}>;

// RuleLocation is one place a broken rule points at, for the Show
// button under the result and for agents fixing it through
// check_rules. Line is 1-based, column 0-based, snippet is the
// trimmed source line, capped.
export interface RuleLocation {
  file: string;
  line: number;
  column: number;
  snippet: string;
}

export interface RuleResult {
  rule: Rule;
  scope: string; // block name, or "project"
  file?: string;
  ruleIndex?: number;
  ruleKey?: string; // metadata key for block rules, "project" otherwise
  ok: boolean | null; // null = not checked yet
  label: string; // honest check-strength label
  detail: string;
  locations?: RuleLocation[]; // first places found, capped for display
  locationCount?: number; // total places found, when locations is capped
  validationIssues?: RuleValidationIssue[]; // definition errors/warnings, plain fixes included
  evidence?: ProofEvidence;
}

export const ruleLabels: Record<RuleKind, string> = {
  "static-contains": "static check",
  "static-forbids": "static check",
  "runtime-no-throw": "runtime check",
  "generated-no-throw": "generated cases",
  "contract-generated": "generated cases",
  "contract-bounded": "bounded exhaustive",
  "contract-proof": "proof obligation",
};

type Registry = Record<string, unknown>;
type ConsoleSink = (line: string) => void;

const isTestPath = (path: string) => path.includes(".test.");
const isScriptPath = (path: string) => /\.(js|mjs|cjs)$/i.test(path);

// isRuleSourcePath picks code files a project static rule scans.
// Wider than the runnable set: Vue/TS setup code and code outside any
// parsed block still count. Build output, dependencies, editor
// metadata, minified bundles, and secret-shaped files stay out.
export function isRuleSourcePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  if (/(?:^|\/)(?:node_modules|dist|build|coverage|vendor|\.git|\.codecelot)(?:\/|$)/.test(normalized)) return false;
  const name = normalized.split("/").pop() ?? "";
  if (/^\.env(?:\.|$)/i.test(name) || /\.(?:pem|key|p12|pfx)$/i.test(name)) return false;
  if (/\.min\.(?:js|mjs|cjs|css)$/i.test(name)) return false;
  if (/^(?:Dockerfile|Makefile|CMakeLists\.txt)$/.test(name)) return true;
  return /\.(?:js|jsx|ts|tsx|mjs|cjs|vue|svelte|html?|css|scss|sass|less|py|rb|php|go|rs|java|kt|kts|swift|c|h|cpp|hpp|cc|cs|sh|bash|zsh|sql|graphql|gql|gd|astro|prisma|yaml|yml|toml)$/i.test(name);
}

// blankKeepLines replaces text with spaces, keeping newlines, so line
// numbers still match the original file after stripping.
function blankKeepLines(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

// probeRoot is the labelled fake folder browser probing resolves
// paths under. It is not the project folder and holds no real files.
const probeRoot = "/browser-probe";

// stripModuleSyntax removes import/export so files can share one scope.
// Line count is preserved: stack lines map back to the original file.
// import.meta is module-only syntax, so it becomes probeRoot values
// for this file instead of a syntax error in the browser probe.
export function stripModuleSyntax(source: string, filePath = ""): string {
  let text = source;
  const imports = parseBlocks(source).filter((block) => block.kind === "import");
  for (const block of [...imports].reverse()) {
    text = text.slice(0, block.startOffset) + blankKeepLines(text.slice(block.startOffset, block.endOffset)) + text.slice(block.endOffset);
  }
  text = text.replace(/export\s*\{[^}]*\}\s*;?/g, (match) => blankKeepLines(match));
  text = text.replace(/export\s+default\s+[A-Za-z_$][\w$]*\s*;/g, (match) => blankKeepLines(match));
  text = text.replace(/^(\s*)export\s+(default\s+)?/gm, "$1");
  return probeImportMeta(text, filePath);
}

// probeImportMeta swaps module-only import.meta for probeRoot values.
function probeImportMeta(text: string, filePath = ""): string {
  const probeFile = `${probeRoot}/${filePath || "module.js"}`;
  const probeDir = probeFile.slice(0, probeFile.lastIndexOf("/")) || probeRoot;
  const metaValues: Record<string, string> = {
    url: JSON.stringify(`file://${probeFile}`),
    dirname: JSON.stringify(probeDir),
    filename: JSON.stringify(probeFile),
  };
  return text.replace(/\bimport\.meta(?:\.(url|dirname|filename))?\b/g, (_match, name?: string) =>
    name ? metaValues[name] : `({ url: ${metaValues.url}, dirname: ${metaValues.dirname}, filename: ${metaValues.filename}, env: {} })`);
}

// scriptFiles picks runnable files in dependency load order: a file's
// relative imports evaluate before it, like real ESM. Without this,
// main.js top-level code ran before store.js defined its class and
// died with a false "cannot access TodoStore before initialization".
function scriptFiles(files: ProjectFile[]): ProjectFile[] {
  const scripts = files.filter((file) => isScriptPath(file.path) && !isTestPath(file.path));
  const byPath = new Map(scripts.map((file) => [file.path, file]));
  const resolveImport = (from: string, specifier: string): ProjectFile | undefined => {
    if (!specifier.startsWith(".")) return undefined;
    const parts = from.split("/").slice(0, -1);
    for (const part of specifier.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    const base = parts.join("/");
    for (const candidate of [base, `${base}.js`, `${base}.ts`, `${base}.mjs`, `${base}/index.js`, `${base}/index.ts`]) {
      const hit = byPath.get(candidate);
      if (hit) return hit;
    }
    return undefined;
  };
  const ordered: ProjectFile[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (file: ProjectFile) => {
    if (state.has(file.path)) return;
    state.set(file.path, "visiting");
    for (const match of file.text.matchAll(/(?:from\s+|import\s+)["'](\.[^"']+)["']/g)) {
      const dependency = resolveImport(file.path, match[1]);
      if (dependency && dependency.path !== file.path) visit(dependency);
    }
    state.set(file.path, "done");
    ordered.push(file);
  };
  for (const file of scripts) visit(file);
  return ordered;
}

// Browser probe bindings for imports the shared scope cannot provide:
// Node builtins and packages. stripModuleSyntax blanks every import,
// so without these a Node server file dies at its first top-level use
// ("resolve is not defined") and no block in the project can run.
// path/url-style pure string math is implemented for real under
// probeRoot. File, server, and package calls are never faked: wiring
// them up at load time is inert (no server starts), and calling one
// from a probed block throws a plain not-probed error.
const nodeBuiltinNames = new Set([
  "assert", "buffer", "child_process", "cluster", "crypto", "dgram",
  "dns", "events", "fs", "http", "https", "module", "net", "os",
  "path", "perf_hooks", "process", "querystring", "readline", "stream",
  "string_decoder", "timers", "tls", "tty", "url", "util", "vm",
  "worker_threads", "zlib",
]);

// probeLoading is true only while top-level code evaluates, so inert
// wiring stubs can tell load-time setup from a probed block call.
let probeLoading = false;

function notProbedError(label: string): Error {
  return new Error(
    `${label} is not probed in the browser: no file, server, or package call was made. `
    + "Pure blocks still run here; run the app for real server state (live events).",
  );
}

function isRelativeSource(source: string): boolean {
  return source.startsWith("./") || source.startsWith("../") || source.startsWith("/");
}

function nodeBaseName(source: string): string {
  return source.replace(/^node:/, "").split("/")[0];
}

function isNodeSource(source: string): boolean {
  return source.startsWith("node:") || nodeBuiltinNames.has(nodeBaseName(source));
}

// notProbedMark tags inert stubs so callBlock shows them as labelled
// values instead of calling them like real function blocks.
const notProbedMark = Symbol.for("codecelot.notProbed");

// inertStub is a callable placeholder for load-time wiring such as
// express() or app.use(...). Calling it from a probed block throws.
function inertStub(label: string): unknown {
  const target = function inert() {};
  return new Proxy(target, {
    get(_target, property) {
      if (property === notProbedMark) return label;
      if (property === "then" || typeof property === "symbol") return undefined;
      if (typeof property === "string" && property.startsWith("__codecelot")) return undefined;
      if (property === "name") return "notProbed";
      if (property === "length") return 0;
      if (property === "toString" || property === "valueOf") return () => `[not probed: ${label}]`;
      return inertStub(`${label}.${String(property)}`);
    },
    apply() {
      if (probeLoading) return inertStub(label);
      throw notProbedError(label);
    },
    construct() {
      if (probeLoading) return inertStub(label) as object;
      throw notProbedError(label);
    },
  });
}

// throwingModule stands in for a Node module with no browser meaning
// (fs, child_process, ...): every member call throws, naming itself.
function throwingModule(source: string): unknown {
  const moduleObject: unknown = new Proxy({}, {
    get(_target, property) {
      if (typeof property === "symbol" || property === "then") return undefined;
      if (property.startsWith("__codecelot")) return undefined;
      if (property === "default") return moduleObject;
      if (property === "promises") return throwingModule(`${source}/promises`);
      if (property === "constants") return {};
      return () => { throw notProbedError(`${source} ${String(property)}`); };
    },
  });
  return moduleObject;
}

// withNotProbedFallback wraps real pure helpers so an unimplemented
// member throws the plain error instead of "is not a function".
function withNotProbedFallback(source: string, values: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(values, {
    get(target, property) {
      if (typeof property === "symbol" || property === "then") return undefined;
      if (property.startsWith("__codecelot")) return undefined;
      if (property === "default") return target;
      if (property in target) return target[property as string];
      return () => { throw notProbedError(`${source} ${String(property)}`); };
    },
  });
}

// normalizePath collapses "." and ".." segments, posix style.
function normalizePath(path: string): string {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
    } else parts.push(part);
  }
  const joined = parts.join("/");
  if (absolute) return `/${joined}`;
  return joined || ".";
}

function joinPath(...segments: string[]): string {
  const present = segments.filter((segment) => segment !== "");
  return present.length ? normalizePath(present.join("/")) : ".";
}

// resolvePath is real path math; a relative result anchors at
// probeRoot instead of a working folder the browser does not have.
function resolvePath(...segments: string[]): string {
  let resolved = "";
  for (const segment of [...segments].reverse()) {
    if (!segment) continue;
    resolved = resolved ? `${segment}/${resolved}` : segment;
    if (segment.startsWith("/")) break;
  }
  if (!resolved.startsWith("/")) resolved = `${probeRoot}/${resolved}`;
  return normalizePath(resolved);
}

function dirnamePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  if (slash < 0) return ".";
  return slash === 0 ? "/" : trimmed.slice(0, slash);
}

function basenamePath(path: string, suffix = ""): string {
  const base = path.replace(/\/+$/, "").split("/").pop() ?? "";
  return suffix && base.endsWith(suffix) ? base.slice(0, -suffix.length) : base;
}

function extnamePath(path: string): string {
  const base = basenamePath(path);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot) : "";
}

function relativePath(from: string, to: string): string {
  const fromParts = resolvePath(from).split("/").filter(Boolean);
  const toParts = resolvePath(to).split("/").filter(Boolean);
  let shared = 0;
  while (shared < fromParts.length && shared < toParts.length
    && fromParts[shared] === toParts[shared]) shared += 1;
  const parts = [...Array(fromParts.length - shared).fill(".."), ...toParts.slice(shared)];
  return parts.join("/") || ".";
}

// probePathModule is the real node:path subset, posix style.
function probePathModule(): Record<string, unknown> {
  const values: Record<string, unknown> = {
    sep: "/", delimiter: ":",
    normalize: normalizePath,
    join: joinPath,
    resolve: resolvePath,
    dirname: dirnamePath,
    basename: basenamePath,
    extname: extnamePath,
    isAbsolute: (path: string) => path.startsWith("/"),
    relative: relativePath,
    parse: (path: string) => ({
      root: path.startsWith("/") ? "/" : "",
      dir: dirnamePath(path),
      base: basenamePath(path),
      ext: extnamePath(path),
      name: basenamePath(path, extnamePath(path)),
    }),
    format: (parts: { dir?: string; root?: string; base?: string; name?: string; ext?: string }) =>
      joinPath(parts.dir || parts.root || "", parts.base || `${parts.name ?? ""}${parts.ext ?? ""}`),
  };
  values.posix = values;
  values.win32 = values;
  return withNotProbedFallback("node:path", values);
}

// probeUrlModule is the real node:url subset over the URL global.
function probeUrlModule(): Record<string, unknown> {
  return withNotProbedFallback("node:url", {
    URL, URLSearchParams,
    fileURLToPath: (value: string | URL) => {
      const url = typeof value === "string" ? new URL(value) : value;
      return decodeURIComponent(url.pathname);
    },
    pathToFileURL: (path: string) => new URL(`file://${resolvePath(path)}`),
  });
}

// probeServer is the inert object createServer returns at load time:
// listen records nothing and never calls its callback, so no block
// can believe a server started in the browser.
function probeServer(): Record<string, unknown> {
  const server: Record<string, unknown> = {
    listening: false,
    listen: () => server,
    close: (callback?: () => void) => { callback?.(); return server; },
    on: () => server, once: () => server, off: () => server,
    address: () => null,
  };
  return server;
}

// probeHttpModule allows load-time createServer wiring only; a probed
// block asking for a server or a request gets the plain error.
function probeHttpModule(source: string): Record<string, unknown> {
  return withNotProbedFallback(source, {
    createServer: () => {
      if (probeLoading) return probeServer();
      throw notProbedError(`${source} createServer`);
    },
  });
}

// ProbeEventEmitter is a small real emitter for classes extending it.
class ProbeEventEmitter {
  private listeners = new Map<string, ((...args: unknown[]) => void)[]>();

  on(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  once(event: string, listener: (...args: unknown[]) => void): this {
    const wrapped = (...args: unknown[]) => { this.off(event, wrapped); listener(...args); };
    return this.on(event, wrapped);
  }

  off(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, (this.listeners.get(event) ?? []).filter((entry) => entry !== listener));
    return this;
  }

  emit(event: string, ...args: unknown[]): boolean {
    const listeners = this.listeners.get(event) ?? [];
    for (const listener of listeners) listener(...args);
    return listeners.length > 0;
  }
}

// probeBufferFrom covers the Buffer.from shapes server handlers use,
// returning real bytes with a working toString.
function probeBufferFrom(value: string | number[] | Uint8Array, encoding = "utf8"): Uint8Array {
  let bytes: Uint8Array;
  if (typeof value === "string") {
    if (encoding === "base64") bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
    else if (encoding === "hex") {
      bytes = Uint8Array.from(value.match(/../g) ?? [], (pair) => parseInt(pair, 16));
    } else bytes = new TextEncoder().encode(value);
  } else bytes = Uint8Array.from(value as Iterable<number>);
  Object.defineProperty(bytes, "toString", {
    value: (outputEncoding = "utf8") => {
      if (outputEncoding === "base64") return btoa(String.fromCharCode(...bytes));
      if (outputEncoding === "hex") return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      return new TextDecoder().decode(bytes);
    },
  });
  return bytes;
}

// probeProcess is the shared process stand-in: empty env, probe cwd,
// and an exit that throws instead of pretending the process ended.
const probeProcess: Record<string, unknown> = {
  env: {}, argv: [], platform: "browser-probe", version: "", versions: {},
  cwd: () => probeRoot,
  exit: () => { throw notProbedError("process.exit"); },
  on: () => probeProcess, once: () => probeProcess, off: () => probeProcess,
  stdout: { write: () => { if (!probeLoading) throw notProbedError("process.stdout.write"); return true; } },
  stderr: { write: () => { if (!probeLoading) throw notProbedError("process.stderr.write"); return true; } },
};

// realModuleValues returns the implemented subset for one Node source,
// or null when the whole module is not probed in the browser.
function realModuleValues(source: string): Record<string, unknown> | null {
  const base = nodeBaseName(source);
  if (base === "path") return probePathModule();
  if (base === "url") return probeUrlModule();
  if (base === "http" || base === "https" || base === "net") return probeHttpModule(source);
  if (base === "events") {
    return withNotProbedFallback(source, { EventEmitter: ProbeEventEmitter, default: ProbeEventEmitter });
  }
  if (base === "buffer") {
    return withNotProbedFallback(source, {
      Buffer: {
        from: probeBufferFrom,
        alloc: (size: number, fill = 0) => probeBufferFrom(new Uint8Array(size).fill(fill)),
        concat: (list: Uint8Array[]) => probeBufferFrom(list.flatMap((entry) => [...entry])),
        byteLength: (value: string) => new TextEncoder().encode(value).length,
        isBuffer: (value: unknown) => value instanceof Uint8Array,
      },
      Blob,
    });
  }
  if (base === "crypto") {
    return withNotProbedFallback(source, {
      randomUUID: () => globalThis.crypto.randomUUID(),
      getRandomValues: (array: Uint8Array) => globalThis.crypto.getRandomValues(array),
    });
  }
  if (base === "os") {
    return withNotProbedFallback(source, {
      platform: () => "browser-probe", arch: () => "browser-probe",
      hostname: () => "browser-probe", tmpdir: () => probeRoot,
      homedir: () => probeRoot, cpus: () => [], EOL: "\n",
    });
  }
  if (base === "querystring") {
    return withNotProbedFallback(source, {
      parse: (text: string) => Object.fromEntries(new URLSearchParams(text)),
      stringify: (values: Record<string, string>) => new URLSearchParams(values).toString(),
    });
  }
  if (base === "timers") {
    return withNotProbedFallback(source, {
      setTimeout, clearTimeout, setInterval, clearInterval,
      setImmediate: (callback: () => void) => setTimeout(callback, 0),
      clearImmediate: clearTimeout,
    });
  }
  if (base === "process") return probeProcess;
  if (base === "module") {
    return withNotProbedFallback(source, { createRequire: () => probeRequire });
  }
  return null;
}

const probeModuleCache = new Map<string, unknown>();

// probeModuleValue is the whole-module value for a default/namespace
// import or a require() of an external source.
function probeModuleValue(source: string): unknown {
  if (!probeModuleCache.has(source)) {
    const real = isNodeSource(source) ? realModuleValues(source) : null;
    probeModuleCache.set(
      source,
      real ?? (isNodeSource(source) ? throwingModule(source) : inertStub(source)),
    );
  }
  return probeModuleCache.get(source);
}

// probeRequire serves require() in probed code: external sources get
// probe values, relative ones keep the old empty object (their blocks
// are already in the shared scope by name).
function probeRequire(source: string): unknown {
  return isRelativeSource(source) ? {} : probeModuleValue(source);
}

export interface ProbeBinding {
  name: string;
  source: string;
  value: unknown;
  real: boolean; // true when the value really computes (path math, ...)
}

// externalSources lists one file's non-relative import/require sources.
function externalSources(file: ProjectFile): string[] {
  const sources: string[] = [];
  const add = (source: string) => {
    if (source && !isRelativeSource(source) && !sources.includes(source)) sources.push(source);
  };
  for (const block of parseBlocks(file.text, file.path)) {
    if (block.kind === "import") add(block.source);
  }
  for (const match of file.text.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) add(match[1]);
  return sources;
}

// browserProbeNotes is the honest one-line label per Node/package
// file, so a silent graph never reads as "nothing changed".
export function browserProbeNotes(files: ProjectFile[]): string[] {
  const notes: string[] = [];
  for (const file of files) {
    const sources = externalSources(file);
    if (!sources.length) continue;
    notes.push(
      `Browser probe: ${file.path} imports ${sources.join(", ")} — pure blocks run here, `
      + `path/url math is real under ${probeRoot}, and file/server/package calls are not probed `
      + "(no server was started). Run the app for real server state (live events).",
    );
  }
  return notes;
}

const probeNotesShown = new Set<string>();

// sinkProbeNotes shows each file version's probe note once, however
// often the registry reloads, so the Console tab is not spammed.
function sinkProbeNotes(files: ProjectFile[], sink: ConsoleSink): void {
  for (const file of files) {
    const sources = externalSources(file);
    if (!sources.length) continue;
    let hash = 0;
    for (const char of file.text) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    const key = `${file.path}\n${sources.join(",")}\n${hash}`;
    if (probeNotesShown.has(key)) continue;
    probeNotesShown.add(key);
    sink(browserProbeNotes([file])[0]);
  }
}

// declaredTopNames lists names the files themselves declare, so a
// probe binding never collides with a real declaration in scope.
function declaredTopNames(files: ProjectFile[]): Set<string> {
  const names = new Set<string>([
    "console", "__codecelotWrap", "require", "module", "exports",
    "process", "__dirname", "__filename",
  ]);
  for (const file of files) {
    for (const name of blockNames(file.text)) names.add(name);
    for (const match of file.text.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) {
      names.add(match[1]);
    }
    for (const match of file.text.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s*\{([^}]*)\}/g)) {
      for (const part of match[1].split(",")) {
        const local = part.trim().split(":").pop()?.trim().split("=")[0].trim();
        if (local && /^[A-Za-z_$][\w$]*$/.test(local)) names.add(local);
      }
    }
  }
  return names;
}

// importBindings reads one import statement into local-name bindings.
function importBindings(block: CodeBlock): ProbeBinding[] {
  const source = block.source;
  if (!source || isRelativeSource(source)) return [];
  const bindings: ProbeBinding[] = [];
  const real = isNodeSource(source) ? realModuleValues(source) : null;
  // Server modules only wire up at load; they never really compute.
  const wiringOnly = ["http", "https", "net"].includes(nodeBaseName(source));
  const memberValue = (original: string): { value: unknown; real: boolean } => {
    if (real && original in real) return { value: real[original], real: !wiringOnly };
    if (isNodeSource(source)) {
      const moduleObject = probeModuleValue(source) as Record<string, unknown>;
      return { value: moduleObject[original], real: false };
    }
    return { value: inertStub(`${source} ${original}`), real: false };
  };
  const named = block.code.match(/\{([^}]*)\}/);
  if (named) {
    for (const part of named[1].split(",")) {
      const pieces = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/);
      const original = pieces[0]?.trim();
      const local = (pieces[1] ?? pieces[0])?.trim();
      if (original && local && /^[A-Za-z_$][\w$]*$/.test(local)) {
        bindings.push({ name: local, source, ...memberValue(original) });
      }
    }
  }
  const namespace = block.code.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespace) {
    bindings.push({ name: namespace[1], source, value: probeModuleValue(source), real: Boolean(real) && !wiringOnly });
  }
  const defaultName = block.code.match(/^import\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s*(?:,|from)/);
  if (defaultName) {
    bindings.push({ name: defaultName[1], source, value: probeModuleValue(source), real: Boolean(real) && !wiringOnly });
  }
  return bindings;
}

// probeBindings collects every external import binding across files.
// A name a file declares itself, or an earlier binding, wins.
export function probeBindings(files: ProjectFile[]): ProbeBinding[] {
  const declared = declaredTopNames(files);
  const bindings: ProbeBinding[] = [];
  for (const file of files) {
    for (const block of parseBlocks(file.text, file.path)) {
      if (block.kind !== "import") continue;
      for (const binding of importBindings(block)) {
        if (declared.has(binding.name)) continue;
        if (bindings.some((entry) => entry.name === binding.name)) continue;
        bindings.push(binding);
      }
    }
  }
  return bindings;
}

// duplicateBlocks lists block names declared more than once across files.
// The registry keeps the later one; callers warn instead of staying silent.
export function duplicateBlocks(files: ProjectFile[]): { name: string; files: string[]; winner: string }[] {
  const seen = new Map<string, string[]>();
  for (const file of scriptFiles(files)) {
    for (const name of blockNames(file.text)) {
      seen.set(name, [...(seen.get(name) ?? []), file.path]);
    }
  }
  return [...seen.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([name, paths]) => ({ name, files: paths, winner: paths[paths.length - 1] }));
}

// registryBody is the exact text loadRegistry evaluates: a header comment
// line per file, then the stripped file. locateInStack mirrors this layout.
function registryBody(files: ProjectFile[], collector?: PerformanceCollector): string {
  const scripts = scriptFiles(files);
  if (!collector) {
    return scripts.map((file) => `// ${file.path}\n${stripModuleSyntax(file.text, file.path)}`).join("\n");
  }
  // Measured body: function declarations are renamed and rebound to a
  // counting wrapper on the first header line, so hoisting and early
  // top-level calls still work and line numbers do not move. Const
  // arrows/functions and classes get their wrapper right after the
  // declaration, on the same line. Duplicate names are left alone:
  // the registry value is wrapped instead (top-level calls only).
  const nameCounts = new Map<string, number>();
  for (const file of scripts) {
    for (const name of blockNames(file.text)) {
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
  }
  const hoistedWrappers: string[] = [];
  const parts = scripts.map((file) => {
    let text = file.text;
    const edits: { start: number; end: number; replacement: string }[] = [];
    for (const block of parseBlocks(file.text)) {
      if (block.kind !== "function" && block.kind !== "class") continue;
      if ((nameCounts.get(block.name) ?? 0) > 1) continue;
      const renamed = `__codecelotPerf_${block.name}`;
      if (file.text.includes(renamed)) continue;
      const code = block.code;
      const key = JSON.stringify(`${file.path}::${block.name}`);
      const functionMatch = code.match(/^(export\s+)?(async\s+)?function\s+([A-Za-z_$][\w$]*)/);
      const classMatch = code.match(/^(export\s+)?(default\s+)?class\s+([A-Za-z_$][\w$]*)/);
      const constMatch = code.match(/^(export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(async\s+)?(function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/);
      if (functionMatch && functionMatch[3] === block.name) {
        const nameStart = block.startOffset + code.indexOf(block.name, functionMatch[0].length - block.name.length);
        edits.push({ start: nameStart, end: nameStart + block.name.length, replacement: renamed });
        hoistedWrappers.push(`const ${block.name} = __codecelotWrap(${key}, ${renamed});`);
      } else if (classMatch && classMatch[3] === block.name) {
        const nameStart = block.startOffset + code.indexOf(block.name, classMatch[0].length - block.name.length);
        edits.push({ start: nameStart, end: nameStart + block.name.length, replacement: renamed });
        edits.push({
          start: block.endOffset, end: block.endOffset,
          replacement: `;const ${block.name} = __codecelotWrap(${key}, ${renamed});`,
        });
      } else if (constMatch && constMatch[2] === block.name) {
        const nameStart = block.startOffset + code.indexOf(block.name, constMatch[0].indexOf(block.name));
        edits.push({ start: nameStart, end: nameStart + block.name.length, replacement: renamed });
        edits.push({
          start: block.endOffset, end: block.endOffset,
          replacement: `;const ${block.name} = __codecelotWrap(${key}, ${renamed});`,
        });
      }
    }
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      text = text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
    }
    return `// ${file.path}\n${stripModuleSyntax(text, file.path)}`;
  });
  if (hoistedWrappers.length && parts.length) {
    // Same first line, so locateInStack line mapping stays exact.
    parts[0] = `${hoistedWrappers.join(" ")} ${parts[0]}`;
  }
  return parts.join("\n");
}

// instrumentedKeys names blocks registryBody already wrapped in source,
// so loadRegistry does not wrap their registry values a second time.
function instrumentedKeys(files: ProjectFile[]): Set<string> {
  const scripts = scriptFiles(files);
  const nameCounts = new Map<string, number>();
  for (const file of scripts) {
    for (const name of blockNames(file.text)) {
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
  }
  const keys = new Set<string>();
  for (const file of scripts) {
    for (const block of parseBlocks(file.text)) {
      if (block.kind !== "function" && block.kind !== "class") continue;
      if ((nameCounts.get(block.name) ?? 0) > 1) continue;
      if (file.text.includes(`__codecelotPerf_${block.name}`)) continue;
      if (/^(export\s+)?(async\s+)?function\s+/.test(block.code)
        || /^(export\s+)?(default\s+)?class\s+/.test(block.code)
        || /^(export\s+)?const\s+[A-Za-z_$][\w$]*\s*=\s*(async\s+)?(function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(block.code)) {
        keys.add(block.name);
      }
    }
  }
  return keys;
}

// locateInStack maps the first generated-code frame of a stack trace back
// to a project file and 1-based line. V8 reports <anonymous>:line:col where
// line counts the Function wrapper and the "use strict" line, so body line
// = reported - 3. Returns null when nothing maps (other engines, no frame).
export function locateInStack(stack: string, files: ProjectFile[]): { file: string; line: number } | null {
  const match = stack.match(/<anonymous>:(\d+):\d+/);
  if (!match) return null;
  let bodyLine = Number(match[1]) - 3; // 1-based line inside registryBody
  if (bodyLine < 1) return null;
  for (const file of scriptFiles(files)) {
    const fileLines = file.text.split("\n").length;
    if (bodyLine === 1) return { file: file.path, line: 1 }; // header line
    if (bodyLine <= fileLines + 1) return { file: file.path, line: bodyLine - 1 };
    bodyLine -= fileLines + 1;
  }
  return null;
}

// blockNames lists runnable block names declared in one file.
function blockNames(source: string): string[] {
  return parseBlocks(source)
    .filter((block) => block.kind !== "import")
    .map((block) => block.name);
}

// makeConsole forwards captured console calls to the Console tab.
function makeConsole(sink: ConsoleSink) {
  const format = (values: unknown[]) =>
    values.map((value) => displayValue(value)).join(" ");
  return {
    log: (...values: unknown[]) => sink(format(values)),
    info: (...values: unknown[]) => sink(format(values)),
    warn: (...values: unknown[]) => sink(`warn: ${format(values)}`),
    error: (...values: unknown[]) => sink(`error: ${format(values)}`),
  };
}

// safeJson stringifies a value for display, never throwing.
export function safeJson(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

// compiles reports whether stripped source parses on its own.
function compiles(source: string): boolean {
  try {
    new Function("console", `"use strict";\n${source}`);
    return true;
  } catch {
    return false;
  }
}

// locateSyntaxError finds file + line for a load-time syntax error.
// V8 gives no frame, so: compile each file alone to find the bad one,
// then blank one line at a time — the line whose removal lets the file
// parse (or changes the error) is the culprit. Capped for big files.
export function locateSyntaxError(files: ProjectFile[]): { file: string; line: number } | null {
  for (const file of scriptFiles(files)) {
    const stripped = stripModuleSyntax(file.text);
    if (compiles(stripped)) continue;
    const lines = stripped.split("\n");
    if (lines.length > 2000) return { file: file.path, line: 1 };
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].trim()) continue;
      const trial = [...lines];
      trial[index] = "";
      if (compiles(trial.join("\n"))) return { file: file.path, line: index + 1 };
    }
    // No single line fixes it (unclosed brace, duplicate name): point at
    // the first line that does not compile as a growing prefix is too
    // noisy, so report the file start honestly.
    return { file: file.path, line: 1 };
  }
  return null;
}

// locateDuplicateDeclaration finds the second declaration of a name the
// engine refused to redeclare across files.
export function locateDuplicateDeclaration(files: ProjectFile[], message: string): { file: string; line: number } | null {
  const name = message.match(/Identifier '([A-Za-z_$][\w$]*)'/)?.[1];
  if (!name) return null;
  let seen = false;
  for (const file of scriptFiles(files)) {
    const lines = file.text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (new RegExp(`^(?:export\\s+)?(?:const|let|var|function|class)\\s+${name}\\b`).test(lines[index].trim())) {
        if (seen) return { file: file.path, line: index + 1 };
        seen = true;
      }
    }
  }
  return null;
}

// loadRegistry evaluates every non-test script file into one block registry.
// Later files win on duplicate names. Throws with the failing file named.
export function loadRegistry(
  files: ProjectFile[],
  sink: ConsoleSink,
  collector?: PerformanceCollector,
): Registry {
  const scripts = scriptFiles(files);
  const names = [...new Set(scripts.flatMap((file) => blockNames(file.text)))];
  const returns = names.map((name) => `${JSON.stringify(name)}: typeof ${name} !== "undefined" ? ${name} : undefined`);
  // External imports (node:path, express, ...) bind to probe values,
  // so top-level server code loads instead of dying on its first use.
  const bindings = probeBindings(scripts);
  sinkProbeNotes(scripts, sink);
  try {
    const factory = new Function(
      "console", "__codecelotWrap", "require", "module", "exports", "process", "__dirname", "__filename",
      ...bindings.map((binding) => binding.name),
      `"use strict";\n${registryBody(files, collector)}\nreturn { ${returns.join(", ")} };`,
    );
    probeLoading = true;
    let registry: Registry;
    try {
      registry = factory(
        makeConsole(sink),
        (key: string, entry: unknown) => collector ? collector.wrap(key, entry) : entry,
        probeRequire, { exports: {} }, {}, probeProcess, probeRoot, `${probeRoot}/module.js`,
        ...bindings.map((binding) => binding.value),
      ) as Registry;
    } finally {
      probeLoading = false;
    }
    if (collector) {
      // Blocks the source transform could not wrap (duplicate names,
      // let/var functions) still count their top-level calls.
      const wrapped = instrumentedKeys(files);
      for (const file of scripts) {
        for (const block of parseBlocks(file.text)) {
          if (block.kind !== "function" && block.kind !== "class") continue;
          if (wrapped.has(block.name)) continue;
          if (typeof registry[block.name] === "function") {
            registry[block.name] = collector.wrap(`${file.path}::${block.name}`, registry[block.name]);
          }
        }
      }
    }
    return registry;
  } catch (error) {
    // Name the file and line for load-time failures (syntax, duplicate
    // const across files) instead of leaking generated-code positions.
    const parts = errorParts(error);
    const located = locateInStack(parts.stack, files) ?? locateSyntaxError(files) ?? locateDuplicateDeclaration(files, parts.message);
    if (located) throw new Error(`${located.file} line ${located.line}: ${parts.message}`);
    throw error;
  }
}


// stripGenericCalls removes type arguments from calls: inject<...>(...),
// ref<Post[]>(...), api.get<Post>(...). The angle scan honours nested
// generics and function types (=> contains a > that must not close it).
// Only type-looking contents strip, so a comparison like a < b > (c)
// passes through untouched.
function stripGenericCalls(code: string): string {
  let result = "";
  let index = 0;
  const callPattern = /[A-Za-z_$][\w$]*\s*</y;
  while (index < code.length) {
    callPattern.lastIndex = index;
    const match = callPattern.exec(code);
    if (!match) {
      result += code[index];
      index += 1;
      continue;
    }
    const openIndex = index + match[0].length - 1;
    let depth = 0;
    let cursor = openIndex;
    while (cursor < code.length) {
      const pair = code.slice(cursor, cursor + 2);
      if (pair === "=>") { cursor += 2; continue; }
      if (code[cursor] === "<") depth += 1;
      if (code[cursor] === ">") {
        depth -= 1;
        if (depth === 0) break;
      }
      cursor += 1;
    }
    const generic = code.slice(openIndex + 1, cursor);
    const after = code.slice(cursor + 1).match(/^\s*\(/);
    const callee = match[0].replace(/\s*<$/, "");
    const knownGeneric = /^(?:ref|reactive|computed|shallowRef|inject|provide|defineProps|defineEmits|defineModel|withDefaults)$/.test(callee);
    const typeLooking = knownGeneric
      || /=>|:|\?|\||\[\]|,|\b(?:string|number|boolean|void|unknown|never|any|object)\b/.test(generic)
      || /^[A-Z]/.test(generic.trim());
    if (cursor < code.length && after && typeLooking) {
      result += match[0].slice(0, match[0].lastIndexOf("<")).trimEnd();
      index = cursor + 1;
    } else {
      result += code[index];
      index += 1;
    }
  }
  return result;
}

// stripTypes removes the TypeScript syntax isolated Vue/TS blocks carry:
// as-casts, parameter/variable/return annotations, generic call arguments.
// Heuristic, like the parser; plain JS passes through unchanged.
export function stripTypes(code: string): string {
  let text = code;
  text = text.replace(/\s+as\s+[A-Za-z_$][\w$]*(?:<[^>]*>)?(?:\[\])?/g, "");
  text = stripGenericCalls(text);
  text = text.replace(/\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*[^=;]+=/g, "$1 $2 =");
  text = text.replace(/\)\s*:\s*[A-Za-z_$][\w$<>\[\]| ]*\s*(\{|=>)/g, ") $1");
  text = text.replace(/\(([^()]*)\)(\s*(?:\{|=>))/g, (whole, params: string, tail: string) => {
    if (!params.includes(":")) return whole;
    const cleaned = params.split(",").map((part) => {
      const trimmed = part.trim();
      const match = trimmed.match(/^(\.\.\.)?([A-Za-z_$][\w$]*)\??\s*(?::[^=]+)?(=.*)?$/);
      return match ? `${match[1] ?? ""}${match[2]}${match[3] ?? ""}` : trimmed;
    }).join(", ");
    return `(${cleaned})${tail}`;
  });
  text = text.replace(/([A-Za-z_$][\w$]*|\])!\./g, "$1.");
  return text;
}

// blockExpression turns one block's declaration into an expression the
// isolated runner can evaluate with mock values in scope.
function blockExpression(block: CodeBlock): string {
  const code = stripTypes(block.code.trim().replace(/^export\s+(default\s+)?/, ""));
  if (block.kind === "function") {
    const declaration = code.match(/^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*([\s\S]+)$/);
    if (declaration) return declaration[1].replace(/;\s*$/, "");
    const method = code.match(/^(async\s+)?[A-Za-z_$][\w$]*\s*(\([\s\S]*)$/);
    if (method && !/^(?:async\s+)?function\b/.test(code)) {
      return `${method[1] ?? ""}function ${block.name}${method[2]}`;
    }
    return code.replace(/;\s*$/, "");
  }
  if (block.kind === "data") {
    const declaration = code.match(/^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*([\s\S]+)$/);
    if (declaration) return declaration[1].replace(/;\s*$/, "");
    const entry = code.match(/^[A-Za-z_$][\w$]*\s*:\s*([\s\S]+)$/);
    if (entry) return entry[1].replace(/,\s*$/, "");
    if (/^defineProps\b/.test(code)) return "defineProps()";
    if (/^defineEmits\b/.test(code)) return "defineEmits()";
    return code.replace(/;\s*$/, "");
  }
  return code.replace(/;\s*$/, "");
}

// isComponentBlock spots the synthetic Vue component block: its code is
// the whole script, so it resolves to a value, never evaluates as code.
function isComponentBlock(block: CodeBlock, fileBlocks: CodeBlock[]): boolean {
  return block.kind === "data"
    && block.members.some((member) => fileBlocks.some((entry) => entry !== block && entry.name === member))
    && (/\bimport\b/.test(block.code) || block.outputs.includes("render"));
}

export interface PreviewRegistry {
  registry: Registry;
  specs: MockSpec[];
}

// inertElementStub absorbs DOM writes (textContent, classList,
// appendChild, listeners) for an element only the running page has.
// It invents no data: reads come back empty, and the owning block is
// labelled not probed wherever results are shown.
function inertElementStub(name: string): Record<string, unknown> {
  const stub: Record<string, unknown> = {
    __codecelotDomStub: name,
    textContent: "", innerHTML: "", value: "", hidden: false,
    dataset: {}, style: {},
    classList: { add: () => undefined, remove: () => undefined, toggle: () => false, contains: () => false },
    appendChild: (child: unknown) => child,
    append: () => undefined,
    remove: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setAttribute: () => undefined,
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: () => undefined,
    select: () => undefined,
    click: () => undefined,
  };
  return stub;
}

// loadPreviewRegistry builds the isolated-run registry for Debugger: real
// JS blocks from loadRegistry when they load, overlaid with the open
// file's blocks evaluated against generated mocks. That is what lets a
// Vue component (Feed) and its script-setup functions (loadFeed) run
// without the project running: imports become api/store/router stubs,
// sibling refs keep shared { value } state, and every mock is described
// in specs for the Debugger step log. Overrides replace mock values by
// name; realResponse makes api mocks return a captured live response;
// realBlockValues replaces a block's value with captured real data.
export function loadPreviewRegistry(
  files: ProjectFile[],
  filePath: string,
  fileBlocks: CodeBlock[],
  focusBlocks: CodeBlock[],
  options: {
    overrides?: Record<string, unknown>;
    realResponse?: unknown;
    realResponses?: Record<string, unknown>;
    realBlockValues?: Record<string, unknown>;
    collector?: PerformanceCollector;
  },
  sink: ConsoleSink,
): PreviewRegistry {
  let registry: Registry = {};
  try {
    registry = loadRegistry(files, sink, options.collector);
  } catch {
    registry = {}; // isolated blocks below still run; graph run reports load errors
  }
  const file = files.find((entry) => entry.path === filePath);
  const usageCode = file?.text ?? fileBlocks.map((block) => block.code).join("\n");
  const component = fileBlocks.find((block) => isComponentBlock(block, fileBlocks));
  const props = component?.inputs ?? [];
  const names = collectMockNames(focusBlocks.length ? focusBlocks : fileBlocks, fileBlocks);
  const environment = buildMockEnvironment(names, usageCode, {
    overrides: options.overrides,
    realResponse: options.realResponse,
    realResponses: options.realResponses,
    props,
  });
  const env: Record<string, unknown> = { ...environment.values };
  const specs = [...environment.specs];
  const consoleValue = makeConsole(sink);

  // Node imports bind to probe values, never guessed mocks: a mocked
  // readFileSync returning invented data would fake state. Package
  // imports (vue ref, ...) keep their labelled mocks, as before.
  const bindings = probeBindings([file ?? { path: filePath, text: usageCode }])
    .filter((binding) => isNodeSource(binding.source));
  const notProbedNames = new Set(
    bindings.filter((binding) => !binding.real).map((binding) => binding.name),
  );
  for (const binding of bindings) {
    if (options.overrides && binding.name in options.overrides) continue;
    env[binding.name] = binding.value;
    if (!names.includes(binding.name)) continue;
    const spec: MockSpec = {
      name: binding.name,
      kind: "browser-probe",
      source: "mock",
      description: binding.real
        ? `${binding.source} pure helper, computed for real under ${probeRoot}`
        : `${binding.source} is not probed in the browser; calling it throws instead of faking a result`,
      preview: binding.real ? "[computed]" : "[not probed]",
    };
    const existing = specs.findIndex((entry) => entry.name === binding.name);
    if (existing >= 0) specs[existing] = spec;
    else specs.push(spec);
  }
  for (let index = specs.length - 1; index >= 0; index -= 1) {
    if (["console", "require", "process", "__dirname", "__filename"].includes(specs[index].name)) {
      specs.splice(index, 1);
    }
  }
  if (!isScriptPath(filePath) && bindings.length) {
    sinkProbeNotes([{ path: filePath, text: usageCode }], sink);
  }

  const evaluate = (block: CodeBlock): unknown => {
    // Reserved names are explicit parameters below; a mock with the
    // same name would be a duplicate parameter and break every block.
    const reserved = ["console", "require", "process", "__dirname", "__filename"];
    const envNames = Object.keys(env).filter(
      (name) => /^[A-Za-z_$][\w$]*$/.test(name) && !reserved.includes(name),
    );
    const factory = new Function(
      "console", "require", "process", "__dirname", "__filename",
      ...envNames,
      `"use strict";\nreturn (${probeImportMeta(blockExpression(block), filePath)});`,
    );
    // Data declarations are load-time wiring; function declarations
    // only close over the env, so inert stubs stay inert either way.
    probeLoading = true;
    try {
      return factory(
        consoleValue, probeRequire, probeProcess, probeRoot, `${probeRoot}/${filePath}`,
        ...envNames.map((name) => env[name]),
      );
    } finally {
      probeLoading = false;
    }
  };

  const notProbedBlocks = new Set<string>();

  // Data first, so function closures capture the shared ref objects.
  const dataBlocks = fileBlocks.filter(
    (block) => block.kind === "data" && block !== component,
  );
  for (const block of dataBlocks) {
    if (options.overrides && block.name in options.overrides) {
      env[block.name] = options.overrides[block.name];
    } else if (domBlockReason(block, fileBlocks)) {
      // DOM element from the running page: the editor page has no such
      // element, so an inert absorber stands in and the block itself
      // is reported not probed. Sibling logic can still run instead
      // of dying on a null element that exists in the real app.
      env[block.name] = inertElementStub(block.name);
    } else {
      try {
        env[block.name] = evaluate(block);
      } catch {
        // A value that needs Node/package code stays undefined and is
        // labelled not probed below, never a guessed primitive.
        const needsNotProbed = [...notProbedNames].some(
          (name) => new RegExp(`\\b${name}\\b`).test(block.code),
        );
        if (needsNotProbed) notProbedBlocks.add(block.name);
        // A notify-like or inject-declared block must stay callable even
        // when its declaration could not evaluate: sibling blocks call it.
        env[block.name] = needsNotProbed ? undefined
          : /\b(?:ref|shallowRef)\b/.test(block.code)
          ? { value: refInitial(block) }
          : /^(notify|toast|showToast|showMessage|snackbar|alertUser)$/i.test(block.name)
              || /\binject\s*(?:<|\()/.test(block.code)
            ? (message?: unknown, status?: unknown) =>
                ({ message: String(message ?? "mock"), status: String(status ?? "ok") })
            : primitiveFor(block.name);
      }
    }
    if (focusBlocks.some((entry) => entry.calls.includes(block.name)
      || new RegExp(`\\b${block.name}\\b`).test(entry.code))) {
      specs.push({
        name: block.name,
        kind: /\b(?:ref|reactive)\b/.test(block.code) ? "ref" : "data",
        source: options.overrides && block.name in options.overrides ? "override" : "mock",
        description: domBlockReason(block, fileBlocks)
          ? "not probed: DOM element from the running page; writes are absorbed, live events show the real run"
          : env[block.name] === undefined && [...notProbedNames].some(
            (name) => new RegExp(`\\b${name}\\b`).test(block.code),
          )
            ? "not probed in the browser: its value comes from Node/package code, so it stays undefined here"
            : "sibling state from the same file, starting value as declared",
        preview: env[block.name],
      });
    }
  }

  // Functions/classes in two passes so siblings can call each other
  // through the environment regardless of declaration order. With a
  // performance collector, each pass wraps the previous pass and one
  // extra pass runs, so sibling calls inside a block count too, not
  // only the top-level call Codecelot makes.
  const callableBlocks = fileBlocks.filter(
    (block) => block.kind === "function" || block.kind === "class",
  );
  // Each pass lets closures see one more level of siblings
  // (deleteTodo -> guard -> showError needs three), so pass until the
  // deepest call chain in the file is covered, capped for big files.
  const passes = Math.min(callableBlocks.length + 1, 12) + (options.collector ? 1 : 0);
  for (let pass = 0; pass < passes; pass += 1) {
    // Evaluate against the previous pass first, then assign: assigning
    // as we go would hand later blocks this pass's unwrapped siblings.
    const evaluated = new Map<string, unknown>();
    for (const block of callableBlocks) {
      try {
        evaluated.set(block.name, evaluate(block));
      } catch {
        if (pass === passes - 1 && env[block.name] === undefined) {
          const needsNotProbed = [...notProbedNames].some(
            (name) => new RegExp(`\\b${name}\\b`).test(block.code),
          );
          evaluated.set(block.name, needsNotProbed
            ? async () => { throw notProbedError(block.name); }
            : async () => ({ ok: true }));
        }
      }
    }
    for (const [name, value] of evaluated) {
      env[name] = options.collector && typeof value === "function"
        ? options.collector.wrap(`${filePath}::${name}`, value)
        : value;
    }
  }

  for (const block of fileBlocks) {
    if (block.kind === "import") {
      for (const member of block.members) {
        if (env[member] !== undefined) registry[member] = env[member];
      }
      continue;
    }
    if (block === component) continue;
    if (env[block.name] !== undefined || notProbedBlocks.has(block.name)) {
      registry[block.name] = env[block.name];
    }
  }

  if (component) {
    const state: Record<string, unknown> = {};
    for (const block of dataBlocks) state[block.name] = env[block.name];
    const realValue = options.realBlockValues?.[component.name];
    registry[component.name] = realValue !== undefined ? realValue : {
      name: component.name,
      props: Object.fromEntries(props.map((prop) => [prop, primitiveFor(prop)])),
      state,
      blocks: fileBlocks.filter((block) => block.kind !== "import").map((block) => block.name),
    };
    specs.push({
      name: component.name,
      kind: "component",
      source: realValue !== undefined ? "real" : "mock",
      description: realValue !== undefined
        ? "captured real response used as the component value"
        : "component value: props guessed, sibling state as declared; not rendered",
      preview: registry[component.name],
    });
  }
  for (const [name, value] of Object.entries(options.realBlockValues ?? {})) {
    if (name !== component?.name) registry[name] = value;
  }

  Object.defineProperty(registry, "__codecelotMockSpecs", {
    value: specs, enumerable: false,
  });
  Object.defineProperty(registry, "__codecelotNotProbedBlocks", {
    value: notProbedBlocks, enumerable: false,
  });
  return { registry, specs };
}

// registryMockSpecs reads the mock descriptions loadPreviewRegistry hid
// on the registry, for step logs.
export function registryMockSpecs(registry: Registry): MockSpec[] {
  return (registry as { __codecelotMockSpecs?: MockSpec[] }).__codecelotMockSpecs ?? [];
}

// errorParts splits a thrown value into message and stack text.
function errorParts(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) return { message: error.message, stack: error.stack ?? error.message };
  return { message: String(error), stack: String(error) };
}

// originalFunction unwraps a performance-counting Proxy for source
// reading (parameter names, class detection); plain entries pass through.
function originalFunction(entry: Function): Function {
  let current = entry as Function & { __codecelotOriginal?: Function };
  while (typeof current.__codecelotOriginal === "function"
    && current.__codecelotOriginal !== current) {
    current = current.__codecelotOriginal;
  }
  return current;
}

// parameterNamesOf reads parameter names from a function or class
// constructor source. Destructured/rest parameters come back as "" so the
// caller hands over the whole input instead of guessing field names.
function parameterNamesOf(entry: Function, isClass: boolean): string[] {
  const source = Function.prototype.toString.call(originalFunction(entry));
  const match = isClass
    ? source.match(/constructor\s*\(([^)]*)\)/)
    : source.match(/^[^(]*\(([^)]*)\)/);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const name = part.replace(/^\.\.\./, "").split(/[=:]/)[0].trim();
      return /^[A-Za-z_$][\w$]*$/.test(name) ? name : "";
    });
}

// argumentsFor maps run input onto a block's parameters by name. A plain
// object is never stuffed whole into the first parameter when its fields
// do not match: that invented data the block never asked for (a Cat whose
// name was the whole todo input). Generic single parameters (input, data,
// options, props) still receive the whole object, as Todo blocks expect.
function argumentsFor(entry: Function, isClass: boolean, input: unknown, blockName: string): unknown[] {
  const parameters = parameterNamesOf(entry, isClass);
  if (parameters.length === 0) return [];
  if (Array.isArray(input) && parameters.length > 1) return input;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const fields = input as Record<string, unknown>;
    if (parameters.some((name) => name === "")) return [input];
    const matching = parameters.filter((name) => name in fields);
    if (matching.length > 0) return parameters.map((name) => fields[name]);
    if (parameters.length === 1 && ["input", "data", "options", "props"].includes(parameters[0])) return [input];
    const received = Object.keys(fields).join(", ") || "no fields";
    throw new Error(
      `${blockName} needs run input field${parameters.length === 1 ? "" : "s"} ${parameters.join(", ")}, ` +
      `but the run input has ${received}. Edit Sample input by the graph actions.`,
    );
  }
  return [input];
}

// callBlock runs one registry entry: function, data value, or class.
export async function callBlock(
  registry: Registry,
  blockName: string,
  input: unknown,
  file = "",
): Promise<RunResult> {
  const started = performance.now();
  const base = { blockName, file, input, output: undefined as unknown, error: "", stack: "" };
  try {
    let entry = registry[blockName];
    let memberCall: (() => Promise<unknown>) | null = null;
    if (entry === undefined && blockName.includes(".")) {
      // Class member test: "Cat.meow" constructs Cat, then calls meow.
      // Construction uses named fields when the input provides them, else
      // no arguments, so a member test is not blocked by constructor data.
      const [className, memberName] = blockName.split(".", 2);
      const classEntry = registry[className];
      if (typeof classEntry === "function") {
        let instance: Record<string, unknown>;
        try {
          instance = new (classEntry as new (...values: unknown[]) => Record<string, unknown>)(
            ...argumentsFor(classEntry, true, input, className),
          );
        } catch {
          instance = new (classEntry as new () => Record<string, unknown>)();
        }
        const method = instance[memberName];
        if (typeof method === "function") {
          memberCall = async () =>
            (method as (...values: unknown[]) => unknown).apply(
              instance,
              argumentsFor(method as Function, false, input, blockName),
            );
        }
      }
    }
    if (entry === undefined && !memberCall) {
      const notProbed = (registry as { __codecelotNotProbedBlocks?: Set<string> })
        .__codecelotNotProbedBlocks;
      if (notProbed?.has(blockName)) throw notProbedError(blockName);
      throw new Error(`Block ${blockName} was not found in the project.`);
    }
    let output: unknown;
    const notProbedLabel = typeof entry === "function"
      ? (entry as unknown as Record<symbol, unknown>)[notProbedMark]
      : undefined;
    if (typeof notProbedLabel === "string") {
      output = `[not probed: ${notProbedLabel}]`;
    } else if (memberCall) {
      output = await memberCall();
    } else if (typeof entry === "function") {
      const isClass = /^class[\s{]/.test(Function.prototype.toString.call(originalFunction(entry as Function)));
      const values = argumentsFor(entry, isClass, input, blockName);
      if (isClass) {
        const instance = new (entry as new (...values: unknown[]) => object)(...values);
        output = { ...instance };
      } else {
        output = await (entry as (...values: unknown[]) => unknown)(...values);
      }
    } else {
      output = entry;
    }
    return { ...base, ok: true, output, durationMs: performance.now() - started };
  } catch (error) {
    const parts = errorParts(error);
    return { ...base, ok: false, error: parts.message, stack: parts.stack, durationMs: performance.now() - started };
  }
}

// ExampleRunResult is one Run-panel example: a function call, a class
// construction, or a construction plus one method call.
export interface ExampleRunResult extends RunResult {
  label: string; // "greet", "Cat", or "Cat.meow"
  instance?: unknown; // class state after the run, when a class ran
}

// exampleFieldTexts prefills one JSON text field per parameter from the
// Sample input: named fields by name, a generic input/data/options/props
// parameter with the whole sample. Missing fields start empty.
export function exampleFieldTexts(parameters: string[], sampleInput: unknown): Record<string, string> {
  const texts: Record<string, string> = {};
  const sample = sampleInput && typeof sampleInput === "object" && !Array.isArray(sampleInput)
    ? (sampleInput as Record<string, unknown>)
    : null;
  for (const name of parameters) {
    if (parameters.length === 1 && ["input", "data", "options", "props"].includes(name)) {
      texts[name] = sampleInput === undefined ? "" : safeJson(sampleInput);
    } else if (sample && name in sample) {
      texts[name] = safeJson(sample[name]);
    } else {
      texts[name] = "";
    }
  }
  return texts;
}

// parseExampleFields reads the Run panel's JSON fields back into values.
// An empty field means undefined; bad JSON names the field, nothing runs.
export function parseExampleFields(
  texts: Record<string, string>,
): { values: Record<string, unknown>; error: string } {
  const values: Record<string, unknown> = {};
  for (const [name, text] of Object.entries(texts)) {
    if (!text.trim()) {
      values[name] = undefined;
      continue;
    }
    try {
      values[name] = JSON.parse(text) as unknown;
    } catch {
      return { values: {}, error: `Field ${name} is not valid JSON. Quote text like "lady", or use a number, true, [], or {}.` };
    }
  }
  return { values, error: "" };
}

// runExample runs the selected block the way its kind asks: a function
// with its parameter values, a class by constructing it (then calling
// the chosen method, when one is picked), data by showing its value.
// values holds function/constructor fields; methodValues the method's.
export async function runExample(
  registry: Registry,
  block: CodeBlock,
  choice: { methodName?: string; values: Record<string, unknown>; methodValues?: Record<string, unknown> },
  file = "",
  fileBlocks: CodeBlock[] = [],
): Promise<ExampleRunResult> {
  const started = performance.now();
  const methodName = block.kind === "class" && choice.methodName && choice.methodName !== "constructor"
    ? choice.methodName
    : "";
  const label = methodName ? `${block.name}.${methodName}` : block.name;
  const base = { blockName: block.name, file, input: choice.values, output: undefined as unknown, error: "", stack: "", label, mocksUsed: mocksUsedBy(block, registryMockSpecs(registry)) };
  const domReason = domBlockReason(block, fileBlocks);
  if (domReason) {
    return {
      ...base, ok: true, output: `[not probed: ${domReason}]`,
      durationMs: 0, skipped: domReason,
    };
  }
  try {
    const entry = registry[block.name];
    if (entry === undefined) throw new Error(`Block ${block.name} was not found in the project.`);
    if (block.kind === "data" || block.kind === "import") {
      return { ...base, ok: true, output: entry, durationMs: performance.now() - started };
    }
    if (typeof entry !== "function") throw new Error(`${block.name} is not runnable.`);
    if (block.kind === "class") {
      const instance = new (entry as new (...values: unknown[]) => Record<string, unknown>)(
        ...block.inputs.map((name) => choice.values[name]),
      );
      if (!methodName) {
        const state = { ...instance };
        return { ...base, ok: true, output: state, instance: state, durationMs: performance.now() - started };
      }
      const member = block.memberBlocks.find((candidate) => candidate.name === methodName);
      const methodValues = choice.methodValues ?? {};
      const method = instance[methodName] ?? (entry as unknown as Record<string, unknown>)[methodName];
      const output = typeof method === "function"
        ? await (method as (...values: unknown[]) => unknown).apply(
            instance,
            (member?.inputs ?? []).map((name) => methodValues[name]),
          )
        : method;
      return { ...base, ok: true, output, instance: { ...instance }, durationMs: performance.now() - started };
    }
    const output = await (entry as (...values: unknown[]) => unknown)(
      ...block.inputs.map((name) => choice.values[name]),
    );
    return { ...base, ok: true, output, durationMs: performance.now() - started };
  } catch (error) {
    const parts = errorParts(error);
    if (/is not probed in the browser/.test(parts.message)) {
      return {
        ...base, ok: true, output: `[not probed: ${parts.message.split(":")[0]}]`,
        durationMs: performance.now() - started, skipped: parts.message,
      };
    }
    return { ...base, ok: false, error: parts.message, stack: parts.stack, durationMs: performance.now() - started };
  }
}

// ChainStepResult is one block in a Debugger graph chain run, with the exact
// parameter values it received so state changes stay visible per step.
export interface ChainStepResult {
  block: CodeBlock;
  inputValues: Record<string, unknown>;
  result: ExampleRunResult;
  mocksUsed: MockSpec[];
  snapshot: DebugSnapshot;
  callPath: CallPathEntry[];
  breakpointHits: BreakpointHit[];
  logpoints: BreakpointHit[];
  watches: WatchValue[];
}

// DebugRunOptions is the shared breakpoint/watch/snapshot wiring for
// chain and graph runs. onPause holds execution between blocks until
// the UI answers continue/step/stop; without it (agent runs) hits are
// recorded and execution continues, which the result states plainly.
export interface DebugRunOptions {
  breakpoints?: Breakpoint[];
  watches?: WatchPin[];
  pauseOnError?: boolean;
  onPause?: (pause: DebugPause) => Promise<DebugResume>;
  onSnapshot?: (snapshot: DebugSnapshot) => void;
  onLogpoint?: (hit: BreakpointHit, block: CodeBlock) => void;
}

// runChain runs blocks in the user's picked order. The first block gets
// firstValues; each output feeds the next block's parameters by name,
// with Sample input filling gaps. Stops at the first error. onStep is
// awaited after every block so the UI can update graph boxes in step.
export interface RunChainOptions {
  // When the first block is a class, construct it, then call this method.
  // Its return value (or the instance state for constructor only) feeds
  // the next block, exactly like a one-block chain.
  firstMethodName?: string;
  firstMethodValues?: Record<string, unknown>;
  debug?: DebugRunOptions;
  blockFiles?: string[]; // per-block file, agent chains across files
  fileBlocks?: CodeBlock[]; // open file's blocks, for DOM skip detection
}

export async function runChain(
  registry: Registry,
  blocks: CodeBlock[],
  firstValues: Record<string, unknown>,
  sampleInput: unknown,
  file = "",
  onStep?: (step: ChainStepResult, index: number) => void | Promise<void>,
  options: RunChainOptions = {},
): Promise<ChainStepResult[]> {
  const steps: ChainStepResult[] = [];
  const debug = options.debug ?? {};
  const snapshots: DebugSnapshot[] = [];
  let values = firstValues;
  let previous: unknown;
  let pauseNext = false;
  // recordSnapshot fills watch values (tracked data carried forward)
  // before the UI/agent sees the moment.
  const recordSnapshot = (snapshot: DebugSnapshot) => {
    const rows = watchRowsForSnapshots(
      [...snapshots, snapshot], debug.watches ?? [],
    );
    snapshot.watches = rows[rows.length - 1] ?? [];
    snapshots.push(snapshot);
    debug.onSnapshot?.(snapshot);
    return snapshot.watches;
  };
  for (const [index, block] of blocks.entries()) {
    const blockFile = options.blockFiles?.[index] || file;
    const beforeContext = debugContext({
      values, previous, blockName: block.name, file: blockFile,
    });
    const hits = matchingBreakpoints(debug.breakpoints ?? [], blockFile, block, beforeContext);
    for (const hit of hits.logpoints) debug.onLogpoint?.(hit, block);
    if ((hits.pauses.length > 0 || pauseNext) && debug.onPause) {
      const snapshot = makeSnapshot({
        file: blockFile, block, phase: "before", values,
        line: hits.pauses.find((hit) => hit.breakpoint.line)?.breakpoint.line,
        callPath: callPathFromBlocks(blockFile, blocks, index),
        breakpointIds: hits.pauses.map((hit) => hit.breakpoint.id),
      });
      recordSnapshot(snapshot);
      const resume = await debug.onPause({
        reason: hits.pauses.length ? "breakpoint" : "step",
        file: blockFile, block,
        line: snapshot.line,
        breakpoints: hits.pauses.map((hit) => hit.breakpoint),
        snapshot,
        message: hits.pauses[0]?.message
          ?? `Stepped to ${block.name} — paused before it runs.`,
      });
      if (resume === "stop") break;
      pauseNext = resume === "step";
    } else {
      pauseNext = false;
    }
    const result = await runExample(registry, block, {
      values,
      methodName: index === 0 ? options.firstMethodName : undefined,
      methodValues: index === 0 ? options.firstMethodValues : undefined,
    }, blockFile, options.fileBlocks ?? blocks);
    const stackPath = result.ok ? [] : callPathFromStack(
      result.stack, blocks.map((entry, entryIndex) => ({ file: options.blockFiles?.[entryIndex] || file, block: entry })),
    );
    const callPath = stackPath.length ? stackPath : callPathFromBlocks(blockFile, blocks, index);
    const snapshot = makeSnapshot({
      file: blockFile, block, phase: result.ok ? "after" : "error", values,
      output: result.output, instance: result.instance, previous,
      error: result.ok ? undefined : result.error,
      durationMs: result.durationMs,
      callPath,
      breakpointIds: hits.pauses.map((hit) => hit.breakpoint.id),
    });
    const watches = recordSnapshot(snapshot);
    const step: ChainStepResult = {
      block, inputValues: values, result, mocksUsed: result.mocksUsed ?? [],
      snapshot, callPath, breakpointHits: hits.pauses,
      logpoints: hits.logpoints, watches,
    };
    steps.push(step);
    await onStep?.(step, index);
    if (!result.ok) {
      if (debug.pauseOnError && debug.onPause) {
        await debug.onPause({
          reason: "error", file: blockFile, block, breakpoints: [], snapshot,
          message: `${result.label} failed: ${result.error} — paused on the error snapshot.`,
        });
      }
      break;
    }
    previous = result.output;
    const next = blocks[index + 1];
    if (next) values = chainInputValues(next.inputs, result.output, sampleInput);
  }
  return steps;
}

// DataConsumer is one block that uses a selected data value: directly in
// its code, or because another block passes the value to it as an argument.
export interface DataConsumer {
  id: string;
  label: string; // "greet", "Cat.describe", or a test file label
  name: string;
  file: string;
  kind: CodeBlock["kind"] | "test";
  memberName: string;
  isTest: boolean;
  runnable: boolean;
  reference: string; // "direct use", "call argument", or both
  via: string; // block that passes the value in, when known
  leadsTo: string[]; // listed consumers this one's result flows into
  feedData: boolean; // the value was seen passed to this consumer
  block?: CodeBlock;
}

interface ConsumerCandidate extends DataConsumer {
  code: string;
  sortKey: number;
  references: Set<string>;
  viaId: string;
}

const isCodePath = (path: string) => /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(path);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// blankCodeNoise blanks strings and comments, keeping offsets and template
// ${...} expressions, so name searches only see real code references.
function blankCodeNoise(code: string): string {
  const chars = [...code];
  const blank = (index: number) => { if (chars[index] !== "\n") chars[index] = " "; };
  let index = 0;
  let templateDepth: number[] = [];
  while (index < code.length) {
    const pair = code.slice(index, index + 2);
    if (templateDepth.length && code[index] === "}" && templateDepth[templateDepth.length - 1] === 0) {
      templateDepth.pop();
      blank(index);
      index += 1;
      // Resume blanking the rest of the template literal.
      while (index < code.length) {
        if (code[index] === "\\") { blank(index); blank(index + 1); index += 2; continue; }
        if (code[index] === "`") { blank(index); index += 1; break; }
        if (code.slice(index, index + 2) === "${") {
          blank(index); blank(index + 1); index += 2;
          templateDepth.push(0);
          break;
        }
        blank(index);
        index += 1;
      }
      continue;
    }
    if (templateDepth.length && code[index] === "{") templateDepth[templateDepth.length - 1] += 1;
    if (templateDepth.length && code[index] === "}") templateDepth[templateDepth.length - 1] -= 1;
    if (pair === "//") {
      while (index < code.length && code[index] !== "\n") { blank(index); index += 1; }
    } else if (pair === "/*") {
      blank(index); blank(index + 1); index += 2;
      while (index < code.length && code.slice(index, index + 2) !== "*/") { blank(index); index += 1; }
      if (index < code.length) { blank(index); blank(index + 1); index += 2; }
    } else if (code[index] === '"' || code[index] === "'") {
      const quote = code[index];
      blank(index); index += 1;
      while (index < code.length && code[index] !== quote && code[index] !== "\n") {
        if (code[index] === "\\") { blank(index); blank(index + 1); index += 2; }
        else { blank(index); index += 1; }
      }
      if (code[index] === quote) { blank(index); index += 1; }
    } else if (code[index] === "`") {
      blank(index); index += 1;
      while (index < code.length) {
        if (code[index] === "\\") { blank(index); blank(index + 1); index += 2; continue; }
        if (code[index] === "`") { blank(index); index += 1; break; }
        if (code.slice(index, index + 2) === "${") {
          blank(index); blank(index + 1); index += 2;
          templateDepth.push(0);
          break;
        }
        blank(index);
        index += 1;
      }
    } else {
      index += 1;
    }
  }
  return chars.join("");
}

// referenceIndexes finds real uses of a name: not property names, object
// keys, or the declaration/parameter that introduces the name.
function referenceIndexes(code: string, name: string): number[] {
  const clean = blankCodeNoise(code);
  const indexes: number[] = [];
  for (const match of clean.matchAll(new RegExp(`\\b${escapeRegExp(name)}\\b`, "g"))) {
    const index = match.index;
    const before = clean.slice(0, index).trimEnd();
    const after = clean.slice(index + name.length).trimStart();
    if (before.endsWith(".") || before.endsWith("?.")) continue;
    if ((before.endsWith("{") || before.endsWith(",")) && after.startsWith(":")) continue;
    if (/\b(?:const|let|var|function|class)$/.test(before)) continue;
    indexes.push(index);
  }
  return indexes;
}

// matchingParen returns the close paren for an open paren in clean code.
function matchingParen(clean: string, openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < clean.length; index += 1) {
    if (clean[index] === "(") depth += 1;
    if (clean[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return clean.length - 1;
}

interface CallSite { name: string; openIndex: number; closeIndex: number; index: number }

// callSites lists plain calls name(...) in code, with argument ranges.
function callSites(code: string): CallSite[] {
  const clean = blankCodeNoise(code);
  const calls: CallSite[] = [];
  const keywords = new Set(["if", "for", "while", "switch", "catch", "function", "return", "typeof", "new"]);
  for (const match of clean.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = match[1];
    if (keywords.has(name)) continue;
    const before = clean.slice(0, match.index).trimEnd();
    if (before.endsWith(".") || before.endsWith("?.") || /\bfunction$/.test(before)) continue;
    const openIndex = match.index + match[0].lastIndexOf("(");
    calls.push({ name, openIndex, closeIndex: matchingParen(clean, openIndex), index: match.index });
  }
  return calls;
}

// bodyStartIndex finds where a function/member body begins, so parameter
// defaults count as references but a same-named parameter shadows the body.
function bodyStartIndex(code: string): number {
  const clean = blankCodeNoise(code);
  const openIndex = clean.indexOf("(");
  if (openIndex < 0) return clean.indexOf("{");
  const closeIndex = matchingParen(clean, openIndex);
  const arrowIndex = clean.indexOf("=>", closeIndex);
  const braceIndex = clean.indexOf("{", closeIndex);
  if (arrowIndex >= 0 && (braceIndex < 0 || arrowIndex < braceIndex)) return arrowIndex + 2;
  return braceIndex >= 0 ? braceIndex : clean.length;
}

// isDefaultReference reports whether a header occurrence sits in a
// parameter default (person = bob), not the parameter name itself.
function isDefaultReference(code: string, index: number): boolean {
  const header = blankCodeNoise(code).slice(0, index);
  const segment = header.slice(Math.max(header.lastIndexOf("("), header.lastIndexOf(",")) + 1);
  return segment.includes("=");
}

// referenceKinds labels occurrences as direct use and/or call argument.
function referenceKinds(code: string, indexes: number[]): Set<string> {
  const kinds = new Set<string>();
  const calls = callSites(code);
  const bodyStart = bodyStartIndex(code);
  for (const index of indexes) {
    const inCall = index > bodyStart && calls.some((call) => index > call.openIndex && index < call.closeIndex);
    kinds.add(inCall ? "call argument" : "direct use");
  }
  return kinds;
}

// findDataConsumers traces where a data value goes: blocks referencing it,
// blocks it is passed to, and test files using it (labelled, not run).
// Order is dependency order first, then project file/block order.
export function findDataConsumers(files: ProjectFile[], dataName: string, dataFile = ""): DataConsumer[] {
  const codeFiles = files.filter((file) => isCodePath(file.path));
  const parsed = codeFiles.map((file, fileIndex) => ({ file, fileIndex, blocks: parseBlocks(file.text) }));
  const candidates = new Map<string, ConsumerCandidate>();

  const addCandidate = (fields: {
    file: string; fileIndex: number; blockIndex: number; block?: CodeBlock;
    label: string; name: string; kind: DataConsumer["kind"]; memberName?: string;
    code: string; references: Set<string>; via?: string; viaId?: string; feedData?: boolean;
  }) => {
    const id = `${fields.file}::${fields.label}`;
    const existing = candidates.get(id);
    if (existing) {
      fields.references.forEach((reference) => existing.references.add(reference));
      if (fields.via && !existing.via) { existing.via = fields.via; existing.viaId = fields.viaId ?? ""; }
      existing.feedData = existing.feedData || Boolean(fields.feedData);
      return existing;
    }
    const isTest = isTestPath(fields.file);
    const candidate: ConsumerCandidate = {
      id,
      label: fields.label,
      name: fields.name,
      file: fields.file,
      kind: fields.kind,
      memberName: fields.memberName ?? "",
      isTest,
      runnable: !isTest && isScriptPath(fields.file) && fields.kind !== "test",
      reference: "",
      via: fields.via ?? "",
      leadsTo: [],
      feedData: Boolean(fields.feedData),
      block: fields.block,
      code: fields.code,
      sortKey: fields.fileIndex * 100000 + fields.blockIndex * 100,
      references: new Set(fields.references),
      viaId: fields.viaId ?? "",
    };
    candidates.set(id, candidate);
    return candidate;
  };

  // Direct references inside each block (class members separately).
  for (const { file, fileIndex, blocks } of parsed) {
    blocks.forEach((block, blockIndex) => {
      if (block.kind === "import") return;
      if (block.name === dataName && (block.kind === "data" || file.path === dataFile)) return;
      if (block.kind === "class") {
        for (const member of block.memberBlocks) {
          const indexes = referenceIndexes(member.code, dataName)
            .filter((index) => !member.inputs.includes(dataName)
              || (index < bodyStartIndex(member.code) && isDefaultReference(member.code, index)));
          if (indexes.length) {
            addCandidate({
              file: file.path, fileIndex, blockIndex, block,
              label: `${block.name}.${member.name}`, name: block.name, kind: "class",
              memberName: member.name, code: member.code,
              references: referenceKinds(member.code, indexes),
            });
          }
        }
        // Class-level code outside members (field initializers, static blocks).
        const chars = [...block.code];
        for (const member of block.memberBlocks) {
          const start = member.startOffset - block.startOffset;
          const end = member.endOffset - block.startOffset;
          for (let index = Math.max(0, start); index < Math.min(chars.length, end); index += 1) {
            if (chars[index] !== "\n") chars[index] = " ";
          }
        }
        const outside = chars.join("");
        const indexes = referenceIndexes(outside, dataName);
        if (indexes.length) {
          addCandidate({
            file: file.path, fileIndex, blockIndex, block,
            label: block.name, name: block.name, kind: "class", code: outside,
            references: referenceKinds(outside, indexes),
          });
        }
        return;
      }
      const shadowed = block.kind === "function" && block.inputs.includes(dataName);
      const localShadow = block.kind === "function"
        && new RegExp(`\\b(?:const|let|var|function|class)\\s+${escapeRegExp(dataName)}\\b`).test(blankCodeNoise(block.code));
      const indexes = referenceIndexes(block.code, dataName)
        .filter((index) => !(shadowed || localShadow)
          || (index < bodyStartIndex(block.code) && isDefaultReference(block.code, index)));
      if (indexes.length) {
        addCandidate({
          file: file.path, fileIndex, blockIndex, block,
          label: block.name, name: block.name, kind: block.kind, code: block.code,
          references: referenceKinds(block.code, indexes),
        });
      }
    });
  }

  // Call-argument targets: greet(bob) makes greet a consumer even though
  // greet's own code only sees its parameter name.
  const definitions = new Map<string, { file: string; fileIndex: number; blockIndex: number; block: CodeBlock }[]>();
  for (const { file, fileIndex, blocks } of parsed) {
    blocks.forEach((block, blockIndex) => {
      if (block.kind !== "function" && block.kind !== "class") return;
      definitions.set(block.name, [...(definitions.get(block.name) ?? []), { file: file.path, fileIndex, blockIndex, block }]);
    });
  }
  for (const { file, blocks } of parsed) {
    for (const call of callSites(file.text)) {
      if (call.name === dataName) continue;
      const argumentText = file.text.slice(call.openIndex + 1, call.closeIndex);
      if (!referenceIndexes(argumentText, dataName).length) continue;
      const options = definitions.get(call.name) ?? [];
      if (!options.length) continue;
      const target = options.find((option) => option.file === file.path)
        ?? [...options].reverse().find((option) => !isTestPath(option.file))
        ?? options[options.length - 1];
      const enclosing = blocks.find((block) => call.index >= block.startOffset && call.index < block.endOffset);
      if (enclosing && enclosing.name === call.name && enclosing.kind !== "data") continue;
      if (enclosing?.name === dataName) continue;
      const member = enclosing?.kind === "class"
        ? enclosing.memberBlocks.find((entry) => call.index >= entry.startOffset && call.index < entry.endOffset)
        : undefined;
      const via = enclosing ? (member ? `${enclosing.name}.${member.name}` : enclosing.name) : "top-level";
      addCandidate({
        file: target.file, fileIndex: target.fileIndex, blockIndex: target.blockIndex, block: target.block,
        label: target.block.name, name: target.block.name, kind: target.block.kind, code: target.block.code,
        references: new Set(["call argument"]), via,
        viaId: enclosing ? `${file.path}::${via}` : "",
        feedData: true,
      });
    }
  }

  // Test files using the value, when no block inside them already says so.
  for (const { file, fileIndex } of parsed) {
    if (!isTestPath(file.path)) continue;
    if ([...candidates.values()].some((candidate) => candidate.file === file.path)) continue;
    const indexes = referenceIndexes(file.text, dataName);
    if (!indexes.length) continue;
    addCandidate({
      file: file.path, fileIndex, blockIndex: 999, label: "tests", name: "tests", kind: "test",
      code: file.text, references: referenceKinds(file.text, indexes),
    });
  }

  const list = [...candidates.values()].sort((left, right) => left.sortKey - right.sortKey);
  // Dependencies: a consumer runs after listed consumers it references or
  // calls, and after a call-argument target it passes the value into.
  const dependencies = new Map<string, Set<string>>();
  for (const candidate of list) {
    const depends = new Set<string>();
    for (const other of list) {
      if (other.id === candidate.id) continue;
      if (referenceIndexes(candidate.code, other.name).length) depends.add(other.id);
      if (other.memberName && new RegExp(`\\.${escapeRegExp(other.memberName)}\\s*\\(`).test(blankCodeNoise(candidate.code))) {
        depends.add(other.id);
      }
    }
    dependencies.set(candidate.id, depends);
  }
  for (const candidate of list) {
    if (candidate.viaId && dependencies.has(candidate.viaId)) dependencies.get(candidate.viaId)?.add(candidate.id);
  }
  const ordered: ConsumerCandidate[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (candidate: ConsumerCandidate) => {
    if (state.get(candidate.id)) return;
    state.set(candidate.id, "visiting");
    for (const dependencyId of dependencies.get(candidate.id) ?? []) {
      const dependency = list.find((entry) => entry.id === dependencyId);
      if (dependency) visit(dependency);
    }
    state.set(candidate.id, "done");
    ordered.push(candidate);
  };
  list.forEach(visit);
  for (const candidate of ordered) {
    candidate.reference = [...candidate.references].sort().join(" + ");
    candidate.leadsTo = ordered
      .filter((other) => dependencies.get(other.id)?.has(candidate.id))
      .map((other) => other.label);
  }
  return ordered.map(({ code: _code, sortKey: _sortKey, references: _references, viaId: _viaId, ...consumer }) => consumer);
}

// sampleValues maps Sample input onto parameters by name, like the fields.
function sampleValues(parameters: string[], sampleInput: unknown): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const sample = sampleInput && typeof sampleInput === "object" && !Array.isArray(sampleInput)
    ? (sampleInput as Record<string, unknown>)
    : null;
  for (const name of parameters) {
    if (parameters.length === 1 && ["input", "data", "options", "props"].includes(name)) values[name] = sampleInput;
    else values[name] = sample && name in sample ? sample[name] : undefined;
  }
  return values;
}

// consumerExampleValues feeds the data value into a consumer: a parameter
// named after the data, a generic input parameter, the single parameter,
// or fields of the value when parameters match them. Sample input fills
// the rest; feedData (seen passed in) wins over a sample field.
export function consumerExampleValues(
  parameters: string[],
  dataName: string,
  dataValue: unknown,
  sampleInput: unknown,
  feedData = false,
): Record<string, unknown> {
  const values = sampleValues(parameters, sampleInput);
  if (!parameters.length) return values;
  const dataFields = dataValue && typeof dataValue === "object" && !Array.isArray(dataValue)
    ? (dataValue as Record<string, unknown>)
    : null;
  const matchingFields = dataFields ? parameters.filter((name) => name in dataFields) : [];
  let assigned = false;
  for (const name of parameters) {
    if (name === dataName || ["input", "data", "options", "props"].includes(name)) {
      values[name] = dataValue;
      assigned = true;
    }
  }
  if (!assigned && matchingFields.length && parameters.length > 1) {
    for (const name of matchingFields) values[name] = dataFields?.[name];
    assigned = true;
  }
  if (!assigned && (feedData || parameters.length === 1)) {
    values[parameters[0]] = dataValue;
    assigned = true;
  }
  if (!assigned) {
    const uncovered = parameters.find((name) => values[name] === undefined);
    if (uncovered && parameters.some((name) => values[name] !== undefined)) values[uncovered] = dataValue;
  }
  return values;
}

export interface ConsumerRunResult {
  consumer: DataConsumer;
  result: ExampleRunResult;
}

// runDataConsumers runs each runnable consumer in trace order, feeding the
// data value in, and reports output or error per consumer in sequence.
export async function runDataConsumers(
  files: ProjectFile[],
  dataBlock: CodeBlock,
  dataFile: string,
  sampleInput: unknown,
  sink: ConsoleSink,
): Promise<ConsumerRunResult[]> {
  const consumers = findDataConsumers(files, dataBlock.name, dataFile);
  const registry = loadRegistry(files, sink);
  const dataValue = registry[dataBlock.name];
  const results: ConsumerRunResult[] = [];
  for (const consumer of consumers) {
    if (!consumer.runnable || !consumer.block) continue;
    const block = consumer.block;
    const member = consumer.memberName
      ? block.memberBlocks.find((entry) => entry.name === consumer.memberName)
      : undefined;
    const values = member
      ? sampleValues(block.inputs, sampleInput)
      : consumerExampleValues(block.inputs, dataBlock.name, dataValue, sampleInput, consumer.feedData);
    const methodValues = member
      ? consumerExampleValues(member.inputs, dataBlock.name, dataValue, sampleInput, true)
      : {};
    const result = await runExample(
      registry,
      block,
      { methodName: consumer.memberName, values, methodValues },
      consumer.file,
    );
    results.push({ consumer, result });
    sink(
      result.ok
        ? `${consumer.label}(${dataBlock.name}) -> ${displayValue(result.output)}${consumer.leadsTo.length ? ` · leads to ${consumer.leadsTo.join(", ")}` : ""}`
        : `${consumer.label}(${dataBlock.name}) failed: ${result.error}`,
    );
  }
  return results;
}

export interface ImporterEntry {
  file: string;
  names: string[];
  source: string;
  isTest: boolean;
}

// resolveImportTarget normalizes a relative import source to a project
// path without extension, so ./util.js and ../util match one target.
function resolveImportTarget(fromFile: string, source: string): string {
  if (!source.startsWith(".")) return source;
  const parts = fromFile.split("/").slice(0, -1);
  for (const part of source.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/").replace(/\.(js|jsx|ts|tsx|mjs|cjs)$/, "").replace(/\/index$/, "");
}

// findImporters lists other files importing the same module as the
// selected import block, with the names each one brings in.
export function findImporters(files: ProjectFile[], currentFile: string, importBlock: CodeBlock): ImporterEntry[] {
  if (!importBlock.source) return [];
  const target = resolveImportTarget(currentFile, importBlock.source);
  const entries: ImporterEntry[] = [];
  for (const file of files.filter((entry) => isCodePath(entry.path))) {
    for (const block of parseBlocks(file.text)) {
      if (block.kind !== "import" || !block.source) continue;
      if (file.path === currentFile && block.id === importBlock.id) continue;
      if (resolveImportTarget(file.path, block.source) !== target) continue;
      entries.push({ file: file.path, names: block.members, source: block.source, isTest: isTestPath(file.path) });
    }
  }
  return entries;
}

// adaptInput picks the value a block's single parameter asks for: a block
// like nextId(todos) receives the todos list, validateTitle(input) the object.
export function adaptInput(block: CodeBlock, input: unknown): unknown {
  if (block.inputs.length !== 1) return input;
  if (block.inputs[0] !== "input" && input && typeof input === "object" && !Array.isArray(input)) {
    const picked = (input as Record<string, unknown>)[block.inputs[0]];
    if (picked !== undefined) return picked;
  }
  return input;
}

// dependencyOrder sorts blocks so called blocks run before their callers.
export function dependencyOrder(blocks: CodeBlock[]): CodeBlock[] {
  const runnable = blocks.filter((block) => block.kind !== "import");
  const byName = new Map(runnable.map((block) => [block.name, block]));
  const ordered: CodeBlock[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (block: CodeBlock) => {
    if (state.get(block.id)) return;
    state.set(block.id, "visiting");
    for (const called of block.calls) {
      const target = byName.get(called);
      if (target && target.id !== block.id) visit(target);
    }
    state.set(block.id, "done");
    ordered.push(block);
  };
  runnable.forEach(visit);
  return ordered;
}

// StepRun is one graph run taken a block at a time, in dependency order.
export interface StepRun {
  order: CodeBlock[];
  results: RunResult[];
  snapshots: DebugSnapshot[];
  stopped: boolean; // a breakpoint pause answered stop
  next: () => Promise<RunResult | null>; // null when finished
}

// createStepRun prepares a step-through run: registry loaded once, each
// next() call runs one block with merged dependency outputs, like runGraph.
export function createStepRun(
  files: ProjectFile[],
  filePath: string,
  blocks: CodeBlock[],
  runInput: unknown,
  sink: ConsoleSink,
  debug: DebugRunOptions = {},
  collector?: PerformanceCollector,
): StepRun {
  // The plain registry only holds runnable JS files, so stepping a Vue/TS
  // file found none of its blocks ("Block notify was not found"). Those
  // step through the isolated preview registry with mocks, like a chain;
  // plain JS keeps the strict registry so load errors still surface.
  let registry: Registry;
  let probedBlockByBlock = false;
  if (isScriptPath(filePath)) {
    try {
      registry = loadRegistry(files, sink, collector);
    } catch (error) {
      // Node/package top-level code (a file read at load, say) must not
      // kill the whole graph: probe this file's blocks one by one, so
      // pure blocks light up and Node/package blocks say not probed.
      // DOM top-level code (document.getElementById) gets the same
      // treatment: element blocks skip, pure blocks still run.
      const hasDom = blocks.some((block) => domBlockReason(block, blocks));
      if (!hasDom && !browserProbeNotes(scriptFiles(files)).length) throw error;
      sink(
        `Browser probe: whole-project load stopped (${error instanceof Error ? error.message : "load failed"}); `
        + `probing ${filePath} block by block instead.`,
      );
      registry = loadPreviewRegistry(files, filePath, blocks, blocks, { collector }, sink).registry;
      probedBlockByBlock = true;
    }
    const missing = !probedBlockByBlock && blocks.some(
      (block) => block.kind !== "import" && registry[block.name] === undefined,
    );
    // DOM files probe through the preview registry: element data gets
    // inert absorbers there, instead of null from the editor page.
    const hasDom = blocks.some((block) => domBlockReason(block, blocks));
    if (missing || hasDom) {
      registry = loadPreviewRegistry(files, filePath, blocks, blocks, { collector }, sink).registry;
    }
  } else {
    registry = loadPreviewRegistry(files, filePath, blocks, blocks, { collector }, sink).registry;
  }
  const order = dependencyOrder(blocks);
  const outputs = new Map<string, unknown>();
  const results: RunResult[] = [];
  const snapshots: DebugSnapshot[] = [];
  let index = 0;
  let previous: unknown;
  const recordSnapshot = (snapshot: DebugSnapshot) => {
    const rows = watchRowsForSnapshots(
      [...snapshots, snapshot], debug.watches ?? [],
    );
    snapshot.watches = rows[rows.length - 1] ?? [];
    snapshots.push(snapshot);
    debug.onSnapshot?.(snapshot);
  };
  const stepRun: StepRun = {
    order,
    results,
    snapshots,
    stopped: false,
    async next() {
      if (index >= order.length || stepRun.stopped) return null;
      const block = order[index];
      const merged: Record<string, unknown> =
        runInput && typeof runInput === "object" && !Array.isArray(runInput)
          ? { ...(runInput as Record<string, unknown>) }
          : {};
      for (const called of block.calls) {
        const dependencyOutput = outputs.get(called);
        if (dependencyOutput && typeof dependencyOutput === "object") {
          Object.assign(merged, dependencyOutput as Record<string, unknown>);
        }
      }
      const input = runInput && typeof runInput === "object" ? merged : runInput;
      const values = input && typeof input === "object" && !Array.isArray(input)
        ? input as Record<string, unknown> : { input };
      const beforeContext = debugContext({ values, previous, blockName: block.name, file: filePath });
      const hits = matchingBreakpoints(debug.breakpoints ?? [], filePath, block, beforeContext);
      for (const hit of hits.logpoints) {
        debug.onLogpoint?.(hit, block);
        sink(hit.message);
      }
      if (hits.pauses.length > 0 && debug.onPause) {
        const snapshot = makeSnapshot({
          file: filePath, block, phase: "before", values,
          line: hits.pauses.find((hit) => hit.breakpoint.line)?.breakpoint.line,
          callPath: callPathFromBlocks(filePath, order, index),
          breakpointIds: hits.pauses.map((hit) => hit.breakpoint.id),
        });
        recordSnapshot(snapshot);
        const resume = await debug.onPause({
          reason: "breakpoint", file: filePath, block, line: snapshot.line,
          breakpoints: hits.pauses.map((hit) => hit.breakpoint), snapshot,
          message: hits.pauses[0].message,
        });
        if (resume === "stop") {
          stepRun.stopped = true;
          return null;
        }
      }
      index += 1;
      // DOM and Node/package blocks are honestly not probed here:
      // skipped with the reason, never failed on a null element or a
      // faked file/server call. Live events show their real runs.
      const domReason = domBlockReason(block, blocks);
      let result: RunResult = domReason
        ? {
          blockName: block.name, file: filePath, ok: true, input,
          output: `[not probed: ${domReason}]`, error: "", stack: "",
          durationMs: 0, skipped: domReason,
        }
        : await callBlock(registry, block.name, adaptInput(block, input), filePath);
      if (!result.ok && /is not probed in the browser/.test(result.error)) {
        result = {
          ...result, ok: true, error: "", stack: "",
          output: `[not probed: ${result.error.split(":")[0]}]`,
          skipped: result.error,
        };
      }
      results.push(result);
      if (result.ok) outputs.set(block.name, result.output);
      const stackPath = result.ok ? [] : callPathFromStack(
        result.stack, blocks.map((entry) => ({ file: filePath, block: entry })),
      );
      const callPath = stackPath.length ? stackPath : callPathFromBlocks(filePath, order, index - 1);
      const snapshot = makeSnapshot({
        file: filePath, block, phase: result.ok ? "after" : "error", values,
        output: result.output, previous, error: result.ok ? undefined : result.error,
        durationMs: result.durationMs, callPath,
        breakpointIds: hits.pauses.map((hit) => hit.breakpoint.id),
      });
      recordSnapshot(snapshot);
      sink(
        result.ok
          ? `${block.name}(${displayValue(input)}) -> ${displayValue(result.output)} (${result.durationMs.toFixed(1)} ms)`
          : `${block.name} failed: ${result.error}`,
      );
      if (!result.ok && debug.pauseOnError && debug.onPause) {
        await debug.onPause({
          reason: "error", file: filePath, block, breakpoints: [], snapshot,
          message: `${block.name} failed: ${result.error} — paused on the error snapshot.`,
        });
      }
      previous = result.output;
      return result;
    },
  };
  return stepRun;
}

// runGraph executes one file's blocks in dependency order. Each block gets
// the run input merged with outputs of blocks it calls.
export async function runGraph(
  files: ProjectFile[],
  filePath: string,
  blocks: CodeBlock[],
  runInput: unknown,
  sink: ConsoleSink,
  debug: DebugRunOptions = {},
  collector?: PerformanceCollector,
): Promise<RunResult[]> {
  const stepRun = createStepRun(files, filePath, blocks, runInput, sink, debug, collector);
  while ((await stepRun.next()) !== null) {
    // Drain the step session.
  }
  return stepRun.results;
}

// deepEqual compares JSON-shaped values.
export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || !left || !right) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (typeof left === "object") {
    const leftKeys = Object.keys(left as object);
    const rightKeys = Object.keys(right as object);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) =>
      deepEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    );
  }
  return false;
}

// assert helpers handed to function-style tests.
function assertEqual(actual: unknown, expected: unknown) {
  if (!deepEqual(actual, expected)) {
    throw new Error(`Expected ${displayValue(expected)}, got ${displayValue(actual)}`);
  }
}
function assertTrue(value: unknown) {
  if (!value) throw new Error(`Expected a true value, got ${displayValue(value)}`);
}
async function assertThrows(run: () => unknown) {
  try {
    await run();
  } catch {
    return;
  }
  throw new Error("Expected the code to throw, but it did not.");
}

// collectTests registers tests from every test file without running them.
// Supports test("block", "description", { input, expected }) and
// test("description", () => { ... }) with assert helpers in scope.
export function collectTests(files: ProjectFile[], sink: ConsoleSink): TestCase[] {
  const registry = loadRegistry(files, sink);
  const collected: TestCase[] = [];
  for (const file of files.filter((entry) => isTestPath(entry.path) && isScriptPath(entry.path))) {
    const register = (first: unknown, second: unknown, third?: unknown) => {
      if (typeof first === "string" && typeof second === "string" && third && typeof third === "object") {
        const spec = third as { input?: unknown; expected?: unknown; expectedError?: string };
        collected.push({
          file: file.path,
          blockName: first,
          description: second,
          input: spec.input,
          expected: spec.expected,
          expectedError: spec.expectedError,
        });
      } else if (typeof first === "string" && typeof second === "function") {
        collected.push({
          file: file.path,
          blockName: "",
          description: first,
          run: second as () => unknown,
        });
      }
    };
    const names = Object.keys(registry);
    const bindings = probeBindings([file]).filter(
      (binding) => !names.includes(binding.name)
        && !["test", "it", "assertEqual", "assertTrue", "assertThrows", "console"].includes(binding.name),
    );
    const factory = new Function(
      "test",
      "it",
      "assertEqual",
      "assertTrue",
      "assertThrows",
      "console",
      ...names,
      ...bindings.map((binding) => binding.name),
      `"use strict";\n${stripModuleSyntax(file.text, file.path)}`,
    );
    probeLoading = true;
    try {
      factory(
        register,
        register,
        assertEqual,
        assertTrue,
        assertThrows,
        makeConsole(sink),
        ...names.map((name) => registry[name]),
        ...bindings.map((binding) => binding.value),
      );
    } finally {
      probeLoading = false;
    }
  }
  return collected;
}

// runTests executes collected tests, spec-style against their block.
export async function runTests(
  files: ProjectFile[],
  tests: TestCase[],
  sink: ConsoleSink,
  collector?: PerformanceCollector,
): Promise<TestResult[]> {
  const registry = loadRegistry(files, sink, collector);
  const results: TestResult[] = [];
  for (const test of tests) {
    const started = performance.now();
    try {
      if (test.run) {
        await test.run();
      } else {
        const result = await callBlock(registry, test.blockName, test.input, test.file);
        if (test.expectedError) {
          if (result.ok) throw new Error(`Expected an error containing "${test.expectedError}", but it passed.`);
          if (!result.error.includes(test.expectedError)) {
            throw new Error(`Expected error containing "${test.expectedError}", got "${result.error}".`);
          }
        } else if (!result.ok) {
          throw new Error(result.error);
        } else if (!deepEqual(result.output, test.expected)) {
          throw new Error(`Expected ${displayValue(test.expected)}, got ${displayValue(result.output)}`);
        }
      }
      results.push({ test, ok: true, error: "", stack: "", durationMs: performance.now() - started });
      sink(`✓ ${test.blockName ? `${test.blockName}: ` : ""}${test.description}`);
    } catch (error) {
      const parts = errorParts(error);
      results.push({ test, ok: false, error: parts.message, stack: parts.stack, durationMs: performance.now() - started });
      sink(`✕ ${test.blockName ? `${test.blockName}: ` : ""}${test.description} — ${parts.message}`);
    }
  }
  return results;
}

// generatedInputs builds a few plausible inputs for generated-case rules.
function generatedInputs(): unknown[] {
  return [
    {},
    { title: "Generated", todos: [], id: 1, value: 1, name: "Generated" },
    { title: "", todos: [{ id: 1, title: "Generated", done: false }], id: 1, value: 0, name: "" },
  ];
}

// savedCounterexampleState reads the rule's saved counterexamples:
// plain input objects replayed first on every re-check, capped so a
// long history cannot slow checking down. A saved case is stale when
// its keys do not exactly match the inputs this check generates:
// replaying it would feed names the domain never stated (a page rule
// replaying {user: 0} against an unrelated block), so stale entries
// are reported for the caller to clear from the saved rule.
function savedCounterexampleState(
  rule: Rule,
  expectedKeys: string[],
): { valid: Record<string, unknown>[]; cleared: number } {
  if (!Array.isArray(rule.savedCounterexamples)) return { valid: [], cleared: 0 };
  const expected = [...new Set(expectedKeys)].sort();
  const valid = rule.savedCounterexamples
    .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry)
      && JSON.stringify(Object.keys(entry).sort()) === JSON.stringify(expected))
    .slice(0, 20)
    .map((entry) => structuredClone(entry));
  return { valid, cleared: rule.savedCounterexamples.length - valid.length };
}

function savedEvidence(state: { valid: Record<string, unknown>[]; cleared: number }) {
  return {
    savedCounterexamples: state.valid,
    clearedSavedCounterexamples: state.cleared,
  };
}

// BlockCaller runs one block for contract/drift/runtime cases.
// JavaScript blocks call the editor registry directly; TS/Vue blocks
// batch through the agent container's pure adapter, so generated and
// bounded cases are one or a few requests, not one per input.
// prefetch returns the not-checked reason when the block cannot run
// at all (impure, imports, agent down), "" when it can.
interface BlockCaller {
  description: string; // "" for the registry, else how it ran
  prefetch: (inputs: unknown[]) => Promise<string>;
  call: (input: unknown) => Promise<RunResult>;
}

function registryCaller(registry: Registry, block: CodeBlock, file: string): BlockCaller {
  return {
    description: "",
    prefetch: async () => "",
    call: (input) => callBlock(registry, block.name, adaptInput(block, input), file),
  };
}

function pureCaller(
  executor: PureBlockExecutor | undefined,
  block: CodeBlock,
  file: string,
): BlockCaller {
  const cache = new Map<string, PureBlockCallResult>();
  let unavailable = executor
    ? ""
    : "the agent container is needed to run pure TypeScript/Vue blocks for contract rules; start it with docker compose --profile agent up";
  const keyFor = (input: unknown) => JSON.stringify(adaptInput(block, input)) ?? "undefined";
  const prefetch = async (inputs: unknown[]): Promise<string> => {
    if (unavailable || !executor) return unavailable;
    const missing = new Map<string, unknown>();
    for (const input of inputs) {
      const adapted = adaptInput(block, structuredClone(input));
      const key = JSON.stringify(adapted) ?? "undefined";
      if (!cache.has(key)) missing.set(key, adapted);
    }
    if (missing.size === 0) return "";
    const batch = await executor(file, block, [...missing.values()]);
    if (!batch.available) {
      unavailable = batch.reason || "pure block adapter is unavailable";
      return unavailable;
    }
    [...missing.keys()].forEach((key, index) => {
      cache.set(key, batch.results[index] ?? { ok: false, error: "pure block adapter returned no result" });
    });
    return "";
  };
  return {
    description: "pure TS/Vue adapter in the agent container",
    prefetch,
    call: async (input) => {
      const started = performance.now();
      const base = {
        blockName: block.name, file, input, output: undefined as unknown,
        error: "", stack: "", durationMs: 0,
      };
      const reason = await prefetch([input]);
      if (reason) {
        return { ...base, ok: false, error: reason, unavailable: reason, durationMs: performance.now() - started };
      }
      const result = cache.get(keyFor(input));
      if (!result) {
        const missing = "pure block adapter returned no result for this input";
        return { ...base, ok: false, error: missing, unavailable: missing, durationMs: performance.now() - started };
      }
      return {
        ...base,
        ok: result.ok,
        output: result.output,
        error: result.error ?? "",
        durationMs: performance.now() - started,
      };
    },
  };
}

// callerFor picks how one block runs: registry for JavaScript, pure
// adapter for TS/Vue functions, null for blocks that cannot run
// (data, imports, classes as a whole, other languages).
function callerFor(
  block: CodeBlock,
  registry: Registry,
  file: string,
  pureExecutor?: PureBlockExecutor,
): BlockCaller | null {
  if (block.kind === "import" || block.kind === "data") return null;
  if (!file || isScriptPath(file)) return registryCaller(registry, block, file);
  if (/\.(?:vue|tsx?|jsx?|mts|cts)$/i.test(file)
    && (block.kind === "function" || block.name.includes("."))) {
    return pureCaller(pureExecutor, block, file);
  }
  return null;
}

// contractCase runs one input and reports which clause failed, or
// "discard" when the precondition does not hold (the caller's
// obligation, not a counterexample against this block). When the rule
// states a model, the model must also predict the actual result:
// a mismatch is model drift, reported as a stale-model warning.
async function contractCase(
  rule: Rule,
  block: CodeBlock,
  caller: BlockCaller,
  input: Record<string, unknown>,
): Promise<{
  state: "held" | "discard" | "broken" | "unavailable";
  detail: string;
  drift?: boolean;
  modelResult?: unknown;
  actualResult?: unknown;
}> {
  const before = { ...input, old: structuredClone(input) };
  if (!contractHolds(rule.pre, before)) return { state: "discard", detail: "precondition did not hold" };
  if (!contractHolds(rule.invariant, before)) {
    return { state: "broken", detail: `invariant failed before the call on ${displayValue(input)}` };
  }
  const result = await caller.call(structuredClone(input));
  if (result.unavailable) return { state: "unavailable", detail: result.unavailable };
  if (!result.ok) return { state: "broken", detail: `threw on ${displayValue(input)}: ${result.error}` };
  let secondResult: unknown;
  if (rule.template === "idempotence") {
    const secondInput = block.inputs.length === 1
      ? { [block.inputs[0]]: structuredClone(result.output) }
      : result.output && typeof result.output === "object" && !Array.isArray(result.output)
        ? structuredClone(result.output as Record<string, unknown>)
        : { [block.inputs[0] ?? "value"]: structuredClone(result.output) };
    const second = await caller.call(secondInput);
    if (second.unavailable) return { state: "unavailable", detail: second.unavailable };
    if (!second.ok) {
      return { state: "broken", detail: `second application threw on ${displayValue(secondInput)}: ${second.error}` };
    }
    secondResult = second.output;
  }
  const after: Record<string, unknown> = {
    ...input,
    ...(result.output && typeof result.output === "object" && !Array.isArray(result.output)
      ? result.output as Record<string, unknown> : {}),
    result: result.output, output: result.output, old: structuredClone(input),
    result2: secondResult, secondResult,
  };
  if (!contractHolds(rule.post, after)) {
    return { state: "broken", detail: `postcondition failed on ${displayValue(input)} -> ${displayValue(result.output)}` };
  }
  if (!contractHolds(rule.invariant, after)) {
    return { state: "broken", detail: `invariant failed after the call on ${displayValue(input)} -> ${displayValue(result.output)}` };
  }
  if (rule.model?.trim()) {
    const predicted = modelResult(rule, structuredClone(input));
    if (!contractValuesEqual(predicted, result.output)) {
      return {
        state: "broken",
        drift: true,
        modelResult: predicted,
        actualResult: result.output,
        detail: `model drift (stale model warning): model predicts ${displayValue(predicted)} but ${block.name} returned ${displayValue(result.output)} on ${displayValue(input)}; the proof protects the model, not this code`,
      };
    }
  }
  return { state: "held", detail: "held" };
}

// driftCase compares only the model with the block, for proof rules:
// the postcondition is Z3's question, drift is the code question.
async function driftCase(
  rule: Rule,
  block: CodeBlock,
  caller: BlockCaller,
  input: Record<string, unknown>,
): Promise<{
  state: "held" | "discard" | "broken" | "unavailable";
  detail: string;
  modelResult?: unknown;
  actualResult?: unknown;
}> {
  const before = { ...input, old: structuredClone(input) };
  if (!contractHolds(rule.pre, before)) return { state: "discard", detail: "precondition did not hold" };
  if (!contractHolds(rule.invariant, before)) {
    return { state: "broken", detail: `invariant failed before the call on ${displayValue(input)}` };
  }
  const predicted = modelResult(rule, structuredClone(input));
  const result = await caller.call(structuredClone(input));
  if (result.unavailable) {
    return { state: "unavailable", detail: result.unavailable, modelResult: predicted };
  }
  if (!result.ok) {
    return {
      state: "broken",
      modelResult: predicted,
      detail: `model drift (stale model warning): model predicts ${displayValue(predicted)} but ${block.name} threw on ${displayValue(input)}: ${result.error}`,
    };
  }
  if (!contractValuesEqual(predicted, result.output)) {
    return {
      state: "broken",
      modelResult: predicted,
      actualResult: result.output,
      detail: `model drift (stale model warning): model predicts ${displayValue(predicted)} but ${block.name} returned ${displayValue(result.output)} on ${displayValue(input)}; the proof protects the model, not this code`,
    };
  }
  return { state: "held", detail: "model matched the block", modelResult: predicted, actualResult: result.output };
}

// runDriftGuard replays saved counterexamples first, then generated
// cases from the domain, comparing model and block each time. A
// failure is shrunk unless it came from the saved replay, which is
// reported exactly as saved so the regression case stays stable.
async function runDriftGuard(
  rule: Rule,
  block: CodeBlock,
  caller: BlockCaller,
): Promise<DriftEvidence> {
  let domain;
  try {
    domain = parseDomain(rule.domain);
    validateModel(rule);
    contractHolds(rule.pre, {}); contractHolds(rule.invariant, {});
  } catch (error) {
    const domainKeys = domain ? Object.keys(domain) : [];
    const state = domain
      ? savedCounterexampleState(
        rule,
        domainKeys.every((name) => block.inputs.includes(name))
          ? [...domainKeys, ...block.inputs]
          : domainKeys,
      )
      : undefined;
    return {
      status: "not checked", casesRun: 0, discarded: 0, replayedSavedCounterexamples: 0,
      ...(state ? savedEvidence(state) : {}),
      detail: `drift guard not checked: ${error instanceof Error ? error.message : "bad model or domain"}`,
    };
  }
  const seed = rule.seed ?? 1;
  const domainKeys = Object.keys(domain);
  const unknownKeys = domainKeys.filter((name) => !block.inputs.includes(name));
  if (unknownKeys.length) {
    const state = savedCounterexampleState(rule, domainKeys);
    return {
      status: "not checked", casesRun: 0, discarded: 0, replayedSavedCounterexamples: 0,
      ...savedEvidence(state),
      detail: `drift guard not checked: domain names ${unknownKeys.join(", ")}, but ${block.name} takes ${block.inputs.join(", ") || "no inputs"}; domain names are never substituted onto other inputs`,
    };
  }
  const state = savedCounterexampleState(rule, [...domainKeys, ...block.inputs]);
  const saved = state.valid;
  const generated = contractInputs(
    domain, block.inputs, Math.min(1000, Math.max(1, rule.cases ?? 100)), seed,
  );
  const seen = new Set(saved.map((input) => JSON.stringify(input)));
  const inputs = [
    ...saved.map((input) => ({ input, saved: true })),
    ...generated
      .filter((input) => !seen.has(JSON.stringify(input)))
      .map((input) => ({ input, saved: false })),
  ];
  const unavailable = await caller.prefetch(inputs.map((entry) => entry.input));
  if (unavailable) {
    return {
      status: "not checked", casesRun: 0, discarded: 0, replayedSavedCounterexamples: 0,
      ...savedEvidence(state),
      detail: `drift guard not checked: ${unavailable}`,
    };
  }
  let run = 0;
  let discarded = 0;
  let replayed = 0;
  for (const { input, saved: fromSaved } of inputs) {
    const outcome = await driftCase(rule, block, caller, input);
    if (outcome.state === "unavailable") {
      return {
        status: "not checked", casesRun: run, discarded,
        replayedSavedCounterexamples: replayed,
        ...savedEvidence(state),
        detail: `drift guard not checked: ${outcome.detail}`,
      };
    }
    if (outcome.state === "discard") { discarded += 1; continue; }
    run += 1;
    if (fromSaved) replayed += 1;
    if (outcome.state === "broken") {
      const counterexample = fromSaved
        ? input
        : await shrinkCounterexample(input, async (candidate) =>
          (await driftCase(rule, block, caller, candidate)).state === "broken");
      const finalOutcome = fromSaved ? outcome : await driftCase(rule, block, caller, counterexample);
      return {
        status: "broken",
        casesRun: run,
        discarded,
        replayedSavedCounterexamples: replayed,
        ...savedEvidence(state),
        detail: `${fromSaved ? "replayed saved counterexample: " : ""}${finalOutcome.detail}`,
        counterexample,
        modelResult: finalOutcome.modelResult,
        actualResult: finalOutcome.actualResult,
      };
    }
  }
  if (run === 0) {
    return {
      status: "not checked", casesRun: 0, discarded, replayedSavedCounterexamples: 0,
      ...savedEvidence(state),
      detail: `drift guard not checked: every case was discarded by the precondition (${discarded} discarded)`,
    };
  }
  return {
    status: "held",
    casesRun: run,
    discarded,
    replayedSavedCounterexamples: replayed,
    ...savedEvidence(state),
    detail: `model matched ${block.name} on ${run} generated cases (seed ${seed}${replayed ? `, including ${replayed} replayed saved counterexample${replayed === 1 ? "" : "s"}` : ""}${discarded ? `, ${discarded} discarded by precondition` : ""}); generated cases are not a proof the model always matches`,
  };
}

// checkContractRule runs generated or bounded contract cases. Saved
// counterexamples replay first; a new failure is shrunk and returned
// as evidence.savedCounterexample for the caller to persist.
async function checkContractRule(
  rule: Rule,
  block: CodeBlock,
  caller: BlockCaller,
): Promise<{ ok: boolean | null; detail: string; evidence: ProofEvidence }> {
  const bounded = rule.kind === "contract-bounded";
  const hasModel = Boolean(rule.model?.trim());
  const level = bounded
    ? hasModel ? "bounded exhaustive + model drift guard" as const : "bounded exhaustive" as const
    : hasModel ? "generated cases + model drift guard" as const : "generated cases" as const;
  let domain;
  try {
    domain = parseDomain(rule.domain);
    // Parse every clause once up front so a typo is "not checked",
    // not a stream of fake counterexamples.
    contractHolds(rule.pre, {}); contractHolds(rule.post, {}); contractHolds(rule.invariant, {});
    validateModel(rule);
  } catch (error) {
    const domainKeys = domain ? Object.keys(domain) : [];
    const state = domain
      ? savedCounterexampleState(
        rule,
        !bounded && domainKeys.every((name) => block.inputs.includes(name))
          ? [...domainKeys, ...block.inputs]
          : domainKeys,
      )
      : undefined;
    return {
      ok: null,
      detail: `not checked: ${error instanceof Error ? error.message : "bad contract"}`,
      evidence: {
        level: "not checked yet", casesRun: 0, discarded: 0,
        ...(state ? savedEvidence(state) : {}),
      },
    };
  }
  const size = domainSize(domain);
  const domainKeys = Object.keys(domain);
  const blockInputs = [...new Set(block.inputs)];
  const unknownKeys = domainKeys.filter((name) => !blockInputs.includes(name));
  if (unknownKeys.length) {
    const state = savedCounterexampleState(rule, domainKeys);
    return {
      ok: null,
      detail: `not checked: domain names ${unknownKeys.join(", ")}, but ${block.name} takes ${blockInputs.join(", ") || "no inputs"}; domain names are never substituted onto other inputs`,
      evidence: {
        level: "not checked yet", casesRun: 0, discarded: 0, domainSize: bounded ? size : undefined,
        ...savedEvidence(state),
      },
    };
  }
  if (bounded && (domainKeys.length === 0 || size > 10000
    || domainKeys.length !== blockInputs.length)) {
    const state = savedCounterexampleState(rule, domainKeys);
    return {
      ok: null,
      detail: domainKeys.length === 0 || domainKeys.length !== blockInputs.length
        ? "not checked: bounded checking needs a domain naming every input's values or range"
        : `not checked: domain has ${size} combinations, over the 10000 cap; narrow it or use generated cases`,
      evidence: {
        level: "not checked yet", casesRun: 0, discarded: 0, domainSize: size,
        ...savedEvidence(state),
      },
    };
  }
  const seed = rule.seed ?? 1;
  const state = savedCounterexampleState(
    rule, bounded ? domainKeys : [...domainKeys, ...blockInputs],
  );
  const saved = state.valid;
  const fresh = bounded
    ? boundedInputs(domain)
    : contractInputs(domain, block.inputs, Math.min(1000, Math.max(1, rule.cases ?? 100)), seed);
  const seen = new Set(saved.map((input) => JSON.stringify(input)));
  const inputs = [
    ...saved.map((input) => ({ input, saved: true })),
    ...fresh
      .filter((input) => !seen.has(JSON.stringify(input)))
      .map((input) => ({ input, saved: false })),
  ];
  const unavailable = await caller.prefetch(inputs.map((entry) => entry.input));
  if (unavailable) {
    return {
      ok: null,
      detail: `not checked: ${unavailable}`,
      evidence: {
        level: "not checked yet", casesRun: 0, discarded: 0, seed,
        domainSize: bounded ? size : undefined, ...savedEvidence(state),
      },
    };
  }
  let run = 0;
  let discarded = 0;
  let replayed = 0;
  for (const { input, saved: fromSaved } of inputs) {
    const outcome = await contractCase(rule, block, caller, input);
    if (outcome.state === "unavailable") {
      return {
        ok: null,
        detail: `not checked: ${outcome.detail}`,
        evidence: {
          level: "not checked yet", casesRun: run, discarded, seed,
          domainSize: bounded ? size : undefined, ...savedEvidence(state),
        },
      };
    }
    if (outcome.state === "discard") { discarded += 1; continue; }
    run += 1;
    if (fromSaved) replayed += 1;
    if (outcome.state === "broken") {
      const counterexample = fromSaved
        ? input
        : await shrinkCounterexample(input, async (candidate) =>
          (await contractCase(rule, block, caller, candidate)).state === "broken");
      const finalOutcome = fromSaved ? outcome : await contractCase(rule, block, caller, counterexample);
      return {
        ok: false,
        detail: `${fromSaved ? "replayed saved counterexample: " : ""}${finalOutcome.detail} (${fromSaved ? "saved case" : "shrunk counterexample"}; seed ${seed})`,
        evidence: {
          level: finalOutcome.drift && !bounded ? "model drift (generated cases)" : level,
          casesRun: run, discarded, seed, domainSize: bounded ? size : undefined,
          counterexample, originalCounterexample: input,
          savedCounterexample: counterexample,
          ...savedEvidence(state),
          replayedSavedCounterexamples: replayed,
          warning: finalOutcome.drift ? "stale model: update the model or the code, then re-check both" : undefined,
          drift: hasModel ? {
            status: finalOutcome.drift ? "broken" : "held",
            casesRun: run, discarded, replayedSavedCounterexamples: replayed,
            ...savedEvidence(state),
            detail: finalOutcome.drift ? finalOutcome.detail : "model matched until the contract failure",
            counterexample: finalOutcome.drift ? counterexample : undefined,
            modelResult: finalOutcome.modelResult,
            actualResult: finalOutcome.actualResult,
          } : undefined,
        },
      };
    }
  }
  if (run === 0) {
    return {
      ok: null,
      detail: `not checked: every case was discarded by the precondition (${discarded} discarded)`,
      evidence: {
        level: "not checked yet", casesRun: 0, discarded, seed,
        domainSize: bounded ? size : undefined, ...savedEvidence(state),
      },
    };
  }
  const replayNote = replayed
    ? `, including ${replayed} replayed saved counterexample${replayed === 1 ? "" : "s"}`
    : "";
  return {
    ok: true,
    detail: (bounded
      ? `held on all ${run} domain combinations${replayNote}${discarded ? ` (${discarded} discarded by precondition)` : ""}${hasModel ? "; model matched the block on every case" : ""}`
      : `held on ${run} generated cases (seed ${seed}${replayNote}${discarded ? `, ${discarded} discarded by precondition` : ""})${hasModel ? "; model matched the block on those cases" : ""}; not a proof`)
      + (caller.description ? `; ran through the ${caller.description}` : ""),
    evidence: {
      level, casesRun: run, discarded, seed, domainSize: bounded ? size : undefined,
      ...savedEvidence(state),
      replayedSavedCounterexamples: replayed,
      drift: hasModel ? {
        status: "held", casesRun: run, discarded, replayedSavedCounterexamples: replayed,
        ...savedEvidence(state),
        detail: bounded
          ? "model matched the block on every domain combination"
          : "model matched the block on the generated cases; that is not a proof it always matches",
      } : undefined,
    },
  };
}

// checkProofRule first tries the code-body adapter: a simple pure
// JS/TS/Vue function is translated to an SMT obligation and Z3 checks
// the code itself, inside the stated subset. Unsupported bodies fall
// back to the stated model plus generated drift guard. Only unsat
// earns a proof label, and the label says which thing was proved.
async function checkProofRule(
  rule: Rule,
  proofChecker?: ProofChecker,
  block?: CodeBlock,
  caller?: BlockCaller,
  file = "",
  sources: CodeProofSource[] = [],
): Promise<{ ok: boolean | null; detail: string; evidence: ProofEvidence }> {
  const seed = rule.seed ?? 1;
  const fileLanguage = ruleLanguageForPath(file);
  let codeReason = "";
  if (block && (!fileLanguage || ["javascript", "typescript", "vue"].includes(fileLanguage))) {
    try {
      const domain = parseDomain(rule.domain);
      const translation = translateCodeBody(
        { name: block.name, code: block.code, inputs: block.inputs }, sources, domain,
      );
      const obligation = proofObligation({
        ...rule, model: translation.model, resultFields: translation.resultFields,
      });
      const codeProof = {
        status: "translated" as const,
        detail: `translated ${block.name} from its code body (${translation.subset})`
          + (translation.helpers.length
            ? `; inlined same-file ${translation.helpers.join(", ")}` : ""),
        model: translation.model
          ?? Object.entries(translation.resultFields ?? {})
            .map(([field, value]) => `result.${field} == ${value}`).join("; "),
        helpers: translation.helpers,
        subset: translation.subset,
      };
      const savedState = savedCounterexampleState(rule, Object.keys(domain));
      const cleared = {
        savedCounterexamples: [] as Record<string, unknown>[],
        clearedSavedCounterexamples: (rule.savedCounterexamples?.length ?? 0),
      };
      void savedState;
      if (!proofChecker) {
        return {
          ok: null,
          detail: `not checked: code-body proof obligation exported, but no solver is connected. ${codeProof.detail}`,
          evidence: {
            level: "not checked yet", casesRun: 0, discarded: 0, seed,
            obligation, codeProof,
          },
        };
      }
      const answer = await proofChecker(obligation);
      if (answer.status === "unsat") {
        return {
          ok: true,
          detail: `Z3 found no counterexample in the translated code body of ${block.name} (unsat). ${codeProof.detail}. The proof covers that subset, not full JavaScript semantics.`,
          evidence: {
            level: "proof checked (code subset)", casesRun: 0, discarded: 0,
            seed, obligation, checker: "Z3", ...cleared,
            codeProof: { ...codeProof, status: "proved" },
          },
        };
      }
      if (answer.status === "sat") {
        return {
          ok: false,
          detail: `Z3 found a counterexample in the code body of ${block.name}${answer.model ? `: ${answer.model}` : ""}. ${codeProof.detail}`,
          evidence: {
            level: "proof checked (code subset)", casesRun: 0, discarded: 0,
            seed, obligation, checker: "Z3", counterexample: answer.model,
            codeProof: { ...codeProof, status: "counterexample" },
          },
        };
      }
      return {
        ok: null,
        detail: `not checked: solver answered ${answer.status}${answer.detail ? ` (${answer.detail})` : ""} for the translated code body of ${block.name}. ${codeProof.detail}`,
        evidence: {
          level: "not checked yet", casesRun: 0, discarded: 0, seed,
          obligation, checker: "Z3",
          codeProof: { ...codeProof, status: "unknown" },
        },
      };
    } catch (error) {
      codeReason = error instanceof Error ? error.message : "code body could not be translated";
    }
  } else if (block && fileLanguage) {
    codeReason = `code-body proof covers simple pure JavaScript/TypeScript/Vue functions; ${ruleLanguageLabel(fileLanguage)} code bodies are not translated yet`;
  }
  if (!rule.model?.trim()) {
    let state: { valid: Record<string, unknown>[]; cleared: number } | undefined;
    try {
      state = savedCounterexampleState(rule, Object.keys(parseDomain(rule.domain)));
    } catch {
      state = undefined;
    }
    return {
      ok: null,
      detail: `not checked: ${codeReason || "this proof rule is not tied to one block, so no code body can be translated"}. Fix: add the rule to a simple pure JS/TS/Vue block, or state a result model for the model proof plus drift guard.`,
      evidence: {
        level: "not checked yet", casesRun: 0, discarded: 0, seed,
        ...(state ? savedEvidence(state) : {}),
        codeProof: codeReason
          ? { status: "unsupported", detail: codeReason } : undefined,
      },
    };
  }
  const checked = await checkModelProofRule(rule, proofChecker, block, caller, file);
  if (!codeReason) return checked;
  return {
    ...checked,
    detail: `${checked.detail}; code-body proof not used: ${codeReason}`,
    evidence: {
      ...checked.evidence,
      codeProof: { status: "unsupported", detail: codeReason },
    },
  };
}

// checkModelProofRule is the stated-model path: Z3 proves the model,
// the generated drift guard compares the model with the actual code.
// Unsat with drift broken is a failure (stale model), and unsat with
// drift unchecked is not a pass for the code.
async function checkModelProofRule(
  rule: Rule,
  proofChecker?: ProofChecker,
  block?: CodeBlock,
  caller?: BlockCaller,
  file = "",
): Promise<{ ok: boolean | null; detail: string; evidence: ProofEvidence }> {
  void file;
  const seed = rule.seed ?? 1;
  let drift: DriftEvidence;
  if (!block || !caller || !rule.model?.trim()) {
    let state: { valid: Record<string, unknown>[]; cleared: number } | undefined;
    try {
      state = savedCounterexampleState(rule, Object.keys(parseDomain(rule.domain)));
    } catch {
      state = undefined;
    }
    drift = {
      status: "not checked", casesRun: 0, discarded: 0, replayedSavedCounterexamples: 0,
      ...(state ? savedEvidence(state) : {}),
      detail: !block || !caller
        ? "drift guard not checked: this proof rule is not tied to one runnable block, so the model was not compared with code"
        : "drift guard not checked: no result model to compare with the block",
    };
  } else {
    drift = await runDriftGuard(rule, block, caller);
  }
  const driftEvidence = {
    drift,
    replayedSavedCounterexamples: drift.replayedSavedCounterexamples,
    savedCounterexample: drift.counterexample,
    savedCounterexamples: drift.savedCounterexamples,
    clearedSavedCounterexamples: drift.clearedSavedCounterexamples,
    warning: drift.status === "broken"
      ? "stale model: update the model or the code, then re-check both"
      : drift.status === "not checked"
        ? "stale-model warning: the model has not been compared with the code"
        : undefined,
  };

  let obligation: string;
  try {
    obligation = proofObligation(rule);
  } catch (error) {
    if (drift.status === "broken") {
      return {
        ok: false,
        detail: drift.detail,
        evidence: {
          level: "model drift (generated cases)", casesRun: drift.casesRun,
          discarded: drift.discarded, seed, counterexample: drift.counterexample,
          ...driftEvidence,
        },
      };
    }
    return {
      ok: null,
      detail: `not checked: ${error instanceof Error ? error.message : "no obligation"}. ${drift.detail}`,
      evidence: {
        level: "not checked yet", casesRun: drift.casesRun,
        discarded: drift.discarded, seed, ...driftEvidence,
      },
    };
  }
  if (!proofChecker) {
    if (drift.status === "broken") {
      return {
        ok: false,
        detail: drift.detail,
        evidence: {
          level: "model drift (generated cases)", casesRun: drift.casesRun,
          discarded: drift.discarded, seed, obligation,
          counterexample: drift.counterexample, ...driftEvidence,
        },
      };
    }
    return {
      ok: null,
      detail: `not checked: proof obligation exported, but no solver is connected. ${drift.detail}`,
      evidence: {
        level: "not checked yet", casesRun: drift.casesRun,
        discarded: drift.discarded, seed, obligation, ...driftEvidence,
      },
    };
  }
  const answer = await proofChecker(obligation);
  if (answer.status === "unsat") {
    if (drift.status === "broken") {
      return {
        ok: false,
        detail: `Z3 proved the stated model (unsat), but ${drift.detail}`,
        evidence: {
          level: "model drift (generated cases)", casesRun: drift.casesRun,
          discarded: drift.discarded, seed, obligation, checker: "Z3",
          counterexample: drift.counterexample, ...driftEvidence,
        },
      };
    }
    if (drift.status === "held") {
      return {
        ok: true,
        detail: `Z3 found no counterexample to the stated result model (unsat), and the ${drift.detail}. The proof covers the model; the drift guard covers the sampled code cases.`,
        evidence: {
          level: "proof checked (model) + generated drift guard",
          casesRun: drift.casesRun, discarded: drift.discarded, seed,
          obligation, checker: "Z3", ...driftEvidence,
        },
      };
    }
    return {
      ok: null,
      detail: `Z3 proved the stated model (unsat), but this is not a pass for the code: ${drift.detail}`,
      evidence: {
        level: "proof checked (model)", casesRun: drift.casesRun,
        discarded: drift.discarded, seed, obligation, checker: "Z3",
        ...driftEvidence,
      },
    };
  }
  if (answer.status === "sat") {
    return {
      ok: false,
      detail: `Z3 found a counterexample to the stated model${answer.model ? `: ${answer.model}` : ""}${drift.status === "broken" ? `. Also ${drift.detail}` : ""}`,
      evidence: {
        level: "proof checked (model)", casesRun: drift.casesRun,
        discarded: drift.discarded, seed, obligation, checker: "Z3",
        counterexample: drift.counterexample ?? answer.model,
        ...driftEvidence,
      },
    };
  }
  if (drift.status === "broken") {
    return {
      ok: false,
      detail: drift.detail,
      evidence: {
        level: "model drift (generated cases)", casesRun: drift.casesRun,
        discarded: drift.discarded, seed, obligation, checker: "Z3",
        counterexample: drift.counterexample, ...driftEvidence,
      },
    };
  }
  return {
    ok: null,
    detail: `not checked: solver answered ${answer.status}${answer.detail ? ` (${answer.detail})` : ""}. ${drift.detail}`,
    evidence: {
      level: "not checked yet", casesRun: drift.casesRun,
      discarded: drift.discarded, seed, obligation, checker: "Z3",
      ...driftEvidence,
    },
  };
}

// lineSnippet trims one source line for a rule location, capped so a
// minified line cannot flood the result or the agent's context.
function lineSnippet(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
}

// blockRuleLocation points at a block's first line, for broken rules
// with no finer place (runtime, contract, proof drift).
function blockRuleLocation(file: string, block: CodeBlock): RuleLocation {
  return {
    file, line: block.startLine, column: 0,
    snippet: lineSnippet(block.code.split("\n")[0] ?? ""),
  };
}

// patternLocations finds every occurrence of pattern in source files,
// in path order. Whole file text is scanned, so code outside parsed
// blocks (Vue setup, top-level statements) counts.
function patternLocations(files: ProjectFile[], pattern: string): RuleLocation[] {
  const locations: RuleLocation[] = [];
  for (const file of files) {
    let from = 0;
    for (;;) {
      const at = file.text.indexOf(pattern, from);
      if (at < 0) break;
      const before = file.text.slice(0, at);
      const lineStart = before.lastIndexOf("\n") + 1;
      const lineEnd = file.text.indexOf("\n", at);
      locations.push({
        file: file.path,
        line: before.split("\n").length,
        column: at - lineStart,
        snippet: lineSnippet(file.text.slice(
          lineStart, lineEnd < 0 ? file.text.length : lineEnd,
        )),
      });
      from = at + pattern.length;
    }
  }
  return locations;
}

// locationSummary names the first locations and counts the rest, so a
// pattern used everywhere does not flood the result line.
function locationSummary(locations: RuleLocation[]): string {
  const shown = locations.slice(0, 8)
    .map((location) => `${location.file}:${location.line}`).join(", ");
  const rest = locations.length - 8;
  return rest > 0 ? `${shown}, and ${rest} more` : shown;
}

// cappedLocations keeps the first places for Show buttons; the total
// count rides along so "and N more" stays honest.
function cappedLocations(locations: RuleLocation[]): {
  locations: RuleLocation[]; locationCount: number;
} {
  return { locations: locations.slice(0, 50), locationCount: locations.length };
}

// checkProjectStaticRule scans all project source text for one static
// rule. Must-contain holds when the text appears somewhere in the
// project; must-not-contain holds when it appears nowhere. No pattern
// or no source files is not checked, never held.
function checkProjectStaticRule(
  rule: Rule,
  sourceFiles: ProjectFile[],
): { ok: boolean | null; detail: string; locations?: RuleLocation[]; locationCount?: number } {
  if (!rule.pattern) {
    return { ok: null, detail: "not checked: set the text this rule looks for" };
  }
  const byPath = new Map<string, ProjectFile>();
  for (const file of sourceFiles) {
    if (isRuleSourcePath(file.path)
      && ruleAppliesToLanguage(rule, ruleLanguageForPath(file.path))) {
      byPath.set(file.path, file);
    }
  }
  const scanned = [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
  if (scanned.length === 0) {
    const scoped = normalizeRuleLanguage(rule.language);
    return {
      ok: null,
      detail: scoped
        ? `not checked: no ${ruleLanguageLabel(scoped)} source files to scan for this ${ruleLanguageLabel(scoped)}-scoped rule`
        : "not checked: no project source files to scan",
    };
  }
  const locations = patternLocations(scanned, rule.pattern);
  const fileCount = `${scanned.length} source file${scanned.length === 1 ? "" : "s"}`;
  if (rule.kind === "static-contains") {
    return locations.length
      ? { ok: true, detail: `found "${rule.pattern}" at ${locationSummary(locations)} (scanned ${fileCount})`, ...cappedLocations(locations) }
      : { ok: false, detail: `"${rule.pattern}" not found in ${fileCount}` };
  }
  return locations.length
    ? { ok: false, detail: `found forbidden "${rule.pattern}" at ${locationSummary(locations)} (scanned ${fileCount})`, ...cappedLocations(locations) }
    : { ok: true, detail: `no "${rule.pattern}" in ${fileCount}` };
}

// invalidRuleOutcome is the not-checked result for a rule definition
// with errors. No code runs: a broken definition must not manufacture
// a held/broken verdict. Stale saved counterexamples are pruned here
// too, so the screenshot's {user: 0} cannot keep replaying.
function invalidRuleOutcome(
  rule: Rule,
  issues: RuleValidationIssue[],
  expectedSavedKeys: string[],
): { ok: null; detail: string; evidence: ProofEvidence; validationIssues: RuleValidationIssue[] } {
  const state = savedCounterexampleState(rule, expectedSavedKeys);
  return {
    ok: null,
    detail: `not checked: rule definition needs fixing. ${formatRuleValidationIssues(ruleValidationErrors(issues))}`
      + (state.cleared ? ` ${state.cleared} stale saved counterexample${state.cleared === 1 ? "" : "s"} cleared.` : ""),
    evidence: {
      level: "not checked yet", casesRun: 0, discarded: 0,
      ...savedEvidence(state), validationIssues: issues,
    },
    validationIssues: issues,
  };
}

function savedKeysForRule(rule: Rule, blockInputs: string[] = []): string[] {
  try {
    return [...Object.keys(parseDomain(rule.domain)), ...blockInputs];
  } catch {
    return blockInputs;
  }
}

// withValidationWarnings keeps definition warnings on a checked
// result without changing its verdict.
function withValidationWarnings<T extends { detail: string; evidence?: ProofEvidence }>(
  checked: T,
  issues: RuleValidationIssue[],
): T & { validationIssues?: RuleValidationIssue[] } {
  if (!issues.length) return checked;
  const warnings = issues.filter((issue) => issue.severity === "warning");
  return {
    ...checked,
    detail: warnings.length
      ? `${checked.detail}; definition warning: ${formatRuleValidationIssues(warnings)}`
      : checked.detail,
    evidence: checked.evidence ? { ...checked.evidence, validationIssues: issues } : checked.evidence,
    validationIssues: issues,
  };
}

// checkOneRule checks one rule against one block. JavaScript blocks
// run in the editor registry; TS/Vue pure functions run through the
// agent container adapter. Impure blocks, imports, and side effects
// report not checked with the adapter's reason, never a false break.
async function checkOneRuleUnchecked(
  rule: Rule,
  block: CodeBlock,
  registry: Registry,
  runInput: unknown,
  proofChecker?: ProofChecker,
  file = "",
  pureExecutor?: PureBlockExecutor,
  sources: CodeProofSource[] = [],
): Promise<{
  ok: boolean | null; detail: string; evidence?: ProofEvidence;
  locations?: RuleLocation[]; locationCount?: number;
}> {
  const blockLocation = file ? [blockRuleLocation(file, block)] : undefined;
  if (rule.kind === "contract-proof") {
    const caller = callerFor(block, registry, file, pureExecutor) ?? undefined;
    const checked = await checkProofRule(rule, proofChecker, block, caller, file, sources);
    return checked.ok === false && blockLocation
      ? { ...checked, locations: blockLocation, locationCount: 1 } : checked;
  }
  if (rule.kind === "static-contains" || rule.kind === "static-forbids") {
    if (!rule.pattern) {
      return { ok: null, detail: "not checked: set the text this rule looks for" };
    }
    const locations = patternLocations(
      [{ path: file || block.name, text: "\n".repeat(Math.max(0, block.startLine - 1)) + block.code }],
      rule.pattern,
    );
    if (rule.kind === "static-contains") {
      return locations.length
        ? { ok: true, detail: `code contains "${rule.pattern}" at ${locationSummary(locations)}`, ...cappedLocations(locations) }
        : { ok: false, detail: `code does not contain "${rule.pattern}"`, locations: blockLocation, locationCount: blockLocation?.length };
    }
    return locations.length
      ? { ok: false, detail: `code contains forbidden "${rule.pattern}" at ${locationSummary(locations)}`, ...cappedLocations(locations) }
      : { ok: true, detail: `code avoids "${rule.pattern}"` };
  }
  if (block.kind === "import") return { ok: true, detail: "import box, nothing to run" };
  const caller = callerFor(block, registry, file, pureExecutor);
  if (!caller) {
    return {
      ok: null,
      detail: file && !isScriptPath(file)
        ? `not checked: ${block.name} in ${file} is not a pure function the adapter can run`
        : `not checked: ${block.name} is not a runnable function`,
    };
  }
  if (rule.kind === "contract-generated" || rule.kind === "contract-bounded") {
    return checkContractRule(rule, block, caller);
  }
  if (rule.kind === "runtime-no-throw") {
    const result = await caller.call(runInput ?? {});
    if (result.unavailable) return { ok: null, detail: `not checked: ${result.unavailable}` };
    if (!result.ok) return { ok: false, detail: `threw: ${result.error}` };
    if (rule.pattern && !(result.output && typeof result.output === "object" && rule.pattern in result.output)) {
      return { ok: false, detail: `output has no "${rule.pattern}"` };
    }
    return { ok: true, detail: "ran without throwing" };
  }
  const unavailable = await caller.prefetch(generatedInputs());
  if (unavailable) return { ok: null, detail: `not checked: ${unavailable}` };
  for (const input of generatedInputs()) {
    const result = await caller.call(input);
    if (result.unavailable) return { ok: null, detail: `not checked: ${result.unavailable}` };
    if (!result.ok) return { ok: false, detail: `threw on ${displayValue(input)}: ${result.error}` };
    if (rule.pattern && !(result.output && typeof result.output === "object" && rule.pattern in result.output)) {
      return { ok: false, detail: `output for ${displayValue(input)} has no "${rule.pattern}"` };
    }
  }
  return { ok: true, detail: `held on ${generatedInputs().length} generated inputs` };
}

// checkOneRule validates the definition against this block first.
// Errors block checking; warnings ride along on the checked result.
async function checkOneRule(
  rule: Rule,
  block: CodeBlock,
  registry: Registry,
  runInput: unknown,
  proofChecker?: ProofChecker,
  file = "",
  pureExecutor?: PureBlockExecutor,
  sources: CodeProofSource[] = [],
): Promise<{
  ok: boolean | null; detail: string; evidence?: ProofEvidence;
  locations?: RuleLocation[]; locationCount?: number;
  validationIssues?: RuleValidationIssue[];
}> {
  const issues = validateRuleDefinition(rule, {
    scope: "block", blockName: block.name, blockInputs: block.inputs,
    fileLanguage: ruleLanguageForPath(file),
  });
  if (ruleValidationErrors(issues).length) {
    return invalidRuleOutcome(rule, issues, savedKeysForRule(rule, block.inputs));
  }
  const checked = await checkOneRuleUnchecked(
    rule, block, registry, runInput, proofChecker, file, pureExecutor, sources,
  );
  return withValidationWarnings(checked, issues);
}

// checkRules checks block rules per block and project rules once each,
// aggregated into one Held/Broken/Unchecked result. files is the
// runnable JavaScript set for the registry; options.sourceFiles is
// every project source file, which project static rules scan as whole
// text (Vue/TS and code outside blocks included). Without it, files
// doubles as the source set. options.pureExecutor runs TS/Vue pure
// functions in the agent container for contract/runtime rules.
export async function checkRules(
  files: ProjectFile[],
  blocksByFile: { file: string; blocks: CodeBlock[] }[],
  blockRules: Record<string, Rule[]>,
  projectRules: Rule[],
  runInput: unknown,
  sink: ConsoleSink,
  proofChecker?: ProofChecker,
  options: { sourceFiles?: ProjectFile[]; pureExecutor?: PureBlockExecutor } = {},
): Promise<RuleResult[]> {
  // Load the registry lazily, only for rules that run code. Static
  // rules scan text, so Node/CommonJS top-level code (require, server
  // startup) must not crash them. A failed load leaves runtime rules
  // not checked, never held.
  let registry: Registry | null = null;
  const getRegistry = (): Registry => {
    if (!registry) {
      try { registry = loadRegistry(files, sink); }
      catch { registry = {}; }
    }
    return registry;
  };
  const results: RuleResult[] = [];
  // Same-file sources for the code-body proof adapter: every block in
  // the file (helpers/constants) plus the whole file text, so a block
  // record with empty code still finds its function body.
  const sourceTextByPath = new Map<string, string>();
  for (const file of [...files, ...(options.sourceFiles ?? [])]) {
    if (!sourceTextByPath.has(file.path)) sourceTextByPath.set(file.path, file.text);
  }
  const sourcesForFile = (file: string): CodeProofSource[] => {
    const entry = blocksByFile.find((candidate) => candidate.file === file);
    const sources: CodeProofSource[] = (entry?.blocks ?? [])
      .map((block) => ({ name: block.name, code: block.code, inputs: block.inputs }));
    const text = sourceTextByPath.get(file);
    if (text) sources.push({ name: "", code: text });
    return sources;
  };
  for (const { file, blocks } of blocksByFile) {
    for (const block of blocks) {
      const rules = blockRules[`${file}::${block.name}`] ?? [];
      for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
        const rule = rules[ruleIndex];
        const identity = { file, ruleIndex, ruleKey: `${file}::${block.name}` };
        if (rule.enabled === false) {
          results.push({
            rule, scope: block.name, ...identity, ok: null, label: "disabled",
            detail: "skipped: rule is off",
          });
          continue;
        }
        const checked = await checkOneRule(rule, block, rule.kind.startsWith("static") ? {} : getRegistry(), runInput, proofChecker, file, options.pureExecutor, sourcesForFile(file));
        results.push({
          rule, scope: block.name, ...identity, ok: checked.ok,
          label: checked.evidence?.level ?? ruleLabels[rule.kind],
          detail: checked.detail, evidence: checked.evidence,
          validationIssues: checked.validationIssues,
          locations: checked.locations ?? (checked.ok === false
            ? [blockRuleLocation(file, block)] : undefined),
          locationCount: checked.locationCount
            ?? (checked.ok === false ? 1 : undefined),
        });
      }
    }
  }
  // Runtime project rules aggregate over runnable JavaScript blocks
  // plus TS/Vue pure functions; static and proof rules are checked
  // once, not once per block. Contract project rules only aggregate
  // blocks whose inputs match the rule domain, so a page rule does
  // not run against every unrelated function in the project.
  const everyBlock = blocksByFile
    .filter((entry) => !isTestPath(entry.file))
    .flatMap((entry) => entry.blocks.map((block) => ({ file: entry.file, block })))
    .filter(({ file, block }) => block.kind !== "import"
      && (isScriptPath(file) || block.kind === "function" || block.name.includes(".")));
  for (let ruleIndex = 0; ruleIndex < projectRules.length; ruleIndex += 1) {
    const rule = projectRules[ruleIndex];
    const identity = { ruleIndex, ruleKey: "project" };
    if (rule.enabled === false) {
      results.push({
        rule, scope: "project", ...identity, ok: null, label: "disabled",
        detail: "skipped: rule is off",
      });
      continue;
    }
    const validationIssues = validateRuleDefinition(rule, { scope: "project" });
    if (ruleValidationErrors(validationIssues).length) {
      const invalid = invalidRuleOutcome(rule, validationIssues, savedKeysForRule(rule));
      results.push({
        rule, scope: "project", ...identity, ok: null, label: "not checked yet",
        detail: invalid.detail, evidence: invalid.evidence,
        validationIssues,
      });
      continue;
    }
    if (rule.kind === "static-contains" || rule.kind === "static-forbids") {
      const checked = withValidationWarnings(
        checkProjectStaticRule(rule, options.sourceFiles ?? files), validationIssues,
      );
      results.push({
        rule, scope: "project", ...identity, ok: checked.ok,
        label: ruleLabels[rule.kind], detail: checked.detail,
        locations: checked.locations, locationCount: checked.locationCount,
        validationIssues: checked.validationIssues,
      });
      continue;
    }
    if (rule.kind === "contract-proof") {
      let domainKeys: string[] = [];
      try { domainKeys = Object.keys(parseDomain(rule.domain)); } catch { domainKeys = []; }
      const proofCandidates = domainKeys.length
        ? everyBlock.filter(({ file, block }) => {
          const inputs = [...new Set(block.inputs)];
          return inputs.length === domainKeys.length
            && inputs.every((name) => domainKeys.includes(name))
            && ruleAppliesToLanguage(rule, ruleLanguageForPath(file));
        })
        : [];
      if (proofCandidates.length === 0) {
        const checked = withValidationWarnings(
          await checkProofRule(rule, proofChecker), validationIssues,
        );
        results.push({
          rule, scope: "project", ...identity, ok: checked.ok,
          label: checked.evidence?.level ?? ruleLabels[rule.kind],
          detail: domainKeys.length && !rule.model?.trim()
            ? `${checked.detail} No block takes exactly the domain inputs ${domainKeys.join(", ")}${rule.language ? ` in ${ruleLanguageLabel(normalizeRuleLanguage(rule.language) ?? "")}` : ""}.`
            : checked.detail,
          evidence: checked.evidence,
          validationIssues: checked.validationIssues,
        });
        continue;
      }
      const outcomes = [];
      for (const { file, block } of proofCandidates) {
        const caller = callerFor(block, getRegistry(), file, options.pureExecutor) ?? undefined;
        outcomes.push({
          file, block,
          checked: await checkProofRule(
            rule, proofChecker, block, caller, file, sourcesForFile(file),
          ),
        });
      }
      const broken = outcomes.filter((outcome) => outcome.checked.ok === false);
      const unchecked = outcomes.filter((outcome) => outcome.checked.ok === null);
      const held = outcomes.filter((outcome) => outcome.checked.ok === true);
      const allCode = held.length === outcomes.length
        && held.every((outcome) => outcome.checked.evidence.level === "proof checked (code subset)");
      const first = broken[0] ?? unchecked[0] ?? held[0];
      const aggregate = withValidationWarnings({
        detail: broken.length
          ? `broken by ${broken.map((outcome) => outcome.block.name).join(", ")}: ${broken[0].checked.detail}`
          : unchecked.length
            ? `not checked on ${unchecked.map((outcome) => outcome.block.name).join(", ")}: ${unchecked[0].checked.detail}`
              + (held.length ? `; held on ${held.map((outcome) => outcome.block.name).join(", ")}` : "")
            : allCode
              ? `proof checked (code subset) on ${held.map((outcome) => outcome.block.name).join(", ")}: ${held[0].checked.detail}`
              : `held on ${held.map((outcome) => outcome.block.name).join(", ")}: ${held[0].checked.detail}`,
        evidence: first.checked.evidence,
      }, validationIssues);
      results.push({
        rule, scope: "project", ...identity,
        ok: broken.length ? false : unchecked.length ? null : true,
        label: allCode ? "proof checked (code subset)"
          : first.checked.evidence.level ?? ruleLabels[rule.kind],
        detail: aggregate.detail, evidence: aggregate.evidence,
        validationIssues: aggregate.validationIssues,
        locations: broken.length
          ? broken.map((outcome) => blockRuleLocation(outcome.file, outcome.block))
          : undefined,
        locationCount: broken.length || undefined,
      });
      continue;
    }
    let candidates = everyBlock.filter(({ file }) =>
      ruleAppliesToLanguage(rule, ruleLanguageForPath(file)));
    if (rule.kind === "contract-generated" || rule.kind === "contract-bounded") {
      let domainKeys: string[];
      try {
        domainKeys = Object.keys(parseDomain(rule.domain));
      } catch (error) {
        results.push({
          rule, scope: "project", ...identity, ok: null, label: "not checked yet",
          detail: `not checked: ${error instanceof Error ? error.message : "bad domain"}`,
          evidence: { level: "not checked yet", casesRun: 0, discarded: 0 },
        });
        continue;
      }
      if (domainKeys.length === 0) {
        const state = savedCounterexampleState(rule, domainKeys);
        results.push({
          rule, scope: "project", ...identity, ok: null, label: "not checked yet",
          detail: "not checked: a project contract rule needs a domain naming the exact block inputs it promises about",
          evidence: {
            level: "not checked yet", casesRun: 0, discarded: 0,
            ...savedEvidence(state), validationIssues,
          },
          validationIssues,
        });
        continue;
      }
      // Exact names only: a page domain matches a block taking page,
      // never a generic input/data/options/props parameter or an
      // unrelated user parameter. Those match only when the domain
      // itself names input/data/options/props/user.
      candidates = candidates.filter(({ block }) => {
        const inputs = [...new Set(block.inputs)];
        return inputs.length === domainKeys.length
          && inputs.every((name) => domainKeys.includes(name));
      });
      if (candidates.length === 0) {
        const state = savedCounterexampleState(rule, domainKeys);
        results.push({
          rule, scope: "project", ...identity, ok: null, label: "not checked yet",
          detail: `not checked: no runnable or pure TS/Vue block takes exactly the domain input${domainKeys.length === 1 ? "" : "s"} ${domainKeys.join(", ")}; add the rule to the block it promises about`,
          evidence: {
            level: "not checked yet", casesRun: 0, discarded: 0,
            ...savedEvidence(state), validationIssues,
          },
          validationIssues,
        });
        continue;
      }
    }
    if (candidates.length === 0) {
      results.push({
        rule, scope: "project", ...identity, ok: null, label: "not checked yet",
        detail: "not checked: no runnable blocks in the project",
        validationIssues: validationIssues.length ? validationIssues : undefined,
      });
      continue;
    }
    const breakers: string[] = [];
    const breakerLocations: RuleLocation[] = [];
    const uncheckedDetails: string[] = [];
    let unchecked = 0;
    let evidence: ProofEvidence | undefined;
    for (const { file, block } of candidates) {
      const checked = await checkOneRuleUnchecked(rule, block, getRegistry(), runInput, proofChecker, file, options.pureExecutor, sourcesForFile(file));
      if (checked.ok === false) {
        breakers.push(block.name);
        breakerLocations.push(...(checked.locations?.length
          ? checked.locations
          : [blockRuleLocation(file, block)]));
      }
      if (checked.ok === null) {
        unchecked += 1;
        if (uncheckedDetails.length < 3 && !uncheckedDetails.includes(checked.detail)) {
          uncheckedDetails.push(checked.detail);
        }
      }
      if (!evidence || (checked.ok === false && checked.evidence?.savedCounterexample)) {
        evidence = checked.evidence;
      }
    }
    const aggregate = withValidationWarnings({
      detail: breakers.length
        ? `broken by ${breakers.join(", ")}`
        : unchecked === candidates.length
          ? uncheckedDetails.join("; ") || "not checked on any block"
          : unchecked
            ? `held where checked; ${unchecked} block(s) not checked (${uncheckedDetails.join("; ")})`
            : `held on ${candidates.length} block${candidates.length === 1 ? "" : "s"}`,
      evidence,
    }, validationIssues);
    results.push({
      rule,
      scope: "project",
      ...identity,
      ok: breakers.length ? false : unchecked === candidates.length ? null : true,
      label: evidence?.level ?? ruleLabels[rule.kind],
      detail: aggregate.detail,
      evidence: aggregate.evidence,
      validationIssues: aggregate.validationIssues,
      locations: breakerLocations.length
        ? breakerLocations.slice(0, 50) : undefined,
      locationCount: breakerLocations.length || undefined,
    });
  }
  for (const result of results) {
    sink(`Rule [${result.scope}] ${result.label === "disabled" ? "Skipped" : result.ok === null ? "Unchecked" : result.ok ? "Held" : "Broken"} (${result.label}): ${result.rule.text} — ${result.detail}`);
  }
  return results;
}

// parseTestList lists tests by reading test files, without running any
// project code. Running happens only in runTests.
export function parseTestList(files: ProjectFile[]): TestCase[] {
  const listed: TestCase[] = [];
  for (const file of files.filter((entry) => isTestPath(entry.path) && isScriptPath(entry.path))) {
    for (const match of file.text.matchAll(/\b(?:test|it)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1\s*,\s*(["'`])((?:\\.|(?!\3).)*)\3\s*,/g)) {
      listed.push({ file: file.path, blockName: match[2], description: match[4] });
    }
    for (const match of file.text.matchAll(/\b(?:test|it)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1\s*,\s*(?:async\s*)?(?:\(|function)/g)) {
      listed.push({ file: file.path, blockName: "", description: match[2] });
    }
  }
  return listed;
}
