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
    id: "angular", label: "Angular templates",
    category: "TypeScript / JavaScript", framework: "Angular",
    extensions: [".html"], languageId: "html",
    serverKind: "angular", server: "@angular/language-server (ngserver)",
    licence: "MIT", detect: ["angular.json"],
    needs: "Angular project with dependencies installed; server major must match @angular/core", dap: "js-debug (planned)", status: "bundled",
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
  if (/\.html?$/.test(lower)) {
    const angular = projectPaths.some((entry) => entry.split("/").pop() === "angular.json");
    return languages.find((language) => language.id === (angular ? "angular" : "html")) ?? null;
  }
  // Plain language before framework sharing an extension (.css before
  // Tailwind, .cpp before any framework entry).
  const ordered = [...languages].sort((a, b) =>
    Number(Boolean(a.framework)) - Number(Boolean(b.framework)));
  return ordered.find((language) =>
    language.extensions.some((extension) => lower.endsWith(extension))) ?? null;
}

// languageDetected says whether project marker files include one of a
// language's detect files (basename match, any folder).
export function languageDetected(language: LanguageSupport, projectPaths: string[]): boolean {
  const names = new Set(projectPaths.map((entry) => entry.split("/").pop() ?? ""));
  return language.detect.some((marker) => names.has(marker));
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
