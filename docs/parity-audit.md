# Parity audit: standalone vs the Muse Space version

Date: 2026-12-15. Scope: Space behaviours checked against the standalone
code (`src/App.tsx`, `src/runner.ts`, `src/blocks.ts`, `src/editor.ts`,
`src/proposals.ts`, `src/graph.ts`). Terminal PTY and MCP tools were out of
scope this round.

## Fixed this round

- **Step-through visual debugger.** Top bar **Step ▸** runs one block per
  click in dependency order; the current box is outlined, its status fills
  in, failures mark the box red with the exact-line annotation, and the
  finished run records performance. **Reset steps** starts over.
  (`createStepRun` in `src/runner.ts`, shared with Run graph.)
- **Exact stack-line error annotation.** Module stripping now preserves
  line numbers, and `locateInStack` maps the first generated-code frame
  back to project file + line. Run graph, unit tests, Debugger, and stepping
  annotate the real failing line in the editor (no stack in the editor;
  stack stays in the side panels). V8/Chromium frame format; other engines
  fall back to the block's first line.
- **Sandwiched error panel + Ask your agent.** The annotation is a panel
  between editor lines (Line N, block, message, **Ask your agent for help**),
  like Space, instead of text overlaid on the next line. Blank spacer lines
  in the textarea value keep caret/click/selection aligned with the
  highlight layer and gutter; offsets translate through `src/editor.ts`
  helpers. Ask switches to Chat and sends the error with file, line, and
  the surrounding code through the selected provider or harness.
- **Unsaved drafts are kept.** Selecting, deselecting, opening another
  file/project, or switching to/from the test editor no longer discards
  unsaved text. Drafts are kept per project/file/block (and per test file),
  persisted in this browser, and restored when you come back. Saving
  clears the draft.
- **Chat history persisted, opens at bottom.** Per project in this
  browser (last 100 entries, proposals included), restored on open,
  scrolled to the latest message, and synced to pop-out windows through
  storage events. The unsent chat draft is remembered too.
- **Model list persisted.** Test connection results (model list, count,
  note) survive reload; testing again refreshes them.
- **Todo preview rename inline.** Rename edits in place (Enter/Save, Escape/
  Cancel) instead of `window.prompt`.
- **Todo preview toast duration/status from the node.** `durationMs` and
  `status` from `crudConfirmation`/`showCrudToast` output are honoured
  (clamped 0.5–15 s, error status shown red) instead of a fixed 3 s.
- **Duplicate block names warned.** A warning names both files and which
  definition runs, instead of silent later-win. (`duplicateBlocks`.)
- **Node status flash.** The 3-line status view flashes when a new result
  lands, so the latest change is visible at a glance.
- **Parser bugs caught by tests.** A multi-line template literal swallowed
  the following block; a regex containing `{` broke brace depth. Both
  fixed in `src/blocks.ts` (template state across lines, regex-literal
  blanking). `runner.ts` also imported `./blocks` without an extension,
  which Node cannot load — fixed, so the runner is unit-testable.

## Already present (verified in code)

- Whole-box select (pointer down anywhere on the box, not just header);
  click empty graph deselects, drag-pan does not.
- Shift+scroll zoom; plain scroll untouched.
- Fit view toggle refits on panel resize; dragging/zooming turns Fit off.
- Collapse side panel / editor, sizes and panel side remembered
  (Settings, persisted).
- Node status: 3 lines, latest input / output-or-error / time.
- Pop-out windows sync project/file/tab, chat, drafts, and run state
  (below).
- Enter sends chat, Shift+Enter newline; spinners on waits; lean tabs
  with lightbulb tooltips; global rules with no selection; Draft new
  node/test/rule as proposals.

## Fixed in the top-bar round (2026-12-15, later)

- **Top bar.** Project, then Settings (opens the modal directly), then
  project/file. Run graph / Step / Reset later moved into the Debugger
  Graph chain panel, and Run unit tests / Check rules were removed as
  duplicates of their tab buttons (2026-12-16).
  The JSON input box later moved again (see below) to a closed
  **Sample input** collapsible by the graph actions; Run graph, Step,
  runtime rules, and Debugger still read the same stored value.
- **Class members are separate editable blocks.** The parser records
  member ranges; clicking a method inside a class edits just that
  method (Save method splices its range). Members carry their own
  description/properties and rules under `Class.member` metadata keys,
  and spec tests can target `test("Cat.meow", ...)` — the runner
  constructs the class and calls the method. Method ports still carry a
  method reference, not a callable, and constructors needing arguments
  are constructed with none for member tests.
- **Pop-out run-state sync.** Block results, failed block, test/rule
  results, step state, Debugger todos/error/output, error annotation,
  and recent console lines sync through localStorage with a stamp and
  echo guard. Outputs are JSON copies; live objects do not cross.
- **Exact line for load-time syntax errors.** Each file is compiled
  alone to find the bad one, then one line at a time is blanked until
  the file parses — that line is reported. Duplicate declarations
  across files point at the second declaration. Unclosed-brace errors
  no single line fixes report the file start.
- **Duplicate-name choice is explicit.** A graph-bar chip names the
  duplicate and which file runs (`⚠ same: runs b.js`), beside the
  console warning.

## Visual parity round (2026-12-15, screenshots compared)

Space screenshot vs standalone, item by item:

- **Inspector tabs.** Open: horizontal icon row across the panel top,
  like Space. Collapsed: vertical icon rail on the outer edge. The
  Left/Right panel setting is kept either way. Icons are Font Awesome
  Free solid; each carries the tab name plus its lightbulb text as a
  tooltip; the active view is highlighted; pop-out and collapse sit at
  the right end (open) or rail bottom (collapsed); clicking an icon
  while collapsed reopens that view.
- **Project tree nested like Space.** Folders, then files expandable to
  their blocks in one tree (the separate flat Blocks list is gone).
  Block rows show name, TYPE label, a magenta `N tests` badge, and the
  gold export arrow (filled when exported; cyan import arrow when the
  block can be imported into the open file). File rows show the
  language label, a magenta `tests: x.test.js` link when a companion
  test file exists, and a TEST badge on test files. Imports and data
  blocks are rows too. Search filters folders, files, nodes, and tests,
  expanding files with matching blocks. New file / New folder row with
  a delete icon sits above the search, like Space; the
  exported / imported into / tests legend sits under the heading.
- **Relationship wires.** The existing angular relationship rows
  (exported → importing file in gold, test file → tested block in
  magenta) now render under the tree with the legend, instead of in a
  separate Relationships section. They are labelled rows, not wires
  drawn between tree rows — exact row-to-row routing needs measured
  row positions and is left for a later round.
- **Graph top buttons.** Node / Class / Export / Import / Group with
  Space colours (Class violet, Export gold, Import cyan). Export acts
  on the selected block; Import opens the Project tree where the cyan
  arrows do the importing. File tabs carry magenta TEST badges.
- **Settings tabs.** The modal is tabbed: General (side panel, session,
  project skills), Agent (harness model, auto-fix), Providers,
  Shortcuts, Linting. One section at a time; Save settings / Save
  providers behaviour unchanged.
- **Editor whole-file block markers: skipped, on purpose.** Space shows
  generated `// — node #1 · name —` marker comments in whole-file view.
  In standalone the whole-file editor edits the real file text, so
  drawing markers means either writing them into the file (pollutes
  user code, fights lint-on-save and draft restore) or an overlay
  that shifts line alignment against the highlight layer and caret.
  Both are risky against working save/draft behaviour; left until the
  editor can render non-editable gutter annotations safely.
- **Top bar Node/Refresh (Space): not copied.** Semy's directed top bar
  (Project, Settings, actions) stands; Node lives in the graph bar,
  and standalone reloads files on save/run instead of a Refresh button.

## Live-test fix round (2026-12-15, later)

- **Drag files/folders in Project tree.** Rows drag onto folders or the
  project-root drop zone; drop target highlights; server `POST /api/move`
  refuses overwrites and folder-into-itself/descendant; tree, open file,
  and selection follow the move.
- **Tree kind icons.** Folder, file, test file, function, data, class,
  and import rows each carry a distinct Font Awesome icon and colour.
- **Unit tests grouped per block.** Magenta group headings with counts,
  pass/fail icons, durations, test file labels, summary counts, and
  Run selected / Run file / Run all beside Add test and draft-at-bottom.
  Results merge across scopes instead of replacing earlier runs.
- **Run input maps by parameter name.** Class blocks expose constructor
  inputs; a plain-object run input maps fields to parameters by name and
  is never stuffed whole into the first parameter on mismatch — the block
  fails plainly naming the fields it needs. Generic `input`/`data`/
  `options`/`props` parameters still receive the whole object.
- **Console label.** "Terminal (commands)" is now just "Terminal".
- **Unit tests spec cards.** The selected block's spec tests show as
  editable cards (title, Input JSON, Expected output JSON, Delete)
  under Run <block> / Add test, like Space, above the grouped results
  and draft box. Cards edit the existing `.test.js` spec calls in
  place (that is standalone's spec storage; project metadata has no
  test field), save on blur, refuse bad JSON with a plain error naming
  the field, and every run scope flushes edited cards first. Add test
  needs a selected block instead of writing the literal `blockName`
  placeholder, and old placeholder tests group under their file.
- **Sample input by the graph actions.** The run-input JSON left the
  Unit tests tab for a closed-by-default **Sample input** collapsible
  beside Node/Class/Export/Import/Group, tooltip explaining that
  wired values override it. Same stored value, same behaviour.

## Left, with reasons
- **Parser remains heuristic.** No AST: destructured declarations
  (`const {a} = obj`) produce no block, nested template literals inside
  `${}` can end a template early, TypeScript parses but does not run.
  A real language adapter is the fix, later.
- **Chat streaming, terminal PTY, MCP tools for the harness.** Out of
  scope this round, as agreed.

## Verification

- Node suite (proposals, graph, runner, specTests, chatTools, sidecar)
  — 42/42 pass, including member ranges, dotted member calls,
  syntax-error location, duplicate winner, and spec-card parse/edit/
  delete/append/validate/grouping. Wired into `npm test`.
- `npm run build` passes.
- No Go code touched; no Go toolchain in this environment, so
  `go test ./...` was not run.
- UI behaviour (step clicks, draft restore, chat restore, inline rename)
  is built and type-checked but not live-tested in a browser here;
  Semy's next run is the proof.

## Run panel round (2026-12-15, later)

- **Graph chain first block is kind-aware** (Debugger tab, under the Todo
  app when present; a selected block is a chain of one). A function gets one JSON field per parameter, prefilled
  from Sample input by name (a generic `input` parameter gets the whole
  sample). A class gets constructor fields plus a method picker
  (Constructor only, or each method); picking a method shows its
  parameter fields, and Run constructs the instance, calls the method,
  and shows instance state plus the return value. Selecting a member
  preselects that method. A data block just shows its value. Bad JSON
  names the field and nothing runs. Sample input still feeds Run graph
  for the whole file. (`runExample`, `exampleFieldTexts`,
  `parseExampleFields` in `src/runner.ts`.)

## Data used-by trace round (2026-12-15, later)

- **Data blocks trace where the value goes** (Debugger graph chain panel, under
  the value). **Used by** lists blocks that reference the data directly
  or receive it as a call argument (`greet(bob)` makes `greet` a
  consumer via `useBob`), class members separately, and test files
  labelled TEST but not run there. Order is dependency order, then
  file/block order; each row names its file, reference kind, and what
  it leads to. **Run consumers** runs each runnable consumer in that
  sequence, feeding the value into a matching/generic/single parameter
  or its matching fields, Sample input filling the rest, and shows
  output or error per consumer. (`findDataConsumers`,
  `runDataConsumers`, `consumerExampleValues` in `src/runner.ts`;
  string/comment mentions and same-named parameters do not count.)
- **Import blocks list importers**: other files importing the same
  module, with the names each brings in, test files labelled.
  (`findImporters`.)
- **Group selected lists members** with kind and file; **test file
  open lists its tests** with a Run tests in this file button and
  pass/fail results, both in the Debugger panel.
- Verification: node suite 46/46 pass, including a synthetic `bob`
  trace through `greet`/`useBob`/`announce`, a data consumer, a class
  member, a test file, shadowed-parameter and string-mention
  exclusions, consumer value mapping, and importers. `npm run build`
  passes. No live browser test here; the trace feel is Semy's next run.
