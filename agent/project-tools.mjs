// Project format/lint tools inside the agent container: Prettier,
// Biome, and Stylelint. Only the project's own installed copy runs —
// no bundled substitute, because a different version or plugin set
// would format and report differently. Every run is explicit (the
// editor button/shortcut); nothing here runs on save or while typing.
// Text goes through stdin, so unsaved edits are what the tool sees
// and fixed/formatted text comes back for the editor to apply as an
// unsaved edit. The tool process never writes the file.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const maxDiagnostics = 200;
const maxOutputBytes = 4 * 1024 * 1024;
const runTimeoutMs = 30000;

export const projectToolIds = ["prettier", "biome", "stylelint"];

const toolLabels = { prettier: "Prettier", biome: "Biome", stylelint: "Stylelint" };

// File kinds each tool owns here. A project config can still ignore a
// file; that is reported honestly instead of inventing output.
const supportedExtensions = {
  prettier: [
    ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts", ".vue",
    ".css", ".scss", ".less", ".html", ".json", ".jsonc", ".md", ".markdown",
    ".yaml", ".yml", ".graphql", ".gql",
  ],
  biome: [
    ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts",
    ".json", ".jsonc", ".css", ".graphql", ".gql",
  ],
  stylelint: [".css", ".scss", ".sass", ".less", ".vue", ".html"],
};

// Operations each tool offers: format (rewrite style), check
// (diagnostics), fix (apply the tool's own automatic fixes).
const toolOperations = {
  prettier: ["format"],
  biome: ["format", "check", "fix"],
  stylelint: ["check", "fix"],
};

const configNames = {
  prettier: [
    ".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yml",
    ".prettierrc.yaml", ".prettierrc.toml", ".prettierrc.js", ".prettierrc.cjs",
    ".prettierrc.mjs", "prettier.config.js", "prettier.config.cjs",
    "prettier.config.mjs", "prettier.config.ts",
  ],
  biome: ["biome.json", "biome.jsonc"],
  stylelint: [
    ".stylelintrc", ".stylelintrc.json", ".stylelintrc.yml", ".stylelintrc.yaml",
    ".stylelintrc.js", ".stylelintrc.cjs", ".stylelintrc.mjs",
    "stylelint.config.js", "stylelint.config.cjs", "stylelint.config.mjs",
    "stylelint.config.ts",
  ],
};

// Package folder and bin entry inside node_modules, per tool.
const packageBins = {
  prettier: { packageName: "prettier", bins: ["bin/prettier.cjs", "bin-prettier.js"] },
  biome: { packageName: "@biomejs/biome", bins: ["bin/biome"] },
  stylelint: { packageName: "stylelint", bins: ["bin/stylelint.mjs", "bin/stylelint.js"] },
};

// toolFileSupported mirrors the extension lists above.
export function toolFileSupported(tool, filePath) {
  const lower = String(filePath || "").toLowerCase();
  return (supportedExtensions[tool] ?? []).some((extension) => lower.endsWith(extension));
}

// isSecretPath keeps project tools off secret files, like ESLint/LSP.
export function isSecretPath(filePath) {
  const name = path.basename(String(filePath || ""));
  return /^\.env($|\.)/i.test(name) || /\.(pem|key)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa)/i.test(name) || /credentials/i.test(name) ||
    name === ".npmrc" || name === ".netrc";
}

// ancestorDirs lists folders from the file up to the project root,
// nearest first, so nested packages use their own tool and config.
export function ancestorDirs(projectDir, filePath) {
  const dirs = [];
  let current = path.dirname(path.join(projectDir, filePath));
  while (true) {
    dirs.push(current);
    if (current === projectDir) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    if (parent !== projectDir && !parent.startsWith(projectDir + path.sep)) break;
    current = parent;
  }
  return dirs;
}

function packageVersion(packageDir) {
  try {
    return String(JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")).version ?? "");
  } catch {
    return "";
  }
}

function packageHasToolKey(dir, tool) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    return Boolean(parsed && typeof parsed === "object" && parsed[tool]);
  } catch {
    return false;
  }
}

// resolveProjectTool finds the nearest project install and config for
// one tool and file. Returns { argv, cwd, configPath, serverLabel,
// note } or { unavailable: "plain reason" }.
export function resolveProjectTool(tool, projectDir, filePath, env = process.env) {
  const label = toolLabels[tool] ?? tool;
  if (!projectToolIds.includes(tool)) return { unavailable: `unknown project tool: ${tool}` };
  if (!toolFileSupported(tool, filePath)) {
    return { unavailable: `${label} does not run on ${path.basename(String(filePath || "this file"))} here` };
  }
  if (isSecretPath(filePath)) return { unavailable: `${label} stays off secret files` };
  // Test hook: fake tool commands as JSON, e.g.
  // {"prettier":["node","/tmp/fake-prettier.mjs"]}. Internal only.
  if (env.CODECELOT_PROJECT_TOOLS_COMMAND_JSON) {
    try {
      const commands = JSON.parse(env.CODECELOT_PROJECT_TOOLS_COMMAND_JSON);
      const argv = commands?.[tool];
      if (Array.isArray(argv) && argv.length && argv.every((part) => typeof part === "string")) {
        return { argv, cwd: projectDir, configPath: "", serverLabel: `fake ${label}`, note: "" };
      }
    } catch { /* fall through to project resolution */ }
  }
  const { packageName, bins } = packageBins[tool];
  let packageDir = "";
  let binPath = "";
  let configDir = "";
  let configPath = "";
  for (const dir of ancestorDirs(projectDir, filePath)) {
    if (!packageDir) {
      const candidate = path.join(dir, "node_modules", packageName);
      const foundBin = bins.find((bin) => existsSync(path.join(candidate, bin)));
      if (foundBin) {
        packageDir = candidate;
        binPath = path.join(candidate, foundBin);
      }
    }
    if (!configDir) {
      const found = configNames[tool].find((name) => existsSync(path.join(dir, name)));
      if (found) {
        configDir = dir;
        configPath = path.relative(projectDir, path.join(dir, found)).split(path.sep).join("/");
      } else if (tool !== "biome" && packageHasToolKey(dir, tool)) {
        configDir = dir;
        configPath = path.relative(projectDir, path.join(dir, "package.json")).split(path.sep).join("/");
      }
    }
    if (packageDir && configDir) break;
  }
  if (!packageDir) {
    return {
      unavailable: configDir
        ? `${label} config found, but ${label} is not installed in the project; install dependencies (Run project tab) and it will run here`
        : `${label} is not installed in the project; install it as a project dependency and it will run here`,
    };
  }
  // Stylelint has no useful defaults: without a config it errors, so
  // say so before running. Prettier and Biome format with defaults.
  if (tool === "stylelint" && !configDir) {
    return { unavailable: "No Stylelint config found for this file (.stylelintrc* or a stylelint key in package.json); add one to enable Stylelint here" };
  }
  const version = packageVersion(packageDir);
  // Biome's bin is a JS wrapper in the npm package; run it with Node
  // like the others so no executable bit or platform shim is needed.
  return {
    argv: [process.execPath, binPath],
    cwd: configDir || projectDir,
    configPath,
    serverLabel: `${label} ${version || ""} (project)`.replace(/\s+/g, " ").trim(),
    note: configPath ? `config ${configPath}` : `${label} defaults (no config found)`,
  };
}

// conciseError picks the first useful line of tool stderr.
function conciseError(text, label) {
  const lines = String(text || "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const useful = lines.find((line) => !/^\[?(error|warn)\]?[:\s]*$/i.test(line)) || lines[0];
  return (useful || `${label} failed to run`).slice(0, 500);
}

function diagnostic(line, character, endLine, endCharacter, severity, message, source, code) {
  return {
    line: Math.max(0, line), character: Math.max(0, character),
    endLine: Math.max(0, endLine), endCharacter: Math.max(0, endCharacter),
    severity, message: String(message ?? "").trim().slice(0, 500),
    source, code: code ? String(code) : "",
  };
}

// normalizeStylelintResult flattens the JSON report (stderr) to the
// editor diagnostic shape. Fixed text rides on stdout with --fix.
export function normalizeStylelintResult(reportText) {
  let parsed = null;
  try { parsed = JSON.parse(reportText); } catch { /* handled by caller */ }
  const first = Array.isArray(parsed) ? parsed[0] : null;
  if (!first) return null;
  const warnings = Array.isArray(first.warnings) ? first.warnings : [];
  const diagnostics = warnings.slice(0, maxDiagnostics).map((warning) => {
    const rule = warning.rule ? String(warning.rule) : "";
    const message = String(warning.text ?? "").replace(
      rule ? new RegExp(`\\s*\\(${rule.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)\\s*$`) : /$^/,
      "",
    );
    return diagnostic(
      (warning.line ?? 1) - 1, (warning.column ?? 1) - 1,
      (warning.endLine ?? warning.line ?? 1) - 1,
      (warning.endColumn ?? warning.column ?? 1) - 1,
      warning.severity === "warning" ? 2 : 1,
      message, "stylelint", rule,
    );
  });
  return {
    diagnostics,
    ignored: first.ignored === true,
    fixableCount: warnings.filter((warning) => warning.fix).length,
  };
}

// byteOffsetToPosition converts a UTF-8 byte offset (Biome spans) to
// a 0-based line/character in UTF-16 units, as the editor counts.
export function byteOffsetToPosition(text, byteOffset) {
  const bytes = Buffer.from(text, "utf8");
  const clamped = Math.max(0, Math.min(Number(byteOffset) || 0, bytes.length));
  const before = bytes.slice(0, clamped).toString("utf8");
  const line = before.split("\n").length - 1;
  return { line, character: before.length - (before.lastIndexOf("\n") + 1) };
}

function biomeMessageText(message) {
  if (typeof message === "string") return message;
  if (Array.isArray(message)) {
    return message.map((part) =>
      typeof part === "string" ? part : String(part?.content ?? part?.text ?? "")).join("");
  }
  if (message && typeof message === "object") {
    return String(message.content ?? message.text ?? "");
  }
  return "";
}

// normalizeBiomeResult flattens the JSON reporter output. Spans are
// byte offsets; description/category/severity carry the finding.
export function normalizeBiomeResult(reportText, text) {
  let parsed = null;
  try { parsed = JSON.parse(reportText); } catch { /* handled by caller */ }
  if (!parsed || !Array.isArray(parsed.diagnostics)) return null;
  const diagnostics = parsed.diagnostics.slice(0, maxDiagnostics).map((entry) => {
    const span = entry.location?.span;
    const startOffset = Array.isArray(span) ? span[0] : span?.start ?? 0;
    const endOffset = Array.isArray(span) ? span[1] : span?.end ?? startOffset;
    const start = byteOffsetToPosition(text, startOffset);
    const end = byteOffsetToPosition(text, endOffset);
    const severity = entry.severity === "error" ? 1
      : entry.severity === "warning" || entry.severity === "warn" ? 2 : 3;
    return diagnostic(
      start.line, start.character, end.line, end.character, severity,
      biomeMessageText(entry.description) || biomeMessageText(entry.message),
      "biome", entry.category ?? entry.code ?? "",
    );
  });
  const skipped = Number(parsed.summary?.skipped ?? 0);
  return {
    diagnostics,
    ignored: diagnostics.length === 0 && skipped > 0,
    fixableCount: 0,
  };
}

// toolArgs builds the stdin invocation for one tool operation. The
// absolute file path tells the tool which config/parser applies; the
// file itself is never read or written by the tool.
function toolArgs(tool, operation, absolutePath) {
  if (tool === "prettier") {
    return ["--stdin-filepath", absolutePath, "--log-level", "warn"];
  }
  if (tool === "biome") {
    if (operation === "format") return ["format", `--stdin-file-path=${absolutePath}`];
    if (operation === "fix") {
      return ["lint", "--write", `--stdin-file-path=${absolutePath}`, "--max-diagnostics=200"];
    }
    return ["lint", `--stdin-file-path=${absolutePath}`, "--reporter=json", "--max-diagnostics=200"];
  }
  // stylelint
  const args = ["--stdin", "--stdin-filename", absolutePath, "--formatter", "json"];
  if (operation === "fix") args.push("--fix");
  return args;
}

// ProjectToolRunner runs one explicit tool operation per request. No
// process is kept alive, so config/dependency changes are always seen.
export class ProjectToolRunner {
  constructor({ workspaceRoot, projectDirFor, childEnv, env = process.env }) {
    this.workspaceRoot = workspaceRoot;
    this.projectDirFor = projectDirFor;
    this.childEnv = childEnv;
    this.env = env;
  }

  // statusOf lists every tool for one file: available with its
  // operations, or the plain reason it cannot run.
  statusOf(projectDir, filePath) {
    return projectToolIds.map((tool) => {
      const resolved = resolveProjectTool(tool, projectDir, filePath, this.env);
      if (resolved.unavailable) {
        return { id: tool, label: toolLabels[tool], available: false, reason: resolved.unavailable, operations: [] };
      }
      return {
        id: tool,
        label: toolLabels[tool],
        available: true,
        server: resolved.serverLabel,
        configPath: resolved.configPath,
        note: resolved.note,
        operations: toolOperations[tool],
      };
    });
  }

  async handle(body) {
    const project = String(body?.project || "");
    const filePath = String(body?.path || "");
    const text = typeof body?.text === "string" ? body.text : "";
    const action = String(body?.action || "status");
    let projectDir;
    try {
      projectDir = this.projectDirFor(project);
    } catch (error) {
      return { available: false, tools: [], diagnostics: [], reason: error.message };
    }
    // Confinement: the file must stay inside the project folder.
    const absolutePath = path.resolve(projectDir, filePath);
    let realProject = projectDir;
    try { realProject = realpathSync(projectDir); } catch { /* projectDirFor already checked */ }
    if (!filePath || (absolutePath !== realProject && !absolutePath.startsWith(realProject + path.sep))) {
      return { available: false, tools: [], diagnostics: [], reason: "Project tools stay inside the project folder" };
    }
    if (action === "status") {
      return { available: true, tools: this.statusOf(projectDir, filePath), diagnostics: [] };
    }
    const tool = String(body?.tool || "");
    const operation = String(body?.operation || "");
    const label = toolLabels[tool] ?? tool;
    if (!toolOperations[tool]?.includes(operation)) {
      return {
        available: false, tool, operation, diagnostics: [],
        reason: `${label} does not offer ${operation || "that operation"} here`,
      };
    }
    const resolved = resolveProjectTool(tool, projectDir, filePath, this.env);
    if (resolved.unavailable) {
      return { available: false, tool, operation, diagnostics: [], reason: resolved.unavailable };
    }
    // Biome's stdin lint only applies fixes; it does not report
    // diagnostics for piped text. Check therefore lints a temp copy
    // inside the agent container with the project's config path, and
    // deletes it after. The project file is never touched.
    if (tool === "biome" && operation === "check") {
      const base = {
        tool, operation,
        server: resolved.serverLabel,
        configPath: resolved.configPath,
        note: resolved.note,
      };
      const tempDir = mkdtempSync(path.join(tmpdir(), "codecelot-biome-"));
      try {
        const tempFile = path.join(tempDir, path.basename(filePath));
        writeFileSync(tempFile, text);
        const result = await this.run(resolved.argv[0], [
          ...resolved.argv.slice(1),
          "lint",
          `--config-path=${resolved.cwd}`,
          "--reporter=json",
          "--max-diagnostics=200",
          tempFile,
        ], resolved.cwd, "");
        if (result.timedOut) {
          return {
            ...base, available: false, diagnostics: [],
            reason: "Biome took too long and was stopped; check the project config for a slow plugin",
          };
        }
        const normalized = normalizeBiomeResult(result.stdout, text);
        if (!normalized || (result.code !== 0 && result.code !== 1)) {
          return {
            ...base, available: false, diagnostics: [],
            reason: `Biome could not run: ${conciseError(result.stderr || result.stdout, label)}`,
          };
        }
        return { ...base, available: true, ...normalized };
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
    const args = [...resolved.argv.slice(1), ...toolArgs(tool, operation, absolutePath)];
    const result = await this.run(resolved.argv[0], args, resolved.cwd, text);
    const base = {
      tool, operation,
      server: resolved.serverLabel,
      configPath: resolved.configPath,
      note: resolved.note,
    };
    if (result.timedOut) {
      return {
        ...base, available: false, diagnostics: [],
        reason: `${label} took too long and was stopped; check the project config for a slow plugin`,
      };
    }
    if (tool === "prettier") {
      if (result.code !== 0) {
        return {
          ...base, available: false, diagnostics: [],
          reason: `${label} could not run: ${conciseError(result.stderr || result.stdout, label)}`,
        };
      }
      return {
        ...base, available: true, diagnostics: [],
        formattedText: result.stdout,
        changed: result.stdout !== text,
        ignored: result.stdout === text && /ignored/i.test(result.stderr),
      };
    }
    if (tool === "biome" && operation === "format") {
      if (result.code !== 0) {
        return {
          ...base, available: false, diagnostics: [],
          reason: `${label} could not format: ${conciseError(result.stderr || result.stdout, label)}`,
        };
      }
      return {
        ...base, available: true, diagnostics: [],
        formattedText: result.stdout,
        changed: result.stdout !== text,
      };
    }
    if (tool === "biome" && operation === "fix") {
      // Fixed text on stdout, diagnostics on stderr. Exit 1 means
      // findings remain; the fixed text is still the tool's output.
      if (result.code !== 0 && result.code !== 1) {
        return {
          ...base, available: false, diagnostics: [],
          reason: `${label} could not fix: ${conciseError(result.stderr || result.stdout, label)}`,
        };
      }
      return {
        ...base, available: true, diagnostics: [],
        fixedText: result.stdout,
        changed: result.stdout !== text,
      };
    }
    if (tool === "biome") {
      const normalized = normalizeBiomeResult(result.stdout, text)
        ?? normalizeBiomeResult(result.stderr, text);
      if (!normalized || (result.code !== 0 && result.code !== 1)) {
        return {
          ...base, available: false, diagnostics: [],
          reason: `${label} could not run: ${conciseError(result.stderr || result.stdout, label)}`,
        };
      }
      return { ...base, available: true, ...normalized };
    }
    // stylelint: JSON report on stderr, fixed text on stdout with
    // --fix. Exit 2 means lint problems; 0 clean; other codes fail.
    const normalized = normalizeStylelintResult(result.stderr)
      ?? normalizeStylelintResult(result.stdout);
    if (!normalized || (result.code !== 0 && result.code !== 2)) {
      return {
        ...base, available: false, diagnostics: [],
        reason: `${label} could not run: ${conciseError(result.stderr || result.stdout, label)}`,
      };
    }
    return {
      ...base,
      available: true,
      ...normalized,
      ...(operation === "fix" && typeof result.stdout === "string" && result.stdout
        ? { fixedText: result.stdout, changed: result.stdout !== text }
        : {}),
    };
  }

  run(command, args, cwd, input) {
    return new Promise((resolve) => {
      const child = spawn(command, args, {
        cwd,
        env: { ...this.childEnv(), NO_COLOR: "1", FORCE_COLOR: "0" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, runTimeoutMs);
      child.stdout.on("data", (chunk) => {
        if (stdout.length < maxOutputBytes) stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        if (stderr.length < maxOutputBytes) stderr += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: error.message, timedOut });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr, timedOut });
      });
      child.stdin.end(input);
    });
  }
}
