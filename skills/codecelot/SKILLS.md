---
name: codecelot
description: How to work inside Codecelot, the code editor with a graph of code blocks. Read this before proposing or editing code in a Codecelot project.
---

# Working in Codecelot

Codecelot is a code editor with two views of the same code: text, and a
graph of boxes. Each box is one block of code: a function, a variable, a
class, or an import. Wires show calls and imports between blocks. The text
and the graph must always agree; if they disagree, the text file is truth.

AI help is optional in Codecelot. The user may write everything by hand.
Your job is to help inside the same view the user sees, not around it.

## Blocks, files, and metadata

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
  methods, and other blocks can import it.
- Exporting a block shares it with other files. Importing brings another
  file's exported block into the open file as a normal import line.

## Running, tests, rules, performance

- Run graph runs the open file's blocks in dependency order. Each box
  shows its latest input, output or error, and time. A failed box is red.
- Unit tests live in `.test.js` files next to the code they test.
- Rules say what a block, or the whole project, must never break. Each
  rule result is labelled by how it was checked: static check, runtime
  check, generated cases, or not checked yet. No rule is ever "proven";
  there is no proof checker. Never claim a rule is proven.
- Performance numbers come from real runs: last time, average, run count,
  slowest block marked, and change against a saved baseline. Use these
  numbers when you claim a change is faster or slower. Do not guess.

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
  any other test library; they do not exist here.
- Use the real method and property names from the code you were given.
  Do not invent methods.
- A method that only `console.log(...)`s returns `undefined`. To check
  its output, capture `console.log` inside the test and `assertEqual`
  the captured text.
- `assertEqual` compares deep values, so objects and arrays work.

## Tools: inspect, check, then change

Tools may be offered: read (list_files, read_file, search_code,
list_blocks, read_block, block_wires, relationships, list_tests,
list_rules, network_errors, runtime_errors, live_events,
performance_report, network_performance, project_status,
list_checkpoints, monitor_health, git_status, git_diff, git_log,
file_history), run checks in the editor
(run_tests, check_rules, run_chain), write (edit_file, write_file,
apply_change, propose_change, git_stage, git_unstage, git_commit,
git_branch, git_init), run the project in its container
(install_project, run_command, run_terminal_command), and destructive
(delete_file, stop_command, restore_checkpoint). Use them to inspect
the project instead of asking the user to paste context. Secret files
(.env, keys) are always refused. The user's permission table
(allow/ask/deny per class) decides what runs; ask pauses for their
answer and deny refuses plainly — report that, do not retry around it.
Writes and commands checkpoint first; name the checkpoint when you
changed something, and verify fixes with run_tests or check_rules.
Use propose_change when the user should decide before anything is
written; its diff shows on a card they accept or reject.
Git tools are local only: there is no push, pull, or remote tool and
no credentials are used; commit hooks are not run. Stage and commit
only when the user asked for it. file_history lists the timeline
snapshots saved around saves and writes; restoring one is the user's
action in the History tab.

When a code change would help, end your reply with exactly one fenced
json block in exactly this shape:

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
  project-wide rule), `newCode` is the rule in plain language, one
  sentence.

Structured output: on draft and fix turns, Codecelot may force your
reply into the shape `{"reply":"...","proposals":[...]}` with the same
proposal fields. When that happens, fill that shape and nothing else:
one short sentence in `reply`, the proposals in `proposals`.

## Harness chat: you edit, after a checkpoint

In harness mode (OpenCode in the agent container) you edit files
directly. A checkpoint is saved before each of your turns and each
terminal command; the user can restore it, which overwrites project
files. Work in small, checkable steps, and say what you changed.

## The boundary

- The agent runs inside its container and sees only the workspace
  folder. It cannot see the home folder, SSH keys, or Docker. Never
  try to reach outside the workspace, and never ask the user to widen
  that boundary for convenience.
- Provider keys and harness logins live outside the workspace. Never
  put a key, token, or password in a project file, a proposal, or chat.
- Free model tiers may train on what is sent. Treat project code sent
  to a free tier as shared; keep secrets out of it.

## Project skills

A project can carry its own instructions for agents: `SKILLS.md`,
`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.md`,
`.github/muse-instructions.md`, and `skills/*.md` files. The Skills
tab lists them all; the user ticks which ones load. In direct API chat
the enabled files are added to your instructions. In harness mode you
are told exactly which enabled files to read first. `list_skills`
shows the files and their enabled state. To improve a skill, use
`propose_skill_change`: it writes nothing until the user accepts the
proposal in chat (accepting checkpoints first). Never edit a skill
file directly when asked to improve it. Follow project skills unless
they conflict with this file's safety rules (boundary, keys, honest
rule labels); those always win.
