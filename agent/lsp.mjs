// Language servers (LSP) inside the agent container. One session per
// project and language kind: TypeScript/JavaScript/React through
// typescript-language-server (Apache-2.0), Vue through Volar
// (@vue/language-server, MIT), Angular templates through ngserver
// (@angular/language-server, MIT), C/C++ through clangd
// (Apache-2.0 WITH LLVM-exception), and GDScript through the Godot
// editor's own LSP over TCP, Python through basedpyright (MIT), Go
// through gopls (BSD-3-Clause), Rust through rust-analyzer
// (MIT OR Apache-2.0). Project dependencies win when they can
// run standalone; otherwise the servers bundled in the agent image are
// used, with the project's own types. No VS Code extensions,
// proprietary or otherwise: LSP is the open standard. See
// docs/language-support-research.md for the plan and licences.
//
// Vue note: @vue/language-server 3.x only works in hybrid mode, where
// it asks the client to forward tsserver requests to a TypeScript
// server running @vue/typescript-plugin. That bridge did not produce
// diagnostics or completion in testing, so the bundled server is
// 2.2.10, the last line with a standalone mode (hybridMode: false).
// A project copy is used only when it is 2.x; a 3.x project copy is
// named in the status note and the bundled server runs instead, still
// against the project's TypeScript SDK and Vue types.
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const maxDiagnostics = 200;
const maxCompletionItems = 100;
const maxLocations = 500;
const maxDocuments = 250;
const maxDocumentBytes = 512 * 1024;
const maxDocumentsBytes = 8 * 1024 * 1024;
const maxWorkspaceEditFiles = 100;
const maxWorkspaceEdits = 2000;
const requestTimeoutMs = 20000;
const maxSessions = 10;

// Manual language picks from Settings: id -> LSP languageId + server
// kind. Fixed allowlist; the client can never name a command.
export const manualLanguages = {
  typescript: { languageId: "typescript", kind: "typescript" },
  react: { languageId: "typescriptreact", kind: "typescript" },
  vue: { languageId: "vue", kind: "vue" },
  angular: { languageId: "typescript", kind: "angular" },
  cpp: { languageId: "cpp", kind: "cpp" },
  gdscript: { languageId: "gdscript", kind: "gdscript" },
  python: { languageId: "python", kind: "python" },
  go: { languageId: "go", kind: "go" },
  rust: { languageId: "rust", kind: "rust" },
  svelte: { languageId: "svelte", kind: "svelte" },
  astro: { languageId: "astro", kind: "astro" },
  html: { languageId: "html", kind: "html" },
  css: { languageId: "css", kind: "css" },
  tailwind: { languageId: "css", kind: "tailwind" },
  json: { languageId: "json", kind: "json" },
  yaml: { languageId: "yaml", kind: "yaml" },
  markdown: { languageId: "markdown", kind: "markdown" },
  dockerfile: { languageId: "dockerfile", kind: "dockerfile" },
  bash: { languageId: "shellscript", kind: "bash" },
  prisma: { languageId: "prisma", kind: "prisma" },
  java: { languageId: "java", kind: "java" },
  kotlin: { languageId: "kotlin", kind: "kotlin" },
  csharp: { languageId: "csharp", kind: "csharp" },
  fsharp: { languageId: "fsharp", kind: "fsharp" },
  php: { languageId: "php", kind: "php" },
  ruby: { languageId: "ruby", kind: "ruby" },
  swift: { languageId: "swift", kind: "swift" },
  dart: { languageId: "dart", kind: "dart" },
  elixir: { languageId: "elixir", kind: "elixir" },
  erlang: { languageId: "erlang", kind: "erlang" },
  haskell: { languageId: "haskell", kind: "haskell" },
  scala: { languageId: "scala", kind: "scala" },
  ocaml: { languageId: "ocaml", kind: "ocaml" },
  lua: { languageId: "lua", kind: "lua" },
  zig: { languageId: "zig", kind: "zig" },
  julia: { languageId: "julia", kind: "julia" },
  r: { languageId: "r", kind: "r" },
  perl: { languageId: "perl", kind: "perl" },
  clojure: { languageId: "clojure", kind: "clojure" },
  powershell: { languageId: "powershell", kind: "powershell" },
  solidity: { languageId: "solidity", kind: "solidity" },
};
export function manualLanguage(id) {
  return manualLanguages[String(id ?? "")] ?? null;
}

// languageIdForPath names the LSP language for one file, "" when no
// server here speaks it.
export function languageIdForPath(filePath, manualId = "") {
  const manual = manualLanguage(manualId);
  if (manual) {
    // A TypeScript/JavaScript pick must not open plain .js as
    // typescript: that type-checks Node code strictly and flags
    // http/fs/process/implicit-any as errors (the 22-diagnostic
    // server.js screenshot). Plain JS stays javascript.
    if (manualId === "typescript" && /\.(js|mjs|cjs)$/i.test(filePath)) return "javascript";
    if (manualId === "react" && /\.jsx$/i.test(filePath)) return "javascriptreact";
    // Angular component and template share one ngserver session, each
    // opened under its own languageId. Opening a component .ts as
    // "html" left this. completion empty.
    if (manualId === "angular") {
      if (/\.html?$/i.test(filePath)) return "html";
      if (/\.(js|mjs|cjs)$/i.test(filePath)) return "javascript";
      return "typescript";
    }
    return manual.languageId;
  }
  if (/\.vue$/i.test(filePath)) return "vue";
  if (/\.tsx$/i.test(filePath)) return "typescriptreact";
  if (/\.ts$/i.test(filePath)) return "typescript";
  if (/\.jsx$/i.test(filePath)) return "javascriptreact";
  if (/\.(js|mjs|cjs)$/i.test(filePath)) return "javascript";
  if (/\.html$/i.test(filePath)) return "html";
  if (/\.(cpp|cc|cxx|hpp|hh|hxx)$/i.test(filePath)) return "cpp";
  if (/\.c$/i.test(filePath)) return "c";
  if (/\.h$/i.test(filePath)) return "cpp";
  if (/\.gd$/i.test(filePath)) return "gdscript";
  if (/\.pyi?$/i.test(filePath)) return "python";
  if (/\.go$/i.test(filePath)) return "go";
  if (/\.rs$/i.test(filePath)) return "rust";
  if (/\.svelte$/i.test(filePath)) return "svelte";
  if (/\.astro$/i.test(filePath)) return "astro";
  if (/\.(css|scss|less)$/i.test(filePath)) return "css";
  if (/\.jsonc?$/i.test(filePath)) return "json";
  if (/\.ya?ml$/i.test(filePath)) return "yaml";
  if (/\.(md|markdown)$/i.test(filePath)) return "markdown";
  if (/(^|\/)dockerfile(\.|$)/i.test(filePath)) return "dockerfile";
  if (/\.(sh|bash|zsh)$/i.test(filePath)) return "shellscript";
  if (/\.prisma$/i.test(filePath)) return "prisma";
  if (/\.java$/i.test(filePath)) return "java";
  if (/\.kts?$/i.test(filePath)) return "kotlin";
  if (/\.cs$/i.test(filePath)) return "csharp";
  if (/\.fsx?$/i.test(filePath)) return "fsharp";
  if (/\.php$/i.test(filePath)) return "php";
  if (/\.(rb|rake|gemspec)$/i.test(filePath)) return "ruby";
  if (/\.swift$/i.test(filePath)) return "swift";
  if (/\.dart$/i.test(filePath)) return "dart";
  if (/\.exs?$/i.test(filePath)) return "elixir";
  if (/\.(erl|hrl)$/i.test(filePath)) return "erlang";
  if (/\.lhs?$/i.test(filePath)) return "haskell";
  if (/\.(scala|sc|sbt)$/i.test(filePath)) return "scala";
  if (/\.mli?$/i.test(filePath)) return "ocaml";
  if (/\.lua$/i.test(filePath)) return "lua";
  if (/\.zon?$/i.test(filePath)) return "zig";
  if (/\.jl$/i.test(filePath)) return "julia";
  if (/\.rmd$/i.test(filePath) || /\.r$/i.test(filePath)) return "r";
  if (/\.p[lm]$/i.test(filePath)) return "perl";
  if (/\.clj[cs]?$/i.test(filePath) || /\.edn$/i.test(filePath)) return "clojure";
  if (/\.ps[dm]1$/i.test(filePath)) return "powershell";
  if (/\.sol$/i.test(filePath)) return "solidity";
  return "";
}

// isAngularProjectFile says whether angular.json sits in an ancestor
// folder of one file inside the project.
export function isAngularProjectFile(projectDir, filePath) {
  if (!projectDir) return false;
  return ancestorDirs(projectDir, filePath)
    .some((dir) => existsSync(path.join(dir, "angular.json")));
}

// serverKindForPath picks which server owns one file: "vue",
// "typescript" (also React), "angular" (component + template in one
// ngserver session when angular.json is detected), "cpp" (clangd),
// or "gdscript" (Godot over TCP); "" when none does.
export function serverKindForPath(filePath, manualId = "", projectDir = "") {
  const manual = manualLanguage(manualId);
  if (manual) {
    // Angular is two sessions by design: ngserver speaks templates
    // only (no this. completion, no hover in component code), while
    // the TypeScript server with the Angular language-service plugin
    // speaks component code and inline templates.
    if (manualId === "angular") return /\.html?$/i.test(filePath) ? "angular" : "typescript";
    return manual.kind;
  }
  const languageId = languageIdForPath(filePath);
  if (languageId === "vue") return "vue";
  if (languageId === "html" && isAngularProjectFile(projectDir, filePath)) return "angular";
  if (languageId === "html") return "html";
  if (languageId === "cpp" || languageId === "c") return "cpp";
  if (languageId === "gdscript") return "gdscript";
  if (languageId === "shellscript") return "bash";
  if (languageId) return languageId === "typescriptreact" || languageId === "javascriptreact"
    || languageId === "javascript" ? "typescript" : languageId;
  return "";
}

// isSecretPath refuses language help on secret files, same spirit as
// the agent read tools: the editor may show them, servers do not get
// their contents.
export function isSecretPath(filePath) {
  const name = path.basename(filePath);
  return /^\.env($|\.)/i.test(name) || /\.(pem|key)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa)/i.test(name) || /credentials/i.test(name) ||
    name === ".npmrc" || name === ".netrc";
}

// ancestorDirs lists folders from one file's folder up to the project
// root, nearest first, so nested packages (client/, server/) find
// their own node_modules before the root's.
export function ancestorDirs(projectDir, filePath) {
  const dirs = [];
  let current = path.dirname(path.join(projectDir, filePath));
  while (true) {
    dirs.push(current);
    if (current === projectDir) break;
    const parent = path.dirname(current);
    if (parent === current || !parent.startsWith(projectDir)) break;
    current = parent;
  }
  return dirs;
}

// findPackage looks for node_modules/<name> from the file's folder up
// to the project root. Returns the package folder or "".
function findPackage(projectDir, filePath, name) {
  for (const dir of ancestorDirs(projectDir, filePath)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
  }
  return "";
}

// packageVersion reads one installed package's version, "" when unknown.
function packageVersion(packageDir) {
  try {
    return String(JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")).version ?? "");
  } catch {
    return "";
  }
}

// bundledDir is where the agent image installs the fallback servers:
// global npm packages under /usr/local/lib/node_modules. Tests point
// CODECELOT_LSP_DIR at a fixture instead.
export function bundledDir(env = process.env) {
  return env.CODECELOT_LSP_DIR || "/usr/local/lib/node_modules";
}

// resolveServer decides what to spawn for one file. Returns
// { argv, source, serverLabel, note, tsdk, tsserverPath } or
// { unavailable: "plain reason" } when nothing can run.
export function resolveServer(projectDir, filePath, env = process.env, manualId = "") {
  const kind = serverKindForPath(filePath, manualId, projectDir);
  if (!kind) return { unavailable: `no language server for ${path.basename(filePath)} yet (pick a language in Settings \u25b8 Linting, or use TypeScript, React, Vue, Angular, C/C++, GDScript, Python, Go, Rust)` };
  if (isSecretPath(filePath)) return { unavailable: "language server stays off secret files" };
  // Test hook: a fake server command as JSON, e.g.
  // {"typescript":["node","/tmp/fake-lsp.mjs"]}. Internal only.
  if (env.CODECELOT_LSP_COMMAND_JSON) {
    try {
      const commands = JSON.parse(env.CODECELOT_LSP_COMMAND_JSON);
      if (Array.isArray(commands[kind]) && commands[kind].length) {
        return { argv: commands[kind], source: "test", serverLabel: "fake language server", note: "", tsdk: "", tsserverPath: "" };
      }
    } catch { /* fall through to real resolution */ }
  }
  const bundled = bundledDir(env);
  if (kind === "gdscript") return resolveGodot(env);
  if (kind === "cpp") return resolveClangd(projectDir, filePath, env);
  if (kind === "angular") return resolveAngular(projectDir, filePath, bundled, env);
  if (kind === "python" || kind === "go" || kind === "rust") {
    return resolveBundledBinary(kind, bundled, env);
  }
  if (bundledNpmServers[kind]) return resolveBundledNpm(kind, bundled);
  if (externalServers[kind]) return resolveExternal(kind, projectDir, filePath, env);
  const projectTypescript = findPackage(projectDir, filePath, "typescript");
  const bundledTypescript = path.join(bundled, "typescript");
  const tsdk = projectTypescript
    ? path.join(projectTypescript, "lib")
    : existsSync(path.join(bundledTypescript, "lib", "tsserver.js"))
      ? path.join(bundledTypescript, "lib")
      : "";
  const tsserverPath = tsdk ? path.join(tsdk, "tsserver.js") : "";
  if (!tsdk) {
    return { unavailable: "no TypeScript found in the project or the agent image; install dependencies or rebuild the agent container" };
  }
  if (kind === "vue") {
    const projectServer = findPackage(projectDir, filePath, "@vue/language-server");
    const projectVersion = projectServer ? packageVersion(projectServer) : "";
    const projectBin = projectServer ? path.join(projectServer, "bin", "vue-language-server.js") : "";
    if (projectServer && existsSync(projectBin) && /^2\./.test(projectVersion)) {
      return {
        argv: [process.execPath, projectBin, "--stdio", `--tsdk=${tsdk}`],
        source: "project", serverLabel: `@vue/language-server ${projectVersion} (project)`,
        note: "", tsdk, tsserverPath,
      };
    }
    const bundledBin = path.join(bundled, "@vue", "language-server", "bin", "vue-language-server.js");
    if (!existsSync(bundledBin)) {
      return { unavailable: "Vue language server not in the agent image; rebuild it with docker compose --profile agent up --build" };
    }
    const bundledVersion = packageVersion(path.join(bundled, "@vue", "language-server"));
    return {
      argv: [process.execPath, bundledBin, "--stdio", `--tsdk=${tsdk}`],
      source: "bundled",
      serverLabel: `@vue/language-server ${bundledVersion || "2.x"} (bundled, standalone)`,
      note: projectServer
        ? `project @vue/language-server ${projectVersion || "?"} needs a tsserver bridge Codecelot does not run yet, so the bundled standalone server is used with the project's TypeScript`
        : "bundled server, project TypeScript and Vue types",
      tsdk, tsserverPath,
    };
  }
  const projectServer = findPackage(projectDir, filePath, "typescript-language-server");
  const projectBin = projectServer ? path.join(projectServer, "lib", "cli.mjs") : "";
  const angularPlugin = angularPluginLocation(projectDir, filePath, bundled, env);
  const angularNote = angularPlugin
    ? "Angular component code via TypeScript server + @angular/language-service plugin; templates use ngserver"
    : "";
  if (projectServer && existsSync(projectBin)) {
    return {
      argv: [process.execPath, projectBin, "--stdio"],
      source: "project",
      serverLabel: `typescript-language-server ${packageVersion(projectServer)} (project)`,
      note: angularNote, tsdk, tsserverPath, angularPlugin,
    };
  }
  const bundledBin = path.join(bundled, "typescript-language-server", "lib", "cli.mjs");
  if (!existsSync(bundledBin)) {
    return { unavailable: "TypeScript language server not in the agent image; rebuild it with docker compose --profile agent up --build" };
  }
  return {
    argv: [process.execPath, bundledBin, "--stdio"],
    source: "bundled",
    serverLabel: `typescript-language-server ${packageVersion(path.join(bundled, "typescript-language-server"))} (bundled)`,
    note: angularNote || (projectTypescript ? "bundled server, project TypeScript" : "bundled server and TypeScript"),
    tsdk, tsserverPath, angularPlugin,
  };
}



// Bundled npm servers: fixed package/bin/args, MIT/Apache, no shell.
export const bundledNpmServers = {
  svelte: { label: "svelte-language-server (bundled)", bin: "svelte-language-server/bin/server.js", args: ["--stdio"], note: "Svelte; project types/config read from project" },
  astro: { label: "@astrojs/language-server (bundled)", bin: "@astrojs/language-server/bin/nodeServer.js", args: ["--stdio"], note: "Astro; project types read from project" },
  html: { label: "vscode-html-language-server (bundled, extracted)", bin: "vscode-langservers-extracted/bin/vscode-html-language-server", args: ["--stdio"], note: "plain HTML; Angular templates use the Angular entry" },
  css: { label: "vscode-css-language-server (bundled, extracted)", bin: "vscode-langservers-extracted/bin/vscode-css-language-server", args: ["--stdio"], note: "CSS/SCSS/Less" },
  json: { label: "vscode-json-language-server (bundled, extracted)", bin: "vscode-langservers-extracted/bin/vscode-json-language-server", args: ["--stdio"], note: "JSON/JSONC; remote schemas may need network" },
  yaml: { label: "yaml-language-server (bundled)", bin: "yaml-language-server/bin/yaml-language-server", args: ["--stdio"], note: "YAML; remote schemas may need network" },
  markdown: { label: "vscode-markdown-language-server (bundled, extracted)", bin: "vscode-langservers-extracted/bin/vscode-markdown-language-server", args: ["--stdio"], note: "Markdown links/headings" },
  dockerfile: { label: "dockerfile-language-server (bundled)", bin: "dockerfile-language-server-nodejs/bin/docker-langserver", args: ["--stdio"], note: "Dockerfile" },
  bash: { label: "bash-language-server (bundled)", bin: "bash-language-server/out/cli.js", args: ["start"], note: "Bash/shell; shellcheck only if present" },
  prisma: { label: "@prisma/language-server (bundled)", bin: "@prisma/language-server/dist/bin.js", args: ["--stdio"], note: "Prisma schema" },
  tailwind: { label: "@tailwindcss/language-server (bundled)", bin: "@tailwindcss/language-server/bin/tailwindcss-language-server", args: ["--stdio"], note: "Tailwind; needs project Tailwind config/install" },
};
export function resolveBundledNpm(kind, bundled) {
  const spec = bundledNpmServers[kind];
  const bin = path.join(bundled, spec.bin);
  if (!existsSync(bin)) {
    return { unavailable: `${spec.label.split(" (")[0]} not in the agent image; rebuild it with docker compose --profile agent up --build` };
  }
  return {
    argv: [process.execPath, bin, ...spec.args], source: "bundled",
    serverLabel: spec.label, note: spec.note, tsdk: "", tsserverPath: "",
  };
}

// Reliable open servers Codecelot does not bundle (toolchain size or
// version matching). Fixed command names only, looked up in the
// container PATH folders and project bin folders; missing is named.
export const externalServers = {
  java: { label: "Eclipse JDT Language Server", commands: ["jdtls"], args: [], install: "install jdtls + a JDK in the agent container" },
  kotlin: { label: "kotlin-language-server", commands: ["kotlin-language-server"], args: [], install: "install kotlin-language-server + a JDK in the agent container" },
  csharp: { label: "OmniSharp", commands: ["omnisharp", "OmniSharp"], args: ["-lsp"], install: "install OmniSharp/Roslyn + .NET SDK in the agent container" },
  fsharp: { label: "FsAutoComplete", commands: ["fsautocomplete"], args: [], install: "install fsautocomplete + .NET SDK in the agent container" },
  php: { label: "Phpactor", commands: ["phpactor"], args: ["language-server"], install: "install phpactor + PHP in the agent container" },
  ruby: { label: "Ruby LSP", commands: ["ruby-lsp"], args: [], install: "install ruby-lsp + Ruby/Bundler in the agent container" },
  swift: { label: "SourceKit-LSP", commands: ["sourcekit-lsp"], args: [], install: "install the Swift toolchain in the agent container" },
  dart: { label: "Dart analysis server", commands: ["dart"], args: ["language-server", "--protocol=lsp"], install: "install the Dart/Flutter SDK in the agent container" },
  elixir: { label: "ElixirLS", commands: ["elixir-ls", "language_server.sh"], args: [], install: "install ElixirLS + Elixir/Erlang in the agent container" },
  erlang: { label: "erlang_ls", commands: ["erlang_ls", "elp"], args: ["server"], install: "install erlang_ls/ELP + Erlang in the agent container" },
  haskell: { label: "Haskell Language Server", commands: ["haskell-language-server-wrapper"], args: ["--lsp"], install: "install HLS matching the project GHC in the agent container" },
  scala: { label: "Metals", commands: ["metals"], args: [], install: "install Metals + JDK/Scala in the agent container" },
  ocaml: { label: "ocaml-lsp-server", commands: ["ocamllsp"], args: [], install: "install ocamllsp + opam switch in the agent container" },
  lua: { label: "lua-language-server", commands: ["lua-language-server"], args: [], install: "install lua-language-server in the agent container" },
  zig: { label: "ZLS", commands: ["zls"], args: [], install: "install zls matching the project Zig in the agent container" },
  julia: { label: "LanguageServer.jl", commands: ["julia"], args: ["--startup-file=no", "--history-file=no", "-e", "using LanguageServer; runserver()"], install: "install Julia + LanguageServer.jl in the agent container" },
  r: { label: "R languageserver", commands: ["R"], args: ["--slave", "-e", "languageserver::run()"], install: "install R + the languageserver package in the agent container" },
  perl: { label: "PerlNavigator", commands: ["perlnavigator"], args: ["--stdio"], install: "install PerlNavigator + Perl in the agent container" },
  clojure: { label: "clojure-lsp", commands: ["clojure-lsp"], args: ["listen"], install: "install clojure-lsp + JDK/Clojure in the agent container" },
  powershell: { label: "PowerShell Editor Services", commands: ["pwsh"], args: ["-NoLogo", "-NoProfile", "-Command", "Start-EditorServices -Stdio"], install: "install PowerShell + Editor Services in the agent container" },
  solidity: { label: "Solidity language server", commands: ["solidity-language-server", "nomicfoundation-solidity-language-server"], args: ["--stdio"], install: "install a Solidity LSP in the agent container" },
};
export function resolveExternal(kind, projectDir, filePath, env = process.env) {
  const spec = externalServers[kind];
  const folders = ["/usr/local/bin", "/usr/bin",
    ...ancestorDirs(projectDir, filePath).flatMap((dir) => [
      path.join(dir, "node_modules", ".bin"), path.join(dir, ".venv", "bin"),
      path.join(dir, "vendor", "bin"),
    ])];
  for (const command of spec.commands) {
    for (const folder of folders) {
      const candidate = path.join(folder, command);
      if (existsSync(candidate)) {
        return {
          argv: [candidate, ...spec.args], source: "external",
          serverLabel: `${spec.label} (installed in container)`,
          note: "external server, not bundled; toolchain version is the container's",
          tsdk: "", tsserverPath: "",
        };
      }
    }
  }
  return { unavailable: `${spec.label} is not bundled and was not found in the agent container; ${spec.install}, then reopen the file` };
}

// resolveBundledBinary finds Python/Go/Rust servers in the agent
// image (basedpyright via npm, gopls/rust-analyzer via apk). Missing
// binary is named plainly: rebuild, never a fake pass.
export function resolveBundledBinary(kind, bundled, env = process.env) {
  const specs = {
    python: {
      label: "basedpyright-langserver (bundled)",
      envName: "CODECELOT_PYTHON_LSP",
      candidates: [
        path.join(bundled, "basedpyright", "langserver.index.js"),
        "/usr/local/bin/basedpyright-langserver",
      ],
      argvFor: (binary) => binary.endsWith(".js")
        ? [process.execPath, binary, "--stdio"] : [binary, "--stdio"],
      note: "basedpyright type checking; project venv/stubs are read from the project",
    },
    go: {
      label: "gopls (bundled)", envName: "CODECELOT_GOPLS",
      candidates: ["/usr/bin/gopls", "/usr/local/bin/gopls"],
      argvFor: (binary) => [binary, "serve"],
      note: "gopls with the container Go toolchain",
    },
    rust: {
      label: "rust-analyzer (bundled)", envName: "CODECELOT_RUST_ANALYZER",
      candidates: ["/usr/bin/rust-analyzer", "/usr/local/bin/rust-analyzer"],
      argvFor: (binary) => [binary],
      note: "rust-analyzer with container Cargo; first index can be slow",
    },
  };
  const spec = specs[kind];
  const candidates = [env[spec.envName], ...spec.candidates].filter(Boolean);
  const binary = candidates.find((candidate) => existsSync(candidate));
  if (!binary) {
    return { unavailable: `${spec.label.split(" ")[0]} not in the agent image; rebuild it with docker compose --profile agent up --build` };
  }
  return {
    argv: spec.argvFor(binary), source: "bundled", serverLabel: spec.label,
    note: spec.note, tsdk: "", tsserverPath: "",
  };
}

// majorOf reads the major number of a version string, 0 when unknown.
function majorOf(version) {
  return Number(String(version).split(".")[0]) || 0;
}

// angularPluginLocation finds @angular/language-service matching the
// project's @angular/core major, for the TypeScript server plugin.
// "" when none matches; plain TypeScript help still runs.
export function angularPluginLocation(projectDir, filePath, bundled, env = process.env) {
  const core = findPackage(projectDir, filePath, "@angular/core");
  if (!core || !isAngularProjectFile(projectDir, filePath)) return "";
  const coreMajor = majorOf(packageVersion(core));
  const home = env.HOME || "";
  const candidates = [
    findPackage(projectDir, filePath, "@angular/language-service"),
    home ? path.join(home, ".local", "lib", "node_modules", "@angular", "language-service") : "",
    path.join(bundled, `angular-${coreMajor}`, "lib", "node_modules", "@angular", "language-service"),
    path.join(bundled, `angular-${coreMajor}`, "node_modules", "@angular", "language-service"),
    path.join(bundled, "@angular", "language-service"),
  ];
  return candidates.find((candidate) => candidate
    && existsSync(path.join(candidate, "package.json"))
    && majorOf(packageVersion(candidate)) === coreMajor) ?? "";
}

// resolveAngular decides the ngserver command for one Angular file
// (component .ts or template .html). The server major must match the
// project's @angular/core: ngserver refuses or misreads templates
// across majors, which is how an Angular 20 project got no template
// diagnostics from a bundled 22 server. Search order: project copy,
// Build-tab install in the agent home, bundled per-major copies
// (agent/Dockerfile), then the bundled root copy when it matches.
export function resolveAngular(projectDir, filePath, bundled, env = process.env) {
  const core = findPackage(projectDir, filePath, "@angular/core");
  const hasAngularJson = isAngularProjectFile(projectDir, filePath);
  if (!core && !hasAngularJson) {
    return { unavailable: "no Angular project detected for this file (no angular.json or @angular/core)" };
  }
  if (!core) {
    return { unavailable: "Angular project detected but dependencies are not installed (@angular/core missing); run the project install in the Build tab" };
  }
  const coreVersion = packageVersion(core);
  const coreMajor = majorOf(coreVersion);
  const nodeModules = path.dirname(path.dirname(core));
  const home = env.HOME || "";
  const candidates = [
    { dir: findPackage(projectDir, filePath, "@angular/language-server"), source: "project" },
    { dir: home ? path.join(home, ".local", "lib", "node_modules", "@angular", "language-server") : "", source: "installed" },
    { dir: path.join(bundled, `angular-${coreMajor}`, "lib", "node_modules", "@angular", "language-server"), source: "bundled" },
    { dir: path.join(bundled, `angular-${coreMajor}`, "node_modules", "@angular", "language-server"), source: "bundled" },
    { dir: path.join(bundled, "@angular", "language-server"), source: "bundled" },
  ];
  const chosen = candidates.find((candidate) => candidate.dir
    && existsSync(path.join(candidate.dir, "bin", "ngserver"))
    && majorOf(packageVersion(candidate.dir)) === coreMajor);
  if (!chosen) {
    const bundledVersion = packageVersion(path.join(bundled, "@angular", "language-server"));
    return { unavailable: `Angular ${coreVersion} project needs @angular/language-server ${coreMajor}.x; bundled root copy is ${bundledVersion || "missing"} and no matching copy was found. Install "Angular language server" in Build \u25b8 Framework / language CLIs, or add it to the project: npm install -D @angular/language-server@${coreMajor}` };
  }
  const version = packageVersion(chosen.dir);
  // ngserver probes for typescript and @angular/language-service in
  // these folders: project node_modules first, then the server's own
  // nested copies, then the bundled ones.
  const probes = [nodeModules, path.join(chosen.dir, "node_modules"),
    path.dirname(path.dirname(chosen.dir)), bundled]
    .filter((dir, index, list) => dir && list.indexOf(dir) === index).join(",");
  return {
    argv: [process.execPath, path.join(chosen.dir, "bin", "ngserver"), "--stdio",
      "--tsProbeLocations", probes, "--ngProbeLocations", probes],
    source: chosen.source,
    serverLabel: `@angular/language-server ${version} (${chosen.source})`,
    note: "Angular component and template share this ngserver session",
    tsdk: "", tsserverPath: "",
  };
}

// resolveClangd finds clangd in the agent image. A compile database
// (compile_commands.json) is what makes it understand a real project;
// without one it still answers, with a note naming what is missing.
export function resolveClangd(projectDir, filePath, env = process.env) {
  const candidates = [env.CODECELOT_CLANGD, "/usr/bin/clangd", "/usr/local/bin/clangd"]
    .filter(Boolean);
  const binary = candidates.find((candidate) => existsSync(candidate));
  if (!binary) {
    return { unavailable: "clangd not in the agent image; rebuild it with docker compose --profile agent up --build" };
  }
  const databaseDir = ancestorDirs(projectDir, filePath)
    .find((dir) => existsSync(path.join(dir, "compile_commands.json"))
      || existsSync(path.join(dir, "build", "compile_commands.json")));
  const argv = [binary, "--background-index=false"];
  if (databaseDir) {
    const inBuild = !existsSync(path.join(databaseDir, "compile_commands.json"));
    argv.push(`--compile-commands-dir=${inBuild ? path.join(databaseDir, "build") : databaseDir}`);
  }
  return {
    argv,
    source: "bundled",
    serverLabel: "clangd (bundled)",
    note: databaseDir
      ? "using compile_commands.json"
      : "no compile_commands.json found: single-file answers only, project includes/macros (Unreal UCLASS and friends) need a generated database",
    tsdk: "", tsserverPath: "",
  };
}

// resolveGodot names the Godot editor LSP endpoint. Godot is the
// server and must be running the project on the host; the agent
// container reaches it through host.docker.internal (compose
// extra_hosts), never by pretending container localhost is the host.
export function resolveGodot(env = process.env) {
  const host = env.CODECELOT_GODOT_LSP_HOST || "host.docker.internal";
  const port = Number(env.CODECELOT_GODOT_LSP_PORT || 6005);
  if (!/^[\w.-]+$/.test(host) || !(port > 0 && port < 65536)) {
    return { unavailable: "Godot LSP host/port setting is not valid" };
  }
  return {
    tcp: { host, port },
    source: "host",
    serverLabel: `Godot LSP (${host}:${port})`,
    note: "connects to the Godot editor; open this project in Godot first",
    tsdk: "", tsserverPath: "",
  };
}

// fileUri turns an absolute path into a file:// URI.
export function fileUri(absolutePath) {
  return "file://" + absolutePath.split(path.sep).map(encodeURIComponent).join("/");
}

// uriToPath turns a file:// URI back into a path, "" for other schemes.
export function uriToPath(uri) {
  if (!String(uri).startsWith("file://")) return "";
  try {
    return decodeURIComponent(new URL(uri).pathname);
  } catch {
    return "";
  }
}

// normalizeDiagnostics caps and flattens publishDiagnostics params for
// the screen: 1-based line for display stays the caller's job, ranges
// here are LSP 0-based exactly as sent.
export function normalizeDiagnostics(diagnostics) {
  return (Array.isArray(diagnostics) ? diagnostics : []).slice(0, maxDiagnostics).map((entry) => ({
    line: entry.range?.start?.line ?? 0,
    character: entry.range?.start?.character ?? 0,
    endLine: entry.range?.end?.line ?? entry.range?.start?.line ?? 0,
    endCharacter: entry.range?.end?.character ?? entry.range?.start?.character ?? 0,
    severity: entry.severity ?? 1,
    message: String(entry.message ?? "").slice(0, 500),
    source: String(entry.source ?? ""),
    code: entry.code === undefined ? "" : String(entry.code),
  }));
}

// documentationText flattens LSP documentation (string or MarkupContent)
// to plain text, capped.
function documentationText(value) {
  if (!value) return "";
  const text = typeof value === "string" ? value : String(value.value ?? "");
  return text.slice(0, 1000);
}

// normalizeCompletion flattens a completion result (array or list) to
// the fields the popup needs. Snippet placeholders are stripped to
// their default text: the editor inserts plain text only.
export function normalizeCompletion(result) {
  const items = Array.isArray(result) ? result : result?.items ?? [];
  return items.slice(0, maxCompletionItems).map((item) => {
    const edit = item.textEdit?.newText ? item.textEdit : null;
    const rawInsert = edit?.newText ?? item.insertText ?? item.label ?? "";
    return {
      label: String(item.label ?? "").slice(0, 120),
      kind: item.kind ?? 0,
      detail: String(item.detail ?? "").slice(0, 160),
      documentation: documentationText(item.documentation),
      filterText: String(item.filterText ?? item.label ?? ""),
      insertText: stripSnippet(String(rawInsert)),
      editRange: edit ? {
        startLine: edit.range.start.line, startCharacter: edit.range.start.character,
        endLine: edit.range.end.line, endCharacter: edit.range.end.character,
      } : null,
      // Auto-import and similar side edits ride along; the editor
      // applies them with the completion, never silently later.
      additionalEdits: normalizeTextEdits(item.additionalTextEdits),
    };
  }).filter((item) => item.label);
}

// stripSnippet turns "$1", "${1:default}", "$0" into plain text.
export function stripSnippet(text) {
  return text
    .replace(/\$\{\d+:([^}]*)\}/g, "$1")
    .replace(/\$\{\d+\|([^,|}]*)(?:,[^}]*)?\|\}/g, "$1")
    .replace(/\$\d+/g, "")
    .replace(/\\\$/g, "$");
}

// normalizeHover flattens hover contents to one capped plain string.
export function normalizeHover(result) {
  if (!result?.contents) return "";
  const contents = result.contents;
  const parts = Array.isArray(contents) ? contents : [contents];
  return parts
    .map((part) => typeof part === "string" ? part : String(part.value ?? ""))
    .join("\n\n")
    .trim()
    .slice(0, 2000);
}

// normalizeDefinitions flattens definition results (Location,
// LocationLink, arrays, null) to project-relative targets the editor
// can open. Targets outside the project keep only their file name.
export function normalizeDefinitions(result, projectDir) {
  const entries = !result ? [] : Array.isArray(result) ? result : [result];
  return entries.slice(0, 20).map((entry) => {
    const uri = entry.uri ?? entry.targetUri ?? "";
    const range = entry.range ?? entry.targetSelectionRange ?? entry.targetRange ?? {};
    const absolute = uriToPath(uri);
    const relative = absolute && absolute.startsWith(projectDir + path.sep)
      ? path.relative(projectDir, absolute).split(path.sep).join("/")
      : "";
    return {
      path: relative,
      name: absolute ? path.basename(absolute) : "",
      line: range.start?.line ?? 0,
      character: range.start?.character ?? 0,
    };
  }).filter((entry) => entry.name);
}

// relativeProjectPath maps an absolute path inside the project to its
// project-relative form, "" outside (including the root itself).
export function relativeProjectPath(projectDir, absolutePath) {
  if (!absolutePath || !absolutePath.startsWith(projectDir + path.sep)) return "";
  return path.relative(projectDir, absolutePath).split(path.sep).join("/");
}

// normalizeRange flattens one LSP range to the editor's 0-based shape.
export function normalizeRange(range) {
  return {
    startLine: Math.max(0, range?.start?.line ?? 0),
    startCharacter: Math.max(0, range?.start?.character ?? 0),
    endLine: Math.max(0, range?.end?.line ?? range?.start?.line ?? 0),
    endCharacter: Math.max(0, range?.end?.character ?? range?.start?.character ?? 0),
  };
}

// normalizeTextEdits caps and flattens LSP TextEdit lists.
export function normalizeTextEdits(edits) {
  return (Array.isArray(edits) ? edits : []).slice(0, maxWorkspaceEdits).map((edit) => ({
    ...normalizeRange(edit?.range),
    newText: String(edit?.newText ?? ""),
  }));
}

// snippetForLine reads one trimmed line from known document text, or
// from disk when the server knows a file the editor has not synced.
function snippetForLine(projectDir, relativePath, line, knownText) {
  let text = knownText;
  if (typeof text !== "string" && relativePath && !isSecretPath(relativePath)) {
    try {
      text = readFileSync(path.join(projectDir, relativePath), "utf8").slice(0, 512 * 1024);
    } catch { text = ""; }
  }
  return String(text ?? "").split("\n")[line]?.trim().slice(0, 240) ?? "";
}

// normalizeLocations flattens definition/reference results with end
// positions and a one-line snippet for the references list.
export function normalizeLocations(result, projectDir, knownTexts = new Map()) {
  const entries = !result ? [] : Array.isArray(result) ? result : [result];
  const locations = entries.slice(0, maxLocations).map((entry) => {
    const uri = entry.uri ?? entry.targetUri ?? "";
    const range = normalizeRange(entry.range ?? entry.targetSelectionRange ?? entry.targetRange);
    const absolute = uriToPath(uri);
    const relativePath = relativeProjectPath(projectDir, absolute);
    return {
      path: relativePath,
      name: absolute ? path.basename(absolute) : "",
      line: range.startLine,
      character: range.startCharacter,
      endLine: range.endLine,
      endCharacter: range.endCharacter,
      snippet: relativePath
        ? snippetForLine(projectDir, relativePath, range.startLine, knownTexts.get(relativePath))
        : "",
    };
  }).filter((entry) => entry.name
    // Angular type-check shims are virtual files the server invents
    // beside a component; they are never rename/reference targets.
    && !/\.(ngtypecheck|ngfactory|ngsummary)\.ts$/i.test(entry.name));
  locations.sort((left, right) =>
    left.path.localeCompare(right.path) || left.line - right.line || left.character - right.character);
  return locations;
}

// normalizeWorkspaceEdit flattens a rename/code-action WorkspaceEdit.
// Only text edits inside the project are applicable here; file
// create/rename/delete operations and outside targets are named in
// unsupported so the editor refuses the whole edit instead of
// applying half of it.
export function normalizeWorkspaceEdit(edit, projectDir) {
  const byPath = new Map();
  const unsupported = [];
  let editCount = 0;
  const addEdits = (uri, edits) => {
    const absolute = uriToPath(uri);
    const relativePath = relativeProjectPath(projectDir, absolute);
    if (!relativePath) {
      unsupported.push(`${absolute ? path.basename(absolute) : "a file"} is outside this project`);
      return;
    }
    if (isSecretPath(relativePath)) {
      unsupported.push(`${relativePath} is a secret file`);
      return;
    }
    const normalized = normalizeTextEdits(edits);
    editCount += normalized.length;
    const existing = byPath.get(relativePath) ?? [];
    existing.push(...normalized);
    byPath.set(relativePath, existing);
  };
  for (const [uri, edits] of Object.entries(edit?.changes ?? {})) addEdits(uri, edits);
  for (const change of Array.isArray(edit?.documentChanges) ? edit.documentChanges : []) {
    if (change?.kind) {
      const oldName = path.basename(uriToPath(change.oldUri ?? change.uri ?? "") || "file");
      const newName = change.newUri ? path.basename(uriToPath(change.newUri)) : "";
      unsupported.push(
        `${change.kind} ${oldName}${newName ? ` to ${newName}` : ""} is not applied by Codecelot yet`,
      );
    } else if (change?.textDocument?.uri) {
      addEdits(change.textDocument.uri, change.edits);
    }
  }
  if (byPath.size > maxWorkspaceEditFiles || editCount > maxWorkspaceEdits) {
    unsupported.push(`edit is too large (${byPath.size} files, ${editCount} edits)`);
  }
  return {
    files: [...byPath.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([filePath, edits]) => ({ path: filePath, edits })),
    unsupported: [...new Set(unsupported)].slice(0, 20),
    editCount,
  };
}

function normalizeCommand(command) {
  if (!command || typeof command.command !== "string" || !command.command) return null;
  const args = Array.isArray(command.arguments) ? command.arguments : [];
  let serialized = "";
  try { serialized = JSON.stringify(args); } catch { return null; }
  if (serialized.length > 64 * 1024) return null;
  return {
    title: String(command.title ?? command.command).slice(0, 200),
    command: command.command.slice(0, 200),
    arguments: args,
  };
}

// normalizeCodeActions flattens Command and CodeAction results. Edit
// actions carry their workspace edit for explicit apply; command-only
// actions carry the command to execute on click; data is kept (capped)
// so an unresolved action can be resolved first.
export function normalizeCodeActions(result, projectDir) {
  const entries = Array.isArray(result) ? result : [];
  return entries.slice(0, 100).map((entry, index) => {
    const isCommand = typeof entry?.command === "string";
    const command = isCommand ? normalizeCommand(entry) : normalizeCommand(entry?.command);
    let data;
    if (!isCommand && entry?.data !== undefined) {
      try {
        if (JSON.stringify(entry.data).length <= 64 * 1024) data = entry.data;
      } catch { /* unserializable data cannot round-trip */ }
    }
    return {
      index,
      title: String(entry?.title ?? "Code action").slice(0, 200),
      kind: isCommand ? "command" : String(entry?.kind ?? "").slice(0, 80),
      isPreferred: entry?.isPreferred === true,
      disabledReason: entry?.disabled?.reason ? String(entry.disabled.reason).slice(0, 300) : "",
      edit: !isCommand && entry?.edit ? normalizeWorkspaceEdit(entry.edit, projectDir) : null,
      command,
      ...(data !== undefined ? { data } : {}),
    };
  }).filter((action) => action.title);
}

// normalizePrepareRename flattens prepareRename results (range,
// { range, placeholder }, or null when rename is not possible here).
export function normalizePrepareRename(result) {
  if (!result) return null;
  if (result.range) {
    return { range: normalizeRange(result.range), placeholder: String(result.placeholder ?? "") };
  }
  if (result.start && result.end) return { range: normalizeRange(result), placeholder: "" };
  return null;
}

// wordAtPosition reads the identifier at one LSP position in known
// text. Returns { word, range } or null off a name.
export function wordAtPosition(text, position) {
  const lines = String(text ?? "").split("\n");
  const line = lines[position?.line ?? -1];
  if (line === undefined) return null;
  let start = Math.max(0, Math.min(position.character ?? 0, line.length));
  let end = start;
  while (start > 0 && /[\w$]/.test(line[start - 1])) start -= 1;
  while (end < line.length && /[\w$]/.test(line[end])) end += 1;
  if (start === end || !/^[A-Za-z_$]/.test(line.slice(start, end))) return null;
  return {
    word: line.slice(start, end),
    range: {
      startLine: position.line, startCharacter: start,
      endLine: position.line, endCharacter: end,
    },
  };
}

// mergeReferenceEdits folds reference locations into a workspace
// edit: every reference whose current text is exactly the old name
// becomes an edit to the new name, unless the edit already covers
// that range. Aliased imports keep their local name (their uses
// hold the alias text, so only the import specifier matches), and
// template bindings for a renamed member match by name. This is
// what keeps a partial server edit (definition only) from breaking
// the files that import the symbol.
export function mergeReferenceEdits(edit, references, texts, oldName, newName) {
  const byPath = new Map();
  const covered = new Set();
  let editCount = 0;
  for (const file of edit?.files ?? []) {
    byPath.set(file.path, [...file.edits]);
    for (const textEdit of file.edits) {
      covered.add(`${file.path}:${textEdit.startLine}:${textEdit.startCharacter}:${textEdit.endLine}:${textEdit.endCharacter}`);
      editCount += 1;
    }
  }
  for (const reference of references ?? []) {
    if (!reference.path || isSecretPath(reference.path)) continue;
    const key = `${reference.path}:${reference.line}:${reference.character}:${reference.endLine}:${reference.endCharacter}`;
    if (covered.has(key)) continue;
    const text = texts.get(reference.path);
    if (typeof text !== "string") continue;
    const lines = text.split("\n");
    if (reference.line !== reference.endLine) continue;
    const current = (lines[reference.line] ?? "")
      .slice(reference.character, reference.endCharacter);
    if (current !== oldName) continue;
    covered.add(key);
    const list = byPath.get(reference.path) ?? [];
    list.push({
      startLine: reference.line, startCharacter: reference.character,
      endLine: reference.endLine, endCharacter: reference.endCharacter,
      newText: newName,
    });
    byPath.set(reference.path, list);
    editCount += 1;
  }
  if (byPath.size > maxWorkspaceEditFiles || editCount > maxWorkspaceEdits) {
    return {
      files: [], editCount,
      unsupported: [`edit is too large (${byPath.size} files, ${editCount} edits)`],
    };
  }
  return {
    files: [...byPath.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([filePath, edits]) => ({
        path: filePath,
        edits: edits.sort((a, b) => a.startLine - b.startLine
          || a.startCharacter - b.startCharacter),
      })),
    unsupported: edit?.unsupported ?? [],
    editCount,
  };
}

// scanRenameEdits is the refactor fallback for servers that answer
// rename/references with nothing (Angular plugin failures, plain
// languages without a server): every exact identifier occurrence in
// the known project texts becomes an edit. The preview lists each
// line before applying, so same-name noise is visible, never silent.
export function scanRenameEdits(texts, oldName, newName) {
  const references = [];
  const pattern = new RegExp(`\\b${oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
  for (const [filePath, text] of texts ?? []) {
    if (typeof text !== "string" || isSecretPath(filePath)) continue;
    const lines = text.split("\n");
    lines.forEach((lineText, line) => {
      for (const match of lineText.matchAll(pattern)) {
        references.push({
          path: filePath, line, character: match.index,
          endLine: line, endCharacter: match.index + oldName.length,
        });
      }
    });
  }
  return mergeReferenceEdits(null, references, texts, oldName, newName);
}

// mergeImportScanEdits completes a partial rename (definition or
// references only) with exact occurrences in files that import the
// symbol or bind it in a template. A server that answers rename for
// the declaration alone otherwise leaves app.routes.ts importing a
// name that no longer exists. Unrelated same-name files stay out.
export function mergeImportScanEdits(edit, texts, oldName, newName) {
  const escaped = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importPattern = new RegExp(
    `\\bimport\\b[^;]*\\b${escaped}\\b|\\bfrom\\s+['"][^'"]*${escaped}`,
  );
  const references = [];
  for (const [filePath, text] of texts ?? []) {
    if (typeof text !== "string" || isSecretPath(filePath)) continue;
    const inEdit = (edit?.files ?? []).some((file) => file.path === filePath);
    if (!inEdit && !importPattern.test(text) && !/\.html?$/i.test(filePath)) continue;
    const pattern = new RegExp(`\\b${escaped}\\b`, "g");
    text.split("\n").forEach((lineText, line) => {
      for (const match of lineText.matchAll(pattern)) {
        references.push({
          path: filePath, line, character: match.index,
          endLine: line, endCharacter: match.index + oldName.length,
        });
      }
    });
  }
  return mergeReferenceEdits(edit, references, texts, oldName, newName);
}

// signatureFromTexts finds a declaration line for one name in known
// texts: class/interface/function/const/property/method shapes.
// Hover fallback when the server answers empty, so a property or
// method still shows its type/signature.
export function signatureFromTexts(texts, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declaration = new RegExp(
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?(?:class|interface|enum|type|function|const|let|var)\\s+${escaped}\\b`
    + `|^\\s*(?:public|private|protected|readonly|static|async|override|abstract|get|set)\\s+(?:readonly\\s+|static\\s+|async\\s+)*${escaped}\\s*[(:=]`
    + `|^\\s*${escaped}\\s*(?::|\\([^)]*\\)\\s*(?::|\\{))`,
  );
  for (const [, text] of texts ?? []) {
    if (typeof text !== "string") continue;
    for (const line of text.split("\n")) {
      if (declaration.test(line)) return line.trim().replace(/\{\s*$/, "").trim().slice(0, 240);
    }
  }
  return "";
}

const diskSkipFolders = new Set([
  "node_modules", ".git", "dist", "build", "out", "coverage",
  ".angular", ".next", ".cache", "vendor", "target", "__pycache__",
  ".codecelot",
]);
const diskSourcePattern = /\.(vue|tsx?|jsx?|mjs|cjs|html?|svelte|astro|cpp|cc|cxx|c|hpp|hh|hxx|h|gd|pyi?|go|rs)$/i;

// diskDocuments reads project source files from disk for the wanted
// server kinds. Rename/references/definition sync these beside the
// editor's documents: a solution-style tsconfig (Angular's root
// tsconfig lists no files) leaves the TypeScript server with an
// inferred project holding only synced files, so a rename that
// relies on the editor's loaded set alone can miss app.routes.ts
// and rename the definition only. Editor documents win over disk
// text for the same path; caps match syncDocuments.
export function diskDocuments(projectDir, wantedKinds, manualId = "") {
  const documents = [];
  const walk = (folder, relative) => {
    if (documents.length >= maxDocuments) return;
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (documents.length >= maxDocuments) return;
      const entryRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (diskSkipFolders.has(entry.name) || entry.name.startsWith(".")) continue;
        walk(path.join(folder, entry.name), entryRelative);
        continue;
      }
      if (!entry.isFile() || !diskSourcePattern.test(entry.name)) continue;
      if (/\.(ngtypecheck|ngfactory|ngsummary)\.ts$/i.test(entry.name)) continue;
      if (isSecretPath(entryRelative)) continue;
      const language = manualId === "angular" && /\.(ts|html?)$/i.test(entry.name)
        ? "angular" : "";
      const kind = serverKindForPath(entryRelative, language, projectDir);
      if (!kind || !wantedKinds.has(kind)) continue;
      try {
        const fullPath = path.join(folder, entry.name);
        if (statSync(fullPath).size > maxDocumentBytes) continue;
        documents.push({
          path: entryRelative,
          text: readFileSync(fullPath, "utf8"),
          language,
        });
      } catch { /* unreadable file: the editor set still syncs */ }
    }
  };
  walk(projectDir, "");
  return documents;
}

const clientCapabilities = {
  textDocument: {
    synchronization: { didSave: true },
    publishDiagnostics: { relatedInformation: false },
    completion: {
      completionItem: {
        snippetSupport: false,
        documentationFormat: ["markdown", "plaintext"],
        resolveSupport: { properties: [] },
      },
    },
    hover: { contentFormat: ["markdown", "plaintext"] },
    definition: { linkSupport: true },
    references: {},
    rename: { prepareSupport: true },
    codeAction: {
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: ["", "quickfix", "refactor", "refactor.extract", "refactor.inline",
            "refactor.rewrite", "source", "source.organizeImports", "source.fixAll"],
        },
      },
      resolveSupport: { properties: ["edit", "command"] },
      dataSupport: true,
    },
  },
  workspace: {
    configuration: true,
    executeCommand: {},
    applyEdit: true,
    workspaceEdit: { documentChanges: true },
  },
};

// LspSession is one running language server for one project and kind.
class LspSession {
  constructor(manager, project, projectDir, kind, resolved) {
    this.manager = manager;
    this.project = project;
    this.projectDir = projectDir;
    this.kind = kind;
    this.resolved = resolved;
    this.documents = new Map(); // uri -> { version, text }
    this.diagnostics = new Map(); // uri -> normalized diagnostics
    this.pending = new Map();
    this.nextId = 0;
    this.buffer = Buffer.alloc(0);
    this.ready = null;
    this.dead = "";
    this.lastUsed = Date.now();
    // Edits a command asked the client to apply, captured for the
    // editor to apply explicitly instead of the server writing files.
    this.capturedApplyEdits = [];
    if (resolved.tcp) {
      // Godot: the editor is the server, reached over TCP. Writes
      // queue until the socket connects; a refused connection is the
      // honest "Godot is not running this project" state.
      this.socket = connect(resolved.tcp.port, resolved.tcp.host);
      this.writeQueue = [];
      this.socket.on("connect", () => {
        for (const text of this.writeQueue) this.socket.write(text);
        this.writeQueue = [];
      });
      this.socket.on("data", (chunk) => this.onData(chunk));
      this.socket.on("error", (error) => {
        this.dead = `Godot LSP not reachable at ${resolved.tcp.host}:${resolved.tcp.port} (${error.code || error.message}); open this project in Godot, then try again`;
        for (const { reject } of this.pending.values()) reject(new Error(this.dead));
        this.pending.clear();
      });
      this.socket.on("close", () => {
        if (!this.dead) this.dead = "Godot LSP connection closed; is Godot still running this project?";
        for (const { reject } of this.pending.values()) reject(new Error(this.dead));
        this.pending.clear();
      });
      this.child = null;
      return;
    }
    this.socket = null;
    this.child = spawn(resolved.argv[0], resolved.argv.slice(1), {
      cwd: projectDir,
      env: manager.childEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.on("data", (chunk) => this.onData(chunk));
    this.child.stderr.on("data", () => {}); // server logs are not user errors
    this.child.on("error", (error) => { this.dead = String(error.message || error); });
    this.child.on("close", (code) => {
      if (!this.dead) this.dead = `language server exited (code ${code ?? "?"})`;
      for (const { reject } of this.pending.values()) reject(new Error(this.dead));
      this.pending.clear();
    });
  }

  send(message) {
    const text = JSON.stringify(message);
    const framed = `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`;
    if (this.socket) {
      if (this.socket.readyState === "open") this.socket.write(framed);
      else this.writeQueue.push(framed);
    } else {
      this.child.stdin.write(framed);
    }
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.slice(0, headerEnd).toString("utf8");
      const length = Number(header.match(/Content-Length:\s*(\d+)/i)?.[1] ?? 0);
      if (!length || this.buffer.length < headerEnd + 4 + length) return;
      const body = this.buffer.slice(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
      this.buffer = this.buffer.slice(headerEnd + 4 + length);
      let message;
      try { message = JSON.parse(body); } catch { continue; }
      this.onMessage(message);
    }
  }

  onMessage(message) {
    if (message.id !== undefined && this.pending.has(message.id)) {
      const { resolve, reject } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) reject(new Error(String(message.error.message ?? "language server error")));
      else resolve(message.result ?? null);
      return;
    }
    if (message.method && message.id !== undefined) {
      // Server-to-client request. Answer plainly; never let the server
      // wait on a capability Codecelot does not offer.
      let result = null;
      if (message.method === "workspace/configuration") {
        result = (message.params?.items ?? []).map((item) => {
          if (item?.section === "vue.server.excludeStyleLanguages") return [];
          // Plain JS without a jsconfig is not type-checked (VS Code's
          // implicitProjectConfig default). Answering {} let tsserver
          // strict-check server.js and invent Node errors. A project
          // jsconfig/tsconfig with checkJs still wins for its files.
          if (item?.section === "javascript" || item?.section === "typescript") {
            return { implicitProjectConfig: { checkJs: false } };
          }
          return {};
        });
      } else if (message.method === "workspace/applyEdit") {
        // Capture, do not apply: the editor applies the returned edit
        // as unsaved text after the user's explicit code-action click.
        this.capturedApplyEdits.push(message.params?.edit ?? {});
        result = {
          applied: false,
          failureReason: "Codecelot captured this edit for explicit apply in the editor",
        };
      }
      this.send({ jsonrpc: "2.0", id: message.id, result });
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      this.diagnostics.set(message.params.uri, normalizeDiagnostics(message.params.diagnostics));
    } else if (message.method === "tsserver/request") {
      // Volar 3.x hybrid mode asks the client to forward this to a
      // tsserver with the Vue plugin. Answering null keeps it from
      // hanging; resolution avoids 3.x servers in the first place.
      const seq = Array.isArray(message.params?.[0]) ? message.params[0][0] : message.params?.[0];
      this.send({ jsonrpc: "2.0", method: "tsserver/response", params: [[seq, null]] });
    }
  }

  request(method, params) {
    if (this.dead) return Promise.reject(new Error(this.dead));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`language server did not answer ${method} in time`));
      }, requestTimeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    if (!this.dead) this.send({ jsonrpc: "2.0", method, params });
  }

  async start() {
    if (!this.ready) {
      this.ready = (async () => {
        const initializationOptions = this.kind === "vue"
          ? { vue: { hybridMode: false }, typescript: { tsdk: this.resolved.tsdk } }
          : this.kind === "typescript"
            ? {
              tsserver: { fallbackPath: this.resolved.tsserverPath },
              ...(this.resolved.angularPlugin ? {
                plugins: [{ name: "@angular/language-service", location: this.resolved.angularPlugin }],
              } : {}),
            }
            : {};
        await this.request("initialize", {
          processId: null,
          rootUri: fileUri(this.projectDir),
          workspaceFolders: [{ uri: fileUri(this.projectDir), name: this.project }],
          capabilities: clientCapabilities,
          initializationOptions,
        });
        this.notify("initialized", {});
      })();
      this.ready.catch(() => { this.ready = null; });
    }
    return this.ready;
  }

  // syncDocument opens the file in the server or sends its full new
  // text. Full sync keeps this simple; editor files are capped at 2 MiB.
  async syncDocument(filePath, text, manualId = "") {
    await this.start();
    const uri = fileUri(path.join(this.projectDir, filePath));
    let existing = this.documents.get(uri);
    const wantedLanguageId = languageIdForPath(filePath, manualId);
    if (existing && existing.languageId && existing.languageId !== wantedLanguageId) {
      this.notify("textDocument/didClose", { textDocument: { uri } });
      this.documents.delete(uri);
      this.diagnostics.delete(uri);
      existing = null;
    }
    if (!existing) {
      this.documents.set(uri, { version: 1, text, languageId: wantedLanguageId });
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: languageIdForPath(filePath, manualId), version: 1, text },
      });
    } else if (existing.text !== text) {
      const oldLines = existing.text.split("\n");
      existing.version += 1;
      existing.text = text;
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: existing.version },
        contentChanges: [{
          range: {
            start: { line: 0, character: 0 },
            end: { line: oldLines.length - 1, character: oldLines[oldLines.length - 1].length },
          },
          text,
        }],
      });
    }
    this.lastUsed = Date.now();
    return uri;
  }

  diagnosticsFor(filePath) {
    const uri = fileUri(path.join(this.projectDir, filePath));
    return this.diagnostics.get(uri) ?? [];
  }

  // knownTexts maps project-relative paths to synced text, for
  // reference snippets that must reflect unsaved edits.
  knownTexts() {
    const texts = new Map();
    for (const [uri, document] of this.documents) {
      const relativePath = relativeProjectPath(this.projectDir, uriToPath(uri));
      if (relativePath) texts.set(relativePath, document.text);
    }
    return texts;
  }

  // closeDocument closes one synced document and drops its
  // diagnostics. Cross-session checks open a file in the other
  // Angular session briefly and close it again here.
  closeDocument(filePath) {
    const uri = fileUri(path.join(this.projectDir, filePath));
    if (!this.documents.has(uri)) return;
    this.notify("textDocument/didClose", { textDocument: { uri } });
    this.documents.delete(uri);
    this.diagnostics.delete(uri);
  }

  // closeMissing closes synced documents the editor no longer lists,
  // so deleted/renamed files stop contributing project diagnostics.
  closeMissing(keepPaths) {
    for (const uri of [...this.documents.keys()]) {
      const relativePath = relativeProjectPath(this.projectDir, uriToPath(uri));
      if (relativePath && keepPaths.has(relativePath)) continue;
      this.notify("textDocument/didClose", { textDocument: { uri } });
      this.documents.delete(uri);
      this.diagnostics.delete(uri);
    }
  }

  // projectDiagnostics lists every synced file in this session that
  // currently has diagnostics, project-relative and sorted.
  projectDiagnostics() {
    const rows = [];
    for (const [uri, diagnostics] of this.diagnostics) {
      if (!diagnostics.length) continue;
      const relativePath = relativeProjectPath(this.projectDir, uriToPath(uri));
      if (!relativePath || isSecretPath(relativePath)) continue;
      rows.push({ path: relativePath, diagnostics });
    }
    return rows.sort((left, right) => left.path.localeCompare(right.path));
  }

  stop() {
    try { this.socket?.destroy(); } catch { /* already gone */ }
    try { this.child?.kill("SIGKILL"); } catch { /* already gone */ }
  }
}

// LspManager owns the sessions. The sidecar calls handle() with one
// action object from the UI and returns plain JSON.
export class LspManager {
  constructor({ workspaceRoot, projectDirFor, childEnv, env = process.env }) {
    this.workspaceRoot = workspaceRoot;
    this.projectDirFor = projectDirFor;
    this.childEnv = childEnv;
    this.env = env;
    this.sessions = new Map(); // project::kind -> LspSession
  }

  sessionFor(project, filePath, manualId = "") {
    const projectDir = this.projectDirFor(project);
    const kind = serverKindForPath(filePath, manualId, projectDir);
    const resolved = resolveServer(projectDir, filePath, this.env, manualId);
    if (resolved.unavailable) return { unavailable: resolved.unavailable, kind, projectDir };
    const key = `${project}::${kind}`;
    let session = this.sessions.get(key);
    if (session?.dead) {
      this.sessions.delete(key);
      session = null;
    }
    if (!session) {
      if (this.sessions.size >= maxSessions) {
        const oldest = [...this.sessions.entries()]
          .sort((left, right) => left[1].lastUsed - right[1].lastUsed)[0];
        if (oldest) {
          oldest[1].stop();
          this.sessions.delete(oldest[0]);
        }
      }
      session = new LspSession(this, project, projectDir, kind, resolved);
      this.sessions.set(key, session);
    }
    return { session, kind, projectDir, resolved: session.resolved };
  }

  // projectDiagnostics merges every live session for one project
  // (TypeScript and Vue), so the editor can show other files' errors
  // without opening them. Counts ride along for the strip/status bar.
  projectDiagnostics(project) {
    const byPath = new Map();
    for (const [key, session] of this.sessions) {
      if (!key.startsWith(`${project}::`) || session.dead) continue;
      for (const row of session.projectDiagnostics()) {
        const existing = byPath.get(row.path) ?? [];
        existing.push(...row.diagnostics);
        byPath.set(row.path, existing);
      }
    }
    const rows = [...byPath.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([filePath, diagnostics]) => ({ path: filePath, diagnostics }));
    const counts = { errors: 0, warnings: 0, files: rows.length };
    for (const row of rows) {
      for (const diagnostic of row.diagnostics) {
        if (diagnostic.severity === 1) counts.errors += 1;
        else if (diagnostic.severity === 2) counts.warnings += 1;
      }
    }
    return { rows, counts };
  }

  statusOf(project, filePath, extra = {}, manualId = "") {
    const found = this.sessionFor(project, filePath, manualId);
    const projectWide = this.projectDiagnostics(project);
    const shared = {
      projectDiagnostics: projectWide.rows,
      projectDiagnosticCounts: projectWide.counts,
    };
    if (found.unavailable) {
      return {
        available: false, kind: found.kind, note: found.unavailable,
        diagnostics: [], ...shared, ...extra,
      };
    }
    return {
      available: true,
      kind: found.kind,
      server: found.resolved.serverLabel,
      source: found.resolved.source,
      note: found.resolved.note,
      diagnostics: found.session.diagnosticsFor(filePath),
      ...shared,
      ...extra,
    };
  }

  // syncDocuments syncs a whole document set (the project's source
  // files, unsaved drafts included) across the TypeScript and Vue
  // sessions. Caps keep a huge repo from flooding the servers; the
  // note says when the set was trimmed. complete=true also closes
  // documents the editor no longer lists.
  async syncDocuments(project, documents, complete) {
    const projectDir = this.projectDirFor(project);
    const byKind = new Map();
    let totalBytes = 0;
    let trimmed = false;
    const seen = new Set();
    for (const document of Array.isArray(documents) ? documents : []) {
      const filePath = String(document?.path ?? "");
      const text = typeof document?.text === "string" ? document.text : null;
      if (!filePath || text === null || filePath.startsWith("/")
        || filePath.split("/").includes("..") || seen.has(filePath)) continue;
      const kind = serverKindForPath(filePath, document?.language, projectDir);
      if (!kind || isSecretPath(filePath)) continue;
      const bytes = Buffer.byteLength(text);
      if (seen.size >= maxDocuments || bytes > maxDocumentBytes
        || totalBytes + bytes > maxDocumentsBytes) {
        trimmed = true;
        continue;
      }
      seen.add(filePath);
      totalBytes += bytes;
      const list = byKind.get(kind) ?? [];
      list.push({ path: filePath, text, language: String(document?.language ?? "") });
      byKind.set(kind, list);
    }
    for (const [kind, list] of byKind) {
      const found = this.sessionFor(project, list[0].path, list[0].language);
      if (found.unavailable || found.kind !== kind) continue;
      for (const document of list) {
        await found.session.syncDocument(document.path, document.text, document.language);
      }
      if (complete && !trimmed) {
        found.session.closeMissing(new Set(list.map((document) => document.path)));
      }
    }
    // A complete set with no Vue files left closes stale Vue docs too.
    if (complete && !trimmed) {
      for (const [key, session] of this.sessions) {
        if (!key.startsWith(`${project}::`) || session.dead) continue;
        const kind = key.slice(project.length + 2);
        if (!byKind.has(kind)) session.closeMissing(new Set());
      }
    }
    return { synced: seen.size, trimmed };
  }

  // augmentedDocuments merges the editor's documents with project
  // source files read from disk, for actions whose answer must
  // cover the whole project (definition, references, rename).
  // Editor text wins for the same path, so unsaved drafts are what
  // the server sees.
  augmentedDocuments(project, filePath, manualId, clientDocuments) {
    const projectDir = this.projectDirFor(project);
    const kind = serverKindForPath(filePath, manualId, projectDir);
    const wantedKinds = new Set([kind]);
    if (manualId === "angular" || isAngularProjectFile(projectDir, filePath)) {
      wantedKinds.add("typescript");
      wantedKinds.add("angular");
    }
    const byPath = new Map();
    for (const document of diskDocuments(projectDir, wantedKinds, manualId)) {
      byPath.set(document.path, document);
    }
    for (const document of Array.isArray(clientDocuments) ? clientDocuments : []) {
      if (document?.path && typeof document.text === "string") {
        byPath.set(String(document.path), document);
      }
    }
    // Editor documents first: sync caps trim from the end, and the
    // open file plus unsaved drafts must never be the trimmed part.
    const clientPaths = new Set(
      (Array.isArray(clientDocuments) ? clientDocuments : [])
        .map((document) => String(document?.path ?? "")),
    );
    return [...byPath.values()].sort((left, right) =>
      Number(clientPaths.has(right.path)) - Number(clientPaths.has(left.path))
      || left.path.localeCompare(right.path));
  }

  // angularCrossCheck asks ngserver about a component .ts position.
  // The TypeScript session (with the Angular plugin) can miss
  // template bindings for a renamed member, and its rename can fail
  // outright when the plugin compilation is not analyzed; ngserver
  // answers references/definition across component and template.
  // Returns normalized locations, [] when ngserver is unavailable.
  async angularCrossCheck(project, filePath, text, position, method, documents) {
    const projectDir = this.projectDirFor(project);
    if (!/\.tsx?$/i.test(filePath) || !isAngularProjectFile(projectDir, filePath)) {
      return [];
    }
    const folder = path.dirname(filePath);
    const dummyTemplate = folder === "." ? "template.html" : `${folder}/template.html`;
    const found = this.sessionFor(project, dummyTemplate, "angular");
    if (found.unavailable || found.kind !== "angular") return [];
    const session = found.session;
    const wasOpen = session.documents.has(fileUri(path.join(projectDir, filePath)));
    try {
      for (const document of documents ?? []) {
        if (/\.(ts|html?)$/i.test(document.path) && document.path !== filePath) {
          await session.syncDocument(document.path, document.text, "angular");
        }
      }
      const uri = await session.syncDocument(filePath, text, "angular");
      const params = method === "textDocument/references"
        ? { textDocument: { uri }, position, context: { includeDeclaration: true } }
        : { textDocument: { uri }, position };
      const result = await session.request(method, params);
      return normalizeLocations(result, projectDir, session.knownTexts());
    } catch {
      return [];
    } finally {
      if (!wasOpen) session.closeDocument(filePath);
    }
  }

  // handle runs one UI action: document/documents (sync + project
  // diagnostics), diagnostics (poll), completion, hover, definition,
  // references, prepareRename, rename, codeActions, resolveCodeAction,
  // executeCodeAction, status.
  async handle(body) {
    const project = String(body.project ?? "");
    const filePath = String(body.path ?? "");
    if (!project || !filePath || filePath.startsWith("/") || filePath.split("/").includes("..")) {
      throw new Error("project and a project-relative path are required");
    }
    const action = String(body.action ?? "status");
    const manualId = manualLanguage(body.language) ? String(body.language) : "";
    if (action === "status") return this.statusOf(project, filePath, {}, manualId);
    const found = this.sessionFor(project, filePath, manualId);
    if (found.unavailable) {
      return {
        available: false, kind: found.kind, note: found.unavailable,
        diagnostics: [], items: [], hover: "", definitions: [],
        references: [], codeActions: [], prepareRename: null, workspaceEdit: null,
        ...(() => {
          const projectWide = this.projectDiagnostics(project);
          return {
            projectDiagnostics: projectWide.rows,
            projectDiagnosticCounts: projectWide.counts,
          };
        })(),
      };
    }
    const { session } = found;
    const text = typeof body.text === "string" ? body.text : null;
    let documentsNote = "";
    // Definition/references/rename answers must cover files the
    // editor has not loaded, so those actions also sync project
    // source files from disk (editor drafts win). Other actions
    // keep the editor's document set as sent.
    const wholeProjectAction = ["definition", "references", "prepareRename", "rename"]
      .includes(action);
    const documents = wholeProjectAction
      ? this.augmentedDocuments(project, filePath, manualId, body.documents)
      : body.documents;
    if (Array.isArray(documents)) {
      const synced = await this.syncDocuments(
        project, documents, body.completeDocuments === true,
      );
      if (synced.trimmed) {
        documentsNote = wholeProjectAction
          ? `rename/references cover ${synced.synced} synced files (caps reached); files past the cap are not included`
          : `project diagnostics cover ${synced.synced} synced files (caps reached)`;
      }
    }
    const knownTexts = new Map();
    for (const document of Array.isArray(documents) ? documents : []) {
      if (document?.path && typeof document.text === "string") {
        knownTexts.set(String(document.path), document.text);
      }
    }
    if (text !== null) knownTexts.set(filePath, text);
    const withNote = (extra = {}) => this.statusOf(project, filePath, {
      ...(documentsNote ? { documentsNote } : {}),
      ...extra,
    }, manualId);
    if (action === "document" || action === "documents") {
      if (text !== null) await session.syncDocument(filePath, text, manualId);
      else if (action === "document" && !Array.isArray(body.documents)) {
        throw new Error("document action needs the file text");
      }
      // Diagnostics publish asynchronously; a short wait lets the
      // common case answer in one round trip. The UI also polls.
      await new Promise((resolve) => setTimeout(resolve, 350));
      return withNote();
    }
    if (action === "diagnostics") {
      if (text !== null) await session.syncDocument(filePath, text, manualId);
      return withNote();
    }
    const position = {
      line: Math.max(0, Number(body.line ?? 0)),
      character: Math.max(0, Number(body.character ?? 0)),
    };
    const uri = text !== null
      ? await session.syncDocument(filePath, text, manualId)
      : fileUri(path.join(found.projectDir, filePath));
    if (action === "completion") {
      const result = await session.request("textDocument/completion", {
        textDocument: { uri },
        position,
        context: body.triggerCharacter
          ? { triggerKind: 2, triggerCharacter: String(body.triggerCharacter) }
          : { triggerKind: 1 },
      });
      return withNote({ items: normalizeCompletion(result) });
    }
    if (action === "hover") {
      const result = await session.request("textDocument/hover", { textDocument: { uri }, position });
      let hover = normalizeHover(result);
      if (!hover && text !== null) {
        // Template members and some component shapes get an empty
        // hover from ngserver/the plugin. The definition line is
        // the signature the user asked for; scan known texts last.
        let definitions = [];
        try {
          definitions = normalizeLocations(
            await session.request("textDocument/definition", { textDocument: { uri }, position }),
            found.projectDir, knownTexts);
        } catch { /* cross-check below */ }
        if (!definitions.length) {
          definitions = await this.angularCrossCheck(
            project, filePath, text, position, "textDocument/definition", documents);
        }
        hover = definitions.find((entry) => entry.snippet)?.snippet ?? "";
        if (!hover) {
          const word = wordAtPosition(text, position);
          if (word) hover = signatureFromTexts(knownTexts, word.word);
        }
      }
      return withNote({ hover });
    }
    if (action === "definition") {
      const result = await session.request("textDocument/definition", { textDocument: { uri }, position });
      let definitions = normalizeLocations(result, found.projectDir, knownTexts);
      if (!definitions.length && text !== null) {
        definitions = await this.angularCrossCheck(
          project, filePath, text, position, "textDocument/definition", documents,
        );
      }
      return withNote({ definitions });
    }
    if (action === "references") {
      const result = await session.request("textDocument/references", {
        textDocument: { uri },
        position,
        context: { includeDeclaration: body.includeDeclaration !== false },
      });
      const references = normalizeLocations(result, found.projectDir, knownTexts);
      if (text !== null) {
        const seen = new Set(references.map((entry) =>
          `${entry.path}:${entry.line}:${entry.character}`));
        for (const entry of await this.angularCrossCheck(
          project, filePath, text, position, "textDocument/references", documents,
        )) {
          const key = `${entry.path}:${entry.line}:${entry.character}`;
          if (!seen.has(key)) references.push(entry);
        }
        references.sort((left, right) =>
          left.path.localeCompare(right.path) || left.line - right.line
          || left.character - right.character);
      }
      return withNote({ references });
    }
    if (action === "prepareRename") {
      let result = null;
      try {
        result = await session.request("textDocument/prepareRename", {
          textDocument: { uri }, position,
        });
      } catch {
        result = null; // server says this spot cannot be renamed
      }
      let prepared = normalizePrepareRename(result);
      if (!prepared && text !== null) {
        // The Angular plugin in the TypeScript session answers
        // prepareRename with null for component members/classes
        // while references still work. A name with references is
        // renameable; the preview shows every edit before applying.
        const word = wordAtPosition(text, position);
        if (word) {
          let references = [];
          try {
            const foundReferences = await session.request("textDocument/references", {
              textDocument: { uri }, position,
              context: { includeDeclaration: true },
            });
            references = normalizeLocations(foundReferences, found.projectDir, knownTexts);
          } catch { /* fall through to the ngserver check */ }
          if (!references.length) {
            references = await this.angularCrossCheck(
              project, filePath, text, position, "textDocument/references", documents,
            );
          }
          // Refactor tool: a plain identifier is renameable even
          // when the server knows no references; the preview scan
          // shows every occurrence before anything applies.
          prepared = { range: word.range, placeholder: word.word };
          void references;
        }
      }
      return withNote({ prepareRename: prepared });
    }
    if (action === "rename") {
      const newName = String(body.newName ?? "").trim();
      if (!newName || newName.length > 200 || /[\s]/.test(newName)) {
        throw new Error("rename needs one new name without spaces");
      }
      let edit = null;
      let renameError = "";
      try {
        const result = await session.request("textDocument/rename", {
          textDocument: { uri }, position, newName,
        });
        edit = result ? normalizeWorkspaceEdit(result, found.projectDir) : null;
      } catch (error) {
        // The Angular plugin's rename throws when its compilation
        // analysis is incomplete. References still answer, so the
        // edit is built from them below.
        renameError = error instanceof Error ? error.message : String(error);
      }
      if (edit?.unsupported.length) return withNote({ workspaceEdit: edit });
      const word = text !== null ? wordAtPosition(text, position) : null;
      if (word && word.word !== newName) {
        let references = [];
        try {
          const foundReferences = await session.request("textDocument/references", {
            textDocument: { uri }, position,
            context: { includeDeclaration: true },
          });
          references = normalizeLocations(foundReferences, found.projectDir, knownTexts);
        } catch { /* ngserver check below may still answer */ }
        if (text !== null) {
          references.push(...await this.angularCrossCheck(
            project, filePath, text, position, "textDocument/references", documents,
          ));
        }
        if (references.length) {
          edit = mergeReferenceEdits(edit, references, knownTexts, word.word, newName);
        }
        if (edit && edit.files.length) {
          edit = mergeImportScanEdits(edit, knownTexts, word.word, newName);
        }
        if (!edit || edit.files.length === 0 || edit.editCount === 0) {
          edit = scanRenameEdits(knownTexts, word.word, newName);
        }
      }
      if ((!edit || edit.files.length === 0) && renameError) {
        // Scan found nothing either; surface the server reason.
        throw new Error(renameError);
      }
      return withNote({ workspaceEdit: edit });
    }
    if (action === "codeActions") {
      const selection = body.selection ?? {};
      const range = {
        start: {
          line: Math.max(0, Number(selection.startLine ?? position.line)),
          character: Math.max(0, Number(selection.startCharacter ?? position.character)),
        },
        end: {
          line: Math.max(0, Number(selection.endLine ?? position.line)),
          character: Math.max(0, Number(selection.endCharacter ?? position.character)),
        },
      };
      const diagnostics = session.diagnosticsFor(filePath)
        .filter((diagnostic) =>
          diagnostic.line >= range.start.line && diagnostic.line <= range.end.line)
        .map((diagnostic) => ({
          range: {
            start: { line: diagnostic.line, character: diagnostic.character },
            end: { line: diagnostic.endLine, character: diagnostic.endCharacter },
          },
          severity: diagnostic.severity,
          message: diagnostic.message,
          source: diagnostic.source || undefined,
          code: diagnostic.code || undefined,
        }));
      const result = await session.request("textDocument/codeAction", {
        textDocument: { uri },
        range,
        context: {
          diagnostics,
          ...(Array.isArray(body.only) && body.only.length
            ? { only: body.only.map(String).slice(0, 20) } : {}),
        },
      });
      return withNote({ codeActions: normalizeCodeActions(result, found.projectDir) });
    }
    if (action === "resolveCodeAction") {
      const wanted = body.codeAction ?? {};
      const raw = {
        title: String(wanted.title ?? "Code action"),
        kind: String(wanted.kind ?? ""),
        ...(wanted.data !== undefined ? { data: wanted.data } : {}),
      };
      const result = await session.request("codeAction/resolve", raw);
      const actions = normalizeCodeActions([result], found.projectDir);
      return withNote({ codeActions: actions });
    }
    if (action === "executeCodeAction") {
      const command = normalizeCommand(body.command);
      if (!command) throw new Error("executeCodeAction needs a command from a code action");
      session.capturedApplyEdits = [];
      let commandError = "";
      try {
        await session.request("workspace/executeCommand", {
          command: command.command,
          arguments: command.arguments,
        });
      } catch (error) {
        commandError = error instanceof Error ? error.message : String(error);
        if (!session.capturedApplyEdits.length) throw error;
      }
      // Merge every captured applyEdit into one workspace edit.
      const merged = { files: [], unsupported: [], editCount: 0 };
      const byPath = new Map();
      for (const captured of session.capturedApplyEdits) {
        const normalized = normalizeWorkspaceEdit(captured, found.projectDir);
        merged.unsupported.push(...normalized.unsupported);
        merged.editCount += normalized.editCount;
        for (const file of normalized.files) {
          const existing = byPath.get(file.path) ?? [];
          existing.push(...file.edits);
          byPath.set(file.path, existing);
        }
      }
      merged.files = [...byPath.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([filePath, edits]) => ({ path: filePath, edits }));
      session.capturedApplyEdits = [];
      return withNote({
        workspaceEdit: merged.files.length || merged.unsupported.length ? merged : null,
        ...(commandError ? { commandNote: commandError } : {}),
      });
    }
    throw new Error(`unknown language action: ${action}`);
  }

}
