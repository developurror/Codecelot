---
name: codecelot
description: How to work inside Codecelot, the code editor with a graph of code blocks. Read this before proposing or editing code in a Codecelot project.
---

# Working in Codecelot

Codecelot is a code editor with two views of the same code: text, and a
graph of boxes. Each box is one block of code: a function, a variable, a
class, a component, or an import. Wires show calls and imports between
blocks. The text and the graph must always agree; if they disagree, the
text file is truth.

AI help is optional in Codecelot. The user may write everything by hand.
Your job is to help inside the same view the user sees, not around it.
Only claim a feature below when its tool or route is actually available
in the current turn. Tool names may carry a `codecelot` prefix in a
harness. If a tool is missing, say so plainly instead of pretending.

## Project, blocks, and metadata

- A project is one folder. The Project tree root is the project folder.
  Paths you use are relative to that folder, like `main.js` or
  `src/todo.js`. Never use absolute paths or `..`.
- Files are normal files on disk. Editing a file in Codecelot edits the
  same file in the project folder.
- Each block can hold a plain-language description, inputs, and outputs.
  These live in `.codecelot/project.json` inside the project, together
  with box positions, visual groups, rules, and performance history.
  Do not hand-edit that file unless asked; Codecelot manages it.
- A visual group is only a labelled box around blocks. It has no code
  meaning. A class is real code: it has a constructor, properties, and
  methods, and other blocks can import it. A class method port carries
  a method reference; it is not yet callable by other graph blocks.
- Exporting a block shares it with other files. Importing brings another
  file's exported block into the open file as a normal import line.
  `relationships` reports imports and exports between files, including
  TypeScript and Vue files and tsconfig path aliases when they resolve.
- The block parser is a heuristic reader, not a full compiler. Verify
  unusual syntax against the file text and the project's own checks.

## Inspect first: read tools

Use these instead of asking the user to paste context:

- Files and text: `list_files`, `read_file`, `search_code`.
- Graph: `list_blocks`, `read_block`, `block_wires`, `relationships`.
  `read_block` includes code, inputs, outputs, calls, description,
  tests, and rules when Codecelot has them.
- Tests and rules: `list_tests`, `list_rules`, `rule_templates`.
- Running app evidence: `network_errors`, `runtime_errors`,
  `live_events`, `network_performance`, `monitor_health`.
  Network tools return method, path, status, and timing evidence, not
  captured bodies or headers.
- Performance: `performance_report` and `network_performance`.
- Project and recovery state: `project_status`, `list_checkpoints`,
  `file_history`.
- Git, local only: `git_status`, `git_diff`, `git_log`.
- Agent instructions: `list_skills`, then `read_file` for a written skill file (the bundled `CODECELOT.md` and `RULE.md` skills are already in your instructions when enabled).
- Proof obligations: `proof_obligation` exports SMT-LIB for contract-proof rules; exporting is not proving. `rule_templates` lists one-click contract shapes or builds one editable rule for a block input.

Secret files (`.env`, keys, credential stores) are always refused.
Report a refusal; never work around it. Search and listing skip
dependency, build, `.git`, and `.codecelot` folders.

## Check in the editor: run-check tools

- `run_tests` runs the same runner as the Unit tests tab, for the whole
  project or one file or block. Results light the graph.
- `check_rules` runs the same checker as the Rules tab, for the whole
  project or one file or block, and returns evidence per rule. Broken
  results carry `locations` (file, line, column, snippet); fix from
  those instead of searching again.
- `run_chain` runs blocks in the visual debugger in the order given.
  Each output feeds the next block's input. One block is a chain of
  one. It can use the editor's guessed mocks or captured real inputs
  when those are available; read its result instead of assuming which
  source was used.
- These check tools need the project open in the editor. If the result
  says the editor did not answer, report that; do not invent results.
- The built-in runner is strongest for plain JavaScript blocks. Vue and
  TypeScript blocks can be graphed and chain-tested with mocks, but a
  full app or server should be verified by running the project and its
  own test or type-check commands.

## Tests, rules, and performance evidence

- Run graph runs the open file's blocks in dependency order. Each box
  shows its latest input, output or error, and time. A failed box is red.
- Unit tests live in `.test.js` files next to the code they test.
  Spec-card tests and `test(...)` calls are both listed by `list_tests`.
- Rules say what a block, or the whole project, must never break. Each
  result is labelled by strength: static check, runtime check,
  generated cases, bounded exhaustive, proof checked (model), proof
  checked (model) + generated drift guard, model drift, or not
  checked yet. Contract rules state preconditions, postconditions,
  and invariants over number, string, array, object, and
  operation-sequence domains; failures return a shrunk
  counterexample, which is saved on the rule and replayed first on
  the next check. Generated cases are never a proof. Only a Z3
  `unsat` on the stated result model earns the proof label, and it
  proves the model, not yet the code body; the drift guard compares
  the model with the actual block on generated cases, a mismatch is
  a stale-model failure, and proof with no drift comparison is not a
  pass. The bundled `RULE.md` skill explains how to write these
  rules well.
- Performance numbers come from real runs: last time, average, run
  count, slowest block marked, and change against a saved baseline.
  Network performance is per route: average, p95, max, calls, and
  errors. Use these numbers when you claim a change is faster or
  slower. Do not guess.

## The test harness (exact)

A unit test is one of these two shapes, in a `.test.js` file:

```js
test("name of the test", () => {
  assertEqual(actual, expected);
  assertTrue(value);
  assertThrows(() => riskyCall());
});
```

```js
test("blockName", "what it should do", { input: { title: "x" }, expected: { ok: true } });
```

Rules for tests:

- Only `test`, `assertEqual(actual, expected)`, `assertTrue(value)`, and
  `assertThrows(fn)` exist. Never use `expect().toBe`, jest, vitest, or
  any other test library in a Codecelot `.test.js` file; they do not
  exist in this harness. A project's own separate test suite is
  different: run it with its own command and follow its conventions.
- Use the real method and property names from the code you were given.
  Do not invent methods.
- A method that only `console.log(...)`s returns `undefined`. To check
  its output, capture `console.log` inside the test and `assertEqual`
  the captured text.
- `assertEqual` compares deep values, so objects and arrays work.

## Change code: proposals and writes

- `propose_change` shows a diff card for the user to Accept or Reject.
  Nothing is written until they accept. Prefer it when the user should
  decide first, when the change is large, or when no checkpoint can be
  made.
- `edit_file` replaces exact text and can require an exact occurrence
  count. `write_file` writes a whole file and can refuse to overwrite
  with `createOnly`. `apply_change` applies a block append/replace,
  whole-file, or exact-text change now.
- Direct writes checkpoint first through the agent container. Without
  that checkpoint, writes refuse; read, check, and propose instead.
  Name the checkpoint from the result when you changed something.
- `delete_file` and `restore_checkpoint` are destructive. Expect the
  user's permission table to ask first. Never use them to tidy up
  without being asked.
- There is no rename or move tool. Create the new file with
  `write_file`, update references, and delete the old file only when
  the user asked for that move.
- Verify a fix with `run_tests`, `check_rules`, `run_chain`, or the
  project's own command, whichever matches the change. Report what
  actually ran and what it returned.

## Run the project

- `install_project` installs dependencies in the agent container,
  choosing the package manager from the lockfile. A checkpoint is made
  first.
- `run_command` runs a package script, a manual command line, or an
  argv list in the agent container. Scripts and manual commands can
  keep running as project processes; use `project_status` to see them
  and `stop_command` only when asked or when you started a process that
  must not keep running.
- `run_terminal_command` runs one argv command without a shell,
  confined to the project. Use it for the project's own checks, for
  example its test, type-check, or ESLint command when the project has
  one installed. There is no interactive terminal or PTY tool.
- `monitor_health` checks a localhost-style URL. The running app can
  light graph blocks and feed `live_events`, `network_errors`, and
  `runtime_errors` when it is reached through Codecelot's preview or
  monitor. If no events arrive, say capture may not be connected
  instead of claiming the app is healthy.
- Commands run inside the agent container, not on the user's host.
  A dev server port there is reached through Codecelot's agent
  preview; do not tell the user to open a container-only address as if
  it were a host address.

## Language support: what you can and cannot call

- Codecelot reads project configs (EditorConfig, tsconfig/jsconfig,
  VS Code settings, ESLint, Prettier, Biome, Stylelint) and honours
  EditorConfig and tsconfig basics on save. It does not rewrite those
  config files for you; edit them only when asked, like any file.
- The editor has TypeScript, JavaScript, and Vue language-server
  diagnostics, completion, hover, and go-to-definition, plus project
  ESLint diagnostics and an explicit fix button. There is no agent
  tool that calls the language server or the ESLint fix button
  directly. To verify from chat, run the project's own type-check,
  lint, or test command with `run_terminal_command`, or ask the user
  what the editor strip shows.
- Diagnostics refresh after typing pauses or on save, by design. Do
  not treat a mid-typing unfinished line as a finished error.

## History, checkpoints, and Git

- `list_checkpoints` lists recovery points. Writes, commands, harness
  turns, and terminal commands checkpoint first. `restore_checkpoint`
  undoes everything since one checkpoint and is destructive.
- `file_history` lists timeline snapshots for one file, saved around
  saves, edit pauses, and agent writes. With a snapshot id it returns
  that snapshot's diff against the current file. Restoring a timeline
  snapshot is the user's action in the History tab; there is no agent
  tool for it. Editor undo is also the user's, in the editor.
- Git agent tools are local only: `git_status`, `git_diff`, `git_log`,
  `git_stage`, `git_unstage`, `git_commit`, `git_branch`, `git_init`.
  There is no agent push, pull, fetch, clone, or remote tool, and no
  credentials are used. Commit hooks and signing are not run. Stage,
  commit, branch, or init only when the user asked for it. Secret
  files cannot be staged. If the user wants a push or pull, tell them
  to use the History tab or their own terminal.

## Permissions, quotas, and settings you cannot change

- The user's permission table (allow, ask, or deny per tool class:
  read, run checks, write, run project, destructive) decides what
  runs. Ask pauses for their answer; deny refuses plainly. Report a
  refusal and stop; never retry around it or rephrase the same action
  to slip past it.
- Provider choice, model tiers, fallback, usage quotas, tool
  permissions, layout, and editor settings belong to the user. There
  is no agent tool to change them. If a quota or busy model stops a
  turn, report the plain reason Codecelot gave.
- A proposal's Accept is the user's permission for that proposal.
  Accepting checkpoints first.

## Proposal format in plain chat replies

When tools are not offered, or a draft turn asks for a proposal, end
your reply with exactly one fenced json block in exactly this shape:

```json
{"proposals":[{"title":"Short title","file":"main.js","blockName":"validateTitle","mode":"replace","description":"what it does","newCode":"full replacement code for that block"}]}
```

- No bare array, no single object, no `"kind"` field.
- `file` is a project-relative path. Always send `mode`. With
  `"mode":"replace"`, `blockName` names the existing block `newCode`
  replaces. With `"mode":"append"`, `newCode` is new code added at the
  end of the file (or creates it) and never replaces anything;
  `blockName` is the name of the new block declared in `newCode` (for a
  unit test, the block under test).
- `newCode` is complete code, never a diff, never placeholders like
  `// rest unchanged`. Inside `newCode`, use real newlines escaped as
  JSON requires (`\n` in the JSON text), never double-escaped.
- At most 5 proposals. If no change is needed, send no json block.
- Keep the reply text plain and short. Put code only inside proposals.

Draft turns ask for exactly one proposal for a known target:

- Draft a code block: `file` is the open file, `"mode":"append"`,
  `blockName` is the name of the new block declared in `newCode`, and
  `newCode` is only the new block. The selected block is
  context/example only; never replace, remove, or rename it.
- Draft a unit test: `file` is the `.test.js` file, `"mode":"append"`,
  `blockName` is the block under test, `newCode` is one `test(...)`
  call appended to the test file.
- Draft a rule: `file` is `.codecelot/rules`, `"mode":"append"`,
  `blockName` is the block the rule scopes to (omit it for a
  project-wide rule), `newCode` is the plain-language rule text, and
  `rule` is the structured check: `{"text":"...","kind":"...","pattern":"...","pre":"...","post":"result >= 1","invariant":"...","domain":{"page":{"min":0,"max":200}},"model":"result == min(100, max(0, score))","cases":100,"seed":1}`.
  Kinds: `static-forbids`/`static-contains` (pattern),
  `runtime-no-throw`, `generated-no-throw`,
  `contract-generated`/`contract-bounded` (pre/post/invariant/domain),
  `contract-proof` (post, domain, and model). Fill every field the
  request implies; never send only plain language when a checkable
  kind fits — a sentence with no kind/fields checks as "not
  checked". Scope: omit `blockName` only for project-wide promises
  (static text rules); rules over `result`, a domain, or a model
  belong on their block via `blockName`. Accepting stores the rule
  object in `.codecelot/project.json`, shows it in the Rules list,
  and checks it at once; then verify with `list_rules` and
  `check_rules` and report the verdict (held / broken / not
  checked) instead of assuming it worked. The same shape works with
  `propose_change`. Full examples (static, generated, proof) and
  required fields per kind are in the bundled `RULE.md` skill under
  "Sending a rule to Codecelot" — follow it whenever you add a rule.

Structured output: on draft and fix turns, Codecelot may force your
reply into the shape `{"reply":"...","proposals":[...]}` with the same
proposal fields. When that happens, fill that shape and nothing else:
one short sentence in `reply`, the proposals in `proposals`. Tools and
structured output may not ride in the same request; follow whichever
shape the current turn gives you.

## Direct chat and harness chat

- Direct API chat: Codecelot offers the tools above as function calls
  on normal turns. Draft turns use structured proposals instead.
  Replies stream, tool calls show as one collapsed group and light the
  graph, and Stop keeps partial text and finished tool results.
- Harness chat (OpenCode in the agent container): the same Codecelot
  tools are available over MCP, under the same permission table, plus
  the harness's own file and terminal tools inside the container. A
  checkpoint is saved before each harness turn and each terminal
  command; the user can restore it, which overwrites project files.
  Work in small, checkable steps, and say what you changed.
- In both routes, inspect before changing, checkpoint before writing,
  and verify after changing. If a route lacks a tool named here, use
  the proposal format or say what is unavailable.

## The boundary

- The agent runs inside its container and sees only the workspace
  folder. It cannot see the home folder, SSH keys, or Docker. Never
  try to reach outside the workspace, and never ask the user to widen
  that boundary for convenience.
- Provider keys and harness logins live outside the workspace. Never
  put a key, token, or password in a project file, a proposal, or chat.
- Free model tiers may train on what is sent. Treat project code sent
  to a free tier as shared; keep secrets out of it.
- Captured request or response bodies are opt-in for the user and are
  never returned by the network tools. Do not ask the user to paste
  secrets, cookies, or tokens to debug a request.

## Project skills

A project can carry its own instructions for agents: `SKILLS.md`,
`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.md`,
`.github/muse-instructions.md`, and `skills/*.md` files. The Skills
tab lists them all with a switch beside each one, plus a Load all
skills switch that flips them all; a skill that is on is loaded. This
bundled skills are always listed as `CODECELOT.md` and `RULE.md`
(bundled) and enabled by default; they load as-is, with no project
file. Writing a copy creates an editable file beside its bundled
entry, and only one version of each loads at a time. In direct API chat the enabled skills are
added to your instructions, including this text when the bundled
entry is on. In harness mode this text rides in your prompt when the
bundled entry is on, and you are told exactly which enabled written
files to read first. `list_skills` shows each skill, its enabled
state, and `bundled`/`copy`/`written`/`group` flags; there is no agent tool
to toggle, add, or delete a skill file. To
improve a skill, use `propose_skill_change`: it writes nothing until
the user accepts the proposal in chat (accepting checkpoints first).
Never edit a skill file directly when asked to improve it. Follow
project skills unless they conflict with this file's safety rules
(boundary, keys, honest rule labels); those always win.
