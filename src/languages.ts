// Language registry: one table naming every language Codecelot knows,
// which server speaks it, and what it needs. The agent container mirrors
// the routing in agent/lsp.mjs; this table drives the screen
// (grouped preview dropdown, highlighting, language help).
// No VS Code extensions: open LSP servers only, licences recorded here.

export interface LanguageSupport {
  id: string;
  label: string;
  extensions: string[];
  languageId: string; // LSP languageId sent on didOpen
  serverKind: string; // session kind in agent/lsp.mjs
  server: string; // human name of the server
  licence: string;
  detect: string[]; // project marker files, any one counts
  needs: string; // plain requirement / honest unavailable reason
  dap: string; // reliable open debug adapter, or honest none yet
  status: "bundled" | "connect" | "external"; // agent image, user-run, or install-in-container
  category: string; // hierarchy top level, e.g. TypeScript / JavaScript
  framework?: string; // subcategory when this entry is a framework
}

export const languages: LanguageSupport[] = [
  {
    id: "typescript", label: "TypeScript / JavaScript",
    category: "TypeScript / JavaScript",
    extensions: [".ts", ".js", ".mjs", ".cjs"], languageId: "typescript",
    serverKind: "typescript", server: "typescript-language-server",
    licence: "Apache-2.0 / MIT", detect: ["tsconfig.json", "package.json"],
    needs: "agent container; project TypeScript wins over the bundled one", dap: "js-debug (planned)", status: "bundled",
  },
  {
    id: "react", label: "React (TSX / JSX)",
    category: "TypeScript / JavaScript", framework: "React",
    extensions: [".tsx", ".jsx"], languageId: "typescriptreact",
    serverKind: "typescript", server: "typescript-language-server",
    licence: "Apache-2.0 / MIT", detect: ["package.json"],
    needs: "project React types (@types/react) for hook/prop checking", dap: "js-debug (planned)", status: "bundled",
  },
  {
    id: "vue", label: "Vue",
    category: "TypeScript / JavaScript", framework: "Vue",
    extensions: [".vue"], languageId: "vue",
    serverKind: "vue", server: "@vue/language-server (Volar, standalone)",
    licence: "MIT", detect: ["package.json"],
    needs: "agent container; bundled 2.x standalone server, project types", dap: "js-debug (planned)", status: "bundled",
  },
  {
    id: "angular", label: "Angular",
    category: "TypeScript / JavaScript", framework: "Angular",
    extensions: [".ts", ".html"], languageId: "typescript",
    serverKind: "angular", server: "@angular/language-server (ngserver)",
    licence: "MIT", detect: ["angular.json"],
    needs: "Angular project with dependencies installed; component .ts uses TypeScript server + Angular plugin, template .html uses ngserver, bundled majors 17-22", dap: "js-debug (planned)", status: "bundled",
  },
  {
    id: "cpp", label: "C / C++",
    category: "C / C++",
    extensions: [".cpp", ".cc", ".cxx", ".c", ".hpp", ".hh", ".hxx", ".h"],
    languageId: "cpp",
    serverKind: "cpp", server: "clangd",
    licence: "Apache-2.0 WITH LLVM-exception",
    detect: ["compile_commands.json", ".clangd", "CMakeLists.txt"],
    needs: "compile_commands.json for real projects; Unreal engine headers are outside the container", dap: "CodeLLDB / lldb-dap (planned)", status: "bundled",
  },
  {
    id: "gdscript", label: "GDScript (Godot)",
    category: "GDScript", framework: "Godot",
    extensions: [".gd"], languageId: "gdscript",
    serverKind: "gdscript", server: "Godot editor LSP (TCP 6005)",
    licence: "MIT (Godot)", detect: ["project.godot"],
    needs: "project open in Godot on this machine; Codecelot connects, it cannot bundle Godot", dap: "Godot DAP TCP 6006 (planned)", status: "connect",
  },
  {
    id: "python", label: "Python",
    category: "Python",
    extensions: [".py", ".pyi"], languageId: "python",
    serverKind: "python", server: "basedpyright-langserver",
    licence: "MIT", detect: ["pyproject.toml", "setup.py", "requirements.txt", "Pipfile"],
    needs: "agent container; project interpreter/venv discovery is basic, type stubs come from project",
    dap: "debugpy (planned)", status: "bundled",
  },
  {
    id: "go", label: "Go",
    category: "Go",
    extensions: [".go"], languageId: "go",
    serverKind: "go", server: "gopls",
    licence: "BSD-3-Clause", detect: ["go.mod", "go.work"],
    needs: "agent container with Go toolchain; module dependencies must be downloadable or vendored",
    dap: "Delve dlv dap (planned)", status: "bundled",
  },
  {
    id: "rust", label: "Rust",
    category: "Rust",
    extensions: [".rs"], languageId: "rust",
    serverKind: "rust", server: "rust-analyzer",
    licence: "MIT OR Apache-2.0", detect: ["Cargo.toml", "rust-project.json"],
    needs: "agent container with Cargo; first index can be slow, proc macros/build scripts run in container",
    dap: "CodeLLDB / lldb-dap (planned)", status: "bundled",
  },
  {
    id: "svelte", label: "Svelte", category: "TypeScript / JavaScript", framework: "Svelte",
    extensions: [".svelte"], languageId: "svelte",
    serverKind: "svelte", server: "svelte-language-server",
    licence: "MIT", detect: ["svelte.config.js", "svelte.config.ts"],
    needs: "agent container; project Svelte/types win", dap: "js-debug (planned)", status: "bundled",
  },
  {
    id: "astro", label: "Astro", category: "TypeScript / JavaScript", framework: "Astro",
    extensions: [".astro"], languageId: "astro",
    serverKind: "astro", server: "@astrojs/language-server",
    licence: "MIT", detect: ["astro.config.mjs", "astro.config.ts", "astro.config.js"],
    needs: "agent container; project Astro/types win", dap: "js-debug (planned)", status: "bundled",
  },
  {
    id: "html", label: "HTML", category: "Web",
    extensions: [".html", ".htm"], languageId: "html",
    serverKind: "html", server: "vscode-html-language-server (extracted)",
    licence: "MIT", detect: ["index.html"],
    needs: "agent container; Angular templates use Angular entry when angular.json detected", dap: "none", status: "bundled",
  },
  {
    id: "css", label: "CSS / SCSS / Less", category: "Web",
    extensions: [".css", ".scss", ".less"], languageId: "css",
    serverKind: "css", server: "vscode-css-language-server (extracted)",
    licence: "MIT", detect: ["package.json"],
    needs: "agent container", dap: "none", status: "bundled",
  },
  {
    id: "tailwind", label: "Tailwind CSS", category: "Web", framework: "Tailwind CSS",
    extensions: [".css"], languageId: "css",
    serverKind: "tailwind", server: "@tailwindcss/language-server",
    licence: "MIT", detect: ["tailwind.config.js", "tailwind.config.ts"],
    needs: "manual pick for CSS files; project Tailwind install/config", dap: "none", status: "bundled",
  },
  {
    id: "json", label: "JSON / JSONC", category: "Data / config",
    extensions: [".json", ".jsonc"], languageId: "json",
    serverKind: "json", server: "vscode-json-language-server (extracted)",
    licence: "MIT", detect: ["package.json"],
    needs: "agent container; schemas fetched by server may need network", dap: "none", status: "bundled",
  },
  {
    id: "yaml", label: "YAML", category: "Data / config",
    extensions: [".yaml", ".yml"], languageId: "yaml",
    serverKind: "yaml", server: "yaml-language-server",
    licence: "MIT", detect: [".github"],
    needs: "agent container; schemas may need network", dap: "none", status: "bundled",
  },
  {
    id: "markdown", label: "Markdown", category: "Docs",
    extensions: [".md", ".markdown"], languageId: "markdown",
    serverKind: "markdown", server: "vscode-markdown-language-server (extracted)",
    licence: "MIT", detect: ["README.md"],
    needs: "agent container", dap: "none", status: "bundled",
  },
  {
    id: "dockerfile", label: "Dockerfile", category: "DevOps",
    extensions: [".dockerfile"], languageId: "dockerfile",
    serverKind: "dockerfile", server: "dockerfile-language-server-nodejs",
    licence: "MIT", detect: ["Dockerfile", "compose.yaml", "docker-compose.yml"],
    needs: "agent container; file named Dockerfile detected too", dap: "none", status: "bundled",
  },
  {
    id: "bash", label: "Bash / Shell", category: "Shell",
    extensions: [".sh", ".bash", ".zsh"], languageId: "shellscript",
    serverKind: "bash", server: "bash-language-server",
    licence: "MIT", detect: [".bashrc"],
    needs: "agent container; shellcheck used only if present", dap: "bash-debug (planned)", status: "bundled",
  },
  {
    id: "prisma", label: "Prisma", category: "Data / config", framework: "Prisma",
    extensions: [".prisma"], languageId: "prisma",
    serverKind: "prisma", server: "@prisma/language-server",
    licence: "Apache-2.0", detect: ["schema.prisma"],
    needs: "agent container; project Prisma schema", dap: "none", status: "bundled",
  },
  {
    id: "java", label: "Java", category: "Java",
    extensions: [".java"], languageId: "java",
    serverKind: "java", server: "Eclipse JDT Language Server (jdtls)",
    licence: "EPL-2.0", detect: ["pom.xml", "build.gradle", "build.gradle.kts"],
    needs: "install jdtls + JDK in agent image/container; not bundled (size/JDK choice)", dap: "java-debug (planned)", status: "external",
  },
  {
    id: "kotlin", label: "Kotlin", category: "Java", framework: "Kotlin",
    extensions: [".kt", ".kts"], languageId: "kotlin",
    serverKind: "kotlin", server: "kotlin-language-server",
    licence: "MIT", detect: ["build.gradle.kts", "settings.gradle.kts"],
    needs: "install kotlin-language-server + JDK in container; not bundled", dap: "kotlin-debug (planned)", status: "external",
  },
  {
    id: "csharp", label: "C#", category: ".NET",
    extensions: [".cs"], languageId: "csharp",
    serverKind: "csharp", server: "OmniSharp / Roslyn LSP",
    licence: "MIT", detect: [".csproj", ".sln"],
    needs: "install OmniSharp/Roslyn + .NET SDK in container; not bundled", dap: "netcoredbg (planned)", status: "external",
  },
  {
    id: "fsharp", label: "F#", category: ".NET", framework: "F#",
    extensions: [".fs", ".fsx"], languageId: "fsharp",
    serverKind: "fsharp", server: "FsAutoComplete",
    licence: "MIT", detect: [".fsproj"],
    needs: "install fsautocomplete + .NET SDK in container; not bundled", dap: "netcoredbg (planned)", status: "external",
  },
  {
    id: "php", label: "PHP", category: "PHP",
    extensions: [".php"], languageId: "php",
    serverKind: "php", server: "Phpactor",
    licence: "MIT", detect: ["composer.json"],
    needs: "install phpactor + PHP in container; Intelephense excluded (proprietary terms)", dap: "php-debug/Xdebug (planned)", status: "external",
  },
  {
    id: "ruby", label: "Ruby", category: "Ruby",
    extensions: [".rb", ".rake", ".gemspec"], languageId: "ruby",
    serverKind: "ruby", server: "Ruby LSP (Shopify)",
    licence: "MIT", detect: ["Gemfile", ".ruby-version"],
    needs: "install ruby-lsp + Ruby/Bundler in container; not bundled", dap: "rdbg (planned)", status: "external",
  },
  {
    id: "swift", label: "Swift", category: "Swift",
    extensions: [".swift"], languageId: "swift",
    serverKind: "swift", server: "SourceKit-LSP",
    licence: "Apache-2.0 WITH Swift-exception", detect: ["Package.swift"],
    needs: "install Swift toolchain/sourcekit-lsp in container; not bundled (size)", dap: "CodeLLDB (planned)", status: "external",
  },
  {
    id: "dart", label: "Dart", category: "Dart", framework: "Flutter",
    extensions: [".dart"], languageId: "dart",
    serverKind: "dart", server: "Dart analysis server",
    licence: "BSD-3-Clause", detect: ["pubspec.yaml"],
    needs: "install Dart/Flutter SDK in container; not bundled", dap: "Dart DAP (planned)", status: "external",
  },
  {
    id: "elixir", label: "Elixir", category: "Elixir", framework: "Phoenix",
    extensions: [".ex", ".exs"], languageId: "elixir",
    serverKind: "elixir", server: "ElixirLS",
    licence: "Apache-2.0", detect: ["mix.exs"],
    needs: "install ElixirLS + Elixir/Erlang in container; not bundled", dap: "ElixirLS DAP (planned)", status: "external",
  },
  {
    id: "erlang", label: "Erlang", category: "Erlang",
    extensions: [".erl", ".hrl"], languageId: "erlang",
    serverKind: "erlang", server: "erlang_ls / ELP",
    licence: "Apache-2.0", detect: ["rebar.config"],
    needs: "install erlang_ls/ELP + Erlang in container; not bundled", dap: "erlang DAP (planned)", status: "external",
  },
  {
    id: "haskell", label: "Haskell", category: "Haskell",
    extensions: [".hs", ".lhs"], languageId: "haskell",
    serverKind: "haskell", server: "Haskell Language Server",
    licence: "Apache-2.0", detect: ["stack.yaml", "cabal.project", "package.yaml"],
    needs: "install HLS matching GHC in container; version matching is the hard part", dap: "haskell-debug (planned)", status: "external",
  },
  {
    id: "scala", label: "Scala", category: "Scala",
    extensions: [".scala", ".sc", ".sbt"], languageId: "scala",
    serverKind: "scala", server: "Metals",
    licence: "Apache-2.0", detect: ["build.sbt", "build.sc"],
    needs: "install Metals + JDK/Scala in container; not bundled", dap: "Metals DAP (planned)", status: "external",
  },
  {
    id: "ocaml", label: "OCaml", category: "OCaml",
    extensions: [".ml", ".mli"], languageId: "ocaml",
    serverKind: "ocaml", server: "ocaml-lsp-server",
    licence: "ISC", detect: ["dune-project", ".opam"],
    needs: "install ocamllsp + opam switch in container; not bundled", dap: "ocaml-debug (planned)", status: "external",
  },
  {
    id: "lua", label: "Lua", category: "Lua",
    extensions: [".lua"], languageId: "lua",
    serverKind: "lua", server: "lua-language-server",
    licence: "MIT", detect: [".luarc.json"],
    needs: "install lua-language-server in container; not bundled", dap: "local-lua-debugger (planned)", status: "external",
  },
  {
    id: "zig", label: "Zig", category: "Zig",
    extensions: [".zig", ".zon"], languageId: "zig",
    serverKind: "zig", server: "ZLS",
    licence: "MIT", detect: ["build.zig", "build.zig.zon"],
    needs: "install zls matching Zig in container; not bundled", dap: "CodeLLDB (planned)", status: "external",
  },
  {
    id: "julia", label: "Julia", category: "Julia",
    extensions: [".jl"], languageId: "julia",
    serverKind: "julia", server: "LanguageServer.jl",
    licence: "MIT", detect: ["Project.toml", "Manifest.toml"],
    needs: "install Julia + LanguageServer.jl in container; not bundled", dap: "Julia DAP (planned)", status: "external",
  },
  {
    id: "r", label: "R", category: "R",
    extensions: [".r", ".rmd"], languageId: "r",
    serverKind: "r", server: "languageserver (R)",
    licence: "MIT", detect: ["DESCRIPTION", "renv.lock"],
    needs: "install R + languageserver package in container; not bundled", dap: "none planned", status: "external",
  },
  {
    id: "perl", label: "Perl", category: "Perl",
    extensions: [".pl", ".pm"], languageId: "perl",
    serverKind: "perl", server: "PerlNavigator / PLS",
    licence: "MIT / Artistic", detect: ["cpanfile", "Makefile.PL"],
    needs: "install PerlNavigator/PLS + Perl in container; not bundled", dap: "perl-debug (planned)", status: "external",
  },
  {
    id: "clojure", label: "Clojure", category: "Clojure",
    extensions: [".clj", ".cljs", ".cljc", ".edn"], languageId: "clojure",
    serverKind: "clojure", server: "clojure-lsp",
    licence: "MIT", detect: ["deps.edn", "project.clj", "bb.edn"],
    needs: "install clojure-lsp + JDK/Clojure in container; not bundled", dap: "none planned", status: "external",
  },
  {
    id: "powershell", label: "PowerShell", category: "Shell", framework: "PowerShell",
    extensions: [".ps1", ".psm1"], languageId: "powershell",
    serverKind: "powershell", server: "PowerShell Editor Services",
    licence: "MIT", detect: [".psd1"],
    needs: "install PowerShell + Editor Services in container; not bundled", dap: "PowerShell DAP (planned)", status: "external",
  },
  {
    id: "solidity", label: "Solidity", category: "Solidity",
    extensions: [".sol"], languageId: "solidity",
    serverKind: "solidity", server: "solidity-language-server (Nomic)",
    licence: "MIT", detect: ["hardhat.config.ts", "foundry.toml"],
    needs: "install solidity LSP in container; not bundled", dap: "none planned", status: "external",
  },
];



// Reserved words + always-available builtins per registry language id.
// The save-time undefined-call check reads these through
// languageSyntaxForPath, so `async () =>` (JS), `async def` (Python),
// `go worker()` (Go), `sizeof(x)` (C++) and friends are never read as
// calls to an undefined name — in any language, not just JavaScript.
// Highlighting reads the same table. Data/doc languages list empty:
// the check does not run on them at all.
export interface LanguageSyntax {
  reserved: string[];
  builtins: string[];
}

const scriptReserved = [
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "export", "extends",
  "false", "finally", "for", "from", "function", "get", "if", "import",
  "in", "instanceof", "let", "new", "null", "of", "return", "set",
  "static", "super", "switch", "this", "throw", "true", "try", "typeof",
  "undefined", "var", "void", "while", "yield",
  // TypeScript-only words.
  "abstract", "as", "declare", "enum", "implements", "infer", "interface",
  "is", "keyof", "namespace", "override", "private", "protected", "public",
  "readonly", "satisfies", "type",
];
const scriptBuiltins = [
  "fetch", "setTimeout", "setInterval", "clearTimeout", "clearInterval",
  "setImmediate", "queueMicrotask", "requestAnimationFrame",
  "cancelAnimationFrame", "alert", "confirm", "prompt", "require", "eval",
  "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent",
  "decodeURIComponent", "encodeURI", "decodeURI", "structuredClone",
  "atob", "btoa", "getComputedStyle", "Number", "String", "Boolean",
  "Array", "Object", "Promise", "Error", "TypeError", "RangeError",
  "SyntaxError", "ReferenceError", "RegExp", "Date", "Map", "Set",
  "WeakMap", "WeakSet", "Symbol", "BigInt", "Proxy", "Reflect", "JSON",
  "Math", "console", "process", "Buffer", "URL", "URLSearchParams",
  "TextEncoder", "TextDecoder", "AbortController", "FormData", "Headers",
  "Request", "Response", "Blob", "File", "Event", "CustomEvent",
  "HTMLElement", "document", "window", "globalThis",
  "describe", "it", "test", "expect", "beforeEach", "afterEach",
  "beforeAll", "afterAll",
];

export const languageSyntax: Record<string, LanguageSyntax> = {
  typescript: { reserved: scriptReserved, builtins: scriptBuiltins },
  react: { reserved: scriptReserved, builtins: scriptBuiltins },
  // Vue <script setup> compiler macros: available with no import.
  vue: {
    reserved: scriptReserved,
    builtins: [
      ...scriptBuiltins,
      "defineProps", "defineEmits", "defineExpose", "withDefaults",
      "defineOptions", "defineModel", "defineSlots",
    ],
  },
  // Svelte 5 runes: available with no import.
  svelte: {
    reserved: scriptReserved,
    builtins: [
      ...scriptBuiltins,
      "$state", "$derived", "$effect", "$props", "$bindable",
      "$inspect", "$host",
    ],
  },
  astro: { reserved: scriptReserved, builtins: scriptBuiltins },
  angular: { reserved: scriptReserved, builtins: scriptBuiltins },
  cpp: {
    reserved: [
      "alignas", "alignof", "asm", "auto", "bool", "break", "case", "catch",
      "char", "char8_t", "char16_t", "char32_t", "class", "concept", "const",
      "consteval", "constexpr", "constinit", "continue", "co_await",
      "co_return", "co_yield", "decltype", "default", "delete", "do",
      "double", "else", "enum", "explicit", "export", "extern", "false",
      "float", "for", "friend", "goto", "if", "inline", "int", "long",
      "mutable", "namespace", "new", "noexcept", "nullptr", "operator",
      "private", "protected", "public", "register", "requires", "return",
      "short", "signed", "sizeof", "static", "static_assert", "static_cast",
      "dynamic_cast", "reinterpret_cast", "const_cast", "struct", "switch",
      "template", "this", "throw", "true", "try", "typedef", "typeid",
      "typename", "union", "unsigned", "using", "virtual", "void",
      "volatile", "wchar_t", "while",
    ],
    builtins: ["printf", "fprintf", "sprintf", "snprintf", "malloc", "calloc", "realloc", "free", "memcpy", "memset", "strlen", "strcmp", "exit", "abort", "assert"],
  },
  gdscript: {
    reserved: [
      "and", "as", "assert", "await", "break", "breakpoint", "class",
      "class_name", "const", "continue", "elif", "else", "enum", "extends",
      "false", "for", "func", "if", "in", "is", "match", "not", "null",
      "or", "pass", "return", "self", "signal", "static", "super", "true",
      "var", "void", "while", "yield",
    ],
    builtins: ["print", "prints", "printerr", "len", "range", "str", "int", "float", "bool", "abs", "min", "max", "clamp", "lerp", "randf", "randi", "randf_range", "randi_range", "load", "preload", "typeof", "is_instance_valid", "weakref", "push_error", "push_warning", "get_tree", "get_node", "get_node_or_null", "add_child", "remove_child", "queue_free", "emit_signal", "connect", "disconnect", "is_inside_tree", "get_parent", "get_children", "find_child", "has_node", "set_process", "set_physics_process"],
  },
  python: {
    reserved: [
      "and", "as", "assert", "async", "await", "break", "class", "continue",
      "def", "del", "elif", "else", "except", "False", "finally", "for",
      "from", "global", "if", "import", "in", "is", "lambda", "match",
      "case", "None", "nonlocal", "not", "or", "pass", "raise", "return",
      "True", "try", "while", "with", "yield",
    ],
    builtins: [
      "print", "len", "range", "str", "int", "float", "bool", "list", "dict",
      "set", "tuple", "frozenset", "bytes", "bytearray", "open", "input",
      "type", "isinstance", "issubclass", "hasattr", "getattr", "setattr",
      "delattr", "callable", "id", "hash", "repr", "format", "round", "abs",
      "min", "max", "sum", "sorted", "reversed", "enumerate", "zip", "map",
      "filter", "any", "all", "iter", "next", "super", "object", "property",
      "staticmethod", "classmethod", "vars", "dir", "help", "memoryview",
      "complex", "divmod", "pow", "ord", "chr", "hex", "oct", "bin",
      "Exception", "ValueError", "TypeError", "KeyError", "IndexError",
      "RuntimeError", "NotImplementedError", "StopIteration", "OSError",
      "IOError", "FileNotFoundError", "AttributeError", "ImportError",
    ],
  },
  go: {
    reserved: [
      "break", "case", "chan", "const", "continue", "default", "defer",
      "else", "fallthrough", "for", "func", "go", "goto", "if", "import",
      "interface", "map", "package", "range", "return", "select", "struct",
      "switch", "type", "var", "true", "false", "nil", "iota",
    ],
    builtins: ["append", "cap", "clear", "close", "complex", "copy", "delete", "imag", "len", "make", "max", "min", "new", "panic", "print", "println", "real", "recover", "string", "int", "int64", "int32", "float64", "float32", "bool", "byte", "rune", "error", "any", "uint", "uint64", "uint32"],
  },
  rust: {
    reserved: [
      "as", "async", "await", "break", "const", "continue", "crate", "dyn",
      "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
      "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return",
      "self", "Self", "static", "struct", "super", "trait", "true", "type",
      "unsafe", "use", "where", "while",
    ],
    builtins: ["Some", "None", "Ok", "Err", "Vec", "String", "Box", "Option", "Result", "i32", "i64", "u32", "u64", "usize", "isize", "f32", "f64", "bool", "char", "str", "drop", "todo", "unimplemented", "unreachable", "panic"],
  },
  java: {
    reserved: ["abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new", "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw", "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "var", "record", "sealed", "permits", "yield"],
    builtins: ["String", "Object", "Integer", "Long", "Double", "Float", "Boolean", "Character", "Byte", "Short", "Number", "Math", "System", "Exception", "RuntimeException", "Override", "Deprecated", "SuppressWarnings", "FunctionalInterface"],
  },
  kotlin: {
    reserved: ["abstract", "actual", "annotation", "as", "break", "by", "catch", "class", "companion", "const", "constructor", "continue", "crossinline", "data", "delegate", "do", "dynamic", "else", "enum", "expect", "external", "false", "field", "file", "final", "finally", "for", "fun", "get", "if", "import", "in", "infix", "init", "inline", "inner", "interface", "internal", "is", "it", "lateinit", "noinline", "null", "object", "open", "operator", "out", "override", "package", "param", "private", "property", "protected", "public", "receiver", "reified", "return", "sealed", "set", "super", "suspend", "tailrec", "this", "throw", "true", "try", "typealias", "typeof", "val", "var", "vararg", "when", "where", "while"],
    builtins: ["println", "print", "listOf", "mutableListOf", "mapOf", "mutableMapOf", "setOf", "mutableSetOf", "arrayOf", "emptyList", "emptyMap", "emptySet", "require", "check", "error", "TODO", "run", "let", "also", "apply", "with", "repeat", "String", "Int", "Long", "Double", "Float", "Boolean", "Unit", "Any", "Nothing", "Pair", "Triple"],
  },
  csharp: {
    reserved: ["abstract", "as", "async", "await", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const", "continue", "decimal", "default", "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false", "finally", "fixed", "float", "for", "foreach", "goto", "if", "implicit", "in", "int", "interface", "internal", "is", "lock", "long", "nameof", "namespace", "new", "null", "object", "operator", "out", "override", "params", "private", "protected", "public", "readonly", "record", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc", "static", "string", "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe", "ushort", "using", "var", "virtual", "void", "volatile", "when", "where", "while", "yield"],
    builtins: ["Console", "String", "Object", "Int32", "Int64", "Double", "Boolean", "Exception", "Task", "List", "Dictionary", "Array", "Math", "DateTime", "Guid"],
  },
  fsharp: {
    reserved: ["abstract", "and", "as", "assert", "async", "await", "base", "begin", "class", "default", "delegate", "do", "done", "downcast", "downto", "elif", "else", "end", "exception", "extern", "false", "finally", "fixed", "for", "fun", "function", "global", "if", "in", "inherit", "inline", "interface", "internal", "lazy", "let", "match", "member", "module", "mutable", "namespace", "new", "null", "of", "open", "or", "override", "private", "public", "rec", "return", "sig", "static", "struct", "then", "to", "true", "try", "type", "upcast", "use", "val", "void", "when", "while", "with", "yield"],
    builtins: ["printfn", "sprintf", "failwith", "invalidArg", "ignore", "id", "fst", "snd", "Some", "None", "Ok", "Error", "List", "Array", "Seq", "Map", "Set", "Option", "Result"],
  },
  php: {
    reserved: ["abstract", "and", "array", "as", "break", "callable", "case", "catch", "class", "clone", "const", "continue", "declare", "default", "do", "echo", "else", "elseif", "empty", "enddeclare", "endfor", "endforeach", "endif", "endswitch", "endwhile", "extends", "final", "finally", "fn", "for", "foreach", "function", "global", "goto", "if", "implements", "include", "include_once", "instanceof", "insteadof", "interface", "isset", "list", "match", "namespace", "new", "or", "print", "private", "protected", "public", "require", "require_once", "return", "static", "switch", "throw", "trait", "try", "unset", "use", "var", "while", "xor", "yield", "true", "false", "null"],
    builtins: ["count", "strlen", "isset", "empty", "array_merge", "array_map", "array_filter", "in_array", "implode", "explode", "json_encode", "json_decode", "sprintf", "printf", "var_dump", "intval", "strval", "is_array", "is_string", "is_int", "trim", "strtolower", "strtoupper"],
  },
  ruby: {
    reserved: ["alias", "and", "begin", "BEGIN", "break", "case", "class", "def", "defined", "do", "else", "elsif", "end", "END", "ensure", "false", "for", "if", "in", "module", "next", "nil", "not", "or", "redo", "rescue", "retry", "return", "self", "super", "then", "true", "undef", "unless", "until", "when", "while", "yield"],
    builtins: ["puts", "print", "p", "raise", "require", "require_relative", "attr_accessor", "attr_reader", "attr_writer", "lambda", "proc", "loop", "gets", "rand", "Integer", "Float", "String", "Array", "Hash"],
  },
  swift: {
    reserved: ["actor", "as", "Any", "async", "associatedtype", "await", "break", "case", "catch", "class", "continue", "default", "defer", "deinit", "do", "else", "enum", "extension", "fallthrough", "false", "fileprivate", "for", "func", "guard", "if", "import", "in", "init", "inout", "internal", "is", "let", "nil", "open", "operator", "precedencegroup", "private", "protocol", "public", "repeat", "rethrows", "return", "self", "Self", "some", "static", "struct", "subscript", "super", "switch", "throw", "throws", "true", "try", "typealias", "var", "where", "while"],
    builtins: ["print", "debugPrint", "String", "Int", "Double", "Float", "Bool", "Array", "Dictionary", "Set", "Optional", "Result", "Error", "fatalError", "precondition", "assert", "min", "max", "abs", "zip", "stride"],
  },
  dart: {
    reserved: ["abstract", "as", "assert", "async", "await", "break", "case", "catch", "class", "const", "continue", "covariant", "default", "deferred", "do", "dynamic", "else", "enum", "export", "extends", "extension", "external", "factory", "false", "final", "finally", "for", "Function", "get", "hide", "if", "implements", "import", "in", "interface", "is", "late", "library", "mixin", "new", "null", "of", "on", "operator", "part", "required", "rethrow", "return", "sealed", "set", "show", "static", "super", "switch", "sync", "this", "throw", "true", "try", "typedef", "var", "void", "when", "while", "with", "yield"],
    builtins: ["print", "String", "int", "double", "num", "bool", "List", "Map", "Set", "Future", "Stream", "Duration", "DateTime", "Object", "Exception", "identical", "hashValues"],
  },
  elixir: {
    reserved: ["after", "alias", "and", "case", "catch", "cond", "def", "defimpl", "defmodule", "defmacro", "defmacrop", "defp", "defprotocol", "defrecord", "do", "else", "end", "false", "fn", "if", "import", "in", "nil", "not", "or", "quote", "receive", "require", "rescue", "super", "true", "try", "unless", "unquote", "use", "when"],
    builtins: ["inspect", "is_atom", "is_binary", "is_integer", "is_list", "is_map", "length", "hd", "tl", "elem", "tuple_size", "map_size", "byte_size", "raise", "throw", "exit", "send", "spawn", "self"],
  },
  erlang: {
    reserved: ["after", "and", "band", "begin", "bor", "bsl", "bsr", "bxor", "case", "catch", "cond", "div", "end", "fun", "if", "let", "not", "of", "or", "query", "receive", "rem", "try", "when", "xor"],
    builtins: ["length", "hd", "tl", "element", "tuple_size", "byte_size", "is_atom", "is_integer", "is_list", "is_map", "self", "spawn", "exit", "throw", "error"],
  },
  haskell: {
    reserved: ["as", "case", "class", "data", "default", "deriving", "do", "else", "foreign", "hiding", "if", "import", "in", "infix", "infixl", "infixr", "instance", "let", "module", "newtype", "of", "qualified", "then", "type", "where"],
    builtins: ["print", "putStrLn", "show", "read", "length", "map", "filter", "foldr", "foldl", "head", "tail", "init", "last", "null", "reverse", "take", "drop", "zip", "concat", "Maybe", "Just", "Nothing", "Either", "Left", "Right", "IO", "String", "Int", "Bool", "True", "False"],
  },
  scala: {
    reserved: ["abstract", "case", "catch", "class", "def", "do", "else", "enum", "export", "extends", "extension", "false", "final", "finally", "for", "forSome", "given", "if", "implicit", "import", "inline", "lazy", "match", "new", "null", "object", "opaque", "open", "override", "package", "private", "protected", "return", "sealed", "super", "this", "throw", "trait", "transparent", "true", "try", "type", "using", "val", "var", "while", "with", "yield"],
    builtins: ["println", "print", "List", "Seq", "Vector", "Map", "Set", "Option", "Some", "None", "Either", "Left", "Right", "Try", "Success", "Failure", "String", "Int", "Long", "Double", "Boolean", "Unit", "Any", "require", "assert"],
  },
  ocaml: {
    reserved: ["and", "as", "assert", "begin", "class", "constraint", "do", "done", "downto", "else", "end", "exception", "external", "false", "for", "fun", "function", "functor", "if", "in", "include", "inherit", "initializer", "lazy", "let", "match", "method", "module", "mutable", "new", "nonrec", "object", "of", "open", "or", "private", "rec", "sig", "struct", "then", "to", "true", "try", "type", "val", "virtual", "when", "while", "with"],
    builtins: ["print_string", "print_int", "print_endline", "string_of_int", "int_of_string", "failwith", "invalid_arg", "raise", "Some", "None", "Ok", "Error", "List", "Array", "String"],
  },
  lua: {
    reserved: ["and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto", "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while"],
    builtins: ["print", "pairs", "ipairs", "tostring", "tonumber", "type", "pcall", "xpcall", "error", "assert", "require", "select", "rawget", "rawset", "setmetatable", "getmetatable", "next", "unpack"],
  },
  zig: {
    reserved: ["addrspace", "align", "allowzero", "and", "anyframe", "anytype", "asm", "async", "await", "break", "callconv", "catch", "comptime", "const", "continue", "defer", "else", "enum", "errdefer", "error", "export", "extern", "false", "fn", "for", "if", "inline", "linksection", "noalias", "noinline", "nosuspend", "null", "opaque", "or", "orelse", "packed", "pub", "resume", "return", "struct", "suspend", "switch", "test", "threadlocal", "true", "try", "type", "undefined", "union", "unreachable", "usingnamespace", "var", "volatile", "while"],
    builtins: ["@import", "@panic", "@intCast", "@floatCast", "@ptrCast", "@alignCast", "@bitCast", "@truncate", "@as", "@sizeOf", "@alignOf", "@typeOf", "@TypeOf", "@hasDecl", "@hasField"],
  },
  julia: {
    reserved: ["abstract", "baremodule", "begin", "break", "catch", "const", "continue", "do", "else", "elseif", "end", "export", "false", "finally", "for", "function", "global", "if", "import", "isa", "let", "local", "macro", "module", "mutable", "primitive", "quote", "return", "struct", "true", "try", "type", "using", "where", "while"],
    builtins: ["println", "print", "length", "size", "push!", "append!", "String", "Int", "Float64", "Bool", "Vector", "Dict", "Set", "typeof", "isa", "error", "throw", "min", "max", "abs", "sqrt"],
  },
  r: {
    reserved: ["break", "else", "FALSE", "for", "function", "if", "in", "Inf", "NA", "NaN", "next", "NULL", "repeat", "TRUE", "while"],
    builtins: ["library", "require", "return", "print", "cat", "length", "c", "list", "data.frame", "matrix", "mean", "sum", "min", "max", "paste", "paste0", "sprintf", "is.null", "is.na", "sapply", "lapply", "apply"],
  },
  perl: {
    reserved: ["default", "die", "do", "else", "elsif", "for", "foreach", "given", "goto", "if", "last", "local", "my", "next", "our", "package", "redo", "return", "state", "sub", "unless", "until", "use", "warn", "when", "while"],
    builtins: ["print", "say", "printf", "sprintf", "chomp", "split", "join", "push", "pop", "shift", "unshift", "keys", "values", "scalar", "defined", "exists", "delete", "length", "substr", "index", "lc", "uc", "int", "abs", "sqrt", "die", "warn"],
  },
  clojure: {
    reserved: ["and", "case", "catch", "cond", "def", "defmacro", "defn", "do", "false", "finally", "fn", "if", "import", "in-ns", "let", "loop", "new", "nil", "not", "ns", "or", "quote", "recur", "refer", "require", "set", "throw", "true", "try", "use", "var", "when"],
    builtins: ["println", "prn", "str", "count", "first", "rest", "cons", "conj", "assoc", "dissoc", "get", "keys", "vals", "map", "filter", "reduce", "apply", "partial", "comp", "identity", "nil?", "empty?", "seq", "vec", "hash-map", "set"],
  },
  powershell: {
    reserved: ["begin", "break", "catch", "class", "continue", "data", "define", "do", "dynamicparam", "else", "elseif", "end", "enum", "exit", "filter", "finally", "for", "foreach", "from", "function", "if", "in", "inlinescript", "parallel", "param", "process", "return", "sequence", "switch", "throw", "trap", "try", "until", "using", "var", "while", "workflow"],
    builtins: ["Write-Host", "Write-Output", "Get-ChildItem", "Set-Location", "Get-Content", "Set-Content", "Test-Path", "Join-Path", "New-Item", "Remove-Item", "Copy-Item", "Move-Item"],
  },
  solidity: {
    reserved: ["abstract", "anonymous", "as", "assembly", "break", "calldata", "catch", "constant", "constructor", "continue", "contract", "delete", "do", "else", "emit", "enum", "error", "event", "external", "fallback", "false", "for", "function", "if", "immutable", "import", "indexed", "interface", "internal", "is", "library", "mapping", "memory", "modifier", "mutable", "new", "override", "payable", "pragma", "private", "public", "pure", "receive", "require", "return", "returns", "revert", "storage", "struct", "true", "try", "type", "unchecked", "using", "view", "virtual", "while"],
    builtins: ["require", "revert", "assert", "keccak256", "sha256", "ripemd160", "ecrecover", "addmod", "mulmod", "address", "uint256", "uint", "int256", "bool", "string", "bytes32", "bytes", "msg", "block", "tx", "abi"],
  },
  bash: {
    reserved: ["case", "coproc", "do", "done", "elif", "else", "esac", "fi", "for", "function", "if", "in", "select", "then", "time", "until", "while"],
    builtins: ["echo", "printf", "read", "local", "export", "return", "exit", "set", "shift", "source", "alias", "unalias", "bg", "fg", "jobs", "kill", "wait", "test", "true", "false", "cd", "pwd", "declare", "typeset", "readonly", "unset", "eval", "exec", "trap", "umask", "getopts"],
  },
  html: { reserved: [], builtins: [] },
  css: { reserved: ["important", "media", "supports", "keyframes", "font-face", "import", "charset", "namespace", "page", "layer", "container", "property"], builtins: [] },
  tailwind: { reserved: ["important", "media", "supports", "keyframes", "font-face", "import", "charset", "namespace", "page", "layer", "container", "property"], builtins: [] },
  json: { reserved: [], builtins: [] },
  yaml: { reserved: [], builtins: [] },
  markdown: { reserved: [], builtins: [] },
  dockerfile: { reserved: ["FROM", "RUN", "CMD", "COPY", "ADD", "ENTRYPOINT", "ENV", "ARG", "WORKDIR", "EXPOSE", "USER", "VOLUME", "LABEL", "HEALTHCHECK", "SHELL", "STOPSIGNAL", "ONBUILD"], builtins: [] },
  prisma: { reserved: ["model", "enum", "type", "datasource", "generator", "relation", "map", "id", "default", "unique", "index"], builtins: [] },
};

// languageSyntaxForId returns reserved/builtins for one registry id;
// unknown ids get empty sets (callers decide whether to check at all).
export function languageSyntaxForId(id: string): LanguageSyntax {
  return languageSyntax[id] ?? { reserved: [], builtins: [] };
}

// Frameworks that share their language server: shown under their
// language category in Settings, detected by marker files. Picking the
// language entry above is what starts the server.
export interface FrameworkInfo { label: string; category: string; detect: string[]; note: string }
export const frameworkCatalog: FrameworkInfo[] = [
  { label: "Next.js", category: "TypeScript / JavaScript", detect: ["next.config.js", "next.config.ts", "next.config.mjs"], note: "TypeScript server" },
  { label: "Nuxt", category: "TypeScript / JavaScript", detect: ["nuxt.config.ts", "nuxt.config.js"], note: "Vue server" },
  { label: "Django / Flask / FastAPI", category: "Python", detect: ["manage.py", "wsgi.py", "asgi.py"], note: "basedpyright" },
  { label: "Spring", category: "Java", detect: ["pom.xml", "build.gradle"], note: "JDT LS (external)" },
  { label: "Laravel", category: "PHP", detect: ["artisan", "composer.json"], note: "Phpactor (external)" },
  { label: "Rails", category: "Ruby", detect: ["Gemfile", "config.ru"], note: "Ruby LSP (external)" },
  { label: "ASP.NET / Unity", category: ".NET", detect: [".csproj", "ProjectSettings"], note: "OmniSharp/Roslyn (external)" },
  { label: "Flutter", category: "Dart", detect: ["pubspec.yaml"], note: "Dart analysis server (external)" },
  { label: "Phoenix", category: "Elixir", detect: ["mix.exs"], note: "ElixirLS (external)" },
  { label: "Unreal Engine", category: "C / C++", detect: [".uproject", "compile_commands.json"], note: "clangd + generated compile database; engine headers outside container" },
  { label: "Qt", category: "C / C++", detect: ["CMakeLists.txt", ".pro"], note: "clangd" },
  { label: "Godot", category: "GDScript", detect: ["project.godot"], note: "Godot editor LSP/DAP" },
];

// languageGroups is the hierarchy for Settings: category -> entries,
// plain language first, frameworks after.
export function languageGroups(): { category: string; entries: LanguageSupport[]; frameworks: FrameworkInfo[] }[] {
  const groups = new Map<string, LanguageSupport[]>();
  for (const language of languages) {
    const list = groups.get(language.category) ?? [];
    list.push(language);
    groups.set(language.category, list);
  }
  return [...groups.entries()].map(([category, entries]) => ({
    category,
    entries: [...entries].sort((a, b) =>
      Number(Boolean(a.framework)) - Number(Boolean(b.framework))
      || a.label.localeCompare(b.label)),
    frameworks: frameworkCatalog.filter((framework) => framework.category === category),
  }));
}

// LanguagePreviewOption is one compact Settings preview choice. Value
// distinguishes registry entries from frameworks sharing a server.
export interface LanguagePreviewOption {
  value: string;
  label: string;
  languageId: string;
  exampleKind: "language" | "framework";
  exampleKey: string;
  detail: string;
  title: string;
}

// languagePreviewGroups builds grouped dropdown options, marking the
// open/detected entries and avoiding duplicate framework names.
export function languagePreviewGroups(
  projectPaths: string[] = [], currentLanguageId = "",
): { category: string; options: LanguagePreviewOption[] }[] {
  return languageGroups().map((group) => {
    const options: LanguagePreviewOption[] = group.entries.map((language) => {
      const name = language.framework
        ? `↳ ${language.framework}${language.label.startsWith(language.framework) ? "" : ` (${language.label})`}`
        : language.label;
      const suffix = language.id === currentLanguageId
        ? " · open file"
        : languageDetected(language, projectPaths) ? " · detected" : "";
      return {
        value: `language:${language.id}`,
        label: `${name}${suffix}`,
        languageId: language.id,
        exampleKind: "language",
        exampleKey: language.id,
        detail: `${language.status} · ${language.server} · ${language.licence}${suffix}`,
        title: `${language.needs} DAP: ${language.dap}.`,
      };
    });
    for (const framework of group.frameworks) {
      if (group.entries.some((language) => language.framework === framework.label)) continue;
      const detected = framework.detect.some((marker) =>
        projectPaths.some((entry) => entry.split("/").pop() === marker || entry.endsWith(marker)));
      const suffix = detected ? " · detected" : "";
      options.push({
        value: `framework:${framework.label}`,
        label: `↳ ${framework.label}${suffix}`,
        languageId: framework.label === "Nuxt" ? "vue" : group.entries[0]?.id ?? "typescript",
        exampleKind: "framework",
        exampleKey: framework.label,
        detail: `${framework.note}${suffix}`,
        title: framework.note,
      });
    }
    return { category: group.category, options };
  });
}

// languageForPath names the registry entry for one file, null when the
// extension is unknown. .h counts as C++ (clangd decides per database).
export function languageForPath(
  filePath: string, projectPaths: string[] = [],
): LanguageSupport | null {
  const lower = filePath.toLowerCase();
  const base = lower.split("/").pop() ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return languages.find((language) => language.id === "dockerfile") ?? null;
  }
  const angularProject = projectPaths.some((entry) => entry.split("/").pop() === "angular.json");
  if (angularProject && /\.(ts|html?)$/.test(lower)) {
    // Component and template share one ngserver session, so rename,
    // references, diagnostics, and completion see both sides.
    return languages.find((language) => language.id === "angular") ?? null;
  }
  if (/\.html?$/.test(lower)) {
    return languages.find((language) => language.id === "html") ?? null;
  }
  // Plain language before framework sharing an extension (.css before
  // Tailwind, .cpp before any framework entry).
  const ordered = [...languages].sort((a, b) =>
    Number(Boolean(a.framework)) - Number(Boolean(b.framework)));
  return ordered.find((language) =>
    language.extensions.some((extension) => lower.endsWith(extension))) ?? null;
}


// languageSyntaxForPath resolves a file through the registry and
// returns its syntax table entry, or null when the extension is
// unknown. Data/doc entries return empty sets.
export function languageSyntaxForPath(
  filePath: string, projectPaths: string[] = [],
): { language: LanguageSupport; syntax: LanguageSyntax } | null {
  const language = languageForPath(filePath, projectPaths);
  if (!language) return null;
  return { language, syntax: languageSyntaxForId(language.id) };
}

// languageDetected says whether project marker files include one of a
// language's detect files (basename match, any folder).
export function languageDetected(language: LanguageSupport, projectPaths: string[]): boolean {
  const names = new Set(projectPaths.map((entry) => entry.split("/").pop() ?? ""));
  return language.detect.some((marker) => names.has(marker));
}

// detectedProjectLanguage names the project-level default from marker
// files, most specific framework first. Settings shows it as the
// auto-detect default instead of a plain extension guess.
export function detectedProjectLanguage(projectPaths: string[]): LanguageSupport | null {
  const names = new Set(projectPaths.map((entry) => entry.split("/").pop() ?? ""));
  const markers: [string, string][] = [
    ["angular.json", "angular"],
    ["svelte.config.js", "svelte"], ["svelte.config.ts", "svelte"],
    ["astro.config.mjs", "astro"], ["astro.config.ts", "astro"], ["astro.config.js", "astro"],
    ["project.godot", "gdscript"],
    ["go.mod", "go"], ["Cargo.toml", "rust"],
    ["pyproject.toml", "python"], ["requirements.txt", "python"],
    ["composer.json", "php"], ["Gemfile", "ruby"], ["pubspec.yaml", "dart"],
    ["Package.swift", "swift"], ["mix.exs", "elixir"],
  ];
  for (const [marker, id] of markers) {
    if (names.has(marker)) return languages.find((language) => language.id === id) ?? null;
  }
  if ([...names].some((name) => name.endsWith(".csproj") || name.endsWith(".sln"))) {
    return languages.find((language) => language.id === "csharp") ?? null;
  }
  if (names.has("tsconfig.json")) {
    return languages.find((language) => language.id === "typescript") ?? null;
  }
  return null;
}

export const noLanguageId = "none";

// languageById finds one registry entry by manual-pick id.
export function languageById(id: unknown): LanguageSupport | null {
  return languages.find((language) => language.id === id) ?? null;
}

// Per-project manual choices. project is the fallback/default language;
// files maps one project-relative path to a language id or "none".
export interface ProjectLanguageChoice {
  project: string;
  files: Record<string, string>;
}
export interface LanguageSettings {
  autoDetect: boolean;
  projects: Record<string, ProjectLanguageChoice>;
}
export const defaultLanguageSettings: LanguageSettings = { autoDetect: true, projects: {} };

function cleanChoice(value: unknown): string {
  return value === noLanguageId || languageById(value) ? String(value) : "";
}

// sanitizeLanguageSettings drops unknown languages/projects from saved
// settings instead of trusting localStorage shape.
export function sanitizeLanguageSettings(value: unknown): LanguageSettings {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const projects: Record<string, ProjectLanguageChoice> = {};
  const rawProjects = raw.projects && typeof raw.projects === "object"
    ? raw.projects as Record<string, unknown> : {};
  for (const [project, entry] of Object.entries(rawProjects).slice(0, 100)) {
    if (!project || !entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const files: Record<string, string> = {};
    const rawFiles = item.files && typeof item.files === "object"
      ? item.files as Record<string, unknown> : {};
    for (const [file, choice] of Object.entries(rawFiles).slice(0, 500)) {
      const cleaned = cleanChoice(choice);
      if (file && !file.startsWith("/") && !file.split("/").includes("..") && cleaned) {
        files[file] = cleaned;
      }
    }
    const projectChoice = cleanChoice(item.project);
    if (projectChoice || Object.keys(files).length) {
      projects[project] = { project: projectChoice, files };
    }
  }
  return { autoDetect: raw.autoDetect !== false, projects };
}

export interface ResolvedLanguage {
  language: LanguageSupport | null;
  source: "file" | "project" | "auto" | "none";
  detected: LanguageSupport | null;
}

// resolveLanguage applies choices in order: file override wins; with
// auto-detect on, extension detection wins over the project default
// (mixed projects stay correct) and the project pick fills unknown
// extensions; with auto-detect off, the project pick is forced.
export function resolveLanguage(
  settings: LanguageSettings,
  project: string,
  filePath: string,
  projectPaths: string[] = [],
): ResolvedLanguage {
  const detected = filePath ? languageForPath(filePath, projectPaths) : null;
  const choice = project ? settings.projects[project] : undefined;
  const fileChoice = choice?.files[filePath] ?? "";
  if (fileChoice) {
    return {
      language: fileChoice === noLanguageId ? null : languageById(fileChoice),
      source: "file", detected,
    };
  }
  if (settings.autoDetect && detected) return { language: detected, source: "auto", detected };
  if (choice?.project) {
    return {
      language: choice.project === noLanguageId ? null : languageById(choice.project),
      source: "project", detected,
    };
  }
  return { language: null, source: "none", detected };
}

// withProjectLanguage / withFileLanguage return updated settings for
// the panel; empty choice clears that level.
export function withProjectLanguage(
  settings: LanguageSettings, project: string, choice: string,
): LanguageSettings {
  if (!project) return settings;
  const projects = { ...settings.projects };
  const current = projects[project] ?? { project: "", files: {} };
  const next = { project: cleanChoice(choice), files: { ...current.files } };
  if (next.project || Object.keys(next.files).length) projects[project] = next;
  else delete projects[project];
  return { ...settings, projects };
}
export function withFileLanguage(
  settings: LanguageSettings, project: string, filePath: string, choice: string,
): LanguageSettings {
  if (!project || !filePath) return settings;
  const projects = { ...settings.projects };
  const current = projects[project] ?? { project: "", files: {} };
  const files = { ...current.files };
  const cleaned = cleanChoice(choice);
  if (cleaned) files[filePath] = cleaned;
  else delete files[filePath];
  const next = { project: current.project, files };
  if (next.project || Object.keys(files).length) projects[project] = next;
  else delete projects[project];
  return { ...settings, projects };
}
