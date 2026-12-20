# Codecelot

A code editor with a graph view of your code.
Each block of code is a box. Boxes show what goes in and what comes out.
Each box also holds its description, tests, rules, and speed numbers.
AI help is optional. You can write everything by hand.

Runs on your computer. Your projects live in one workspace folder.

<img width="1920" height="956" alt="image" src="https://github.com/user-attachments/assets/f8b82ae6-4a60-444f-8c61-94c84e070a6f" />
<img width="1920" height="956" alt="image" src="https://github.com/user-attachments/assets/36f4ab03-cbe7-4439-bc58-7eb2a99668a4" />
<img width="1920" height="956" alt="image" src="https://github.com/user-attachments/assets/47258d8c-45f8-4742-b636-d12272796a64" />


## Status

Early. This repo has:

- a workspace folder holding your projects, one folder per project
- Project menu: new project, open project, Settings
- a graph of the open file's code blocks, with wires for calls
- a Project tree; the tree root is the project folder
- an editor for the whole file, or one block at a time, with syntax
  colours, find and replace, line tools, and remappable shortcuts
  (Settings). Linting applies on save: tabs by default, imports first.
  Nothing is rewritten while you type unless you opt in. Project
  configs are read, never rewritten: Settings ▸ Linting lists the
  EditorConfig, tsconfig, VS Code, ESLint, Prettier, Biome/Stylelint,
  and Vite configs a project has (agent instruction files live in the Skills
  tab), shows where each editor
  rule came from, and applies EditorConfig/tsconfig basics (indent,
  line endings, trim, final newline) on save. With the agent
  container running, language servers (TypeScript, JavaScript, Vue)
  add diagnostics in the editor, on graph blocks, and across the
  project (Project chip in the editor strip), code completion
  (Ctrl+Space, or type a dot), hover, go to definition (F12), peek
  definition (Ctrl-hover a called function, Ctrl-click to preview it
  sandwiched under the call line; Jump in the preview opens it),
  rename (F2), references (Shift+F12), and code actions (Alt+Enter).
  Rename and
  code-action edits land unsaved, other files as drafts. The tools
  button (Shift+Alt+F) runs the project's own Prettier, Biome, or
  Stylelint in the agent container, only when clicked; results stay
  unsaved. tsconfig `extends` chains and Vite aliases (read, never
  run) feed import wires.
  Diagnostics refresh only after typing pauses (or on save, in
  Settings ▸ Linting), and completion waits a short pause too;
  project servers and TypeScript win over the bundled ones, and
  Settings ▸ Linting says which server is running or why not
- visual groups, classes you can open, and export/import between files
  from the Project panel: file badges count imports and exports, and
  angular wires in the tree connect each importing file to its source
  file (TypeScript and Vue files included, tsconfig aliases followed;
  wires hide when the panel is slim, badges stay)
- pop-out windows for the graph, editor, and side panel, kept in sync.
  Unsaved drafts and chat history are kept in this browser
- block descriptions and ports, saved in `.codecelot/project.json`
  inside the project
- side panel on the right, or the left if you prefer (Settings)
- Run graph (Debugger panel): boxes show latest input, output or
  error, and time. Step runs one block at a time so you can watch
  values land; Reset starts stepping over.
  Errors point at the exact line in the editor. Saving checks simple
  type mistakes, like giving a true/false value a piece of text
- unit tests in the matching test file beside the source
  (`PostCard.vue` -> `PostCard.test.ts` with the suite's `expect`
  assertions; Codecelot spec cards in `.test.js`), never inside the
  component unless the project already uses in-source Vitest tests,
  plus the project's native test suite (Vitest, Jest, pytest,
  go test, cargo test, or a custom command) detected from its
  files, chosen in the same panel, run in the agent container
- rules per block and for the whole project, labelled by how they
  were checked: static, runtime, generated cases (with shrunk
  counterexamples, saved on the rule and replayed first), bounded
  exhaustive over a small domain, proof checked (code subset) when
  Z3 proves a translated simple pure JS/TS/Vue body, or proof
  checked (model) when Z3 proves the stated result model — plus a
  drift guard comparing the model with the actual block, so a stale
  model fails loudly. Rules can be scoped to one language
  (JavaScript/TypeScript/Vue/Python/Go/Rust); promises a language
  cannot express, like uint in JavaScript, are flagged instead of
  checked.
  Contract rules state preconditions, postconditions, and
  invariants over number, text, list, object, and operation-sequence
  domains, with one-click templates (range, conservation,
  idempotence, sorted, no duplicates, never deletes, and more);
  generated cases are never called a proof. Pure TypeScript/Vue
  functions run for contract rules in the agent container; blocks
  using imports or side effects report not checked, with the reason
- performance from runs: call counts, self time, graph heat view, budgets, baseline regressions, heap delta where measurable;
  network response times per route (average, p95, max, error rate)
- Debugger: run a graph chain (one selected block, or Shift-click
  connected blocks to add steps), watch inputs and outputs per step,
  use guessed mocks or captured real inputs, and see network errors
  for the open file or selected chain from the running app.
  Breakpoints (click a gutter line number or a block dot; optional
  condition or logpoint message) pause between blocks with Continue /
  Step / Stop — a line breakpoint pauses before its containing block
  runs and points at the line, since a running function cannot freeze
  mid-line. Watch pins and an evaluate box use safe read-only
  expressions, every block records a plain-data snapshot you can scrub
  without re-running, the call path lights numbered boxes and wires,
  and Pause on error holds the error snapshot
- Build: install dependencies in the agent container
- Run: start a package or manual command in the agent container, or
  copy the host command for compose/Dockerfile projects
- Performance Monitor: agent preview embedded or in a separate
  window, host-app localhost health/latency, and the full network
  request list (click a request to inspect it, click again to close)
- a Console panel with output from runs, tests, rules, and Debugger,
  plus a real terminal: interactive bash sessions (prompt, colours,
  Ctrl-C, arrow-key history, resize, several sessions) on a PTY in
  the agent container, starting in the project folder
- History panel: timeline snapshots of the open file (automatic on
  edit pauses, save, and around agent writes; diff or restore any of
  them) and Git (branch, stage, ignore untracked files, discard,
  commit, push, pull, log, diff). No credentials are stored; commit
  hooks are not run. Editor undo (Ctrl+Z) and redo are kept across
  save and reload. The bottom status bar shows the branch (switch
  there; long names shorten), sync and changed-file counts, and
  language errors and warnings
- Chat with your agent: direct model APIs (Google AI Studio,
  OpenRouter, Groq, Meta, local Ollama, or any OpenAI-compatible
  address). The agent uses the same tools you do: read files and
  blocks, run tests, rules, and graph chains, edit files, and run the
  project. Settings ▸ Agent sets what it may do without asking
  (allow, ask, or deny per kind of tool); a checkpoint is saved before
  every write or command, proposals show a diff for you to accept or
  reject, and secret files like `.env` are always refused
- optional auto-fix for errors, off by default
- project ESLint diagnostics in the editor and on the graph (the
  project's own ESLint and config, run in the agent container), with
  a Fix with ESLint button and opt-in fix on save
- Skills tab: three bundled skills (`CODECELOT.md` for working in
  the editor, `RULE.md` for clean, safe, fast code and effective
  rules, `TDD.md` for agreeing minimum specs/limits and writing
  tests and rules first; always listed, on by default, load as-is)
  plus every agent instruction file (`SKILLS.md`, `AGENTS.md`,
  `CLAUDE.md`, Cursor rules, Copilot instructions, `skills/*.md`) in
  one place — view, edit, add, Load all skills, or switch each one
- optional agent container with the OpenCode harness: it edits inside
  its container after a checkpoint you can restore; the terminal
  shell also lives only in that container (no host, no Docker socket)
- a small server, and a Docker setup that shares only the workspace folder
- a small example project in `examples/todo-crud`

Not here yet: other harnesses (Claude Code, Codex), language servers
beyond TypeScript/JavaScript/Vue.

## Install and run

Docker must already be installed and running. Codecelot does not carry
its own Docker; [docs/install-update.md](docs/install-update.md) explains
why, and what a portable version would take.

```sh
./install.sh
```

Open http://localhost:8080

`install.sh` checks Docker, clones Codecelot if you run it with
`--dir PATH` outside a checkout, checks the repo for a newer version,
then builds and starts. If an update is available it asks first; it only
fast-forwards a clean checkout, so uncommitted changes are never
overwritten. `./update.sh` runs the same check on demand and restarts
after updating. Options: `./install.sh --help` (port, workspace folder,
agent container, `--yes`, `--no-update-check`).

Or run Compose by hand:

```sh
docker compose up --build
```

If port 8080 is already used by another program, pick another port:

```sh
CODECELOT_PORT=18080 docker compose up --build
```

Then open http://localhost:18080

Projects live in `./workspace`. Only that folder is shared with the
container. Nothing else on your computer is visible inside it.
Creating or editing a file in Codecelot changes the same file in that
folder.

Use your own workspace folder:

```sh
CODECELOT_WORKSPACE=/path/to/your/workspace docker compose up --build
```

Files made in the container belong to user 1000 by default. If that is
not you, set your ids first. Run `id -u` and `id -g` to find them:

```sh
CODECELOT_UID=$(id -u) CODECELOT_GID=$(id -g) docker compose up --build
```

Try the example: copy `examples/todo-crud` into your workspace folder,
then pick it in the project picker.

## Add an agent (optional)

1. Open Settings ▸ Providers.
2. Add a cloud provider (Google AI Studio, OpenRouter, Groq, Meta, or
   Custom cloud) or a local one (Ollama, llama.cpp, LM Studio). Add more
   than one to compare models.
3. Paste the API key once, or name an environment variable that holds it.
   Local providers need no key.
4. Test connection, then Save providers.
5. Open Settings ▸ Agent. Pick Direct API, a saved provider, and a model.
   Light, Standard, and Heavy jobs can each use a different provider/model.
   If a model is rate-limited or busy, Codecelot falls back to the next
   smaller tier and the answer says which model answered. Settings ▸
   Agent shows today's token use and any models cooling down. The same
   tab sets quotas (requests, tokens, or estimated cost, daily or
   monthly): automatic tasks pause at the limit, manual turns ask first,
   and fallback skips a model that would break a budget.
6. Open Chat with your agent and ask. On normal turns the agent can call
   tools itself: inspect files, blocks, tests, rules, errors, and
   performance, run checks, edit files, and run the project. Replies
   stream in as they are written, tool calls show as one collapsed
   group and light the graph, and Stop ends a turn while keeping what
   already arrived. Writes need the
   agent container (below) for their checkpoint; without it the agent
   can still read and propose changes. Draft turns use structured
   output instead (some providers refuse tools and structured output
   in one request).
   Most providers use API style "Chat completions"; pick "Responses"
   only when a provider asks for the newer OpenAI style. Muse Spark is
   reached through the agent container below, not as a direct provider.

Keys are stored outside the workspace, in a Docker volume named
`codecelot-config`. They are never put in a project and never shown again.

## Add the agent container (optional)

```sh
docker compose --profile agent up --build
docker compose exec agent opencode auth login
```

Then open Settings ▸ Agent, set Route to Harness (OpenCode), and pick a
harness model (default
`opencode/muse-ember-1.1-free`, a free model). Muse Spark 1.3
(`opencode/muse-spark-1.3`) is billed from your OpenCode balance or
needs a Go subscription; with an empty balance it refuses. Free models
end in `-free`. Check your login and models with
`docker compose exec agent opencode auth list` and
`docker compose exec agent opencode models opencode`.
The harness agent also gets Codecelot's tools over MCP, so it can
inspect, check, edit, and run the same way the direct route does,
under the same permission settings. The agent container sees only the workspace folder. It cannot see your
home folder, SSH keys, or Docker. A checkpoint is saved before each
harness turn, terminal command, and terminal session; restore it
from the Chat panel.
Harness logins live in a Docker volume named `agent-home`.
Free tiers may train on what you send; use throwaway code there.
A local provider can reach a model server on your computer
(`host.docker.internal`); other providers cannot reach your home network.

## Teach your agent (optional)

A project can carry instructions for agents: `SKILLS.md`, `AGENTS.md`,
`CLAUDE.md`, `.cursor/rules/*.md`, `.github/muse-instructions.md`,
and any `skills/*.md` files. The **Skills** tab lists them all: view,
edit, add new ones from the Add skill button, and switch which ones
load with chat — Load all skills flips every switch, and a skill that
is on is loaded (direct chat adds the enabled skills to the system
prompt, capped at 32 KiB; harness chat is told to read exactly the
enabled written files). Three bundled skills are always listed with a bundled badge and
enabled by default, loading directly with no project file needed:
`CODECELOT.md` explains Codecelot itself, `RULE.md` teaches
clean, safe, fast code and checkable rules, and `TDD.md` teaches
agreeing minimum specs (tests) and limits (rules) before coding,
then writing both first. To customize one, Write a copy creates an editable file
beside its bundled entry and loads the copy instead — only one
version of each ever loads. The wand button asks your
agent to improve a written skill; it proposes a change in chat and
nothing is written until you accept it.

## Run without Docker

Needs Go installed.

```sh
npm install
npm run build
cd server && go run .
```

Open http://localhost:8080

By default it uses the `workspace` folder in this repo. To use your own:

```sh
CODECELOT_WORKSPACE_ROOT=/path/to/your/workspace go run .
```

## Run the screen only

```sh
npm install
npm run dev
```

Open the address it prints. Without the server it cannot open projects;
it says so on screen.

## Check your work

```sh
npm run build              # check and build the screen
cd server && go test ./... # check the folder safety rules
```

## More detail

See [docs/architecture.md](docs/architecture.md) and
[docs/install-update.md](docs/install-update.md).

## License

Copyright (C) 2026 the developurror.

AGPL version 3 or later, copyleft. If you host a changed version, you must
share your source code too. See [LICENSE](LICENSE).

Icons: Font Awesome Free (solid), by Fonticons, Inc. — CC BY 4.0 for the
icons, SIL OFL 1.1 for the font.
