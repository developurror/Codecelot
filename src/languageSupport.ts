// Language support slice 1: read the configs a project already has
// (EditorConfig, tsconfig/jsconfig, VS Code settings, ESLint, Prettier,
// Biome, Stylelint, agent markdown) instead of inventing new ones.
// Detection is read-only; nothing here rewrites a config file. The
// editor honours EditorConfig + tsconfig basics (indent, end of line,
// trim, final newline), tsconfig extends chains, and tsconfig/Vite
// path aliases for import wires. Vite configs are parsed statically,
// never executed.

import { parseBlocks, type CodeBlock } from "./blocks.ts";
import type { LintSettings } from "./editor.ts";

export type ConfigKind =
  | "editorconfig" | "tsconfig" | "vscode" | "eslint" | "prettier"
  | "biome" | "stylelint" | "vite" | "agent-markdown" | "package";

export interface DetectedConfig {
  kind: ConfigKind;
  label: string;
  path: string;
  detail: string;
  // File text for the small parseable configs, "" when path-only.
  content: string;
}

export const configKindLabels: Record<ConfigKind, string> = {
  editorconfig: "EditorConfig",
  tsconfig: "TypeScript / JavaScript config",
  vscode: "VS Code settings",
  eslint: "ESLint",
  prettier: "Prettier",
  biome: "Biome",
  stylelint: "Stylelint",
  vite: "Vite",
  "agent-markdown": "Agent instructions",
  package: "package.json",
};

const eslintNames = /^eslint\.config\.(js|mjs|cjs|ts|mts|cts)$|^\.eslintrc(\.(js|cjs|json|ya?ml))?$/;
const prettierNames = /^\.prettierrc(\.(json|json5|ya?ml|toml|js|cjs|mjs))?$|^prettier\.config\.(js|cjs|mjs|ts)$/;
const stylelintNames = /^\.stylelintrc(\.(json|ya?ml|js|cjs|mjs))?$|^stylelint\.config\.(js|cjs|mjs|ts)$/;
const tsconfigNames = /^(ts|js)config(\.[\w-]+)?\.json$/;
const viteNames = /^vite\.config\.(js|mjs|cjs|ts|mts|cts)$/;

// classifyConfigPath names one project-relative path, or "" when it is
// not a config Codecelot recognises. Pure path check, no file reading.
export function classifyConfigPath(path: string): { kind: ConfigKind; label: string } | null {
  const name = path.split("/").pop() ?? "";
  if (name === ".editorconfig") return { kind: "editorconfig", label: "EditorConfig" };
  if (tsconfigNames.test(name)) {
    return { kind: "tsconfig", label: name.startsWith("js") ? "JavaScript config" : "TypeScript config" };
  }
  if (/(^|\/)\.vscode\/settings\.json$/.test(path)) return { kind: "vscode", label: "VS Code workspace settings" };
  if (/(^|\/)\.vscode\/extensions\.json$/.test(path)) return { kind: "vscode", label: "VS Code recommended extensions" };
  if (eslintNames.test(name)) {
    return { kind: "eslint", label: name.startsWith("eslint.config") ? "ESLint flat config" : "ESLint legacy config" };
  }
  if (prettierNames.test(name)) return { kind: "prettier", label: "Prettier config" };
  if (name === "biome.json" || name === "biome.jsonc") return { kind: "biome", label: "Biome config" };
  if (viteNames.test(name)) return { kind: "vite", label: "Vite config" };
  if (stylelintNames.test(name)) return { kind: "stylelint", label: "Stylelint config" };
  if (name === "package.json") return { kind: "package", label: "package.json" };
  if (name === "CODECELOT.md" || name === "RULE.md" || name === "TDD.md" || name === "TEACHER.md" || name === "SKILLS.md" || name === "AGENTS.md" || name === "CLAUDE.md") {
    return { kind: "agent-markdown", label: name };
  }
  if (/(^|\/)\.cursor\/rules\//.test(path) && /\.(md|mdc)$/.test(name)) {
    return { kind: "agent-markdown", label: "Cursor rules" };
  }
  if (/(^|\/)\.github\/muse-instructions\.md$/.test(path)) {
    return { kind: "agent-markdown", label: "Copilot instructions" };
  }
  if (/(^|\/)skills\/[^/]+\.md$/i.test(path)) return { kind: "agent-markdown", label: "Project skill" };
  return null;
}

// parseJsonc parses JSON with comments and trailing commas (tsconfig,
// VS Code settings, biome.jsonc). Returns null when it cannot.
export function parseJsonc(text: string): unknown {
  let cleaned = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') {
        if (text[end] === "\\") end += 1;
        end += 1;
      }
      cleaned += text.slice(index, end + 1);
      index = end + 1;
    } else if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 2;
    } else {
      cleaned += char;
      index += 1;
    }
  }
  cleaned = cleaned.replace(/,\s*([}\]])/g, "$1");
  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

// --- EditorConfig -----------------------------------------------------

export interface EditorConfigSection {
  glob: string;
  properties: Record<string, string>;
}

export interface EditorConfigFile {
  path: string;
  root: boolean;
  sections: EditorConfigSection[];
}

// parseEditorConfig reads one .editorconfig: preamble (root = true) and
// [glob] sections of key = value pairs. Comments start with ; or #.
export function parseEditorConfig(path: string, text: string): EditorConfigFile {
  const file: EditorConfigFile = { path, root: false, sections: [] };
  let current: EditorConfigSection | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const section = line.match(/^\[(.*)\]$/);
    if (section) {
      current = { glob: section[1].trim(), properties: {} };
      file.sections.push(current);
      continue;
    }
    const pair = line.match(/^([^=:]+)[=:](.*)$/);
    if (!pair) continue;
    const key = pair[1].trim().toLowerCase();
    const value = pair[2].trim().replace(/\s*[;#].*$/, "").trim().toLowerCase();
    if (!current) {
      if (key === "root") file.root = value === "true";
    } else {
      current.properties[key] = value;
    }
  }
  return file;
}

// editorConfigGlobMatch checks one EditorConfig glob against a path
// relative to the .editorconfig folder. Supports *, **, ?, {a,b},
// [abc], [!abc], and {low..high} number ranges.
export function editorConfigGlobMatch(glob: string, relativePath: string): boolean {
  let pattern = glob.trim();
  // A glob without a slash matches the file name in any subfolder.
  if (!pattern.includes("/")) pattern = `**/${pattern}`;
  if (pattern.startsWith("/")) pattern = pattern.slice(1);
  return globToRegExp(pattern).test(relativePath);
}

function globToRegExp(pattern: string): RegExp {
  let source = "";
  let index = 0;
  while (index < pattern.length) {
    const char = pattern[index];
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 3;
        } else {
          source += ".*";
          index += 2;
        }
      } else {
        source += "[^/]*";
        index += 1;
      }
    } else if (char === "?") {
      source += "[^/]";
      index += 1;
    } else if (char === "[") {
      const end = pattern.indexOf("]", index + 1);
      if (end < 0) {
        source += "\\[";
        index += 1;
      } else {
        let inner = pattern.slice(index + 1, end);
        if (inner.startsWith("!")) inner = `^${inner.slice(1)}`;
        source += `[${inner.replace(/\\/g, "\\\\")}]`;
        index = end + 1;
      }
    } else if (char === "{") {
      const end = matchingBrace(pattern, index);
      if (end < 0) {
        source += "\\{";
        index += 1;
      } else {
        const inner = pattern.slice(index + 1, end);
        const range = inner.match(/^(-?\d+)\.\.(-?\d+)$/);
        if (range) {
          const low = Math.min(Number(range[1]), Number(range[2]));
          const high = Math.max(Number(range[1]), Number(range[2]));
          const numbers: string[] = [];
          for (let value = low; value <= high && numbers.length < 1000; value += 1) {
            numbers.push(String(value));
          }
          source += `(?:${numbers.join("|")})`;
        } else {
          const options = splitGlobOptions(inner).map((option) =>
            globToRegExp(option).source.slice(1, -1));
          source += `(?:${options.join("|")})`;
        }
        index = end + 1;
      }
    } else {
      source += char.replace(/[.+^$()|\\]/g, "\\$&");
      index += 1;
    }
  }
  return new RegExp(`^${source}$`);
}

function matchingBrace(pattern: string, start: number): number {
  let depth = 0;
  for (let index = start; index < pattern.length; index += 1) {
    if (pattern[index] === "{") depth += 1;
    if (pattern[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function splitGlobOptions(inner: string): string[] {
  const options: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of inner) {
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;
    if (char === "," && depth === 0) {
      options.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  options.push(current);
  return options;
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

// editorConfigProperties merges the .editorconfig files that apply to
// one file: closest folder wins, later sections win inside a file, and
// root = true stops looking at parent folders. Returns each property
// with the path it came from.
export function editorConfigProperties(
  configs: DetectedConfig[],
  filePath: string,
): Record<string, { value: string; source: string }> {
  const files = configs
    .filter((config) => config.kind === "editorconfig" && config.content)
    .map((config) => parseEditorConfig(config.path, config.content))
    .filter((file) => {
      const dir = dirOf(file.path);
      return dir === "" || filePath === dir || filePath.startsWith(`${dir}/`);
    })
    .sort((left, right) => dirOf(left.path).length - dirOf(right.path).length);
  // root = true: drop every file above the closest root file.
  let start = 0;
  files.forEach((file, index) => {
    if (file.root) start = index;
  });
  const merged: Record<string, { value: string; source: string }> = {};
  for (const file of files.slice(start)) {
    const dir = dirOf(file.path);
    const relative = dir === "" ? filePath : filePath.slice(dir.length + 1);
    for (const section of file.sections) {
      if (!editorConfigGlobMatch(section.glob, relative)) continue;
      for (const [key, value] of Object.entries(section.properties)) {
        if (value === "unset") delete merged[key];
        else merged[key] = { value, source: file.path };
      }
    }
  }
  return merged;
}

// --- tsconfig / jsconfig ----------------------------------------------

export interface TsConfigInfo {
  path: string;
  dir: string;
  newLine: "lf" | "crlf" | "";
  // Project-relative folder baseUrl resolved to ("" = project root or
  // unset; hasBaseUrl tells the two apart).
  baseUrl: string;
  hasBaseUrl: boolean;
  // Alias targets already resolved to project-relative paths.
  paths: Record<string, string[]>;
  hasPaths: boolean;
  strict: boolean | null;
  target: string;
  module: string;
  extends: string[];
  unresolvedExtends: string[];
}

function emptyTsConfigInfo(config: DetectedConfig): TsConfigInfo {
  return {
    path: config.path,
    dir: dirOf(config.path),
    newLine: "",
    baseUrl: "",
    hasBaseUrl: false,
    paths: {},
    hasPaths: false,
    strict: null,
    target: "",
    module: "",
    extends: [],
    unresolvedExtends: [],
  };
}

// extendsList reads the extends field: one string or an array, applied
// left to right with later entries winning over earlier ones.
function extendsList(parsed: Record<string, unknown>): string[] {
  if (typeof parsed.extends === "string") return [parsed.extends];
  if (Array.isArray(parsed.extends)) {
    return parsed.extends.filter((entry): entry is string => typeof entry === "string");
  }
  return [];
}

// extendsTarget finds the detected config an extends entry names:
// relative paths (with or without .json), or a package config the
// server read out of node_modules for exactly this purpose.
function extendsTarget(
  fromConfig: DetectedConfig,
  specifier: string,
  configs: DetectedConfig[],
): DetectedConfig | null {
  const byPath = new Map(configs.map((config) => [config.path, config]));
  const candidates: string[] = [];
  if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/")) {
    const joined = specifier.startsWith("/")
      ? normalizePath(specifier)
      : normalizePath(`${dirOf(fromConfig.path)}/${specifier}`);
    candidates.push(joined);
    if (!joined.endsWith(".json")) candidates.push(`${joined}.json`);
  } else {
    // Package form: "@tsconfig/node20", "foo/base.json", and nested
    // node_modules near the extending config all get a chance.
    let dir = dirOf(fromConfig.path);
    while (true) {
      const prefix = dir ? `${dir}/node_modules/${specifier}` : `node_modules/${specifier}`;
      candidates.push(prefix, `${prefix}.json`, `${prefix}/tsconfig.json`);
      if (!dir) break;
      dir = dirOf(dir);
    }
  }
  for (const candidate of candidates) {
    const found = byPath.get(candidate);
    if (found && found.kind === "tsconfig") return found;
  }
  return null;
}

function resolveTsConfig(
  config: DetectedConfig,
  configs: DetectedConfig[],
  seen: Set<string>,
): TsConfigInfo {
  const info = emptyTsConfigInfo(config);
  if (seen.has(config.path)) return info; // extends cycle: stop, keep own fields below
  seen.add(config.path);
  const parsed = asRecord(parseJsonc(config.content));
  const options = asRecord(parsed.compilerOptions);
  info.extends = extendsList(parsed);
  for (const specifier of info.extends) {
    const parentConfig = extendsTarget(config, specifier, configs);
    if (!parentConfig) {
      info.unresolvedExtends.push(specifier);
      continue;
    }
    const parent = resolveTsConfig(parentConfig, configs, seen);
    // Inherited values are already project-relative, so an inherited
    // baseUrl/paths keeps pointing at the parent config's folder.
    if (parent.newLine) info.newLine = parent.newLine;
    if (parent.hasBaseUrl) {
      info.baseUrl = parent.baseUrl;
      info.hasBaseUrl = true;
    }
    if (parent.hasPaths) {
      info.paths = parent.paths;
      info.hasPaths = true;
    }
    if (parent.strict !== null) info.strict = parent.strict;
    if (parent.target) info.target = parent.target;
    if (parent.module) info.module = parent.module;
    info.unresolvedExtends.push(...parent.unresolvedExtends);
  }
  const newLine = typeof options.newLine === "string" ? options.newLine.toLowerCase() : "";
  if (newLine === "crlf" || newLine === "lf") info.newLine = newLine;
  if (typeof options.baseUrl === "string") {
    info.baseUrl = normalizePath(`${info.dir}/${options.baseUrl}`);
    info.hasBaseUrl = true;
  }
  if (options.paths && typeof options.paths === "object") {
    const paths: Record<string, string[]> = {};
    // Targets are relative to the effective baseUrl when one is set
    // (own or inherited), otherwise to this config's folder.
    const base = info.hasBaseUrl ? info.baseUrl : info.dir;
    for (const [alias, targets] of Object.entries(asRecord(options.paths))) {
      if (!Array.isArray(targets)) continue;
      paths[alias] = targets
        .filter((target): target is string => typeof target === "string")
        .map((target) => target.startsWith("/")
          ? target
          : normalizePath(base ? `${base}/${target}` : target));
    }
    info.paths = paths;
    info.hasPaths = true;
  }
  if (typeof options.strict === "boolean") info.strict = options.strict;
  if (typeof options.target === "string") info.target = options.target;
  if (typeof options.module === "string") info.module = options.module;
  info.unresolvedExtends = [...new Set(info.unresolvedExtends)];
  return info;
}

// tsConfigInfo reads the basics Codecelot honours from one
// tsconfig/jsconfig, following its extends chain through the other
// detected configs: newLine, baseUrl + paths aliases, display facts.
export function tsConfigInfo(
  config: DetectedConfig,
  configs: DetectedConfig[] = [config],
): TsConfigInfo {
  return resolveTsConfig(config, configs, new Set());
}

// nearestTsConfig picks the tsconfig whose folder contains the file,
// closest folder first; a root config is the fallback. Configs read
// from node_modules for extends never count as a file's own config.
export function nearestTsConfig(configs: DetectedConfig[], filePath: string): TsConfigInfo | null {
  const infos = configs
    .filter((config) =>
      config.kind === "tsconfig" && config.content
      && !config.path.split("/").includes("node_modules")
      && config.detail !== "extends target")
    .map((config) => tsConfigInfo(config, configs))
    .filter((info) => info.dir === "" || filePath.startsWith(`${info.dir}/`))
    .sort((left, right) => right.dir.length - left.dir.length);
  return infos[0] ?? null;
}

// --- Vite aliases -------------------------------------------------------
// Vite's resolve.alias maps import prefixes to folders, e.g.
// { "@": "/src" } or [{ find: /^@\/(.*)$/, replacement: "$1" }]. The
// config is code, so Codecelot reads it statically and never runs it:
// plain strings, path.resolve/join, fileURLToPath(new URL(...)), and
// import.meta.dirname forms resolve; anything dynamic is skipped.

export interface ViteAlias {
  find: string;
  regex: RegExp | null;
  // Project-relative replacement folder ("" = project root).
  replacement: string;
}

export interface ViteConfigInfo {
  path: string;
  dir: string;
  aliases: ViteAlias[];
}

// readQuoted reads one quoted string starting at index. Returns the
// value and the index just past the closing quote, or null.
function readQuoted(text: string, index: number): { value: string; end: number } | null {
  const quote = text[index];
  if (quote !== '"' && quote !== "'" && quote !== "`") return null;
  let value = "";
  for (let cursor = index + 1; cursor < text.length; cursor += 1) {
    const char = text[cursor];
    if (char === "\\") {
      value += text[cursor + 1] ?? "";
      cursor += 1;
      continue;
    }
    if (char === quote) return { value, end: cursor + 1 };
    if (quote === "`" && char === "$" && text[cursor + 1] === "{") return null;
    value += char;
  }
  return null;
}

// skipSpaceAndComments moves past whitespace and comments.
function skipSpaceAndComments(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length) {
    if (/\s/.test(text[cursor])) { cursor += 1; continue; }
    if (text.startsWith("//", cursor)) {
      const end = text.indexOf("\n", cursor);
      cursor = end < 0 ? text.length : end + 1;
      continue;
    }
    if (text.startsWith("/*", cursor)) {
      const end = text.indexOf("*/", cursor + 2);
      cursor = end < 0 ? text.length : end + 2;
      continue;
    }
    break;
  }
  return cursor;
}

// bracketEnd finds the index just past the bracket matching the one
// at start, honouring strings, regexes (roughly), and comments.
function bracketEnd(text: string, start: number): number {
  const open = text[start];
  const close = open === "{" ? "}" : open === "[" ? "]" : ")";
  let depth = 0;
  for (let cursor = start; cursor < text.length; cursor += 1) {
    const char = text[cursor];
    if (char === '"' || char === "'" || char === "`") {
      const quoted = readQuoted(text, cursor);
      if (quoted) { cursor = quoted.end - 1; continue; }
    }
    if (text.startsWith("//", cursor)) {
      const end = text.indexOf("\n", cursor);
      cursor = end < 0 ? text.length : end;
      continue;
    }
    if (text.startsWith("/*", cursor)) {
      const end = text.indexOf("*/", cursor + 2);
      cursor = end < 0 ? text.length : end + 1;
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return cursor + 1;
    }
  }
  return text.length;
}

// splitTopLevel splits an object/array body on commas that sit at
// depth zero, so nested values stay in one entry.
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let cursor = 0; cursor < body.length; cursor += 1) {
    const char = body[cursor];
    if (char === '"' || char === "'" || char === "`") {
      const quoted = readQuoted(body, cursor);
      if (quoted) { cursor = quoted.end - 1; continue; }
    }
    if (char === "{" || char === "[" || char === "(") depth += 1;
    else if (char === "}" || char === "]" || char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(body.slice(start, cursor));
      start = cursor + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

// aliasReplacement resolves one replacement expression to a
// project-relative folder, or null when it is not a static form.
function aliasReplacement(expression: string, configDir: string): string | null {
  const text = expression.trim();
  const quoted = readQuoted(text, 0);
  if (quoted && text.slice(quoted.end).trim() === "") {
    const value = quoted.value;
    // "/src" is relative to the Vite root (the config folder here);
    // "./src" and plain "src/$1" are relative to it too.
    if (value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) {
      return normalizePath(`${configDir}/${value}`);
    }
    return normalizePath(configDir ? `${configDir}/${value}` : value);
  }
  // path.resolve(__dirname, "src") / resolve(import.meta.dirname, "src")
  // / path.join(__dirname, "src") with one or more string parts.
  const call = text.match(
    /^(?:path\s*\.\s*)?(?:resolve|join)\s*\(\s*(?:__dirname|import\.meta\.dirname|process\.cwd\(\)|import\.meta\.url)\s*(?:,([\s\S]*))?\)$/,
  );
  if (call) {
    const parts = call[1] ? splitTopLevel(call[1]) : [];
    const segments: string[] = [];
    for (const part of parts) {
      const partQuoted = readQuoted(part.trim(), 0);
      if (!partQuoted || part.trim().slice(partQuoted.end).trim() !== "") return null;
      segments.push(partQuoted.value);
    }
    return normalizePath([configDir, ...segments].join("/"));
  }
  // fileURLToPath(new URL("./src", import.meta.url))
  const urlCall = text.match(
    /^fileURLToPath\s*\(\s*new\s+URL\s*\(\s*(["'`])([^"'`]*)\1\s*,\s*import\.meta\.url\s*\)\s*\)$/,
  );
  if (urlCall) return normalizePath(`${configDir}/${urlCall[2]}`);
  return null;
}

// parseRegexLiteral reads a /pattern/flags literal, or null.
function parseRegexLiteral(expression: string): RegExp | null {
  const match = expression.trim().match(/^\/(.+)\/([a-z]*)$/s);
  if (!match) return null;
  try {
    return new RegExp(match[1], match[2].replace(/[gy]/g, ""));
  } catch {
    return null;
  }
}

// viteConfigInfo extracts resolve.alias entries in written order.
// First match wins, matching Vite's own alias order.
export function viteConfigInfo(config: DetectedConfig): ViteConfigInfo {
  const info: ViteConfigInfo = { path: config.path, dir: dirOf(config.path), aliases: [] };
  const text = config.content;
  if (!text) return info;
  const aliasMatch = /\balias\s*:/g;
  let match: RegExpExecArray | null;
  let body = "";
  while ((match = aliasMatch.exec(text)) !== null) {
    const valueStart = skipSpaceAndComments(text, match.index + match[0].length);
    if (text[valueStart] === "{" || text[valueStart] === "[") {
      body = text.slice(valueStart, bracketEnd(text, valueStart));
      break;
    }
  }
  if (!body) return info;
  const inner = body.slice(1, -1);
  if (body.startsWith("{")) {
    for (const entry of splitTopLevel(inner)) {
      const colon = entry.indexOf(":");
      if (colon < 0) continue;
      const keyText = entry.slice(0, colon).trim();
      const keyQuoted = readQuoted(keyText, 0);
      const find = keyQuoted && keyText.slice(keyQuoted.end).trim() === ""
        ? keyQuoted.value
        : /^[A-Za-z_$][\w$]*$/.test(keyText) ? keyText : "";
      if (!find) continue;
      const replacement = aliasReplacement(entry.slice(colon + 1), info.dir);
      if (replacement !== null) info.aliases.push({ find, regex: null, replacement });
    }
    return info;
  }
  for (const entry of splitTopLevel(inner)) {
    if (!entry.startsWith("{")) continue;
    let find = "";
    let regex: RegExp | null = null;
    let replacement: string | null = null;
    for (const field of splitTopLevel(entry.slice(1, -1))) {
      const colon = field.indexOf(":");
      if (colon < 0) continue;
      const name = field.slice(0, colon).trim().replace(/^["']|["']$/g, "");
      const value = field.slice(colon + 1).trim();
      if (name === "find") {
        const quoted = readQuoted(value, 0);
        if (quoted && value.slice(quoted.end).trim() === "") find = quoted.value;
        else {
          regex = parseRegexLiteral(value);
          if (regex) find = `/${regex.source}/`;
        }
      } else if (name === "replacement") {
        replacement = aliasReplacement(value, info.dir);
        // Regex replacements may carry $1 capture text inside an
        // otherwise static path; aliasReplacement kept those as-is
        // only for plain strings, so re-check the quoted form here.
        if (replacement === null) {
          const quoted = readQuoted(value, 0);
          if (quoted) replacement = quoted.value;
        }
      }
    }
    if (find && replacement !== null) info.aliases.push({ find, regex, replacement });
  }
  return info;
}

// nearestViteConfig picks the Vite config whose folder contains the
// file, closest folder first.
export function nearestViteConfig(configs: DetectedConfig[], filePath: string): ViteConfigInfo | null {
  const infos = configs
    .filter((config) => config.kind === "vite" && config.content)
    .map(viteConfigInfo)
    .filter((info) => info.dir === "" || filePath.startsWith(`${info.dir}/`))
    .sort((left, right) => right.dir.length - left.dir.length);
  return infos[0] ?? null;
}

// viteAliasCandidates applies aliases in order; first match wins.
function viteAliasCandidates(vite: ViteConfigInfo, source: string): string[] {
  for (const alias of vite.aliases) {
    if (alias.regex) {
      if (!alias.regex.test(source)) continue;
      const replaced = source.replace(alias.regex, alias.replacement);
      // A replacement that stayed absolute or escaped the project
      // cannot name a project file.
      if (replaced.startsWith("/") || replaced.startsWith("../")) {
        const rootRelative = normalizePath(replaced);
        if (replaced.startsWith("/")) return [rootRelative];
        continue;
      }
      return [normalizePath(replaced)];
    }
    if (source === alias.find || source.startsWith(`${alias.find}/`)) {
      const rest = source.slice(alias.find.length);
      return [normalizePath(`${alias.replacement}${rest}`)];
    }
  }
  return [];
}

// --- Effective editor settings -----------------------------------------

export interface EffectiveEditorSettings {
  lint: LintSettings;
  endOfLine: "lf" | "crlf" | "";
  insertFinalNewline: boolean | null;
  // Human-readable source per setting, for Settings display.
  sources: Record<string, string>;
}

function clampWidth(value: number): number {
  return Math.min(8, Math.max(1, Math.round(value) || 2));
}

// effectiveEditorSettings layers project configs over the user's
// Codecelot lint settings for one file. Order, weakest first:
// Codecelot settings, tsconfig newLine, VS Code settings, EditorConfig
// (the same winner VS Code picks). Sources name where each value came
// from so Settings can show it.
export function effectiveEditorSettings(
  configs: DetectedConfig[],
  filePath: string,
  fallback: LintSettings,
  honourProjectConfigs: boolean,
): EffectiveEditorSettings {
  const lint: LintSettings = { ...fallback };
  const sources: Record<string, string> = {
    indentStyle: "Codecelot settings",
    indentWidth: "Codecelot settings",
    trimTrailing: "Codecelot settings",
    endOfLine: "file as written",
    insertFinalNewline: "file as written",
  };
  let endOfLine: EffectiveEditorSettings["endOfLine"] = "";
  let insertFinalNewline: boolean | null = null;
  if (!honourProjectConfigs || !filePath) {
    return { lint, endOfLine, insertFinalNewline, sources };
  }

  const tsConfig = nearestTsConfig(configs, filePath);
  if (tsConfig?.newLine) {
    endOfLine = tsConfig.newLine;
    sources.endOfLine = tsConfig.path;
  }

  // VS Code workspace settings nearest the file.
  const vscode = configs
    .filter((config) => config.kind === "vscode" && config.path.endsWith("settings.json") && config.content)
    .filter((config) => {
      const dir = dirOf(dirOf(config.path));
      return dir === "" || filePath.startsWith(`${dir}/`);
    })
    .sort((left, right) => right.path.length - left.path.length)[0];
  if (vscode) {
    const settings = asRecord(parseJsonc(vscode.content));
    const language = languageIdForPath(filePath);
    const scoped = language ? asRecord(settings[`[${language}]`]) : {};
    const pick = (key: string) => scoped[key] ?? settings[key];
    const tabSize = pick("editor.tabSize");
    if (typeof tabSize === "number") {
      lint.indentWidth = clampWidth(tabSize);
      sources.indentWidth = vscode.path;
    }
    const insertSpaces = pick("editor.insertSpaces");
    if (typeof insertSpaces === "boolean") {
      lint.indentStyle = insertSpaces ? "spaces" : "tabs";
      sources.indentStyle = vscode.path;
    }
    const trim = settings["files.trimTrailingWhitespace"];
    if (typeof trim === "boolean") {
      lint.trimTrailing = trim;
      sources.trimTrailing = vscode.path;
    }
    const eol = settings["files.eol"];
    if (eol === "\r\n" || eol === "crlf") {
      endOfLine = "crlf";
      sources.endOfLine = vscode.path;
    } else if (eol === "\n" || eol === "lf") {
      endOfLine = "lf";
      sources.endOfLine = vscode.path;
    }
    const finalNewline = settings["files.insertFinalNewline"];
    if (typeof finalNewline === "boolean") {
      insertFinalNewline = finalNewline;
      sources.insertFinalNewline = vscode.path;
    }
  }

  const properties = editorConfigProperties(configs, filePath);
  const indentStyle = properties.indent_style;
  if (indentStyle?.value === "tab" || indentStyle?.value === "space") {
    lint.indentStyle = indentStyle.value === "tab" ? "tabs" : "spaces";
    sources.indentStyle = indentStyle.source;
  }
  const indentSize = properties.indent_size;
  if (indentSize && indentSize.value !== "tab") {
    const size = Number(indentSize.value);
    if (Number.isFinite(size) && size > 0) {
      lint.indentWidth = clampWidth(size);
      sources.indentWidth = indentSize.source;
    }
  }
  const tabWidth = properties.tab_width;
  if (tabWidth && (!indentSize || indentSize.value === "tab")) {
    const size = Number(tabWidth.value);
    if (Number.isFinite(size) && size > 0) {
      lint.indentWidth = clampWidth(size);
      sources.indentWidth = tabWidth.source;
    }
  }
  const trim = properties.trim_trailing_whitespace;
  if (trim?.value === "true" || trim?.value === "false") {
    lint.trimTrailing = trim.value === "true";
    sources.trimTrailing = trim.source;
  }
  const eol = properties.end_of_line;
  if (eol?.value === "lf" || eol?.value === "crlf" || eol?.value === "cr") {
    endOfLine = eol.value === "lf" ? "lf" : "crlf";
    sources.endOfLine = eol.source;
  }
  const finalNewline = properties.insert_final_newline;
  if (finalNewline?.value === "true" || finalNewline?.value === "false") {
    insertFinalNewline = finalNewline.value === "true";
    sources.insertFinalNewline = finalNewline.source;
  }
  return { lint, endOfLine, insertFinalNewline, sources };
}

function languageIdForPath(filePath: string): string {
  if (/\.tsx$/.test(filePath)) return "typescriptreact";
  if (/\.ts$/.test(filePath)) return "typescript";
  if (/\.jsx$/.test(filePath)) return "javascriptreact";
  if (/\.(js|mjs|cjs)$/.test(filePath)) return "javascript";
  if (/\.vue$/.test(filePath)) return "vue";
  if (/\.jsonc?$/.test(filePath)) return "json";
  if (/\.css$/.test(filePath)) return "css";
  if (/\.md$/.test(filePath)) return "markdown";
  return "";
}

// applyFileBasics applies end-of-line and final-newline rules to a
// whole file's text. Indent and trim live in lintCode; this runs after
// it, on the assembled file, never on a block slice.
export function applyFileBasics(text: string, effective: EffectiveEditorSettings): string {
  let next = text.replace(/\r\n?/g, "\n");
  if (effective.insertFinalNewline === true) {
    next = `${next.replace(/\n+$/, "")}\n`;
  } else if (effective.insertFinalNewline === false) {
    next = next.replace(/\n+$/, "");
  }
  if (effective.endOfLine === "crlf") next = next.replace(/\n/g, "\r\n");
  return next;
}

// --- Import / export connections ---------------------------------------

export interface ConnectionRow {
  key: string;
  kind: "import" | "export" | "test";
  label: string;
  fromFile: string;
  toFile: string;
  blockName: string;
}

export interface FileConnections {
  imports: { source: string; resolved: string; names: string[] }[];
  exportedNames: string[];
  importedBy: string[];
}

interface ImportSpecifier {
  imported: string; // name in the source file, "default", or "*"
  local: string;
}

// importSpecifiers parses one import statement into the names it takes
// from the source file. Side-effect imports return an empty list.
export function importSpecifiers(statement: string): ImportSpecifier[] {
  const specifiers: ImportSpecifier[] = [];
  const named = statement.match(/\{([^}]*)\}/);
  if (named) {
    for (const part of named[1].split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const [imported, local] = cleaned.split(/\s+as\s+/).map((piece) => piece.trim());
      if (imported) specifiers.push({ imported, local: local ?? imported });
    }
  }
  const namespace = statement.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespace) specifiers.push({ imported: "*", local: namespace[1] });
  const defaultName = statement.match(/^import\s+(?:type\s+)?([A-Za-z_$][\w$]*)\s*(?:,|from)/);
  if (defaultName) specifiers.push({ imported: "default", local: defaultName[1] });
  return specifiers;
}

// exportedNamesOf lists what one file exports: declared exports, export
// lists, and "default" (a Vue SFC always default-exports its component).
export function exportedNamesOf(filePath: string, text: string, blocks: CodeBlock[]): string[] {
  const names = new Set<string>();
  for (const block of blocks) {
    if (block.exported && block.kind !== "import") names.add(block.name);
  }
  for (const match of text.matchAll(/export\s*\{([^}]*)\}(?!\s*from)/g)) {
    for (const part of match[1].split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const exported = cleaned.split(/\s+as\s+/).pop()?.trim();
      if (exported) names.add(exported);
    }
  }
  if (/export\s+default\b/.test(text) || /\.vue$/i.test(filePath)) names.add("default");
  return [...names];
}

const resolveExtensions = [
  "", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".json",
  "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.vue",
];

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      // Keep leading .. so a path escaping the project never matches
      // a project file by accident.
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else parts.push("..");
    } else parts.push(part);
  }
  return parts.join("/");
}

// resolveImportPath turns an import source into a project file path, or
// "" for packages and anything not found. Relative paths, Vite
// aliases (first, as the bundler applies them), tsconfig paths
// aliases, and baseUrl are honoured; extensionless and index imports
// resolve, and a .js source may land on its .ts file.
export function resolveImportPath(
  fromFile: string,
  source: string,
  filePaths: Set<string>,
  tsConfig: TsConfigInfo | null,
  viteConfig: ViteConfigInfo | null = null,
): string {
  const cleanSource = source.split(/[?#]/)[0];
  const candidates: string[] = [];
  if (cleanSource.startsWith("./") || cleanSource.startsWith("../")) {
    candidates.push(normalizePath(`${dirOf(fromFile)}/${cleanSource}`));
  } else {
    if (viteConfig) candidates.push(...viteAliasCandidates(viteConfig, cleanSource));
    if (tsConfig) {
    for (const [alias, targets] of Object.entries(tsConfig.paths)) {
      const star = alias.indexOf("*");
      if (star < 0) {
        if (cleanSource === alias) {
          for (const target of targets) {
            candidates.push(normalizePath(joinConfigPath(tsConfig, target)));
          }
        }
        continue;
      }
      const prefix = alias.slice(0, star);
      const suffix = alias.slice(star + 1);
      if (cleanSource.startsWith(prefix) && cleanSource.endsWith(suffix)) {
        const middle = cleanSource.slice(prefix.length, cleanSource.length - suffix.length);
        for (const target of targets) {
          candidates.push(normalizePath(joinConfigPath(tsConfig, target.replace("*", middle))));
        }
      }
    }
      if (tsConfig.hasBaseUrl) {
        candidates.push(normalizePath(
          tsConfig.baseUrl ? `${tsConfig.baseUrl}/${cleanSource}` : cleanSource,
        ));
      }
    }
  }
  for (const candidate of candidates) {
    for (const extension of resolveExtensions) {
      if (filePaths.has(candidate + extension)) return candidate + extension;
    }
    // TypeScript ESM style: "./api.js" written for api.ts on disk.
    if (/\.(js|jsx|mjs)$/.test(candidate)) {
      const swapped = candidate.replace(/\.(js|jsx|mjs)$/, (match) =>
        match === ".jsx" ? ".tsx" : ".ts");
      if (filePaths.has(swapped)) return swapped;
    }
  }
  return "";
}

// joinConfigPath: alias targets were resolved to project-relative
// paths when the tsconfig (and its extends chain) was read, so they
// are used as written. Absolute targets cannot name a project file.
function joinConfigPath(_tsConfig: TsConfigInfo, target: string): string {
  return target.startsWith("/") ? `../${target}` : target;
}

export interface ProjectSourceFile {
  path: string;
  text: string;
}

// buildConnections wires imports to the files and blocks they take from,
// across every source file (TS and Vue included, not just runnable JS).
// Rows read importer-first; per-file summaries feed the tree badges.
export function buildConnections(
  files: ProjectSourceFile[],
  configs: DetectedConfig[],
  testRows: ConnectionRow[] = [],
): { rows: ConnectionRow[]; byFile: Map<string, FileConnections> } {
  const filePaths = new Set(files.map((file) => file.path));
  const blocksByFile = new Map(files.map((file) => [file.path, parseBlocks(file.text, file.path)]));
  const byFile = new Map<string, FileConnections>();
  for (const file of files) {
    byFile.set(file.path, {
      imports: [],
      exportedNames: exportedNamesOf(file.path, file.text, blocksByFile.get(file.path) ?? []),
      importedBy: [],
    });
  }
  const rows: ConnectionRow[] = [];
  const seen = new Set<string>();
  const addRow = (row: ConnectionRow) => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  };

  for (const file of files) {
    const tsConfig = nearestTsConfig(configs, file.path);
    const summary = byFile.get(file.path);
    const statements: { source: string; specifiers: ImportSpecifier[]; reExport: boolean }[] = [];
    for (const block of blocksByFile.get(file.path) ?? []) {
      if (block.kind === "import" && block.source) {
        statements.push({ source: block.source, specifiers: importSpecifiers(block.code), reExport: false });
      }
    }
    // Re-exports: export { x } from "./y" and export * from "./y".
    for (const match of file.text.matchAll(/export\s+(?:\{([^}]*)\}|\*(?:\s+as\s+([A-Za-z_$][\w$]*))?)\s+from\s*["']([^"']+)["']/g)) {
      const specifiers: ImportSpecifier[] = [];
      if (match[1] !== undefined) {
        for (const part of match[1].split(",")) {
          const cleaned = part.trim().replace(/^type\s+/, "");
          if (!cleaned) continue;
          const [imported, local] = cleaned.split(/\s+as\s+/).map((piece) => piece.trim());
          if (imported) specifiers.push({ imported, local: local ?? imported });
        }
      } else {
        specifiers.push({ imported: "*", local: match[2] ?? "*" });
      }
      statements.push({ source: match[3], specifiers, reExport: true });
    }

    for (const statement of statements) {
      const resolved = resolveImportPath(
        file.path, statement.source, filePaths, tsConfig,
        nearestViteConfig(configs, file.path),
      );
      if (!resolved || resolved === file.path) continue;
      const names = statement.specifiers.map((specifier) =>
        specifier.imported === "default"
          ? `${specifier.local} (default)`
          : specifier.local !== specifier.imported
            ? `${specifier.imported} as ${specifier.local}`
            : specifier.imported);
      summary?.imports.push({ source: statement.source, resolved, names });
      const target = byFile.get(resolved);
      if (target && !target.importedBy.includes(file.path)) target.importedBy.push(file.path);
      const verb = statement.reExport ? "re-exports" : "imports";
      const what = names.length ? names.join(", ") : "side effects";
      addRow({
        key: `imp-${file.path}-${resolved}-${statement.source}`,
        kind: statement.reExport ? "export" : "import",
        label: `${file.path} → ${verb} ${what} from ${resolved}`,
        fromFile: file.path,
        toFile: resolved,
        blockName: statement.specifiers[0]?.imported ?? "",
      });
    }
  }
  rows.sort((left, right) => left.label.localeCompare(right.label));
  return { rows: [...rows, ...testRows], byFile };
}

// --- In-tree connection wires ------------------------------------------

// Below this panel width the angular wires hide and only the import /
// export count badges stay; names and export arrows need the room.
export const treeWireMinWidth = 330;
// Right-hand gutter the wires run in, reserved only while they show.
export const treeWireGutter = 76;

export interface TreeWireAnchor {
  y: number;
  // Right edge of the row's visible content (name, type, badges),
  // including its depth indent. The dot and arrowhead hug this edge;
  // the vertical bend lane runs near the panel's right edge instead.
  contentRight: number;
}

export interface TreeWire {
  key: string;
  kind: ConnectionRow["kind"];
  label: string;
  fromFile: string;
  toFile: string;
  path: string;
  laneX: number;
  sourceY: number;
  targetY: number;
  sourceRight: number;
  targetRight: number;
  focused: boolean;
}

// Space between the widest row content and the leftmost bend lane.
const treeWireClearance = 14;
// Distance from the panel's right edge to the rightmost bend lane.
const treeWireEdgeMargin = 12;
// Widest gap between neighbouring bend lanes; lanes compress toward
// each other only when many overlapping spans must fit the panel.
const treeWireLaneSpacing = 14;

// treeWirePaths turns connections between visible file rows into
// angular wire paths, Space style: dot beside the source (exporter)
// row's content, straight run in its own bend lane, arrowhead beside
// the importing row's content. The bend lanes sit near the panel's
// right edge, spread leftward from it, so the vertical runs clear
// the rows instead of overlapping their names and badges. Slim
// panels get no wires at all.
export function treeWirePaths(
  rows: ConnectionRow[],
  rowAnchors: Map<string, TreeWireAnchor | number>,
  width: number,
  currentFile = "",
): TreeWire[] {
  if (width < treeWireMinWidth) return [];
  // Rows measured before content edges existed (and plain tests) may
  // pass only a centre; treat their content as ending at the gutter.
  const anchorOf = (path: string): TreeWireAnchor | undefined => {
    const anchor = rowAnchors.get(path);
    if (anchor === undefined) return undefined;
    return typeof anchor === "number"
      ? { y: anchor, contentRight: width - treeWireGutter }
      : anchor;
  };
  const seen = new Set<string>();
  const candidates: {
    row: ConnectionRow;
    source: TreeWireAnchor;
    target: TreeWireAnchor;
  }[] = [];
  for (const row of rows) {
    if (!row.fromFile || !row.toFile || row.fromFile === row.toFile) continue;
    const pair = `${row.kind}:${row.fromFile}->${row.toFile}`;
    if (seen.has(pair)) continue;
    seen.add(pair);
    const source = anchorOf(row.toFile);
    const target = anchorOf(row.fromFile);
    if (!source || !target) continue;
    candidates.push({ row, source, target });
  }
  // Longest spans first, so short wires fill the lanes they leave free.
  candidates.sort((left, right) =>
    Math.abs(right.source.y - right.target.y) - Math.abs(left.source.y - left.target.y));
  // First pass: give each wire a lane number, reusing a lane only
  // when its span clears every span already in that lane.
  const placed: { lane: number; low: number; high: number }[] = [];
  const laneOf = new Map<(typeof candidates)[number], number>();
  for (const candidate of candidates) {
    const low = Math.min(candidate.source.y, candidate.target.y) - 3;
    const high = Math.max(candidate.source.y, candidate.target.y) + 3;
    let lane = 0;
    while (placed.some((other) =>
      other.lane === lane && high >= other.low && low <= other.high)) {
      lane += 1;
    }
    placed.push({ lane, low, high });
    laneOf.set(candidate, lane);
  }
  // Second pass: map lane numbers onto x positions anchored at the
  // panel's right edge, stepping left. The leftmost lane stays clear
  // of the widest row content; spacing compresses only when many
  // overlapping spans must fit between that content and the edge.
  const laneCount = placed.reduce((most, entry) => Math.max(most, entry.lane + 1), 0);
  const rightmostLaneX = width - treeWireEdgeMargin;
  const widestContent = candidates.reduce(
    (most, { source, target }) => Math.max(most, source.contentRight, target.contentRight),
    0,
  );
  const laneZoneWidth = rightmostLaneX - (widestContent + treeWireClearance);
  const laneSpacing = laneCount <= 1
    ? 0
    : Math.min(treeWireLaneSpacing, Math.max(0, laneZoneWidth) / (laneCount - 1));
  const wires: TreeWire[] = [];
  for (const candidate of candidates) {
    const { row, source, target } = candidate;
    const laneX = rightmostLaneX - (laneOf.get(candidate) ?? 0) * laneSpacing;
    const sourceRight = Math.round(source.contentRight);
    const targetRight = Math.round(target.contentRight);
    const roundedLaneX = Math.round(laneX);
    wires.push({
      key: row.key,
      kind: row.kind,
      label: row.label,
      fromFile: row.fromFile,
      toFile: row.toFile,
      path: `M ${sourceRight + 4} ${source.y} H ${roundedLaneX} V ${target.y} H ${targetRight + 11}`,
      laneX: roundedLaneX,
      sourceY: source.y,
      targetY: target.y,
      sourceRight,
      targetRight,
      focused: row.fromFile === currentFile || row.toFile === currentFile,
    });
  }
  // Focused wires last so they draw over the quiet ones.
  return wires.sort((left, right) => Number(left.focused) - Number(right.focused));
}
