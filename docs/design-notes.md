# Design notes: shelved ideas

## User-first design philosophy

Make the editor work for the user, not against them. When a project
already has a stack/design (test runner, lint config, language
tooling, scripts), Codecelot conforms to it and shows/uses that first;
its own built-in equivalent is fallback, not an imposition. Same for
limits and automation: user picks, per agent where agents differ.

Ideas worth keeping, not built yet. Nothing here is implemented, and
nothing here gets built until Semy says so. Each note says what the
idea is, why it came up, and what to check first when it is unshelved.

## Use existing language, lint, and agent conventions

Shelved 2026-12-16, after the live error-catching tests. Unshelved
2026-12-17 by Semy; slice 1 (detection + EditorConfig/tsconfig basics
+ import/export connections) and slice 2 (LSP language servers for
TypeScript/JavaScript/Vue, completion first) are built. Slice 3
(2026-12-17) runs project ESLint in the agent container (diagnostics,
explicit fix, opt-in fix-on-save) and adds the Skills tab: every
agent markdown file listed, editable, enable/disable per file, agent
improvements by proposal only. Slice 4 (2026-12-18) adds rename,
references, code actions (Alt+Enter; Ctrl+. also zooms the browser),
peek definition (Ctrl-hover/click a called function, sandwiched
preview, explicit Jump), multi-file diagnostics, tsconfig `extends`,
Vite aliases, and explicit project Prettier/Biome/Stylelint runs in
the agent container. Still to come: more language servers.

### What is it?

Language support, linting rules, and the markdown files agents read
(`SKILLS.md` and friends) should be configurable, and should follow
the conventions other code editors and tools already use instead of
Codecelot inventing its own. The editor part of Codecelot is inspired
by VS Code, so VS Code's conventions are the first place to look:
existing lint configs, existing language support, existing settings
files. Do not reinvent the wheel.

### Why did it come up?

The tests that caught real errors also exposed the cost of hand-rolled
rules: Codecelot's own save-time linter moved a Vue file's imports to
the top of the file, outside `<script setup>`, where Vue ignores
them — `useAuth is not defined` even though the import was right
there. A real Vue-aware linter or language server already knows that
rule. Every language has a pile of small rules like that, and other
tools have already encoded them.

### How would it be made?

Three areas, each reading what the project already has:

- **Linting and formatting.** Read the project's own configs —
  ESLint (flat `eslint.config.*` and legacy `.eslintrc*`), Prettier
  (`.prettierrc*`, `prettier` key in `package.json`), `.editorconfig`,
  `tsconfig.json` / `jsconfig.json`, and similar tools the project
  already uses (Biome, Stylelint) — and run the project's own tools,
  in the agent container, instead of reimplementing their rules.
  Diagnostics land in the editor and on the graph like other errors.
  Codecelot's built-in lint rules stay as the fallback for projects
  with no config, and stay editable in Settings.
- **Language support.** Talk to language servers over LSP (the
  Language Server Protocol, the open standard VS Code uses) —
  TypeScript, Vue (Volar), and others as needed — for diagnostics,
  completion, hover, go-to-definition, and rename, instead of
  growing the hand-written parser into a compiler. The parser stays
  for the graph, which language servers do not provide.
- **Agent markdown.** `SKILLS.md` loading already exists. Make the
  set of files configurable and recognise the conventions other
  tools use — `AGENTS.md`, `CLAUDE.md`, `.cursor/rules`,
  `.github/muse-instructions.md` — so a project set up for another
  agent works in Codecelot without duplicating instructions into a
  Codecelot-only format.

Settings follow the same idea: read `.vscode/settings.json` where the
keys map cleanly (tab size, format on save, files to exclude), show
where each effective setting came from, and never rewrite a project's
config files without being asked. VS Code extensions themselves are
not bundled: the official marketplace terms and many extensions are
proprietary, so reuse stops at open standards (LSP, config formats,
settings keys) and openly licensed servers and tools (Open VSX is
the open registry to check first if extension reuse ever comes up).

Everything is configurable per project, with global defaults: which
configs are honoured, which language servers run, which agent files
load and in what order. Running a project's own lint or language
tools means running project code, so they run inside the agent
container boundary, never on the host.

### Why this way and not another?

The alternative is Codecelot growing its own linter, its own language
support, and its own agent-file format. That is more code to maintain,
always behind the real tools, and wrong in small ways that break
working projects (the Vue imports). Projects people open in Codecelot
already carry these configs; honouring them means the tool fits the
project instead of the project fitting the tool.

Pros: correct per-language behaviour for free, less Codecelot code,
projects work as their authors set them up, agent instructions shared
with other tools. Cons: outside tools must be installed and versioned
in the container, their output formats drift, licensing limits what
can be bundled, and running project tooling is a security surface the
container has to hold.

### When would another way make more sense?

Small or brand-new projects with no configs at all: there, Codecelot's
built-in defaults and editable lint rules are the right tool, and
they stay. The Space version cannot run outside tools, so it keeps
the built-in rules only.

### First step when unshelved

Read-only detection before running anything: list which configs a
project has (`.editorconfig`, `tsconfig.json`, ESLint, Prettier,
agent markdown) in Settings, then honour `.editorconfig` and
`tsconfig.json` basics, then one language server (TypeScript or Vue)
behind the existing diagnostics display.

Slice 1 as built (2026-12-17): `GET /api/language` detects configs
read-only (nested included, dependency folders skipped; code configs
and agent markdown are named, not shipped or run). Settings ▸ Language support
lists them grouped, with the effective indent/trim/line-ending/final-
newline rules for the open file and the source of each. Precedence,
weakest first: Codecelot settings, tsconfig `newLine`, VS Code
workspace settings, EditorConfig. A Settings toggle turns honouring
project configs off. tsconfig `paths`/`baseUrl` aliases also resolve
the Project panel's import/export connections, which now cover TS/Vue
files, default and namespace imports, and re-exports.

Slice 2 as built (2026-12-17): language servers in the agent
container (`agent/lsp.mjs`). typescript-language-server for
TypeScript/JavaScript, Volar for Vue; project copies and the
project's TypeScript win when they can run standalone, bundled
servers otherwise. Volar is pinned to 2.2.10 standalone
(hybridMode: false) because 3.x hybrid mode needs a tsserver
bridge that produced no diagnostics or completion in testing; a
project 3.x copy is named in the status note instead of silently
used. Diagnostics land in the editor strip, sandwiched under the
first error line, and as badges on graph blocks; completion
(Ctrl+Space or a dot), hover, and go to definition share the
session. Unavailable states (agent container down, other
languages, secret files) are stated plainly. Next slices: run the
project's own lint/format tools in the agent container (ESLint
first), then load the other agent markdown conventions.
