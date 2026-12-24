---
name: rule
description: How to write clean, safe, fast code in Codecelot and turn its boundaries into rules the checker can actually check. Read this before writing or changing code, tests, or rules.
---

# Rules for clean, safe, fast code

Tests answer "does it do what I want in these cases?" Rules answer
"can it ever do something I do not want?" Write both. A change is
done when its boundaries are stated, checked at the strongest honest
level, and measured when speed matters.

## The honest ladder of checks

Never upgrade a label. From weakest to strongest:

1. **Static check** — the code text contains or avoids something. It
   catches direct calls only; an indirect call through another block
   can slip past.
2. **Runtime check** — held on the inputs actually run.
3. **Generated cases** — held on many generated inputs from a stated
   domain, with a seed so failures replay. Stronger than examples,
   still not a proof. A failure comes back shrunk to a small
   counterexample: fix that case, then re-run the whole rule.
4. **Bounded exhaustive** — held on *every* combination in a small
   stated domain. Complete inside that domain, silent outside it.
   Say the domain when you claim it.
5. **Proof checked (model)** — Z3 found no counterexample to the
   stated result model. That proves the model, not yet the code
   body. The drift guard compares model and block on generated
   cases (saved counterexamples first): agreement earns "+ generated
   drift guard", disagreement is **model drift** (stale model), and
   proof with no drift comparison is not a pass.
6. **Proof checked (code subset)** — a simple pure JS/TS/Vue body
   translated to SMT automatically; Z3 proved it. Mathematical
   numbers only (no loops/effects/imports/async/float edges);
   outside the subset the refusal is named and rung 5 applies.

"Not checked yet" is a real answer. Say it plainly instead of
implying safety you did not measure.

## Writing a contract rule

A contract has three clauses and a domain:

- **Precondition (`pre`)** — what the caller must make true. Cases
  that break it are discarded, not counted against the block. Put
  input validity here: ranges, non-empty, sorted, known enum values.
- **Postcondition (`post`)** — what the block guarantees on return,
  assuming the precondition held. Write it over `result` (also
  `output`), the input names, and `old` (the input before the call).
- **Invariant** — what must hold before and after every call: the
  standing promise of a data shape, like a balance never negative or
  a list always sorted. It is checked on the input and on the result.
- **Domain** — JSON naming each input's values or range, for example
  `{"score":{"min":-50,"max":150},"name":{"values":["","a","long"]}}`.
  Typed specs cover text, lists, records, and operation sequences:
  `{"type":"string","alphabet":"abc","minLength":0,"maxLength":12}`,
  `{"type":"array","items":{"min":-5,"max":20},"minLength":0,"maxLength":6}`,
  `{"type":"object","fields":{"balance":{"min":0,"max":100}}}`,
  `{"type":"sequence","operations":{"values":["add","remove"]},"minLength":0,"maxLength":8}`.
  Generated cases draw from it; bounded checking enumerates it.
  Include the edges: empty, zero, negative, maximum, one past maximum.
  Counterexamples are saved on the rule and replayed first, so a
  found failure becomes a permanent regression case; clear them in
  the rule card only when the rule's meaning changed.
- **Model** (proof fallback) — the result as an expression, for
  example `result == min(100, max(0, score))`. Omit it when the body
  is simple pure JS/TS/Vue: the body translates itself. State it for
  loop/effectful bodies and Python/Go/Rust.

Expressions are small and safe on purpose: arithmetic, comparisons,
`&&`, `||`, `!`, field access, and `length()`, `abs()`, `min()`,
`max()`, `sum()`, `sorted()`, `unique()`, `contains()`,
`startsWith()`, `endsWith()`. No other calls, no assignment. Start
from a template (`rule_templates`: range, conservation, idempotence,
sorted, no-duplicates, never-deletes, sequence-state,
string-boundary) and adjust its bounds and domain to the block; a
template is a starting point, not a claim. If a rule needs more,
split the block or state the rule at the level the expression can
say.

Good rules are falsifiable: a concrete input could break them.
Prefer boundaries that must never break (ranges, totals conserved,
nothing deleted, order kept, no duplicate ids) over rules restating
the implementation; those break on every refactor.

One rule, one promise. When a counterexample appears, decide which of
three things is wrong before editing: the code, the rule, or the
domain. Never weaken a rule just to make a run green; that deletes
the safeguard the user asked for. Propose rule changes visibly.

## Sending a rule to Codecelot

A rule is structured data, not a sentence. **Never send only a plain
sentence** ("the page result is never below 1"): without `kind` and
its fields the checker has nothing to check and the honest result is
"not checked". The sentence goes in `text`/`newCode`; the check lives
in the `rule` object. Propose it with `file: ".codecelot/rules"`,
`mode: "append"` (`propose_change` or draft). Accepting stores it in
`.codecelot/project.json`, lists it, and checks it at once. Never
write those paths as files yourself.

### Scope: project or block

- **Project** (omit `blockName`): whole-project promises, above all
  static text rules. A project contract only checks blocks whose
  inputs match the domain exactly — a `page` domain never runs on
  `input`/`data`/`options`/`props`/`user` unless the domain names
  that input; no match is not checked. A project proof code-proves
  exact-input blocks; with none, a model alone never passes.
- **Block** (`blockName` set): result/domain/model rules. Read the
  block first so domain keys are its real inputs. Pure TS/Vue runs
  in the agent container; imports/side effects are not checked.

### Required fields by kind

Every rule: `text`, `kind`. Plus: `static-forbids`/`static-contains`
need `pattern` (empty checks nothing); `generated-no-throw` needs
`domain`, `cases`, `seed`; `contract-generated`/`contract-bounded`
need `post` (or `invariant`) and `domain` for every input used, `pre`
when inputs are the caller's problem, generated also `cases`/`seed`,
optional `model` adds the drift guard; `contract-proof` needs `post`
and `domain` (model only outside the code subset). `language`
(javascript/typescript/vue/python/go/rust) scopes checking to
matching files; foreign promises (uint in JS, nil in Rust) error.

### Examples

Simple, project scope:

```json
{"title":"No console.log","file":".codecelot/rules","mode":"append","newCode":"No console.log in production code.","rule":{"text":"No console.log in production code.","kind":"static-forbids","pattern":"console.log","enabled":true}}
```

Generated, block scope — domain includes the breaking edge `page: 0`:

```json
{"title":"Page at least 1","file":".codecelot/rules","mode":"append","blockName":"loadFeed","newCode":"Page result never below 1.","rule":{"text":"Page result never below 1.","kind":"contract-generated","post":"result >= 1","domain":{"page":{"min":0,"max":200}},"cases":100,"seed":1,"enabled":true}}
```

Proof, block scope — domain reaches past both bounds:

```json
{"title":"Clamp 0..100","file":".codecelot/rules","mode":"append","blockName":"clampScore","newCode":"Clamped score stays 0..100.","rule":{"text":"Clamped score stays 0..100.","kind":"contract-proof","post":"result >= 0 && result <= 100","domain":{"score":{"min":-200,"max":300}},"cases":100,"seed":1,"enabled":true}}
```

Adapt names/bounds to the real block; never copy `page`/`score` onto
a block without that input. Definitions validate first: empty project
domain or clause/model names outside it (leftover `score`/`balance`)
block checking and Accept; `propose_change` returns plain fixes.

### Verify the check result

After Accept, `list_rules` to confirm kind/fields/scope/enabled as
sent, then `check_rules` and report the verdict: held (at what
level, domain, seed), broken (read `locations` file/line/snippet
and the counterexample; decide code,
rule, or domain), or not checked (a field or scope is wrong — fix
and re-check, never report it as working).

## Choosing the check level

- Pure calculation, small domain: bounded exhaustive. Large
  domain: generated cases, then model proof if closed form.
- Side effects (files, network, clock, randomness): static forbids
  for forbidden calls, runtime/generated for value boundaries,
  tests with fakes for behaviour. No proof over unmentioned effects.
- Parsing/validation: generated malformed inputs; postcondition is
  "rejects or returns a valid shape".
- State machines: invariant plus generated operation sequences;
  idempotence (`f(f(x)) == f(x)`) catches double-apply bugs.

## Performance: measure, then change

- Read `performance_report` before optimizing: calls, self-time
  average/total/p95, heat share, regressions, budget breaches.
  `network_performance` gives per-route average, p95, max, calls,
  errors. A block may be slow per call or called too often; the
  numbers say which.
- Change one thing, re-run, compare with baseline. Claim "faster"
  only with numbers from the same kind of run; small differences
  are noise. Watch call counts: repeated work (lookup in a loop,
  re-rendering a list, fetching in a getter) is the common
  regression.
- Prefer one pass over nested scans, map/set lookup over repeated
  searching, compute once outside loops, avoid copies/allocations
  in hot paths. State cost plainly when flagging it.
- Never trade correctness for speed silently; if a faster shape
  weakens a rule, say which and let the user decide. State budgets
  as rules and check them after changes.

## Common bug practices to avoid

- **Mutating inputs** surprises other holders. Copy before sorting
  or editing, or state it in description and rule (`old` invariant).
- **Off-by-one/boundaries:** empty, one, first, last, maximum, one
  past maximum belong in the domain, not one example.
- **Silent failure:** catching an error and returning a plausible
  default hides bugs. Fail loudly or return an explicit error.
- **Trusting outside data:** validate network/file/user input once
  at the boundary; inner blocks may then assume the precondition.
- **Floats for money/counts:** integer minor units; tolerance only
  where approximation is intended.
- **Time/randomness in logic:** pass clock/seed as inputs so cases
  replay exactly. **Shared mutable state** makes order matter:
  one named place with an invariant, or pass it explicitly.
- **Duplicated logic** drifts: one block, called from both places.
  **Vague names/giant blocks:** if the postcondition needs more
  than one line, split the block.
- **Changing tests to fit code** is a requirements change; surface
  it. **Unbounded work** on user-sized input needs a stated limit
  checked at that limit.
- **Secrets** never go in code, fixtures, rules, or logs.

## Consistency

- Match existing names, shapes, and error style; read neighbouring
  blocks before inventing new ones. One shape per concept.
- Keep descriptions, tests, and rules beside the block; update all
  three in the same change when behaviour changes.
- Prefer plain data across block boundaries (objects, lists,
  numbers, strings) over instances/callbacks, so graph, generated
  cases, and contracts can see values.

## Working loop

1. Inspect blocks/rules/tests/performance for the area.
2. State the boundary as a rule before or with the code, strongest
   honest level. For new features, bundled `TDD.md` settles specs
   (tests) and limits (rules) with the user first.
3. Smallest change satisfying it.
4. Check with `run_tests`, `check_rules`, `run_chain` as fits.
   Only a failing check sends you back, and only to fix what it
   names; a passing check ends the loop — do not re-inspect,
   re-decide, or re-check a finished step.
5. Measure when speed could move; compare with baseline.
6. Report once what held, level/domain/seed, and what is not
   checked.
