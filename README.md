# Codecelot

Codecelot is a user-friendly code editor with visual tools that make
programming easy and seamless. Your code is shown as boxes on a graph:
each box is a component — a function, a piece of data, a class, a file,
an API — with wires showing what goes in, what comes out, and what calls
what. Every box also holds its description, its tests, its rules, and
its speed numbers, so the logic stays easy to follow even in code you
did not write.

You can write everything by hand. AI help is optional, and when you use
it, the agent works in the same editor, with the same tools, under
permissions you set.

Codecelot runs on your computer. Your projects live in one workspace
folder, and only that folder is shared with the editor.

<img width="1920" height="956" alt="image" src="https://github.com/user-attachments/assets/81cf62eb-e633-4204-a9b5-bce7ebc6c1f0" />
<img width="1920" height="956" alt="image" src="https://github.com/user-attachments/assets/4ef9f7ad-1ba8-4ab4-ba4a-c3af5c7bde5b" />
<img width="1920" height="956" alt="image" src="https://github.com/user-attachments/assets/9de499a6-aa83-41b1-8909-c5adaade1490" />

## Tools

- **Project** — your files as a tree, with import/export wires between
  files. Draft a new component with the agent, or write it yourself.
- **Editor** — whole file or one block at a time, syntax colours, find
  and replace, remappable shortcuts. Linting applies on save, never
  while you type. Language servers add diagnostics, completion, hover,
  go-to-definition, peek definition, rename, references, and code
  actions. Settings ▸ Language support lists languages with their frameworks
  underneath (TypeScript/JavaScript with React, Vue, Angular, Svelte,
  Astro; Python, Go, Rust, C/C++, HTML/CSS/JSON/YAML and more bundled;
  Java, C#, PHP, Ruby, Swift, Dart and others when their open server is
  installed in the container; GDScript connects to Godot). Auto-detect
  by file type, or pick the language per project or per file; click a
  row for a highlighted code preview.
- **Graph** — boxes and wires at four scope levels: Blocks (open file),
  Components (files/classes), Apps / APIs (runnable groups), and
  Architecture (whole system), picked on the scope bar under the graph
  tools. Double-click a box to drill down, or step one level with the
  magnifying-glass −/+ buttons. Click a block box to edit it,
  Shift-click connected boxes to build a chain, pop any view out into
  its own window. Views can move between centre, left, right, top, and
  bottom, and side views collapse.
- **Unit tests** — test cards per block, kept in the matching test file
  beside the source (`PostCard.vue` → `PostCard.test.ts`), plus your
  project's own native suite (Vitest, Jest, pytest, go test, cargo
  test, or a custom command), detected from its files and run for you.
- **Rules** — promises your code must keep, per block or project-wide,
  each labelled by how it was checked: static, runtime, generated
  cases, bounded exhaustive, or proof checked with Z3. A poorly defined
  rule is flagged, never silently passed.
- **Performance** — call counts, self time, a graph heat view, budgets,
  and baseline regressions from real runs, plus a Monitor for your
  running app: preview, health, and network requests with timings.
- **Debugger** — run a graph chain step by step, watch inputs and
  outputs, pin values to track, set breakpoints and logpoints, scrub
  snapshots, and see the call path light up on the graph.
- **Build** — install your project's dependencies in the agent
  container.
- **Run** — start your project's dev commands and watch their logs.
  Server-rendered and API-only Node servers preview too: the port is
  read from the entry file or the server's own log line, and a bare
  `Cannot GET /` root answers with the API's endpoints as JSON when
  it has one, plain text when it does not.
- **History** — automatic timeline snapshots of the open file (diff or
  restore any of them) and Git: branch, stage, commit, push, pull, log.
  Undo survives save and reload.
- **Skills** — every agent instruction file in one place, plus four
  bundled skills: `CODECELOT.md` (the editor itself), `RULE.md` (clean,
  safe, fast code and checkable rules), `TDD.md` (agree minimum
  specs and limits, write tests and rules first), and `TEACHER.md`
  (teacher mode). Switch each on or off.
- **Chat** — talk to your agent. It can read, check, edit, and run the
  project with the same tools you use; proposals show a diff for you to
  accept or reject, and a checkpoint is saved before every write.
  **Teacher mode** (switch in Chat, or Settings ▸ Agent) makes the
  agent teach while building: small steps simple to complex, you try
  each step first, hints before answers, documentation summarised
  honestly, and practice inside your project. It loads the bundled
  `TEACHER.md` skill only while on (or when you ask to learn), so it
  costs no tokens while off.
- **Console** — output from runs, tests, rules, and the debugger, plus a
  real interactive terminal in the agent container.
- **About** — version, update instructions, and links.
- **Settings ▸ Automation** — everything that acts without an explicit
  click (auto-fix, fallback, completion popup, snapshots, capture,
  rechecks, lint transforms), regrouped in one tab. Each toggle also
  lives in its home Settings tab; both places share the same state.
  Auto-fix, ESLint fix on save, and body capture offer Off / Ask / On:
  Ask is semi-manual, pausing for your decision each time.

## Install

Docker must already be installed and running. Codecelot does not carry
its own Docker; [docs/install-update.md](docs/install-update.md) explains
why, and what a portable version would take.

```sh
./run.sh
```

`run.sh` starts the editor and the agent container, then opens
Codecelot in its own browser window. `./install.sh` is the same start
without the agent container and without opening a browser.

Open http://localhost:18080 (install.sh prints the exact address; if
18080 is taken by another program it picks the next free port)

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

Compose publishes http://localhost:18080 by default. If that port is
already used by another program, pick another port:

```sh
CODECELOT_PORT=18081 docker compose up --build
```

Then open http://localhost:18081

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

## Agent management (optional)

Codecelot works fully without an agent. To add one:

1. Open Settings ▸ Providers. Add a cloud provider (Google AI Studio,
   OpenRouter, Groq, Meta, or Custom cloud) or a local one (Ollama,
   llama.cpp, LM Studio). Paste the API key once, or name an
   environment variable that holds it. Local providers need no key.
   Test connection, then Save providers.
2. Open Settings ▸ Agent. Pick Direct API, a saved provider, and a
   model. Light, Standard, and Heavy jobs can each use a different
   provider/model; if a model is rate-limited or busy, Codecelot waits
   out short limits or falls back to the next smaller tier with the
   same plan and tool history, and the answer says which model
   answered. An interrupted turn offers Continue, which resumes from
   the saved plan and tool results instead of starting over. The same tab shows today's token use, models cooling
   down, and quotas (requests, tokens, or estimated cost, daily or
   monthly) that pause automatic tasks at the limit. A turn also has
   its own token budget: past it, the turn stops incomplete with
   Continue instead of silently burning quota, and a check that
   failed twice with no edit between is refused with the fitting
   check named, so the agent cannot loop on the wrong test runner.
3. Set what the agent may do without asking — allow, ask, or deny per
   kind of tool. Secret files like `.env` are always refused, a
   checkpoint is saved before every write or command, and proposals
   show a diff for you to accept or reject.
4. Open Chat and ask. Replies stream in, tool calls show as one
   collapsed group and light the graph, and Stop ends a turn while
   keeping what already arrived.

Keys are stored outside the workspace, in a Docker volume named
`codecelot-config`. They are never put in a project and never shown
again. Free tiers may train on what you send; use throwaway code there.

### Agent container (optional, for harness agents and writes)

Direct-API writes and the terminal need the agent container for their
checkpoint; without it the agent can still read and propose changes.
The container also runs the OpenCode harness:

```sh
docker compose --profile agent up --build
docker compose exec agent opencode auth login
```

Then open Settings ▸ Agent, set Route to Harness (OpenCode), and pick a
harness model (default `opencode/muse-ember-1.1-free`, a free model).
Muse Spark 1.3 (`opencode/muse-spark-1.3`) is billed from your
OpenCode balance or needs a Go subscription; with an empty balance it
refuses. Free models end in `-free`. Check your login and models with
`docker compose exec agent opencode auth list` and
`docker compose exec agent opencode models opencode`.

The harness agent gets Codecelot's tools over MCP, under the same
permission settings. The agent container sees only the workspace
folder — not your home folder, SSH keys, or Docker. Harness logins live
in a Docker volume named `agent-home`. A local provider can reach a
model server on your computer (`host.docker.internal`); other providers
cannot reach your home network.

### Headless mode (agents only, no editor)

For external agents or a swarm, Codecelot can run with no web UI at
all, serving only its tools over MCP (stdio or HTTP) under the same
permissions, confinement, and checkpoints. Settings live in one file
instead of a long list of arguments:

```sh
./run_headless.sh
# first run creates headless/config.json from the example; edit it
# (at least mcpToken), then run ./run_headless.sh again to start
# POST http://127.0.0.1:18081/mcp with Authorization: Bearer <mcpToken>
```

`headless/config.example.json` is the template; your
`headless/config.json` is gitignored because it holds tokens.
Permissions, the default project, the published port, the workspace
folder, and the Discord settings all live there. Environment
variables and flags still override the file when set. Editor-only
checks (block tests, rules, chains) refuse plainly headless — native
tests and `verify_app` are the verification path. Full detail:
[docs/headless-mcp.md](docs/headless-mcp.md).

### Discord (commands and approvals, paired with headless)

A Discord bot can pair with headless mode in one process: concise
`/codecelot` slash commands (ask the configured agent, status, files,
search, tests, verify, git, approvals) with private replies, and
Approve/Deny buttons when a permission is set to ask — chat with the
agent from Discord like the editor chat, and an open editor shows
the same conversation. Only allowlisted Discord users may command or
approve; the bot token comes from `headless/config.json` or the environment.

```sh
# discord.enabled=true in headless/config.json, then:
./run_headless.sh
# starts the bot, registers commands, opens a Cloudflare quick
# tunnel, and prints the Interactions Endpoint URL to paste into
# the Discord developer portal (General Information -> Save)
```

Setup (developer-portal app, env vars, command registration,
interactions endpoint): [docs/discord.md](docs/discord.md).

### Teach your agent

A project can carry instructions for agents: `SKILLS.md`, `AGENTS.md`,
`CLAUDE.md`, `.cursor/rules/*.md`, `.github/muse-instructions.md`,
and any `skills/*.md` files. The **Skills** tab lists them all with the
four bundled skills: view, edit, add, and switch which ones load with
chat — a skill that is on is loaded. To customize a bundled skill,
Write a copy creates an editable file beside it and loads the copy
instead; only one version of each ever loads. The wand button asks
your agent to improve a written skill; it proposes a change in chat and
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
