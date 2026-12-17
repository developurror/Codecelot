// Project ESLint inside the agent container. ESLint executes the
// project's own config and plugins, so it belongs behind the same
// container boundary as the language servers and harness. Only a
// project-installed ESLint runs: no bundled substitute, because a
// different version or plugin set would report different rules.
// Text is linted through stdin, so unsaved edits are checked and
// --fix-dry-run can return fixed text without writing the file.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const maxDiagnostics = 200;
const maxOutputBytes = 4 * 1024 * 1024;
const runTimeoutMs = 30000;
const configNames = [
  "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs",
  "eslint.config.ts", "eslint.config.mts", "eslint.config.cts",
  ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json",
  ".eslintrc.yml", ".eslintrc.yaml", ".eslintrc",
];

// eslintFileSupported mirrors the editor file kinds ESLint commonly
// owns. A project config can still ignore a file; that is reported
// honestly instead of inventing diagnostics.
export function eslintFileSupported(filePath) {
  return /\.(vue|tsx?|jsx?|mjs|cjs|mts|cts)$/i.test(String(filePath || ""));
}

// isSecretPath keeps ESLint off secret files, like the language server.
export function isSecretPath(filePath) {
  const name = path.basename(String(filePath || ""));
  return /^\.env($|\.)/i.test(name) || /\.(pem|key)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa)/i.test(name) || /credentials/i.test(name) ||
    name === ".npmrc" || name === ".netrc";
}

// ancestorDirs lists folders from the file up to the project root,
// nearest first, so nested packages use their own ESLint and config.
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

function packageHasEslintConfig(dir) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    return Boolean(parsed && typeof parsed === "object" && parsed.eslintConfig);
  } catch {
    return false;
  }
}

// resolveEslint finds the nearest project ESLint and config. Returns
// { argv, cwd, configPath, serverLabel, note } or { unavailable }.
export function resolveEslint(projectDir, filePath, env = process.env) {
  if (!eslintFileSupported(filePath)) {
    return { unavailable: `ESLint does not run on ${path.basename(String(filePath || "this file"))} here (JavaScript, TypeScript, and Vue only)` };
  }
  if (isSecretPath(filePath)) return { unavailable: "ESLint stays off secret files" };
  // Test hook: a fake ESLint command as a JSON argv array. Internal only.
  if (env.CODECELOT_ESLINT_COMMAND_JSON) {
    try {
      const argv = JSON.parse(env.CODECELOT_ESLINT_COMMAND_JSON);
      if (Array.isArray(argv) && argv.length && argv.every((part) => typeof part === "string")) {
        return { argv, cwd: projectDir, configPath: "", serverLabel: "fake ESLint", note: "" };
      }
    } catch { /* fall through to project resolution */ }
  }
  let eslintDir = "";
  let configDir = "";
  let configPath = "";
  for (const dir of ancestorDirs(projectDir, filePath)) {
    if (!eslintDir) {
      const candidate = path.join(dir, "node_modules", "eslint");
      if (existsSync(path.join(candidate, "bin", "eslint.js"))) eslintDir = candidate;
    }
    if (!configDir) {
      const found = configNames.find((name) => existsSync(path.join(dir, name)));
      if (found) {
        configDir = dir;
        configPath = path.relative(projectDir, path.join(dir, found)).split(path.sep).join("/");
      } else if (packageHasEslintConfig(dir)) {
        configDir = dir;
        configPath = path.relative(projectDir, path.join(dir, "package.json")).split(path.sep).join("/");
      }
    }
    if (eslintDir && configDir) break;
  }
  if (!configDir) {
    return { unavailable: "No ESLint config found for this file (eslint.config.* or .eslintrc*); add one to the project to enable ESLint here" };
  }
  if (!eslintDir) {
    return { unavailable: "ESLint config found, but ESLint is not installed in the project; install dependencies (Run project tab) and it will run here" };
  }
  const version = packageVersion(eslintDir);
  return {
    argv: [process.execPath, path.join(eslintDir, "bin", "eslint.js")],
    cwd: configDir,
    configPath,
    serverLabel: `ESLint ${version || ""} (project)`.replace(/\s+/g, " ").trim(),
    note: configPath ? `config ${configPath}` : "",
  };
}

// normalizeEslintResult flattens ESLint JSON output to the editor's
// diagnostic shape (0-based lines, severity 1 error / 2 warning).
export function normalizeEslintResult(result) {
  const first = Array.isArray(result) ? result[0] : null;
  const messages = Array.isArray(first?.messages) ? first.messages : [];
  const ignored = messages.some((message) =>
    /file ignored/i.test(String(message.message ?? "")));
  const shown = ignored ? [] : messages;
  const diagnostics = shown.slice(0, maxDiagnostics).map((message) => ({
    line: Math.max(0, (message.line ?? 1) - 1),
    character: Math.max(0, (message.column ?? 1) - 1),
    endLine: Math.max(0, (message.endLine ?? message.line ?? 1) - 1),
    endCharacter: Math.max(0, (message.endColumn ?? message.column ?? 1) - 1),
    severity: message.severity === 2 ? 1 : 2,
    message: String(message.message ?? "").trim().slice(0, 500),
    source: "eslint",
    code: message.ruleId ? String(message.ruleId) : "",
    fixable: Boolean(message.fix),
  }));
  return {
    diagnostics,
    fixedText: typeof first?.output === "string" ? first.output : null,
    fixableCount: typeof first?.fixableErrorCount === "number"
      || typeof first?.fixableWarningCount === "number"
      ? (first.fixableErrorCount ?? 0) + (first.fixableWarningCount ?? 0)
      : diagnostics.filter((entry) => entry.fixable).length,
    ignored,
  };
}

function conciseError(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const useful = lines.find((line) => !/^Oops!|^ESLint:/i.test(line)) || lines[0] || "ESLint failed to run";
  return useful.slice(0, 500);
}

// EslintRunner runs one lint (or fix-dry-run) per request. No process
// is kept alive: ESLint has no useful session protocol here, and a
// fresh run always sees the current config and dependencies.
export class EslintRunner {
  constructor({ workspaceRoot, projectDirFor, childEnv }) {
    this.workspaceRoot = workspaceRoot;
    this.projectDirFor = projectDirFor;
    this.childEnv = childEnv;
  }

  async handle(body) {
    const project = String(body?.project || "");
    const filePath = String(body?.path || "");
    const text = typeof body?.text === "string" ? body.text : "";
    const fix = Boolean(body?.fix);
    let projectDir;
    try {
      projectDir = this.projectDirFor(project);
    } catch (error) {
      return { available: false, diagnostics: [], fixableCount: 0, reason: error.message };
    }
    // Confinement: the file must stay inside the project folder.
    const absolutePath = path.resolve(projectDir, filePath);
    let realProject = projectDir;
    try { realProject = realpathSync(projectDir); } catch { /* projectDirFor already checked */ }
    if (absolutePath !== realProject && !absolutePath.startsWith(realProject + path.sep)) {
      return { available: false, diagnostics: [], fixableCount: 0, reason: "ESLint stays inside the project folder" };
    }
    const resolved = resolveEslint(projectDir, filePath);
    if (resolved.unavailable) {
      return { available: false, diagnostics: [], fixableCount: 0, reason: resolved.unavailable };
    }
    const args = [
      ...resolved.argv.slice(1),
      "--stdin",
      "--stdin-filename", absolutePath,
      "--format", "json",
      "--no-error-on-unmatched-pattern",
    ];
    if (fix) args.push("--fix-dry-run");
    const result = await this.run(resolved.argv[0], args, resolved.cwd, text);
    if (result.timedOut) {
      return {
        available: false, diagnostics: [], fixableCount: 0, server: resolved.serverLabel,
        reason: "ESLint took too long and was stopped; check the project config for a slow rule or plugin",
      };
    }
    let parsed = null;
    try { parsed = JSON.parse(result.stdout); } catch { /* handled below */ }
    if (!parsed || (result.code !== 0 && result.code !== 1)) {
      return {
        available: false, diagnostics: [], fixableCount: 0, server: resolved.serverLabel,
        reason: `ESLint could not run: ${conciseError(result.stderr || result.stdout)}`,
      };
    }
    const normalized = normalizeEslintResult(parsed);
    return {
      available: true,
      server: resolved.serverLabel,
      configPath: resolved.configPath,
      ignored: normalized.ignored,
      diagnostics: normalized.diagnostics,
      fixableCount: normalized.fixableCount,
      ...(fix && typeof normalized.fixedText === "string"
        ? { fixedText: normalized.fixedText } : {}),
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
        if (stderr.length < 64 * 1024) stderr += chunk;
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
