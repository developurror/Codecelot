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

- Pure calculation with a small domain: bounded exhaustive.
- Pure calculation with a large domain: generated cases with a wide
  domain and enough cases, then a model proof when the result has a
  closed form.
- Code with side effects (files, network, clock, randomness): static
  forbids for the forbidden call, runtime/generated checks for the
  value boundaries, and tests with fakes for behaviour. Do not claim
  proof over effects the model does not mention.
- Parsing and validation: generated cases over malformed inputs;
  the postcondition is "rejects or returns a valid shape", never
  "does not throw on the happy path".
- State machines: invariant plus generated sequences of operations;
  idempotence rules (`f(f(x)) == f(x)`) catch double-apply bugs.

## Performance: measure, then change

- Read `performance_report` before optimizing: calls, self-time
  average/total/p95, heat share, regressions, budget breaches. Read
  `network_performance` for per-route average, p95, max, calls, and
  errors. A block can be a problem because each call is slow or
  because it is called far more often; the numbers say which.
- Change one thing, re-run, compare against the baseline. Claim
  "faster" only with numbers from the same kind of run. Small
  differences are noise; say so.
- Watch call counts after a change: accidental repeated work (a
  lookup inside a loop, re-rendering a whole list, fetching in a
  getter) is the most common regression and the easiest to see.
- Prefer the boring fast shape: one pass instead of nested scans,
  a map/set lookup instead of searching a list in a loop, computing
  once outside the loop, avoiding copies of large data per call,
  and not allocating inside hot paths. State the cost in plain words
  ("this scans the list for every item, so doubling items quadruples
  the work") when you flag it.
- Never trade correctness for speed silently. If a faster shape
  weakens a rule, say which rule and let the user decide.
- Performance rules are rules too: when a budget matters, state it
  ("this block stays under 5 ms in this scene") and check it against
  the audit after changes.

## Common bug practices to avoid

- **Mutating inputs.** Changing the caller's data surprises every
  other holder. Copy before sorting or editing, or state the mutation
  in the description and a rule. An invariant over `old` catches it:
  the input after the call still equals `old`.
- **Off-by-one and boundary slips.** Empty, one element, first, last,
  maximum, and one past maximum are where code breaks. Put them in
  the domain, not just in one example test.
- **Silent failure.** Catching an error and returning a plausible
  default hides bugs. Fail loudly or return an explicit error shape;
  never let a fallback look like success.
- **Trusting outside data.** Network, file, and user input are
  untrusted until validated at the boundary. Validate once, at the
  edge, then let inner blocks assume the precondition.
- **Floating point for money and counts.** Use integer minor units
  (cents) and compare with a tolerance only where approximation is
  truly intended.
- **Time and randomness inside logic.** Pass the clock and the seed
  in as inputs so tests and generated cases can replay exactly.
- **Shared mutable state.** Module-level caches and globals make
  order matter. Keep state in one named place with an invariant, or
  pass it explicitly.
- **Duplicated logic.** Two copies of one rule drift apart. One
  block, called from both places, with the rule on that block.
- **Vague names and giant blocks.** A name should say what the value
  is; a block should do one thing. If you cannot state its
  postcondition in one line, it probably does two things.
- **Changing the test to fit the code.** When a test or rule fails,
  first decide whether the code or the expectation is wrong. Editing
  the expectation is a requirements change; surface it as one.
- **Unbounded work on user-sized input.** Loops, recursion, and
  retries need a stated limit and a rule or test at that limit.
- **Secrets in code or logs.** Keys live outside the project; never
  write one into a file, a rule, a test fixture, or a log line.

## Consistency

- Match the project's existing names, shapes, and error style before
  inventing new ones. Read neighbouring blocks first.
- One shape per concept: if errors are `{ ok: false, error }` in one
  block, they are that everywhere, so callers and rules can rely on it.
- Keep descriptions, tests, and rules beside the block they describe;
  when behaviour changes, update all three in the same change.
- Prefer plain data crossing block boundaries (objects, lists,
  numbers, strings) over class instances and callbacks, so the graph,
  generated cases, and contracts can see the values.

## Working loop

1. Inspect: `list_blocks`, `read_block`, `list_rules`, `rule_templates`, `list_tests`,
   `performance_report` for the area you will touch.
2. State the boundary as a rule before or with the code, at the
   strongest level the block allows.
3. Write the smallest change that satisfies it.
4. Check: `run_tests`, `check_rules`, and `run_chain` when blocks
   feed each other. Read counterexamples; shrink already happened.
5. Measure when speed could move: compare against the baseline.
6. Report honestly: what held, at what level, on what domain or seed,
   and what is still not checked.
