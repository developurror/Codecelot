# Headless MCP-only mode

## What is it?

Codecelot without the editor screen. The server serves only its agent
tools over MCP (Model Context Protocol — the standard way an AI agent
calls tools on another program), so an external agent, or many agents
at once (a swarm), can read, edit, run, and verify projects inside the
workspace folder. There is no web UI, no file API, and no provider-key
surface in this mode: `POST /mcp` and `GET /api/health` are the whole
HTTP surface, or MCP alone on stdio (standard input/output, the pipe a
local agent process talks through).

## How is it made?

The same tool boundary the editor uses (`executeAgentTool` in
`server/agenttools.go`) sits behind a small JSON-RPC layer
(`server/headless.go`): `initialize`, `ping`, `tools/list`,
`tools/call`. Every call is classed (read, runChecks, write,
runProject, destructive), checked against the permission table,
confined to one project folder, refused for secret files, and writes
and commands checkpoint first through the agent container — exactly as
in the editor. Nothing about the boundary is reimplemented for
headless; only the transport and the missing human differ.

The normal way is one config file plus one script:

```sh
./run_headless.sh
# first run copies headless/config.example.json to headless/config.json
# and stops; edit it (at least mcpToken), then run it again to start
#   -> POST http://127.0.0.1:18081/mcp  with Authorization: Bearer <mcpToken>
```

`headless/config.json` holds the transport, address, published port,
workspace folder, default project, MCP token, ask behaviour,
permissions, and the Discord block. It is gitignored (it holds
tokens); keep it `chmod 600`. The script reads the port, workspace,
and Discord switch on the host and starts Compose with the agent
container; the server reads the rest from the mounted file. Set
`discord.enabled` to `true` there and the same script starts the
Discord profile instead. Unknown keys or bad values are startup
errors, never silently ignored.

Precedence, lowest to highest: defaults, config file, environment,
flags. So the older shapes still work and can override the file:

```sh
# Config file directly (a folder means config.json inside it):
./codecelot-server -config headless/

# HTTP, loopback only (default headless bind):
CODECELOT_HEADLESS=1 CODECELOT_PROJECT=my-app ./codecelot-server
#   -> POST http://127.0.0.1:8080/mcp

# stdio, for a local agent process (or "transport": "stdio" in the file):
./codecelot-server -mcp-stdio -project my-app

# Docker without the script (agent container included):
CODECELOT_MCP_TOKEN=change-me docker compose --profile headless --profile agent up --build
#   -> POST http://127.0.0.1:18081/mcp  with Authorization: Bearer change-me
```

Project selection, first match wins: `params.project` on the call,
`X-Codecelot-Project` header, `?project=` query, then
`CODECELOT_PROJECT` / `-project`. A call with no project anywhere is
refused plainly.

Permissions are set by the operator at launch, not by a browser
session:

```json
"permissions": {"read": "allow", "runChecks": "allow", "write": "allow",
                "runProject": "deny", "destructive": "deny"}
```

(or the same set as
`CODECELOT_HEADLESS_PERMISSIONS=read=allow,runChecks=allow,write=allow,runProject=deny,destructive=deny`.)

Unset classes keep the editor defaults (destructive = ask). A typo is
a startup error, never a silent widening. **Ask has nobody to answer
it headless**, so ask refuses immediately with the fix named, unless
the operator explicitly sets `CODECELOT_HEADLESS_ASK=allow` to treat
ask as allow. That is the swarm opt-in: say it once, on purpose. The
one human surface is [Discord mode](discord.md), paired in the same
process: ask posts Approve/Deny buttons to an allowlisted human
there instead of refusing.

Reaching beyond this machine requires a token: binding anything but
loopback without `CODECELOT_MCP_TOKEN` refuses to start. Clients send
`Authorization: Bearer <token>`. The compose profile publishes on
host loopback only and still requires the token, because inside the
container the bind is not loopback.

Editor-only checks do not fake a result: `run_tests`, `check_rules`,
`run_chain`, and `proof_obligation` need the open editor's runner, so
headless they refuse at once and name the alternative.
`run_native_tests` runs server-side through the agent container (the
project's own Vitest/Jest/pytest/go test/cargo test, exit code
decides), and `verify_app` proves a running app. Plan tools
(`set_plan`/`update_plan`), anti-thrash refusals, and verified-after-
last-edit reporting all behave as in the editor.

Swarm shape: write/run/destructive calls on one project serialize
behind a per-project lock so edits cannot interleave mid-tool; reads
stay parallel. The plan is one shared state per project, so the clean
shape is one project (or one git worktree folder) per agent, all
pointed at the same headless server.

## Why this way and not another?

- **Not the harness MCP wrapper** (`agent/mcp-server.mjs`): that wrapper
  forwards to a running editor server, so the UI, file API, and
  approval prompts all still exist. Headless removes the screen and
  the human from the loop entirely, which is the point for swarms and
  CI-style runs. The wrapper stays for OpenCode inside the editor.
- **Not a separate MCP binary**: a second program would duplicate the
  permission/confinement/checkpoint boundary and drift from it. One
  binary, one boundary, two transports (stdio and HTTP) plus the UI.
- **Not ask-over-HTTP approvals**: an approval endpoint would let any
  token holder approve its own destructive calls, which is allow with
  extra steps. The honest choices are deny, allow, ask-refuses, or a
  signed, allowlisted human click in Discord mode.
- **Not server-sent events / sessions**: stateless request-reply is
  enough for tool calls and keeps swarm clients trivial. A client that
  needs notifications can poll `project_status`.

## Pros and cons

Pros: agents get the exact editor boundary (permissions, checkpoints,
secret refusal, plan/verify discipline) with no browser; one server
can feed many agents; stdio suits local tools, HTTP suits containers
and other machines (with a token).

Cons: no editor checks (block tests, rules, graph chains) until an
editor opens the project; no human approval, so destructive work is
either pre-allowed or refused; writes still need the agent container
for checkpoints; the shared per-project plan makes same-project
swarms coordinate through one plan whether they want to or not.

## When would another way make more sense?

Use the normal editor when a human should approve, watch the graph
light up, or run block tests/rules/chains. Use the harness route when
OpenCode should drive from inside Codecelot's chat. Use headless when
the driver is another agent system, a swarm, or a script — and give
each agent its own project folder when their plans should not mix.
