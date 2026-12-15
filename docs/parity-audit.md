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
  back to project file + line. Run graph, unit tests, Preview, and stepping
  annotate the real failing line in the editor (no stack in the editor;
  stack stays in the side panels). V8/Chromium frame format; other engines
  fall back to the block's first line.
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
- **Preview rename inline.** Rename edits in place (Enter/Save, Escape/
  Cancel) instead of `window.prompt`.
- **Preview toast duration/status from the node.** `durationMs` and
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
- Pop-out windows sync project/file/tab; now also chat and drafts
  (above). Run state still does not sync (see below).
- Enter sends chat, Shift+Enter newline; spinners on waits; lean tabs
  with lightbulb tooltips; global rules with no selection; Draft new
  node/test/rule as proposals.

## Left, with reasons

- **Class members as separate editable blocks with own tests/rules.**
  Members show inside the class view and clicking edits the whole class.
  Separate member blocks need parser member ranges plus metadata keys per
  member — a bigger round, not a parity patch. Method ports still carry a
  method reference, not a callable.
- **Pop-out run-state sync.** Chat and drafts sync; block results, step
  state, and Preview state do not. Needs a shared run-state channel
  design, not localStorage dumps of live results.
- **Exact line for load-time syntax errors.** V8 gives no frame for
  `new Function` syntax errors, so a syntax error or duplicate `const`
  across files reports the message without a line. The duplicate-name
  warning covers the common duplicate case before you run.
- **Parser remains heuristic.** No AST: destructured declarations
  (`const {a} = obj`) produce no block, nested template literals inside
  `${}` can end a template early, TypeScript parses but does not run.
  A real language adapter is the fix, later.
- **Chat streaming, terminal PTY, MCP tools for the harness.** Out of
  scope this round, as agreed.

## Verification

- `node --test src/proposals.test.mjs src/graph.test.mjs src/runner.test.mjs`
  — 19/19 pass (new `src/runner.test.mjs`: template/regex parser cases,
  class members, async/arrow/imports, line-preserving strip, stack
  mapping to file+line, duplicates, step order, class construction,
  function-style tests). Wired into `npm test`.
- `npm run build` passes.
- No Go code touched; no Go toolchain in this environment, so
  `go test ./...` was not run.
- UI behaviour (step clicks, draft restore, chat restore, inline rename)
  is built and type-checked but not live-tested in a browser here;
  Semy's next run is the proof.
