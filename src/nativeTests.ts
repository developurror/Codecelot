// Native test suites: the project's own test runner (Vitest, Jest,
// pytest, go test, cargo test, or a custom command), detected from
// project files, chosen by the user, run in the agent container, and
// parsed into one concise result. Pure parsing here; App.tsx fetches
// config texts and posts the command to the agent container.

export type NativeRunnerId = "vitest" | "jest" | "angular" | "node" | "pytest" | "go" | "cargo" | "custom";

export interface NativeSuite {
  id: string; // runner + dir, stable for the saved choice
  runner: NativeRunnerId;
  label: string;
  dir: string; // project-relative folder, "" for project root
  command: string[]; // argv, run without a shell
  evidence: string; // why this suite was detected, plain words
}

export interface NativeFailure {
  name: string;
  detail: string;
}

export interface NativeResult {
  status: "passed" | "failed" | "error";
  runner: NativeRunnerId;
  label: string;
  dir: string;
  command: string[];
  exitCode: number;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  total: number | null;
  durationMs: number | null;
  failures: NativeFailure[];
  summary: string;
  // Plain first error line for runs with no test summary (browser
  // failed to start, compile error, runner missing). "" when the
  // counts already tell the story.
  reason: string;
  outputTail: string;
}

export const nativeRunnerLabels: Record<NativeRunnerId, string> = {
  vitest: "Vitest",
  jest: "Jest",
  angular: "Angular (ng test)",
  node: "Project tests (npm test)",
  pytest: "pytest",
  go: "go test",
  cargo: "cargo test",
  custom: "Custom command",
};

// nativeCommand is the argv for one runner. Vitest/Jest use the
// project's own install only (--no-install never downloads). go test
// emits JSON events so per-test results parse exactly.
export function nativeCommand(runner: NativeRunnerId): string[] {
  switch (runner) {
    case "vitest": return ["npx", "--no-install", "vitest", "run"];
    case "jest": return ["npx", "--no-install", "jest", "--ci"];
    case "angular": return angularTestCommand("");
    case "node": return ["npm", "test"];
    case "pytest": return ["python3", "-m", "pytest", "-q"];
    case "go": return ["go", "test", "-json", "./..."];
    case "cargo": return ["cargo", "test"];
    default: return [];
  }
}

// angularTestCommand is ng test run once, never watch mode: plain
// `ng test` (what npm test runs) waits forever in the container,
// which read as a stuck suite with an empty console. Karma also
// needs a headless browser; the agent image ships Chromium and
// CHROME_BIN points Karma at it.
export function angularTestCommand(builder: string): string[] {
  const command = ["npx", "--no-install", "ng", "test", "--watch=false"];
  if (/karma/i.test(builder)) command.push("--browsers=ChromeHeadless");
  return command;
}

// angularTestBuilder reads the test builder from angular.json text
// (first project with a test target), "" when unreadable.
export function angularTestBuilder(angularJsonText: string): string {
  try {
    const parsed = JSON.parse(angularJsonText) as {
      projects?: Record<string, { architect?: Record<string, { builder?: string }> }>;
    };
    for (const project of Object.values(parsed.projects ?? {})) {
      const builder = project.architect?.test?.builder;
      if (builder) return builder;
    }
  } catch { /* unreadable angular.json: default command still runs once */ }
  return "";
}

// matchingTestFile names the native test file beside one source file:
// PostCard.vue and PostCard.ts both pair with PostCard.test.ts, a .tsx
// component with .test.tsx, plain JS with .test.js. A test file pairs
// with itself. Existing nearby conventions (for example __tests__/)
// still win when the project already has them; this is the default
// target, never the source/component file itself.
export function matchingTestFile(path: string): string {
  const clean = path.replace(/\\/g, "/");
  if (!clean || /\.test\.[^/]+$/i.test(clean) || /\.spec\.[^/]+$/i.test(clean)) return clean;
  if (/\.(vue|svelte|ts|mts|cts)$/i.test(clean)) {
    return clean.replace(/\.(vue|svelte|ts|mts|cts)$/i, ".test.ts");
  }
  if (/\.tsx$/i.test(clean)) return clean.replace(/\.tsx$/i, ".test.tsx");
  if (/\.(js|mjs|cjs|jsx)$/i.test(clean)) {
    return clean.replace(/\.(js|mjs|cjs|jsx)$/i, ".test.$1");
  }
  return `${clean}.test.ts`;
}

// harnessTestFile names Codecelot's own spec-card file (.test.js with
// assertEqual/assertTrue/assertThrows). It is deliberately separate
// from a native .test.ts file, whose assertions come from its suite.
export function harnessTestFile(path: string): string {
  return matchingTestFile(path).replace(/\.test\.(ts|tsx|mts|cts)$/i, ".test.js");
}

// usesInSourceVitest reports whether project texts already use
// Vitest in-source tests (import.meta.vitest or includeSource), the
// one case where a test may live inside its source file.
export function usesInSourceVitest(files: { path: string; text: string }[]): boolean {
  return files.some((file) =>
    /\bimport\.meta\.vitest\b/.test(file.text)
    || (/(^|\/)(vitest|vite)\.config\.[^/]+$/i.test(file.path)
      && /\bincludeSource\b/.test(file.text)));
}

function dirOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function baseOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? path : path.slice(at + 1);
}

// isNativeConfigPath names files whose text detection needs.
export function isNativeConfigPath(path: string): boolean {
  const base = baseOf(path);
  return base === "package.json" || base === "angular.json" || base === "pyproject.toml" || base === "pytest.ini"
    || base === "setup.cfg" || base === "requirements.txt" || base === "go.mod"
    || base === "Cargo.toml" || /^vitest\.(config|workspace)\./.test(base)
    || /^jest\.config\./.test(base);
}

interface PackageInfo {
  dir: string;
  deps: Set<string>;
  testScript: string;
  hasJestKey: boolean;
}

function readPackage(path: string, text: string): PackageInfo | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const deps = new Set<string>();
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      const group = parsed[field];
      if (group && typeof group === "object") {
        for (const name of Object.keys(group as Record<string, unknown>)) deps.add(name);
      }
    }
    const scripts = parsed.scripts && typeof parsed.scripts === "object"
      ? parsed.scripts as Record<string, unknown> : {};
    return {
      dir: dirOf(path),
      deps,
      testScript: typeof scripts.test === "string" ? scripts.test : "",
      hasJestKey: "jest" in parsed,
    };
  } catch {
    return null;
  }
}

// detectNativeSuites finds suites from file paths plus config texts
// (path -> text for isNativeConfigPath files). One suite per runner
// per folder; root folders sort first.
export function detectNativeSuites(
  paths: string[],
  texts: Record<string, string>,
): NativeSuite[] {
  const suites = new Map<string, NativeSuite>();
  const add = (runner: NativeRunnerId, dir: string, evidence: string, command?: string[]) => {
    const id = `${runner}:${dir}`;
    if (!suites.has(id)) {
      suites.set(id, {
        id, runner, dir, evidence,
        label: `${nativeRunnerLabels[runner]}${dir ? ` · ${dir}` : ""}`,
        command: command ?? nativeCommand(runner),
      });
    }
  };
  const angularDirs = new Set(paths
    .filter((path) => baseOf(path) === "angular.json")
    .map((path) => dirOf(path)));

  for (const path of paths) {
    const base = baseOf(path);
    const dir = dirOf(path);
    if (/^vitest\.(config|workspace)\./.test(base)) add("vitest", dir, base);
    if (/^jest\.config\./.test(base)) add("jest", dir, base);
    if (base === "pytest.ini") add("pytest", dir, base);
    if (base === "angular.json") {
      const builder = angularTestBuilder(texts[path] ?? "");
      add("angular", dir,
        builder ? `angular.json test builder: ${builder}` : "angular.json in project",
        angularTestCommand(builder));
    }
    if (base === "go.mod") add("go", dir, base);
    if (base === "Cargo.toml") add("cargo", dir, base);
    if (base === "package.json" && texts[path] !== undefined) {
      const info = readPackage(path, texts[path]);
      if (info) {
        if (info.deps.has("vitest") || /\bvitest\b/.test(info.testScript)) {
          add("vitest", dir, info.deps.has("vitest") ? "vitest in package.json" : "test script runs vitest");
        }
        const isAngular = angularDirs.has(dir) || info.deps.has("@angular/core")
          || /\bng\s+test\b/.test(info.testScript);
        if (isAngular) {
          const angularJson = texts[dir ? `${dir}/angular.json` : "angular.json"] ?? "";
          const builder = angularTestBuilder(angularJson);
          add("angular", dir,
            builder ? `angular.json test builder: ${builder}` : "Angular project (angular.json / @angular/core)",
            angularTestCommand(builder));
        }
        if (info.testScript && !isAngular && !/no test specified|\bvitest\b|\bjest\b/i.test(info.testScript)) {
          add("node", dir, `package.json test script: ${info.testScript}`);
        }
        if (info.deps.has("jest") || info.hasJestKey || /\bjest\b/.test(info.testScript)) {
          add("jest", dir, info.deps.has("jest") ? "jest in package.json" : "jest config in package.json");
        }
      }
    }
    if (base === "pyproject.toml" && texts[path] !== undefined) {
      if (/\[tool\.pytest/.test(texts[path]) || /\bpytest\b/.test(texts[path])) {
        add("pytest", dir, "pytest in pyproject.toml");
      }
    }
    if (base === "setup.cfg" && texts[path] !== undefined && /\[tool:pytest\]/.test(texts[path])) {
      add("pytest", dir, "pytest in setup.cfg");
    }
    if (base === "requirements.txt" && texts[path] !== undefined
      && /^\s*pytest\b/m.test(texts[path])) {
      add("pytest", dir, "pytest in requirements.txt");
    }
  }

  // Test files alone still name a suite when no config did: pytest
  // test modules, Go _test.go beside no go.mod (GOPATH-style), Rust
  // tests/ folders beside no Cargo.toml in the listing.
  const has = (runner: NativeRunnerId) => [...suites.values()].some((suite) => suite.runner === runner);
  if (!has("pytest") && paths.some((path) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path))) {
    add("pytest", "", "Python test files");
  }
  if (!has("go")) {
    const goTest = paths.find((path) => path.endsWith("_test.go"));
    if (goTest) add("go", dirOf(goTest), "Go test files");
  }

  return [...suites.values()].sort((left, right) =>
    left.dir.localeCompare(right.dir) || left.runner.localeCompare(right.runner));
}

// splitCustomCommand splits a typed command into argv words, honouring
// single/double quotes. No shell: pipes and redirects stay literal
// words, which the panel tooltip says plainly.
export function splitCustomCommand(text: string): { argv: string[] } | { error: string } {
  const argv: string[] = [];
  let word = "";
  let quote = "";
  let started = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quote) {
      if (char === quote) quote = "";
      else if (char === "\\" && quote === '"' && at + 1 < text.length) { word += text[at + 1]; at += 1; }
      else word += char;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (/\s/.test(char)) {
      if (started || word) { argv.push(word); word = ""; started = false; }
      continue;
    }
    word += char;
    started = true;
  }
  if (quote) return { error: "Unclosed quote in the custom command." };
  if (started || word) argv.push(word);
  if (argv.length === 0) return { error: "Type a command first, like npm test." };
  if (argv.length > 32) return { error: "Custom command has too many words (max 32)." };
  return { argv };
}

const ansiPattern = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function cleanOutput(text: string): string {
  return String(text ?? "").replace(ansiPattern, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function outputTail(stdout: string, stderr: string): string {
  const joined = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
  const lines = joined.split("\n");
  return lines.slice(-80).join("\n").slice(-8000);
}

interface Counts {
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  total: number | null;
  durationMs: number | null;
  failures: NativeFailure[];
}

const emptyCounts = (): Counts => ({
  passed: null, failed: null, skipped: null, total: null, durationMs: null, failures: [],
});

function parseVitest(text: string): Counts {
  const counts = emptyCounts();
  const tests = text.match(/Tests\s+(?:(\d+) failed\s*(?:\|\s*)?)?(?:(\d+) passed\s*(?:\|\s*)?)?(?:(\d+) skipped\s*(?:\|\s*)?)?\((\d+)\)/);
  if (tests) {
    counts.failed = Number(tests[1] ?? 0);
    counts.passed = Number(tests[2] ?? 0);
    counts.skipped = Number(tests[3] ?? 0);
    counts.total = Number(tests[4]);
  }
  const duration = text.match(/Duration\s+([\d.]+)s/);
  if (duration) counts.durationMs = Math.round(Number(duration[1]) * 1000);
  for (const line of text.split("\n")) {
    const fail = line.match(/^\s*(?:FAIL|×|✕|❯.*failed)\s+(.+?)\s*$/);
    if (fail && !/Test Files|Tests\s/.test(line)) {
      counts.failures.push({ name: fail[1].trim(), detail: "" });
    }
  }
  return counts;
}

function parseJest(text: string): Counts {
  const counts = emptyCounts();
  const tests = text.match(/Tests:\s+(?:(\d+) failed,\s*)?(?:(\d+) skipped,\s*)?(?:(\d+) passed,\s*)?(\d+) total/);
  if (tests) {
    counts.failed = Number(tests[1] ?? 0);
    counts.skipped = Number(tests[2] ?? 0);
    counts.passed = Number(tests[3] ?? 0);
    counts.total = Number(tests[4]);
  }
  const duration = text.match(/Time:\s+([\d.]+)\s*s/);
  if (duration) counts.durationMs = Math.round(Number(duration[1]) * 1000);
  let currentFile = "";
  for (const line of text.split("\n")) {
    const file = line.match(/^FAIL\s+(.+?)\s*$/);
    if (file) { currentFile = file[1].trim(); continue; }
    const name = line.match(/^\s*●\s+(.+?)\s*$/);
    if (name && !/Console/.test(name[1])) {
      counts.failures.push({ name: currentFile ? `${currentFile} › ${name[1]}` : name[1], detail: "" });
    }
  }
  if (counts.failures.length === 0 && (counts.failed ?? 0) > 0) {
    for (const line of text.split("\n")) {
      const file = line.match(/^FAIL\s+(.+?)\s*$/);
      if (file) counts.failures.push({ name: file[1].trim(), detail: "" });
    }
  }
  return counts;
}

function parsePytest(text: string): Counts {
  const counts = emptyCounts();
  const summary = text.match(/((?:\d+ (?:passed|failed|skipped|errors?|xfailed|xpassed|deselected|warnings?)(?:, )?)+) in ([\d.]+)s/);
  if (summary) {
    counts.passed = 0; counts.failed = 0; counts.skipped = 0;
    for (const part of summary[1].matchAll(/(\d+) (passed|failed|skipped|errors?|xfailed|xpassed)/g)) {
      const amount = Number(part[1]);
      if (part[2] === "passed" || part[2] === "xpassed") counts.passed += amount;
      else if (part[2] === "failed" || part[2].startsWith("error")) counts.failed += amount;
      else counts.skipped += amount;
    }
    counts.total = counts.passed + counts.failed + counts.skipped;
    counts.durationMs = Math.round(Number(summary[2]) * 1000);
  }
  for (const line of text.split("\n")) {
    const fail = line.match(/^(FAILED|ERROR)\s+(\S+)(?:\s+-\s+(.*))?$/);
    if (fail) counts.failures.push({ name: fail[2], detail: (fail[3] ?? "").trim() });
  }
  return counts;
}

function parseGo(stdout: string): Counts & { plain: string } {
  const counts = emptyCounts();
  counts.passed = 0; counts.failed = 0; counts.skipped = 0;
  const outputByTest = new Map<string, string[]>();
  const plainLines: string[] = [];
  let sawEvent = false;
  let elapsed = 0;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      plainLines.push(line);
      continue;
    }
    sawEvent = true;
    const action = String(event.Action ?? "");
    const test = typeof event.Test === "string" ? event.Test : "";
    const pkg = typeof event.Package === "string" ? event.Package : "";
    if (typeof event.Output === "string") {
      plainLines.push(event.Output.replace(/\n$/, ""));
      if (test) {
        const key = `${pkg} ${test}`;
        outputByTest.set(key, [...(outputByTest.get(key) ?? []), event.Output]);
      }
    }
    if (!test) {
      if (typeof event.Elapsed === "number") elapsed += event.Elapsed;
      continue;
    }
    if (action === "pass") counts.passed += 1;
    else if (action === "skip") counts.skipped += 1;
    else if (action === "fail") {
      counts.failed += 1;
      const detail = (outputByTest.get(`${pkg} ${test}`) ?? [])
        .join("").split("\n").map((entry) => entry.trim())
        .filter((entry) => entry && !/^=== (RUN|PAUSE|CONT)/.test(entry) && !/^--- FAIL/.test(entry))
        .slice(0, 3).join(" ");
      counts.failures.push({ name: pkg ? `${pkg} ${test}` : test, detail });
    }
  }
  if (!sawEvent) {
    // Not JSON (build error before tests ran): fall back to plain lines.
    counts.passed = null; counts.failed = null; counts.skipped = null;
    for (const line of plainLines) {
      const fail = line.match(/^--- FAIL:\s+(\S+)/);
      if (fail) counts.failures.push({ name: fail[1], detail: "" });
    }
    return { ...counts, plain: plainLines.join("\n") };
  }
  counts.total = (counts.passed ?? 0) + (counts.failed ?? 0) + (counts.skipped ?? 0);
  if (elapsed > 0) counts.durationMs = Math.round(elapsed * 1000);
  return { ...counts, plain: plainLines.join("\n") };
}

function parseCargo(text: string): Counts {
  const counts = emptyCounts();
  counts.passed = 0; counts.failed = 0; counts.skipped = 0;
  let sawResult = false;
  for (const line of text.split("\n")) {
    const result = line.match(/test result:\s+\w+\.\s+(\d+) passed;\s+(\d+) failed;\s+(\d+) ignored/);
    if (result) {
      sawResult = true;
      counts.passed += Number(result[1]);
      counts.failed += Number(result[2]);
      counts.skipped += Number(result[3]);
      const finished = line.match(/finished in ([\d.]+)s/);
      if (finished) counts.durationMs = (counts.durationMs ?? 0) + Math.round(Number(finished[1]) * 1000);
      continue;
    }
    const fail = line.match(/^test\s+(.+?)\s+\.\.\.\s+FAILED\s*$/);
    if (fail) counts.failures.push({ name: fail[1].trim(), detail: "" });
  }
  if (!sawResult) {
    counts.passed = null; counts.failed = null; counts.skipped = null;
  } else {
    counts.total = counts.passed + counts.failed + counts.skipped;
  }
  return counts;
}

function parseAngular(text: string): Counts {
  // Karma prints progress lines as specs run, then a TOTAL line:
  // "Executed 3 of 5 (1 FAILED)", "TOTAL: 1 FAILED, 2 SUCCESS".
  // The last progress line and the TOTAL line carry the final
  // counts. Jasmine/Vitest builders print their own summaries.
  const counts = emptyCounts();
  const executedLines = [...text.matchAll(/Executed\s+(\d+)\s+of\s+(\d+)(?:\s+\((\d+)\s+FAILED\))?/g)];
  const executed = executedLines[executedLines.length - 1];
  const totalFailed = text.match(/TOTAL:\s+(\d+)\s+FAILED(?:,\s+(\d+)\s+SUCCESS)?/);
  const totalSuccess = text.match(/TOTAL:\s+(\d+)\s+SUCCESS/);
  if (executed || totalFailed || totalSuccess) {
    const failed = totalFailed ? Number(totalFailed[1])
      : executed?.[3] ? Number(executed[3]) : 0;
    const passed = totalFailed?.[2] ? Number(totalFailed[2])
      : totalSuccess ? Number(totalSuccess[1])
        : executed ? Math.max(0, Number(executed[1]) - failed) : 0;
    counts.failed = failed;
    counts.passed = passed;
    counts.skipped = executed
      ? Math.max(0, Number(executed[2]) - Number(executed[1])) : 0;
    counts.total = counts.passed + counts.failed + counts.skipped;
  } else {
    const vitest = parseVitest(text);
    if (vitest.total !== null) return vitest;
    const jest = parseJest(text);
    if (jest.total !== null) return jest;
  }
  // Karma/Jasmine failure blocks: a bare FAILED line, the spec name
  // on the next line, then the error. Some reporters put the name
  // and FAILED on one line.
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*FAILED\s*$/.test(line)) {
      const name = (lines[index + 1] ?? "").trim();
      const detail = (lines[index + 2] ?? "").trim();
      if (name && !/^(TOTAL|Executed|Chrome)/.test(name)) {
        counts.failures.push({ name, detail: detail.slice(0, 300) });
      }
      continue;
    }
    const fail = line.match(/^\s*(?:✕|×)\s+(.+?)\s*$/)
      ?? line.match(/^(.+?)\s+FAILED\s*$/);
    if (fail && !/TOTAL|Executed/.test(line)) {
      counts.failures.push({ name: fail[1].trim(), detail: "" });
    }
  }
  return counts;
}

// nativeErrorReason picks the first line that explains a run with
// no test summary: browser start failures, compile errors, missing
// modules. Plain words plus the line itself, capped.
export function nativeErrorReason(text: string): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const browser = lines.find((line) =>
    /No binary for .* browser|set CHROME_BIN|Cannot load browser|is not registered|Cannot start Chrome|ChromeHeadless failed|failed \d+ times \(cannot start\)|No browser for/i.test(line));
  if (browser) {
    return `${browser.slice(0, 240)} The agent image ships Chromium for Karma; rebuild it with docker compose --profile agent up --build, then run the suite again.`;
  }
  const compile = lines.find((line) =>
    /✘ \[ERROR\]|error TS\d+|NG\d{4}:|Module not found|Cannot find module|Failed to compile|Build failed|compilation failed/i.test(line));
  if (compile) return compile.slice(0, 300);
  const error = lines.find((line) =>
    /^(Error|ERROR|error)[:\s]|Unhandled|Exception|ENOENT|EACCES/i.test(line));
  return error ? error.slice(0, 300) : "";
}

// parseNativeResult turns one finished command into the concise
// result. Exit code decides pass/fail; parsed counts only describe
// it, so a runner that printed "all passed" but exited nonzero (or
// the reverse) is never reported as passed.
export function parseNativeResult(
  suite: Pick<NativeSuite, "runner" | "label" | "dir" | "command">,
  exitCode: number,
  rawStdout: string,
  rawStderr: string,
): NativeResult {
  const stdout = cleanOutput(rawStdout);
  const stderr = cleanOutput(rawStderr);
  let counts: Counts;
  let tailSource = stdout;
  switch (suite.runner) {
    case "vitest": counts = parseVitest(`${stdout}\n${stderr}`); break;
    case "jest": counts = parseJest(`${stdout}\n${stderr}`); break;
    case "angular": counts = parseAngular(`${stdout}\n${stderr}`); break;
    case "pytest": counts = parsePytest(`${stdout}\n${stderr}`); break;
    case "cargo": counts = parseCargo(`${stdout}\n${stderr}`); break;
    case "go": {
      const parsed = parseGo(stdout);
      counts = parsed;
      tailSource = parsed.plain;
      break;
    }
    default: counts = emptyCounts();
  }

  const combined = `${stdout}\n${stderr}`;
  const reason = exitCode === 0 ? "" : nativeErrorReason(combined);
  const browserMissing = /No binary for .* browser|set CHROME_BIN|Cannot load browser|is not registered|Cannot start Chrome|ChromeHeadless failed|failed \d+ times \(cannot start\)|No browser for/i.test(combined);
  const missingTool = exitCode < 0
    || /command not found|No module named pytest|not installed|Cannot find module '?(vitest|jest)|npx: .*not found|ng: not found/i.test(combined);
  const noTests = /no tests? (found|ran|collected)|No test files found|collected 0 items|no test files/i.test(combined)
    && (counts.total === null || counts.total === 0);

  let status: NativeResult["status"];
  let summary: string;
  const countText = counts.total !== null
    ? `${counts.passed ?? 0} passed, ${counts.failed ?? 0} failed${counts.skipped ? `, ${counts.skipped} skipped` : ""} (${counts.total} total)`
    : "";
  if (browserMissing && exitCode !== 0) {
    status = "error";
    summary = `${suite.label}: the headless browser did not start. ${reason}`;
  } else if (missingTool) {
    status = "error";
    summary = `${suite.label}: runner not available in the agent container. Next: run_command npm test if package.json defines it, else install dependencies (Build tab).`;
  } else if (noTests && exitCode !== 0) {
    status = "error";
    summary = `${suite.label}: no tests found.`;
  } else if (exitCode === 0) {
    status = "passed";
    summary = countText ? `${suite.label}: ${countText}.` : `${suite.label}: passed (exit 0).`;
  } else if ((counts.failed ?? 0) > 0) {
    status = "failed";
    summary = `${suite.label}: ${countText}.`;
  } else {
    status = "error";
    summary = countText
      ? `${suite.label}: ${countText}, exit ${exitCode}.${reason ? ` ${reason}` : ""}`
      : `${suite.label}: exited ${exitCode} without a test summary.${reason ? ` ${reason}` : " Output is shown below."}`;
  }

  return {
    status,
    runner: suite.runner,
    label: suite.label,
    dir: suite.dir,
    command: suite.command,
    exitCode,
    passed: counts.passed,
    failed: counts.failed,
    skipped: counts.skipped,
    total: counts.total,
    durationMs: counts.durationMs,
    failures: counts.failures.slice(0, 50),
    summary,
    reason,
    outputTail: outputTail(tailSource, stderr),
  };
}

// NativeChoice is the user's saved pick for one project.
export interface NativeChoice {
  suiteId: string; // detected suite id, or "custom"
  customCommand: string;
  customDir: string;
}

export function sanitizeNativeChoice(value: unknown): NativeChoice {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    suiteId: typeof record.suiteId === "string" ? record.suiteId.slice(0, 200) : "",
    customCommand: typeof record.customCommand === "string" ? record.customCommand.slice(0, 500) : "",
    customDir: typeof record.customDir === "string" ? record.customDir.slice(0, 200) : "",
  };
}
