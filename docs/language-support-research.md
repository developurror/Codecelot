# Language support research

Research date: 2026-12-20.

First draft built the same day: language registry (`src/languages.ts`,
grouped preview dropdown in Settings ▸ Language support), C++/GDScript highlighting, Angular
ngserver routing (project copy wins; bundled 22.3.4 only on @angular/core
major match, otherwise a plain install message), clangd in the agent
image with compile-database detection, and GDScript over TCP to a
running Godot (host.docker.internal:6005, honest unreachable state).
Verified: ngserver template diagnostics/completion against a minimal
Angular 22 project, fake-Godot TCP session, routing/version tests.

Update 2026-12-24 (P2-9 Angular): `angular.json` makes Angular the
detected project default; component `.ts` and template `.html` both
resolve to Angular in Settings. Behind that, two sessions run:
ngserver for templates (diagnostics, template completion, rename
into the component) and the TypeScript server with the
`@angular/language-service` plugin for component code (`this.`
completion, hover, rename into the template). ngserver only reads
its own Angular major, so the agent image bundles majors 17-22 side
by side and picks the one matching the project's `@angular/core`;
newer majors install from Build ▸ Framework / language CLIs
("Angular language server"). Verified against a minimal Angular
20.1 project: template error diagnostics, template completion,
`this.` completion, and rename covering component + template.
Rename in the editor previews every file/line before applying.
Not yet: TextMate/tree-sitter grammars, Vue tsserver bridge, React
graph polish, Unreal database/host decision, DAP.

Update (same day): Settings ▸ Language support is now a hierarchy — language
category, frameworks as subcategories — with auto-detect by file type,
a manual project pick, a manual open-file pick (file wins; auto beats
project so mixed projects stay correct; project fills unknown
extensions; auto off forces the project pick), persisted per project.
Clicking any language/framework row shows a syntax-highlighted code
preview. Bundled in the agent image: TypeScript/JavaScript, React,
Vue, Angular, Svelte, Astro, HTML, CSS, Tailwind, JSON, YAML,
Markdown, Dockerfile, Bash, Prisma, C/C++ (clangd), Python
(basedpyright), Go (gopls), Rust (rust-analyzer). GDScript connects to
Godot. Reliable open servers not bundled (toolchain size or version
matching) are selectable as "external" and run only when their fixed
command is installed in the container, otherwise named plainly: Java
(JDT LS, EPL-2.0), Kotlin, C#/F# (OmniSharp/FsAutoComplete, MIT), PHP
(Phpactor, MIT; Intelephense excluded for proprietary terms), Ruby
(Ruby LSP, MIT), Swift (SourceKit-LSP), Dart/Flutter, Elixir/Phoenix
(ElixirLS), Erlang, Haskell (HLS), Scala (Metals), OCaml, Lua, Zig
(ZLS), Julia, R, Perl, Clojure, PowerShell, Solidity. Frameworks
sharing a language server (Next.js, Nuxt, Django/Flask/FastAPI,
Spring, Laravel, Rails, ASP.NET/Unity, Flutter, Phoenix, Unreal, Qt,
Godot) are listed under their language with marker detection. DAP
adapters are named per language in the registry (js-debug, debugpy,
Delve, CodeLLDB, Godot 6006, …) but not wired yet — planned, not
claimed.

## Short answer

Codecelot should **not** try to run VS Code extensions as extensions. It should speak the open protocols those extensions use:

- **LSP** (Language Server Protocol): editor asks a separate program for completion, diagnostics, hover, definition, references, rename, and code actions.
- **DAP** (Debug Adapter Protocol): editor asks a separate program to run and debug code.
- **TextMate grammars**: files describing syntax colours.
- **Tree-sitter grammars**: parsers that understand code structure, useful for highlighting, folding, and graph extraction.

That gives most VS Code language quality without copying VS Code's extension host or using Microsoft's Marketplace outside its licence.

## What is it?

### How VS Code language support is made

A VS Code language extension is usually three pieces:

1. Declarative files: language names, file extensions, comments, brackets, snippets, TextMate grammar.
2. Extension code running inside VS Code, using the `vscode` API.
3. Often a separate language server or debug adapter speaking LSP or DAP.

Only piece 3 is naturally portable. Piece 1 is portable when its licence allows reuse. Piece 2 needs a VS Code-compatible extension host.

### Why not just install VS Code extensions?

- Microsoft's Marketplace terms do not license Microsoft/affiliate extensions for use outside the Visual Studio family. Open VSX exists as the vendor-neutral registry for editors implementing the VS Code extension API [1].
- Some Microsoft extensions are proprietary or restricted even when the underlying protocol is open; the C/C++ debugger is the classic example.
- Running arbitrary extensions means implementing a large API, extension host isolation, activation events, commands, views, webviews, settings, and security review. That is a second editor platform, not a language feature.
- Extensions run with broad permissions. Codecelot's boundary is workspace-only inside a container; arbitrary extension code would weaken that story.

### What is allowed?

- LSP and DAP specifications: documentation Creative Commons Attribution, code MIT [2].
- Open-source servers under MIT/Apache licences, with notices kept.
- Open VSX packages only when the individual package licence allows it; Open VSX being open does not make every package open [1].
- Project-installed tools already in the user's project, run in the agent container.
- User-installed external servers such as Godot's built-in LSP/DAP, connected explicitly.

Never bundle or download from Microsoft Marketplace for Codecelot. Never present a restricted Microsoft server/debugger as available.

## Current Codecelot state

Already built:

- `typescript-language-server@6.1.0` in agent container, Apache-2.0/MIT parts.
- `@vue/language-server@2.2.10` standalone mode, MIT.
- Project copies/types preferred, bundled fallback.
- Diagnostics, completion, hover, definition, references, rename, code actions, peek definition.
- ESLint, Prettier, Biome, Stylelint from project installs.
- tsconfig/Vite aliases, EditorConfig, project configs.

Known gap: Vue 3.x hybrid mode needs a tsserver bridge (`tsserver/request` forwarding). Current pin avoids it. Angular needs similar multi-server care.

## Target languages

| Target | Server | Licence | Install in container | Main blocker |
|---|---|---|---|---|
| Vue | `@vue/language-server` + TypeScript | MIT [3] | npm, already done; upgrade needs hybrid bridge | tsserver forwarding |
| React | `typescript-language-server` + project TypeScript/React types | Apache-2.0/MIT [4] | already done | JSX graph/parser polish, not server |
| Angular | `@angular/language-server` (`ngserver`) + TS server + `@angular/language-service` plugin | MIT [5] | npm pinned, project Angular version matched | template files, tsconfig, version matching |
| C++ | `clangd` | Apache-2.0 WITH LLVM-exception [6] | Alpine/LLVM package or pinned binary | `compile_commands.json`, headers/toolchain |
| GDScript | Godot editor built-in LSP | Godot MIT; server is user's Godot | cannot bundle usefully; connect TCP 6005 | Godot must run on host/project |
| Debugging later | DAP adapters per language | varies | per adapter | launch configs, host processes |

### Vue

Keep current server. Phase later: implement tsserver bridge so Vue 3.x and project versions work, then unpin. Test SFC template/script/style, props/emits, auto-imports.

### React

No React-specific language server is needed. TypeScript server handles TSX/JSX, hooks types come from project `@types/react`. Work is Codecelot-side: component/hook graph nodes, JSX highlighting/folding, props/state data blocks, test placement `.test.tsx`.

### Angular

`ngserver` is an LSP server for Angular templates, MIT, binary `ngserver` [5]. It needs:

- project `node_modules` installed, `@angular/core` resolvable;
- matching Angular major version between project and language server;
- `tsconfig.json` / `tsconfig.app.json` discovery;
- HTML template files routed to Angular server, TS files to TypeScript server with Angular plugin where needed;
- inline templates in `.ts` handled without breaking existing TS features.

Plan: detect `angular.json` + `@angular/core`, prefer project `@angular/language-server`, else bundled pinned version only when major matches; otherwise honest unavailable message naming required version. Extensive live test on a real Angular project is the acceptance test.

### C++ and Unreal

Use `clangd`, not Microsoft C/C++ extension. clangd is Apache-2.0 with LLVM exception [6].

Needs `compile_commands.json` for real projects. Unreal does not produce it by default; UnrealBuildTool `GenerateClangDatabase` can, project must be built once for generated headers, and macros such as `UCLASS`/`GENERATED_BODY` need that database [7].

Container reality:

- Generic C++ project inside workspace: clangd in agent container works if headers/libs are in workspace or container.
- Unreal on host: engine headers/toolchain are outside workspace, often Windows/MSVC. Container clangd cannot see them under current boundary.
- Options: user generates database and mounts engine read-only explicitly (boundary change, opt-in), or host-side clangd bridge (new trusted component), or syntax/graph only with honest limits.
- Do not silently widen mounts.

First slice: `.cpp/.hpp/.h` highlighting, clangd diagnostics/completion/definition for workspace-contained projects, `.clangd`/`compile_commands.json` detection, plain missing-database message.

### GDScript and Godot

Godot itself is the server: LSP default port 6005, DAP 6006, Godot instance must be running on the project [8]. Codecelot cannot bundle that experience in the agent container in a useful way; scenes/project context live in Godot editor.

Plan: explicit connect setting host/port, default `127.0.0.1:6005`, status in Language support, reconnect, `.gd` highlighting/graph without server, LSP features when connected. Container networking: host Godot is outside agent container, so connection must go through server/host bridge deliberately, not pretend localhost inside container is user's machine. DAP later on 6006.

Security: LSP/DAP ports are powerful; bind/connect only user-configured local endpoints, never expose publicly, label DAP as code execution control.

## Syntax highlighting: TextMate vs Tree-sitter

### TextMate

Pros: same grammars VS Code uses, JSON files, `vscode-textmate` engine MIT, huge language coverage.
Cons: regex scopes, not real parsing; each grammar licence must be checked individually; Oniguruma regex engine needed.

### Tree-sitter

Pros: real incremental parse tree, good for graph extraction, folding, structural selection; MIT core, grammars separate licences.
Cons: WASM/native grammar per language, larger, queries per language, more integration work.

Recommendation: TextMate first for colour parity across many languages, tree-sitter later only where graph extraction needs structure (C++, GDScript, Angular templates). Keep a licence manifest per grammar; no grammar without clear licence.

## Generic language registry design

One table drives everything, no per-language hacks scattered in UI:

```ts
type LanguageSupport = {
  id: string;              // "angular", "cpp", "gdscript"
  extensions: string[];
  grammar?: string;        // TextMate scope/file, licence recorded
  server?: {
    kind: "stdio" | "tcp";
    command?: string[];    // container command, fixed, never user shell
    projectPackage?: string;
    bundledVersion?: string;
    licence: string;
  };
  detect: string[];        // angular.json, compile_commands.json, project.godot
  unavailableReason: string;
};
```

Rules:

- Fixed commands only; project config never becomes shell.
- Servers run in agent container, workspace-only, except explicit Godot/host bridge.
- Project version wins when compatible; mismatch is named, not hidden.
- Every server/grammar has licence + version in About/Language support.
- Honest states: ready, not installed, version mismatch, needs compile database, needs Godot running, standalone-only.

## Phases

1. **Registry + highlighting**: language table, TextMate engine, C++/GDScript/Angular HTML grammars with licence manifest, Language support grouped preview dropdown.
2. **Angular**: ngserver routing, version match, template diagnostics/completion/definition, real Angular project test.
3. **React polish**: TSX graph components/hooks/props, JSX folding/highlight tests.
4. **Vue bridge**: tsserver forwarding, unpin Volar, project version support.
5. **C++ generic**: clangd in container, compile database detection, workspace-contained test project.
6. **GDScript connect**: host/port settings, status/reconnect, `.gd` graph; DAP design after LSP works.
7. **Unreal**: decide opt-in engine mount vs host bridge with friend's real project; no boundary change without explicit design.
8. **DAP**: one adapter first (Godot or Node), launch config reuse, breakpoints already in Debugger UI.

## Pros and cons

Pros: open protocols, real VS Code-quality servers, licences clean, container boundary kept, each language independently testable.
Cons: no arbitrary extensions, some servers need project installs/version matching, Unreal/Godot host context cannot be fully containerized, grammar licence audit is ongoing work.

## When another way makes sense

- If users demand arbitrary VS Code extensions, that is a fork/Theia-style product decision, not a feature.
- If a language has no LSP server, tree-sitter + project tools is the fallback.
- If host engine context is essential daily, a small host bridge may beat container purity, but only as explicit opt-in with narrow paths/ports.

## Sources

[1] Open VSX vendor-neutral registry and Marketplace restriction: https://blogs.eclipse.org/post/mike-milinkovich/open-vsx-vendor-neutral-home-vs-code-extensions
[2] DAP licence Creative Commons Attribution / MIT: https://raw.githubusercontent.com/mfussenegger/debug-adapter-protocol/master/README.md
[3] Vue language tools MIT: https://github.com/vuejs/language-tools
[4] typescript-language-server licence MIT AND Apache-2.0: https://formulae.brew.sh/formula/typescript-language-server
[5] Angular language server MIT, ngserver: https://mason-registry.dev/registry/list
[6] clangd Apache-2.0 WITH LLVM-exception: https://cygwin.com/packages/summary/clangd-src.html
[7] Unreal clangd database requirements: https://oraios.github.io/serena/03-special-guides/unreal_engine_setup_guide_for_serena.html
[8] Godot LSP 6005 / DAP 6006, running Godot required: https://docs.godotengine.org/en/4.1/tutorials/editor/external_editor.html
