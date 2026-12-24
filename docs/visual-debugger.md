# Visual debugger: classic features on the graph

Design note, 2026-12-15. Debugger depth built 2026-12-18 (below);
the rest of this map stays as the design record and future options.

## Built: debugger depth (2026-12-18)

**What it is.** Breakpoints, watch pins, snapshots, evaluate, and the
lit call path on the graph chain / graph run / step run.

**How it is made.** `src/debugger.ts` holds the pure logic (breakpoint
matching, safe-expression evaluate/watch/conditions via the contract
expression language, plain-data snapshots capped at 100, call path from
run order or error stack, lit wire keys). `runner.ts` pauses between
blocks: `runChain` and the graph step run check breakpoints before each
block, logpoints print and continue, Continue runs to the next hit,
Step pauses before the next block, Stop ends the run, and pause-on-error
holds the error snapshot. The editor gutter toggles line breakpoints,
graph boxes and chain steps toggle block breakpoints, the Debugger
panel lists breakpoints (enable, condition, logpoint, remove, Show),
watch pins with changed marking (Track selected data adds the single
selected data node, or every data node in a Shift-clicked selection,
to the watch list; tracked values carry forward per snapshot), a
snapshot scrubber plus a vertical
snapshot/call list (each item shows pinned `expression: value` pairs
under its title, changed values marked) with manual Show, and an
evaluate box. Panel explanations stay in concise lightbulb tooltips,
not repeated subtexts; a disconnected network reads simply
"No network connected". The selected snapshot numbers its call-path boxes
and lights their wires. Breakpoints/watches persist per project in the
browser. Agent `run_chain` takes `breakpoints`, `watches`, `evaluate`,
and `pauseOnError` and returns recorded hits, logpoints, snapshots,
watch values, evaluations, and call paths.

**Why this way and not another.** Pausing inside a running function
needs instrumentation or a Node inspector (CDP) connection; rewriting
user code to inject pauses risks changing what the code does, and CDP
only covers Node programs. Between-block pauses cover the graph/chain
runner today with no code rewriting. Safe expressions instead of eval
mean a condition/watch/evaluate can never mutate the paused program or
call project code. Plain-data snapshots instead of live objects mean
scrubbing never re-runs and never pretends to hold a live instance.

**Pros and cons.** Pros: works for JS graph/chain/step runs now, honest
labels, agent gets the same evidence, manual Show/scrub keeps the
editor still unless the user asks. Cons: a line breakpoint pauses
before its containing block, not mid-line; no locals from inside a
block; caught errors inside a block stay invisible; snapshots cap
values (long text, big lists, cycles, functions are named, not kept).

**When another way makes more sense.** True line breakpoints, locals,
step into/out inside a block, and caught-exception pauses belong to
the CDP attach path (priority 8 below) when standalone runs real Node
programs under the inspector.

## Where Codecelot stands today

- **Step run**: Step ▸ runs one block per click in dependency order,
  current box outlined, status fills in, failure turns the box red.
- **Live values**: every box shows latest input, output or error, and
  time; the status flashes when a new result lands.
- **Exact line**: a failure annotates the real failing line in the
  editor; the stack trace stays in the side panel.
- **Run panel by kind**: a function gets a field per parameter; a class
  gets constructor fields plus a method picker, showing instance state
  and return value; a data block shows its value.
- **Data trace** (in progress): a data block lists the blocks that use
  it, runs those consumers in sequence, and shows where the value
  leads.
- **Performance**: per-block timings, slowest block marked, saved runs,
  baseline comparison.
- **Live graph lighting** (2026-12-16): requests through the agent
  preview proxy are recorded in a sidecar ring buffer; the UI polls
  them and pulses the blocks that served each request — Vite module
  paths light their file's blocks (Vue SFCs parse into component,
  props, emits, computed, and method blocks), `/api/...` paths light
  route handler blocks matched from registrations
  (`postsRouter.post('/', createPost)` mounted with
  `app.use('/api/posts', postsRouter)` serves `POST /api/posts`).
  Because the client often calls `http://localhost:3000/api/...`
  directly from the browser, bypassing the proxy, preview HTML gets a
  small injected script that wraps fetch/XHR and reports
  method/path/status to a same-origin endpoint; no app code changes.
  Request lines in server process logs (morgan, access-log, pino JSON)
  feed the same pipeline. Assets and Vite internals are ignored.
  Client-side interactions light the graph too (2026-12-24): the
  injected script reports click/submit/change with the clicked
  element's label (never an input value), and the matcher maps it to
  the template event binding that ran — Angular `(click)="save()"`,
  Vue `@click`, Svelte `on:click` — or, for router navigation, to
  the routed component (`path: 'tab/:id'` against `/tab/4`). This is request-level lighting, not execution tracing:
  it shows which blocks a poke touched, not values inside them.

The browser runner runs whole blocks of JavaScript at a time. It can
pause *between* blocks easily. Pausing *inside* a block, mid-line, is
the hard part: plain browser JavaScript cannot freeze a running
function. That needs either rewriting the code before running it
(instrumentation) or a real debugger connection (Node inspector, also
called CDP, the Chrome DevTools Protocol) later. Each feature below
says which side of that line it falls on.

## The features

### Breakpoints: node, line, conditional, logpoint

**What it is.** A mark that says "pause here." A node breakpoint pauses
before a block runs. A line breakpoint pauses on one line inside a
block. A conditional breakpoint pauses only when a test is true, for
example `todos.length > 3`. A logpoint does not pause; it prints a
message each time the line runs, like a temporary `console.log` you
never wrote into the file.

**On the graph.** A red dot on the box corner for a node breakpoint;
the wire into the box pulses when the pause hits. Line breakpoints
show as dots in the editor gutter and a small count badge on the box.
Conditional shows a `?` badge with the condition in the tooltip.
Logpoints show as speech-bubble pins, and their messages land in the
box status and the Console, tagged with the block name.

**Today.** Step run already pauses between blocks, which is a manual
node breakpoint. No stored breakpoints, no conditions, no logpoints.

**Feasibility.** Node breakpoints, conditional node breakpoints, and
node logpoints are easy in the browser runner: check before each block
runs. Line-level versions need instrumentation or CDP.

### Step into, over, out, back

**What it is.** Step over runs the next block whole. Step into goes
inside it and pauses at the first thing it calls. Step out finishes
the current block and pauses back in the caller. Step back undoes the
last step so you can look again.

**On the graph.** Over: the highlight moves to the next box. Into: the
box opens (class-inside view, or the called blocks light up in the
file where they live). Out: the highlight returns along the wire it
came from. Back: the highlight and every status value rewind to the
previous snapshot.

**Today.** Step is step-over at block level. There is no into, out, or
back, because blocks run whole and results are not kept as snapshots.

**Feasibility.** Into/out at block level are possible in the browser
runner if calls between blocks are tracked while running. Back needs
saved snapshots of inputs, outputs, and instance state per step; that
is doable for plain data, approximate for live objects. True line-level
stepping needs instrumentation or CDP.

### Call stack as a wire path

**What it is.** The chain of "who called whom" that led to the current
pause: `main` called `createTodo`, which called `validateTitle`.

**On the graph.** The wires along that chain light up in order, caller
to callee, and the boxes get numbered badges 1, 2, 3. Clicking a
number jumps the editor to that caller. This is the one place the
graph beats a text list: you see the path, not just names.

**Today.** The stack trace exists as text in the side panel on
failure, and the exact line is annotated. No lit path, no numbers.

**Feasibility.** On failure, the browser runner already has the stack;
mapping frames to blocks and lighting wires is UI work. A live stack
while paused between blocks needs call tracking during the run.

### Variables and watch as node status pins

**What it is.** While paused, a debugger shows the values of variables
in scope. A watch is a value you pinned so it stays visible across
steps.

**On the graph.** Each box already shows input and output. Pins extend
that: click a port or a name in the editor to pin it, and the pinned
value rides on the box corner, updating every step, flashing when it
changes. A watch list in the inspector mirrors the pins for blocks
scrolled off screen.

**Today.** Input/output/time per box, flashing on change. No pins, no
watch list, no values from inside a block.

**Feasibility.** Pinning inputs, outputs, and data-block values is easy
in the browser runner. Variables inside a running block need
instrumentation or CDP.

### Exception breakpoints

**What it is.** Pause automatically when an error is thrown, caught or
not, instead of only seeing it after the run dies.

**On the graph.** The throwing box turns red and the run holds there,
with the error, the exact line, and the lit call path. "Caught"
errors could show amber instead, since the program handled them.

**Today.** Failures already mark the box red with the exact line, but
the run has already stopped or moved on; there is no pause-and-inspect
moment, and caught errors are invisible.

**Feasibility.** Uncaught errors at block level: easy, the runner
already catches them per block; holding the step state there is small.
Caught errors inside a block need instrumentation or CDP.

### Data breakpoints (watchpoints)

**What it is.** Pause when a specific value changes, no matter which
line changed it. You watch the data, not the code.

**On the graph.** Pin a data block or an instance field; when a step
changes it, the box flashes, the wire from the changer lights up, and
the run pauses showing old value → new value. This pairs naturally
with the data trace: trace shows where a value goes, a watchpoint
stops the moment it changes.

**Today.** Status flash shows that something changed, after the fact.
No pause, no old → new comparison.

**Feasibility.** Between blocks, easy for plain data: compare the
snapshot before and after each block. Inside a block, or on every
property write, needs instrumentation or CDP.

### Evaluate an expression in node context

**What it is.** While paused, type a small expression like
`cat.name.toUpperCase()` and see its value using the paused program's
variables, without editing code.

**On the graph.** A small input on the paused box, or in the inspector
tied to the selected box. The result shows as a temporary pin. Errors
show plainly, naming what is not defined.

**Today.** The Run panel is close in spirit: fields per parameter,
run, see output. But it runs the block fresh; it cannot ask questions
about a paused moment.

**Feasibility.** Evaluating against block inputs, outputs, and instance
state is possible in the browser runner, with care: the expression is
user code running in the page, same trust level as the project code
itself. Evaluating against locals inside a paused line needs CDP.

### Time-travel and history scrubber

**What it is.** Every step is recorded, so you can drag a slider
backwards and forwards through the run and watch values change,
without re-running anything.

**On the graph.** A scrubber under the graph. Dragging it repaints box
statuses, pins, the lit call path, and the editor line for that
moment. The current moment is marked; stepping from an old moment
either replays forward or forks a new run, and the UI must say which.

**Today.** Step run keeps only the latest result per block. Performance
history keeps whole runs, not moments inside one.

**Feasibility.** Recording per-step snapshots of plain data in the
browser runner is doable; memory needs a cap, and live objects
(functions, class instances with methods) snapshot as plain state, not
the real object. True reverse execution needs CDP or a recording
runtime and is out of reach for now; snapshot replay covers most of
the value.

### Profiling and flame overlay

**What it is.** Profiling measures where time went. A flame graph
shows call chains as stacked bars, wider where more time was spent.

**On the graph.** Instead of a separate flame chart, paint the graph:
box border thickness or heat colour by time share, wire thickness by
call count. Hovering shows calls, total time, and slowest call. The
Performance tab keeps the table; the graph shows the shape.

**Today.** Per-block timings, slowest marked, saved runs, baselines.
No heat painting, no call counts on wires.

**Feasibility.** Block-level heat is easy with timings already
collected. Call counts need call tracking during runs. Line-level
profiling needs CDP.

### Async stack

**What it is.** When code waits (a timer, a fetch, an `await`), the
normal call stack ends. An async stack stitches the chain back
together across the wait, so you can still see who started the work.

**On the graph.** The wire path shows a dashed segment where the wait
happened, labelled with what was awaited and how long. The box shows
a waiting state instead of looking finished or stuck.

**Today.** Blocks that return promises are not specially handled in
the step view; there is no waiting state or stitched chain.

**Feasibility.** Marking a block as waiting until its promise settles
is possible in the browser runner. A faithful async stack across
arbitrary waits needs instrumentation or CDP.

### Source maps

**What it is.** When code is transformed before running (TypeScript to
JavaScript, bundled, minified), a source map translates positions in
the running code back to positions in the code you wrote.

**On the graph.** Nothing new to draw; it is what keeps the exact-line
annotation, breakpoints, and stack path pointing at your lines instead
of generated ones.

**Today.** The runner strips imports/exports while preserving line
numbers, and `locateInStack` maps frames back by hand. TypeScript
parses for the graph but does not run.

**Feasibility.** If TypeScript running arrives via a transpiler that
emits source maps, consuming them in the browser is standard work.
Until then, line-preserving transforms keep the current mapping
honest.

### Remote attach

**What it is.** Connect the debugger to a program already running
elsewhere: a Node server, a container, another machine, and pause and
inspect it live.

**On the graph.** The same boxes and wires, but values stream in from
the attached process; the top bar shows what is attached and a
disconnect control. Blocks with no matching source show as plain stack
frames instead of boxes.

**Today.** Nothing attaches. The agent container runs OpenCode, not
user programs under a debugger. The Console runs commands and shows
output.

**Feasibility.** Not in the browser runner. This is the Node inspector
(CDP) path: the Go server or agent container starts Node with
`--inspect`, speaks CDP over a websocket, and forwards pause, stack,
and variable events to the graph. It is also the path that unlocks
true line breakpoints, locals, and caught-exception pauses for Node
programs. Browser-page programs would attach through the same protocol
later.

## Suggested priority

1. **Node breakpoints + conditional + logpoints.** Small, uses the
   existing step run, immediately useful.
2. **Call stack as lit wire path.** The graph-native feature; stack
   data already exists on failure.
3. **Watch pins + data watchpoints between blocks.** Builds on status
   flash and the data trace.
4. **Step snapshots + history scrubber (replay).** Turns stepping into
   time-travel for plain data; step-back falls out of it.
5. **Exception pause at block level + evaluate against paused state.**
   Completes the pause-and-inspect loop.
6. **Profiling heat overlay.** Cheap once timings and call counts
   exist; call tracking also feeds step into/out.
7. **Async waiting state + dashed wire segment.** Honest display
   first, faithful async stack later.
8. **Node inspector (CDP) attach.** The big one: line breakpoints,
   locals, caught exceptions, remote programs. Worth it when
   standalone runs real Node projects, not before.

## Open questions for Semy

- His own debugger ideas, still to come, may reorder all of this.
- Pause between blocks only, or is line-level pausing worth
  instrumentation before CDP exists?
- Snapshot cap: how many steps of history before the oldest moments
  drop off?
- Evaluate expressions: read-only, or allowed to change state while
  paused?
