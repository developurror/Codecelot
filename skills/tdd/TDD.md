---
name: tdd
description: Build from agreed minimum specs and limits. Read before creating or changing a feature, component, or behaviour.
---

# Tests and rules first

Tests state the minimum the user asked for: what must work. Rules
state limits: what must never happen. Write both before code, so
the code has a target instead of only a description.

## Before coding: settle the contract

Inspect the project and existing tests/rules first. From the prompt,
separate **minimum specs (tests)** — behaviour, inputs/outputs,
states, layout, errors, acceptance cases — from **limits (rules)**
— forbidden behaviour, bounds, invariants, security/privacy and
performance limits, things never to change or delete.

If a material spec/limit is missing or ambiguous, ask before
coding: one short list, only questions that could change the
result, with likely defaults. Example: "Specs: title/image/
description; 3 columns desktop, 1 mobile. Limits: no overflow or
lost title. Anything else it must do or never do?" If the prompt
answers these, state the contract briefly and proceed. A tiny
clear fix needs only a regression test and any obvious rule.
Label assumptions; never present an invented requirement as the
user's. If corrected, update tests/rules first.

## Write checks first

1. Add failing tests for the minimum specs. Native tests go in the
   matching file beside the source (`CardGallery.vue` ->
   `CardGallery.test.ts`; plain JS -> `.test.js`), never inside the
   component/source or in-source `import.meta.vitest`, unless
   `testPlacement` says the project already uses that style. Use
   the detected/chosen suite and assertions (`expect(...)` for
   Vitest/Jest); `assertTrue` is only for Codecelot's `.test.js`
   harness. Never guess the runner: `list_native_tests`, then
   `run_native_tests`.
2. Add rules for limits at the strongest honest level: static,
   runtime, generated cases, bounded exhaustive, or proof checked
   (model/code subset). Follow bundled `RULE.md` for kinds,
   domains, scope, and structured sending. A promise the checker
   cannot express stays a test or plainly not checked; never fake
   a rule for it.
3. Run new tests/rules before coding when possible; say if a test
   already passes (may not test new behaviour) or a rule already
   holds (may still guard a limit).
4. Smallest code satisfying both; then native/Codecelot tests,
   `check_rules`, and matching type/lint/build checks.

## Example: card gallery

"Cards with title, image, description; 3 columns desktop, single
column mobile." Tests first: each card renders title/image/
description; empty list shows the agreed state; layout gives 3
columns at desktop width and 1 at mobile (component test for
structure, preview for real layout). Rules/limits: no card
overflow, images keep aspect ratio, no duplicate ids, no
horizontal page scroll. Make checkable parts rules (a pure layout
helper's columns stay 1..3); visual parts are observed in preview,
not proved.

## When checks fail

Decide whether code, test/rule, or requirement is wrong. Fix code
that misses the agreed contract. Never weaken a test or rule just
to go green; changing one is a requirements change — surface it
and get agreement. Read counterexamples (location/input), fix that
case, re-run the whole check.

## Report honestly

Report the contract, tests/rules added, commands actually run, and
labelled results: passed tests are examples, generated cases are
not proof, bounded exhaustive covers only its domain, proof
checked only its model/code subset, not checked yet means exactly
that. Name anything unverified (for example real mobile layout).
