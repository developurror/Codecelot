// Dependency, build-output, and tool-cache folders. The tree, graph,
// and scans skip them; mirrors generatedDirs in server/main.go, which
// already keeps them out of the file listing. This copy guards paths
// that arrive from elsewhere (live events, saved state, old listings).
export const generatedDirNames = new Set([
  "node_modules", ".git", ".codecelot", "bower_components", "jspm_packages",
  ".pnpm-store", ".deno", ".bun", "dist", "build",
  "coverage", "vendor", "target", "out", ".output",
  "bin", "obj", "TestResults", ".vs",
  ".angular", ".next", ".nuxt", ".svelte-kit", ".astro",
  ".docusaurus", ".jekyll-cache", "_site", ".vite", ".cache",
  ".turbo", ".parcel-cache", ".nyc_output", "storybook-static", ".serverless",
  ".terraform", ".gradle", ".kotlin", ".metals", ".bloop",
  ".bsp", ".dart_tool", ".pub-cache", ".build", "Carthage",
  "Pods", "DerivedData", "DerivedDataCache", "Binaries", "Intermediate",
  ".godot", ".import",
  ".stack-work", "dist-newstyle", "_build", ".elixir_ls",
  "zig-cache", ".zig-cache", "zig-out", "nimcache", "buck-out",
  ".bazel", ".scannerwork", ".vscode-test", "test-results", "playwright-report",
  "htmlcov", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
  ".hypothesis", ".ipynb_checkpoints", "__pypackages__", "site-packages", ".tox",
  ".nox", ".venv", "venv", ".bundle", ".m2",
  ".ivy2", ".sbt", ".coursier", ".opam", ".Rproj.user",
  ".julia", ".cxx", ".externalNativeBuild", "cmake-build-debug", "cmake-build-release",
]);

// isGeneratedPath reports whether any folder segment of the path is a
// generated folder, e.g. ".angular/cache/20.1.1/test-ng/vite/deps/x.js".
export function isGeneratedPath(path: string): boolean {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts.slice(0, -1).some((part) => generatedDirNames.has(part));
}
