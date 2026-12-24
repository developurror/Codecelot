import assert from "node:assert/strict";
import test from "node:test";
import { isGeneratedPath } from "./generatedPaths.ts";
import { isLiveSourcePath } from "./liveEvents.ts";
import { isRuleSourcePath } from "./runner.ts";

test("generated folders are excluded from tree/graph scans", () => {
  for (const path of [
    ".angular/cache/20.1.1/test-ng/vite/deps/@angular_core.js",
    "node_modules/@angular/core/index.js",
    "dist/test-ng/browser/main.js",
    "client/.next/server/app.js",
    ".vite/deps/chunk.js",
    "__pycache__/app.cpython-312.pyc",
    "target/debug/build.rs",
    ".venv/lib/site-packages/pkg/__init__.py",
    "src/bin/Debug/net8.0/app.dll",
    "src/obj/Debug/app.csproj.nuget.g.props",
    "ios/Pods/Alamofire/Source/Alamofire.swift",
    ".gradle/8.7/executionHistory.bin",
    "vendor/github.com/pkg/errors/errors.go",
  ]) {
    assert.equal(isGeneratedPath(path), true, path);
    assert.equal(isLiveSourcePath(path), false, path);
    assert.equal(isRuleSourcePath(path), false, path);
  }
  for (const path of ["src/main.ts", "src/app/app.ts", "public/app.js", "src/distribution.ts"]) {
    assert.equal(isGeneratedPath(path), false, path);
  }
  assert.equal(isLiveSourcePath("src/app/app.ts"), true);
  assert.equal(isRuleSourcePath("src/app/app.ts"), true);
});
