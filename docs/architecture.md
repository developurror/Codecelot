# How Codecelot is put together

## One tool, two homes

Codecelot shows code two ways at once: as text, and as a graph of boxes.
Each box is one block of code. The text and the graph must always agree.
That agreement is the point: you can follow the logic even when a block's
code is hard to read.

The two versions share the same basic shapes: what a box is, what a file
is, what a test and a rule look like, what a run result holds. Only the
part underneath differs: where files are kept, and how the AI is reached.
That keeps one tool instead of two tools drifting apart.

## The screen: same approach in both versions

The screen is React and TypeScript, same as the Space version.
The first plan was Vue. Rewriting now would mean keeping two editors
alive while the tool is still taking shape. So: same screen approach,
different underneath. A Vue rewrite can come later, only if needed.

The screen talks to a small set of addresses: `/api/health`,
`/api/projects`, `/api/files`, `/api/file`, `/api/folders`. In the Space
version, the same screens talk to Space storage instead.

## Space version

Runs inside Muse. Chat, AI drafts, and fix proposals live in the editor.
Its disk copy does not last, so real project folders do not live there.
It stays maintained; it is good for small projects and quick tries.

## Standalone version: a small Go server

One Go program, no outside packages. It shows the built screen and gives
it access to one workspace folder. Projects are the folders inside the
workspace, one folder per project. The Project tree root is the project
folder itself. Later the server grows Git, a terminal, language support,
and AI connection.

Go because the job is handling files, programs, and connections, and one
Go program runs the same on Linux, macOS, and Windows with nothing to
install first.

Settings, all optional:

- `CODECELOT_WORKSPACE_ROOT` — the one folder it may touch
- `CODECELOT_ADDR` — where it listens (default `:8080`)
- `CODECELOT_WEB_ROOT` — where the built screen is

## Folder safety

The server may only read and write inside the workspace folder, and each
file request must stay inside its own project folder. A path like
`../secret`, a full path like `/etc/passwd`, or a link that points
outside must be refused. A project folder that is itself a link pointing
outside the workspace is refused too. Deleting a folder only works when
the folder is empty.

Every file request goes through one check, `resolveProjectPath` in
`server/main.go`, and every project name through `resolveProjectRoot`.
Their tests are in `server/main_test.go`: going up a folder, full paths,
nested files, links escaping the project or the workspace, and the
project endpoints end to end.

One small tested check is the first wall. System file permissions are
the second. The container is the third.

## Docker: only the workspace folder goes in

`Dockerfile` builds the screen and the server into one image.
`compose.yaml` shares exactly one folder with it: the workspace, at
`/workspace`. Nothing else from your computer is visible inside. No home
folder, no SSH keys, no Docker socket.

The container also runs as a normal user, with a read-only filesystem
outside the workspace, no Linux capabilities, and limits on processes,
memory, and CPU. The screen is reachable from this computer only
(`127.0.0.1:8080`).

Even if the server had a safety bug, the rest of the disk is not there
to reach. The agent runs inside this same boundary: free inside the
container, never outside it.

Install and update live on the host, in `install.sh` / `update.sh`:
Docker must already be installed, startup fetches the tracked branch,
and an update is offered only as a prompt-first fast-forward over a
clean checkout, then a rebuild and restart. The container gets no repo
folder and no Docker socket, so the editor cannot update itself; the
About tab says where to run the script. Why Codecelot does not carry
its own container runtime is researched in `docs/install-update.md`.

## Agent connection

Chat talks to direct model APIs: any OpenAI-compatible address (Google
AI Studio, OpenRouter, Groq, Meta, local Ollama, custom). Codecelot owns
the loop. On normal turns the model is offered the same tools the user
has — read, run checks in the editor, write, run the project,
destructive — behind one allow/ask/deny permission table
(`server/agenttools.go`, Settings ▸ Agent). Writes and commands
checkpoint through the agent sidecar first and return a diff;
proposals wait for the user's Accept. The harness route reaches the
same tools over MCP (`agent/mcp-server.mjs`), and native harness calls
are classed into the same table by the sidecar. Headless mode
(`-headless` HTTP, `-mcp-stdio`, `server/headless.go`) serves that same
tool boundary over MCP with no UI at all for external agents and
swarms: operator-set permission table, ask refuses (nobody to answer),
token required beyond loopback, editor-only checks refuse plainly
while native tests run server-side. See `docs/headless-mcp.md`.
Discord mode (`-discord`, `server/discord.go`) pairs with headless in
one process: signed slash-command interactions and Approve/Deny
buttons make ask answerable by an allowlisted human, commands run
the same tool boundary with concise private replies, and the bot
token comes from the environment only. See `docs/discord.md`.
Provider settings and keys live outside the workspace in
`CODECELOT_CONFIG_DIR` (Docker: the `codecelot-config` named volume at
`/config`; local: `~/.config/codecelot`), file permissions 0600. Keys are
write-only from the screen: the server reports only whether one is set.
A key can also come from an environment variable named in Settings.
Provider addresses must be http/https; private or loopback addresses are
refused unless the provider is marked Local (the Ollama-on-host
exception, reached through `host.docker.internal`). Auto-fix is opt-in,
off by default, capped per error, and the count resets after a fix
clears its error. Harnesses (OpenCode over ACP first) are a later slice
behind the same event shapes: message, proposal, turn-done.

## Screen parity, slice by slice

The standalone screen now matches the Space layout: graph in the centre,
inspector panel on the right (Settings can move it left), editor at the
bottom. File tabs sit in the graph bar; the inspector holds Project,
Unit tests, Rules, Performance, Debugger, Build, Run, Chat with your agent, Console,
and About. All do real work now, Chat included.

`src/runner.ts` runs project JavaScript in the browser, like the Space:
import/export lines are stripped, every block from every script file is
collected into one registry, and blocks call each other across files.
Run graph executes boxes in dependency order and writes input, output or
error, and time into each box's status view; a failed box turns red.
Unit tests live in the matching test file beside the source
(`PostCard.vue` -> `PostCard.test.ts`, native suite `expect`
assertions), never inside the component/source unless the project
already uses in-source Vitest tests; agent writes that misplace a
test or use `assertTrue` in a native file are refused with the fix.
Codecelot's own spec cards live in `.test.js`, either as a spec
(`test("block", "what it should do", { input, expected })`) or as a
function with `assertEqual`, `assertTrue`, and `assertThrows`. Rules are
per block plus project-wide and labelled by how they were checked:
static (code must contain / must not contain; project static rules
scan every source file's whole text, Vue/TS and code outside blocks
included, and report file:line locations), runtime, generated
inputs, and contract rules (`src/proof.ts`) stating preconditions,
postconditions, and invariants over number, string, array, object,
and operation-sequence domains — checked by generated cases with
shrinking, bounded exhaustive enumeration of small domains, or a Z3
proof obligation (`server/proof.go`, `POST /api/proof/check`): a
simple pure JavaScript/TypeScript/Vue body is translated to SMT
automatically (`src/codeProof.ts`, "proof checked (code subset)"),
and bodies outside that subset fall back to a stated result model.
Counterexamples are saved on the rule and replayed first; a drift
guard compares the model with the actual block on generated cases,
so a stale model fails even when Z3 proves it, and model proof with
no drift comparison is not a pass. Rules may carry a language scope
(javascript/typescript/vue/python/go/rust); applicability validation
flags promises a language cannot express (uint in JavaScript,
console.log in Python, nil in Rust) before checking, and scoped
project rules only aggregate matching files. One-click rule
templates live in the Rules tab and the agent `rule_templates` tool.
Only a solver `unsat` earns a proof label; generated cases are never
a proof. Pure TypeScript/Vue functions run for contract
generated/bounded/drift cases through the agent container adapter
(`agent/pure-blocks.mjs`, `POST /api/agent/pure-blocks`): same-file
pure slice only, transpiled and batch-run on JSON inputs; imports
and side effects are not checked, with the reason named. Project
contract rules aggregate only blocks whose inputs match the domain
exactly (no generic-parameter substitution), and saved
counterexamples with mismatched keys are cleared instead of replayed.
See `docs/proof-system.md`. Graph, chain, step, and test runs record
measured per-block calls (last 50 runs in `.codecelot/project.json`):
`src/performance.ts` is the pure model (legacy timings read as one
call), and the runner wraps block functions/classes so nested calls
count on the called block and parent time is self time. The
Performance panel shows calls, average/total/last/p95 self time,
share, errors, per-block budgets (max average/calls/total, checked on
the last run), and baseline regressions (average or call count up
more than 20% with a real absolute change, so timer noise does not
cry wolf). The graph Heat toggle colours boxes by last-run share.
Heap memory is reported only where measurable (`performance.memory`
in Chromium, process heap in Node) as an approximate delta; other
browsers say not measured. `performance_report` returns the same
rows to agents. Debugger runs the Todo blocks as a small app when a
project has them, with the toast hook when present. Its graph chain
panel runs one selected block as a chain of one, or several connected
blocks picked with Shift-click, each output feeding the next.

The graph is parsed from the open file by `src/blocks.ts`: top-level
functions, data, classes, and imports become boxes, and a box that calls
another gets a wire. Selecting a box shows only its block in the editor;
saving replaces exactly that block's lines. Whole-file saving re-parses
the graph. Nothing is rewritten while typing.

Block descriptions, port labels, box positions, rules, and performance
history live in
`.codecelot/project.json` inside the project folder, written through the
same file API, so they travel with the project. Settings and the last
session live in the browser for now.

## Bringing the Space code here

The Space version's code is not in this repo yet. There is no direct way
to export it from here, and this doc will not pretend otherwise. The
plan, in order:

1. Copy the Space code in, marked with the version it came from, after a
   check for secrets and personal data.
2. Write down the shared shapes (box, file, test, rule, run) as types
   both versions use.
3. Move screens over one at a time, checking against the Todo example.
4. Add export/import so a project can travel between the two versions.

Until step 1, this repo is the standalone start plus the written plan,
and the Space version is the living reference.


## Agent container and harness

The agent container is opt-in (`docker compose --profile agent up`). It
mounts only the workspace, plus a private volume for harness logins. It
publishes no ports; the server reaches its sidecar on a shared internal
network, and the browser only talks to the server. The sidecar speaks ACP
to OpenCode over stdio: initialize, session/new in the project folder,
session/prompt, streamed updates, permission requests answered by policy
(read/edit inside the project allowed, the rest denied by default).
Before each harness turn, terminal command, and terminal session it
saves a checkpoint: a hidden git ref (`refs/codecelot/checkpoints/...`)
for git projects, a capped file copy otherwise. The Console terminal
is a real PTY: `agent/pty-helper.py` (python3 in the agent image)
owns the pseudo-terminal and spawns bash (sh fallback) in the project
folder with a scrubbed environment and per-project history on the
agent volume; `agent/pty.mjs` caps sessions (4), input, and the
replay buffer, and streams output as NDJSON with sequence numbers so
the xterm.js panel can reconnect without losing the session. The
browser never picks the shell, argv, environment, or a folder outside
the project. Agent tools still run argv commands without a shell; the
interactive terminal is the user's, not an agent tool. The agent can
reach the internet
for model APIs and the host only through `host.docker.internal` for a
local model; it has no Docker socket, home folder, or SSH keys.

## Project install, run, and monitor

Dependency install lives in **Build**; run configs and manual
commands live in **Run**; Monitor and agent preview live in
**Performance**. Network information is split by tab focus instead of
duplicated: **Monitor** (Performance)
keeps the full **Network** inspector — filterable request list
(all/errors/API/modules) and capture summary; **Debugger**, the visual
debugger (one graph chain panel; a selected block is a chain of one,
Shift-click connected blocks to extend it), shows **Network + runtime errors**
only, scoped to the active file or selected node/chain. Debugger depth
(`src/debugger.ts`, pure logic; `runner.ts` execution; App rendering):
stored block/line breakpoints with optional safe-expression conditions
and logpoints pause chain/graph/step runs between blocks (Continue /
Step / Stop; a line breakpoint pauses before its containing block and
points at the line — no mid-line freeze, no locals, stated in the UI),
watch pins and evaluate use the contract expression language read-only
(input names, input/result/output/instance/previous), each block records
a capped plain-data snapshot for scrubbing without re-running, the call
path (run order, or stack frames mapped to blocks on error) lights
numbered boxes and wires, and pause-on-error holds the error snapshot.
Breakpoints/watches persist per project in the browser, never in the
project folder. Agent `run_chain` accepts the same options and returns
recorded hits/logpoints/snapshots/watches/evaluations/call path, but
continues past hits: only the editor UI holds a pause. **Performance**
shows block calls/self time/heat/budgets/regressions, then **Network
performance** — per-route
average/p95/max response time, call count, and error rate, plus the
slowest individual requests. All three share one per-request detail
(status meaning, safe headers with cookie/auth values redacted, pretty
request/response bodies with malformed-JSON flagging, matched
blocks/stack frames that jump to the faulty editor line with the error
annotation); clicking a selected row again collapses it. A failed Vite
module load is parsed as a code error (message, plugin, frame, loc from
the captured body or dev-server log) and targets the exact faulty block
and line; Debugger's scoped errors include module errors for the active
file or chain. Saving also runs a simple type check: a boolean/number/
string ref or typed variable assigned a literal of another type (for
example `loading.value = "potato"` on `ref(false)`) gets the sandwiched
editor annotation and a red block on save, and Save on an already-saved
file runs the check without an edit. Isolated runs build
input mocks from how the code uses each name (`api.feed()` returns the
fields read off its result, refs keep shared `{ value }` state, router
and store stubs, primitives by name); Debugger lists every mock with a
JSON override field, and each step log names the mocks it touched, so a
Vue component and its script-setup functions run without the project
running. With opt-in live network monitoring (Settings ▸ Automation, off by default;
16 KiB bodies, memory only), the preview interceptor also reports
request/response bodies and safe headers, the preview proxy captures
failed response bodies (the Vite code error), and Debugger can feed the latest captured real
input matching the block instead, labelled real versus mock (stale
captures say when they were taken). Capture arms automatically for a
running project command's port when the opt-in is on; the injected
interceptor heartbeats its version/capture state, the armed choice is
pushed back to an already-open page, and Debugger/Monitor/Input source
show armed/waiting/page-connected instead of guessing. Events carry a
revision so a body merged in after the first poll is re-delivered, and
buffer pruning keeps bodies/errors/API calls over module-load floods.
The interceptor also reports browser runtime errors (window `error`,
unhandled promise rejections, Vue unhandled-error warnings) with
message, stack, and source file/line, whether or not live network monitoring is
on: the exact block pulses red, Debugger lists the error scoped to the
active file/chain, and the editor annotation lands on the reported
line (a precise error supersedes the vague Vue warn for the same
throw). Display values are capped everywhere they are shown (block
status, console, step output): an HTML error page captured where JSON
was expected becomes a one-line `HTML error page (size): diagnosis`
summary instead of a dump, such bodies never feed real inputs or api
mocks, and an api mock that captured one is flagged and throws the
summary when called.

In **Build**, **Build / install** lists one card per `package.json`
folder (nested client/server included). The lockfile picks the manager
(`package-lock.json` npm, `pnpm-lock.yaml` pnpm, `yarn.lock` yarn,
`bun.lockb`/`bun.lock` bun; a `packageManager` field wins, no lockfile
means npm), and the file listing names the folders holding a
`node_modules` (`nodeModulesDirs`, contents never listed) so each card
says installed or missing. Install and Install all run through the same
sidecar process registry as run commands — checkpoint first, capped
logs, Stop, gear colours (yellow installing, green installed, red failed
with the last log lines under the card) — and `node_modules` lands in the
workspace folder on disk. pnpm/yarn run through corepack, bun is fetched
as an npm package; a custom install command can go in Run ▸ Manual dev
commands. A finished install reloads the file list so the card flips to
Installed from what is actually on disk. Below it, **Framework /
language CLIs** lists optional CLI modules detected from the project
(Angular `ng`, Vite, Next, Nuxt, Vue, SvelteKit, Astro, Nest, Ionic,
Expo, Prisma, Tailwind, Gatsby, Remix, Storybook, Playwright, ESLint,
TypeScript, Python uv/ruff/poetry, Go air/delve, Rust
cargo-watch/trunk/wasm-pack), plus a picker for the rest of the
catalog. Install CLI puts the tool in the agent container home
(`$HOME/.local/bin`, on PATH for run/manual/terminal commands); the
project folder is untouched, a project-local `node_modules/.bin` copy
still wins, and npm CLIs pin to the major version the project
declares. Installed state comes from the sidecar listing that folder
(`GET /api/agent/cli-modules`), so it survives reloads.

The **Run** tab lists how the project says it can run, detected in
`src/projectRun.ts` from `package.json` scripts (dev variants plus
start/preview/serve, including nested client/server folders), compose
files (services and published ports), and Dockerfiles (EXPOSE/CMD).
The list is dev-first: a **Dev only** toggle (on by default, remembered
per project) keeps dev scripts and dev compose files/services and hides
preview/start/production entries; a search box filters by keywords.
A script that starts a dev server counts as dev whatever its name —
Angular's default `start: ng serve` included, on port 4200. Manual
commands get the project's `node_modules/.bin` on PATH (like
`npm run` does), so a manual `ng serve` finds the local Angular CLI;
with no local CLI yet it falls back to `npx @angular/cli` pinned to
the declared major and logs the install guidance.
Package scripts and user-entered manual commands (command, project
folder, monitor address, saved per project) run in the agent container
through the sidecar process registry — checkpoint first, capped logs,
process-group kill, folder confined to the project. Their ports stay
inside the agent container and are not published to the host; the
browser reaches an agent-run app through the preview proxy instead:
`agent-preview-<port>.localhost` on the Codecelot port (root path
preserved, so Vite absolute assets and HMR websockets work, embedded or
in a separate window) or `/api/agent-preview/<port>/...` for simple
apps. The Go server forwards to the sidecar, which forwards to the dev
server's localhost inside the container, so no `--host` flag is needed.
Only unprivileged ports, only that fixed target. **Live reload on
save** (Run tab switch, opt-in per project, off by default) makes the
sidecar watch project files and restart the running command on save —
language-agnostic, so apps need no nodemon/watch script; node_modules,
.git, build output, and data folders are ignored so installs and
app-written data cannot restart-loop it, and the card/logs show restart
count and last restart. A watcher process
(tsx watch, nodemon) staying alive after the app dies reads as crashed
from the fatal error in its logs, with Stop still available. Compose and
Dockerfile entries are never executed by Codecelot — there is no Docker
socket in either container — they produce the exact host command to
copy, plainly labelled. Each card shows its state with a gear: grey
not running, yellow spinning while booting, green spinning slower once
running (monitor answering, a ready line in the logs, or the process
alive past the boot window), red crashed with the exit code and last
log lines under the card, neutral stopped/finished. Start failures
also show under the card, not only in the Console. Running a command
points the monitor at its address; the Monitor and Agent preview
buttons on a card jump to Performance ▸ Monitor and embed the app
there. The monitor polls a localhost address through `GET /api/project-health`,
which refuses every non-localhost host, and shows up/down, status, and
latency, with open-in-new-window and an embedded frame (host apps
sending X-Frame-Options will stay blank there; agent previews have that
header stripped by the proxy). A plain Node server (`node server.js`)
names no port in its script, so the port is read from the entry file
(`listen(3000)`, `process.env.PORT || 3000`) or from the address the
running server prints in its logs; that gives server-rendered and
API-only projects the same preview buttons (embedded or new window)
and monitor URL as framework dev servers. When the preview root is a
bare `Cannot GET /`, the sidecar probes `/openapi.json`, `/api/docs`,
`/api`, and `/api/health`: a JSON API is answered with its endpoints
as JSON, otherwise a plain-text `Cannot GET /` explains the server is
running with no page at `/`. Custom 404 pages pass through untouched.

## Language support

Slice 1 (2026-12-17) reads the configs a project already has instead
of inventing new ones. The Go server detects them read-only
(`GET /api/language`, `server/language.go`): EditorConfig,
tsconfig/jsconfig, VS Code settings, ESLint, Prettier, Biome,
Stylelint, Vite, package.json tool keys, and agent markdown (`SKILLS.md`,
`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, Copilot instructions).
Small declarative configs ship their text; code configs and markdown
are named only, never executed (Vite configs ship for static alias
parsing only). tsconfig `extends` targets the walk skips — a
`base.json`, or a package base in `node_modules` — are read too and
marked `extends target`. `src/languageSupport.ts` parses
EditorConfig (globs, nearest-folder merge, `root = true`), tsconfig
basics (`newLine`, `baseUrl`, `paths`, following `extends` string/array
chains with each inherited value keeping its origin folder; cycles
stop, unresolved entries are named), Vite `resolve.alias` (object and
array form, regex finds, `path.resolve`/`join`,
`fileURLToPath(new URL(...))`, `import.meta.dirname`; dynamic forms
are skipped, first match wins), and VS Code settings, and
layers them over Codecelot's lint settings with a named source per
rule, shown in Settings ▸ Language support. Indent, trim, end-of-line, and
final-newline rules apply on save; config files are never rewritten.
Vite aliases, then tsconfig aliases/baseUrl, resolve the Project
panel's import/export connections across TS/Vue sources.

Slice 2 (2026-12-17) runs language servers in the agent container
(`agent/lsp.mjs`, proxied as `POST /api/agent/lsp`): TypeScript and
JavaScript through typescript-language-server, Vue through Volar
(@vue/language-server). Both are openly licensed (Apache-2.0, MIT);
no VS Code extensions are bundled. Project copies win when they can
run standalone, and the project's own TypeScript SDK and Vue types
are always preferred; otherwise the servers bundled in the agent
image run. Volar is pinned to 2.2.10, the last line with a standalone
mode: 3.x only works in hybrid mode, forwarding tsserver requests to
a TypeScript server running the Vue plugin, and that bridge produced
no diagnostics or completion in testing, so a project 3.x copy is
named in the status note and the bundled standalone server runs
instead. The editor syncs the whole file (block/member slices spliced
back, unsaved edits included) after typing pauses for the configured
delay (default 2.5s; Settings ▸ Language support can switch to on-save only),
polls diagnostics while the text is unchanged, and shows them in
a strip above the editor, sandwiched under the first error line, and
as badges on the graph blocks they fall in. Displayed diagnostics
freeze while typing, so unfinished code gets no new highlights.
Completion (Ctrl+Space, or typing a dot after a short configurable
pause; popup anchored to the measured caret, arrow keys, Enter/Tab,
Esc or clicking outside closes; auto-import side edits apply with the
item), hover, go to definition, and peek definition use the same
session; shortcuts are remappable. Ctrl-hover (Cmd on macOS) a
called function underlines its name; Ctrl-click sandwiches a
read-only preview editor under the call line, pushing following
code down. Peek never navigates by itself: its Jump button opens
the definition, Close/Escape/editing hides it, and multiple
definitions page with previous/next. Outside-project definitions
show that plainly plus hover text when available; secret files are
never previewed. Without
the agent container, or for other languages, the strip says so
plainly and the built-in save-time checks still run. Secret files
are never sent to a server.

Slice 3 (2026-12-17) runs the project's own ESLint in the agent
container (`agent/eslint.mjs`, proxied as `POST /api/agent/eslint`).
Only a project-installed ESLint runs — no bundled substitute, because
a different version or plugin set would report different rules. The
nearest `node_modules/eslint` and config (flat `eslint.config.*`,
legacy `.eslintrc*`, or a `package.json` `eslintConfig` key) win, so
nested packages use their own. Editor text, unsaved edits included,
is linted through stdin on the same timing rule as language
diagnostics (after typing pauses, or on save in save mode; frozen
while typing) and merges into the same strip, graph badges,
annotation, and status counts, each entry labelled ESLint with its
rule. Fixing is explicit: the Fix with ESLint button applies
`--fix-dry-run` output to the editor text (unsaved until Save, scroll
and caret kept), and fix-on-save is opt-in, off by default. No
config, ESLint not installed, an ignored file, a config/plugin
failure, or the agent container being down each say so plainly in
the strip; none of them blocks saving.

Slice 4 (2026-12-18) is language depth. The editor syncs the whole
document set (loaded sources, whole-file drafts, open file on top;
caps named when trimmed, stale documents closed) on the same
idle/save timing, so project diagnostics cover other files: a Project
chip in the strip opens the grouped list, rows jump explicitly, and
the status bar tooltip carries project totals. Rename (prepare +
dialog), references with snippets, and code actions (Alt+Enter by
default, remappable in Settings ▸ Shortcuts; a saved Ctrl+. from the
old default migrates once to Alt+Enter because Ctrl+. also zooms the
browser; edit, resolve, command) run through the same sessions;
workspace edits apply as unsaved text — open file in the editor,
other files as whole-file
drafts — and refuse whole when the server asks for file
create/rename/delete, an outside/secret target, or a target with an
unsaved block draft. Command `workspace/applyEdit` requests are
captured and returned for explicit apply, never written by the
server. Project Prettier, Biome, and Stylelint run in the agent
container (`agent/project-tools.mjs`, proxied as
`POST /api/agent/project-tools`) only on an explicit Format/Check/Fix
click (tools button, Shift+Alt+F): nearest project install and
config, stdin text (Biome check lints a temp copy in the container,
since its stdin lint only fixes), fixed/formatted text back unsaved,
diagnostics as a clickable list. Biome fix applies safe fixes only. No bundled substitute, no format-on-save; missing
install/config, ignored files, and tool failures say so plainly.
Stylelint without a config is named instead of run into its error;
Prettier/Biome without a config use their defaults and say so.

The Skills tab (same slice) is the one home for agent markdown:
`server/agent_skills.go` discovers `CODECELOT.md`, `RULE.md`, `TDD.md`, `TEACHER.md`, `SKILLS.md`,
`AGENTS.md`, `CLAUDE.md` (nested copies included),
`.cursor/rules/*.md|mdc`, `.github/muse-instructions.md`, and
`skills/*.md`, skipping dependency/output folders and symlinks that
escape the project. Four bundled skills are virtual entries
(`CODECELOT.md` editor, `RULE.md` rules, `TDD.md`
tests-and-rules-first, and `TEACHER.md` teacher-mode skills;
`bundled: true, written: false`,
ids `bundled:CODECELOT.md`, `bundled:RULE.md`, `bundled:TDD.md`, `bundled:TEACHER.md`): always listed, enabled by default, viewable in
the tab, and loaded directly with no project file. Write a copy
creates a real file beside its bundled entry (`copy: true`; a legacy
root `SKILLS.md` holding exactly the editor skill text counts as its
copy too). Each bundled skill and its copy are one group — enabling
one switches the others in that group
off, and list/loading normalization keeps at most one enabled, so
the same instructions never reach chat twice. Per-skill
enable/disable lives in the config folder (`agent-skills.json`),
never in the project. Load all skills is a bulk flip of the
individual switches (group-aware: it keeps the version in use),
not a separate gate; a skill that is on is loaded. Enabled skills
are what direct chat loads (36 KiB cap, root instruction files
first, bundled text included when the bundled entry is on); harness
chat reads the enabled written files and carries the bundled text
in its prompt. The skill list and editor-skill copy button live
here only, with no duplicates in Settings, the Project panel, or
Chat. Edits and
adds snapshot the old version into the timeline first. Agents get
`list_skills` (read) and `propose_skill_change` (write class, skill
paths only): a proposal writes nothing until the user accepts it in
chat, and accepting checkpoints first, like every agent write.

Teacher mode is a switch in Chat (mirrored in Settings ▸ Agent),
off by default and persisted with settings. `TEACHER.md` is off by
default too; turning teacher mode on loads it (its Skills switch
mirrors the mode) and turning it off unloads it — asking to learn
in a message does not load it while the switch is off, so off
costs no tokens and adds no context. On, direct chat sends
`teacherMode: true`: the server folds a marker into the relevance
hint so `TEACHER.md` loads, adds a teach-first contract to the
system prompt, and refuses mutating tools that turn (read/check
tools stay, so inspection and verification are unchanged) unless
the user says "just do it". The completion gate lets a reply
labelled "Your turn:" end the turn — the lesson is the work, even
when it mentions "done" — but an unverified edit or a failed check
still bounces. Harness turns carry the same contract plus the
bundled text (hint-gated server-side).

## History: undo, timeline, and Git

Three layers, because they answer different questions. Editor
undo/redo (`src/history.ts`) is one stack per editor view, kept in the
browser: typing bursts group into one step, saving does not clear the
stack, and it is still there after a reload when the text still
matches the stack top. Timeline snapshots (`server/history.go`) are
per-file states the server saves outside the project, in the config
folder, on edit pauses (debounced major changes, capped), on every
save, and around every agent write or delete (before and after,
deduplicated, capped per file). The tab refreshes itself on save and
file change; there is no manual snapshot or refresh button. The History
tab shows the newest five snapshots for the open file, expandable to
the full list, with a diff against the current file and a Restore that
snapshots the current file first, so restoring is itself undoable from
the same list. Secret files are never snapshotted.
Git (`server/git.go`) is the shared, committed history: the History
tab toolbar switches branches and can stage, ignore an untracked file
by appending its exact anchored pattern to the project `.gitignore`,
discard (timeline snapshot first), commit and create branches (both in
modals), push, and pull, with changed files in the middle and commit
history under.
It runs the system `git` in the server container, confined to the
project subtree of a repository inside the workspace. Push and pull
attempt with no stored credentials and no prompts: a remote that
needs a login fails with a plain error. Global/system
git config and credential helpers are disabled, hooks and signing are
not run, and the commit identity comes from the tab's fields or the
repo's local config. The agent gets the same surface as tools
(`git_status`, `git_diff`, `git_log`, `file_history` read;
`git_stage`, `git_unstage`, `git_commit`, `git_branch`, `git_init`
write) behind the same permission table; restoring a timeline
snapshot stays a user action. One diff view renders proposal,
approval, checkpoint, timeline, and Git diffs.

## Shelved ideas

`docs/design-notes.md` holds ideas that are noted but not built, and
the remaining slices of the language-support note above.
