# Proof system: rules a checker can actually check

This document follows the project documentation rule: each feature is
explained as **what it is → how it is made → why this way and not
another → pros and cons → when another way would make more sense**.
Terms are defined in plain words where they are first used.

The idea in one line: tests check the cases someone thought of; rules
state what must never happen, and the checker hunts for a case that
breaks them — by generating cases, by trying every case in a small
domain, or, at the top of the ladder, by asking a solver to prove no
breaking case exists — for a translated code body when the body is
simple and pure, otherwise for a stated model.

---

## The honest ladder

### What is it?

Every rule result carries a label saying how strong the check was.
From weakest to strongest:

1. **Static check** — the code text contains or avoids something,
   without running it.
2. **Runtime check** — the rule held on the inputs actually run.
3. **Generated cases** — the rule held on many generated inputs from
   a stated domain. A *domain* is the set of inputs the rule claims
   to cover, written as values or ranges per input.
4. **Bounded exhaustive** — the rule held on *every* combination in
   a small domain. Complete inside that domain, silent outside it.
5. **Proof checked (model)** — a solver (Z3) proved no input in the
   domain can break the postcondition *for the stated result model*.
   A *model* here is the result written as an expression, for example
   `result == min(100, max(0, score))`. It proves the model, not yet
   the code body — the label says so. When the model also matches the
   actual block on generated cases, the label becomes **proof checked
   (model) + generated drift guard**. A model that disagrees with the
   block is **model drift (generated cases)**: a stale-model failure,
   even when Z3 proved the model. Proof with no drift comparison is
   not a pass for the code.
6. **Proof checked (code subset)** — the block body itself, when it
   is a simple pure JavaScript/TypeScript/Vue function, was translated
   to the obligation automatically and Z3 proved no domain input can
   break the postcondition. The label names the subset because the
   translation covers mathematical numbers, not full JavaScript
   semantics (no loops, effects, imports, async, mutation, or IEEE
   floating-point edge cases). A body outside the subset falls back
   to rung 5, with the refusal reason on the result.

**Not checked yet** is also a label. A rule that could not be checked
(missing domain, bad expression, no solver, every case discarded by
the precondition) says so instead of passing quietly.

### How is it made?

One rule record holds the plain-language promise plus how it is
checked. Contract rules add three clauses and a domain:

```json
{
  "text": "The final score is always between 0 and 100.",
  "kind": "contract-generated",
  "pre": "score >= 0",
  "post": "result >= 0 && result <= 100",
  "invariant": "",
  "domain": "{\"score\":{\"min\":-50,\"max\":150}}",
  "seed": 1,
  "cases": 100
}
```

- A *precondition* (`pre`) is what the caller must make true. Cases
  that break it are discarded, not counted against the block: a
  precondition failure is the caller's bug.
- A *postcondition* (`post`) is what the block guarantees on return,
  assuming the precondition held. It is written over the input names,
  `result` (also `output`), and `old` (the input before the call).
- An *invariant* must hold before and after every call: the standing
  promise of a data shape, checked on the input and on the result.

Before any code runs, the definition itself is validated
(`validateRuleDefinition` in `src/proof.ts`). A poorly defined rule is
**not checked**, with each problem and a plain fix named, instead of
manufacturing a held/broken verdict: an empty project domain, clause
or model identifiers outside the domain (the classic leftover-template
rule — `pre: score >= 0`, `invariant: balance >= 0`, `domain: {}` on a
page promise), a missing postcondition/invariant, a proof model missing where the
code body cannot be translated,
`result` in a precondition, contradictory bounds, a precondition no
domain case can satisfy, and type mistakes like `length(score)` on a
numeric domain. Warnings do not block checking: a clamp model whose
bounds disagree with the postcondition, an unused project domain input
that narrows matching, or stale saved counterexamples. The Rules tab
shows the same issues live on the card; agent drafts show them on the
proposal card and definition errors block Accept (`propose_change`
refuses them with the fixes so the agent can redraft). `list_rules`
and `check_rules` return `validationIssues` for the same reason.

Expressions use a small safe language (`src/proof.ts`): arithmetic,
comparisons, `&&`, `||`, `!`, field access, and `length()`, `abs()`,
`min()`, `max()`, `sum()`, `sorted()`, `unique()`, `contains()`,
`startsWith()`, and `endsWith()`. There is no `eval` and no other
calls, so a rule can never run arbitrary code. The subset SMT-LIB
can state is translated for the solver; the rest is refused plainly
for proof and stays with generated/bounded cases. SMT-LIB is the
standard text format solvers read; a *solver* is a program that
decides whether a set of logical constraints can all be true at once.

Domains can name more than numbers:

```json
{
  "name": { "type": "string", "alphabet": "abc XYZ", "minLength": 0, "maxLength": 12 },
  "items": { "type": "array", "items": { "min": -5, "max": 20 }, "minLength": 0, "maxLength": 6 },
  "account": { "type": "object", "fields": { "balance": { "min": 0, "max": 100 }, "open": { "type": "boolean" } } },
  "operations": { "type": "sequence", "operations": { "values": ["add", "remove", "reset"] }, "minLength": 0, "maxLength": 8 }
}
```

A *sequence* domain generates ordered operation lists for state
machines. Generated cases sample typed domains by structure (huge
domains are never listed value by value); bounded checking
enumerates them under the same combination cap.

### Why this way and not another?

Requiring full proof for every rule was rejected: most code touches
files, networks, clocks, and user interfaces, where proof is not
practical today, and an unusable safeguard protects nothing. Tests
alone were also rejected: they sample the cases someone imagined,
while the dangerous failure is the case nobody imagined. The ladder
keeps one rule format and lets each rule be checked as strongly as
its block allows, with the strength printed on the result.

### Pros and cons

Pros: one format from quick check to proof; labels never overclaim;
a rule can climb the ladder later without being rewritten. Cons: a
weak label can still be misread as safety by a hurried reader, and
writing a good domain takes thought.

### When another way would make more sense

For a safety-critical calculation core, require the top rung (proof,
ideally over the code itself, see the plan below) and treat weaker
labels as failures. For a throwaway script, a static check or no rule
at all is honest enough.

---

## Generated cases with shrinking

### What is it?

The checker generates inputs from the domain — boundaries first
(first, last, neighbours, middle), then seeded random draws — runs
the block on each, and checks the clauses. The *seed* makes the run
repeatable: same seed, same cases. When a case breaks the rule, it is
a *counterexample*, and the checker *shrinks* it: it keeps replacing
parts with simpler values (numbers toward 0, strings shorter, lists
with pieces removed) while the failure survives, so the report shows
the smallest failing case it found instead of a large random one.

### How is it made?

`generatedInputs`, `shrinkCandidates`, and `shrinkCounterexample` in
`src/proof.ts`; the runner (`checkContractRule` in `src/runner.ts`)
runs each case, counts discards, and attaches evidence to the result:
level, cases run, discards, seed, and the shrunk counterexample plus
the original. This is the property-based testing shape from
QuickCheck and Hypothesis: state a property, generate inputs, shrink
failures.

A failing input is saved on the rule (`savedCounterexamples`, newest
20) and **replayed first** on every re-check, exactly as saved, so a
fixed bug stays fixed and a returning bug is caught before sampling
starts. Saved cases that pass are counted in the result detail. The
Rules tab shows the saved inputs and can clear them; `list_rules`
returns them to the agent.

### Why this way and not another?

Hand-written examples only cover imagined cases. Pure random inputs
without boundaries miss the edges where bugs live. A failure reported
as one huge input is hard to act on; the shrunk case usually names
the bug directly (for example `score: 101` for a clamp that returns
101 above 100).

### Pros and cons

Pros: finds unimagined cases, replays exactly, reports small
failures. Cons: still sampling — a rare breaking case can be missed,
and the domain is only as honest as whoever wrote it.

### When another way would make more sense

When the domain is small enough to enumerate, bounded exhaustive is
strictly stronger. When the result has a closed form, a model proof
covers the whole domain at once.

---

## Bounded exhaustive checking

### What is it?

Every combination in the domain is tried, up to a cap of 10,000
combinations. Inside that domain the result is complete: if it held,
no input in the domain breaks it.

### How is it made?

`domainSize` counts the space without building it; over-cap domains
are refused plainly with the size, never silently sampled.
`boundedInputs` enumerates the combinations and the same contract
case runner checks each one.

### Why this way and not another?

Sampling a small domain wastes the chance to be certain. Enumerating
a large domain would hang the editor, so the cap is explicit and the
refusal names the two honest options: narrow the domain or use
generated cases.

### Pros and cons

Pros: certainty inside the domain, no seed luck. Cons: domains grow
multiplicatively — three inputs of 100 values each is a million
combinations — so it fits small, sharp domains (enums, flags, small
ranges), not wide numeric spaces.

### When another way would make more sense

Wide numeric domains belong to generated cases or a model proof.
State machines with long operation sequences belong to generated
sequences with an invariant: use a sequence domain plus a state
input, and state the standing promise as the postcondition.

---

## Proof obligations and Z3

### What is it?

A *proof obligation* is the exact question a solver must answer:
assuming the domain, the precondition, the invariant, and the stated
result model, can the postcondition fail? The obligation is exported
as SMT-LIB text the user and agent can read. Z3 answers:

- `unsat` — no counterexample exists for the model. Only this earns
  the **proof checked (model)** label.
- `sat` — a counterexample exists; the model values are reported.
- `unknown` or unavailable — not checked, said plainly.

### How is it made?

`proofObligation` in `src/proof.ts` translates the contract
expression to SMT-LIB for numbers, booleans, strings (length,
alphabet, contains/prefix/suffix), object fields, and array/sequence
lengths. Whole arrays/objects/sequences, `sum()`, `sorted()`,
`unique()`, and `result2` are refused plainly for proof; those rules
stay with generated/bounded cases. An invariant over `result` is
part of the goal, never an assumption. The server endpoint
`POST /api/proof/check` (`server/proof.go`) runs the bundled Z3
(MIT-licensed, installed in the server image) with no shell, a size
cap, and a timeout. The Rules tab shows the obligation text under
the result. Agents get the same evidence through `check_rules`, and
`proof_obligation` exports obligations without checking them.

### Why this way and not another?

The alternative at the top of the ladder is a proof assistant such
as Lean, where a human or agent writes a proof term and a small
kernel checks it — the Bend model, where laws are stated once and
the compiler demands a proof. That proves the actual code, which is
stronger, but it needs the code modelled in the proof language,
which Codecelot cannot do for arbitrary project code yet. Z3 over a
stated model is the honest intermediate rung: automatic, fast, and
clearly labelled as proving the model. Dafny shows the mature form
of this idea: preconditions, postconditions, and invariants written
beside the code, translated to verification conditions, and
discharged by Z3.

### Pros and cons

Pros: covers the whole stated domain at once; counterexamples come
back as concrete values; the obligation is readable and portable to
any SMT solver. Cons: the model can drift from the code, so the
proof can protect the wrong thing (the drift guard below samples
that gap; it does not close it); only part of the expression
language translates; solver answers can be `unknown` on hard
questions.

### When another way would make more sense

When a block is a pure calculation core that must not break, model
it in a proof language (Lean/Bend-style laws) and check the proof
against the code's semantics. When the block's behaviour is mostly
side effects, generated cases plus static forbids say more than a
model of the return value.

---

## Model drift guard, saved counterexamples, and templates

### What is it?

The *drift guard* compares the stated model with the actual block:
saved counterexamples replay first, then generated cases from the
domain run the block and the model side by side. If they disagree,
the result is a stale-model warning and a failure — the proof
protects the model, not this code — even when Z3 proved the model.
If they agree on the sampled cases, the proof label gains
"+ generated drift guard". If no comparison was possible (project
rule, impure block, every case discarded), the proof result is
not a pass and says the model was not compared with code. The same
guard runs inside generated/bounded contract rules that state a
model.

*Rule templates* are one-click contract shapes in the Rules tab and
through the agent `rule_templates` tool: range, conservation,
idempotence (the checker applies the block twice and compares
`result` with `result2`), sorted, no-duplicates, never-deletes,
sequence-state, and string-boundary. A template names the selected
block's first input and is an editable starting point, not a claim:
bounds and domains must be adjusted to the block.

### How is it made?

`runDriftGuard` and `driftCase` in `src/runner.ts` reuse the domain
generator, precondition discards, shrinking, and saved-counterexample
replay. Evidence carries the drift status, cases run, replayed
count, model result, actual result, and the warning text. The Rules
tab persists new input counterexamples into rule metadata (capped at
20) after each check, including agent `check_rules` runs, and shows
drift status and warnings under each result. Templates live in
`src/proof.ts` (`ruleTemplates`, `ruleFromTemplate`) with a mirrored
read tool in `server/ruletemplates.go`.

### Why this way and not another?

Proving the model alone was the known weak point: a correct proof of
a stale model is false comfort. Requiring code-level proof for every
block is not practical yet, so the guard samples the model/code gap
with the same generated cases and labels exactly that strength.
Saved counterexamples turn each found failure into a permanent
regression case instead of seed luck. Templates make the common
boundary shapes cheap enough that rules actually get written.

### Pros and cons

Pros: stale models fail loudly; proof passes now mean model proved
*and* model matched sampled code; failures accumulate as replayable
evidence. Cons: drift sampling can miss a rare mismatch; saved cases
can go stale when a rule's meaning changes (clear them in the card);
templates can be added thoughtlessly with wrong bounds.

### When another way would make more sense

For a pure core that must not break, code-level proof adapters (next
step) replace sampling the gap. For a block with heavy side effects,
skip the model and use static forbids plus generated contract cases
over its value boundaries.

---

## Pure TypeScript and Vue blocks

### What is it?

Contract generated, bounded, and drift-guard cases can now run a
pure function written in TypeScript or in a Vue file, not only plain
JavaScript in the editor. *Pure* means the result depends only on
the inputs and nothing else changes: no network, files, clock,
randomness, shared state, or input mutation. A block that uses an
import or a side effect is **not checked yet**, with the exact
reason named — it is never quietly passed, and running the whole
app does not change that.

### How is it made?

The editor sends the block's file text (unsaved edits included) and
a batch of JSON inputs to `POST /api/agent/pure-blocks`, which the
server forwards to the agent container sidecar
(`agent/pure-blocks.mjs`). There, the bundled TypeScript compiler
parses the file — for Vue, only the `<script>` sections — and the
adapter keeps the named function plus the same-file pure helpers and
constants it uses. Type-only imports are fine; value imports,
Vue reactivity (`ref`, `computed`, lifecycle), `this`, async,
`fetch`, `console`, `Math.random`, assignments to shared state, and
mutating methods on inputs are refused before anything runs. The
kept slice is transpiled (types stripped) and run on each input in
a fresh context with no console, process, require, fetch, or
timers, under a per-call time cap. Project contract rules only
aggregate blocks whose inputs match the rule domain exactly, so a
`page` rule does not run against every function in the project —
not against a generic `input`/`data`/`options`/`props` parameter
and not against an unrelated `user` parameter; those blocks match
only when the domain itself names that input. Saved counterexamples
whose keys no longer match the domain are stale: they are not
replayed and are cleared from the rule on the next check. When
nothing matches, the result says which inputs were sought.

```ts
// Runs: pure, same-file helper only.
function cap(score: number) { return Math.min(100, score); }
export function clampScore(score: number) { return Math.max(0, cap(score)); }

// Not checked: the import is named in the reason.
import { api } from "./api";
export function loadPage(page: number) { return api.get(`/feed?page=${page}`); }
```

### Why this way and not another?

Running the whole project and calling into it was rejected: imports
execute arbitrary project code, component state makes results
depend on more than the inputs, and a contract case must be
repeatable from its JSON input alone. Extracting the pure slice
keeps cases repeatable and the container boundary intact. The
purity check is deliberately conservative — it refuses some blocks
a person could prove pure — because a false "held" is worse than an
honest "not checked".

### Pros and cons

Pros: palette-like TypeScript/Vue functions get generated, bounded,
and drift checks today; refusals name the import or side effect to
fix or extract. Cons: only same-file helpers are followed, results
must be plain JSON data, async blocks are refused, and the agent
container must be running.

### When another way would make more sense

For behaviour that is mostly effects (fetching, rendering), test
the running app and use static forbids plus contract rules on the
pure calculation extracted from it. Extracting that pure core is
usually the right move anyway: it is the part a rule can protect.


## Code-body proof adapter

### What is it?

A `contract-proof` rule no longer needs a hand-written model when the
block is a simple pure JavaScript, TypeScript, or Vue function: the
checker translates the function body itself into the result
expression Z3 proves, and the result is labelled **proof checked
(code subset)**. The subset is branches (`if`/`else`, ternary,
`switch`, early returns), locals and assignments, arithmetic and
comparisons, boolean logic, `Math.min`/`max`/`abs`, string
length/search, object field reads and object-literal returns, and
same-file pure helpers and constants inlined. Type annotations are
stripped, Vue `<script>` sections are read, and class methods work.
Project proof rules code-prove every block whose inputs match the
domain exactly; all of them must hold for the code-subset label.

```ts
export function clampScore(score: number) {
  if (score < 0) return 0;
  if (score > 100) return 100;
  return score;
}
// Translated automatically, no model field needed:
// result == ((score < 0) ? 0 : (((!(score < 0)) && (score > 100)) ? 100 : score))
```

### How is it made?

`src/codeProof.ts` is a small symbolic translator: it parses the
body, runs it symbolically (each variable holds an expression, not a
value), folds branch returns into one conditional expression, and
hands that expression to the same `proofObligation` SMT export the
model path uses. Division needs a denominator the domain proves
nonzero; `%` needs a never-negative left side and positive right
side, because JavaScript remainder differs from SMT `mod`. Loops,
imports, unknown calls, callbacks, `this`, mutation, template
literals, async, truthiness conditions, and loose-equality coercion
refuse with the exact reason. A refusal falls back to the stated
model plus drift guard when a model exists, and is **not checked**
with the reason and fix when it does not. `sat` is broken with the
solver counterexample; no solver is not checked. Evidence carries
`codeProof` (status, translated model, inlined helpers, subset text)
so the user and agent can see exactly what was proved.

### Why this way and not another?

The model path proved a hand-written copy of the code, and copies
drift. Translating the body removes the copy for the common pure
core, while refusing everything the translation cannot state
honestly keeps the label true. A full JavaScript semantics model
(IEEE floats, coercion, prototypes, effects) was rejected: it is a
research project, and a wrong model would manufacture proofs. The
subset covers mathematical numbers and says so on every result.

### Pros and cons

Pros: no model to write or keep in sync for simple pure functions;
the proof is about the code that ships; refusals teach what to
extract. Cons: loops and richer bodies still need a model; numbers
are mathematical, so float edge cases (NaN, rounding, -0) are
outside the claim; helper inlining stops at the same file.

### When another way would make more sense

For a loop-heavy or effectful core, state a model and let the drift
guard sample the gap, or use generated/bounded cases. For a
safety-critical core where float semantics matter, a proof assistant
modelling the real semantics (Lean/Bend-style) is the stronger rung.

---

## Language applicability and rule language scope

### What is it?

A rule can promise something a language cannot even express: strict
`uint` in JavaScript (numbers only), `console.log` in Python, `nil`
in Rust. Checking those anyway manufactures false held/broken
results, so applicability is validated before checking, and a rule
may carry a **language scope** (`language`: javascript, typescript,
vue, python, go, or rust; aliases like `ts`/`golang` normalize).
Scoped project rules only aggregate matching files — JavaScript and
TypeScript scopes also cover Vue files, whose script sections hold
JS/TS — and a scoped rule on a mismatched block is not checked, with
the mismatch named. Without a scope, the block file's language is
used when known.

### How is it made?

`validateRuleDefinition` (`src/proof.ts`, mirrored in
`server/rulevalidation.go` for agent drafts) checks concrete type
names in the domain, explicit type demands in the rule text, clause
type syntax, and static-contains patterns against the language's own
types: `uint`/`uint8` in Go, `u32`/`usize` in Rust, `int` in
Python/Go, `float64` in Go, `f64` in Rust, and so on. Generic domain
shapes (integer, number, string, boolean, array, object) are checker
concepts and apply everywhere. Foreign APIs (`console.log`,
`fmt.Print`, `println!`, `print()`) and absence words (`undefined`,
`None`, `nil`, `null`) flag when required; forbidding a foreign API
stays legitimate. Semantics that differ enough to mislead warn
instead of blocking: Go/Rust integer division and `%`, string-length
units, exact float equality, and JS/TS/Vue domains past the safe
integer range. Fixed-width domain types also carry their real bounds
(`uint8` is 0..255; an out-of-range domain is an error). A proof rule
without a model is a warning for JS/TS/Vue (the body may translate)
and an error for Python/Go/Rust, whose bodies are not translated
yet. The Rules tab has a language select per rule; proposals,
`list_rules`, and `check_rules` carry the scope.

### Why this way and not another?

The alternative — check every rule against every file and let the
verdicts fall where they may — is how a `page` rule once "broke" an
unrelated block. A language-neutral checker core with per-language
applicability at the edge keeps one rule format while refusing
promises the target language cannot state. Separate rule systems per
language were rejected: the promise, domain, and ladder are the same;
only the vocabulary differs.

### Pros and cons

Pros: foreign-type rules fail at definition time with a plain fix
("use an integer domain with min 0"), scoped rules stop scanning
unrelated files, and no-file-matches is not checked instead of held.
Cons: the type tables need care as languages evolve, and an unscoped
project rule in a mixed repo can still be checked against several
languages (scope it when the promise is language-specific).

### When another way would make more sense

For a single-language project, leaving the scope empty is fine: the
file language still guards each block. Scope explicitly when one
repo mixes languages or a promise names a concrete type.

---

## The bundled RULE.md skill

### What is it?

A bundled skill beside `CODECELOT.md` and `TDD.md`, listed in the Skills
tab and enabled by default, teaching the agent: the honest ladder,
how to write contract rules, how to choose a check level, how to use
the performance tools (`performance_report`, `network_performance`,
baselines, call counts) before claiming speed changes, common bug
practices (mutating inputs, boundary slips, silent failure, trusting
outside data, floating-point money, hidden state, weakening tests to
fit code), and consistency habits.

### How is it made?

The same bundled-skill machinery as `CODECELOT.md`, generalized:
each bundled skill is a virtual entry with its own group; writing a
copy creates an editable `RULE.md` in the project and only one
version loads. The text lives at `skills/rule/RULE.md` with an
identical embedded copy at `server/skills/rule/RULE.md`.

### Why this way and not another?

Rules only help if they are written well and checked at the right
level; that judgement is exactly what an agent needs spelled out,
and what a human user can read, switch off, or customize by writing
a copy. Putting it in the editor skill would bury it; a separate
skill keeps each file about one job.

### Pros and cons

Pros: on by default, visible, switchable, customizable. Cons: it
spends prompt space on every turn (the 36 KiB skill cap still
applies), and advice is not enforcement — the checker is.

### When another way would make more sense

A project with its own strict conventions can write a copy and trim
it, or switch it off and rely on project skills alone.

---

## Plan: next steps

1. **Done (this step):** contract model (pre/post/invariant/domain/
   model), generated cases with shrinking and counterexamples,
   bounded exhaustive small domains, SMT-LIB obligation export, Z3
   checking with honest labels, Rules tab fields and evidence,
   `check_rules` evidence and `proof_obligation` agent tools, and
   the bundled `RULE.md` skill.
2. **Done (step 2):** model drift guard (model vs actual block on
   generated cases, stale-model warning, combined label), richer
   domains (strings, arrays, objects, operation sequences) for
   generated/bounded checks and SMT export where the theory allows,
   saved counterexamples persisted and replayed first, and rule
   templates in the Rules tab and the agent `rule_templates` tool.
3. **Done (step 3):** pure TypeScript/Vue execution adapter in the
   agent container: same-file pure slice, conservative purity check,
   transpiled batch runs for generated/bounded/drift cases, imports
   and side effects honestly not checked with the reason named.
4. **Done (step 4):** code-body proof adapter for simple pure
   JavaScript/TypeScript/Vue functions (proof checked, code subset),
   with model-plus-drift fallback, plus language applicability
   validation and rule language scope for
   JavaScript/TypeScript/Vue/Python/Go/Rust.
5. **Richer proof export:** whole-array/sequence reasoning and
   `sum()`/`sorted()`/`unique()` in SMT where a theory can state
   them honestly, without weakening the label.
6. **More code bodies:** Python/Go/Rust body translation and wider
   JS/TS/Vue shapes (loops with invariants, richer strings/arrays),
   each behind the same honest-subset refusal rule.

## Sources

- Bend: laws stated once, proofs demanded by the compiler;
  `LAWS.bend` / `PROOF.bend` split between human-stated laws and
  agent-written proofs. https://github.com/bendlang/bend and
  https://bend-lang.com/
- Dafny: preconditions (`requires`), postconditions (`ensures`),
  invariants, verification conditions discharged by Z3.
  https://dafny.org/v4.3.0/OnlineTutorial/guide
- Z3 and SMT-LIB: satisfiability modulo theories; `sat` with a
  model, `unsat` as proof no counterexample exists.
  https://z3prover.github.io/papers/programmingz3.html
- Property-based testing: QuickCheck (Claessen & Hughes, ICFP 2000)
  and Hypothesis — properties, generators, shrinking.
  https://sqrbok.github.io/sqrbok-s26/content/verif/random/property-based.html
- Design by contract: Meyer — precondition as the caller's
  obligation, postcondition as the supplier's, invariant as the
  standing promise. https://en.wikipedia.org/wiki/Design_by_Contract
