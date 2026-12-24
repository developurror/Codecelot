// Native suite detection, custom command splitting, result parsing.
import assert from "node:assert/strict";
import test from "node:test";
import {
  detectNativeSuites,
  harnessTestFile,
  matchingTestFile,
  parseNativeResult,
  splitCustomCommand,
  usesInSourceVitest,
} from "./nativeTests.ts";

const suite = (runner) => ({ runner, label: runner, dir: "", command: [runner] });

test("detect: vitest and jest from package.json, configs, nested dirs", () => {
  const suites = detectNativeSuites(
    ["package.json", "client/package.json", "client/vitest.config.ts", "server/jest.config.js"],
    {
      "package.json": JSON.stringify({ devDependencies: { vitest: "^3.0.0" } }),
      "client/package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
    },
  );
  assert.deepEqual(suites.map((entry) => entry.id), ["vitest:", "vitest:client", "jest:server"]);
  assert.deepEqual(suites[0].command, ["npx", "--no-install", "vitest", "run"]);
  assert.match(suites[0].evidence, /package\.json/);
});

test("detect: jest key and test script", () => {
  const suites = detectNativeSuites(["package.json"], {
    "package.json": JSON.stringify({ jest: {}, scripts: { test: "jest" } }),
  });
  assert.deepEqual(suites.map((entry) => entry.runner), ["jest"]);
});

test("detect: pytest, go, cargo from configs and test files", () => {
  const suites = detectNativeSuites(
    ["pyproject.toml", "api/go.mod", "crates/app/Cargo.toml", "tests/test_math.py"],
    { "pyproject.toml": "[tool.pytest.ini_options]\n" },
  );
  assert.deepEqual(suites.map((entry) => entry.id), ["pytest:", "go:api", "cargo:crates/app"]);
  const fromFiles = detectNativeSuites(["pkg/math_test.go", "test_a.py"], {});
  assert.deepEqual(fromFiles.map((entry) => entry.id), ["pytest:", "go:pkg"]);
});

test("detect: nothing detected stays empty", () => {
  assert.deepEqual(detectNativeSuites(["src/main.js"], {}), []);
});

test("custom command splits quotes, refuses unclosed and empty", () => {
  assert.deepEqual(splitCustomCommand('npm test -- --grep "two words"'), {
    argv: ["npm", "test", "--", "--grep", "two words"],
  });
  assert.match(splitCustomCommand('npm "test').error, /Unclosed quote/);
  assert.match(splitCustomCommand("  ").error, /Type a command/);
});

test("parse vitest summary and failures", () => {
  const result = parseNativeResult(suite("vitest"), 1,
    " FAIL  src/a.test.ts > adds\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 9 passed | 1 skipped (11)\n   Duration  1.24s\n", "");
  assert.equal(result.status, "failed");
  assert.deepEqual([result.passed, result.failed, result.skipped, result.total], [9, 1, 1, 11]);
  assert.equal(result.durationMs, 1240);
  assert.equal(result.failures[0].name, "src/a.test.ts > adds");
});

test("parse jest summary and failure names", () => {
  const result = parseNativeResult(suite("jest"), 1, "",
    "FAIL src/a.test.js\n  ● math › adds\nTests:       1 failed, 1 skipped, 9 passed, 11 total\nTime:        2.5 s\n");
  assert.equal(result.status, "failed");
  assert.deepEqual([result.passed, result.failed, result.skipped, result.total], [9, 1, 1, 11]);
  assert.equal(result.failures[0].name, "src/a.test.js › math › adds");
});

test("parse pytest summary and FAILED lines", () => {
  const result = parseNativeResult(suite("pytest"), 1,
    "FAILED tests/test_a.py::test_add - assert 1 == 2\n1 failed, 9 passed, 1 skipped in 0.42s\n", "");
  assert.equal(result.status, "failed");
  assert.deepEqual([result.passed, result.failed, result.skipped, result.total], [9, 1, 1, 11]);
  assert.equal(result.failures[0].name, "tests/test_a.py::test_add");
  assert.match(result.failures[0].detail, /assert 1 == 2/);
});

test("parse go test -json events with failure detail", () => {
  const lines = [
    { Action: "run", Package: "demo", Test: "TestAdd" },
    { Action: "output", Package: "demo", Test: "TestAdd", Output: "    a_test.go:9: got 1 want 2\n" },
    { Action: "fail", Package: "demo", Test: "TestAdd", Elapsed: 0.01 },
    { Action: "pass", Package: "demo", Test: "TestSub", Elapsed: 0.01 },
    { Action: "skip", Package: "demo", Test: "TestSkip", Elapsed: 0 },
    { Action: "fail", Package: "demo", Elapsed: 0.02 },
  ].map((event) => JSON.stringify(event)).join("\n");
  const result = parseNativeResult(suite("go"), 1, lines, "");
  assert.equal(result.status, "failed");
  assert.deepEqual([result.passed, result.failed, result.skipped, result.total], [1, 1, 1, 3]);
  assert.equal(result.failures[0].name, "demo TestAdd");
  assert.match(result.failures[0].detail, /got 1 want 2/);
  assert.doesNotMatch(result.outputTail, /"Action"/);
});

test("parse cargo results across binaries", () => {
  const result = parseNativeResult(suite("cargo"), 101,
    "test math::adds ... FAILED\ntest result: FAILED. 9 passed; 1 failed; 1 ignored; 0 measured; finished in 0.10s\n"
    + "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; finished in 0.05s\n", "");
  assert.equal(result.status, "failed");
  assert.deepEqual([result.passed, result.failed, result.skipped, result.total], [11, 1, 1, 13]);
  assert.equal(result.failures[0].name, "math::adds");
});

test("exit code decides: printed pass with nonzero exit is not passed", () => {
  const result = parseNativeResult(suite("pytest"), 2, "10 passed in 0.10s\n", "collection error");
  assert.equal(result.status, "error");
  const custom = parseNativeResult(suite("custom"), 0, "anything", "");
  assert.equal(custom.status, "passed");
  assert.equal(custom.total, null);
});

test("missing runner and no tests are plain errors", () => {
  const missing = parseNativeResult(suite("pytest"), -1, "", "spawn python3 ENOENT");
  assert.equal(missing.status, "error");
  assert.match(missing.summary, /not available/);
  const none = parseNativeResult(suite("vitest"), 1, "No test files found, exiting with code 1", "");
  assert.equal(none.status, "error");
  assert.match(none.summary, /no tests found/);
});

test("matching test file sits beside the source, never the source itself", () => {
  assert.equal(matchingTestFile("client/src/components/PostCard.vue"), "client/src/components/PostCard.test.ts");
  assert.equal(matchingTestFile("src/PostCard.ts"), "src/PostCard.test.ts");
  assert.equal(matchingTestFile("src/Card.tsx"), "src/Card.test.tsx");
  assert.equal(matchingTestFile("src/math.js"), "src/math.test.js");
  assert.equal(matchingTestFile("src/PostCard.test.ts"), "src/PostCard.test.ts");
  assert.equal(harnessTestFile("client/src/components/PostCard.vue"), "client/src/components/PostCard.test.js");
  assert.equal(usesInSourceVitest([{ path: "src/a.ts", text: "if (import.meta.vitest) {}" }]), true);
  assert.equal(usesInSourceVitest([{ path: "vitest.config.ts", text: "test: { includeSource: ['src/**/*'] }" }]), true);
  assert.equal(usesInSourceVitest([{ path: "src/a.ts", text: "export const a = 1;" }]), false);
});

test("detect: angular ng test runs once headless, never watch mode", () => {
  const karma = detectNativeSuites(
    ["package.json", "angular.json"],
    {
      "package.json": JSON.stringify({
        scripts: { test: "ng test" },
        dependencies: { "@angular/core": "^20.1.1" },
      }),
      "angular.json": JSON.stringify({ projects: { app: { architect: {
        test: { builder: "@angular/build:karma" } } } } }),
    },
  );
  assert.deepEqual(karma.map((entry) => entry.id), ["angular:"]);
  assert.deepEqual(karma[0].command,
    ["npx", "--no-install", "ng", "test", "--watch=false", "--browsers=ChromeHeadless"]);
  const vitestBuilder = detectNativeSuites(
    ["package.json", "angular.json"],
    {
      "package.json": JSON.stringify({ scripts: { test: "ng test" } }),
      "angular.json": JSON.stringify({ projects: { app: { architect: {
        test: { builder: "@angular/build:unit-test" } } } } }),
    },
  );
  assert.deepEqual(vitestBuilder[0].command,
    ["npx", "--no-install", "ng", "test", "--watch=false"]);
});

test("parse angular karma totals and failures", () => {
  const passed = parseNativeResult(suite("angular"), 0,
    "Chrome Headless: Executed 3 of 3 SUCCESS\nTOTAL: 3 SUCCESS", "");
  assert.equal(passed.status, "passed");
  assert.equal(passed.passed, 3);
  const failed = parseNativeResult(suite("angular"), 1,
    "TabComponent should create FAILED\nExecuted 3 of 3 (1 FAILED)\nTOTAL: 1 FAILED, 2 SUCCESS", "");
  assert.equal(failed.status, "failed");
  assert.equal(failed.failed, 1);
  assert.equal(failed.passed, 2);
});

test("parse angular karma failure blocks and final progress line", () => {
  const output = [
    "Chrome Headless 140: Executed 1 of 3 (1 FAILED) (0 secs / 0.1 secs)",
    "FAILED",
    "TabComponent should create",
    "\tError: Expected true to be false.",
    "Chrome Headless 140: Executed 3 of 3 (1 FAILED) (0.2 secs / 0.1 secs)",
    "TOTAL: 1 FAILED, 2 SUCCESS",
  ].join("\n");
  const result = parseNativeResult(suite("angular"), 1, output, "");
  assert.equal(result.status, "failed");
  assert.deepEqual([result.passed, result.failed, result.total], [2, 1, 3]);
  assert.equal(result.failures[0].name, "TabComponent should create");
  assert.match(result.failures[0].detail, /Expected true/);
});

test("angular exit 1 without summary names the browser or compile reason", () => {
  const browser = parseNativeResult(suite("angular"), 1, "",
    "ERROR [launcher]: No binary for ChromeHeadless browser on your platform.\n  Please, set CHROME_BIN env variable.\n");
  assert.equal(browser.status, "error");
  assert.match(browser.summary, /headless browser did not start/);
  assert.match(browser.reason, /No binary for ChromeHeadless/);
  assert.match(browser.reason, /rebuild/);
  assert.match(browser.outputTail, /CHROME_BIN/);

  const compile = parseNativeResult(suite("angular"), 1,
    "✘ [ERROR] TS2305: Module '\"./tab/tab.component\"' has no exported member 'TabComponent'. [plugin angular-compiler]\n\n    src/app/app.routes.ts:2:9:\n", "");
  assert.equal(compile.status, "error");
  assert.match(compile.summary, /without a test summary/);
  assert.match(compile.reason, /no exported member 'TabComponent'/);
  assert.match(compile.outputTail, /app\.routes\.ts/);
});
