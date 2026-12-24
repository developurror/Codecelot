# Agent integration: providers, model routing, usage, and MCP tools

Status: sub-spec, written 2026-12-16. Slice 1 (provider cards and
model list) built 2026-12-16, plus the Settings ▸ Agent picker from
Slice 3 (route, saved provider, fetched/known/free-text model, and
Light/Standard/Heavy job mapping for direct and harness routes).
Slice 2 (usage ledger in the config folder, measured/estimated tokens
per provider/model/tier/task, Settings ▸ Agent usage today) and the
fallback half of Slice 4 (tier-down chain on 429/503 capacity failures
only, cross-provider opt-in, model cooldowns, answered-by badge, plain
capacity errors) are built 2026-12-16. Slice 5 (quotas: requests,
tokens, and estimated cost per provider/model/tier/automatic scope,
daily/monthly, 80% warning, manual stop-and-ask, automatic pause,
fallback skipping quota-blocked models, editable price table, starter
automatic budget offered when auto-fix is enabled) is built 2026-12-16.
Slice 6 (MCP read tools: one Go read-tool core behind an MCP stdio
server the sidecar passes to OpenCode in `mcpServers`, read class =
allow, secret files refused, tool events collapsed in chat, graph
lights where the agent looked) and the read-only half of Slice 8
(direct API function-calling loop on chat-style providers, tools and
structured output never in one request, Gemini thought signatures
replayed verbatim, usage counted per call, quotas checked per round)
are built 2026-12-16. Slice 7 is built 2026-12-16: write/run tools
(`edit_file`, `write_file`, `propose_change`, `apply_change`,
`delete_file`, `run_tests`, `check_rules`, `run_chain`,
`install_project`, `run_command`, `run_terminal_command`,
`stop_command`, `project_status`, `monitor_health`,
`list_checkpoints`, `restore_checkpoint`) behind one permission table
(read/run checks/write/run project/destructive, allow/ask/deny in
Settings ▸ Agent, destructive asks by default), checkpoint before
every write and command, ask prompts with the exact action and diff,
proposal and checkpoint diff views, secret files always refused, and
the same tools on the direct loop, so Slice 8 is built for chat-style
providers. Responses-style direct providers now get the same tools
(2026-12-16): flat function definitions, reasoning and function-call
items replayed verbatim (stateless encrypted reasoning when the
provider accepts it), function-call outputs handed back, streaming
argument deltas folded, and the same permission, checkpoint, quota,
fallback, usage, and proposal handling as the chat style. Check tools run in the open editor through its own runner
(browser jobs), so agent results land in the tabs and light the graph
exactly like the user's clicks; without the project open they time
out plainly. Chat streaming is built 2026-12-16: direct turns stream
provider tokens and tool events to the chat as NDJSON events (delta,
tool, attempt, notice), with the final done event carrying the same
result object as before (proposals, answered-by badge, usage, quota
warnings); capacity fallback, quota checks, and the tool loop are
unchanged, structured replies stream only their reply field, and a
provider that rejects streaming retries plain once and is remembered
for the session. Harness turns already streamed ACP events; both
routes now have a Stop button that aborts the turn and keeps partial
text and finished tool calls. Per-message override and the rest are not built except
where "today" is stated. It updates the agent part of the
main spec sheets and the agent providers draft with what live testing
taught us: free tiers are small, models differ a lot in strength and
limit, and the agent should be able to use Codecelot's own tools the
same way the user can.

Completion gate (2026-12-20, after a weak fallback model claimed a
todo app done after one file): `set_plan`/`update_plan` keep the
request's parts as server state, edits and checks are sequenced, and
a final answer with open items, unverified edits, a failing check, or
a done claim with no work is sent back with the gaps named (3 bounces,
then the turn ends labelled incomplete). Tool budget defaults to 20 rounds /
50 calls and is set per provider in model settings (Max tool rounds /
Max tool calls, blank keeps the default); capacity fallback after tool work stops incomplete instead
of restarting a weaker model from the original request. Token diet:
compact direct tool descriptions, relevance-loaded bundled skills
(RULE/TDD only on matching turns), capped context/history, valid-JSON
tool-result trimming.

The short version: Codecelot keeps a list of providers (places a model
can be reached) and the models each key can actually use. Every agent
task is sorted into a size — light, standard, or heavy — and each size
has a chosen model, with fallbacks if that model is rate-limited.
Every call is counted, so the user can see token use and set budgets
that automatic tasks cannot burn through. The agent reaches Codecelot's
tools (graph, tests, rules, debugger, project run) through MCP, under
the same permissions and checkpoints that guard everything else.

## Words used in this document

- **Provider**: a service or program that answers model requests, for
  example Gemini, OpenRouter, Groq, or a local Ollama. A provider has
  an address, usually a key, and a list of models.
- **Model**: one named AI, for example `gemini-4-hydrogen`. Models from
  the same provider differ in strength, speed, price, and limits.
- **Token**: the unit models read and write in, roughly three quarters
  of an English word. Providers count and limit tokens, not words.
- **Rate limit**: a cap on use, stated as requests per minute (RPM),
  tokens per minute (TPM), and requests per day (RPD). Going over
  returns HTTP **429**, the web status code for "too many requests".
- **Tier** (task tier): Codecelot's own sorting of a task by size —
  light, standard, heavy. Not to confuse with a provider's free or
  paid tier, which is about billing.
- **Fallback**: trying the next model in a list when the first one
  cannot answer, instead of failing the turn.
- **Quota / budget**: a limit the user sets inside Codecelot, separate
  from the provider's own rate limit.
- **MCP**: Model Context Protocol, an open standard way to offer tools
  to a model. A tool is a named action with described inputs, like
  "run the unit tests for this block", that the model may ask to run.
- **Harness**: a separate agent program Codecelot drives, today
  OpenCode over ACP (Agent Client Protocol). The other route is the
  **direct API** route, where Codecelot itself sends requests to a
  provider and owns the loop.
- **Checkpoint**: a saved copy of the project taken before the agent
  changes anything, so the change can be undone in one click.
- **Proposal**: a suggested change the user accepts or rejects.
  Nothing is written until it is accepted.

## Where things stand today

| Piece | Today |
| --- | --- |
| Providers | Presets named by company, cloud and local in separate sections (Google AI Studio, OpenRouter, Groq, Meta, Custom cloud; Ollama, llama.cpp, LM Studio) in `src/App.tsx`; registry in `server/providers.go`, keys write-only, stored outside the workspace |
| Model list | `GET /api/providers/models` asks the provider's `/models` address and fills a datalist; ids only, no free/paid or limit information |
| Model choice | One model per provider, picked by hand; harness model picked by hand in Settings |
| Fallback | Tier-down chain on 429/503, cooldowns, answered-by badge; cross-provider opt-in |
| Usage counting | None. Token use is not recorded or shown |
| Quotas | None. Auto-fix has an attempt cap, nothing counts tokens or cost |
| MCP tools | Full tool set built: `agent/mcp-server.mjs` wraps `server/readtools.go` + `server/agenttools.go`; sidecar passes it in `mcpServers`; direct loop offers the same tools |
| Permissions | One allow/ask/deny table per class in Settings ▸ Agent, enforced by the server for MCP, direct, and native harness calls; outside-project and secret files always refused |
| Checkpoints | Before each harness turn, write, and command; restore and per-file diff in the UI |

## Rules that do not change

These hold for every feature below:

1. **Your own key, the intended route.** Codecelot only ever uses an
   official API key the user pasted, or a harness login the user did
   themselves. It never extracts or reuses login tokens from another
   product (the practice that got accounts banned around Antigravity
   and third-party CLI plugins). If Codecelot is shared, each person
   enters their own key; no key is bundled.
2. **No quota farming.** One provider account, one project. Codecelot
   does not rotate keys or projects to dodge a daily limit. Routing
   between models on the same key is fine and encouraged; multiplying
   identities to multiply quota is not.
3. **Keys stay secret.** Write-only from the screen, stored outside the
   workspace with owner-only permissions, never in chat, screenshots,
   logs, usage records, or the project folder.
4. **The container boundary holds.** The agent and its tools run
   inside the agent container with the workspace as the only shared
   folder. No Docker socket, no home folder, no SSH keys.
5. **Nothing writes without a way back.** A proposal waits for the
   user to accept. A direct write (any route) happens only after a
   checkpoint, under the permission table, and the checkpoint stays
   restorable with a diff of what changed since it.
6. **Honest labels.** Free versus paid, measured versus estimated,
   known limit versus unknown: the UI says which, and never presents
   a guess as a fact. Same rule as test and rule labels.
7. **The user can always take over.** Manual model choice beats the
   router; Stop beats every automatic task; quotas can be overridden
   for one turn by the person, never by the agent.

---

## Feature 1: Provider menu polish

### What is it?

The Settings ▸ Providers screen, rebuilt so each provider is one card
that answers, at a glance: is it connected, which models can this key
use, what is it used for (which task tiers), how much has it been used
today, and what are the warnings (free-tier training, limits). Adding
a provider starts from a preset; advanced fields stay folded away.

### How is it made?

Each card shows: name, kind (direct API or harness), address, key
state (set from Settings / from environment variable / missing —
never the key), Test connection result and when it last passed, model
count with a Refresh button, the tiers this provider serves, usage
today (requests and tokens, from Feature 6), and its data-use label
(Feature 10). Buttons: Test, Models, Edit, Duplicate, Remove.
Advanced fields (API style chat/responses, structured output
auto/on/off) live under an "Advanced" fold, because most users never
touch them and they currently crowd the form. Cloud and local are
separate preset sections and card groups; the category (cloud/local)
is picked in Edit and decides the private-address rule — there is no
local tick on a cloud card.

```text
┌ Google AI Studio ──────────────────────── connected ✓ ─┐
│ generativelanguage.googleapis.com · key set       │
│ 71 models · refreshed 2:41 p.m.        [Models]   │
│ Serves: Heavy, Standard        Used today: 14 req │
│ ⚠ Free tier may train on prompts                  │
│ [Test] [Edit] [Duplicate] [Remove]                │
└───────────────────────────────────────────────────┘
```

Presets stay one-click, named by company, with current defaults:
cloud — Google AI Studio (heavy `gemini-4-hydrogen`, standard
`gemini-3.8-flash`, light `gemini-3.5-flash-lite`), OpenRouter, Groq,
Meta, Custom cloud; local — Ollama, llama.cpp, LM Studio. Saved rows
from before the rename migrate on load (old preset name → company
name, old local tick → local category). A preset only fills the form;
saving is still the user's click, and the key field is always empty in
a preset.

### Why this way and not another?

The alternative is one long form per provider, which is what exists
now: every field equal weight, no status, no usage, no warnings where
the decision is made. Cards cost a little layout work and buy the
thing Settings is for: seeing the state of your setup without
remembering it.

Pros: state visible at a glance, warnings next to the provider they
describe, room to grow (usage, tiers) without another redesign.
Cons: more UI code, and card state must refresh after tests and
model refreshes or it lies.

### When would another way make more sense?

A single-provider user who never opens Settings again gains little.
The card still has to work for them: connected, model, done.

---

## Feature 2: Model list from the API key

### What is it?

For each provider, the real list of models that key can use, fetched
from the provider, searchable, with what Codecelot knows about each
model written next to it: free or paid, context size (how much text
the model can hold at once), whether it supports tools and structured
output, and its rate limits when known. Unknown stays labelled
unknown.

### How is it made?

The server already calls the provider's `/models` address
(`handleProviderModels` in `server/providers.go`) and returns sorted
ids. This feature keeps that call and adds three things:

1. **Keep the whole answer.** Some providers return more than ids
   (context length, pricing). Store the raw entries per provider in
   the config folder, with the time fetched, so the list survives a
   restart and shows its age. Refresh is a button, never automatic
   polling — listing models should not spend quota quietly.
2. **A known-models table in Codecelot.** A small hand-kept table for
   the preset providers: model id, free or paid, context, tool and
   structured-output support, typical free limits, and the date the
   entry was checked. It is an overlay on the fetched list, not a
   replacement: a fetched model with no table entry shows "unknown",
   and a table entry the key cannot use is greyed out, not offered.

```json
{
  "id": "gemini-4-hydrogen",
  "provider": "gemini",
  "freeTier": true,
  "contextTokens": 1048576,
  "tools": true,
  "structuredOutput": true,
  "typicalFreeLimits": { "rpm": 5, "rpd": 20 },
  "checked": "2026-12-16"
}
```

3. **Limits the key cannot tell us.** Most providers do not expose
   your personal rate limits through the API; Google shows them only
   in AI Studio. So each model row also has editable limit fields
   (RPM / TPM / RPD) prefilled from the table when known, with a link
   to where the provider shows the real numbers. Codecelot's own
   usage counter (Feature 6) is shown against those numbers, labelled
   as Codecelot's count, not the provider's.

Model pickers everywhere (provider form, tier settings, chat override)
use this list: search box, free models marked, paid models marked,
last-used first. Free-typing a model id stays possible for custom
providers and brand-new models.

### Why this way and not another?

The alternative is trusting the fetched ids alone. Ids alone do not
say which models are free, and picking a paid-only model on a free
key (or a weak model for heavy work) is exactly the mistake this
feature exists to prevent. The other alternative, a hard-coded list
with no fetch, goes stale the month a provider ships a model.

Pros: choices match the key, free/paid is visible before the click,
stale information is dated. Cons: the known-models table needs
updating as providers change models and limits; wrong entries must
fail soft (labelled, editable, overridable).

### When would another way make more sense?

Local providers (Ollama, llama.cpp, LM Studio): the fetched list is the truth and there is
no free/paid or rate limit. The same screen works; those columns
simply say "local".

---

## Feature 3: Task tiers — light, standard, heavy

### What is it?

Every agent task belongs to one of three sizes, and each size has its
own chosen provider and model (plus fallbacks, Feature 5). Small jobs
spend small models; the strong, tightly limited model is saved for
work that needs it.

| Tier | Tasks | Default (Google AI Studio preset) |
| --- | --- | --- |
| Light | Draft a description, docstring, commit message, rename suggestions, explain one block briefly, draft a unit test or rule from a short description | `gemini-3.5-flash-lite` (or Gemma 4) |
| Standard | Chat about one file, explain an error, draft a component, fix one block, Ask-agent from an annotation | `gemini-3.8-flash` |
| Heavy | Multi-file change, debugging across the graph, architecture questions, auto-fix attempts, long chains of tool calls | `gemini-4-hydrogen` |

### How is it made?

A tier setting is a small record: provider, model, fallback list,
and whether automatic tasks may use it (Feature 7). Defaults come
from the preset when a provider is added; the user can point any tier
at any provider/model, including a local model for light work and a
paid model for heavy work.

```json
{
  "tiers": {
    "light":    { "providerId": "gemini", "model": "gemini-3.5-flash-lite",
                  "fallbacks": [{ "providerId": "gemini", "model": "gemma-4-31b-it" }] },
    "standard": { "providerId": "gemini", "model": "gemini-3.8-flash",
                  "fallbacks": [{ "providerId": "gemini", "model": "gemini-3.5-flash-lite" }] },
    "heavy":    { "providerId": "gemini", "model": "gemini-4-hydrogen",
                  "fallbacks": [{ "providerId": "gemini", "model": "gemini-3.8-flash" }] }
  }
}
```

Each place in the UI that starts an agent task declares its tier:
the draft boxes are light, Ask-agent is standard, auto-fix is heavy,
plain chat is standard unless the router (Feature 4) raises it.
The tier in force is shown where the task starts, so there is no
mystery about which model is about to be spent.

Why these defaults: on the Google AI Studio free tier the strong model is the
scarcest (reported around 5 requests a minute, 20 a day for Hydrogen
and Flash), Flash-Lite allows far more (around 15 a minute, 500 a
day), and Gemma 4 more still (30 a minute, 14,400 a day). Exact
numbers live in the user's AI Studio rate-limit page and can differ
per project; the defaults only need the shape: heavy is scarce,
light is plentiful. Each model also has its own quota bucket, so
spending light tasks on a light model preserves the heavy bucket
whole.

### Why this way and not another?

The alternative is one model for everything, which either wastes the
scarce strong model on docstrings or makes heavy work weak. The
other alternative, asking the user to pick a model per message, puts
a decision in front of every turn; tiers make the decision once, in
Settings, where it belongs.

Pros: quota lasts the day, defaults are sane, every task's cost class
is visible. Cons: three settings to understand instead of one, and a
mis-tiered task (heavy work sent light) gives a weak answer — the
override in Feature 4 is the escape hatch.

### When would another way make more sense?

A paid user with generous limits may point all three tiers at one
strong model; the tiers then only matter for quotas and reporting,
which is fine. A local-only user may do the same with one local
model.

---

## Feature 4: The agent picks the model — routing by difficulty

### What is it?

A mode, on by default, where Codecelot itself decides the tier for
chat turns and mixed tasks, using plain rules it can show. The user
can override per message ("use heavy for this one") or turn routing
off and pin a model. "The agent picks" means the router picks before
the call; no model is asked to choose itself.

### How is it made?

Deterministic rules first — no extra model call, no quota spent on
deciding. The router looks at signals Codecelot already knows:

- **Where the task started.** Draft boxes light, Ask-agent standard,
  auto-fix heavy. These are known, not guessed.
- **How much context rides along.** One block: light or standard.
  A whole file: standard. Several files, a graph chain, or a network
  error with stack frames: heavy.
- **What the turn asks for.** Short question about shown code:
  standard. Asking for a change across files, a refactor, or a
  design: heavy. The check is simple and shown, for example "3 files
  attached → heavy", never a hidden score.
- **History of the turn.** A follow-up that says the last answer was
  wrong, or a second auto-fix attempt, steps up one tier.

```text
route(task):
  tier = task.declaredTier            # from the UI surface
  if attached files > 1 or chain length > 3: tier = atLeast(heavy)
  if context tokens > 30000: tier = atLeast(standard)
  if retry after a failed answer: tier = oneStepUp(tier)
  if user override set: tier = override
  return tier, and the reasons, in plain words
```

The chat shows the choice as a small badge before sending when
routing is on ("Standard · gemini-3.8-flash — 1 file attached"), and
the badge is a menu: Light / Standard / Heavy / pin a model. The
answer keeps a badge naming the model that actually answered
(Feature 5 adds fallback wording when it differs).

An optional smarter router — asking a light model to classify the
task — stays off by default. It costs a request from the light
bucket on every turn and can be wrong in ways rules cannot; it is
only worth it if rule routing proves too crude in live use.

### Why this way and not another?

The alternative is a model classifying every task: flexible, but it
spends quota to save quota, adds delay, and its reasons are prose,
not checkable rules. Rules are free, instant, and explainable in the
badge. Their weakness is crudeness, which the manual override covers.

Pros: no routing cost, reasons shown, override always one click.
Cons: rules will sometimes under- or over-tier; keyword-style checks
must stay few and honest or they become superstition.

### When would another way make more sense?

If Codecelot grows inline autocomplete (ghost text while typing),
that is always light tier with debouncing — wait for a typing pause,
cancel in-flight requests — and never routed up. Volume tasks like
that belong on the highest-limit light model or a local model.

---

## Feature 5: Automatic fallback on 429, with a badge

### What is it?

When the chosen model cannot answer because it is rate-limited
(429), unavailable, or timing out, Codecelot tries the next model in
that tier's fallback list instead of failing the turn, and says so:
"Answered by gemini-3.8-flash — Hydrogen is rate-limited, retry in
about 40 s."

### How is it made?

Each tier carries an ordered fallback list (Feature 3). The call
path walks it:

```text
for model in [tier.model, ...tier.fallbacks]:
  if model is cooling down and another model is available: skip
  if every model is cooling down briefly: wait, then resume
  answer = call(model, plan + exact tool history)
  if answer ok: record usage, badge it, done
  if 429 after tool work and Retry-After is short (<= 75 s):
          wait in place, retry the same model, same history
  if 429 with a long wait: fall back carrying the same plan and
          tool history; with no fallback left, end incomplete
          with plan/history saved for Continue
  if 5xx or timeout or model-not-found: try next, note it
  if 401/403 (bad key) or content refusal: stop, show the error
```

Rules that keep fallback honest:

- **Only capacity failures fall back.** A bad key, a refused prompt,
  or a malformed request would fail everywhere; retrying them on
  other models wastes quota and hides the real problem.
- **Cooldowns are remembered** per provider and model, shown in
  Settings and on the badge, so the next turn goes straight to a
  working model instead of re-hitting the limit.
- **Downgrading heavy work is a setting.** Default: fall back and
  badge it. Option: ask first when the fallback is a weaker tier's
  model, for users who would rather wait than get a weaker answer.
- **Fallback across providers is opt-in per tier.** Falling from
  Gemini to a local model is safe; falling to a paid provider spends
  money, so it only happens if the user put that provider in the
  chain.
- **Retries do not burn the day.** No retry loop on the same model;
  one attempt per model in the chain, then the turn fails with the
  full list of what was tried and when each limit resets.

### Why this way and not another?

The alternative is failing the turn and letting the user retry by
hand, which on a 20-requests-a-day model means the editor feels
broken by mid-afternoon. Silent fallback without a badge is worse
than failing: the user cannot tell a weak answer from a strong
model's answer.

Pros: turns keep working inside free limits, limits become visible
instead of mysterious. Cons: a fallback answer can be weaker; the
badge and the ask-first option carry that risk openly.

### When would another way make more sense?

Auto-fix and other automatic tasks: fallback is fine, but the quota
rules of Feature 7 apply first — an automatic task must not fall
back onto a paid model the user did not approve for automatic use.

---

## Feature 6: Token usage profiling

### What is it?

A record of every agent call Codecelot makes — when, which provider
and model, which tier and task, how many tokens in and out, how long
it took, whether it fell back — shown as totals today / this week /
this month, per provider, per model, per tier, and per task kind.
It is the meter that Features 5 and 7 read, and the answer to "where
did my quota go?"

### How is it made?

Providers report usage in their answers: the chat style returns a
`usage` object (`prompt_tokens`, `completion_tokens`), the responses
style returns its own usage fields, and harness turns report what
the harness exposes. Codecelot records those numbers when present.
When a provider reports nothing, Codecelot estimates from text length
and labels the entry **estimated** — never mixed silently with
measured numbers.

```json
{
  "at": "2026-12-16T17:40:00-05:00",
  "providerId": "gemini", "model": "gemini-4-hydrogen",
  "tier": "heavy", "task": "auto-fix", "automatic": true,
  "inputTokens": 8123, "outputTokens": 1040,
  "measured": true, "fellBackFrom": null, "milliseconds": 9400
}
```

The ledger lives in the config folder next to the provider registry
(not in the workspace, not in the project), one append-only file,
rotated monthly. It stores counts and labels only — never prompt or
answer text, never keys. Settings ▸ Agent shows the profile:
totals, a per-model table with today's requests against the model's
known or user-entered daily limit, slowest calls, and fallback
count. The chat badge for each answer can show its token count on
hover.

Cost, for paid models, is estimated from a small editable price
table (price per million input/output tokens, dated like the
known-models table) and always labelled an estimate. Unknown price
means "cost unknown", not zero.

### Why this way and not another?

The alternative is trusting each provider's dashboard: several
dashboards, none of them knowing which Codecelot task spent what,
and free-tier dashboards that show limits but not history by task.
Counting locally is the only way quotas (Feature 7) can work at all,
since the provider will not stop an automatic task for you.

Pros: one meter for all providers, per-task answers, quotas become
possible. Cons: local counts can drift from the provider's (other
tools using the same key, estimated entries); the UI must say
"Codecelot's count" where it matters.

### When would another way make more sense?

If a provider offers a usage API the key can read, show its numbers
beside the local count and label each. Local counting still stays,
because it knows the task and tier.

---

## Feature 7: User quotas and budgets

### What is it?

Limits the user sets inside Codecelot so agent work — above all
automatic work like auto-fix — cannot burn through a paid budget or a
day's free quota unnoticed. A quota can cap requests, tokens, or
estimated cost, per provider, per model, per tier, or for automatic
tasks as a group, over a day or a month.

### How is it made?

A quota is a record checked before every call, using the Feature 6
ledger:

```json
{
  "scope": { "automatic": true },
  "period": "day",
  "maxRequests": 30,
  "maxTokens": 200000,
  "maxEstimatedCost": 1.00,
  "currency": "USD",
  "onLimit": "stop-and-ask"
}
```

Behaviour at the edges, all visible:

- **Warning at 80%.** Settings and the chat badge show the budget
  filling; nothing stops yet.
- **At the limit, automatic tasks stop** and say why ("Auto-fix
  paused: automatic budget for today is used up"). Manual turns ask:
  "This would pass your daily budget. Send anyway?" One click, one
  turn, never a silent permanent override.
- **Fallback respects quotas.** A fallback model that would break a
  quota is skipped like a cooling-down model, and the badge says so.
- **Resets are labelled.** Daily quotas reset at a stated time —
  for Google AI Studio free models, midnight Pacific, matching the provider;
  the setting shows the timezone instead of hiding it.
- **Estimates stay estimates.** A cost quota on estimated prices is
  a guardrail, not a bill; the UI says so, and token/request quotas
  are offered as the exact alternative.

Defaults: no quotas on manual use (the user is present), a starter
automatic-task budget the user confirms when first enabling auto-fix,
and per-tier daily request caps suggested from the known-models
table for free models (for example, warn before spending the last
few heavy requests of the day).

### Why this way and not another?

The alternative is relying on provider-side billing alerts, which
arrive after the money is spent and know nothing about automatic
versus manual work. The other alternative, hard caps with no
override, makes the editor refuse its owner; stop-and-ask keeps the
human in charge.

Pros: automatic tasks become safe to leave on, paid use is bounded,
free quota can be rationed across the day. Cons: another settings
surface, and estimated-cost quotas are only as good as the price
table.

### When would another way make more sense?

A local-only setup needs no quotas; token counts still show for
curiosity and speed tuning, and the quota UI stays out of the way.

---

## Feature 8: MCP tools — the agent uses Codecelot like the user

### What is it?

Codecelot offers its own tools to the agent over MCP, so the agent
can do what the user can do in the UI: read the graph, run a chain,
run tests and rules, inspect network errors, install and run the
project, read performance — instead of only proposing text changes
blind. Same tools, same state, same scope: the shared-environment
rule from the main spec.

### How is it made?

A small MCP server lives with the agent sidecar (inside the agent
container), and the sidecar passes it to the harness when starting a
session — today that list is empty (`mcpServers: []` in
`agent/sidecar.mjs`). Each tool is a thin wrapper over the same
server addresses and checks the UI uses; no tool gets a private back
door around project confinement, permissions, or checkpoints.

Tool list, grouped by what the user sees:

| Area | Tools | Kind |
| --- | --- | --- |
| Project | `list_files`, `read_file`, `search_code` | read |
| Graph | `list_blocks`, `read_block`, `block_wires`, `relationships` | read |
| Editor | `propose_change` (proposal, user accepts), `apply_change` (checkpoint first) | write |
| Tests | `list_tests`, `list_native_tests`, `run_tests` (selected/file/all), `run_native_tests` (chosen native suite), `draft_test` | read/run |
| Rules | `list_rules` (contract clauses, template, saved counterexamples), `rule_templates` (one-click contract shapes; editable starting points), `check_rules` (saved counterexamples replay first, new ones saved; evidence: cases, seed, shrunk counterexample, drift guard, codeProof translation, obligation; language-scoped rules only check matching files), `proof_obligation` (export SMT-LIB for a translated simple pure JS/TS/Vue body or the stated model; exporting is not proving, drift means the model is stale) | read/run |
| Debugger | `run_chain` (with `breakpoints`/`watches`/`evaluate`/`pauseOnError`: recorded hits, logpoints, snapshots, watch values, evaluations, lit call path; agent runs continue past hits, only the editor UI holds a between-block pause), `network_errors`, `runtime_errors`, `live_events` | run/read |
| Performance | `performance_report`, `network_performance`, `monitor_health` | read |
| Build / Run | `project_status`, `install_project`, `run_command`, `stop_command` | run |
| Console | `run_terminal_command` (argv, no shell, checkpoint first) | run |
| History | `git_status`, `git_diff`, `git_log`, `file_history` (timeline snapshots, read-only for the agent) | read |
| History | `git_stage`, `git_unstage`, `git_commit`, `git_branch`, `git_init` (agent Git is local only; push/pull are user actions in the History tab, no credentials stored, hooks not run) | write |
| Skills | `list_skills` (agent skills with enabled-for-loading state; bundled `CODECELOT.md`, `RULE.md`, `TDD.md`, and `TEACHER.md` always listed as virtual entries; TEACHER.md is off by default and loads only while teacher mode is on, `written: false`; a written copy is `copy: true` in the same group and never loads with it) | read |
| Skills | `propose_skill_change` (improve one skill file by proposal; skill paths only, nothing written until the user accepts, checkpoint first) | write |

Every tool result returns the same shapes the UI shows — a test run
returns pass/fail per test with durations, a chain run returns
per-step input/output/error — so the agent reasons over the same
evidence the user sees, and the UI lights the graph while tools run,
exactly as if the user had clicked.

For the direct API route, the same tool definitions are offered as
function calls in Codecelot's own loop, with two known constraints
from live testing: Gemini's OpenAI-compatible address refuses tools
and structured output in the same request, so a turn uses one or the
other; and tool results must be fed back in the provider's expected
shape, including any thought signatures the provider requires.
Read-only tools come first on the direct route; write tools follow
once proposals-through-tools prove reliable.

Tool calls are counted in the usage ledger (Feature 6) as part of
their turn, capped per turn (a runaway loop of tool calls stops and
reports), and shown in chat as the same collapsible tool group the
harness already produces.

### Why this way and not another?

The alternative is the agent working from pasted context only, which
is today's direct route: it proposes, the user runs everything, and
debugging is guesswork. The other alternative, giving the harness
raw shell and filesystem access and calling that parity, skips the
graph, tests, and debugger that make Codecelot worth using — and
skips their safety checks.

Pros: the agent verifies its own work (run the tests, check the
rules, read the error), the user watches the same evidence, one tool
definition serves harness and direct routes. Cons: tool results cost
tokens and must be trimmed to what matters; each tool is surface to
test and permission correctly.

### When would another way make more sense?

Small projects in the Space version keep chat-plus-proposals; MCP
tools need the standalone server and container. The tool shapes are
shared so the Space can adopt the read-only subset later.

---

## Feature 9: Permissions and checkpoints for agent actions

### What is it?

One visible policy for what the agent may do without asking, what
needs a click, and what is never automatic — applied the same to
harness turns, MCP tools, and direct-route tool calls — with a
checkpoint before anything that writes, and a diff to review after.

### How is it made?

Actions are classed once, in one table the UI can show:

| Class | Examples | Default |
| --- | --- | --- |
| Read | list/read files and blocks, network and runtime errors, performance | allow |
| Run checks | unit tests, rules, graph chain, step | allow |
| Write via proposal | any code change on the direct route | user accepts each |
| Write directly | harness edits, MCP `apply_change` | allow inside project, checkpoint first |
| Build / Run | install, dev commands, terminal argv commands | allow inside container, checkpoint first |
| Destructive | delete files/folders, restore checkpoint, stop processes | ask |
| Outside the project | anything beyond the workspace folder | never; the container does not have it |

Settings shows this table with per-class choices (allow / ask /
deny) instead of today's single environment-variable policy in the
sidecar. "Ask" pauses the turn with the exact action named ("Run
`npm install` in client/?") and Allow once / Allow for this session /
Deny. Every allowed write or command names its checkpoint in chat,
and the checkpoint list offers Restore and a diff view of what
changed since — the diff tool the editor needs anyway, reused here.

Secrets are outside every class: no tool reads provider keys, the
config folder, or `.env` contents into a prompt. File reads refuse
known secret files by default, with the refusal shown, not silent.

### Why this way and not another?

The alternative is per-route policies — harness policy in the
sidecar, proposal rules in the direct loop, nothing for MCP — which
drift apart until one route is the unsafe one. One table, enforced
at the tool boundary, keeps the promise identical everywhere.

Pros: the user can state their comfort once, audit it in one place,
and undo anything. Cons: asking too often trains click-through;
defaults must be careful so "ask" stays rare and meaningful.

### When would another way make more sense?

A throwaway test project can relax write and run classes to allow;
the table makes that a choice, not a code change. Destructive and
outside-project never relax.

---

## Feature 10: Free-tier safety and training warnings

### What is it?

Plain warnings, where the decision is made, about what a free tier
does with prompts: on Google's unpaid tier, prompts and answers may
be used to improve their products and human reviewers may read them.
The same labelling applies to any provider: free-with-training,
paid-no-training, local-private, or unknown.

### How is it made?

- Every provider carries a **data-use label** (from the preset,
  editable for custom providers), shown on its card (Feature 1), in
  the model picker, and as a small mark on the chat badge when a
  training-tier model answers.
- Adding a free-with-training provider asks for one explicit
  acknowledgement ("Prompts may be used for training. Use throwaway
  code only.") — once per provider, remembered, not nagged per turn.
- Context assembly excludes secret-shaped files by default (`.env`,
  key files, the config folder) on every route, and says what was
  excluded. This is a safety net, not a promise that code is safe to
  send; the label carries that judgement.
- The provider menu states the account rules in one short block:
  use your own official key, one project, routing between models is
  fine, multiplying accounts or keys to dodge limits is not, and
  other people using Codecelot enter their own keys.

### Why this way and not another?

The alternative is a warning buried in documentation, which nobody
reads at the moment they paste a key. The other alternative, refusing
free tiers, would block exactly the users Codecelot is built for —
people testing with free plans. Label, acknowledge once, exclude
secrets, and let the user decide.

Pros: informed use of free tiers, no surprise training on private
code. Cons: labels for custom providers depend on the user knowing
their terms; "unknown" must stay an honest, common answer.

### When would another way make more sense?

Paid and local providers show their label once and then stay quiet;
the warning weight follows the risk.

---

## Build plan: small slices, each live-testable

One slice at a time, in this order. Each slice ends with something
Semy can click and verify before the next starts. Later slices may
reorder if live use says so; the dependencies noted are the ones that
matter.

### Slice 1 — Provider cards and model list

Build Features 1 and 2: provider cards with status, data-use label,
and warnings; fetched model list kept with its age; known-models
table for presets; searchable model picker with free/paid marks;
editable limit fields with a link to the provider's own numbers.
Live test: add Google AI Studio, refresh models, see Hydrogen marked free
with its typical limits, pick it, Test connection passes, card shows
connected. Done when: no model choice in Settings is a blind text box
anymore (free-typing still allowed).

### Slice 2 — Usage ledger, record only

Build Feature 6 without quotas: record every direct and harness
call, show totals and per-model today counts in Settings, token
count on the chat badge. Live test: run one chat turn and one draft,
see both counted under the right model and task, estimated entries
labelled. Done when: a day of testing answers "where did my quota
go?" from Settings alone. This slice before tiers, because tiers
without a meter cannot be tuned.

### Slice 3 — Task tiers and manual override

Build Feature 3 and the override half of Feature 4: tier settings
with preset defaults, each UI surface declaring its tier, badge
showing tier and model, per-message override menu. Router rules
start with declared tier only. Live test: draft a description (light
model answers), Ask-agent on an error (standard), auto-fix (heavy);
override one chat turn to heavy and see the badge obey. Done when:
the heavy model's daily count only moves on heavy work.

### Slice 4 — Router rules and 429 fallback

Build the rest of Features 4 and 5: context-size and retry rules
with reasons in the badge; fallback chains per tier, cooldowns,
capacity-only fallback, answered-by badge, ask-first option for
downgrading heavy work. Live test: point heavy at a model with a
tiny limit or a deliberately wrong model id, send a heavy turn, see
the fallback answer with its badge and the cooldown in Settings.
Done when: a rate-limited model no longer fails a turn, and the
badge always names the model that answered.

### Slice 5 — Quotas and automatic-task budget

Build Feature 7: quota records, 80% warning, stop-and-ask at the
limit, automatic-task budget confirmed when auto-fix is enabled,
fallback respecting quotas. Live test: set an automatic budget of a
few requests, trigger auto-fix, watch it pause with its reason;
manual chat still asks instead of refusing. Done when: leaving
auto-fix on overnight cannot spend past the budget.

### Slice 6 — MCP read tools

Build the read half of Feature 8 plus Feature 9's table for read
classes: MCP server in the sidecar, passed to the harness;
`list_files`, `read_file`, `search_code`, `list_blocks`,
`read_block`, `network_errors`, `runtime_errors`,
`performance_report`. Live test: ask the harness agent "which block
calls loadFeed, and what network errors does Feed.vue have?" and
watch it answer from tools, graph lighting as it reads. Done when:
the agent stops asking for pasted context it can fetch itself.

### Slice 7 — MCP run and write tools, permissions, diff

Build the rest of Features 8 and 9: `run_tests`, `check_rules`,
`run_chain`, `install_project`, `run_command`, `apply_change` behind
the permission table, checkpoint before writes, ask prompts,
checkpoint diff view. Live test: ask the agent to fix a failing
test; it runs the tests, applies a change after a checkpoint,
re-runs, and the diff shows exactly what changed; Restore undoes it.
Done when: an agent fix is verifiable and reversible end to end.

### Slice 8 — Direct-route tool loop

Offer the same tools as function calls on the direct API route,
read-only first, respecting the tools-versus-structured-output
constraint per provider. Live test: with Gemini direct, ask which
block is slowest; the model calls `performance_report` and answers
from it, usage ledger counting the turn. Done when: direct and
harness routes differ in transport, not in what the agent can do.

### Slice 9 — Polish and Space decision

Price table editing, cost estimates in the profile, quota presets,
provider card usage sparklines if wanted; decide what of this the
Space version adopts (tiers and badges fit; MCP and quotas mostly
standalone). Live test: a week of normal use with no Settings
surprises. Done when: Semy stops thinking about which model answers.

## Open questions

- Exact free limits per model change and differ per project; the
  known-models table needs a check date and an owner habit, or it
  will quietly rot. How often is it rechecked, and against what?
- Harness usage reporting: what token counts does OpenCode expose per
  turn, and are they measured or estimated? Slice 2 must label
  whatever it finds honestly.
- Should the light tier default to Gemma 4 (highest limits, weaker)
  or Flash-Lite (stronger, fewer requests) for drafts that write
  code, like unit tests? Live quality decides.
- Inline autocomplete is out of scope here; if it comes, it needs its
  own spec (debounce, cancellation, always-light routing, local
  model option).
- Git integration and the diff/compare tool (noted 2026-12-16) meet
  this spec at checkpoint diffs (Slice 7); whichever is built first
  should build the diff view once. Built 2026-12-17 together with
  timeline snapshots and persistent editor undo: one diff view serves
  proposals, approvals, checkpoints, timeline, and Git; Git tools are
  local-only with no credentials (see `docs/architecture.md`).

## Not in this spec

- Agent swarms or parallel sub-agents spending quota at once. The
  design centre is one user and one agent working together.
- Reusing login tokens from other products, rotating keys or
  accounts to dodge limits, or bundling anyone's key.
- Training-data decisions for the user: Codecelot labels and warns;
  what code is safe to send stays the user's call.

## Token prefix and diagnostic mode (built 2026-12-20)

### What is it?

The direct loop resends a prefix every round: system contract,
skills, tool definitions, context, history. Three cuts shrink it
without weakening the completion gate: a 15-tool core set with lazy
discovery (`find_tools(query)` enables graph/git/history/proof/
performance/debug/skills/install/rules/edit tools for the next
round; a known tool called while unoffered auto-enables and still
runs under the same permission table), a distilled bundled-skill
core on tool turns (written copies are never distilled), and a
tool-turn system prompt without the plain-chat proposal JSON shape.
Explicit prompt-cache markers ride only documented providers:
OpenAI `prompt_cache_key`, Anthropic `cache_control` via
OpenRouter/Anthropic; Gemini/DeepSeek get implicit caching from the
stable prefix order and no extra fields. A cache rejection is
remembered and the round retries without markers. Cached input
tokens are recorded in the usage ledger when reported.

Diagnostic mode (`CODECELOT_AGENT_DIAGNOSTICS=1`, then
`GET /api/agent/diagnostics?hint=...&rounds=10`) reports
per-component prefix tokens and share, ledger error rate and cache
hit rate, tool/turn error rates since server start, prefix cost
with and without an 80%-cached scenario, and an ablation table:
each variant's live-computed prefix tokens, delta vs current,
reliability note, risk, and evidence. Ablation reliability is
anchored in the A/B simulation (`server/agentab_test.go`), not
presented as live-model measurement.

### Why this way and not another?

Offering all 47 tools every round cost ~9.7k chars of tool JSON on
a todo-fix turn and dilutes weak models; removing tools outright
would strand tasks that need them. Lazy discovery plus
auto-enable keeps every tool reachable at core-set prices. The
measured A/B (scripted weak model, same todo prompt, now including
the live thrash shape: duplicate `update_plan` in one batch plus
`run_native_tests` with no suite while verification is open): loop
input 59.6k -> 42.0k tokens, 6 -> 5 provider calls, same 1-turn
verified finish and 0 false-done accepted; plain chat stays
cheaper (~8.1k) with 2 false-done claims. The loop buys
reliability; this work cuts its price, it does not make it free.
Stuck-after-success is handled deterministically: `verify_app`
health-checks the running app and runs a self-cleaning CRUD smoke
(create/list/toggle/rename/delete a marked item, confirm gone)
against its API; a pass is verification evidence and auto-closes
matching plan items. When only the verification item remains open
(plan 3/4 in the live test), the server runs `verify_app` itself —
starting the app through the sidecar when it is not answering,
permission table permitting — instead of spending model rounds
guessing a check; a `run_native_tests` call with no detected suite
while verification is open is substituted the same way, and the
completion gate tries it before bouncing. Duplicate `update_plan`
/ `set_plan` calls are idempotent (first evidence and recorded
progress are kept, identical calls in one batch execute once).
The segment token budget is per provider in Settings: blank means
no cap, and the Google free-tier preset suggests 80k estimated
resent tokens. Continue resumes on compacted history. When edits are verified but plan
items remain open, the gate reports already-done bookkeeping
only — close items, do not re-check — and diagnostics
(`?project=`) names that state.
